/* Deliberate - service worker.

   This ranks. It does not gate. Nothing is removed on the strength of a score,
   because a wrongly removed video produces no signal and can never be corrected.
   The only removals are rules you set yourself: blocked channels, and Shorts.

   Evidence sources, blended in lib/profile.js:
     text     local logistic regression over the title
     tags     learned affinity, from Groq's semantic tags
     channel  a Beta posterior per channel
     topic    matches one of your declared topics
     quality  Groq's judgement of substance
*/

import { LogReg, featurize, DIM } from './lib/model.js';
import {
  DEFAULT_POSITIVE, DEFAULT_NEGATIVE,
  DEFAULT_POSITIVE_TOKENS, DEFAULT_NEGATIVE_TOKENS,
  DEFAULT_SETTINGS
} from './lib/seeds.js';
import { analyze, listModels, ping, FALLBACK_MODELS } from './lib/groq.js';
import { DEFAULT_TOPICS, matchTopic } from './lib/topics.js';
import {
  blankProfile, decay, learn, rank, explorationBonus, summarise
} from './lib/profile.js';

const K = {
  model: 'fc_model',
  settings: 'fc_settings',
  labels: 'fc_labels',       // ring buffer of feedback, for retrain and replay
  cache: 'fc_cache',         // videoId -> { q, tags, r, ts }
  stats: 'fc_stats',
  seeds: 'fc_seeds',
  profile: 'fc_profile',
  vocab: 'fc_vocab'          // controlled tag vocabulary, grown by Groq
};

const MAX_LABELS = 2000;
const MAX_CACHE = 8000;
const MAX_VOCAB = 400;
const CLICK_WEIGHT = 1.0;

// Cold-start hyperparameters for the text model, grid-searched in eval.mjs.
const SEED_LR = 0.3;
const SEED_EPOCHS = 90;
const TOKEN_SEED_WEIGHT = 0.7;

const BLANK_STATS = {
  yes: 0, no: 0, interested: 0, notInterested: 0, notChannel: 0,
  ranked: 0, explored: 0, groqCalls: 0, cacheHits: 0, removedByRule: 0,
  nativeOk: 0, nativeUnconfirmed: 0, nativeFail: 0
};

let model = null;
let settings = null;
let seeds = null;
let cache = null;
let profile = null;
let vocab = null;
let groqPausedUntil = 0;
let lastNativeError = null;
let lastNativeToast = null;

let health = {
  state: 'unknown',
  message: '',
  lastOkAt: 0,
  lastErrorAt: 0,
  jsonMode: true
};

const topics = () =>
  (settings.topics && settings.topics.length ? settings.topics : DEFAULT_TOPICS);

// -------------------------------------------------------------- groq health

function noteGroqFailure(e) {
  const msg = String(e.message || e);
  let state = 'error';
  let pauseMs = 60000;

  if (e.noKey) { state = 'no-key'; pauseMs = 0; }
  else if (e.badKey) { state = 'bad-key'; pauseMs = 10 * 60000; }
  else if (e.badModel) { state = 'bad-model'; pauseMs = 10 * 60000; }
  else if (e.rateLimited) { state = 'limited'; pauseMs = (e.retryAfter || 30) * 1000; }
  else if (e.timeout) { state = 'error'; pauseMs = 30000; }

  health = { state, message: msg, lastOkAt: health.lastOkAt, lastErrorAt: Date.now(), jsonMode: health.jsonMode };
  groqPausedUntil = Date.now() + pauseMs;
  console.warn('[deliberate] Groq ' + state + ': ' + msg);
}

function groqHealth() {
  const paused = Math.max(0, groqPausedUntil - Date.now());

  if (settings.scorer === 'local') {
    return { state: 'off', message: 'Ranking with the local model only, by choice.', usingGroq: false, paused };
  }
  if (!settings.groqKey) {
    return { state: 'no-key', message: 'No Groq API key yet, so there are no semantic tags.', usingGroq: false, paused };
  }
  if (health.state === 'live' && !paused) {
    return {
      state: 'live',
      message: 'Groq is tagging and scoring with ' + settings.groqModel +
               (health.jsonMode ? '' : ' (plain mode, model has no JSON mode)'),
      usingGroq: true, paused, lastOkAt: health.lastOkAt
    };
  }
  if (health.state === 'unknown') {
    return { state: 'untested', message: 'Key set, not called yet. Press Test, or open YouTube.', usingGroq: true, paused };
  }
  return { state: health.state, message: health.message, usingGroq: false, paused, lastOkAt: health.lastOkAt };
}

