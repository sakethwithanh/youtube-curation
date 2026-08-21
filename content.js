/* Deliberate - content script.

   Nothing is hidden on the strength of a score. Cards are ranked: strong ones
   move up, weak ones move to the end of the loaded feed, and every card carries
   Interested / Not interested buttons so the ranker can be corrected.

   Clicking a video asks one short question: do you want to watch this? */

(() => {
  'use strict';

  const CARD_SELECTOR = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-reel-item-renderer',
    'ytm-shorts-lockup-view-model',
    'yt-lockup-view-model'
  ].join(',');

  const TITLE_SELECTORS = [
    '#video-title', 'a#video-title-link', 'h3 a', 'h3 span',
    '.yt-lockup-metadata-view-model-wiz__title',
    'span#video-title', '[id="video-title"]'
  ];

  const CHANNEL_SELECTORS = [
    'ytd-channel-name #text', 'ytd-channel-name a', '#channel-name #text',
    '.yt-content-metadata-view-model-wiz__metadata-text',
    '#text.ytd-channel-name'
  ];

  const DURATION_SELECTORS = [
    'ytd-thumbnail-overlay-time-status-renderer #text',
    '.badge-shape-wiz__text',
    'ytd-thumbnail-overlay-time-status-renderer',
    '.ytd-thumbnail-overlay-time-status-renderer',
    '.thumbnail-overlay-badge-shape'
  ];

  const MARK = 'dlbDone';
  const confirmed = new Set();
  let settings = null;
  let topics = [];
  let health = null;
  let scanTimer = null;
  let bypass = false;
  let seenRanked = 0;
  let seenRemoved = 0;
  let seenStrong = 0;
  // YouTube recycles feed cards, so the same video is scored more than once.
  // Counting raw scans made the banner climb forever.
  const counted = new Set();
  let noticeDismissed = false;

  const send = (msg) => new Promise(resolve => {
    try { chrome.runtime.sendMessage(msg, r => resolve(r)); }
    catch { resolve(null); }
  });

  // ------------------------------------------------------------- extraction

  const pick = (root, sels) => {
    for (const s of sels) {
      const el = root.querySelector(s);
      const txt = el && (el.textContent || '').trim();
      if (txt) return txt;
    }
    return '';
  };

  function parseDuration(txt) {
    if (!txt) return 0;
    const m = txt.match(/(\d+):(\d+)(?::(\d+))?/);
    if (!m) return 0;
    return m[3]
      ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])
      : (+m[1]) * 60 + (+m[2]);
  }

  function videoIdFrom(href) {
    if (!href) return null;
    try {
      const u = new URL(href, location.origin);
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] || null;
      return u.searchParams.get('v');
    } catch { return null; }
  }

  function readCard(card) {
    const link = card.querySelector('a[href*="/watch"], a[href*="/shorts/"]');
    const href = link ? link.getAttribute('href') : null;
    const id = videoIdFrom(href);
    const title = pick(card, TITLE_SELECTORS) ||
                  (link && link.getAttribute('title')) ||
                  (link && link.getAttribute('aria-label')) || '';
    if (!id || !title) return null;

    const durationSec = parseDuration(pick(card, DURATION_SELECTORS));
    const isShort =
      (href || '').includes('/shorts/') ||
      /reel-item|shorts-lockup/i.test(card.tagName) ||
      (durationSec > 0 && durationSec <= 75);

    return { id, title, channel: pick(card, CHANNEL_SELECTORS), durationSec, isShort, href };
  }

  // ------------------------------------------------- native YouTube feedback

  /**
   * Forward our verdict into YouTube's own 3-dot menu, so YouTube's algorithm
   * learns too. Division of labour: YouTube changes what ARRIVES in the feed,
   * this extension re-ranks what is already here.
   *
   * There is no "Interested" item in YouTube's menu - it only offers negatives -
   * so the positive side has nothing to forward unless the user opts into
   * Watch later, which is a genuine positive signal but writes to a real
   * playlist. Off by default for that reason.
   *
   * Matching is by visible label, which means it is language-dependent. The
   * strings are overridable in settings for non-English YouTube.
   */
  const NATIVE_LABELS = {
    notInterested: ['not interested', 'no me interesa', 'nicht interessiert',
                    'pas int', 'non mi interessa', 'não tenho interesse'],
    dontRecommend: ['recommend channel', 'recommend this channel',
                    'no recomendar el canal', 'kanal nicht empfehlen'],
    watchLater: ['watch later', 'ver m', 'später ansehen']
  };

  const MENU_BUTTON = [
    'ytd-menu-renderer yt-icon-button#button',
    'ytd-menu-renderer button[aria-label]',
    'ytd-menu-renderer #button-shape button',
    'button[aria-label*="Action menu"]',
    'yt-icon-button.dropdown-trigger'
  ].join(',');

  const MENU_ITEM = [
    'ytd-menu-service-item-renderer',
    'yt-list-item-view-model',
    'tp-yt-paper-item'
  ].join(',');

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  /** Wait for a predicate, polling briefly. Returns null on timeout. */
  async function waitFor(fn, timeoutMs = 1200, step = 50) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  function labelsFor(kind) {
    const custom = (settings.menuLabels && settings.menuLabels[kind]) || [];
    return [...custom.map(x => String(x).toLowerCase()), ...NATIVE_LABELS[kind]];
  }

  function findOpenMenuItem(kind) {
    const wanted = labelsFor(kind);
    const items = document.querySelectorAll(
      'ytd-popup-container ' + MENU_ITEM + ', tp-yt-iron-dropdown ' + MENU_ITEM);
    for (const it of items) {
      if (it.offsetParent === null) continue;            // not the visible popup
      const text = (it.textContent || '').toLowerCase().trim();
      if (!text) continue;
      if (wanted.some(w => text.includes(w))) return it;
    }
    return null;
  }

  /**
   * YouTube confirms these actions with its own toast ("Video removed", "We'll
   * tune your recommendations", and so on). Finding that toast is the only
   * honest proof the signal landed - a successful click on a menu row proves
   * nothing about whether YouTube accepted it.
   *
   * The toast also carries Undo and "Tell us why". Both are optional and
   * neither is touched: the feedback is already recorded by this point, and
   * automating a free-text reason survey on someone's behalf is overreach.
   */
  const TOAST_SELECTOR = [
    'ytd-notification-action-renderer',
    'yt-notification-action-renderer',
    'yt-notification-action-view-model',
    'tp-yt-paper-toast[opened]',
    'tp-yt-paper-toast.opened',
    'ytd-app tp-yt-paper-toast'
  ].join(',');

  const TOAST_CONFIRMATIONS = [
    'removed', 'tune your recommendations', 'recommendations',
    'thanks for', 'feedback', 'won’t see', 'wont see', 'will not see',
    'no volver', 'entfernt', 'supprim'
  ];

  function findConfirmationToast() {
    for (const el of document.querySelectorAll(TOAST_SELECTOR)) {
      if (el.offsetParent === null && !el.hasAttribute('opened')) continue;
      const text = (el.textContent || '').toLowerCase().trim();
      if (!text) continue;
      if (TOAST_CONFIRMATIONS.some(w => text.includes(w))) {
        return text.slice(0, 90);
      }
    }
    return null;
  }

  /**
   * Open the card's menu and click one item. Serialised by nativeQueue, because
   * YouTube reuses a single popup container: two of these at once would fight
   * over the same DOM and click the wrong row.
   */
  async function clickNativeMenuItem(card, kind) {
    const btn = card.querySelector(MENU_BUTTON);
    if (!btn) return { ok: false, why: 'no menu button on card' };

    nativeBusy = true;
    try {
      btn.click();

      const item = await waitFor(() => findOpenMenuItem(kind), 1500);
      if (!item) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { ok: false, why: 'menu item not found for ' + kind };
      }

      const target = item.querySelector('tp-yt-paper-item, a, button') || item;
      const label = (item.textContent || '').trim().slice(0, 60);
      target.click();

      // Wait for YouTube's own confirmation. Clicked-but-unconfirmed is
      // reported separately, so a silently broken automation cannot masquerade
      // as a working one.
      const toast = await waitFor(findConfirmationToast, 2500);
      return toast
        ? { ok: true, confirmed: true, label, toast }
        : { ok: true, confirmed: false, label, why: 'clicked "' + label + '" but YouTube showed no confirmation' };
    } catch (e) {
      return { ok: false, why: String(e && e.message || e) };
    } finally {
      nativeBusy = false;
    }
  }

  let nativeQueue = Promise.resolve();
  let nativeBusy = false;

  function queueNative(card, kind) {
    nativeQueue = nativeQueue.then(async () => {
      const r = await clickNativeMenuItem(card, kind);

      if (!r.ok) console.warn('[deliberate] native feedback failed:', r.why);
      else if (!r.confirmed) console.warn('[deliberate] native feedback unconfirmed:', r.why);
      else console.debug('[deliberate] YouTube confirmed:', r.toast);

      send({
        type: 'FC_NATIVE_RESULT',
        kind,
        ok: r.ok,
        confirmed: !!r.confirmed,
        why: r.why || null,
        toast: r.toast || null
      });
      return r;
    }).catch(() => {});
    return nativeQueue;
  }

  // ---------------------------------------------------------- feedback strip

  /**
   * Interested / Not interested on every card. This is the point of the whole
   * redesign: the gate only yields a label when you click a video, which is a
   * handful a day. These buttons yield labels for anything you merely see.
   */
  function addFeedback(card, item, res) {
    if (card.querySelector(':scope > .dlb-fb')) return;

    const strip = document.createElement('div');
    strip.className = 'dlb-fb';

    /**
     * Each button writes twice: once to our own profile (instant, drives
     * re-ranking now) and once to YouTube's 3-dot menu (slow, drives what
     * arrives tomorrow). The local write happens first so a failed menu
     * automation never loses the label.
     */
    const mk = (action, label, tip, nativeKind) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'dlb-fb-btn dlb-fb-' + action;
      b.textContent = label;
      b.title = tip;

      b.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();

        const already = strip.dataset.given === action;
        strip.querySelectorAll('.dlb-fb-btn').forEach(x => x.classList.remove('on'));
        strip.dataset.given = already ? '' : action;
        if (already) {
          card.classList.remove('dlb-acted');
          return;                       // un-marking is local only; YouTube has no undo hook
        }
        b.classList.add('on');
        card.classList.add('dlb-acted');

        await send({
          type: 'FC_FEEDBACK',
          action,
          item: {
            ...item,
            tags: res.tags,
            scoreAtDecision: res.score,
            position: res.position
          }
        });

        const kind = nativeKind && nativeKind();
        if (kind && settings.nativeFeedback !== false) {
          b.classList.add('dlb-fb-sending');
          queueNative(card, kind).then(() => b.classList.remove('dlb-fb-sending'));
        }
      });
      return b;
    };

    strip.append(
      // YouTube has no positive menu item. Watch later is the only real positive
      // signal available, and it writes to a real playlist, so it is opt-in.
      mk('interested', 'Interested', 'Rank more like this',
        () => (settings.nativeInterested === 'watchLater' ? 'watchLater' : null)),

      mk('notInterested', 'Not for me', 'Rank less like this, and tell YouTube',
        () => 'notInterested'),

      mk('notChannel', 'Never this channel', 'Tell YouTube to stop recommending this channel',
        () => 'dontRecommend')
    );

    // Why this card sits where it does. Ranking should be legible.
    if (res.tags && res.tags.length) {
      const tags = document.createElement('span');
      tags.className = 'dlb-fb-tags';
      tags.textContent = res.tags.slice(0, 3).join(' · ');
      strip.appendChild(tags);
    }

    card.appendChild(strip);
  }

  // ---------------------------------------------------------------- tiers

  function clearVerdict(card) {
    card.classList.remove('dlb-strong', 'dlb-weak', 'dlb-explore', 'dlb-removed', 'dlb-acted');
    card.style.order = '';
    card.querySelectorAll(':scope > .dlb-tag, :scope > .dlb-fb, :scope > .dlb-score')
      .forEach(c => c.remove());
  }

  function applyTier(card, item, res) {
    clearVerdict(card);

    if (res.remove) {
      // The only removals are your own rules, so record which one.
      card.classList.add('dlb-removed');
      card.dataset.dlbRule = res.reason;
      return;
    }

    if (res.tier === 'strong') card.classList.add('dlb-strong');
    else if (res.tier === 'weak') card.classList.add('dlb-weak');
    else if (res.tier === 'explore') card.classList.add('dlb-explore');

    if (res.tier === 'strong' || res.tier === 'explore') {
      const badge = document.createElement('div');
      badge.className = 'dlb-tag';
      badge.textContent = res.tier === 'explore'
        ? 'worth a look'
        : (res.topic ? res.topic.label : 'for you');
      card.prepend(badge);
    }

    if (settings.showScores) {
      const s = document.createElement('div');
      s.className = 'dlb-score';
      s.textContent = Math.round(res.score * 100) + ' · ' + Math.round(res.confidence * 100) + '%';
      s.title = Object.entries(res.parts || {})
        .map(([k, v]) => k + ' ' + v.toFixed(2)).join('\n');
      card.prepend(s);
    }

    addFeedback(card, item, res);
  }

  // -------------------------------------------------------------- scanning

  async function scan() {
    if (!settings || !settings.enabled) return;

    const cards = [...document.querySelectorAll(CARD_SELECTOR)].filter(c => !c.dataset[MARK]);
    if (!cards.length) return;

    const batch = [];
    for (const card of cards) {
      const item = readCard(card);
      if (!item) continue;                 // still rendering: retry next pass
      card.dataset[MARK] = '1';
      card._dlbItem = item;
      batch.push({ card, item });
    }
    if (!batch.length) return;

    const res = await send({ type: 'FC_SCORE', items: batch.map(b => b.item) });
    if (!res || !res.ok) return;
    settings = res.settings || settings;
    if (res.topics) topics = res.topics;
    if (res.health) health = res.health;

    const byId = new Map(res.results.map(r => [r.id, r]));
    batch.forEach(({ card, item }, idx) => {
      const r = byId.get(item.id);
      if (!r) return;
      r.position = idx;                    // logged with feedback, for position bias
      card._dlbRes = r;
      applyTier(card, item, r);
      if (counted.has(item.id)) return;      // idempotent per video, not per scan
      counted.add(item.id);
      if (r.remove) {
        seenRemoved++;
      } else {
        seenRanked++;
        if (r.tier === 'strong') seenStrong++;
      }
    });

    reorder();
    removeShortsShelves();
    renderNotice();
    if (settings.showBanner) renderBanner();
  }

  const queueScan = () => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 350);
  };

  /**
   * Rank with CSS `order`, not by moving nodes.
   *
   * Moving DOM nodes here caused a visible loop: the move fired our own
   * childList observer, which rescanned, while YouTube's grid recycler
   * re-inserted the same cards in its intended order. The two fought each
   * other every frame. `order` is idempotent, invisible to a childList
   * observer, and YouTube's recycler does not touch it.
   *
   * It only has an effect when the container is grid or flex, which YouTube's
   * feed is. Anywhere else this is a harmless no-op.
   */
  function reorder() {
    if (!settings.reorder) return;

    for (const card of document.querySelectorAll('[data-dlb-done]')) {
      const res = card._dlbRes;
      if (!res || res.remove) continue;

      const want =
        res.tier === 'strong' || res.tier === 'explore' ? '-1'
          : res.tier === 'weak' ? '1'
            : '0';

      if (card.style.order !== want) card.style.order = want;
    }
  }

  /** Shorts shelves go whole, and only because you asked for Shorts to go. */
  function removeShortsShelves() {
    if (!settings.hideShorts) return;
    document.querySelectorAll(
      'ytd-rich-shelf-renderer[is-shorts], ytd-reel-shelf-renderer, ' +
      'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])'
    ).forEach(shelf => shelf.classList.add('dlb-shelf-gone'));
  }

  // ------------------------------------------------------- judge-state notice

  function renderNotice() {
    const existing = document.getElementById('dlb-notice');
    const bad = health && !health.usingGroq && health.state !== 'off';

    if (!bad || noticeDismissed) {
      if (existing) existing.remove();
      return;
    }
    if (existing) {
      const msgEl = existing.querySelector('.dlb-notice-msg');
      if (msgEl.textContent !== health.message) msgEl.textContent = health.message;
      return;
    }

    const anchor = document.querySelector('ytd-rich-grid-renderer') ||
                   document.querySelector('ytd-two-column-browse-results-renderer #primary');
    if (!anchor || !anchor.parentElement) return;

    const box = document.createElement('div');
    box.id = 'dlb-notice';

    const dot = document.createElement('span');
    dot.className = 'dlb-notice-dot';

    const body = document.createElement('div');
    body.className = 'dlb-notice-body';
    const head = document.createElement('span');
    head.className = 'dlb-notice-head';
    head.textContent = health.state === 'no-key'
      ? 'No Groq key, so there are no semantic tags yet'
      : 'Groq is not answering, ranking locally';
    const msg = document.createElement('span');
    msg.className = 'dlb-notice-msg';
    msg.textContent = health.message;
    body.append(head, msg);

    const fix = document.createElement('button');
    fix.type = 'button';
    fix.className = 'dlb-notice-btn';
    fix.textContent = health.state === 'no-key' ? 'Add Groq key' : 'Open settings';
    fix.addEventListener('click', () => send({ type: 'FC_OPEN_OPTIONS' }));

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dlb-notice-close';
    close.textContent = 'Dismiss';
    close.addEventListener('click', () => { noticeDismissed = true; box.remove(); });

    box.append(dot, body, fix, close);
    anchor.parentElement.insertBefore(box, anchor);
  }

  // ----------------------------------------------------------------- banner

  function renderBanner() {
    const grid = document.querySelector('ytd-rich-grid-renderer') ||
                 document.querySelector('ytd-two-column-browse-results-renderer #primary');
    if (!grid || !grid.parentElement) return;

    let bar = document.getElementById('dlb-banner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'dlb-banner';

      const left = document.createElement('div');
      left.className = 'dlb-banner-left';
      const big = document.createElement('span');
      big.className = 'dlb-banner-big';
      const sub = document.createElement('span');
      sub.className = 'dlb-banner-sub';
      left.append(big, sub);

      const chips = document.createElement('div');
      chips.className = 'dlb-banner-chips';

      bar.append(left, chips);
      grid.parentElement.insertBefore(bar, grid);
    }

    const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    setText(bar.querySelector('.dlb-banner-big'), seenRanked + ' ranked');
    setText(bar.querySelector('.dlb-banner-sub'),
      seenStrong + ' for you' +
      (seenRemoved ? ' · ' + seenRemoved + ' removed by your rules' : ''));

    const chips = bar.querySelector('.dlb-banner-chips');
    if (chips.childElementCount !== topics.length) {
      chips.textContent = '';
      for (const t of topics) {
        const c = document.createElement('span');
        c.className = 'dlb-topic-chip';
        c.textContent = t.label;
        chips.appendChild(c);
      }
    }
  }

  // ---------------------------------------------------------------- the gate

  let host = null;

  function ensureGate() {
    if (host && host.isConnected) return host;
    host = document.createElement('div');
    host.id = 'dlb-gate-host';
    const sh = host.attachShadow({ mode: 'open' });

    sh.innerHTML = [
      '<style>',
      '@font-face { font-family: "Space Grotesk Dlb"; font-style: normal;',
      '  font-weight: 300 700; font-display: swap;',
      '  src: url(' + chrome.runtime.getURL('fonts/space-grotesk-latin.woff2') + ') format("woff2"); }',
      ':host { all: initial; }',
      '.wrap { position: fixed; inset: 0; z-index: 2147483647; display: none;',
      '  align-items: center; justify-content: center; padding: 24px;',
      '  background: rgba(10, 10, 12, .82); backdrop-filter: blur(6px);',
      '  font-family: "Space Grotesk Dlb", "Space Grotesk", system-ui, sans-serif; }',
      '.wrap.on { display: flex; }',
      '.gate { width: min(460px, 100%); background: #17171A; color: #F3F3F4;',
      '  border: 1px solid #2C2C31; border-radius: 18px; padding: 28px 28px 22px;',
      '  display: flex; flex-direction: column; gap: 18px;',
      '  box-shadow: 0 32px 80px rgba(0,0,0,.55); }',
      '.eyebrow { font-size: 11px; font-weight: 600; letter-spacing: .14em;',
      '  text-transform: uppercase; color: #9A9AA3; }',
      '.head { font-size: 21px; font-weight: 500; line-height: 1.3; margin: -4px 0 0; }',
      '.video { display: flex; flex-direction: column; gap: 4px;',
      '  background: #1E1E22; border-left: 2px solid #6C7BFF;',
      '  border-radius: 0 10px 10px 0; padding: 12px 14px; }',
      '.vtitle { font-size: 14px; font-weight: 500; line-height: 1.35; }',
      '.vsub { font-size: 12px; color: #9A9AA3; }',
      '.row { display: flex; gap: 10px; }',
      '.btn { flex: 1 1 auto; cursor: pointer; font-family: inherit; font-size: 14px;',
      '  font-weight: 600; padding: 12px 16px; border-radius: 11px;',
      '  border: 1px solid transparent; }',
      '.yes { background: #6C7BFF; color: #0E0E10; }',
      '.yes:hover { background: #808DFF; }',
      '.no { background: transparent; color: #F3F3F4; border-color: #2C2C31; }',
      '.no:hover { border-color: #4A4A52; }',
      '.foot { font-size: 11px; color: #6D6D75; text-align: center; margin: -4px 0 0; }',
      '</style>',
      '<div class="wrap">',
      '  <div class="gate" role="dialog" aria-modal="true">',
      '    <span class="eyebrow">Before you watch</span>',
      '    <p class="head">Do you want to watch this?</p>',
      '    <div class="video">',
      '      <span class="vtitle" id="t"></span>',
      '      <span class="vsub" id="m"></span>',
      '    </div>',
      '    <div class="row">',
      '      <button type="button" class="btn yes" id="y">Yes</button>',
      '      <button type="button" class="btn no" id="n">No</button>',
      '    </div>',
      '    <p class="foot">Enter for yes, Esc for no</p>',
      '  </div>',
      '</div>'
    ].join('\n');

    (document.body || document.documentElement).appendChild(host);
    return host;
  }

  const fmt = (s) => {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h
      ? h + ':' + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0')
      : m + ':' + String(x).padStart(2, '0');
  };

  function ask(item) {
    const sh = ensureGate().shadowRoot;
    const wrap = sh.querySelector('.wrap');
    const yesBtn = sh.getElementById('y');
    const noBtn = sh.getElementById('n');

    sh.getElementById('t').textContent = item.title;
    sh.getElementById('m').textContent =
      [item.channel, item.durationSec ? fmt(item.durationSec) : null]
        .filter(Boolean).join(' · ');
    wrap.classList.add('on');

    return new Promise(resolve => {
      const done = (val) => {
        wrap.classList.remove('on');
        yesBtn.onclick = null;
        noBtn.onclick = null;
        wrap.onclick = null;
        document.removeEventListener('keydown', onKey, true);
        resolve(val);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(true); }
      };
      yesBtn.onclick = () => done(true);
      noBtn.onclick = () => done(false);
      wrap.onclick = (e) => { if (e.target === wrap) done(false); };
      document.addEventListener('keydown', onKey, true);
    });
  }

  document.addEventListener('click', async (e) => {
    if (bypass || !settings || !settings.enabled) return;
    if (settings.gateMode === 'off') return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;

    // The feedback buttons live inside cards; they must never trip the gate.
    if (e.target.closest && e.target.closest('.dlb-fb')) return;

    const a = e.target.closest && e.target.closest('a[href*="/watch"], a[href*="/shorts/"]');
    if (!a) return;

    const id = videoIdFrom(a.getAttribute('href'));
    if (!id || confirmed.has(id)) return;

    const card = a.closest(CARD_SELECTOR);
    const item = (card && card._dlbItem) || {
      id,
      title: (a.getAttribute('title') || a.textContent || '').trim() || '(untitled)',
      channel: '',
      durationSec: 0,
      isShort: (a.getAttribute('href') || '').includes('/shorts/')
    };
    const res = (card && card._dlbRes) || {};

    e.preventDefault();
    e.stopImmediatePropagation();

    const yes = await ask(item);
    await send({
      type: 'FC_FEEDBACK',
      action: yes ? 'gateYes' : 'gateNo',
      item: { ...item, tags: res.tags, scoreAtDecision: res.score, position: res.position }
    });

    if (yes) {
      confirmed.add(id);
      bypass = true;
      a.click();                            // let YouTube's own router handle it
      setTimeout(() => { bypass = false; }, 800);
    }
    // A "no" changes nothing on the page. Declining to watch right now is not a
    // verdict on the video, so it must not make it disappear.
  }, true);

  // -------------------------------------------------------------- lifecycle

  function applyTheme() {
    document.documentElement.setAttribute('data-dlb-theme', (settings && settings.theme) || 'auto');
  }

  function resetPage() {
    document.querySelectorAll('[data-dlb-done]').forEach(el => delete el.dataset[MARK]);
    document.querySelectorAll('.dlb-shelf-gone').forEach(el => el.classList.remove('dlb-shelf-gone'));
    counted.clear();
    seenRanked = 0;
    seenRemoved = 0;
    seenStrong = 0;
  }

  async function init() {
    const r = await send({ type: 'FC_GET_SETTINGS' });
    settings = (r && r.settings) || {
      enabled: true, gateMode: 'all', showScores: false, showBanner: true,
      reorder: true, hideShorts: true, theme: 'auto'
    };
    if (r && r.topics) topics = r.topics.map(t => ({ id: t.id, label: t.label }));

    const h = await send({ type: 'FC_HEALTH' });
    if (h && h.health) health = h.health;
    applyTheme();

    // Our own badges and button strips are DOM additions too. Reacting to them
    // would rescan on every card we decorate, for no new information.
    const ours = (node) =>
      node.nodeType === 1 &&
      (node.id.startsWith('dlb-') ||
        [...node.classList].some(c => c.startsWith('dlb-')));

    const onlyOurs = (records) => records.every(rec =>
      [...rec.addedNodes].every(ours) && [...rec.removedNodes].every(ours));

    new MutationObserver((records) => {
      if (onlyOurs(records)) return;
      queueScan();
    }).observe(document.documentElement, { childList: true, subtree: true });

    window.addEventListener('yt-navigate-finish', () => { resetPage(); queueScan(); });

    chrome.storage.onChanged.addListener((ch) => {
      if (!ch.fc_settings) return;
      settings = ch.fc_settings.newValue;
      if (settings.topics) topics = settings.topics.map(t => ({ id: t.id, label: t.label }));
      applyTheme();
      document.querySelectorAll(CARD_SELECTOR).forEach(clearVerdict);
      resetPage();
      queueScan();
    });

    queueScan();
  }

  init();
})();
