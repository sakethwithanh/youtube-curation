import { FALLBACK_MODELS } from './lib/groq.js';
import { DEFAULT_TOPICS, toId } from './lib/topics.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise(r => chrome.runtime.sendMessage(msg, r));
const lines = (s) => s.split('\n').map(x => x.trim()).filter(Boolean);
const commas = (s) => s.split(/[,\n]/).map(x => x.trim().toLowerCase()).filter(Boolean);
const pct = (x) => Math.round(x * 100) + '%';

let settings = null;
let draftTopics = [];

function flash(text, kind = 'ok') {
  const m = $('msg');
  m.textContent = text;
  m.className = 'msg ' + kind;
  setTimeout(() => { if (m.textContent === text) m.textContent = ''; }, 5000);
}

// --------------------------------------------------------------- topic editor

function renderTopics() {
  const host = $('topicList');
  host.textContent = '';

  if (!draftTopics.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'No topics. The tagger still works, it just has less context.';
    host.appendChild(p);
    return;
  }

  draftTopics.forEach((t, i) => {
    const box = document.createElement('div');
    box.className = 'topic';

    const head = document.createElement('div');
    head.className = 'topic-head';

    const name = document.createElement('input');
    name.type = 'text';
    name.value = t.label;
    name.placeholder = 'Topic name, e.g. Systems design';
    name.addEventListener('input', () => { draftTopics[i].label = name.value; });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'small danger';
    del.textContent = 'Remove';
    del.addEventListener('click', () => { draftTopics.splice(i, 1); renderTopics(); });

    head.append(name, del);

    const kwLabel = document.createElement('span');
    kwLabel.className = 'hint';
    kwLabel.textContent = 'Keywords, comma separated. A video matches on any one of them.';

    const kw = document.createElement('textarea');
    kw.value = (t.keywords || []).join(', ');
    kw.placeholder = 'kubernetes, distributed systems, consensus, raft';
    kw.addEventListener('input', () => { draftTopics[i].keywords = commas(kw.value); });

    box.append(head, kwLabel, kw);
    host.appendChild(box);
  });
}

$('addTopic').addEventListener('click', () => {
  draftTopics.push({ id: 'topic-' + (draftTopics.length + 1), label: '', keywords: [] });
  renderTopics();
});

$('resetTopics').addEventListener('click', () => {
  draftTopics = DEFAULT_TOPICS.map(t => ({ ...t, keywords: [...t.keywords] }));
  renderTopics();
  flash('Defaults restored in the editor. Press Save topics to apply.');
});

$('saveTopics').addEventListener('click', async () => {
  const clean = draftTopics
    .map(t => ({ label: String(t.label || '').trim(), keywords: (t.keywords || []).filter(Boolean) }))
    .filter(t => t.label && t.keywords.length)
    .map(t => ({ id: toId(t.label), label: t.label, keywords: t.keywords }));

  if (!clean.length) return flash('Every topic needs a name and at least one keyword.', 'err');
  const dropped = draftTopics.length - clean.length;

  const r = await send({ type: 'FC_SET_TOPICS', topics: clean });
  if (!r || !r.ok) return flash('Failed: ' + (r && r.error), 'err');

  draftTopics = r.topics.map(t => ({ ...t, keywords: [...(t.keywords || [])] }));
  renderTopics();
  flash(`Saved ${clean.length} topics.` + (dropped ? ` ${dropped} incomplete skipped.` : ''));
});

// ------------------------------------------------------------- tagger status

const DOT = {
  live: '#4ADE80', untested: '#FFB020', limited: '#FFB020',
  'no-key': '#FF6B6B', 'bad-key': '#FF6B6B', 'bad-model': '#FF6B6B',
  error: '#FF6B6B', off: '#6D6D75'
};

const HEAD = {
  live: 'Groq is tagging your feed',
  untested: 'Key saved, not called yet',
  limited: 'Rate limited, ranking locally',
  'no-key': 'Not connected, no semantic tags',
  'bad-key': 'Groq rejected the key',
  'bad-model': 'That model is not available',
  error: 'Groq is failing, ranking locally',
  off: 'Local only, by choice'
};

function paintJudge(health) {
  if (!health) return;
  $('judgeDot').style.background = DOT[health.state] || '#6D6D75';
  $('judgeHead').textContent = HEAD[health.state] || health.state;
  $('judgeMsg').textContent = health.message +
    (health.paused > 0 ? ` Retrying in ${Math.ceil(health.paused / 1000)}s.` : '');
  $('setup').style.display = health.state === 'no-key' ? 'flex' : 'none';
}

