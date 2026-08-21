# Deliberate

A Chrome/Edge extension that **ranks** your YouTube feed instead of censoring it.

Three things happen:

1. **Nothing is hidden for scoring low.** Strong videos move up, weak ones move to the end of the loaded feed. Everything stays readable and clickable.
2. **Every card has Interested / Not for me / Never this channel**, pulled out of YouTube's 3-dot menu. Those answers are the training signal.
3. **Clicking a video asks one question:** *"Do you want to watch this?"* Yes plays it. No just closes the prompt.

The only things ever removed from the page are rules you set yourself: blocked channels, and Shorts.

## Why it works this way

The previous version was a classifier with a hard threshold, and it had two structural faults:

- **False negatives were invisible.** When it removed a good video you never learned, so the mistake could never be corrected.
- **An irreversible action was taken on an uncertain score.** A 44%-confidence guess should not delete anything.

Ranking has neither problem. A wrongly demoted video is still on the page, still clickable, and pressing **Interested** on it corrects the model immediately.

## Install

1. `edge://extensions` (or `chrome://extensions`) → **Developer mode** on
2. **Load unpacked** → select this folder
3. Settings opens by itself with a **Connect Groq** card. Free key at <https://console.groq.com/keys>, paste it, press **Connect**.
4. Reload your YouTube tab

**Connect** validates the key, lists your account's models, picks one, runs a real tagging call, and only then saves. If a step fails it says which.

## How ranking works

Five evidence sources, blended in logit space (`lib/profile.js`):

| Source | Weight | What it knows |
|---|---|---|
| `tag` | 1.00 | Learned affinity for semantic tags. The main signal. |
| `quality` | 0.90 | Groq's judgement of substance |
| `channel` | 0.85 | Beta posterior per channel, shrunk while evidence is thin |
| `text` | 0.55 | Local bag-of-words model over the title |
| `topic` | 0.50 | Matches one of your declared topics |

Then **tiers by percentile within the batch, never by absolute threshold** — a fixed cutoff is exactly what buried good videos before:

- top 25% → **blue title**, badged *for you*
- bottom 35% → moved to the end of the loaded feed, title left alone
- 15% → **exploration**, **yellow title**, shown high *despite* low confidence

### Why semantic tags matter

Bag-of-words could not connect *"you won't forget how postgres works after this"* to databases, because the title says neither word. It scored near the prior and got buried.

Groq now returns tags alongside the score, in the same call, so tagging costs nothing extra:

```
"you won't forget how postgres works after this"
  → ["databases", "internals", "systems-engineering", "teaching"]
```

Tags are cached per video id forever, and the vocabulary is controlled — Groq is shown the existing tags and may invent at most one new one per video, so tags stay comparable across videos.

### Why exploration is not optional

Pure exploitation cannot recover from its own mistakes: a wrongly demoted subject never appears again, so it never gets a chance to be corrected. Reserving a slice of slots for **high-uncertainty** items is the only mechanism that fixes a wrong belief. Confidence is deliberately **evidence-based, not score-based** — a high score built from no evidence is exactly the case that needs testing, not trusting.

Set exploration to zero and the ranker becomes unable to discover it was wrong.

## Two systems, split by what they control

The negative buttons write twice: once locally, once into YouTube's own 3-dot menu.

| | Handles | Timescale |
|---|---|---|
| **YouTube's own feedback** | what *arrives* in your feed | long term, YouTube's algorithm |
| **This extension** | how what arrived is *ordered* | immediate, on the page |

That is also the only fix for the candidate-pool ceiling: without it, this can
only ever re-rank whatever YouTube chose to send.

| Button | Locally | Sent to YouTube |
|---|---|---|
| **Interested** | tags +0.30, channel success | nothing by default (see below) |
| **Not for me** | tags −0.20, channel failure | *Not interested* |
| **Never this channel** | tags −0.14, channel failure ×4 | *Don't recommend channel* |