async function needsSetup() {
  const got = await chrome.storage.local.get(K.settings);
  return !got[K.settings] || !got[K.settings].groqKey;
}

// ------------------------------------------------------------------ storage

async function load() {
  const got = await chrome.storage.local.get(Object.values(K));
  settings = { ...DEFAULT_SETTINGS, ...(got[K.settings] || {}) };
  seeds = got[K.seeds] || {
    positive: DEFAULT_POSITIVE,
    negative: DEFAULT_NEGATIVE,
    positiveTokens: DEFAULT_POSITIVE_TOKENS,
    negativeTokens: DEFAULT_NEGATIVE_TOKENS
  };
  cache = got[K.cache] || {};
  profile = decay(got[K.profile] || blankProfile(), Date.now());
  vocab = got[K.vocab] || [];

  if (got[K.model]) {
    model = LogReg.fromJSON(got[K.model]);
  } else {
    model = new LogReg(DIM, { lr: SEED_LR });
    trainSeeds();
    await chrome.storage.local.set({ [K.model]: model.toJSON() });
  }
  pruneCache();
}

const debounced = (fn, ms) => {
  let t = null;
  return () => { clearTimeout(t); t = setTimeout(fn, ms); };
};

const saveModel = debounced(() => chrome.storage.local.set({ [K.model]: model.toJSON() }), 1500);
const saveCache = debounced(() => { pruneCache(); chrome.storage.local.set({ [K.cache]: cache }); }, 2000);
const saveProfile = debounced(() => chrome.storage.local.set({ [K.profile]: profile }), 800);
const saveVocab = debounced(() => chrome.storage.local.set({ [K.vocab]: vocab }), 3000);

function pruneCache() {
  const keys = Object.keys(cache);
  if (keys.length <= MAX_CACHE) return;
  keys.sort((a, b) => cache[a].ts - cache[b].ts);
  for (const id of keys.slice(0, keys.length - MAX_CACHE)) delete cache[id];
}

/** Grow the controlled vocabulary, most-recent-wins when it overflows. */
function addToVocab(tags) {
  let added = 0;
  for (const t of tags) {
    if (vocab.includes(t)) continue;
    vocab.push(t);
    added++;
  }
  if (vocab.length > MAX_VOCAB) vocab = vocab.slice(vocab.length - MAX_VOCAB);
  if (added) saveVocab();
}

// ----------------------------------------------------------------- training

/**
 * Seeds train WITHOUT a duration. Giving positives one duration and negatives
 * another lets the model separate them on that slot alone, and it then
 * mis-scores every real video sharing the bucket.
 */
function trainSeeds(epochs = SEED_EPOCHS) {
  const posTok = seeds.positiveTokens || DEFAULT_POSITIVE_TOKENS;
  const negTok = seeds.negativeTokens || DEFAULT_NEGATIVE_TOKENS;
  for (let e = 0; e < epochs; e++) {
    for (const t of seeds.positive) model.update(featurize({ title: t }), 1, 1);
    for (const t of seeds.negative) model.update(featurize({ title: t }), 0, 1);
    for (const t of posTok) model.update(featurize({ title: t }), 1, TOKEN_SEED_WEIGHT);
    for (const t of negTok) model.update(featurize({ title: t }), 0, TOKEN_SEED_WEIGHT);
  }
}

async function retrain() {
  const got = await chrome.storage.local.get(K.labels);
  const labels = got[K.labels] || [];
  model = new LogReg(DIM, { lr: SEED_LR });
  trainSeeds();
  for (let e = 0; e < 2; e++) {
    for (const l of labels) {
      if (l.y === null || l.y === undefined) continue;
      model.update(featurize(l.item), l.y, CLICK_WEIGHT);
    }
  }
  await chrome.storage.local.set({ [K.model]: model.toJSON() });
  return { seen: model.seen, labels: labels.length };
}

// ----------------------------------------------------------------- feedback

const FEEDBACK = {
  interested: { y: 1, kind: 'interested', stat: 'interested' },
  notInterested: { y: 0, kind: 'notInterested', stat: 'notInterested' },
  notChannel: { y: 0, kind: 'notChannel', stat: 'notChannel' },
  gateYes: { y: 1, kind: 'gateYes', stat: 'yes' },
  gateNo: { y: null, kind: 'gateNo', stat: 'no' }
};

