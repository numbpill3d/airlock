'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
let S = null;
let shown = '';

async function act(name, body = {}) {
  try {
    const r = await fetch(`/do/${name}`, { method: 'POST', headers: { 'x-airlock': '1' }, body: JSON.stringify(body) });
    return (await r.json()).ok;
  } catch { return false; }
}

// ---- Which screen are we on -------------------------------------------------
function screen() {
  if (!S.hasKey && ['LOCKED', 'NO_READING'].includes(S.state)) return 'KEY';
  if (S.state !== 'LOCKED') return S.state;
  if (!S.hasPin) return 'SETPIN';
  if (!S.baseline) return 'BASELINE';
  return 'LOCKED';
}

const TITLES = {
  KEY: ['SETUP 1/3', 'Connect SmartSpectra'],
  SETPIN: ['SETUP 2/3', 'Choose a PIN of 4 to 8 digits on the keypad'],
  BASELINE: ['SETUP 3/3', 'Record your resting baseline'],
  LOCKED: ['LOCKED', 'Enter your PIN'],
  CONSENT: ['PIN OK', 'Second factor: camera check'],
  SCANNING: ['SCANNING', 'Sit still, face the camera, breathe normally'],
  ENROLLING: ['RECORDING', 'Sit still, face the camera, breathe normally'],
  GRANTED: ['GRANTED', ''],
  DEFER: ['DEFER', 'Take a moment. The door will open by itself when you settle.'],
  FLAGGED: ['SIGNAL', 'Demo state. In a real opt-in setup, a contact you chose would be told now. Nothing was sent.'],
  NO_READING: ['NO READING', ''],
};

const ways = 'You can also enter your PIN again on the keypad to override. Overrides are always allowed and always logged.';

const VIEWS = {
  KEY() {
    const input = el('input', { type: 'password', placeholder: 'SmartSpectra API key', autocomplete: 'off' });
    input.setAttribute('aria-label', 'SmartSpectra API key');
    const form = el('form', { className: 'row' }, input, el('button', { className: 'main', textContent: 'USE KEY' }));
    form.onsubmit = (e) => { e.preventDefault(); act('key', { key: input.value }); };
    const link = el('a', { href: 'https://physiology.presagetech.com/auth/register', target: '_blank', rel: 'noreferrer', textContent: 'physiology.presagetech.com' });
    link.style.color = 'inherit';
    return [form, el('p', {}, 'Free keys: ', link, '. The key is kept in memory until you stop Airlock. To skip this step, put it in a .env file.')];
  },
  SETPIN: () => [el('p', { textContent: 'The PIN is the first factor. Only a salted hash of it is stored, on this computer.' })],
  BASELINE: () => [
    el('p', { textContent: 'Airlock compares you with yourself, not with an average person. Rest for a few minutes first, then record about 45 seconds.' }),
    consentText('Up to three numbers are saved on this computer: average pulse, breathing rate and breathing unevenness.'),
    el('button', { className: 'main', textContent: 'I AGREE, START CAMERA', onclick: () => act('enrol') }),
  ],
  CONSENT: () => [
    consentText('The log gets the outcome and the reason, never your pulse or breathing numbers.'),
    el('div', { className: 'row' },
      el('button', { className: 'main', textContent: 'I AGREE, START CAMERA', onclick: () => act('consent') }),
      el('button', { textContent: 'NO, LEAVE', onclick: () => act('leave') })),
    el('p', { textContent: `Rather not use the camera? ${ways}` }),
  ],
  DEFER: () => [el('p', { textContent: `The breathing rate is a 30 second average, so it trails how you feel now. ${ways}` })],
  FLAGGED: () => [
    el('button', { className: 'main', textContent: "I'M FINE, CLEAR IT", onclick: () => act('clearFlag') }),
    el('p', { textContent: ways }),
  ],
  NO_READING: () => [
    el('p', { textContent: 'This is about the picture or the connection, not about you.' }),
    el('button', { className: 'main', textContent: 'SCAN AGAIN', onclick: () => act('consent') }),
    el('p', { textContent: ways }),
  ],
};

