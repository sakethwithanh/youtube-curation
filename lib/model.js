// Hashed-feature online logistic regression. No dependencies.
// Shared by the service worker and the options page.

// 16384, not 4096. At 4096 the seed vocabulary collided badly enough to matter:
// "dev" landed on "millionaire" and inherited a -1.27 penalty. check.mjs audits
// this, so raise it again if the collision count climbs.
export const DIM = 16384;

// Indices 0..RESERVED-1 are structured features with fixed slots, never hashed.
// Keeping them out of the hash space stops a duration bucket from colliding with
// a title token and swamping the whole score.
export const RESERVED = 16;
const SLOT = {
  isShort: 0,
  durMicro: 1,   // <= 90s
  durShort: 2,   // 90s - 8min
  durMid: 3,     // 8 - 30min
  durLong: 4,    // > 30min
  durUnknown: 5,
  logDur: 6,
  titleLen: 7,
  hasNumber: 8,  // "top 10", "24 hours", "part 47"
  allCaps: 9,
  hasQuestion: 10,
  courseCode: 11   // "MIT 6.006", "CS229" - a number that means depth, not listicle
};
// Structured features stay deliberately quiet so title text drives the score.
const STRUCT_W = 0.35;

// Listicle shapes: the number patterns that actually signal filler. A bare
// number is not one of them - "7 Fun CS Rabbit Holes" is not "Top 10 Fails".
const LISTICLE = /\b(?:top|best|worst)\s+\d+|\b\d+\s+(?:things|ways|reasons|facts|tips|tricks|mistakes|signs|times|fails|moments|hacks)\b|\bpart\s*\d+\b|\bep(?:isode)?\s*\d+\b|\b\d+\s*(?:hours?|days?|minutes?|weeks?)\b|\b\d+x\b/i;

const STOP = new Set([
  'the','a','an','and','or','but','of','to','in','on','for','with','is','are',
  'was','were','be','this','that','it','as','at','by','from','you','your','i',
  'my','we','how','what','why','vs','ft'
]);

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Crude suffix stripper. Enough to tie "algorithms" to "algorithm". */
export function stem(t) {
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 5 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  if (t.length > 4 && (t.endsWith('es') || t.endsWith('al'))) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(t => t.length > 1 && t.length < 24 && !STOP.has(t));
}

/**
 * Build a sparse feature map for one video.
 * item: { title, channel, durationSec, badges }
 */
export function featurize(item) {
  const text = new Map();   // hashed n-grams, L2-normalised on its own
  const struct = new Map(); // fixed slots, small fixed magnitude

  const add = (key, val) => {
    const h = fnv1a(key);
    const idx = RESERVED + (h % (DIM - RESERVED));
    const sign = (h >>> 31) & 1 ? -1 : 1; // hashing-trick sign cancels collisions
    text.set(idx, (text.get(idx) || 0) + sign * val);
  };

  const titleToks = tokenize(item.title);
  for (const t of titleToks) {
    add('t:' + t, 1);
    const st = stem(t);
    if (st !== t) add('t:' + st, 0.8);   // share weight across plurals and tenses
  }
  for (let i = 0; i + 1 < titleToks.length; i++) {
    add('b:' + titleToks[i] + '_' + titleToks[i + 1], 0.7);
  }

  // Channel identity is a strong signal, so it gets its own weight.
  if (item.channel) {
    add('ch:' + String(item.channel).toLowerCase().trim(), 1.5);
    for (const t of tokenize(item.channel)) add('cht:' + t, 0.5);
  }

  // Normalise the text block alone: a long title must not outvote a short one,
  // and must not drown the structured slots either.
  let norm = 0;
  for (const v of text.values()) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (const [k, v] of text) text.set(k, v / norm);

  // Structured slots. Long-form correlates with depth; numbers in titles
  // correlate with listicles.
  const d = Number(item.durationSec) || 0;
  if (item.isShort) struct.set(SLOT.isShort, STRUCT_W);
  if (d <= 0) struct.set(SLOT.durUnknown, STRUCT_W);
  else if (d <= 90) struct.set(SLOT.durMicro, STRUCT_W);
  else if (d <= 480) struct.set(SLOT.durShort, STRUCT_W);
  else if (d <= 1800) struct.set(SLOT.durMid, STRUCT_W);
  else struct.set(SLOT.durLong, STRUCT_W);
  if (d > 0) struct.set(SLOT.logDur, STRUCT_W * Math.min(1, Math.log10(d) / 4));

  const raw = String(item.title || '');
  struct.set(SLOT.titleLen, STRUCT_W * Math.min(1, titleToks.length / 14));
  // Course codes (MIT 6.006, CS229, 6.S191) mean a lecture series.
  // Bare numbers (Top 10, 24 hours, Part 47) mean the opposite.
  const isCourseCode = /\b[A-Z]{2,5}[\s-]?\d{2,4}\b|\b\d+\.[A-Z]?\d+\b/.test(raw);
  if (isCourseCode) struct.set(SLOT.courseCode, STRUCT_W);
  // Only listicle shapes count against a title. A bare number is not itself a
  // problem: "7 Fun CS Rabbit Holes" is not "Top 10 Fails".
  else if (LISTICLE.test(raw)) struct.set(SLOT.hasNumber, STRUCT_W);
  if (/[A-Z]{4,}/.test(raw)) struct.set(SLOT.allCaps, STRUCT_W);
  if (raw.includes('?')) struct.set(SLOT.hasQuestion, STRUCT_W);

  for (const [k, v] of struct) text.set(k, v);
  return text;
}

