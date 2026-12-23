// Bar store: data/<symbol>.<stamp>.bin (float64 rows: open time in ms UTC, open, high, low, close, volume) and data/manifest.json.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { DIR, manifest, bucket, utc, off, hhmm, barClose } from './provider.mjs';
const DAY = 864e5;
function save(sym, rows, info) {
  mkdirSync(DIR, { recursive: true });
  const gaps = new Map();
  for (let i = 1; i < rows.length; i++) {
    const g = rows[i][0] - rows[i - 1][0];
    gaps.set(g, (gaps.get(g) ?? 0) + 1);
  }
  const step = info.step ?? Math.round([...gaps].sort((a, b) => b[1] - a[1])[0][0] / 60000);
  if (!(step >= 1 && step <= 1440)) throw new Error('only bars from 1 minute to 1 day can be imported');
  if (info.stamp === 'close' && step < 1440) for (const r of rows) r[0] -= step * 60000;
  if (step === 1440) {
    // a daily bar that is stamped with a date only (midnight, local or UTC) goes to the open of the session of that date
    const open = hhmm(info.session.slice(0, 4));
    for (const r of rows) {
      const local = r[0] + off(r[0], info.tz),
        date = r[0] % DAY === 0 ? r[0] : local % DAY === 0 ? local : null;
      if (date != null) r[0] = utc(new Date(date + open - (open >= DAY / 2 ? DAY : 0)).toISOString().slice(0, 16), info.tz);
    }
  }
  const weekend = rows.filter(r => [0, 6].includes(new Date(bucket(r[0], 'D', info)[0] + DAY / 2).getUTCDay())).length;
  const file = `${sym.replace(/\W/g, '_')}.${Date.now()}.bin`,
    m = manifest(),
    tmp = new URL(`manifest.${process.pid}.tmp`, DIR),
    { stamp, ...rest } = info;
  writeFileSync(new URL(file, DIR), new Float64Array(rows.flat()));
  m.sets[sym] = {
    ...rest,
    file,
    rows: rows.length,
    step,
    days: weekend > rows.length * 0.1 ? 7 : 5,
    from: rows[0][0],
    to: barClose(rows.at(-1)[0], { ...info, step }),
  };
  writeFileSync(tmp, JSON.stringify(m, null, 1));
  renameSync(tmp, new URL('manifest.json', DIR));
  return m.sets[sym]; // a run that is busy keeps its old file
}
export function importCsv(file, o) {
  const sym = (o.sym ?? '').toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(sym)) throw new Error('give the symbol a name: --sym ES');
  const tz = o.tz ?? 'America/New_York',
    session = o.session ?? '0000-0000',
    ticker = o.ticker ?? `LOCAL:${sym}`;
  if (!/^\d{4}-\d{4}$/.test(session)) throw new Error('--session looks like 0930-1600');
  if (!/^[^:]+:[^:]+$/.test(ticker)) throw new Error('--ticker looks like NASDAQ:AAPL');
  const [head, ...lines] = readFileSync(file, 'utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter(l => l.trim()),
    sep = head.includes(';') ? ';' : head.includes('\t') ? '\t' : ',';
  const cut = l => l.split(sep).map(x => x.trim().replace(/^"|"$/g, '')),
    cols = cut(head).map(x => x.toLowerCase()),
    col = (...n) => cols.findIndex(c => n.includes(c));
  const D = col('date', 'day'),
    T = col('time', 'datetime', 'timestamp', 'date time'),
    P = ['open', 'high', 'low', 'close'].map(n => col(n, n === 'close' ? 'last' : n[0])),
    V = col('volume', 'vol', 'v');
  if ((D < 0 && T < 0) || P.includes(-1)) throw new Error('the first line must name the columns: time, open, high, low, close, volume');
  const time = s =>
    /^\d{12,}$/.test(s) ? +s : /^\d{9,11}$/.test(s) ? s * 1000 : /(Z|[+-]\d\d:?\d\d)$/.test(s) && s.length > 10 ? Date.parse(s) : utc(s, tz);
  const rows = new Map();
  lines.forEach((l, i) => {
    const c = cut(l),
      p = P.map(k => +c[k]),
      t = time(D >= 0 && T >= 0 ? `${c[D]} ${c[T]}` : c[D >= 0 ? D : T]);
    if (!Number.isFinite(t) || P.some(k => c[k] === '' || c[k] == null) || !p.every(Number.isFinite) || p[1] < p[2])
      throw new Error(`line ${i + 2} is not a bar: ${l.slice(0, 80)}`);
    rows.set(t, [t, ...p, V >= 0 ? +c[V] || 0 : 0]);
  });
  if (rows.size < 2) throw new Error('the file has fewer than 2 bars');
  return save(
    sym,
    [...rows.values()].sort((a, b) => a[0] - b[0]),
    {
      ticker,
      tz,
      session,
      type: o.type ?? 'stock',
      currency: o.currency ?? 'USD',
      tick: +(o.tick ?? 0.01),
      point: +(o.point ?? 1),
      stamp: o.stamp,
    },
  );
}
export function sample() {
  // DEMO: made-up 1-minute bars of a futures-like market, the same on every PC
  let z = 7;
  const rnd = () => {
    z = (z + 0x6d2b79f5) | 0;
    let t = Math.imul(z ^ (z >>> 15), 1 | z);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const tz = 'America/Chicago',
    rows = [],
    q = x => Math.round(x * 4) / 4;
  let price = 5000,
    drift = 0;
  for (let d = Date.UTC(2025, 9, 1); d <= Date.UTC(2026, 0, 30); d += DAY) {
    if ([0, 6].includes(new Date(d).getUTCDay())) continue;
    const open = utc(new Date(d - DAY).toISOString().slice(0, 10) + ' 17:00', tz);
    for (let i = 0; i < 1380; i++) {
      const busy = i >= 930 && i < 1320,
        size = busy ? 1.1 : 0.4;
      if (rnd() < 0.01) drift = (rnd() - 0.5) * size * 0.35;
      const o = q(price),
        path = [0, 1, 2, 3].map(() => {
          price += drift / 4 + (rnd() - 0.5) * size;
          return q(price);
        });
      rows.push([open + i * 60000, o, Math.max(o, ...path), Math.min(o, ...path), path[3], Math.round((busy ? 900 : 90) * (0.4 + rnd()))]);
    }
  }
  return save('DEMO', rows, {
    ticker: 'DEMO:DEMO1!',
    tz,
    session: '1700-1600',
    type: 'futures',
    currency: 'USD',
    tick: 0.25,
    point: 50,
    step: 1,
  });
}
