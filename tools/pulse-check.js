#!/usr/bin/env node
// Check Airlock's pulse estimate against a pulse you count yourself.
// Turns the camera on for 60 s. --save FILE also keeps the average colour of a
// 16 x 9 grid per frame (no picture), so the estimator can be tuned offline.
import fs from 'node:fs';
import { Sensor } from '../src/sensor.js';
import { SignalBuffer } from '../src/signals.js';

const at = process.argv.indexOf('--save');
const file = at > 0 ? process.argv[at + 1] : null;
const env = new URL('../.env', import.meta.url);
if (fs.existsSync(env)) process.loadEnvFile(env);
if (!process.env.SMARTSPECTRA_API_KEY) { console.error('Put SMARTSPECTRA_API_KEY in .env first.'); process.exit(1); }

const buffer = new SignalBuffer();
const sensor = new Sensor({
  buffer,
  getKey: () => process.env.SMARTSPECTRA_API_KEY,
  getCamera: () => null,
  onFail: async (message) => { console.error('Stopped:', message); await sensor.stop(); process.exit(1); },
});
const frames = [];
const add = sensor.estimator.add.bind(sensor.estimator);
sensor.estimator.add = (t, cells) => { frames.push([t, ...Array.from(cells, (v) => +v.toFixed(3))]); add(t, cells); };

async function finish() {
  clearInterval(timer);
  await sensor.stop();
  console.log(`Camera off. ${frames.length} frames.`);
  if (seen.length) {
    seen.sort((a, b) => a - b);
    console.log(`Airlock pulse: median ${seen[seen.length >> 1].toFixed(0)} bpm, from ${Math.round(seen[0])} to ${Math.round(seen.at(-1))}.`);
  } else console.log('No clear pulse found.');
  if (file) { fs.writeFileSync(file, frames.map((f) => JSON.stringify(f)).join('\n'), { mode: 0o600 }); console.log('Saved', file); }
  process.exit(0);
}

console.log('Camera on for 60 s. Sit still and count your own pulse at the wrist or neck.');
const seen = [];
let s = 0;
const timer = setInterval(() => {
  s += 1;
  const r = buffer.read();
  if (r.pulse !== null) seen.push(r.pulse);
  const show = (v) => (v === null ? '--' : v.toFixed(0));
  console.log(`${String(s).padStart(2)} s  pulse ${show(r.pulse)}  breathing ${show(r.breath)}  clarity ${sensor.estimator.strength.toFixed(1)}  ${r.reconnecting ? 'reconnecting' : r.hint}`);
  if (s >= 60) finish();
}, 1000);
process.on('SIGINT', finish);
await sensor.start();
