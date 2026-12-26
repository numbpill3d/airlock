import assert from 'node:assert/strict';
import test from 'node:test';
import sdkModule from '@smartspectra/node-sdk';
import { Sensor } from '../src/sensor.js';
import { SignalBuffer } from '../src/signals.js';

const { SmartSpectraErrorCode: E } = sdkModule;
const settle = () => new Promise((r) => setTimeout(r, 15));

function rig() {
  const made = [];
  const failures = [];
  class SDK {
    constructor() { this.on_ = {}; made.push(this); }
    on(name, fn) { this.on_[name] = fn; }
    useCamera() {}
    start() {}
    async stopAsync() {}
    async destroy() { this.destroyed = true; }
  }
  const buffer = new SignalBuffer();
  const sensor = new Sensor({ buffer, getKey: () => 'k', getCamera: () => '', onFail: (...a) => failures.push(a), SDK, waitMs: 1 });
  return { made, failures, buffer, sensor };
}

test('a dropped connection reconnects, then gives up after five tries', async () => {
  const r = rig();
  await r.sensor.start();
  for (let i = 0; i < 5; i++) {
    r.made.at(-1).on_.error(E.kNetworkError, 'net');
    assert.equal(r.buffer.read().reconnecting, true);
    await settle();
    assert.equal(r.made.length, i + 2);
    assert.equal(r.made.at(-2).destroyed, true);
  }
  assert.equal(r.failures.length, 0);
  r.made.at(-1).on_.validationStatus(0, 0, '');
  assert.equal(r.buffer.read().reconnecting, false);
  r.made.at(-1).on_.error(E.kNetworkError, 'net');
  await settle();
  assert.equal(r.made.length, 6);
  assert.match(r.failures[0][0], /cannot reach/);
});

test('stopping cancels a reconnect, so the camera stays off', async () => {
  const r = rig();
  await r.sensor.start();
  r.made[0].on_.error(E.kNetworkError, 'net');
  r.sensor.stop();
  await settle();
  assert.equal(r.made.length, 1);
  assert.equal(r.buffer.read().reconnecting, false);
});

test('a rejected key is not retried', async () => {
  const r = rig();
  await r.sensor.start();
  r.made[0].on_.error(E.kAuthenticationFailed, 'bad');
  await settle();
  assert.equal(r.made.length, 1);
  assert.equal(r.failures[0][1], true);
});

test('by default the SDK is asked for breathing only, so nothing big downloads', async () => {
  const { MetricType, breathingMetrics } = sdkModule;
  for (const sdkPulse of [false, true]) {
    let asked;
    class SDK { constructor(o) { asked = o.requestedMetrics; } on() {} useCamera() {} start() {} async stopAsync() {} async destroy() {} }
    const buffer = new SignalBuffer();
    const sensor = new Sensor({ buffer, getKey: () => 'k', getCamera: () => '', onFail() {}, SDK, sdkPulse });
    await sensor.start();
    assert.equal(asked.includes(MetricType.PULSE_RATE), sdkPulse);
    if (!sdkPulse) assert.deepEqual(asked, [...breathingMetrics]);
    await sensor.stop();
  }
});

test('a second face also clears the pulse window', () => {
  const r = rig();
  r.sensor.estimator.add(1, new Float64Array(432));
  r.buffer.validation(2, '');
  assert.equal(r.sensor.estimator.frames.length, 0);
});
