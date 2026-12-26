// The door. A pure state machine: it is told the time and the latest reading,
// and reports what should happen through `emit`. Fails locked.

export const GATE_DEFAULTS = {
  pulseMargin: 15,          // bpm above your own baseline
  breathMargin: 6,          // breaths/min above your own baseline
  irregularityMargin: 0.2,  // added to your own baseline variation
  irregularityFloor: 0.4,   // never call anything below this uneven
  release: 0.7,             // to leave DEFER you must be inside 70 % of the margin
  holdMs: 5_000,            // a verdict must hold this long
  releaseHoldMs: 8_000,
  scanLimitMs: 90_000,
  deferLimitMs: 300_000,
  emptyMs: 20_000,          // nobody in view: lock and stop the camera
  doorOpenMs: 10_000,
  enrolSamplesMs: 15_000,
  maxEnrolPulse: 110,       // top of the SDK's recommended pulse range
  pinAttempts: 3,
  pinLockoutMs: 30_000,
};

export const CAMERA_STATES = new Set(['SCANNING', 'DEFER', 'FLAGGED', 'ENROLLING']);

export function limitsFor(baseline, cfg = GATE_DEFAULTS, scale = 1) {
  const base = baseline.irregularity ?? 0;
  return {
    pulse: baseline.pulse + cfg.pulseMargin * scale,
    breath: baseline.breath + cfg.breathMargin * scale,
    irregularity: Math.max(cfg.irregularityFloor, base + cfg.irregularityMargin * scale),
  };
}

/** Compare a reading with the person's own baseline. No absolute "normal". */
export function judge(reading, baseline, cfg = GATE_DEFAULTS, scale = 1) {
  const ready = reading.present && reading.captureOk && !reading.talking
    && reading.pulse !== null && reading.breath !== null;
  if (!ready) return { ready: false, pulseOut: false, breathOut: false, reasons: [] };
  const lim = limitsFor(baseline, cfg, scale);
  const reasons = [];
  const pulseOut = reading.pulse > lim.pulse;
  const fast = reading.breath > lim.breath;
  const uneven = reading.irregularity !== null && reading.irregularity > lim.irregularity;
  if (pulseOut) reasons.push('pulse above your baseline range');
  if (fast) reasons.push('breathing faster than your baseline range');
  if (uneven) reasons.push('breathing rhythm uneven');
  return { ready: true, pulseOut, breathOut: fast || uneven, reasons };
}

const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;

export class Gate {
  constructor({ config = {}, baseline = null, armed = false, emit = () => {}, now = Date.now } = {}) {
    this.cfg = { ...GATE_DEFAULTS, ...config };
    this.baseline = baseline;
    this.armed = armed;
    this.emit = emit;
    this.now = now;
    this.failures = 0;
    this.lockedUntil = 0;
    this.enter('LOCKED');
  }

  enter(state, reason = '') {
    const had = CAMERA_STATES.has(this.state);
    const doorWasOpen = this.state === 'GRANTED';
    this.state = state;
    this.reason = reason;
    this.since = this.now();
    this.run = null;
    this.absentSince = null;
    const needs = CAMERA_STATES.has(state);
    if (had && !needs) this.emit('camera', false);
    if (!had && needs) this.emit('camera', true);
    if (state === 'GRANTED') this.emit('door', true);
    else if (doorWasOpen) this.emit('door', false);
    this.emit('state', state);
  }

  log(event, reason = '') { this.emit('log', { event, reason }); }

  /** Shared by the keypad and the override. `ok` is the result of the hash check. */
  pin(ok) {
    if (this.now() < this.lockedUntil) return false;
    if (ok) { this.failures = 0; return true; }
    this.failures += 1;
    this.log('PIN REFUSED', `attempt ${this.failures} of ${this.cfg.pinAttempts}`);
    if (this.failures >= this.cfg.pinAttempts) {
      this.failures = 0;
      this.lockedUntil = this.now() + this.cfg.pinLockoutMs;
      this.log('KEYPAD PAUSED', `${this.cfg.pinLockoutMs / 1000} s`);
    }
    return false;
  }

  submitPin(ok) {
    if (this.state !== 'LOCKED' || !this.baseline) return false;
    if (!this.pin(ok)) return false;
    this.log('PIN ACCEPTED');
    this.enter('CONSENT');
    return true;
  }

  consent() {
    if (this.state !== 'CONSENT' && this.state !== 'NO_READING') return false;
    this.log('CAMERA CONSENT', 'given on panel');
    this.enter('SCANNING');
    return true;
  }

  enrol() {
    if (this.state !== 'LOCKED') return false;
    this.samples = [];
    this.log('CAMERA CONSENT', 'baseline recording');
    this.enter('ENROLLING');
    return true;
  }

  leave() {
    if (this.state === 'LOCKED') return false;
    this.log('LEFT', `from ${this.state}`);
    this.enter('LOCKED');
    return true;
  }

