// Runs basic.pine and strategy.pine on the made-up DEMO bars and compares the result with values that are computed here from the bars.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const file = f => fileURLToPath(new URL(f, import.meta.url)),
  shot = process.argv.includes('shot') ? [] : ['--no-shot'];
const pine = (...a) => execFileSync(process.execPath, [file('../pine.mjs'), ...a], { encoding: 'utf8' });
const run = (f, ...a) => {
  const out = pine('run', file(f), '--as', 'test', ...shot, ...a),
    dir = out.match(/folder: (.*)/)[1].trim();
  console.log(out.trim());
  return {
    dir,
    out,
    ...JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')),
    bars: JSON.parse(readFileSync(join(dir, 'model.js'), 'utf8').slice('window.RUN='.length)).bars,
  };
};
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`),
  last = (r, k) => r.series[k].at(-1)[1];

const r = run('basic.pine', '--end', '2026-01-29 10:55', '--set', 'Length=10');
near(last(r, 'SMA'), r.bars.slice(-10).reduce((s, b) => s + b.close, 0) / 10);
near(last(r, 'Prev close'), r.bars.at(-2).close);
assert.equal(last(r, 'Live'), 0);
assert.match(readFileSync(join(r.dir, 'log.txt'), 'utf8'), /tick text 5111\.00 5111\.25 0\.00 NaN/); // all decimals of the tick
assert.equal(last(r, 'Now'), Date.parse('2026-01-29T10:55-06:00'));
assert.equal(r.bars.at(-1).time, Date.parse('2026-01-29T10:50-06:00'));
const day = r.bars.filter(b => b.time >= Date.parse('2026-01-27T17:00-06:00') && b.time < Date.parse('2026-01-28T16:00-06:00'));
assert.equal(day.length, 276);
near(last(r, 'Prev day high'), Math.max(...day.map(b => b.high)));
assert.deepEqual(r.count, { labels: 1, lines: 1, boxes: 1, polylines: 0, tables: 1, linefills: 0 });

const s = run('strategy.pine', '--tf', '15');
assert.ok(s.trades.length > 5);
for (const t of s.trades) near(t.profit, (t.exit_price - t.entry_price) * 50 - 4);

const csv = join(mkdtempSync(join(tmpdir(), 'pine_')), 'bars.csv'); // import: 5-minute bars of a stock, times without a timezone
writeFileSync(
  csv,
  'Date,Time,Open,High,Low,Close,Volume\n' +
    [5, 6, 7]
      .flatMap(d =>
        Array.from({ length: 78 }, (_, i) => {
          const m = 570 + i * 5,
            p = 100 + d + i / 100;
          return `2026-01-0${d},${String((m / 60) | 0).padStart(2, 0)}:${String(m % 60).padStart(2, 0)},${p},${p + 1},${p - 1},${p + 0.5},10`;
        }),
      )
      .join('\n'),
);
console.log(pine('import', csv, '--sym', 'TESTCO', '--ticker', 'TEST:TESTCO', '--session', '0930-1600').trim());
const h = run('basic.pine', '--sym', 'testco', '--tf', '60');
assert.deepEqual(
  h.bars.slice(-7).map(b => (b.time - Date.parse('2026-01-07T09:30-05:00')) / 36e5),
  [0, 1, 2, 3, 4, 5, 6],
); // hourly bars start at 09:30
assert.equal(h.bars.at(-1).volume, 60);
near(last(h, 'Prev day high'), 106 + 0.77 + 1);
assert.match(pine('diff', r.dir, r.dir), /no difference/);
for (const [name, stamp] of [
  ['DAILY1', d => d],
  ['DAILY2', d => `${d}T00:00:00Z`],
  ['DAILY3', d => `${d} 09:30`],
]) {
  // daily bars, three ways to write the date
  const days = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07'];
  writeFileSync(csv, 'time,open,high,low,close\n' + days.map((d, i) => `${stamp(d)},${10 + i},${12 + i},${9 + i},${11 + i}`).join('\n'));
  pine('import', csv, '--sym', name, '--session', '0930-1600');
  const x = run('basic.pine', '--sym', name, '--tf', 'D');
  assert.deepEqual(
    x.bars.map(b => b.time),
    days.map(d => Date.parse(`${d}T09:30-05:00`)),
  );
  assert.equal(x.endAt, '2026-01-07 16:00');
}

// volume profile and TPO: the numbers, the rows and the letters are computed here again from the 1-minute bars
const demo = JSON.parse(readFileSync(file('../data/manifest.json'), 'utf8')).sets.DEMO,
  raw = readFileSync(file('../data/' + demo.file)),
  f64 = new Float64Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)),
  m1 = Array.from({ length: f64.length / 6 }, (_, i) => f64.slice(i * 6, i * 6 + 6));
const area = q => {
  const poc = q.indexOf(Math.max(...q)),
    total = q.reduce((a, b) => a + b, 0);
  let [lo, hi, sum] = [poc, poc, q[poc]];
  while (sum < 0.7 * total) (q[hi + 1] ?? -1) >= (q[lo - 1] ?? -1) ? (sum += q[++hi]) : (sum += q[--lo]);
  return { poc, lo, hi };
};
for (const [tf, h, end] of [
  ['5', 1, '2026-01-30 16:00'],
  ['30', 0.5, '2026-01-29 15:00'],
  ['1', 2, '2026-01-28 11:17'],
]) {
  const v = run('profile.pine', '--tf', tf, '--end', end, '--set', `Row height=${h}`),
    zone = end.replace(' ', 'T') + '-06:00',
    open = Date.parse(new Date(Date.parse(end.slice(0, 10)) - 864e5).toISOString().slice(0, 10) + 'T17:00-06:00'),
    vol = new Map(),
    tpo = new Map();
  for (const [t, , hi, lo, , volume] of m1.filter(b => b[0] >= open && b[0] < Date.parse(zone))) {
    const a = Math.floor(lo / h),
      b = Math.floor(hi / h),
      letter = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[Math.floor((t - open) / 18e5)];
    for (let k = a; k <= b; k++) {
      vol.set(k, (vol.get(k) ?? 0) + volume / (b - a + 1));
      if (!(tpo.get(k) ?? '').includes(letter)) tpo.set(k, (tpo.get(k) ?? '') + letter);
    }
  }
  const low = Math.min(...vol.keys()),
    rows = Array.from({ length: Math.max(...vol.keys()) - low + 1 }, (_, i) => low + i),
    q = rows.map(k => vol.get(k) ?? 0),
    n = rows.map(k => tpo.get(k)?.length ?? 0),
    A = area(q),
    T = area(n),
    live = k => v.plots[`__${k}__`].flatMap(d => d.value ?? []).filter(x => x && !x._deleted);
  for (const [name, want] of Object.entries({
    'VP POC': (low + A.poc + 0.5) * h,
    'VP VAH': (low + A.hi + 1) * h,
    'VP VAL': (low + A.lo) * h,
    'TPO POC': (low + T.poc + 0.5) * h,
    'TPO VAH': (low + T.hi + 1) * h,
    'TPO VAL': (low + T.lo) * h,
    Singles: n.filter(x => x === 1).length,
  }))
    near(last(v, name), want);
  assert.deepEqual(
    live('labels').map(l => [l.y, l.text]),
    rows.flatMap((k, i) => (n[i] ? [[(k + 0.5) * h, tpo.get(k)]] : [])),
  );
  const pts = live('polylines')[0].points,
    x0 = pts[0].index;
  assert.equal(pts.length, 2 * rows.length + 2);
  rows.forEach((k, i) => {
    assert.equal(x0 - pts[1 + 2 * i].index, Math.round((45 * q[i]) / Math.max(...q)));
    near(pts[1 + 2 * i].price, k * h);
  });
}

// a US holiday session (Thanksgiving) and the next day are one trade day; three errors that TradingView gives at run time
const rows = [];
for (const [day, hours] of [
  ['2025-11-25', 23],
  ['2025-11-26', 23],
  ['2025-11-27', 19],
  ['2025-11-28', 19],
  ['2025-12-01', 23],
])
  for (let k = 0, t = Date.parse(day + 'T00:00Z') - 36e5; k < hours * 12; k++, t += 3e5)
    rows.push(`${new Date(t).toISOString()},100,${101 + (k === 5 ? 60 - day.slice(-2) : 0)},99,100,10`);
writeFileSync(csv, 'time,open,high,low,close,volume\n' + rows.join('\n'));
pine(
  'import',
  csv,
  '--sym',
  'HOLI',
  '--ticker',
  'CME:HOLI1!',
  '--type',
  'futures',
  '--tz',
  'America/Chicago',
  '--session',
  '1700-1600',
  '--tick',
  '0.25',
);
const script = join(tmpdir(), `pine_${process.pid}.pine`),
  small = (body, ...a) => {
    writeFileSync(script, '//@version=6\nindicator("small")\n' + body + '\n');
    try {
      return JSON.parse(pine('run', script, '--as', 'test', '--no-shot', '--json', ...a));
    } catch (e) {
      return JSON.parse(e.stdout);
    }
  };
const hol = small(
  'var int n = 0\nif timeframe.change("D")\n    n += 1\nplot(n, "days")\nplot(request.security(syminfo.tickerid, "D", high), "high")\nplot(time("D"), "open")\nplot(time_tradingday, "date")',
  '--sym',
  'HOLI',
  '--end',
  '2025-11-27 12:00',
);
assert.deepEqual(hol.plots_last_bar, { days: 2, high: 135, open: Date.parse('2025-11-26T17:00-06:00'), date: Date.parse('2025-11-28') });
const hol2 = small(
  'var int n = 0\nif timeframe.change("D")\n    n += 1\nplot(n, "days")\nplot(request.security(syminfo.tickerid, "D", high), "high")',
  '--sym',
  'HOLI',
  '--end',
  '2025-12-01 12:00',
);
assert.deepEqual(hol2.plots_last_bar, { days: 3, high: 134 }); // the high of the holiday session, 133 without it
assert.match(small('plot(str.length(str.substring("abc", 4)))').errors[0].msg, /begin_pos/);
assert.equal(small('plot(str.length(str.substring("abc", 3)), "n")').plots_last_bar.n, 0);
assert.match(
  small('a = request.security_lower_tf(syminfo.tickerid, "15", close)\nplot(a.size())').errors[0].msg,
  /lower than or equal to chart timeframe/,
);
console.log('run test: ok');