async function refreshJudge() {
  const r = await send({ type: 'FC_HEALTH' });
  if (r && r.ok) paintJudge(r.health);
}

/** One click from "no key" to "tagging", so setup cannot be left half-done. */
$('setupGo').addEventListener('click', async () => {
  const key = $('setupKey').value.trim();
  const msg = $('setupMsg');
  const show = (t, cls) => { msg.textContent = t; msg.className = 'msg ' + cls; };

  if (!key) return show('Paste a key first.', 'err');
  show('Checking the key...', 'ok');

  const models = await send({ type: 'FC_GROQ_MODELS', key });
  if (!models.live) return show('Groq would not accept that key: ' + models.error, 'err');

  const model = models.models.includes(settings.groqModel)
    ? settings.groqModel
    : (models.models.find(m => /8b-instant/.test(m)) || models.models[0]);

  show('Key works. Testing a real tagging call...', 'ok');
  const test = await send({ type: 'FC_GROQ_TEST', key, model });
  if (!test.ok) return show('Key accepted but the call failed: ' + test.error, 'err');

  await send({ type: 'FC_SET_SETTINGS', patch: { groqKey: key, groqModel: model, scorer: 'hybrid' } });
  show(`Connected. The postgres video scored ${test.good}% and tagged as ` +
       `${(test.goodTags || []).join(', ') || 'nothing'}. The vlog scored ${test.junk}%.`, 'ok');
  flash('Groq connected. Reload your YouTube tab.');
  await loadUI();
});

$('judgeTest').addEventListener('click', async () => {
  $('judgeMsg').textContent = 'Testing...';
  const r = await send({ type: 'FC_GROQ_TEST', key: $('key').value.trim(), model: $('model').value });
  if (r.ok) {
    flash(`Replied in ${r.ms}ms. Postgres video ${r.good}% [${(r.goodTags || []).join(', ')}], vlog ${r.junk}%.`);
  } else {
    flash('Test failed: ' + r.error, 'err');
  }
  refreshJudge();
});

// ----------------------------------------------------------------- model list

function fillModels(models, selected, live) {
  const sel = $('model');
  sel.textContent = '';
  const list = [...new Set([...(models || []), selected].filter(Boolean))];
  for (const id of list) {
    const o = document.createElement('option');
    o.value = id;
    o.textContent = id;
    sel.appendChild(o);
  }
  sel.value = selected || list[0] || '';
  $('modelHint').textContent = live
    ? `${list.length} models loaded live from your Groq account.`
    : 'Built-in list. Enter a key and press Refresh list for what your account can use.';
}

async function refreshModels(showMsg = true) {
  const key = $('key').value.trim();
  if (!key) {
    fillModels(FALLBACK_MODELS, $('model').value || settings.groqModel, false);
    if (showMsg) flash('Enter an API key first.', 'err');
    return;
  }
  if (showMsg) flash('Loading models...');
  const r = await send({ type: 'FC_GROQ_MODELS', key });
  fillModels(r.models, $('model').value || settings.groqModel, r.live);
  if (showMsg) flash(r.live ? 'Model list updated.' : 'Could not reach Groq: ' + r.error, r.live ? 'ok' : 'err');
}

// ----------------------------------------------------------- learned profile

function renderProfile(profile) {
  const host = $('tagList');
  host.textContent = '';

  if (!profile.tags.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Nothing yet. Press Interested on a few videos and this fills in.';
    host.appendChild(p);
  }

  for (const t of profile.tags) {
    const chip = document.createElement('span');
    chip.className = 'tagchip ' + (t.weight >= 0 ? 'pos' : 'neg');

    const name = document.createElement('span');
    name.textContent = t.tag;

    const w = document.createElement('span');
    w.className = 'w';
    w.textContent = (t.weight > 0 ? '+' : '') + t.weight.toFixed(2);
    w.title = `seen ${t.seen} time(s)`;

    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Forget this tag';
    del.addEventListener('click', async () => {
      const r = await send({ type: 'FC_FORGET_TAG', tag: t.tag });
      if (r && r.ok) { renderProfile(r.profile); flash('Forgot "' + t.tag + '".'); }
    });

    chip.append(name, w, del);
    host.appendChild(chip);
  }

  const bars = $('channelBars');
  bars.textContent = '';
  if (!profile.channels.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'No channel history yet.';
    bars.appendChild(p);
  }
  for (const c of profile.channels) {
    const row = document.createElement('div');
    row.className = 'bar';

    const lab = document.createElement('span');
    lab.className = 'bar-label';
    lab.textContent = c.name;
    lab.title = c.name;

    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    fill.style.width = Math.round(c.mean * 100) + '%';
    track.appendChild(fill);

    const val = document.createElement('span');
    val.className = 'bar-val';
    val.textContent = pct(c.mean) + ' · ' + c.n;
    val.title = `${c.n} piece(s) of feedback`;

    row.append(lab, track, val);
    bars.appendChild(row);
  }
}

