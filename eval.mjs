import { LogReg, featurize, DIM } from './lib/model.js';
import * as s from './lib/seeds.js';
import { DEFAULT_TOPICS, matchTopic } from './lib/topics.js';
import { blankProfile, rank } from './lib/profile.js';

export const TESTS = [
  ['Sparse autoencoders for LLM interpretability - full walkthrough','Neel Nanda',3200,false,1],
  ['Kant Critique of Pure Reason lecture 3','Oxford Philosophy',4100,false,1],
  ['Fine-tuning Qwen3 with LoRA on a single GPU','ml eng',1800,false,1],
  ['What is consciousness? Chalmers vs Dennett debate','philosophy',5400,false,1],
  ['MIT 6.006 Introduction to Algorithms, Lecture 4','MIT OCW',3000,false,1],
  ['Stanford CS229 Machine Learning Lecture 12','Stanford Online',4500,false,1],
  ['Why does inflation happen? Monetary policy explained','econ',1500,false,1],
  ['Building a compiler from scratch in Rust','systems',2700,false,1],
  ['Nietzsche on nihilism and the death of God','philo',2200,false,1],
  ['Attention in transformers, visually explained','3Blue1Brown',1500,false,1],
  ['How does RLHF actually work? Full derivation','ai research',2800,false,1],
  ['The epistemology of testimony - seminar','uni',3600,false,1],
  ['I tried MrBeast diet for 24 hours','vlogs',600,false,0],
  ['Top 10 anime fight scenes reaction','reactor',900,false,0],
  ['Official Trailer | Season 4','Netflix',150,false,0],
  ['funny cat compilation','memes',60,true,0],
  ['My morning routine as a software engineer','aesthetic dev',480,false,0],
  ['This crypto will 100x in 2026','moon boy',700,false,0],
  ['Exposing the drama - full timeline','tea channel',1200,false,0],
  ['India vs Australia match highlights','sports',900,false,0],
  ['Movie explained in 12 minutes','recap ch',720,false,0],
  ['Day in my life at Google - vlog','techie',600,false,0],
  ['Unboxing the new iPhone 18 Pro Max','gadget guy',900,false,0],
  ['She said WHAT?! Celebrity interview goes wrong','clips',300,false,0]
];

/** Must mirror trainSeeds() in background.js. Topic keywords are NOT trained. */
export function train(lr, ep, tokW) {
  const m = new LogReg(DIM, { lr });
  for (let e = 0; e < ep; e++) {
    for (const t of s.DEFAULT_POSITIVE) m.update(featurize({ title: t }), 1, 1);
    for (const t of s.DEFAULT_NEGATIVE) m.update(featurize({ title: t }), 0, 1);
    for (const t of s.DEFAULT_POSITIVE_TOKENS) m.update(featurize({ title: t }), 1, tokW);
    for (const t of s.DEFAULT_NEGATIVE_TOKENS) m.update(featurize({ title: t }), 0, tokW);
  }
  return m;
}

/**
 * Mirrors the production ranking path: the text model, then profile.rank().
 * The profile is blank on purpose, so this measures the cold-start text model
 * exactly as the worker would use it, with no learned history.
 */
export function evaluate(m, verbose = false, topics = DEFAULT_TOPICS, profile = blankProfile()) {
  let right = 0;
  const rows = TESTS.map(([title, channel, d, sh, y]) => {
    const item = { title, channel, durationSec: d, isShort: sh };
    const r = m.score(featurize(item));
    const topic = matchTopic(item, topics);
    const p = rank(profile, item, { textScore: r.p, quality: null, topicMatch: !!topic }).score;
    const ok = (p > 0.5 ? 1 : 0) === y;
    if (ok) right++;
    if (verbose && !ok) {
      console.log('  MISS', (p * 100).toFixed(0) + '%', 'want', y,
        '| topic', topic ? topic.label : 'none', '|', title);
    }
    return { title, p, raw: r.p, cov: r.coverage, topic: topic && topic.label, y, ok };
  });
  return { right, total: TESTS.length, rows };
}
