/* Static and behavioural checks. Run: node check.mjs

   1. every element id a page script touches exists in its HTML
   2. every message a page sends is handled by the worker
   3. the local text model still passes the eval set
   4. topic matching
   5. seed hash collisions
   6. the profile: does Interested actually change ranking, and generalise
   7. no code path can hide a card on the strength of a score
*/

import fs from 'fs';
import { train, evaluate } from './eval.mjs';
import { DEFAULT_TOPICS, matchTopic, toId } from './lib/topics.js';
import {
  blankProfile, learn, rank, channelScore, tagScore, explorationBonus, summarise, decay
} from './lib/profile.js';

let fails = 0;
const fail = (m) => { console.log('  FAIL ' + m); fails++; };
const ok = (m) => console.log('  ok   ' + m);

// ---------------------------------------------------------------- 1. dom ids
for (const [js, html] of [['options.js', 'options.html'], ['popup.js', 'popup.html']]) {
  const src = fs.readFileSync(js, 'utf8');
  const page = fs.readFileSync(html, 'utf8');
  const ids = new Set();
  for (const m of src.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)) ids.add(m[1]);
  for (const m of src.matchAll(/getElementById\('([A-Za-z0-9_-]+)'\)/g)) ids.add(m[1]);

  console.log(js + ' -> ' + html + ' (' + ids.size + ' ids)');
  let missing = 0;
  for (const id of ids) {
    if (page.includes('id="' + id + '"')) continue;
    fail('missing element #' + id);
    missing++;
  }
  if (!missing) ok('all ids present');
}

// ------------------------------------------------------------ 2. message bus
const worker = fs.readFileSync('background.js', 'utf8');
const handled = new Set([...worker.matchAll(/case '(FC_[A-Z_]+)'/g)].map(m => m[1]));
const sent = new Set();
for (const f of ['content.js', 'options.js', 'popup.js']) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(/type:\s*'(FC_[A-Z_]+)'/g)) sent.add(m[1]);
}
console.log('message bus (' + sent.size + ' sent, ' + handled.size + ' handled)');
let busBad = 0;
for (const t of sent) if (!handled.has(t)) { fail('worker does not handle ' + t); busBad++; }
if (!busBad) ok('every sent message is handled');
for (const t of handled) if (!sent.has(t)) console.log('  note handled but never sent: ' + t);

// -------------------------------------------------------------- 3. the model
console.log('text model');
const m = train(0.3, 90, 0.7);
const r = evaluate(m);
r.right === r.total
  ? ok('eval set ' + r.right + '/' + r.total)
  : fail('eval set regressed to ' + r.right + '/' + r.total);

// ------------------------------------------------------------------ 4. topics
console.log('topics');
const genai = matchTopic({ title: 'Fine-tuning Qwen3 with LoRA', channel: 'ml eng' }, DEFAULT_TOPICS);
genai && genai.id === 'genai' ? ok('matched Gen AI') : fail('expected genai, got ' + JSON.stringify(genai));
matchTopic({ title: 'Unboxing my new couch', channel: 'vlog' }, DEFAULT_TOPICS) === null
  ? ok('no topic for off-list video') : fail('unexpected topic match');
toId('Systems Design!') === 'systems-design' ? ok('slug ok') : fail('slug: ' + toId('Systems Design!'));

// -------------------------------------------------- 5. hash collision audit
console.log('hash collisions');
{
  const { DIM, RESERVED } = await import('./lib/model.js');
  const seeds = await import('./lib/seeds.js');
  const fnv = (str) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  };
  const slot = (k) => RESERVED + (fnv(k) % (DIM - RESERVED));

  const byIdx = new Map();
  const add = (tok, sign) => {
    const i = slot('t:' + tok);
    if (!byIdx.has(i)) byIdx.set(i, []);
    byIdx.get(i).push({ tok, sign });
  };
  for (const t of seeds.DEFAULT_POSITIVE_TOKENS) add(t, 1);
  for (const t of seeds.DEFAULT_NEGATIVE_TOKENS) add(t, -1);

  const clashes = [...byIdx.values()].filter(
    l => l.length > 1 && new Set(l.map(x => x.sign)).size > 1);
  clashes.length === 0
    ? ok(`no opposite-sign collisions across ${byIdx.size} used slots of ${DIM}`)
    : clashes.forEach(c => fail('collision: ' + c.map(x => (x.sign > 0 ? '+' : '-') + x.tok).join(' vs ')));
}

