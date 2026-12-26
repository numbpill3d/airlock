#!/usr/bin/env node
// Airlock controller. Owns the camera, the PIN and the door. The browser page
// is only a panel: it shows state and sends requests, it cannot open the door.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAMERA_STATES, Gate, limitsFor } from './gate.js';
import { SignalBuffer } from './signals.js';
import { Store } from './store.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css'],
  '/panel.js': ['panel.js', 'text/javascript'],
  '/font.woff2': ['font.woff2', 'font/woff2'],
};

const HELP = `airlock [options]
  --sim            made-up signals, no camera or key, nothing saved
  --port N         default 8750
  --no-open        do not open the browser
  --on-door FILE   run FILE with "open" or "close" when the door moves
  --sdk-pulse      use SmartSpectra's own pulse (downloads 185 MB each session)
  --talking        pause while you talk (downloads a second SDK model)
  --list-cameras   print cameras and exit`;

export function createApp({ sim = false, dir = null, port = 8750, onDoor = null, gateConfig = {}, makeSensor }) {
  const store = new Store(sim ? null : dir);
  const buffer = new SignalBuffer();
  let apiKey = process.env.SMARTSPECTRA_API_KEY || '';
  const clients = new Set();
  let lastClientAt = Date.now();

  const sensor = makeSensor({
    buffer,
    getKey: () => apiKey,
    getCamera: () => store.data.camera,
    onFail(message, badKey) {
      if (badKey) apiKey = '';   // brings the key screen back
      gate.fail(message);
    },
  });

  const gate = new Gate({
    config: gateConfig,
    baseline: store.data.baseline,
    armed: store.data.armed,
    emit(type, value) {
      if (type === 'camera') (value ? sensor.start() : sensor.stop());
      if (type === 'log') store.log(value.event, value.reason);
      if (type === 'baseline') store.save({ baseline: value });
      if (type === 'door' && onDoor) {
        execFile(onDoor, [value ? 'open' : 'close'], (err) => err && console.error('door hook:', err.message));
      }
    },
  });

  function snapshot() {
    const reading = CAMERA_STATES.has(gate.state) ? buffer.read() : null;
    return {
      sim,
      pulseSource: sensor.pulseSource,
      state: gate.state,
      reason: gate.reason,
      reading,
      baseline: gate.baseline,
      limits: gate.baseline ? limitsFor(gate.baseline, gate.cfg, gate.state === 'DEFER' ? gate.cfg.release : 1) : null,
      armed: gate.armed,
      hasKey: sim || !!apiKey,
      hasPin: !!store.data.pin,
      camera: store.data.camera,
      pausedMs: Math.max(0, gate.lockedUntil - Date.now()),
      audit: store.audit.slice(-40),
      auditIntact,
      profile: sim ? sensor.profile : undefined,
    };
  }
  const auditIntact = store.auditIntact();

  const actions = {
    key: ({ key }) => { apiKey = String(key ?? '').trim(); return !!apiKey; },
    camera: ({ id }) => { store.save({ camera: id ? String(id) : null }); return true; },
    setPin({ pin }) {
      if (store.data.pin || !/^\d{4,8}$/.test(pin)) return false;
      store.setPin(pin);
      store.log('PIN ENROLLED');
      return true;
    },
    enrol: () => !!store.data.pin && !gate.baseline && gate.enrol(),
    // Throttled before hashing, so a paused keypad learns nothing.
    pin: ({ pin }) => Date.now() >= gate.lockedUntil && gate.submitPin(store.checkPin(String(pin))),
    override: ({ pin }) => Date.now() >= gate.lockedUntil && gate.override(store.checkPin(String(pin))),
    consent: () => gate.consent(),
    leave: () => gate.leave(),
    clearFlag: () => gate.clearFlag(),
    arm({ on }) {
      if (gate.state !== 'LOCKED') return false;
      gate.armed = on === true;
      store.save({ armed: gate.armed });
      store.log(gate.armed ? 'SIGNAL MODE ARMED' : 'SIGNAL MODE OFF', 'by person at panel');
      return true;
    },
    redoBaseline({ pin }) {
      if (gate.state !== 'LOCKED' || !gate.pin(store.checkPin(String(pin)))) return false;
      gate.baseline = null;
      store.save({ baseline: null });
      store.log('BASELINE DELETED');
      return true;
    },
    wipe({ pin }) {
      if (gate.state !== 'LOCKED') return false;
      if (store.data.pin && !gate.pin(store.checkPin(String(pin)))) return false;
      store.wipe();
      gate.baseline = null;
      gate.armed = false;
      return true;
    },
    simProfile({ name }) {
      if (!sim || !['settled', 'raised', 'empty'].includes(name)) return false;
      sensor.profile = name;
      return true;
    },
  };

  const send = (res, code, type, body) => {
    res.writeHead(code, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    });
    res.end(body);
  };

  const server = http.createServer((req, res) => {
    // Other websites must not be able to drive the lock: pin the Host header
    // (DNS rebinding) and require a header that forces a CORS preflight.
    const own = server.address().port;
    if (![`127.0.0.1:${own}`, `localhost:${own}`].includes(req.headers.host)) return send(res, 403, 'text/plain', 'wrong host');
    const url = req.url.split('?')[0];

    if (req.method === 'POST' && url.startsWith('/do/')) {
      const name = url.slice(4);
      if (req.headers['x-airlock'] !== '1' || !Object.hasOwn(actions, name)) return send(res, 403, 'text/plain', 'refused');
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        let ok = false;
        try { ok = !!actions[name](JSON.parse(body || '{}')); } catch (err) { console.error(name, err.message); }
        send(res, 200, 'application/json', JSON.stringify({ ok }));
        push();
      });
      return;
    }
    if (req.method !== 'GET') return send(res, 405, 'text/plain', 'no');
    if (url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      clients.add(res);
      req.on('close', () => { clients.delete(res); lastClientAt = Date.now(); });
      push();
      return;
    }
    if (url === '/preview') {
      return sensor.preview ? send(res, 200, 'application/octet-stream', sensor.preview) : send(res, 204, 'text/plain');
    }
    if (url === '/cameras') {
      let cams = [];
      try { cams = sim ? [] : sensor.cameras(); } catch (err) { console.error('cameras:', err.message); }
      return send(res, 200, 'application/json', JSON.stringify(cams));
    }
    const file = FILES[url];
    if (!file) return send(res, 404, 'text/plain', 'not found');
    fs.readFile(path.join(ROOT, 'public', file[0]), (err, data) => (err ? send(res, 404, 'text/plain', 'missing') : send(res, 200, file[1], data)));
  });

  function push() {
    if (!clients.size) return;
    const line = `data: ${JSON.stringify({ ...snapshot(), traces: buffer.drain() })}\n\n`;
    for (const c of clients) c.write(line);
  }

  const timer = setInterval(() => {
    // No panel means nobody can see that the camera is on, so turn it off.
    if (!clients.size && CAMERA_STATES.has(gate.state) && Date.now() - lastClientAt > 3000) {
      gate.log('PANEL CLOSED', 'camera stopped');
      gate.enter('LOCKED');
    }
    gate.tick(buffer.read());
    push();
  }, 200);

  return {
    server, gate, store, sensor, buffer, snapshot,
    listen: () => new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', () => ok(server.address().port)); }),
    async close() {
      clearInterval(timer);
      for (const c of clients) c.end();
      server.close();
      await sensor.stop();
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  if (args.includes('--help')) return console.log(HELP);
  if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));
  const sim = args.includes('--sim');

  let makeSensor;
  if (sim) {
    const { SimSensor } = await import('./sim.js');
    makeSensor = (o) => new SimSensor(o);
  } else {
    const { Sensor, listCameras } = await import('./sensor.js');
    if (args.includes('--list-cameras')) return console.log(listCameras());
    makeSensor = (o) => Object.assign(new Sensor({ ...o, talking: args.includes('--talking'), sdkPulse: args.includes('--sdk-pulse') }), { cameras: listCameras });
  }

  const dir = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'airlock');
  const app = createApp({ sim, dir, port: Number(value('--port') ?? 8750), onDoor: value('--on-door'), makeSensor });
  const url = `http://127.0.0.1:${await app.listen()}/`;
  console.log(`AIRLOCK ${sim ? '(SIMULATED INPUT) ' : ''}panel: ${url}   Ctrl+C to stop`);
  if (!args.includes('--no-open')) {
    const [cmd, ...pre] = { darwin: ['open'], win32: ['cmd', '/c', 'start', ''] }[process.platform] ?? ['xdg-open'];
    spawn(cmd, [...pre, url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
  let closing = false;
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, async () => {
      if (closing) process.exit(1);
      closing = true;
      await app.close();
      process.exit(0);
    });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err.code === 'EADDRINUSE' ? 'Port in use. Is Airlock already running? Try --port 8751.' : err); process.exit(1); });
}
