import assert from 'node:assert/strict';
import test from 'node:test';
import { SignalBuffer, breathIrregularity } from '../src/signals.js';

function breathing(periods, { rate = 10, drift = 0, noise = 0 } = {}) {
  const out = [];
  let t = 0;
  for (const p of periods) {
    for (let i = 0; i < p * rate; i++) {
      out.push({ t: Math.round(t * 1e6), v: Math.sin((2 * Math.PI * i) / (p * rate)) + drift * t + noise * Math.sin(t * 97) });
      t += 1 / rate;
    }
  }
  return out;
}

test('regular breathing scores low, uneven breathing scores high', () => {
  const even = breathIrregularity(breathing([4, 4, 4, 4, 4, 4, 4, 4]));
  const uneven = breathIrregularity(breathing([2, 6, 2.5, 7, 2, 5, 2, 6]));
  assert.ok(even < 0.1, `even ${even}`);
  assert.ok(uneven > 0.4, `uneven ${uneven}`);
});

test('drift and small noise do not look like uneven breathing', () => {
  const v = breathIrregularity(breathing([4, 4, 4, 4, 4, 4, 4, 4], { drift: 0.05, noise: 0.15 }));
  assert.ok(v < 0.2, `${v}`);
});

test('too short or flat gives no answer', () => {
  assert.equal(breathIrregularity(breathing([4, 4])), null);
  assert.equal(breathIrregularity(Array.from({ length: 300 }, (_, i) => ({ t: i * 1e5, v: 1 }))), null);
});

function rig() {
  const r = { t: 1000 };
  r.b = new SignalBuffer({ now: () => r.t });
  r.feed = (seconds, { pulse = 70, stable = true } = {}) => {
    for (let i = 0; i < seconds; i++) {
      r.t += 1000;
      r.b.metrics({ cardio: { pulseRate: [{ value: pulse, stable }] }, breathing: { rate: [{ value: 14, stable }] } });
    }
  };
  return r;
}

test('readings wait for the SDK warm-up times', () => {
  const r = rig();
  r.b.validation(0);
  r.feed(11);
  assert.equal(r.b.read().pulse, null);
  r.feed(2);
  assert.equal(r.b.read().pulse, 70);
  assert.equal(r.b.read().breath, null);
  r.feed(18);
  assert.equal(r.b.read().breath, 14);
});

test('unstable and stale samples do not count', () => {
  const r = rig();
  r.b.validation(0);
  r.feed(40, { stable: false });
  assert.equal(r.b.read().pulse, null);
  r.feed(5);
  assert.equal(r.b.read().pulse, 70);
  r.t += 7000;
  assert.equal(r.b.read().pulse, null);
  assert.equal(r.b.read().breath, null);
});

test('a second person cannot inherit the first one\'s reading', () => {
  const r = rig();
  r.b.validation(0);
  r.feed(40);
  r.b.validation(1, 'No face found');
  r.t += 3000;
  r.b.validation(0);
  r.feed(5);
  assert.equal(r.b.read().pulse, null);
  r.feed(35);
  assert.equal(r.b.read().pulse, 70);
  r.b.validation(2, 'Multiple faces');
  r.b.validation(0);
  r.feed(5);
  assert.equal(r.b.read().pulse, null);
});

test('a blink-length dropout keeps the measurement', () => {
  const r = rig();
  r.b.validation(0);
  r.feed(40);
  r.b.validation(1);
  r.t += 500;
  r.b.validation(0);
  assert.equal(r.b.read().pulse, 70);
});

test('windowed packets append, Long timestamps convert, repeats are dropped', () => {
  const r = rig();
  const long = (n) => ({ toString: () => String(n) });
  r.b.metrics({ breathing: { upperTrace: [{ timestamp: long(1e6), value: 1 }, { timestamp: long(2e6), value: 2 }] } });
  r.b.metrics({ breathing: { upperTrace: [{ timestamp: long(2e6), value: 2 }, { timestamp: long(3e6), value: 3 }] } });
  assert.deepEqual(r.b.drain().chest, [[1, 1], [2, 2], [3, 3]]);
  assert.deepEqual(r.b.drain().chest, []);
});

test('with SDK pulse, breathing without any pulse data means its model is loading', () => {
  const r = rig();
  r.b.sdkPulse = true;
  r.b.validation(0);
  const chest = () => { r.t += 1000; r.b.metrics({ breathing: { upperTrace: [{ timestamp: r.t * 1000, value: 1 }] } }); };
  for (let i = 0; i < 8; i++) chest();
  assert.equal(r.b.read().loading, true);
  r.b.sdkPulse = false;
  assert.equal(r.b.read().loading, false, 'nothing to download otherwise');
  r.b.sdkPulse = true;
  r.b.metrics({ cardio: { arterialPressureTrace: [{ timestamp: 1, value: 1 }] } });
  assert.equal(r.b.read().loading, false);
});