  override(ok) {
    if (!['CONSENT', 'DEFER', 'NO_READING', 'FLAGGED'].includes(this.state)) return false;
    if (!this.pin(ok)) return false;
    this.log('OVERRIDE', `door opened from ${this.state}`);
    this.enter('GRANTED', 'manual override');
    return true;
  }

  clearFlag() {
    if (this.state !== 'FLAGGED') return false;
    this.log('SIGNAL CLEARED', 'by person at the door');
    this.enter('DEFER', this.reason);
    return true;
  }

  fail(message) {
    if (!CAMERA_STATES.has(this.state)) return;
    this.log('NO READING', message);
    this.enter(this.state === 'ENROLLING' ? 'LOCKED' : 'NO_READING', message);
  }

  /** True once `key` has been the answer on every tick for `ms`. */
  held(key, ms) {
    if (this.run?.key !== key) this.run = { key, at: this.now() };
    return this.now() - this.run.at >= ms;
  }

  tick(reading) {
    const now = this.now();
    const inState = now - this.since;
    if (this.state === 'GRANTED') {
      if (inState >= this.cfg.doorOpenMs) { this.log('DOOR CLOSED'); this.enter('LOCKED'); }
      return;
    }
    if (!CAMERA_STATES.has(this.state)) return;

    if (reading.present) this.absentSince = null;
    else this.absentSince ??= now;
    if (this.state !== 'SCANNING' && this.state !== 'ENROLLING'
        && this.absentSince !== null && now - this.absentSince >= this.cfg.emptyMs) {
      this.log('VESTIBULE EMPTY', 'camera stopped');
      this.enter('LOCKED');
      return;
    }

    if (this.state === 'ENROLLING') return this.tickEnrol(reading, inState);
    if (this.state === 'SCANNING') return this.tickScan(reading, inState);
    if (this.state === 'DEFER') return this.tickDefer(reading, inState);
    if (inState >= this.cfg.deferLimitMs) this.expire();
  }

  tickEnrol(r, inState) {
    const usable = r.present && r.captureOk && !r.talking && r.pulse !== null && r.breath !== null;
    if (usable) {
      this.samples.push(r);
      if (this.held('sampling', this.cfg.enrolSamplesMs)) {
        const uneven = this.samples.map((s) => s.irregularity).filter((v) => v !== null);
        const baseline = {
          pulse: avg(this.samples.map((s) => s.pulse)),
          breath: avg(this.samples.map((s) => s.breath)),
          irregularity: uneven.length ? avg(uneven) : null,
        };
        this.samples = [];
        if (baseline.pulse > this.cfg.maxEnrolPulse) {
          this.fail('pulse too high for a resting baseline, sit for a few minutes and retry');
          return;
        }
        this.baseline = baseline;
        this.emit('baseline', baseline);
        this.log('BASELINE SAVED');
        this.enter('LOCKED', 'baseline saved');
      }
      return;
    }
    this.run = null;
    this.samples = [];
    if (inState >= this.cfg.scanLimitMs) this.fail(r.hint || 'no steady reading in time');
  }

  tickScan(r, inState) {
    const v = judge(r, this.baseline, this.cfg);
    if (v.ready) {
      if (!v.pulseOut && !v.breathOut) {
        if (this.held('in', this.cfg.holdMs)) {
          this.log('GRANTED', 'reading inside baseline range');
          this.enter('GRANTED', 'reading inside your baseline range');
        }
        return;
      }
      if (this.held('out', this.cfg.holdMs)) {
        this.holdEntry(v);
      }
      return;
    }
    this.run = null;
    if (inState >= this.cfg.scanLimitMs) this.fail(r.hint || 'no steady reading in time');
  }

  holdEntry(v) {
    const reason = v.reasons.join(', ');
    if (this.armed && v.pulseOut && v.breathOut) {
      this.log('SIGNAL RAISED', 'opt-in demo, nothing transmitted');
      this.enter('FLAGGED', reason);
    } else {
      this.log('DEFERRED', reason);
      this.enter('DEFER', reason);
    }
  }

  tickDefer(r, inState) {
    // Hysteresis: getting out needs a calmer reading than staying out did.
    const v = judge(r, this.baseline, this.cfg, this.cfg.release);
    if (v.ready) this.reason = v.reasons.join(', ') || 'inside your range, holding to confirm';
    if (v.ready && !v.pulseOut && !v.breathOut) {
      if (this.held('in', this.cfg.releaseHoldMs)) {
        this.log('GRANTED', 'settled in vestibule');
        this.enter('GRANTED', 'settled back into your baseline range');
      }
      return;
    }
    this.run = null;
    if (inState >= this.cfg.deferLimitMs) this.expire();
  }

  expire() {
    this.log('TIMED OUT', 'camera stopped');
    this.enter('LOCKED', 'vestibule time limit reached');
  }
}