// ------------------------------------------------------- 6. the profile works
console.log('profile');
{
  const postgres = {
    id: 'a', title: "you won't forget how postgres works after this",
    channel: 'Hussein Nasser', durationSec: 1617,
    tags: ['databases', 'internals', 'systems-engineering', 'teaching']
  };
  // Same subject, different channel and wording. Bag-of-words shares nothing here.
  const sibling = {
    id: 'b', title: 'How B-trees actually work on disk',
    channel: 'Some Other Channel', durationSec: 2100,
    tags: ['databases', 'internals', 'storage']
  };
  const unrelated = {
    id: 'c', title: 'My morning routine', channel: 'aesthetic dev',
    durationSec: 480, tags: ['vlog', 'lifestyle']
  };

  const p = blankProfile();
  const args = { textScore: 0.5, quality: 0.8, topicMatch: false };

  const before = rank(p, postgres, args);
  for (let i = 0; i < 3; i++) learn(p, postgres, 'interested', 0);
  const after = rank(p, postgres, args);
  const sib = rank(p, sibling, args);
  const other = rank(p, unrelated, args);

  after.score > before.score + 0.05
    ? ok(`3x Interested lifts ${Math.round(before.score * 100)}% to ${Math.round(after.score * 100)}%`)
    : fail(`Interested barely moved the score: ${before.score} -> ${after.score}`);

  // The whole point of tags: transfer to a differently-worded video.
  sib.score > before.score + 0.03
    ? ok(`generalises to a reworded sibling video: ${Math.round(sib.score * 100)}%`)
    : fail(`no transfer to sibling: ${sib.score} vs baseline ${before.score}`);

  other.score < after.score
    ? ok(`unrelated video stays lower: ${Math.round(other.score * 100)}%`)
    : fail('unrelated video ranked at or above the learned subject');

  after.confidence > before.confidence
    ? ok(`confidence grows with evidence: ${before.confidence.toFixed(2)} -> ${after.confidence.toFixed(2)}`)
    : fail('confidence did not grow with evidence');

  // Not for me must pull the same tags back down.
  const p2 = blankProfile();
  for (let i = 0; i < 3; i++) learn(p2, postgres, 'notInterested', 0);
  rank(p2, postgres, args).score < rank(blankProfile(), postgres, args).score
    ? ok('Not for me lowers the score')
    : fail('Not for me did not lower the score');

  // Gate answers must count for less than a deliberate button press.
  const pGate = blankProfile();
  const pBtn = blankProfile();
  learn(pGate, postgres, 'gateYes', 0);
  learn(pBtn, postgres, 'interested', 0);
  rank(pBtn, postgres, args).score > rank(pGate, postgres, args).score
    ? ok('Interested outweighs a gate yes')
    : fail('gate yes counted as much as Interested');

  const chan = channelScore(p, 'Hussein Nasser');
  chan.mean > 0.5 && chan.n === 3
    ? ok(`channel posterior ${chan.mean.toFixed(2)} after ${chan.n} signals`)
    : fail('channel posterior wrong: ' + JSON.stringify(chan));

  // A brand new channel must sit neutral, not be punished for being unknown.
  const fresh = channelScore(p, 'Never Seen Before');
  fresh.mean === 0.5
    ? ok('unknown channel is neutral, not penalised')
    : fail('unknown channel biased: ' + fresh.mean);

  // Exploration must be able to lift an unconfident item.
  const lifts = [0, 0.25, 0.5, 0.75, 0.99].map(x => explorationBonus(0.1, x));
  lifts.some(v => v > 0.3)
    ? ok('exploration can lift low-confidence items')
    : fail('exploration bonus too small: ' + JSON.stringify(lifts));
  explorationBonus(1, 0.5) === 0
    ? ok('exploration does nothing at full confidence')
    : fail('exploration fires on confident items');

  const sum = summarise(p, 5);
  sum.tags.length && sum.tags[0].weight > 0
    ? ok(`summary lists ${sum.tags.length} tags, top "${sum.tags[0].tag}"`)
    : fail('summary empty: ' + JSON.stringify(sum));

  // Decay must not wipe everything on a single day boundary.
  const pDecay = blankProfile();
  learn(pDecay, postgres, 'interested', 0);
  const w0 = pDecay.tags.databases;
  decay(pDecay, 30 * 864e5);
  const w1 = pDecay.tags.databases;
  w1 < w0 && w1 > w0 * 0.5
    ? ok(`30 days of decay: ${w0.toFixed(3)} -> ${w1.toFixed(3)}`)
    : fail(`decay wrong: ${w0} -> ${w1}`);
}

