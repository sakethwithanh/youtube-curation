/* Groq client.
   One call per batch returns BOTH a substance score and semantic tags, so the
   tagger costs nothing extra. Results are cached per video id forever, because
   a title's tags never change. */

const BASE = 'https://api.groq.com/openai/v1';

export const FALLBACK_MODELS = [
  'llama-3.1-8b-instant',
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-120b',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'moonshotai/kimi-k2-instruct',
  'deepseek-r1-distill-llama-70b',
  'gemma2-9b-it'
];

/**
 * Tags are the point of this call. Bag-of-words cannot connect "you won't forget
 * how postgres works after this" to databases, because the title says neither.
 * A controlled, slowly growing vocabulary keeps them comparable across videos.
 */
function buildSystem(topics, vocab) {
  const topicList = (topics && topics.length ? topics : [])
    .map(t => `- ${t.label}: ${(t.keywords || []).slice(0, 12).join(', ')}`)
    .join('\n');

  const known = (vocab && vocab.length ? vocab : []).slice(0, 220).join(', ');

  return `You label YouTube videos for one person's personal feed ranker.

For each video return two things.

1. "s" - substance, 0-100. How much a curious, technical adult would actually
   learn. Lectures, derivations, deep dives, close readings, expert conversation
   score high. Reactions, vlogs, drama, listicles, gameplay, trailers, hype and
   engagement bait score low. Judge the video, NOT whether it matches the topics
   below. A brilliant video on an unlisted subject still scores high.

2. "tags" - 3 to 6 short lowercase topic tags describing what it is ABOUT.
   Infer the subject even when the title never names it:
     "you won't forget how postgres works after this"
        -> ["databases", "internals", "systems-engineering", "teaching"]
     "Anthropic Put 45 AI Agents in a Room. Here's What Happened."
        -> ["multi-agent", "llm-behaviour", "experiment", "gen-ai"]
   Reuse these existing tags wherever one fits: ${known || '(none yet)'}
   Invent at most ONE new tag per video, and only if nothing existing fits.
   Use singular kebab-case. Never use the channel name as a tag.

This person's declared interests, as context only - do not let them change "s":
${topicList || '- general technical and philosophical depth'}

Reply with JSON only, no prose and no code fences:
{"items":[{"i":<index>,"s":<0-100>,"tags":["...","..."],"r":"<max 6 words>"}]}
One object per input, same indexes.`;
}

function userBlock(items) {
  return items
    .map((it, i) => {
      const dur = it.durationSec ? Math.round(it.durationSec / 60) + 'min' : 'unknown';
      return `${i}. "${it.title}" | channel: ${it.channel || 'unknown'} | ${dur}` +
             (it.isShort ? ' | SHORT' : '');
    })
    .join('\n');
}

/** Pull the first JSON object out of a reply, tolerating fences or stray prose. */
function extractJson(raw) {
  const text = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '');
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error('no JSON in reply: ' + text.slice(0, 120));
  }
}

const cleanTag = (t) =>
  String(t || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 28);

function authError(status, body) {
  const e = new Error(
    status === 401 ? 'Groq rejected the key (401). Check it at console.groq.com/keys.'
      : status === 403 ? 'Groq forbade the request (403).'
      : status === 404 ? 'Model not found (404). Press "Refresh list" and pick another.'
      : `Groq ${status}: ${body.slice(0, 200)}`
  );
  e.status = status;
  if (status === 401 || status === 403) e.badKey = true;
  if (status === 404) e.badModel = true;
  return e;
}

const chat = (key, body, signal) =>
  fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

export async function listModels(key) {
  const r = await fetch(`${BASE}/models`, { headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) throw authError(r.status, await r.text());
  const j = await r.json();
  return (j.data || [])
    .map(m => m.id)
    .filter(id => !/whisper|tts|guard|prompt-guard/i.test(id))
    .sort();
}

/**
 * @returns Map<index, {quality: 0..1, tags: string[], reason: string}>
 * @throws with e.rateLimited / e.badKey / e.badModel / e.timeout set.
 */
export async function analyze(items, { key, model, topics, vocab, timeoutMs = 25000 }) {
  if (!key) {
    const e = new Error('No Groq API key set.');
    e.noKey = true;
    throw e;
  }
  if (!model) throw new Error('No Groq model selected.');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  const base = {
    model,
    temperature: 0,
    max_tokens: 3072,
    messages: [
      { role: 'system', content: buildSystem(topics, vocab) },
      { role: 'user', content: userBlock(items) }
    ]
  };

  try {
    // Prefer strict JSON mode. Not every Groq model supports it, so a 400 that
    // names response_format is retried plain rather than swallowed into a
    // silent local fallback.
    let res = await chat(key, { ...base, response_format: { type: 'json_object' } }, ctrl.signal);
    let jsonMode = true;

    if (res.status === 400) {
      const body = await res.text();
      if (/response_format|json_object|json.?mode/i.test(body)) {
        res = await chat(key, base, ctrl.signal);
        jsonMode = false;
      } else {
        throw authError(400, body);
      }
    }

    if (res.status === 429) {
      const retry = res.headers.get('retry-after');
      const e = new Error('Groq rate limit reached. Ranking locally for a moment.');
      e.rateLimited = true;
      e.retryAfter = retry ? Number(retry) : 30;
      throw e;
    }
    if (!res.ok) throw authError(res.status, await res.text());

    const parsed = extractJson((await res.json()).choices?.[0]?.message?.content);
    const rows = parsed.items || parsed.scores || [];

    const out = new Map();
    for (const row of rows) {
      const i = Number(row.i);
      if (!Number.isInteger(i) || i < 0 || i >= items.length) continue;
      const s = Math.max(0, Math.min(100, Number(row.s)));
      if (Number.isNaN(s)) continue;

      const tags = [...new Set((Array.isArray(row.tags) ? row.tags : [])
        .map(cleanTag)
        .filter(t => t.length > 1))].slice(0, 6);

      out.set(i, { quality: s / 100, tags, reason: String(row.r || '').slice(0, 40) });
    }
    if (!out.size) throw new Error('Groq returned no usable rows.');

    out.jsonMode = jsonMode;
    return out;
  } catch (e) {
    if (e.name === 'AbortError') {
      const t = new Error(`Groq timed out after ${timeoutMs / 1000}s.`);
      t.timeout = true;
      throw t;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Cheap end-to-end check for the options page and first-run setup. */
export async function ping({ key, model, topics, vocab }) {
  const t0 = Date.now();
  const r = await analyze(
    [
      { title: "you won't forget how postgres works after this", channel: 'Hussein Nasser', durationSec: 1617 },
      { title: 'I ate only pizza for 30 days', channel: 'vlogger', durationSec: 480 }
    ],
    { key, model, topics, vocab, timeoutMs: 20000 }
  );
  const good = r.get(0) || {};
  const junk = r.get(1) || {};
  return {
    ms: Date.now() - t0,
    jsonMode: r.jsonMode !== false,
    good: Math.round((good.quality ?? 0) * 100),
    junk: Math.round((junk.quality ?? 0) * 100),
    goodTags: good.tags || []
  };
}