**YouTube's menu has no "Interested" item** — it offers only negatives. The
nearest real positive signal is *Save to Watch later*, which works but writes to
an actual playlist, so it is opt-in under **What "Interested" tells YouTube**.

Two implementation details that matter:

- **Serialised.** YouTube reuses a single popup container for every card's menu, so
  two automations at once would fight over the same DOM and click the wrong row.
  All native clicks go through one queue.
- **Verified against YouTube's own toast.** A successful click on a menu row
  proves nothing about whether YouTube accepted it, so success is only counted
  when YouTube's confirmation toast appears. There are three outcomes, tracked
  separately: confirmed, clicked-but-unconfirmed, and failed. The toast also
  holds *Undo* and *Tell us why*; both are optional, and neither is touched —
  the feedback is already recorded by then, and auto-filling someone's reason
  survey is overreach.
- **Matched by visible label**, which makes it language-dependent. English,
  Spanish, German, French, Italian and Portuguese labels ship built in;
  `menuLabels` in settings overrides them. Failures are counted and surfaced in
  Settings rather than swallowed — a silent automation failure is the same trap
  as the silent Groq fallback.

## What feedback does

| Action | Text model | Tags | Channel |
|---|---|---|---|
| **Interested** | +1 | +0.30 | success |
| **Not for me** | 0 | −0.20 | failure |
| Gate **yes** | +1 | +0.14 | success, half weight |
| Gate **no** | *nothing* | −0.10 | failure, half weight |
| **Never this channel** | 0 | −0.14 | failure, **×4** |

A gate **no** deliberately does not train the text model as a negative. Deciding not to watch something right now is not evidence the video is bad, and treating it as such is how a ranker learns to bury things you actually like.

Tag weights are clamped at ±2.0, spread by `1/√(tag count)` so a heavily tagged video does not move more total weight, and decay 1% a day so your interests can drift.

## Verifying changes

```bash
node check.mjs
```

Checks element ids against their HTML, that every message the pages send is handled, the text model's eval score, topic matching, seed hash collisions, the profile maths, and — the important one — that **no code path can hide a card on the strength of a score**. That last group greps for `remove: true` sites, leftover thresholds, and any `display:none` or `opacity` attached to a rank tier.

Current state: **all checks passed**. Notable results:

| Check | Result |
|---|---|
| Text model eval set | 24/24 |
| 3× Interested on a video | 78% → 93% |
| Transfer to a reworded sibling video, different channel | 85% |
| Unrelated video after that learning | 78%, stays below |
| Confidence with evidence | 0.20 → 0.74 |
| Unknown channel | exactly neutral, not penalised |
| Seed hash collisions | 0 opposite-sign across 328 slots of 16384 |

The transfer result is the one that matters: *"How B-trees actually work on disk"* on a channel never seen before ranks up after you press Interested on the postgres video, because they share tags. Bag-of-words shares nothing between those two titles.

## Settings worth knowing

| Setting | Default | Note |
|---|---|---|
| Marked "for you" | 25% | Fraction of each batch, not a threshold |
| Moved to the end | 35% | Fraction of each batch |
| Exploration | 15% | Set to 0 and the ranker cannot self-correct |
| Reorder the feed | on | Off = tiers and buttons only, no movement |
| Ask before watching | on | The gate |
| Remove Shorts | on | One of only two removal rules |
| Show score and confidence | off | Debug badge; hover shows the per-source breakdown |

The **What it has learned about you** panel lists every tag weight with a × to forget it, plus channels with their posterior and evidence count. It also reports how often the ranker already agreed with what you chose — the honest measure of whether any of this is working.

## Files