async function loadStats() {
  const r = await send({ type: 'FC_STATS' });
  if (!r || !r.ok) return;

  const cards = [
    [r.stats.interested, 'interested'],
    [r.stats.notInterested, 'not for me'],
    [r.stats.notChannel, 'channels blocked'],
    [r.stats.nativeOk, 'confirmed by YouTube'],
    [r.stats.yes, 'played'],
    [r.stats.no, 'declined at the gate'],
    [r.vocabSize, 'tags known']
  ];
  $('statcards').textContent = '';
  for (const [val, label] of cards) {
    const d = document.createElement('div');
    d.className = 'statcard';
    const b = document.createElement('b');
    b.textContent = Number(val || 0).toLocaleString();
    const s = document.createElement('span');
    s.textContent = label;
    d.append(b, s);
    $('statcards').appendChild(d);
  }

  renderProfile(r.profile);

  // The honest measure: of the videos you engaged with, how many had the ranker
  // already put above the halfway mark?
  if (r.agreement == null || r.agreementN < 5) {
    $('agreementText').textContent =
      `Not enough feedback yet to say (${r.agreementN || 0} of 5 needed). ` +
      'Press Interested on a handful of videos.';
  } else {
    $('agreementText').textContent =
      `The ranker already liked ${pct(r.agreement)} of the ${r.agreementN} videos you chose. ` +
      (r.agreement < 0.5
        ? 'Below half means it is still fighting you. Keep giving feedback, or widen exploration.'
        : 'Above half means it is broadly agreeing with you.');
  }

  const okN = r.stats.nativeOk;
  const unc = r.stats.nativeUnconfirmed;
  const bad = r.stats.nativeFail;
  const sent = okN + unc + bad;
  const nat = $('nativeText');

  if (sent === 0) {
    nat.textContent = 'Nothing sent to YouTube yet. Press "Not for me" or ' +
      '"Never this channel" on a video, and this will report whether YouTube confirmed it.';
  } else {
    let t = `${okN} of ${sent} confirmed by YouTube's own toast`;
    if (unc) t += `, ${unc} clicked but unconfirmed`;
    if (bad) t += `, ${bad} failed outright`;
    t += '.';
    if (r.lastNativeToast) t += ` Last confirmation: "${r.lastNativeToast}".`;
    if (bad + unc > okN && r.lastNativeError) {
      t += ` Most recent problem: ${r.lastNativeError}.` +
        ' If nearly all are failing, your YouTube is probably not in English, so override the menu labels.';
    }
    nat.textContent = t;
  }

  if (r.health) paintJudge(r.health);
}

$('resetProfile').addEventListener('click', async () => {
  if (!confirm('Forget every tag weight and channel history? Settings and topics stay.')) return;
  const r = await send({ type: 'FC_RESET_PROFILE' });
  if (r && r.ok) { renderProfile(r.profile); flash('Profile cleared.'); loadStats(); }
});

// ---------------------------------------------------------------------- load

async function loadUI() {
  const got = await send({ type: 'FC_GET_SETTINGS' });
  settings = got.settings;
  draftTopics = (got.topics || DEFAULT_TOPICS).map(t => ({ ...t, keywords: [...(t.keywords || [])] }));
  renderTopics();

  $('enabled').checked = settings.enabled;
  $('reorder').checked = settings.reorder !== false;
  $('showBanner').checked = settings.showBanner !== false;
  $('showScores').checked = !!settings.showScores;
  $('gate').checked = settings.gateMode !== 'off';
  $('nativeFeedback').checked = settings.nativeFeedback !== false;
  $('nativeInterested').value = settings.nativeInterested || 'none';
  $('shorts').checked = !!settings.hideShorts;
  $('theme').value = settings.theme || 'auto';
  $('promote').value = settings.promoteFraction ?? 0.25;
  $('demote').value = settings.demoteFraction ?? 0.35;
  $('explore').value = settings.exploreRate ?? 0.15;
  $('block').value = (settings.channelBlock || []).join('\n');
  $('allow').value = (settings.channelAllow || []).join('\n');
  $('scorer').value = settings.scorer;
  $('key').value = settings.groqKey || '';
  $('batch').value = settings.groqBatchSize;
  $('weight').value = settings.groqLabelWeight;
  syncSliders();

  fillModels(FALLBACK_MODELS, settings.groqModel, false);
  if (settings.groqKey) refreshModels(false);

  const seeds = (await send({ type: 'FC_GET_SEEDS' })).seeds;
  $('pos').value = (seeds.positive || []).join('\n');
  $('neg').value = (seeds.negative || []).join('\n');
  $('posTok').value = (seeds.positiveTokens || []).join('\n');
  $('negTok').value = (seeds.negativeTokens || []).join('\n');

  loadStats();
  refreshJudge();
}