// ------------------------------------------- 7. nothing hides on a low score
console.log('no score-based hiding');
{
  const bg = fs.readFileSync('background.js', 'utf8');
  const css = fs.readFileSync('content.css', 'utf8');
  const js = fs.readFileSync('content.js', 'utf8');

  // The worker may only emit remove:true from userRule().
  const removeSites = [...bg.matchAll(/remove:\s*true/g)].length;
  removeSites === 1
    ? ok('worker sets remove:true in exactly one place')
    : fail(`remove:true appears ${removeSites} times; it must come only from userRule()`);

  /hideThreshold|dimThreshold|verdictFor/.test(bg)
    ? fail('a score threshold survived in background.js')
    : ok('no score thresholds left in the worker');

  // No display:none or opacity trick may be attached to a rank tier.
  const tierHiding = /\.dlb-(strong|weak|explore)[^{]*\{[^}]*(display:\s*none|opacity)/.test(css);
  tierHiding ? fail('a rank tier hides or fades cards in CSS')
             : ok('rank tiers never use display:none or opacity');

  // Rank must be shown on the title, not drawn over the thumbnail.
  /\.dlb-strong[^{]*video-title[^{]*\{[^}]*color/.test(css)
    ? ok('strong tier tints the title')
    : fail('strong tier no longer tints the title');
  /box-shadow:\s*inset/.test(css)
    ? fail('an inset box-shadow is back; it overlaps the thumbnail')
    : ok('no inset rails drawn over card content');

  /\.dlb-removed[\s\S]{0,80}display: none/.test(css)
    ? ok('display:none is reserved for your own removal rules')
    : fail('could not confirm display:none is limited to rule-based removal');

  // A gate "no" must not touch the page.
  /A "no" changes nothing on the page/.test(js)
    ? ok('a gate "no" leaves the card in place')
    : fail('gate "no" may still be hiding cards');
}

// ------------------------------------------- 8. no self-triggering DOM loops
// Moving cards fired our own childList observer while YouTube's grid recycler
// re-inserted them, and the page visibly thrashed. Ranking must be done with
// CSS order, and counters must be idempotent per video.
console.log('no render loops');
{
  const js = fs.readFileSync('content.js', 'utf8');
  const reorderBody = js.slice(js.indexOf('function reorder()'), js.indexOf('function removeShortsShelves'));

  /insertBefore|appendChild|append\(|prepend\(|remove\(\)/.test(reorderBody)
    ? fail('reorder() still moves DOM nodes; use style.order')
    : ok('reorder() moves nothing, it only sets style.order');

  /style\.order/.test(reorderBody)
    ? ok('reorder() ranks via CSS order')
    : fail('reorder() does not set style.order');

  /counted\.has\(item\.id\)/.test(js)
    ? ok('counters are idempotent per video id')
    : fail('banner counters can double-count recycled cards');

  /onlyOurs/.test(js)
    ? ok('observer ignores our own injected nodes')
    : fail('observer reacts to our own DOM additions');
}

// -------------------------------------------- 9. native YouTube forwarding
console.log('native forwarding');
{
  const js = fs.readFileSync('content.js', 'utf8');

  /nativeQueue = nativeQueue\.then/.test(js)
    ? ok('native menu clicks are serialised (YouTube reuses one popup)')
    : fail('native menu clicks are not serialised; they would fight over the shared popup');

  /FC_NATIVE_RESULT/.test(js)
    ? ok('native failures are reported, not swallowed')
    : fail('native failures are silent');

  // A click is not proof of acceptance. Success must mean YouTube's own toast
  // appeared, or a broken automation would report itself as healthy.
  /findConfirmationToast/.test(js)
    ? ok("success requires YouTube's own confirmation toast")
    : fail('native success is claimed from the click alone, without confirmation');

  /confirmed: true/.test(js) && /confirmed: false/.test(js)
    ? ok('clicked-but-unconfirmed is a distinct outcome')
    : fail('unconfirmed clicks are lumped in with successes');

  // Undo and "Tell us why" both live in that toast. The toast must be read
  // only: clicking anything inside it would retract the feedback we just sent.
  {
    const from = js.indexOf('function findConfirmationToast');
    const body = js.slice(from, js.indexOf('\n  }', from));
    /\.click\(/.test(body)
      ? fail('the toast inspector clicks something; it must only read')
      : ok('the toast is only read, never clicked');
  }

  /settings\.nativeInterested === 'watchLater'/.test(js)
    ? ok('Interested only touches Watch later when opted in')
    : fail('Interested may be writing to Watch later unconditionally');

  // A channel-level rejection must move the channel posterior harder than a
  // single-video dislike, or the two buttons are the same button.
  const item = { id: 'x', title: 'whatever', channel: 'Some Channel', tags: ['a', 'b'] };
  const pVid = blankProfile();
  const pChan = blankProfile();
  learn(pVid, item, 'notInterested', 0);
  learn(pChan, item, 'notChannel', 0);

  const vid = channelScore(pVid, 'Some Channel');
  const chan = channelScore(pChan, 'Some Channel');
  chan.mean < vid.mean
    ? ok(`"Never this channel" hits the channel harder: ${chan.mean.toFixed(2)} vs ${vid.mean.toFixed(2)}`)
    : fail(`channel rejection is no stronger than a video dislike: ${chan.mean} vs ${vid.mean}`);

  // ...but it should be gentler on the tags, since the subject may be fine.
  Math.abs(pChan.tags.a) < Math.abs(pVid.tags.a)
    ? ok('and gentler on the tags, since the subject may be fine')
    : fail('channel rejection punishes the subject as hard as the channel');
}

console.log('');
console.log(fails ? fails + ' FAILURES' : 'all checks passed');
process.exit(fails ? 1 : 0);