export class LogReg {
  constructor(dim = DIM, opts = {}) {
    this.dim = dim;
    this.w = new Float32Array(dim);
    this.b = opts.b0 ?? -0.8;   // skeptical prior: unknown is not automatically good
    this.lr = opts.lr ?? 0.35;
    this.l2 = opts.l2 ?? 1e-5;
    this.seen = 0;
  }

  static fromJSON(obj) {
    const m = new LogReg(obj.dim);
    m.w = new Float32Array(obj.w);
    m.b = obj.b;
    m.lr = obj.lr;
    m.l2 = obj.l2;
    m.seen = obj.seen || 0;
    return m;
  }

  toJSON() {
    return { dim: this.dim, w: Array.from(this.w), b: this.b, lr: this.lr, l2: this.l2, seen: this.seen };
  }

  /** Safety net if a feature index ever exceeds the current width. */
  ensureDim(need) {
    if (need <= this.dim) return;
    const w = new Float32Array(need);
    w.set(this.w);
    this.w = w;
    this.dim = need;
  }

  predict(feats) {
    let z = this.b;
    for (const [i, v] of feats) {
      if (i < this.dim) z += this.w[i] * v;
    }
    return 1 / (1 + Math.exp(-z));
  }

  /**
   * Prediction plus vocabulary coverage: the share of this title's text
   * features the model has ever learned a weight for. Low coverage means the
   * score is mostly bias, so the caller should not act on it hard.
   */
  score(feats) {
    let z = this.b, textN = 0, known = 0;
    for (const [i, v] of feats) {
      if (i < this.dim) z += this.w[i] * v;
      if (i >= RESERVED) {
        textN++;
        if (Math.abs(this.w[i] || 0) > 0.02) known++;
      }
    }
    return {
      p: 1 / (1 + Math.exp(-z)),
      coverage: textN ? known / textN : 0
    };
  }

  /** One SGD step. y in {0,1}. weight scales the update (explicit clicks > seeds). */
  update(feats, y, weight = 1) {
    let maxIdx = 0;
    for (const i of feats.keys()) if (i > maxIdx) maxIdx = i;
    this.ensureDim(maxIdx + 1);

    const p = this.predict(feats);
    const g = (p - y) * weight;
    for (const [i, v] of feats) {
      this.w[i] -= this.lr * (g * v + this.l2 * this.w[i]);
    }
    this.b -= this.lr * g;
    this.seen++;
    return p;
  }

  /** Which title tokens push a decision. Used by the "why" chip. */
  explain(item, topK = 3) {
    const out = [];
    for (const tok of new Set(tokenize(item.title))) {
      const f = featurize({ title: tok });
      out.push([tok, this.predict(f) - 0.5]);
    }
    out.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    return out.slice(0, topK);
  }
}
