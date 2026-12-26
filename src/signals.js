// Turns decoded SmartSpectra packets into one reading the gate can judge.
// Pure apart from the injected clock: no SDK, camera or network in here.

// SDK ValidationCode values that mean "this may not be the same single person".
const NO_FACE = 1;
const MULTIPLE_FACES = 2;
// "Chest not visible" comes and goes while breathing is still being measured.
// The SDK's own `stable` flag already guards each number, so it is usable.
const USABLE = new Set([0, 7]);

export const SIGNAL_DEFAULTS = {
  pulseWarmupMs: 12_000,   // SDK docs: about 12 s to a first pulse rate
  breathWarmupMs: 30_000,  // SDK docs: breathing rate is a 30 s average
  staleMs: 6_000,          // a reading older than this no longer counts
  pulseWindowMs: 8_000,    // median over this window
  faceLostMs: 2_000,       // tolerate brief dropouts, not a person swap
  talkingHoldMs: 3_000,    // talking corrupts breathing, so pause judging
  traceKeepUs: 45_000_000,
  modelWaitMs: 5_000,      // breathing flows but pulse does not: still loading
};

const toNumber = (v) => (v == null ? 0 : typeof v === 'number' ? v : Number(v.toString()));

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Breath-to-breath irregularity: the coefficient of variation of the time
 * between breaths, found in the SDK's chest waveform. 0 is metronomic.
 * This is Airlock's own calculation, not an SDK metric.
 * Returns null when there are too few breaths to say anything.
 */
export function breathIrregularity(trace, minBreaths = 5) {
  if (trace.length < 30) return null;
  // Remove slow drift with a centred 8 s moving average.
  const half = 4_000_000;
  const detrended = [];
  let lo = 0, hi = 0, sum = 0;
  for (const p of trace) {
    while (hi < trace.length && trace[hi].t <= p.t + half) sum += trace[hi++].v;
    while (trace[lo].t < p.t - half) sum -= trace[lo++].v;
    detrended.push({ t: p.t, v: p.v - sum / (hi - lo) });
  }
  const rms = Math.sqrt(detrended.reduce((a, p) => a + p.v * p.v, 0) / detrended.length);
  if (!(rms > 1e-9)) return null;
  // Rising crossings with hysteresis, so noise near zero is not a breath.
  const starts = [];
  let armed = false;
  for (const p of detrended) {
    if (p.v < -0.35 * rms) armed = true;
    else if (armed && p.v > 0.35 * rms) { starts.push(p.t); armed = false; }
  }
  if (starts.length < minBreaths) return null;
  const gaps = starts.slice(1).map((t, i) => t - starts[i]);
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const variance = gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length;
  return Math.sqrt(variance) / mean;
}

export class SignalBuffer {
  constructor({ now = Date.now, ...options } = {}) {
    this.now = now;
    this.reconnecting = false;   // set by the sensor, survives reset()
    this.sdkPulse = false;       // likewise: pulse comes from the SDK's downloaded model
    this.onDiscard = () => {};   // likewise: called when old measurements must go
    this.opt = { ...SIGNAL_DEFAULTS, ...options };
    this.reset();
  }

  reset() {
    this.pulse = [];
    this.breath = null;
    this.hrv = null;
    this.chest = [];
    this.wave = [];
    this.talkingAt = -Infinity;
    this.code = null;
    this.hint = '';
    this.presentSince = null;
    this.badSince = null;
    this.outgoing = { chest: [], wave: [] };
    this.firstChestAt = null;
    this.pulseModel = false;
    this.onDiscard();
  }

  /** Forget everything measured. Used when the person in view may have changed. */
  discard() {
    this.pulse = [];
    this.breath = null;
    this.hrv = null;
    this.chest = [];
    this.wave = [];
    this.presentSince = null;
    this.onDiscard();
  }

  validation(code, hint = '') {
    const now = this.now();
    this.reconnecting = false;
    this.code = code;
    this.hint = hint;
    if (code === MULTIPLE_FACES) {
      this.discard();
      this.badSince = now;
    } else if (code === NO_FACE) {
      this.badSince ??= now;
    } else {
      this.checkPresence();
      this.badSince = null;
      this.presentSince ??= now;
    }
  }

  checkPresence() {
    if (this.badSince !== null && this.now() - this.badSince > this.opt.faceLostMs) this.discard();
  }

  /** Each SDK `metrics` event carries only what is new, so append. */
  metrics(m) {
    const now = this.now();
    for (const p of m.cardio?.pulseRate ?? []) {
      if (p.stable && p.value > 0) this.pulse.push({ at: now, v: p.value });
    }
    for (const r of m.breathing?.rate ?? []) {
      if (r.stable && r.value > 0) this.breath = { at: now, v: r.value };
    }
    for (const h of m.cardio?.hrv ?? []) {
      if (h.stable) this.hrv = { at: now, v: h.rmssd };
    }
    if ((m.face?.talking ?? []).some((t) => t.detected)) this.talkingAt = now;
    this.append('chest', m.breathing?.upperTrace);
    this.append('wave', m.cardio?.arterialPressureTrace);
    if (this.chest.length) this.firstChestAt ??= now;
    if (this.wave.length || m.cardio?.pulseRate?.length) this.pulseModel = true;
    this.pulse = this.pulse.filter((p) => now - p.at <= this.opt.pulseWindowMs);
  }

  append(name, samples = []) {
    const buffer = this[name];
    for (const s of samples) {
      const t = toNumber(s.timestamp);
      if (buffer.length && t <= buffer.at(-1).t) continue;
      buffer.push({ t, v: s.value });
      this.outgoing[name].push([t / 1e6, s.value]);
    }
    if (!buffer.length) return;
    const cutoff = buffer.at(-1).t - this.opt.traceKeepUs;
    const first = buffer.findIndex((p) => p.t >= cutoff);
    if (first > 0) buffer.splice(0, first);
  }

  /** Waveform samples that arrived since the last call, for the panel. */
  drain() {
    const out = this.outgoing;
    this.outgoing = { chest: [], wave: [] };
    return out;
  }

  read() {
    const now = this.now();
    this.checkPresence();
    const present = this.presentSince !== null && this.code !== NO_FACE && this.code !== MULTIPLE_FACES;
    const steadyMs = this.presentSince === null ? 0 : now - this.presentSince;
    const fresh = (x) => x && now - x.at <= this.opt.staleMs;
    const pulseOk = steadyMs >= this.opt.pulseWarmupMs && this.pulse.length && fresh(this.pulse.at(-1));
    const breathOk = steadyMs >= this.opt.breathWarmupMs && fresh(this.breath);
    return {
      present,
      reconnecting: this.reconnecting,
      captureOk: USABLE.has(this.code),
      code: this.code,
      hint: this.hint,
      // With --sdk-pulse the SDK downloads its pulse model at the start of a session.
      loading: this.sdkPulse && !this.pulseModel && this.firstChestAt !== null && now - this.firstChestAt > this.opt.modelWaitMs,
      talking: now - this.talkingAt < this.opt.talkingHoldMs,
      progress: Math.min(1, steadyMs / this.opt.breathWarmupMs),
      pulse: pulseOk ? median(this.pulse.map((p) => p.v)) : null,
      breath: breathOk ? this.breath.v : null,
      irregularity: breathOk ? breathIrregularity(this.chest) : null,
      hrv: fresh(this.hrv) ? this.hrv.v : null,
    };
  }
}