function consentText(last) {
  return el('ul', {},
    el('li', { textContent: 'The camera measures your pulse and breathing.' }),
    el('li', { textContent: 'It starts when you agree and stops when the check ends, you leave, or this page closes.' }),
    el('li', { textContent: 'Video is measured on this computer and never saved. The Presage SDK goes online to check the API key, load models and count usage. Its telemetry is off.' }),
    el('li', { textContent: last }));
}

// ---- Drawing ------------------------------------------------------------------
const GAUGES = {
  pulse: { min: 40, max: 130, show: (v) => v.toFixed(0) },
  breath: { min: 4, max: 36, show: (v) => v.toFixed(0) },
  irregularity: { min: 0, max: 0.8, show: (v) => (v * 100).toFixed(0) },
};

function drawGauges() {
  for (const [name, g] of Object.entries(GAUGES)) {
    const box = $(`g-${name}`);
    const pct = (v) => `${Math.max(0, Math.min(100, ((v - g.min) / (g.max - g.min)) * 100))}%`;
    const v = S.reading?.[name] ?? null;
    const base = S.baseline?.[name] ?? null;
    const limit = S.limits?.[name] ?? null;
    box.querySelector('output').textContent = v === null ? '--' : g.show(v);
    box.querySelector('.fill').style.width = v === null ? '0' : pct(v);
    box.querySelector('.base').hidden = base === null;
    box.querySelector('.limit').hidden = limit === null;
    if (base !== null) box.querySelector('.base').style.left = pct(base);
    if (limit !== null) box.querySelector('.limit').style.left = pct(limit);
    box.classList.toggle('over', v !== null && limit !== null && v > limit);
  }
  const h = S.reading?.hrv;
  $('hrv').textContent = h ? `| HRV ${h.toFixed(0)} ms, shown only, not used` : '';
}

const traces = { wave: [], chest: [] };
const SPAN = { wave: 10, chest: 30 };

function drawTrace(name) {
  const c = $(name);
  const g = c.getContext('2d');
  const pts = traces[name];
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#333';
  for (let i = 1; i < 10; i++) g.fillRect(Math.round((i * c.width) / 10), 0, 1, c.height);
  g.fillRect(0, c.height / 2, c.width, 1);
  if (pts.length < 2) {
    g.fillStyle = '#a0a0a0';
    g.font = '22px Departure, monospace';
    g.fillText('NO SIGNAL', 14, c.height / 2 - 10);
    return;
  }
  const end = pts[pts.length - 1][0];
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
  const scale = (c.height - 16) / (hi - lo || 1);
  g.strokeStyle = '#e8e8e8';
  g.lineWidth = 2;
  g.beginPath();
  for (const [t, v] of pts) g.lineTo(c.width * (1 - (end - t) / SPAN[name]), c.height - 8 - (v - lo) * scale);
  g.stroke();
}

async function drawPreview() {
  if (S && !$("scan").hidden && !S.sim) {
    try {
      const r = await fetch('/preview');
      if (r.status === 200) {
        const px = new Uint8Array(await r.arrayBuffer());
        const img = new ImageData(192, 108);
        for (let i = 0; i < px.length; i++) { img.data.fill(px[i], i * 4, i * 4 + 3); img.data[i * 4 + 3] = 255; }
        $('preview').getContext('2d').putImageData(img, 0, 0);
      }
    } catch { /* the event stream reports a lost connection */ }
  }
  setTimeout(drawPreview, 130);
}

function drawPacer() {
  if (!$('pacer').hidden) {
    const t = (performance.now() / 1000) % 10;   // 4 s in, 6 s out
    const inhale = t < 4;
    // A block of constant size: a growing bar would change the light on the face.
    $('pace').style.left = `${(inhale ? t / 4 : (10 - t) / 6) * 94}%`;
    $('paceText').textContent = inhale ? `IN ${Math.ceil(4 - t)}` : `OUT ${Math.ceil(10 - t)}`;
  }
  requestAnimationFrame(drawPacer);
}