function syncSliders() {
  $('promoteOut').textContent = pct($('promote').value);
  $('demoteOut').textContent = pct($('demote').value);
  $('exploreOut').textContent = pct($('explore').value);
}

// ------------------------------------------------------------------- actions

async function save() {
  const promote = Number($('promote').value);
  let demote = Number($('demote').value);
  // Overlapping bands would make a card both promoted and demoted.
  if (promote + demote > 0.95) demote = Math.max(0, 0.95 - promote);

  const patch = {
    enabled: $('enabled').checked,
    reorder: $('reorder').checked,
    showBanner: $('showBanner').checked,
    showScores: $('showScores').checked,
    gateMode: $('gate').checked ? 'all' : 'off',
    nativeFeedback: $('nativeFeedback').checked,
    nativeInterested: $('nativeInterested').value,
    hideShorts: $('shorts').checked,
    theme: $('theme').value,
    promoteFraction: promote,
    demoteFraction: demote,
    exploreRate: Number($('explore').value),
    channelBlock: lines($('block').value),
    channelAllow: lines($('allow').value),
    scorer: $('scorer').value,
    groqKey: $('key').value.trim(),
    groqModel: $('model').value,
    groqBatchSize: Math.max(5, Math.min(50, Number($('batch').value) || 20)),
    groqLabelWeight: Math.max(0, Math.min(2, Number($('weight').value) || 0.5))
  };

  const r = await send({ type: 'FC_SET_SETTINGS', patch });
  settings = r.settings;
  if (r.health) paintJudge(r.health);
  $('demote').value = demote;
  syncSliders();
  flash('Saved. Reload your YouTube tab.');
}

['promote', 'demote', 'explore'].forEach(id => $(id).addEventListener('input', syncSliders));

$('save').addEventListener('click', save);
$('refresh').addEventListener('click', () => refreshModels(true));

$('test').addEventListener('click', async () => {
  flash('Testing...');
  const r = await send({ type: 'FC_GROQ_TEST', key: $('key').value.trim(), model: $('model').value });
  if (!r.ok) return flash('Failed: ' + r.error, 'err');
  flash(`Works in ${r.ms}ms. Postgres ${r.good}% [${(r.goodTags || []).join(', ')}], vlog ${r.junk}%.`);
  refreshJudge();
});

$('saveSeeds').addEventListener('click', async () => {
  const r = await send({
    type: 'FC_SET_SEEDS',
    seeds: {
      positive: lines($('pos').value),
      negative: lines($('neg').value),
      positiveTokens: lines($('posTok').value),
      negativeTokens: lines($('negTok').value)
    }
  });
  flash(`Retrained on ${r.retrained.labels} pieces of feedback.`);
  loadStats();
});

$('retrain').addEventListener('click', async () => {
  const r = await send({ type: 'FC_RETRAIN' });
  flash(`Retrained on ${r.retrained.labels} pieces of feedback.`);
  loadStats();
});

$('clearCache').addEventListener('click', async () => {
  await send({ type: 'FC_CLEAR_CACHE' });
  flash('Tag cache cleared. The next scroll re-tags everything.');
  loadStats();
});

$('export').addEventListener('click', async () => {
  const r = await send({ type: 'FC_EXPORT' });
  const data = { ...r.data };
  if (data.fc_settings) data.fc_settings = { ...data.fc_settings, groqKey: '<redacted>' };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = 'deliberate-export.json';
  a.click();
  URL.revokeObjectURL(url);
});

$('reset').addEventListener('click', async () => {
  if (!confirm('Delete everything: profile, topics, feedback history, cache and settings?')) return;
  await send({ type: 'FC_RESET' });
  flash('Reset done.');
  loadUI();
});

loadUI();
