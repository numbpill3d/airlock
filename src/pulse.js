// Airlock's own pulse estimate, made from the camera frames the SDK hands back.
// This is NOT a SmartSpectra metric. Each heartbeat changes skin colour very
// slightly; the POS method (Wang et al., "Algorithmic Principles of Remote PPG",
// IEEE TBME 2017) combines red, green and blue so that beat survives while most
// brightness changes cancel. Experimental. No SDK, camera or network in here.

const COLS = 16;
const ROWS = 9;
// The SDK already insists on a centred face, so ignore the edges of the picture.
const CENTRE = [];
for (let y = 0; y < 7; y++) for (let x = 4; x < 12; x++) CENTRE.push(y * COLS + x);

export const PULSE_DEFAULTS = {
  windowS: 15,
  fs: 30,
  minBpm: 42,
  maxBpm: 180,
  patches: 12,        // skin patches combined into one signal
  minStrength: 10,    // peak height over the rest of the band
  agreeBpm: 8,        // estimates in a row must agree this closely
  agreeCount: 4,
  minFps: 15,
};

/** Mean colour of each cell of a 16 x 9 grid, as [r, g, b, r, g, b, ...]. */
export function gridColours(buf, width, height, stride, bytes, bgr) {
  const out = new Float64Array(COLS * ROWS * 3);
  const count = new Uint32Array(COLS * ROWS);
  const [ri, bi] = bgr ? [2, 0] : [0, 2];
  for (let y = 1; y < height; y += 3) {
    const row = Math.floor((y * ROWS) / height) * COLS;
    for (let x = 1; x < width; x += 3) {
      const cell = row + Math.floor((x * COLS) / width);
      const i = y * stride + x * bytes;
      out[cell * 3] += buf[i + ri];
      out[cell * 3 + 1] += buf[i + 1];
      out[cell * 3 + 2] += buf[i + bi];
      count[cell]++;
    }
  }
  for (let c = 0; c < count.length; c++) for (let k = 0; k < 3; k++) out[c * 3 + k] /= count[c] || 1;
  return out;
}

const mean = (a, from = 0, to = a.length) => { let s = 0; for (let i = from; i < to; i++) s += a[i]; return s / (to - from); };
const deviation = (a) => { const m = mean(a); let s = 0; for (const v of a) s += (v - m) ** 2; return Math.sqrt(s / a.length); };

/** POS: three colour traces in, one pulse trace out. */
export function pos(r, g, b, fs) {
  const n = r.length;
  const len = Math.round(1.6 * fs);
  const out = new Float64Array(n);
  const x = new Float64Array(len);
  const y = new Float64Array(len);
  for (let s = 0; s + len <= n; s++) {
    const mr = mean(r, s, s + len), mg = mean(g, s, s + len), mb = mean(b, s, s + len);
    if (!(mr > 0 && mg > 0 && mb > 0)) continue;
    for (let i = 0; i < len; i++) {
      const R = r[s + i] / mr, G = g[s + i] / mg, B = b[s + i] / mb;
      x[i] = G - B;
      y[i] = G + B - 2 * R;
    }
    const a = deviation(x) / (deviation(y) || Infinity);
    const mx = mean(x), my = mean(y);
    for (let i = 0; i < len; i++) out[s + i] += (x[i] - mx) + a * (y[i] - my);
  }
  return out;
}

/** Strongest rate in the band, and how far it stands above everything else. */
export function strongestRate(signal, fs, { minBpm, maxBpm }) {
  const n = signal.length;
  const m = mean(signal);
  const power = [];
  for (let bpm = minBpm; bpm <= maxBpm; bpm++) {
    const w = (2 * Math.PI * bpm) / 60 / fs;
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const v = (signal[i] - m) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
      re += v * Math.cos(w * i);
      im += v * Math.sin(w * i);
    }
    power.push(re * re + im * im);
  }
  let k = 0;
  for (let i = 1; i < power.length; i++) if (power[i] > power[k]) k = i;
  // A peak at the edge of the band is something outside it leaking in.
  if (k < 2 || k > power.length - 3) return { bpm: null, strength: 0 };
  const rest = power.filter((_, i) => Math.abs(i - k) > 8);
  const [a, b, c] = [power[k - 1], power[k], power[k + 1]];
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  return { bpm: minBpm + k + shift, strength: b / (mean(rest) || Infinity) };
}

