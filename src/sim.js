// Made-up signals for development without a camera or key. Only reachable
// with --sim, and the panel shows SIMULATED INPUT the whole time.
export const PROFILES = {
  settled: { pulse: 68, breath: 13, jitter: 0.05, present: true },
  raised: { pulse: 106, breath: 24, jitter: 0.5, present: true },
  empty: { pulse: 68, breath: 13, jitter: 0.05, present: false },
};

export class SimSensor {
  constructor({ buffer }) {
    this.buffer = buffer;
    this.preview = null;
    this.profile = 'settled';
    this.cur = { ...PROFILES.settled };
  }

  start() {
    if (this.timer) return;
    this.buffer.reset();
    this.cur = { ...PROFILES[this.profile] };
    this.t = Date.now() * 1000;
    this.beat = 0;
    this.breathPhase = 0;
    this.breathSpeed = 1;
    this.n = 0;
    this.timer = setInterval(() => this.step(), 100);
  }

  step() {
    const target = PROFILES[this.profile];
    this.buffer.validation(target.present ? 0 : 1, target.present ? '' : 'No face found');
    if (!target.present) return;
    for (const k of ['pulse', 'breath', 'jitter']) this.cur[k] += (target[k] - this.cur[k]) * 0.012;
    const chest = [];
    const wave = [];
    for (let i = 0; i < 3; i++) {
      this.t += 33_333;
      this.beat = (this.beat + this.cur.pulse / 60 / 30) % 1;
      const before = this.breathPhase;
      this.breathPhase = (before + (this.cur.breath / 60 / 30) * this.breathSpeed) % 1;
      if (this.breathPhase < before) this.breathSpeed = 1 + (Math.random() * 2 - 1) * this.cur.jitter * 1.4;
      const b = this.beat;
      chest.push({ timestamp: this.t, value: Math.sin(2 * Math.PI * this.breathPhase) });
      wave.push({ timestamp: this.t, value: Math.exp(-((b - 0.18) ** 2) / 0.006) + 0.4 * Math.exp(-((b - 0.46) ** 2) / 0.01) });
    }
    const m = { breathing: { upperTrace: chest }, cardio: { arterialPressureTrace: wave } };
    if (this.n++ % 10 === 0) {
      m.cardio.pulseRate = [{ value: this.cur.pulse + Math.random() * 2 - 1, stable: true }];
      m.breathing.rate = [{ value: this.cur.breath + Math.random() * 0.4 - 0.2, stable: true }];
    }
    this.buffer.metrics(m);
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.buffer.reset();
  }
}
