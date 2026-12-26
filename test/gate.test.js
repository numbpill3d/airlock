import assert from 'node:assert/strict';
import test from 'node:test';
import { Gate, judge } from '../src/gate.js';

const BASE = { pulse: 66, breath: 13, irregularity: 0.1 };
const calm = { present: true, captureOk: true, talking: false, pulse: 68, breath: 13, irregularity: 0.12, hint: '' };
const pulseUp = { ...calm, pulse: 100 };
const bothUp = { ...calm, pulse: 100, breath: 24 };
const none = { ...calm, present: false, captureOk: false, pulse: null, breath: null, irregularity: null, hint: 'No face found' };

function rig(opts = {}) {
  const r = { t: 0, log: [], camera: [], door: [] };
  r.gate = new Gate({
    baseline: BASE, now: () => r.t, ...opts,
    emit: (k, v) => { if (k === 'log') r.log.push(v); else if (r[k]) r[k].push(v); },
  });
  r.run = (reading, seconds) => { for (let i = 0; i < seconds * 5; i++) { r.t += 200; r.gate.tick(reading); } };
  r.scan = () => { r.gate.submitPin(true); r.gate.consent(); };
  return r;
}

test('PIN alone never starts the camera or opens the door', () => {
  const r = rig();
  r.gate.submitPin(true);
  r.run(calm, 60);
  assert.equal(r.gate.state, 'CONSENT');
  assert.deepEqual([r.camera, r.door], [[], []]);
});

test('no PIN, no consent and no scan', () => {
  const r = rig();
  assert.equal(r.gate.consent(), false);
  assert.equal(r.gate.override(true), false);
  r.run(calm, 60);
  assert.equal(r.gate.state, 'LOCKED');
});

test('settled reading opens, stops the camera, then relocks', () => {
  const r = rig();
  r.scan();
  r.run(calm, 4);
  assert.equal(r.gate.state, 'SCANNING', 'verdict must be sustained');
  r.run(calm, 2);
  assert.equal(r.gate.state, 'GRANTED');
  assert.deepEqual(r.camera, [true, false]);
  r.run(none, 11);
  assert.equal(r.gate.state, 'LOCKED');
  assert.deepEqual(r.door, [true, false]);
});

test('one signal out of range defers, and settling releases', () => {
  const r = rig({ armed: true });
  r.scan();
  r.run(pulseUp, 6);
  assert.equal(r.gate.state, 'DEFER', 'armed mode needs both signals');
  r.run({ ...calm, pulse: 79 }, 30);
  assert.equal(r.gate.state, 'DEFER', 'inside the entry limit but not the release limit');
  r.run(calm, 9);
  assert.equal(r.gate.state, 'GRANTED');
});

test('both out: SIGNAL only when the person opted in', () => {
  const off = rig();
  off.scan();
  off.run(bothUp, 6);
  assert.equal(off.gate.state, 'DEFER');
  const on = rig({ armed: true });
  on.scan();
  on.run(bothUp, 6);
  assert.equal(on.gate.state, 'FLAGGED');
  on.run(calm, 60);
  assert.equal(on.gate.state, 'FLAGGED', 'a person clears it, not a sensor');
  on.gate.clearFlag();
  assert.equal(on.gate.state, 'DEFER');
});

test('a bad picture is NO READING, never DEFER', () => {
  const r = rig();
  r.scan();
  r.run(none, 91);
  assert.equal(r.gate.state, 'NO_READING');
  assert.equal(r.gate.reason, 'nobody steadily in view');
  assert.deepEqual(r.camera, [true, false]);
  r.gate.consent();
  assert.equal(r.gate.state, 'SCANNING');
});

test('a slow model download does not use up the scan time, but has a limit', () => {
  const r = rig();
  const loading = { ...calm, pulse: null, loading: true };
  r.scan();
  r.run(loading, 600);
  assert.equal(r.gate.state, 'SCANNING');
  r.run(calm, 6);
  assert.equal(r.gate.state, 'GRANTED');
  const stuck = rig();
  stuck.scan();
  stuck.run({ ...loading, breath: null }, 1000);
  assert.equal(stuck.gate.state, 'NO_READING');
  assert.match(stuck.gate.reason, /download/);
  const breathing = rig();
  breathing.scan();
  breathing.run(loading, 952);
  assert.equal(breathing.gate.state, 'GRANTED', 'past the limit, breathing alone decides');
});

