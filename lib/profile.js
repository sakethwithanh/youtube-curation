/* The user profile: what you have shown interest in, and how sure we are.
   Two independent memories, because they generalise differently:

     tags     - semantic interest. Survives rewording, so "you won't forget how
                postgres works" and "database internals deep dive" land together.
     channels - a Beta posterior per channel. The single strongest predictor,
                and it carries its own uncertainty, which drives exploration.

   Nothing here removes a video. It only produces a score used for ordering. */

export const TAG_LIMIT = 400;      // prune the weakest beyond this
export const TAG_CLAMP = 2.0;      // no single tag can dominate

// Explicit button presses outrank a mere click: pressing Interested is a
// statement about the kind of video, clicking is only a statement about this one.
export const W = {
  interested: 0.30,
  notInterested: -0.20,
  notChannel: -0.14,      // mild on tags: the subject may be fine, the channel is not
  gateYes: 0.14,
  gateNo: -0.10
};

// How hard each signal moves the CHANNEL posterior, separately from its tag
// weight. "Never this channel" is a statement about the channel and almost
// nothing else, so it lands hard here and softly above.
export const CHANNEL_W = {
  interested: 1,
  notInterested: 1,
  notChannel: 4,
  gateYes: 0.5,
  gateNo: 0.5
};

// How much each evidence source contributes to the final logit.
export const MIX = {
  text: 0.55,      // the local bag-of-words model
  tag: 1.00,       // learned tag affinity
  channel: 0.85,   // channel Beta posterior
  topic: 0.50,     // matches one of your declared topics
  quality: 0.90    // Groq's judgement of substance
};

const CHANNEL_SHRINK = 4;   // evidence needed before a channel prior counts fully
const DAILY_DECAY = 0.99;   // interests drift

export const blankProfile = () => ({
  tags: {},              // tag -> weight
  channels: {},          // channel -> { a, b }  (Beta, both start at 1)
  seenTags: {},          // tag -> times observed, for uncertainty
  lastDecay: null,   // null means never decayed; 0 is a valid timestamp
  updates: 0
});

const logit = (p) => {
  const q = Math.min(0.999999, Math.max(0.000001, p));
  return Math.log(q / (1 - q));
};

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/** Interests drift, so old weights fade. Applied lazily on read. */
export function decay(profile, now) {
  if (profile.lastDecay == null) { profile.lastDecay = now; return profile; }
  const days = Math.floor((now - profile.lastDecay) / 864e5);
  if (days < 1) return profile;

  const factor = Math.pow(DAILY_DECAY, days);
  for (const t of Object.keys(profile.tags)) {
    profile.tags[t] *= factor;
    if (Math.abs(profile.tags[t]) < 0.01) delete profile.tags[t];
  }
  profile.lastDecay = now;
  return profile;
}

function pruneTags(profile) {
  const keys = Object.keys(profile.tags);
  if (keys.length <= TAG_LIMIT) return;
  keys.sort((a, b) => Math.abs(profile.tags[a]) - Math.abs(profile.tags[b]));
  for (const k of keys.slice(0, keys.length - TAG_LIMIT)) delete profile.tags[k];
}

const chanKey = (c) => String(c || '').toLowerCase().trim();

/**
 * Record feedback. `kind` is one of the W keys.
 * Positive evidence raises the item's tags and its channel, negative lowers them.
 */
export function learn(profile, item, kind, now = 0) {
  const step = W[kind];
  if (step === undefined) return profile;

  decay(profile, now);

  const tags = item.tags || [];
  // Divide by sqrt so a video tagged with eight things does not move eight
  // times as much weight as one tagged with two.
  const spread = step / Math.sqrt(Math.max(1, tags.length));
  for (const t of tags) {
    const cur = profile.tags[t] || 0;
    profile.tags[t] = Math.max(-TAG_CLAMP, Math.min(TAG_CLAMP, cur + spread));
    profile.seenTags[t] = (profile.seenTags[t] || 0) + 1;
  }

  const ch = chanKey(item.channel);
  if (ch) {
    if (!profile.channels[ch]) profile.channels[ch] = { a: 1, b: 1 };
    const weight = CHANNEL_W[kind] ?? 1;
    if (step > 0) profile.channels[ch].a += weight;
    else profile.channels[ch].b += weight;
  }

  profile.updates++;
  pruneTags(profile);
  return profile;
}

/** Mean of the channel's Beta posterior, shrunk toward neutral while evidence is thin. */
export function channelScore(profile, channel) {
  const ch = chanKey(channel);
  const beta = profile.channels[ch];
  if (!beta) return { mean: 0.5, n: 0, confidence: 0 };

  const n = beta.a + beta.b - 2;
  const mean = beta.a / (beta.a + beta.b);
  const confidence = n / (n + CHANNEL_SHRINK);
  return { mean: 0.5 + (mean - 0.5) * confidence, n, confidence };
}

/** Tag affinity, normalised so tag count does not decide the score. */
export function tagScore(profile, tags) {
  if (!tags || !tags.length) return { sum: 0, known: 0 };
  let sum = 0;
  let known = 0;
  for (const t of tags) {
    const w = profile.tags[t];
    if (w) { sum += w; known++; }
  }
  return { sum: sum / Math.sqrt(tags.length), known };
}

/**
 * Blend every source into one probability, and report how sure we are.
 * `parts` is returned so the UI can explain a score instead of asserting it.
 */
export function rank(profile, item, { textScore, quality, topicMatch }) {
  const tag = tagScore(profile, item.tags);
  const chan = channelScore(profile, item.channel);

  const parts = {
    text: MIX.text * logit(textScore ?? 0.5),
    tag: MIX.tag * tag.sum,
    channel: MIX.channel * logit(chan.mean),
    topic: topicMatch ? MIX.topic : 0,
    quality: quality == null ? 0 : MIX.quality * logit(quality)
  };

  const z = parts.text + parts.tag + parts.channel + parts.topic + parts.quality;

  // Confidence is evidence-based, not score-based: a strong score from no
  // evidence is exactly the case that needs exploring, not trusting.
  const tagCoverage = item.tags && item.tags.length ? tag.known / item.tags.length : 0;
  const confidence = Math.min(1, 0.35 * tagCoverage + 0.45 * chan.confidence +
    (quality == null ? 0 : 0.2));

  return { score: sigmoid(z), parts, confidence, channelSeen: chan.n, tagsKnown: tag.known };
}

/**
 * Thompson-style exploration draw. Uncertain items get a wider random kick, so
 * the feed keeps testing things the profile has no opinion about. Without this
 * a wrongly demoted subject is never shown again and can never be corrected.
 */
export function explorationBonus(confidence, rnd) {
  const width = 1 - confidence;
  return width * (rnd * 1.4 - 0.35);   // mostly positive, occasionally negative
}

/** Readable summary for the options page. */
export function summarise(profile, limit = 12) {
  const tags = Object.entries(profile.tags)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, limit)
    .map(([tag, weight]) => ({ tag, weight, seen: profile.seenTags[tag] || 0 }));

  const channels = Object.entries(profile.channels)
    .map(([name, beta]) => {
      const n = beta.a + beta.b - 2;
      return { name, mean: beta.a / (beta.a + beta.b), n };
    })
    .filter(c => c.n > 0)
    .sort((a, b) => (b.mean - 0.5) * Math.log1p(b.n) - (a.mean - 0.5) * Math.log1p(a.n))
    .slice(0, limit);

  return { tags, channels, updates: profile.updates, tagCount: Object.keys(profile.tags).length };
}
