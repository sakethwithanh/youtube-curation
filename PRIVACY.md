# Privacy policy — Deliberate

Last updated: 21 August 2026

## Short version

Deliberate stores everything on your own computer. It sends video titles, channel
names and durations to Groq, and nothing else, to nobody else. There is no
analytics, no tracking, no account, and no server belonging to this extension.

## What is collected, and where it goes

| Data | Where it is stored | Is it sent anywhere? |
|---|---|---|
| Video titles, channel names, durations from your feed | `chrome.storage.local` on this device | **Yes — to Groq**, to be scored and tagged |
| Your Interested / Not for me / gate answers | `chrome.storage.local` | No |
| Learned tag weights and channel scores | `chrome.storage.local` | No |
| Your topics, seeds and settings | `chrome.storage.local` | Topic names and keywords are included in the Groq prompt |
| Your Groq API key | `chrome.storage.local` | Sent only to `api.groq.com`, as the request's own auth header |

`chrome.storage.local` is on-device storage. It is **not** `chrome.storage.sync`,
so none of it is uploaded to your browser account or shared between machines.

## What is never collected

- Video content, audio, or transcripts
- Your YouTube watch history, account, subscriptions, or identity
- Cookies, or any other site's data
- Your IP address or location (this extension never sees them; Groq sees the IP
  of whatever connection made the request, as with any HTTPS call)
- Anything at all from any site other than `www.youtube.com`

## The third party

Video titles, channel names and durations are sent to **Groq**
(`api.groq.com`) using **your own API key**, in order to score each video and
generate topic tags. Groq's handling of that data is governed by their terms,
not by this document: <https://groq.com/privacy-policy/>

To stop this entirely, set **Mode** to *Local only* in Settings, or remove the
API key. The extension then ranks with its on-device model and makes no network
requests of any kind.

## Data retention

- **Tag cache:** up to 8,000 videos, pruned oldest first
- **Feedback history:** the most recent 2,000 answers, pruned oldest first
- **Tag weights:** up to 400 tags, decaying 1% per day; the weakest are dropped

**Settings → Data → Reset everything** deletes all of it immediately.
**Forget what it learned** clears only the learned profile.
Uninstalling the extension deletes all of it, since it only ever lived in the
browser's local storage for this extension.

## Export

**Settings → Data → Export** writes everything to a JSON file so you can read
exactly what is held. Your API key is redacted from that export.

## No remote code

All code ships inside the extension package. The Space Grotesk font files are
bundled, not fetched from Google Fonts or any CDN. Nothing is downloaded and
executed at runtime.

## Contact

This is a personal project. Raise issues wherever you obtained it.