/**
 * One piece of feedback. Note gateNo trains the profile but NOT the text model
 * with y=0: declining to watch right now is not evidence the video is bad, and
 * treating it as such is how a ranker learns to bury things you actually like.
 */
async function recordFeedback(item, action) {
  const spec = FEEDBACK[action];
  if (!spec) return { error: 'unknown action ' + action };

  const hit = cache[item.id];
  const full = { ...item, tags: item.tags || (hit && hit.tags) || [] };

  if (spec.y !== null) {
    model.update(featurize(full), spec.y, CLICK_WEIGHT);
    saveModel();
  }

  learn(profile, full, spec.kind, Date.now());
  saveProfile();

  const got = await chrome.storage.local.get([K.labels, K.stats]);
  const labels = got[K.labels] || [];
  labels.push({
    item: stripItem(full),
    action,
    y: spec.y,
    tags: full.tags,
    scoreAtDecision: item.scoreAtDecision ?? null,
    position: item.position ?? null,      // for position-bias correction later
    ts: Date.now()
  });
  if (labels.length > MAX_LABELS) labels.splice(0, labels.length - MAX_LABELS);

  const stats = { ...BLANK_STATS, ...(got[K.stats] || {}) };
  stats[spec.stat]++;

  await chrome.storage.local.set({ [K.labels]: labels, [K.stats]: stats });
  return { stats, profile: summarise(profile, 6) };
}

const stripItem = (it) => ({
  id: it.id, title: it.title, channel: it.channel,
  durationSec: it.durationSec, isShort: !!it.isShort
});

async function bumpStats(patch) {
  const got = await chrome.storage.local.get(K.stats);
  const stats = { ...BLANK_STATS, ...(got[K.stats] || {}) };
  for (const [k, v] of Object.entries(patch)) stats[k] = (stats[k] || 0) + v;
  await chrome.storage.local.set({ [K.stats]: stats });
}

// ------------------------------------------------------------------ ranking

/** The only removals in the system, and both are rules you wrote yourself. */
function userRule(item) {
  const ch = String(item.channel || '').toLowerCase().trim();
  if (ch && (settings.channelBlock || []).some(c => c && ch.includes(c.toLowerCase()))) {
    return 'blocked channel';
  }
  if (settings.hideShorts && item.isShort) return 'short';
  return null;
}

const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

/**
 * Score a batch. Returns a tier for display, never a removal:
 *   strong  - rank it up
 *   normal  - leave it alone
 *   weak    - move it toward the end of the loaded feed
 *   explore - uncertain, deliberately shown high so it can be judged
 */
