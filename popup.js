const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise(r => chrome.runtime.sendMessage(msg, r));

let settings = null;

const STATUS = {
  live: 'Groq is tagging',
  untested: 'key saved, not called yet',
  limited: 'rate limited, local for now',
  'no-key': 'no Groq key, no tags',
  'bad-key': 'Groq rejected the key',
  'bad-model': 'model unavailable',
  error: 'Groq failing, local for now',
  off: 'local ranking only'
};

function paintStatus(health) {
  $('track').dataset.on = settings.enabled ? '1' : '0';

  if (!settings.enabled) {
    $('status').textContent = 'paused';
    $('status').style.color = '#9A9AA3';
    $('fix').style.display = 'none';
    return;
  }

  const state = (health && health.state) || 'off';
  let text = STATUS[state] || state;
  if (state === 'live' && settings.groqModel) text += ' · ' + settings.groqModel;
  if (health && health.paused > 0) text += ' · ' + Math.ceil(health.paused / 1000) + 's';
  $('status').textContent = text;

  const broken = state !== 'live' && state !== 'off';
  $('status').style.color = broken ? '#FF6B6B' : '#9A9AA3';
  $('fix').style.display = broken ? 'block' : 'none';
  $('fix').textContent = state === 'no-key' ? 'Add Groq key' : 'Fix in settings';
}

function paintGate() {
  const on = settings.gateMode !== 'off';
  $('gateAll').dataset.on = on ? '1' : '0';
  $('gateOff').dataset.on = on ? '0' : '1';
}

function paintStats(stats) {
  const cells = [
    [stats.interested, 'interested'],
    [stats.notInterested, 'not for me'],
    [stats.yes, 'played']
  ];
  $('stats').textContent = '';
  for (const [val, label] of cells) {
    const d = document.createElement('div');
    d.className = 'stat';
    const b = document.createElement('b');
    b.textContent = Number(val || 0).toLocaleString();
    const s = document.createElement('span');
    s.textContent = label;
    d.append(b, s);
    $('stats').appendChild(d);
  }
}

/** The top of the learned profile: what "more like this" currently means. */
function paintTags(profile) {
  $('tags').textContent = '';
  const tags = (profile && profile.tags) || [];
  if (!tags.length) {
    const p = document.createElement('span');
    p.className = 'chip';
    p.textContent = 'press Interested on a video to start';
    $('tags').appendChild(p);
    return;
  }
  for (const t of tags.slice(0, 8)) {
    const c = document.createElement('span');
    c.className = 'chip' + (t.weight < 0 ? ' neg' : '');
    c.textContent = t.tag;
    const w = document.createElement('span');
    w.className = 'bias';
    w.textContent = (t.weight > 0 ? '+' : '') + t.weight.toFixed(2);
    c.appendChild(w);
    $('tags').appendChild(c);
  }
}

async function refresh() {
  const r = await send({ type: 'FC_STATS' });
  paintStatus(r.health);
  paintStats(r.stats);
  paintTags(r.profile);
  paintGate();
}

async function init() {
  settings = (await send({ type: 'FC_GET_SETTINGS' })).settings;
  refresh();
}

async function patch(p) {
  const r = await send({ type: 'FC_SET_SETTINGS', patch: p });
  settings = r.settings;
  refresh();
}

$('track').addEventListener('click', () => patch({ enabled: !settings.enabled }));
$('gateAll').addEventListener('click', () => patch({ gateMode: 'all' }));
$('gateOff').addEventListener('click', () => patch({ gateMode: 'off' }));
$('fix').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('open').addEventListener('click', () => chrome.runtime.openOptionsPage());

init();
