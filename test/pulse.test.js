import assert from 'node:assert/strict';
import test from 'node:test';
import { PulseEstimator, gridColours } from '../src/pulse.js';

// Repeatable noise, so a pass or a fail means the same thing every time.
function noise(seed) {
  let s = seed;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 1) / 4294967297; };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

function watch(e, { bpm = 72, amount = 0.003, seconds = 24, from = 0, seed = 1 }) {
  const g = noise(seed);
  const found = [];
  let light = 0;
  for (let i = 0; i < seconds * 30; i++) {
    const t = from + i / 30;
    light = light * 0.98 + 0.002 * g();
    const beat = Math.sin((2 * Math.PI * bpm * t) / 60);
    const cells = new Float64Array(16 * 9 * 3);
    for (let c = 0; c < 144; c++) {
      const x = c % 16, y = c >> 4;
      const face = x > 5 && x < 10 && y > 0 && y < 6;
      const base = face ? [150, 105, 85] : [90, 92, 95];
      [0.33, 0.77, 0.53].forEach((share, k) => {
        cells[c * 3 + k] = base[k] * (1 + light - (face ? amount * beat * share : 0) + 0.001 * g());
      });
    }
    e.add(Math.round(t * 1e6), cells);
    if (i % 30 === 29) { const r = e.estimate(); if (r.bpm !== null) found.push(r); }
  }
  return found;
}

test('finds the pulse in skin colour under drifting light', () => {
  for (const bpm of [55, 72, 118]) {
    const found = watch(new PulseEstimator(), { bpm });
    assert.ok(found.length >= 3, `${bpm}: ${found.length} readings`);
    for (const r of found) assert.ok(Math.abs(r.bpm - bpm) < 3, `${bpm} read as ${r.bpm}`);
    assert.ok(found.some((r) => r.trace.length));
  }
});

test('no pulse in the picture means no reading, not a guess', () => {
  for (let seed = 1; seed < 6; seed++) assert.equal(watch(new PulseEstimator(), { amount: 0, seed }).length, 0);
});

test('after a reset the last person leaves nothing behind', () => {
  const e = new PulseEstimator();
  assert.ok(watch(e, { bpm: 60 }).length);
  e.reset();
  assert.equal(watch(e, { bpm: 110, from: 24, seconds: 14 }).length, 0, 'needs a full window again');
  for (const r of watch(e, { bpm: 110, from: 38, seconds: 10 })) assert.ok(Math.abs(r.bpm - 110) < 3);
});

test('a gap in the video starts the window again', () => {
  const e = new PulseEstimator();
  watch(e, { seconds: 20 });
  assert.equal(watch(e, { seconds: 10, from: 25 }).length, 0);
});

test('grid colours respect channel order and row padding', () => {
  const stride = 48 * 3 + 5;
  const buf = Buffer.alloc(stride * 27, 255);
  for (let y = 0; y < 27; y++) for (let x = 0; x < 48; x++) buf.set([10, 20, 30], y * stride + x * 3);
  assert.deepEqual([...gridColours(buf, 48, 27, stride, 3, false).slice(0, 3)], [10, 20, 30]);
  assert.deepEqual([...gridColours(buf, 48, 27, stride, 3, true).slice(-3)], [30, 20, 10]);
});