async function scoreItems(items) {
  const tp = topics();
  const out = new Map();
  const needGroq = [];

  for (const item of items) {
    const removed = userRule(item);
    if (removed) {
      out.set(item.id, { id: item.id, remove: true, reason: removed });
      continue;
    }
    const hit = cache[item.id];
    if (hit) {
      item.tags = hit.tags || [];
      item.quality = hit.q;
      item.groqReason = hit.r;
    } else {
      needGroq.push(item);
    }
  }
  const ruled = [...out.values()].length;
  if (ruled) bumpStats({ removedByRule: ruled });

  const cacheHits = items.length - ruled - needGroq.length;
  if (cacheHits > 0) bumpStats({ cacheHits });

  const groqOn =
    settings.scorer !== 'local' && settings.groqKey && Date.now() > groqPausedUntil;

  if (needGroq.length && groqOn) {
    for (const batch of chunk(needGroq, Math.max(5, settings.groqBatchSize))) {
      try {
        const res = await analyze(batch, {
          key: settings.groqKey,
          model: settings.groqModel,
          topics: tp,
          vocab
        });
        await bumpStats({ groqCalls: 1 });
        health = {
          state: 'live',
          message: 'Tagging with ' + settings.groqModel,
          lastOkAt: Date.now(),
          lastErrorAt: health.lastErrorAt,
          jsonMode: res.jsonMode !== false
        };

        batch.forEach((item, i) => {
          const got = res.get(i);
          if (!got) return;
          item.tags = got.tags;
          item.quality = got.quality;
          item.groqReason = got.reason;
          cache[item.id] = { q: got.quality, tags: got.tags, r: got.reason, ts: Date.now() };
          addToVocab(got.tags);
          // Distil Groq's substance judgement into the local text model, so the
          // local ranker keeps improving even when the key is gone.
          model.update(featurize(item), got.quality, settings.groqLabelWeight);
        });
        saveCache();
        saveModel();
      } catch (e) {
        noteGroqFailure(e);
        break;
      }
    }
  }

  // Rank everything that survived the rules, Groq or not.
  const scored = [];
  for (const item of items) {
    if (out.has(item.id)) continue;
    const topic = matchTopic(item, tp);
    const textScore = model.predict(featurize(item));
    const r = rank(profile, item, {
      textScore,
      quality: item.quality,
      topicMatch: !!topic
    });
    scored.push({ item, topic, ...r });
  }

  // Exploration: uncertain items get a random lift so the feed keeps testing
  // subjects the profile has no opinion about. Deterministic per video id, so a
  // card does not jump around between scans of the same page.
  const rate = settings.exploreRate ?? 0.15;
  let explored = 0;
  for (const s of scored) {
    s.rankScore = s.score;
    if (rate <= 0) continue;
    const rnd = hashUnit(s.item.id);
    if (rnd < rate) {
      s.explore = true;
      s.rankScore = Math.min(0.99, s.score + Math.abs(explorationBonus(s.confidence, rnd / rate)) * 0.5);
      explored++;
    }
  }
  if (explored) bumpStats({ explored });
  if (scored.length) bumpStats({ ranked: scored.length });

  // Tier by percentile within this batch, not by an absolute threshold: a
  // fixed cutoff is what silently buried good videos before.
  const sorted = [...scored].sort((a, b) => b.rankScore - a.rankScore);
  const weakFrom = Math.ceil(sorted.length * (1 - (settings.demoteFraction ?? 0.35)));
  const strongTo = Math.floor(sorted.length * (settings.promoteFraction ?? 0.25));

  sorted.forEach((s, idx) => {
    let tier = 'normal';
    if (s.explore) tier = 'explore';
    else if (idx < strongTo) tier = 'strong';
    else if (idx >= weakFrom) tier = 'weak';

    out.set(s.item.id, {
      id: s.item.id,
      remove: false,
      tier,
      score: s.score,
      rankScore: s.rankScore,
      confidence: s.confidence,
      tags: s.item.tags || [],
      topic: s.topic,
      reason: s.item.groqReason || null,
      parts: s.parts,
      channelSeen: s.channelSeen
    });
  });

  return items.map(i => out.get(i.id)).filter(Boolean);
}

/** Stable pseudo-random in [0,1) from a video id. */
function hashUnit(id) {
  let h = 0x811c9dc5;
  const s = String(id);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return ((h >>> 0) % 100000) / 100000;
}

