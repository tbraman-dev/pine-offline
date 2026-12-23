// Run queue shared by all terminals and agents on this PC. First come, first served. A slot is a file that only one process can create.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync, rmdirSync, statSync } from 'node:fs';
import { freemem, cpus } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = fileURLToPath(new URL('../.slots/', import.meta.url)),
  LOCK = join(DIR, 'lock'),
  PEAK = join(DIR, 'peaks.json'),
  KEEP = +process.env.PINE_KEEP_MB || 2000, // memory that stays free for other programs
  OLD = 30 * 6e4,
  sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(DIR, { recursive: true });
const alive = pid => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e.code === 'EPERM';
    }
  },
  rm = f => {
    try {
      unlinkSync(join(DIR, f));
    } catch {}
  };
export function list() {
  // busy and waiting runs; files of dead processes are removed
  return readdirSync(DIR)
    .filter(f => /^[rq]_/.test(f))
    .sort()
    .flatMap(f => {
      let j;
      try {
        j = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
      } catch {
        try {
          if (Date.now() - statSync(join(DIR, f)).mtimeMs > 5000) rm(f);
        } catch {}
        return [];
      }
      if (![j.pid, j.child].some(p => p && alive(p)) || (f[0] === 'r' && Date.now() - j.at > OLD)) {
        rm(f);
        return [];
      }
      return [{ ...j, file: f, state: f[0] === 'r' ? 'running' : 'waiting' }];
    });
}
export const cap = () => +process.env.PINE_MAX_RUNS || Math.max(1, Math.min(8, cpus().length >> 1));
async function locked(fn) {
  for (;;) {
    try {
      mkdirSync(LOCK);
      break;
    } catch (e) {
      if (!['EEXIST', 'EPERM'].includes(e.code)) throw e;
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > 10000) rmdirSync(LOCK);
      } catch {}
      await sleep(40 + Math.random() * 60);
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(LOCK);
    } catch {}
  }
}
const peaks = () => {
  try {
    return JSON.parse(readFileSync(PEAK, 'utf8'));
  } catch {
    return {};
  }
}; // real memory and time of the last run of each script
export const learn = (key, mb, sec) =>
  locked(() => {
    const p = peaks();
    p[key] = { mb, sec };
    writeFileSync(PEAK, JSON.stringify(p));
  });
export async function take(who, name, say, key) {
  const { mb, sec } = peaks()[key] ?? { mb: 5000, sec: 90 }; // a script that never ran here: be careful
  const at = Date.now(),
    tag = `${at}_${process.pid}`,
    body = x => JSON.stringify({ who, name, pid: process.pid, at: Date.now(), mb, sec, ...x });
  let told = false;
  writeFileSync(join(DIR, `q_${tag}`), body(), { flag: 'wx' });
  const bye = () => {
    rm(`q_${tag}`);
    rm(`r_${tag}`);
  };
  process.on('exit', bye);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));
  for (;;) {
    const ok = await locked(() => {
      const all = list(),
        run = all.filter(x => x.state === 'running'),
        first = all.find(x => x.state === 'waiting');
      const due = run.reduce((s, x) => s + x.mb * Math.max(0, 1 - (Date.now() - x.at) / 1000 / x.sec), 0); // memory that busy runs will still take
      if (first?.file !== `q_${tag}` || run.length >= cap() || (run.length && freemem() / 1048576 - due < mb + KEEP)) return false;
      writeFileSync(join(DIR, `r_${tag}`), body(), { flag: 'wx' });
      rm(`q_${tag}`);
      return true;
    });
    if (ok) return { waited: Date.now() - at, child: pid => writeFileSync(join(DIR, `r_${tag}`), body({ child: pid })), free: bye };
    if (!told) {
      told = true;
      say?.('waiting for a free slot (other runs are busy)');
    }
    await sleep(400);
  }
}
