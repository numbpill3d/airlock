// What Airlock keeps on disk, all in one private folder:
//   store.json  salted PIN hash, three baseline numbers, settings
//   audit.log   time, outcome, reason. Never a pulse or breathing number.
// The API key is never written. Pass dir = null to keep everything in memory.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const EMPTY = { pin: null, baseline: null, armed: false, camera: null };
const digest = (prev, e) => createHash('sha256').update(JSON.stringify([prev, e.at, e.event, e.reason])).digest('hex').slice(0, 16);

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.data = { ...EMPTY };
    this.audit = [];
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'store.json');
    this.auditFile = path.join(dir, 'audit.log');
    if (fs.existsSync(this.file)) this.data = { ...EMPTY, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    if (fs.existsSync(this.auditFile)) {
      this.audit = fs.readFileSync(this.auditFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    }
  }

  save(patch) {
    Object.assign(this.data, patch);
    if (!this.file) return;
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  setPin(pin) {
    const salt = randomBytes(16);
    this.save({ pin: { salt: salt.toString('hex'), hash: scryptSync(pin, salt, 32).toString('hex') } });
  }

  checkPin(pin) {
    const saved = this.data.pin;
    if (!saved) return false;
    return timingSafeEqual(scryptSync(pin, Buffer.from(saved.salt, 'hex'), 32), Buffer.from(saved.hash, 'hex'));
  }

  /** Each line is chained to the one before, so an edited line shows up. */
  log(event, reason = '') {
    const entry = { at: new Date().toISOString(), event, reason };
    entry.link = digest(this.audit.at(-1)?.link ?? '', entry);
    this.audit.push(entry);
    if (this.auditFile) fs.appendFileSync(this.auditFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  }

  auditIntact() {
    let prev = '';
    return this.audit.every((e) => {
      const ok = e.link === digest(prev, e);
      prev = e.link;
      return ok;
    });
  }

  wipe() {
    this.data = { ...EMPTY };
    this.audit = [];
    if (this.file) for (const f of [this.file, this.auditFile]) fs.rmSync(f, { force: true });
  }
}