function hintText() {
  const r = S.reading;
  if (!r) return '';
  if (S.sim) return `Simulated, no camera. ${Math.round(r.progress * 100)}%`;
  if (r.reconnecting) return 'Connection to SmartSpectra dropped. Reconnecting, stay there.';
  if (r.code === null) return 'Starting camera';
  if (r.loading) return 'You can relax: the SDK is downloading its pulse model. This is slow on slow internet.';
  if (r.code === 2) return 'One person at a time. Measurement restarted.';
  if (!r.captureOk) return r.hint || 'Adjusting';
  if (r.talking) return 'Paused while you talk';
  if (r.progress < 1) return `Picture good. Collecting ${Math.round(r.progress * 100)}%`;
  if (r.breath === null) return 'Waiting for a steady reading';
  if (r.pulse === null) return 'Breathing found. Looking for your pulse: keep still, light on your face.';
  return 'Picture good. Checking.';
}

// ---- Apply a snapshot -----------------------------------------------------------
function render() {
  const now = screen();
  const scanning = S.reading !== null;
  if (now !== shown) {
    shown = now;
    $('view').replaceChildren(...(VIEWS[now]?.() ?? []));
    $('pin').value = '';
    $('pinNote').textContent = '';
    if (['LOCKED', 'SETPIN'].includes(now)) $('pin').focus();
    // Never leave one person's waveform on screen for the next.
    if (now !== 'GRANTED' && now !== 'DEFER' && now !== 'FLAGGED') { traces.wave = []; traces.chest = []; }
  }
  const [title, line] = TITLES[now];
  const detail = ['BASELINE', 'KEY'].includes(now) && S.reason ? S.reason
    : ['GRANTED', 'NO_READING'].includes(now) ? S.reason
      : ['DEFER', 'FLAGGED'].includes(now) && S.reason ? `${line} (${S.reason})` : line;
  if ($('state').textContent !== title) $('state').textContent = title;
  if ($('detail').textContent !== detail) $('detail').textContent = detail;
  document.body.classList.toggle('alert', ['DEFER', 'FLAGGED', 'NO_READING'].includes(now));
  document.body.classList.toggle('open', S.state === 'GRANTED');
  $('doorText').textContent = S.state === 'GRANTED' ? 'OPEN' : 'CLOSED, LOCKED';
  const lamp = S.state === 'ENROLLING' ? 'SCANNING' : S.state === 'CONSENT' ? 'LOCKED' : S.state;
  for (const li of $('lamps').children) {
    li.classList.toggle('on', li.dataset.lamp === lamp);
    li.classList.toggle('red', ['DEFER', 'NO_READING', 'FLAGGED'].includes(li.dataset.lamp));
  }

  $('input').textContent = S.sim ? 'SIMULATED INPUT, NOT A REAL PERSON' : scanning ? 'CAMERA ON: PRESAGE SMARTSPECTRA' : 'CAMERA OFF';
  $('input').classList.toggle('red', S.sim);
  $('armedTag').hidden = !S.armed;
  $('pulseNote').textContent = { airlock: "experimental, Airlock's own estimate from skin colour", sdk: 'SmartSpectra, relative, not blood pressure' }[S.pulseSource] ?? 'simulated';
  $('scan').hidden = !scanning;
  $('hint').textContent = hintText();
  $('pacer').hidden = S.state !== 'DEFER';
  $('leave').disabled = S.state === 'LOCKED';
  drawGauges();

  const pinWord = { SETPIN: 'NEW PIN', DEFER: 'PIN TO OVERRIDE', FLAGGED: 'PIN TO OVERRIDE', NO_READING: 'PIN TO OVERRIDE', CONSENT: 'PIN TO OVERRIDE' }[now] ?? 'PIN';
  $('pinLabel').textContent = pinWord;
  if (S.pausedMs > 0) $('pinNote').textContent = `Too many tries. Wait ${Math.ceil(S.pausedMs / 1000)} s.`;
  else if ($('pinNote').textContent.startsWith('Too many')) $('pinNote').textContent = '';

  $('arm').checked = S.armed;
  for (const id of ['arm', 'redo', 'wipe', 'camera']) $(id).disabled = S.state !== 'LOCKED';
  $('camera').value = S.camera ?? '';
  $('simbox').hidden = !S.sim;
  for (const b of $('simbox').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.profile === S.profile);

  $('chain').textContent = S.auditIntact ? 'outcomes only, chain intact' : 'WARNING: chain broken, file was edited';
  const last = S.audit.at(-1)?.link ?? '';
  const body = document.querySelector('tbody');
  if (body.dataset.last !== last) {
    body.dataset.last = last;
    body.replaceChildren(...[...S.audit].reverse().map((e) => el('tr', {},
      el('td', { textContent: new Date(e.at).toLocaleString('sv-SE') }), el('td', { textContent: e.event }), el('td', { textContent: e.reason }))));
  }

  for (const name of ['wave', 'chest']) {
    traces[name].push(...S.traces[name]);
    const end = traces[name].at(-1)?.[0];
    while (traces[name].length && traces[name][0][0] < end - SPAN[name]) traces[name].shift();
    drawTrace(name);
  }
}