// -------------------------------------------------------------- message bus

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || !msg.type) return;

  (async () => {
    if (!model) await load();

    switch (msg.type) {
      case 'FC_SCORE':
        reply({
          ok: true,
          results: await scoreItems(msg.items),
          settings,
          topics: topics().map(t => ({ id: t.id, label: t.label })),
          health: groqHealth()
        });
        break;

      case 'FC_FEEDBACK':
        reply({ ok: true, ...(await recordFeedback(msg.item, msg.action)) });
        break;

      // Native menu automation is language- and layout-dependent, so its
      // success rate is tracked rather than assumed.
      case 'FC_NATIVE_RESULT':
        // Confirmed means YouTube showed its own toast. Anything less is not
        // counted as a success, so a broken automation cannot look healthy.
        await bumpStats(
          !msg.ok ? { nativeFail: 1 }
            : msg.confirmed ? { nativeOk: 1 }
              : { nativeUnconfirmed: 1 });
        if (!msg.ok || !msg.confirmed) lastNativeError = msg.why || 'unknown';
        if (msg.toast) lastNativeToast = msg.toast;
        reply({ ok: true });
        break;

      case 'FC_HEALTH':
        reply({ ok: true, health: groqHealth() });
        break;

      case 'FC_OPEN_OPTIONS':
        chrome.runtime.openOptionsPage();
        reply({ ok: true });
        break;

      case 'FC_GET_SETTINGS':
        reply({ ok: true, settings, topics: topics() });
        break;

      case 'FC_SET_SETTINGS': {
        const before = { key: settings.groqKey, model: settings.groqModel };
        settings = { ...settings, ...msg.patch };
        await chrome.storage.local.set({ [K.settings]: settings });
        groqPausedUntil = 0;
        if (before.key !== settings.groqKey || before.model !== settings.groqModel) {
          health = { state: 'unknown', message: '', lastOkAt: 0, lastErrorAt: 0, jsonMode: true };
        }
        reply({ ok: true, settings, health: groqHealth() });
        break;
      }

      case 'FC_SET_TOPICS':
        settings = { ...settings, topics: msg.topics };
        await chrome.storage.local.set({ [K.settings]: settings });
        reply({ ok: true, topics: topics(), retrained: await retrain() });
        break;

      case 'FC_GROQ_MODELS':
        try {
          reply({ ok: true, models: await listModels(msg.key || settings.groqKey), live: true });
        } catch (e) {
          reply({ ok: true, models: FALLBACK_MODELS, live: false, error: String(e.message || e) });
        }
        break;

      case 'FC_GROQ_TEST':
        try {
          const r = await ping({
            key: msg.key || settings.groqKey,
            model: msg.model || settings.groqModel,
            topics: topics(),
            vocab
          });
          health = {
            state: 'live',
            message: 'Tagging with ' + (msg.model || settings.groqModel),
            lastOkAt: Date.now(),
            lastErrorAt: health.lastErrorAt,
            jsonMode: r.jsonMode
          };
          groqPausedUntil = 0;
          reply({ ok: true, ...r });
        } catch (e) {
          noteGroqFailure(e);
          reply({ ok: false, error: String(e.message || e), health: groqHealth() });
        }
        break;

      case 'FC_FORGET_TAG':
        delete profile.tags[msg.tag];
        delete profile.seenTags[msg.tag];
        await chrome.storage.local.set({ [K.profile]: profile });
        reply({ ok: true, profile: summarise(profile, 14) });
        break;

      case 'FC_GET_SEEDS':
        reply({ ok: true, seeds });
        break;

      case 'FC_SET_SEEDS':
        seeds = { ...seeds, ...msg.seeds };
        await chrome.storage.local.set({ [K.seeds]: seeds });
        reply({ ok: true, retrained: await retrain() });
        break;

      case 'FC_RETRAIN':
        reply({ ok: true, retrained: await retrain() });
        break;

      case 'FC_CLEAR_CACHE':
        cache = {};
        await chrome.storage.local.set({ [K.cache]: cache });
        reply({ ok: true });
        break;

      case 'FC_STATS': {
        const got = await chrome.storage.local.get([K.stats, K.labels]);
        const stats = { ...BLANK_STATS, ...(got[K.stats] || {}) };
        const labels = got[K.labels] || [];

        // Precision@feedback: of the videos you engaged with, how many did the
        // ranker already like? The honest measure of whether ranking works.
        const withScore = labels.filter(l => l.scoreAtDecision != null);
        const positives = withScore.filter(l => l.y === 1);
        const agreed = positives.filter(l => l.scoreAtDecision >= 0.5).length;

        reply({
          ok: true,
          stats,
          labelCount: labels.length,
          cacheSize: Object.keys(cache).length,
          vocabSize: vocab.length,
          seen: model.seen,
          health: groqHealth(),
          profile: summarise(profile, 8),
          agreement: positives.length ? agreed / positives.length : null,
          agreementN: positives.length,
          lastNativeError,
          lastNativeToast
        });
        break;
      }

      case 'FC_EXPORT':
        reply({ ok: true, data: await chrome.storage.local.get(null) });
        break;

      case 'FC_RESET_PROFILE':
        profile = blankProfile();
        await chrome.storage.local.set({ [K.profile]: profile });
        reply({ ok: true, profile: summarise(profile, 14) });
        break;

      case 'FC_RESET':
        await chrome.storage.local.clear();
        model = null;
        await load();
        reply({ ok: true });
        break;

      default:
        reply({ ok: false, error: 'unknown message ' + msg.type });
    }
  })().catch(e => reply({ ok: false, error: String(e) }));

  return true;
});

chrome.runtime.onInstalled.addListener(async (details) => {
  await load();
  if (details.reason === 'install' && await needsSetup()) {
    chrome.runtime.openOptionsPage();
  }
});

load();