```
manifest.json     MV3 manifest
background.js     ranking, tag cache, feedback, training, message bus
content.js        feed scan, tiers, reordering, feedback buttons, the gate
content.css       title tinting and buttons; no fading, no collapsing
lib/profile.js    tag weights, channel Beta posteriors, blending, exploration
lib/groq.js       one call returns substance score + semantic tags
lib/model.js      featuriser + online logistic regression
lib/topics.js     topic matching and defaults
lib/seeds.js      cold-start seeds and default settings
options.html/js   settings, learned profile, topic editor
popup.html/js     on/off, gate mode, top tags
eval.mjs          eval set and training harness
check.mjs         static and behavioural checks
fonts/            Space Grotesk, bundled locally
```

## Notes and limits

- The gate covers plain left-clicks. Ctrl-click and middle-click pass through — opening in a background tab is already deliberate.
- Feedback buttons are invisible until you hover a card, but never `display:none`, so they stay keyboard reachable.
- Every piece of feedback is logged with the score **and the slot position** at decision time, so position bias can be corrected later and the model can be replayed counterfactually.
- Fonts are bundled. No CDN, no CSP problem, no tracking.
- The API key lives in `chrome.storage.local` on this machine only. Never synced, redacted from **Export**.
- Judgement uses title, channel, and duration. No video content, transcript, or watch history is read or sent.
- Shorts shelf removal uses the CSS `:has()` selector, which needs Chrome/Edge 105+.
- Reordering is done with CSS `order`, which only applies inside a grid or flex container. If YouTube serves the `ytd-rich-grid-row` layout instead of a flat grid, reordering is confined to within each row, or is a no-op. The rails, badges and feedback buttons work either way.
- No icons yet, so the browser shows a default placeholder.
- Native forwarding drives YouTube's real menu, so YouTube may remove the card itself and show its own *Undo*. That is YouTube acting on your explicit request, not this extension hiding something.
- **Not built yet:** active fetching. Forwarding negatives to YouTube shapes what arrives, but this still never goes looking for videos on its own. Pulling a channel's recent uploads and searching your top tags is the remaining lever.

## Fixed defects, kept as regression tests

Each was found by measurement, not inspection, and each has a check in `check.mjs`.

| Defect | Symptom | Fix |
|---|---|---|
| Threshold-based removal | Good videos deleted silently, no way to learn | Rank and demote; removal only from your own rules |
| Hashed duration buckets | `d:mid` collided with `d:long`, weight 7.69, drowned every token | 12 reserved structured slots outside the hash space |
| Duration in seed training | Positives at 1500s, negatives at 300s, split on duration alone | Seeds train with no duration |
| Vocabulary gaps | "I tried MrBeast diet for 24 hours" scored 96% | ~250 token seeds, stemmer, −0.8 prior, coverage gate |
| Hash space too small | `t:dev` collided with `t:millionaire`, inherited −1.27 | `DIM` 4096 → 16384, plus a collision audit |
| Any digit penalised | "7 Fun CS Rabbit Holes" punished like "Top 10 Fails" | `LISTICLE` pattern, real listicle shapes only |
| Topic keywords as training data | Eval fell 24/24 → 14/24; "why" lifted everything | Topics are a scoring bonus, never training data |
| Silent Groq fallback | Key set but unused, nothing said | Typed health states in settings, popup, and on the page |
| JSON mode assumed | Models without `response_format` failed into local | Retry plain, tolerant JSON extraction |
| Harness drift | `evaluate()` scored the raw model, production scored with bonuses | `evaluate()` mirrors production |
| `lastDecay: 0` | A timestamp of 0 read as "never decayed", so decay never ran | `null` means unset; 0 is a valid time |
| Side rails overlapped the thumbnail | Inset box-shadows sat on top of YouTube's thumbnail | Tint the title text instead; nothing is drawn over content |
| Reorder by DOM move | Page visibly thrashed: our move woke our own observer while YouTube's recycler re-inserted the cards | Rank with CSS `order`, which is idempotent and invisible to a childList observer |
| Raw scan counters | "N ranked" climbed forever, because recycled cards were counted again on every rescan | Count into a Set keyed by video id |