// ---- Input ------------------------------------------------------------------------
for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLEAR', '0', 'ENTER']) {
  const b = el('button', { type: k === 'ENTER' ? 'submit' : 'button', textContent: k, className: k.length > 1 ? 'word' : '' });
  if (k !== 'ENTER') b.onclick = () => { $('pin').value = k === 'CLEAR' ? '' : ($('pin').value + k).slice(0, 8); };
  $('keys').append(b);
}
$('keypad').onsubmit = async (e) => {
  e.preventDefault();
  const pin = $('pin').value;
  $('pin').value = '';
  if (!pin) return;
  const name = { SETPIN: 'setPin', LOCKED: 'pin', CONSENT: 'override', DEFER: 'override', FLAGGED: 'override', NO_READING: 'override' }[screen()];
  if (!name) { $('pinNote').textContent = 'Not needed right now.'; return; }
  if (!await act(name, { pin })) $('pinNote').textContent = name === 'setPin' ? 'Use 4 to 8 digits.' : 'PIN refused.';
};
$('leave').onclick = () => act('leave');
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') act('leave'); });
$('arm').onchange = (e) => act('arm', { on: e.target.checked });
$('camera').onchange = (e) => act('camera', { id: e.target.value });
$('redo').onclick = async () => {
  const ok = await act('redoBaseline', { pin: $('pin').value });
  $('pin').value = '';
  $('pinNote').textContent = ok ? '' : 'Type your PIN above, then press redo.';
};
let wipeArmed = 0;
$('wipe').onclick = async () => {
  if (Date.now() - wipeArmed > 5000) {
    wipeArmed = Date.now();
    $('wipe').textContent = 'Press again: PIN, baseline, log';
    setTimeout(() => { $('wipe').textContent = 'Delete everything (enter PIN first)'; }, 5000);
    return;
  }
  wipeArmed = 0;
  const ok = await act('wipe', { pin: $('pin').value });
  $('pin').value = '';
  $('pinNote').textContent = ok ? '' : 'Type your PIN above, then press delete.';
};
$('simbox').onclick = (e) => { if (e.target.dataset.profile) act('simProfile', { name: e.target.dataset.profile }); };

fetch('/cameras').then((r) => r.json()).then((cams) => {
  for (const c of cams) $('camera').append(el('option', { value: c.id, textContent: c.name || c.id }));
  if (S) $('camera').value = S.camera ?? '';
}).catch(() => {});

const events = new EventSource('/events');
events.onopen = () => { $('link').textContent = 'CONTROLLER ONLINE'; $('link').classList.remove('red'); };
events.onerror = () => { $('link').textContent = 'CONTROLLER OFFLINE'; $('link').classList.add('red'); };
events.onmessage = (e) => { S = JSON.parse(e.data); render(); };
drawPreview();
drawPacer();