test('reconnecting pauses the scan clock and does not count as leaving', () => {
  const r = rig();
  r.scan();
  r.run({ ...calm, pulse: null, breath: null, present: false, reconnecting: true }, 200);
  assert.equal(r.gate.state, 'SCANNING');
  r.run(calm, 6);
  assert.equal(r.gate.state, 'GRANTED');
});

test('talking and flicker between verdicts pause the decision', () => {
  const r = rig();
  r.scan();
  r.run({ ...calm, talking: true }, 30);
  assert.equal(r.gate.state, 'SCANNING');
  for (let i = 0; i < 6; i++) { r.run(calm, 3); r.run(pulseUp, 3); }
  assert.equal(r.gate.state, 'SCANNING');
});

test('sensor failure keeps the door shut', () => {
  const r = rig();
  r.scan();
  r.gate.fail('camera unavailable');
  assert.equal(r.gate.state, 'NO_READING');
  assert.deepEqual(r.door, []);
});

test('walking away locks up and stops the camera', () => {
  const r = rig();
  r.scan();
  r.run(pulseUp, 6);
  r.run(none, 21);
  assert.equal(r.gate.state, 'LOCKED');
  assert.equal(r.camera.at(-1), false);
});

test('override works from every stuck state and is logged', () => {
  for (const reading of [pulseUp, bothUp, none]) {
    const r = rig({ armed: true });
    r.scan();
    r.run(reading, 91);
    assert.notEqual(r.gate.state, 'SCANNING');
    if (r.gate.state === 'LOCKED') continue;
    assert.equal(r.gate.override(false), false);
    assert.equal(r.gate.override(true), true);
    assert.equal(r.log.at(-1).event, 'OVERRIDE');
  }
});

test('three wrong PINs pause the keypad, even for the right one', () => {
  const r = rig();
  for (let i = 0; i < 3; i++) r.gate.submitPin(false);
  assert.equal(r.gate.submitPin(true), false);
  r.t += 30_000;
  assert.equal(r.gate.submitPin(true), true);
});

test('enrolment averages steady readings and refuses a racing pulse', () => {
  const r = rig({ baseline: null });
  assert.equal(r.gate.submitPin(true), false, 'no baseline, no entry');
  r.gate.enrol();
  r.run(none, 5);
  r.run(calm, 16);
  assert.equal(r.gate.state, 'LOCKED');
  assert.equal(Math.round(r.gate.baseline.pulse), 68);
  const fast = rig({ baseline: null });
  fast.gate.enrol();
  fast.run({ ...calm, pulse: 125 }, 16);
  assert.equal(fast.gate.baseline, null);
});

test('log reasons never contain a measurement', () => {
  const r = rig({ armed: true });
  r.scan();
  r.run(bothUp, 6);
  r.gate.clearFlag();
  r.run(calm, 9);
  for (const e of r.log) assert.doesNotMatch(e.reason, /\d/, e.reason);
});

test('too few breaths to judge unevenness is not held against anyone', () => {
  assert.equal(judge({ ...calm, irregularity: null }, BASE).breathOut, false);
  assert.equal(judge({ ...calm, irregularity: 0.6 }, BASE).breathOut, true);
});

const noPulse = { ...calm, pulse: null };

test('without a clear pulse it waits, then decides on breathing and says so', () => {
  const r = rig();
  r.scan();
  r.run(noPulse, 44);
  assert.equal(r.gate.state, 'SCANNING');
  r.run(noPulse, 7);
  assert.equal(r.gate.state, 'GRANTED');
  assert.match(r.log.at(-1).reason, /pulse not used/);
  const fast = rig({ armed: true });
  fast.scan();
  fast.run({ ...noPulse, breath: 24 }, 52);
  assert.equal(fast.gate.state, 'DEFER', 'SIGNAL needs both signals');
});

test('losing sight of a raised pulse does not open the door', () => {
  const r = rig();
  r.scan();
  r.run(pulseUp, 6);
  r.run(noPulse, 60);
  assert.equal(r.gate.state, 'DEFER');
  r.run(calm, 9);
  assert.equal(r.gate.state, 'GRANTED');
});

test('a baseline can be breathing only, and a later pulse is then ignored', () => {
  const r = rig({ baseline: null });
  r.gate.enrol();
  r.run(noPulse, 44);
  assert.equal(r.gate.state, 'ENROLLING');
  r.run(noPulse, 17);
  assert.equal(r.gate.baseline.pulse, null);
  assert.equal(r.gate.baseline.breath, 13);
  r.scan();
  r.run(pulseUp, 6);
  assert.equal(r.gate.state, 'GRANTED');
});
