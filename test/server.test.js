import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/server.js';
import { Store } from '../src/store.js';

const fakeSensor = ({ onFail }) => ({ onFail, on: false, preview: null, start() { this.on = true; }, async stop() { this.on = false; }, cameras: () => [] });

async function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'airlock-test-'));
  const app = createApp({ dir, port: 0, makeSensor: fakeSensor });
  const port = await app.listen();
  t.after(async () => { await app.close(); fs.rmSync(dir, { recursive: true }); });
  const call = (method, url, { headers = {}, body } = {}) => new Promise((ok, no) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, agent: false, headers: { connection: 'close', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => ok({ status: res.statusCode, text }));
    });
    req.on('error', no);
    req.end(body && JSON.stringify(body));
  });
  const act = async (name, body = {}) => JSON.parse((await call('POST', `/do/${name}`, { headers: { 'x-airlock': '1' }, body })).text).ok;
  return { app, dir, call, act };
}

test('other sites cannot drive the lock', async (t) => {
  const { call } = await rig(t);
  assert.equal((await call('GET', '/', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call('POST', '/do/leave')).status, 403);
  assert.equal((await call('POST', '/do/toString', { headers: { 'x-airlock': '1' } })).status, 403);
  assert.equal((await call('GET', '/../package.json')).status, 404);
  assert.equal((await call('GET', '/')).status, 200);
});

test('PIN is hashed, files are private, key is never written, wipe removes all', async (t) => {
  const { app, dir, act } = await rig(t);
  assert.equal(await act('setPin', { pin: 'abcd' }), false);
  assert.equal(await act('setPin', { pin: '4821' }), true);
  assert.equal(await act('setPin', { pin: '0000' }), false, 'an existing PIN cannot be replaced');
  await act('key', { key: 'very-secret-key' });
  const disk = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
  assert.ok(!disk.includes('4821') && !disk.includes('very-secret-key'));
  if (process.platform !== 'win32') {
    for (const f of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o077, 0, f);
  }
  app.gate.baseline = { pulse: 60, breath: 12, irregularity: 0.1 };
  assert.equal(await act('pin', { pin: '1111' }), false);
  assert.equal(await act('pin', { pin: '4821' }), true);
  assert.equal(app.sensor.on, false, 'camera waits for consent');
  assert.equal(await act('wipe'), false, 'only while locked');
  await act('consent');
  assert.equal(app.sensor.on, true);
  await act('leave');
  assert.equal(app.sensor.on, false);
  assert.equal(await act('wipe'), false, 'needs the PIN');
  assert.equal(await act('wipe', { pin: '4821' }), true);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a rejected API key can be entered again', async (t) => {
  const { app, act, call } = await rig(t);
  await act('key', { key: 'typo' });
  await act('setPin', { pin: '4821' });
  await act('enrol');
  app.sensor.onFail('SmartSpectra rejected the API key', true);
  assert.equal(app.gate.state, 'LOCKED');
  assert.equal(app.snapshot().hasKey, false);
  await act('key', { key: 'fixed' });
  assert.equal(app.snapshot().hasKey, true);
  assert.equal((await call('GET', '/')).status, 200);
});

test('closing the panel turns the camera off', async (t) => {
  const { app, act } = await rig(t);
  await act('setPin', { pin: '4821' });
  await act('enrol');
  assert.equal(app.sensor.on, true);
  await new Promise((r) => setTimeout(r, 3600));
  assert.equal(app.sensor.on, false);
  assert.equal(app.gate.state, 'LOCKED');
});

test('an edited log line is noticed after a restart', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'airlock-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const s = new Store(dir);
  for (const e of ['ONE', 'TWO', 'THREE']) s.log(e, 'x');
  assert.ok(new Store(dir).auditIntact());
  const f = path.join(dir, 'audit.log');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('TWO', 'TOO'));
  assert.equal(new Store(dir).auditIntact(), false);
});
