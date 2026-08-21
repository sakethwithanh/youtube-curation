# Deploying Deliberate

Four options, cheapest first. Pick by how many people need it.

| | Who it reaches | Cost | Auto-updates | Nagging |
|---|---|---|---|---|
| **A. Unpacked** | just you | free | no | Chrome nags on every restart |
| **B. Unlisted store listing** | anyone with the link | $5 once (Chrome), free (Edge) | yes | none |
| **C. Public listing** | everyone | same | yes | none |
| **D. Signed self-host** | anyone, Firefox only | free | yes | needs an MV3 port |

**Recommendation: B.** It removes the developer-mode nagging, gives you real
auto-updates, and the extension stays invisible to everyone you do not send the
link to. Public listing is a much bigger commitment for a tool whose setup step
is "go get your own API key".

## Build the package

```powershell
python tools/make-icons.py                                  # only if icons changed
node check.mjs                                              # must pass first
powershell -ExecutionPolicy Bypass -File tools/package.ps1
```

Produces `dist/deliberate-<version>.zip` — currently **86 KB**. The script ships
runtime files only and throws if any `.mjs`, `.md` or `.py` leaked in, or if an
icon is missing.

Bump `version` in `manifest.json` before every upload. Stores reject a re-upload
of an existing version number.

## A. Unpacked (what you are doing now)

`edge://extensions` → Developer mode → **Load unpacked**.

Fine for yourself. Two annoyances: Chrome shows a "Disable developer mode
extensions" bubble on each restart, and there are no updates — you reload by hand.

## B / C. Chrome Web Store

1. Pay the one-time $5 developer fee at
   <https://chrome.google.com/webstore/devconsole>
2. **New item** → upload `dist/deliberate-3.0.0.zip`
3. Fill the listing (copy below)
4. **Visibility → Unlisted** for option B, **Public** for option C
5. Submit. Review is usually a few days; extensions touching a big site's DOM
   sometimes take longer.

### Edge Add-ons

Same zip, no fee: <https://partner.microsoft.com/dashboard/microsoftedge>.
Since you use Edge, do this one first — free and typically faster.

## What review will ask about

Have answers ready. These are the parts of this extension that draw questions.

**Permission justifications** — required field, one per permission:

| Permission | Justification to paste |
|---|---|
| `storage` | Stores the user's ranking preferences, learned topic weights and feedback history on their own device. Nothing is synced or transmitted. |
| `host_permissions: www.youtube.com` | The extension reads video titles and channel names on YouTube feed pages in order to rank them, and adds Interested / Not for me controls to each card. It runs on no other site. |
| `host_permissions: api.groq.com` | Sends video titles to the Groq API, using the user's own API key, to score and tag them. This is the only outbound request the extension makes. |

**Single purpose** — state it in one line: *ranks the user's YouTube feed and
asks for confirmation before playing a video*. Do not describe it as doing
anything else; a vague purpose is the most common rejection.

**Remote code** — answer **no**. All code is in the package. Fonts are bundled,
so there is no CDN fetch. This is worth saying explicitly, because bundled fonts
are unusual enough that reviewers check.

**Data disclosure** — you must tick that you transmit data to a third party, and
disclose it honestly. Video titles and channel names go to Groq. Tick **not**
sold, **not** used for anything unrelated to the single purpose, **not** used for
creditworthiness.

**Privacy policy URL** — mandatory once you disclose any data handling. Host
`PRIVACY.md` somewhere public (a GitHub repo or a Gist is accepted) and paste
the URL.

## Listing copy

**Name:** Deliberate

**Short description** (132 char limit):

> Ranks your YouTube feed instead of hiding things. Interested / Not for me teaches it what you actually want to watch.

**Detailed description:**

> Deliberate reorders your YouTube feed so the videos worth your time come first.
> It never hides anything for scoring low — a filter that deletes what it
> misjudges gives you no way to correct it. Videos it rates lower simply move
> toward the end of the feed, still readable and still one click away.
>
> Every card gets Interested and Not for me buttons. Those answers are the
> training signal: press Interested on a database deep-dive and other database
> videos rise, including ones whose titles share no words with it.
>
> Clicking a video asks one question first: do you want to watch this? Yes plays
> it. No just closes the prompt and changes nothing.
>
> A slice of every feed is reserved for videos the ranker is unsure about, so it
> can discover when it has been wrong about a subject.
>
> Requires a free Groq API key (console.groq.com/keys) for topic tagging. Without
> one it still ranks using an on-device model and makes no network requests.
>
> Everything is stored locally. No account, no analytics, no tracking.

**Category:** Productivity
**Language:** English

**Screenshots** — 1280×800 or 640×400, at least one, five is better:

1. A ranked feed with blue *FOR YOU* titles and a yellow *WORTH A LOOK*
2. The gate open over a video
3. Interested / Not for me on a hovered card
4. Settings → *What it has learned about you*, with tag weights filled in
5. Settings → topic editor

Take these after using it for a day, so the profile panel has real weights in it
rather than an empty state.

## Before you submit

- [ ] `node check.mjs` passes
- [ ] `version` bumped in `manifest.json`
- [ ] Used it yourself for a day on a real feed
- [ ] Key removed from your own build? **No** — the key lives in local storage,
      never in the package. Confirm with:
      `powershell -Command "Select-String -Path dist\*.zip -Pattern gsk_"` → no match
- [ ] `PRIVACY.md` hosted at a public URL
- [ ] Screenshots taken at 1280×800

## Known gaps for a public listing

Honest list, because these will come up:

- **Setup friction.** Every user needs their own Groq key. For a public listing
  that is a steep first step, and the most likely source of bad reviews. A
  proxy server of your own would remove it, and would also mean you pay for
  everyone's inference and become the data controller.
- **`:has()` selector** needs Chrome/Edge 105+. Set that as the minimum
  supported version in the listing.
- **YouTube DOM churn.** The card selectors in `content.js:12` will break when
  YouTube redesigns. Public listings get one-star reviews within days of that
  happening, so plan to watch for it.
- **No Firefox build.** Would need `browser.*` shims and a manifest variant.
