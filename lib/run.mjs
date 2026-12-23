// One run from start to end: check, rewrite, wait for a free place, run in an own process, picture. Returns a plain object (the same as --json prints).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from './check.mjs';
import { patch } from './patch.mjs';
import { HOME, historyStart, manifest, timeStr, utc } from './provider.mjs';
import { sample } from './data.mjs';
import * as slots from './slots.mjs';
import * as page from './page.mjs';
export const json = f => JSON.parse(readFileSync(f, 'utf8'));
export const sha = s => createHash('sha256').update(s).digest('hex').slice(0, 16);
const SET = fileURLToPath(new URL('pine.json', HOME));
export const settings = existsSync(SET) ? json(SET) : {}; // { theme, runs, sym, matched }
// pine.json "matched": a file { <sha of the script>: { date } } with scripts that were compared with the real chart
const matched = k => {
  if (!settings.matched) return [];
  const f = fileURLToPath(new URL(settings.matched, HOME)),
    m = existsSync(f) ? json(f)[k] : null;
  return [
    m
      ? `TradingView: this exact script matched saved views on ${m.date}`
      : 'TradingView: this script version has no saved view, so the result shows logic only',
  ];
};
export const RUNS = resolve(fileURLToPath(HOME), settings.runs ?? 'runs');
export class UseError extends Error {} // the command is wrong, not the script
const bad = m => {
  throw new UseError(m);
};
const pair = s => {
  const i = s.indexOf('=');
  return i < 1 ? bad(`"${s}": use name=value`) : [s.slice(0, i), s.slice(i + 1)];
};
const val = v => (v === 'true' ? true : v === 'false' ? false : v.trim() !== '' && !Number.isNaN(+v) ? +v : v);
export const live = (r, k) => (r.plots?.[`__${k}__`] ?? []).flatMap(d => d?.value ?? []).filter(x => x && !x._deleted);
export function drawings(r) {
  // the last drawings as short plain objects, for agents that cannot look at the picture
  const at = v => (typeof v === 'number' && v > 1e11 ? timeStr(v, r.tz) : v);
  return {
    labels: live(r, 'labels').map(o => ({
      text: o.text ?? '',
      x: at(o.x),
      y: o.y,
      style: o.style,
      size: o.size,
      color: o.color,
      textcolor: o.textcolor,
    })),
    lines: live(r, 'lines').map(o => ({
      from: [at(o.x1), o.y1],
      to: [at(o.x2), o.y2],
      color: o.color,
      width: o.width,
      style: o.style,
      extend: o.extend,
    })),
    boxes: live(r, 'boxes').map(o => ({
      left: at(o.left),
      top: o.top,
      right: at(o.right),
      bottom: o.bottom,
      text: o.text || undefined,
      bgcolor: o.bgcolor,
      border_color: o.border_color,
    })),
    polylines: live(r, 'polylines').map(o => ({ points: o.points?.length ?? 0, line_color: o.line_color, fill_color: o.fill_color })),
    tables: live(r, 'tables').map(o => ({
      position: o.position,
      rows: (o.cells ?? []).map(q => (q ?? []).map(c => String(c?.text ?? '').trim())).filter(q => q.some(Boolean)),
    })),
  };
}
export async function run(file, o = {}, say = () => {}) {
  const as = o.as ?? process.env.PINE_AS ?? 'me';
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/i.test(as)) bad('--as: use letters, numbers, - and _');
  if (!existsSync(file)) bad(`no file ${file}`);
  const src = readFileSync(file, 'utf8'),
    sym = (o.sym ?? settings.sym ?? 'DEMO').toUpperCase(),
    tf = String(o.tf ?? '5')
      .toUpperCase()
      .replace(/^1(?=[DWM]$)/, ''),
    out = { ok: false, status: '', script: resolve(file), sha: sha(src), sym, tf, errors: [], warnings: [], notes: [] };
  if (sym === 'DEMO' && !manifest().sets.DEMO) sample();
  const sets = manifest().sets,
    set = sets[sym];
  if (!set || set.parts)
    bad(
      `no chart bars for ${sym}. Symbols: ${Object.keys(sets)
        .filter(k => !sets[k].parts)
        .join(', ')}. Add one: node pine.mjs import <bars.csv> --sym ${sym}`,
    );
  if (!/^(\d+|[DWM])$/.test(tf)) bad('--tf: minutes, D, W or M');
  const tz = set.view_tz ?? set.tz,
    end = o.end ? utc(o.end, tz) : set.to,
    start = o.start ? utc(o.start, tz) : /\d/.test(tf) ? Math.max(set.from, historyStart(tf, end, set)) : set.from;
  if (end > set.to) bad(`the ${sym} bars stop at ${timeStr(set.to, tz)}`);
  if (start >= end) bad('--start is not before --end');
  const c = /@version\s*=\s*6/.test(src)
    ? check(src)
    : { errors: [], warnings: [{ msg: 'the compile check knows only Pine v6, so it was not done' }] };
  out.errors = c.errors;
  if (c.errors.length && !o.force) return { ...out, status: 'compile_error' };
  const x = patch(src);
  out.notes = x.notes.map(n => 'changed for this runtime: ' + n);
  if (x.stop.length) return { ...out, status: 'not_supported', errors: x.stop.map(msg => ({ msg })) };
  const name = (o.name ?? basename(file, '.pine')).replace(/[^\w-]+/g, '_').slice(0, 60),
    inputs = Object.fromEntries((o.set ?? []).map(pair).map(([k, v]) => [k, val(v)])),
    htf = Object.fromEntries((o.htf ?? []).map(pair).map(([k, v]) => [k.toUpperCase(), utc(v, tz)]));
  let dir;
  mkdirSync(join(RUNS, as), { recursive: true });
  for (let n = 1; ; n++) {
    dir = join(RUNS, as, name + (n > 1 ? `_${n}` : ''));
    try {
      mkdirSync(dir);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  } // a run folder is never used twice
  const bars = +(o.bars ?? 283),
    P = {
      name: basename(dir),
      script: out.script,
      sha: out.sha,
      sym,
      tf,
      tz,
      chartTz: o['chart-tz'] ?? tz,
      start,
      end,
      endAt: timeStr(end, tz),
      bars,
      chart: { bars, right: +(o.right ?? 8), spacing: o.spacing ? +o.spacing : undefined, price: o.price?.split(',').map(Number) },
      live: !!o.live,
      adj: !!o.adj,
      clock: o.clock,
      inputs,
      htf,
    };
  writeFileSync(join(dir, 'source.pine'), src);
  writeFileSync(join(dir, 'patched.pine'), x.code);
  writeFileSync(join(dir, 'params.json'), JSON.stringify(P, null, 1));
  const key = `${basename(file)} ${sym} ${tf}`,
    asked = Date.now(),
    slot = await slots.take(as, P.name, say, key),
    waited = Math.round((Date.now() - asked) / 1000);
  let shot = {},
    r,
    died;
  try {
    let log, code, slow;
    for (let turn = 1; turn <= 2; turn++) {
      // a process that dies without an answer (a crash of Node or of the PC, not a fault of the script) gets one more turn
      const w = spawn(process.execPath, ['--max-old-space-size=8192', '--permission', '--allow-fs-read=*', `--allow-fs-write=${dir}`, fileURLToPath(new URL('./worker.mjs', import.meta.url)), dir], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      slot.child(w.pid);
      log = '';
      for (const s of [w.stdout, w.stderr])
        s.on('data', d => {
          log += d;
        });
      const t = setTimeout(() => {
        slow = true;
        w.kill();
      }, 25 * 6e4);
      code = await new Promise(done => w.on('close', done));
      clearTimeout(t);
      if (existsSync(join(dir, 'run.json')) || slow || /heap out of memory/.test(log)) break;
      if (turn === 1) died = `the process died without an answer (code ${code}), so it was started again`;
    }
    writeFileSync(join(dir, 'log.txt'), log);
    if (existsSync(join(dir, 'run.json'))) r = json(join(dir, 'run.json'));
    else {
      const tail = log
        .split('\n')
        .filter(l => l.trim() && !/Warning|--trace/.test(l))
        .slice(-6)
        .join('\n');
      r = {
        stopped: true,
        errors: [
          `the run was stopped before its end (code ${code}). ${tail || (slow ? 'It took more than 25 minutes' : 'The process died two times without an answer')}`,
        ],
        warnings: [],
        count: {},
      };
    }
    if (existsSync(join(dir, 'model.js'))) {
      page.writePage(dir, `${P.name} ${sym} ${tf}`, o.theme ?? settings.theme);
      if (!o['no-shot']) {
        shot = await page.shoot(dir, (o.size ?? '1816x872').replace('x', ','));
        if (!shot.page.ok) r.warnings.push('picture: ' + shot.page.error);
        else
          for (const [k, n] of Object.entries(r.count))
            if (shot.page.count[k] !== n) r.warnings.push(`the picture has ${shot.page.count[k]} ${k}, the run has ${n}`);
      }
    }
  } finally {
    slot.free();
  }
  if (r.peakMB && !r.errors.length) await slots.learn(key, r.peakMB, Math.max(1, Math.round(r.ms / 1000)));
  const f = n => (existsSync(join(dir, n)) ? join(dir, n) : undefined);
  Object.assign(out, {
    ok: !r.errors.length,
    status: r.stopped ? 'stopped' : r.errors.length ? 'runtime_error' : r.warnings.length || c.warnings.length ? 'warnings' : 'ok',
    name: P.name,
    end: P.endAt,
    tz,
    bars: r.nbars ?? 0,
    seconds: Math.round((r.ms ?? 0) / 1000),
    waited_seconds: waited,
    mb: r.peakMB,
    errors: [...out.errors, ...r.errors.map(msg => ({ msg: msg.split('\n').slice(0, 4).join('\n') }))],
    warnings: [...c.warnings.map(w => (w.line > 1 ? `line ${w.line}: ` : '') + w.msg), ...r.warnings],
    notes: [...(died && !r.stopped ? [died] : []), ...(r.notes ?? []), ...out.notes, ...matched(out.sha)],
    drawn: r.count ?? {},
    plots_last_bar: Object.fromEntries(Object.entries(r.series ?? {}).map(([k, s]) => [k, s.at(-1)?.[1] ?? null])),
    tables: r.plots ? drawings(r).tables : [],
    alerts: r.alerts?.length ?? 0,
    ...(r.trades
      ? { trades: { closed: r.trades.length, open: r.openTrades, net: +r.trades.reduce((a, t) => a + (t.profit ?? 0), 0).toFixed(2) } }
      : {}),
    files: { dir, picture: shot.png ? join(dir, 'chart.png') : undefined, page: f('chart.html'), data: f('run.json') },
  });
  writeFileSync(
    join(dir, 'summary.json'),
    JSON.stringify({
      at: Date.now(),
      name: P.name,
      sym,
      tf,
      endAt: P.endAt,
      errors: out.errors.length,
      warnings: out.warnings.length,
      page: !!out.files.page,
      png: !!shot.png,
    }),
  );
  page.writeIndex(RUNS);
  return out;
}