export class PulseEstimator {
  constructor(options = {}) {
    this.opt = { ...PULSE_DEFAULTS, ...options };
    this.reset();
  }

  /** Must be called whenever the person in view may have changed. */
  reset() {
    this.frames = [];
    this.recent = [];
    this.sentUntil = -Infinity;
    this.strength = 0;
  }

  /** `t` in microseconds, `cells` from gridColours(). */
  add(t, cells) {
    const last = this.frames.at(-1);
    if (last && t <= last.t) return;
    // A gap means the window no longer describes one continuous stretch.
    if (last && t - last.t > 1_000_000) this.reset();
    this.frames.push({ t, cells });
    const cutoff = t - this.opt.windowS * 1e6;
    while (this.frames[0].t < cutoff) this.frames.shift();
  }

  /** Reddest cells in the centre. Relative, so no fixed idea of skin colour. */
  pick() {
    const score = CENTRE.map((c) => {
      let r = 0, g = 0, b = 0;
      for (const f of this.frames) { r += f.cells[c * 3]; g += f.cells[c * 3 + 1]; b += f.cells[c * 3 + 2]; }
      const n = this.frames.length;
      const light = (r + g + b) / 3 / n;
      return { c, red: light < 20 || r / n > 250 ? -1 : r / (g + b) };
    });
    return score.filter((s) => s.red > 0).sort((p, q) => q.red - p.red).slice(0, this.opt.patches).map((s) => s.c);
  }

  /** Returns { bpm, trace }. bpm is null unless the reading is clear and steady. */
  estimate() {
    const nothing = { bpm: null, trace: [] };
    const { frames, opt } = this;
    if (frames.length < 2) return nothing;
    const start = frames[0].t;
    const span = (frames.at(-1).t - start) / 1e6;
    if (span < opt.windowS - 1 || frames.length / span < opt.minFps) return nothing;
    const cells = this.pick();
    if (cells.length < 3) return nothing;

    // Camera frames are not evenly spaced, so put them on an even clock.
    const n = Math.floor(span * opt.fs);
    const at = new Uint32Array(n), mix = new Float64Array(n);
    for (let i = 0, j = 0; i < n; i++) {
      const t = start + (i / opt.fs) * 1e6;
      while (j < frames.length - 2 && frames[j + 1].t < t) j++;
      at[i] = j;
      mix[i] = Math.min(1, Math.max(0, (t - frames[j].t) / (frames[j + 1].t - frames[j].t)));
    }
    const sum = new Float64Array(n);
    for (const c of cells) {
      const rgb = [0, 1, 2].map((k) => Float64Array.from(at, (j, i) => {
        const p = frames[j].cells[c * 3 + k];
        return p + (frames[j + 1].cells[c * 3 + k] - p) * mix[i];
      }));
      const p = pos(...rgb, opt.fs);
      // Equal weight each: one twitching patch must not outvote the rest.
      const d = deviation(p);
      if (d > 0) for (let i = 0; i < n; i++) sum[i] += p[i] / d;
    }

    const found = strongestRate(sum, opt.fs, opt);
    this.strength = found.strength;
    if (found.bpm === null || found.strength < opt.minStrength) { this.recent = []; return nothing; }
    this.recent = [...this.recent, found.bpm].slice(-opt.agreeCount);
    if (this.recent.length < opt.agreeCount
        || Math.max(...this.recent) - Math.min(...this.recent) > opt.agreeBpm) return nothing;

    // New part of the waveform, leaving out the last 1.6 s, which is still settling.
    const trace = [];
    for (let i = 2; i < n - Math.round(1.6 * opt.fs); i++) {
      const timestamp = Math.round(start + (i / opt.fs) * 1e6);
      if (timestamp <= this.sentUntil) continue;
      trace.push({ timestamp, value: (sum[i - 2] + sum[i - 1] + sum[i] + sum[i + 1] + sum[i + 2]) / 5 });
    }
    if (trace.length) this.sentUntil = trace.at(-1).timestamp;
    return { bpm: found.bpm, trace };
  }
}
