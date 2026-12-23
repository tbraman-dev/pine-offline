#!/usr/bin/env node
// Offline compile checker and test runner for Pine Script v6. Run "node pine.mjs" to see the commands.
import { mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { check } from './lib/check.mjs';
const HELP = `node pine.mjs <command>            (--json on any command: one JSON object, for agents and scripts)
  check <script.pine> [more files]     compile check: names, arguments, types, scopes, indents
  run <script.pine> [more] [options]   check it, run it on local bars, save the numbers and a chart
      --sym DEMO  --tf 5               symbols and timeframes; a list (ES,NQ  1,5,15) makes all runs at the same time
      --end "2026-01-30 10:55"         close of the last bar, in the timezone of the symbol (default: newest bar)
      --start "2026-01-02"             first bar (default: at least 20000 bars, as TradingView loads)
      --bars 283                       bars that are visible on the chart
      --set "Input title=value"        change an input (repeat for more)
      --htf D=2025-11-01               first bar for a request on that timeframe (repeat for more)
      --adj                            back-adjusted chart (symbols with contract rolls)
      --live                           the last bar is still open
      --clock real                     timenow is the clock of this PC (default: the end of the data)
      --as <name>  --name <text>       folder of the run: runs/<as>/<name>. A folder is never used twice
      --theme dark|light  --size 1816x872  --right 8  --spacing 6  --price 4900,5100  --chart-tz UTC     how the chart looks
      --no-shot                        no picture
      --force                          run also when the compile check finds errors
  show <run folder> [what]             the last drawings as text: labels, lines, boxes, polylines, tables, plots, trades, alerts
  diff <run folder A> <run folder B>   compare two runs: plots and last drawings
  import <bars.csv> --sym ES           add your own bars (columns: time, open, high, low, close, volume)
      --ticker CME_MINI:ES1!           the name that scripts use
      --tz America/Chicago  --session 1700-1600  --tick 0.25  --point 50  --type futures  --currency USD
      --stamp close                    the times in the file are bar closes (default: bar opens)
  symbols | ps | list                  symbols with bars | busy and waiting runs | page with all runs
  mcp                                  MCP server on stdin/stdout, for Claude Code and other MCP clients
exit codes: 0 good | 1 the script has an error (or diff found a difference) | 2 the command is wrong | 3 the run was stopped`;
const FLAG = ['live', 'no-shot', 'force', 'json', 'adj'],
  KNOWN = 'as sym tf end start bars name clock ticker tz session tick point type currency stamp theme size right spacing price chart-tz'.split(' ');
const [cmd, ...rest] = process.argv.slice(2),
  pos = [],
  o = { set: [], htf: [] };
if (rest.includes('--json')) o.json = true;
const print = (data, text) => console.log(o.json ? JSON.stringify(data, null, 1) : text);
const die = m => {
  if (o.json) print({ ok: false, status: 'wrong_command', errors: [{ msg: m }] });
  else console.error(m);
  process.exit(2);
};
for (let i = 0; i < rest.length; i++) {
  const a = rest[i],
    k = a.slice(2);
  if (!a.startsWith('--')) pos.push(a);
  else if (FLAG.includes(k)) o[k] = true;
  else if (rest[i + 1] === undefined) die(`${a} needs a value`);
  else if (Array.isArray(o[k])) o[k].push(rest[++i]);
  else if (KNOWN.includes(k)) o[k] = rest[++i];
  else die(`unknown option ${a}`);
}
const where = e => (e.line ? `line ${e.line}${e.col ? ':' + e.col : ''}  ` : '') + e.msg;
const some = (l, n = 30) => [...l.slice(0, n).map(where), ...(l.length > n ? [`and ${l.length - n} more`] : [])];
const TITLE = {
  ok: 'RAN',
  warnings: 'RAN, WITH WARNINGS',
  compile_error: 'COMPILE ERROR',
  runtime_error: 'ERROR',
  stopped: 'STOPPED',
  not_supported: 'NOT SUPPORTED HERE',
};
function report(r) {
  const tail = r.files
    ? `, ${r.bars} bars to ${r.end}  (${r.seconds} s, waited ${r.waited_seconds} s, ${r.mb ?? '?'} MB)`
    : r.status === 'compile_error'
      ? '  (it did not run; --force runs it)'
      : '  (it did not run)';
  const out = [`${TITLE[r.status]}  ${r.name ?? basename(r.script)}  ${r.sym} ${r.tf}${tail}`];
  for (const e of some(r.errors)) out.push('error: ' + e);
  for (const w of r.warnings) out.push('warning: ' + w);
  for (const n of r.notes) out.push('note: ' + n);
  if (r.files) {
    const d = Object.entries(r.drawn)
      .filter(([, n]) => n)
      .map(([k, n]) => `${n} ${k}`)
      .join(', ');
    out.push(
      `drawn: ${d || 'no drawings'}, ${Object.keys(r.plots_last_bar).length} plots, ${r.alerts} alerts` +
        (r.trades ? `, ${r.trades.closed} closed trades, net ${r.trades.net}` : ''),
      `picture: ${r.files.picture ?? 'none'}`,
      `folder: ${r.files.dir}`,
    );
  }
  return out.join('\n  ');
}
const near = (x, y) => x === y || (typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(x)));
async function diff(a, b) {
  const { json, live } = await import('./lib/run.mjs'),
    { timeStr } = await import('./lib/provider.mjs'),
    [A, B] = [a, b].map(d => json(join(d, 'run.json'))),
    out = [];
  for (const k of new Set([...Object.keys(A.series), ...Object.keys(B.series)])) {
    if (!A.series[k] || !B.series[k]) {
      out.push(`plot "${k}": only in ${A.series[k] ? 'A' : 'B'}`);
      continue;
    }
    const m = new Map(B.series[k]),
      c = A.series[k].filter(x => m.has(x[0])),
      d = c.filter(x => !near(x[1], m.get(x[0])));
    if (d.length)
      out.push(`plot "${k}": ${d.length} of ${c.length} shared bars differ, first ${timeStr(d[0][0], A.tz)} (${d[0][1]} / ${m.get(d[0][0])})`);
  }
  const KEY = {
    labels: ['x', 'y', 'text'],
    lines: ['x1', 'y1', 'x2', 'y2', 'style', 'width', 'color'],
    boxes: ['left', 'top', 'right', 'bottom', 'text'],
    polylines: ['points'],
    tables: ['cells'],
  };
  for (const [k, f] of Object.entries(KEY)) {
    const s = r => live(r, k).map(x => JSON.stringify(f.map(q => (q === 'cells' ? (x.cells ?? []).map(r => (r ?? []).map(c => c?.text)) : x[q])))),
      y = s(B),
      only = s(A).filter(v => {
        const i = y.indexOf(v);
        if (i >= 0) y.splice(i, 1);
        return i < 0;
      });
    if (only.length || y.length)
      out.push(
        [
          `${k}: ${only.length} only in A, ${y.length} only in B`,
          ...only.slice(0, 3).map(v => '  A ' + v.slice(0, 200)),
          ...y.slice(0, 3).map(v => '  B ' + v.slice(0, 200)),
        ].join('\n'),
      );
  }
  print({ ok: !out.length, differences: out }, out.length ? `${out.join('\n')}\n${out.length} difference(s)` : 'no difference');
  process.exitCode = out.length ? 1 : 0;
}
async function runAll() {
  const { run, UseError } = await import('./lib/run.mjs'),
    list = k =>
      String(o[k] ?? '')
        .split(',')
        .map(x => x.trim() || undefined),
    jobs = pos.flatMap(f => list('sym').flatMap(sym => list('tf').map(tf => [f, { ...o, sym, tf }])));
  if (jobs.length > 1) for (const [f, q] of jobs) q.name = [o.name ?? basename(f, '.pine'), q.sym, q.tf].filter(Boolean).join('_');
  const all = await Promise.all(
    jobs.map(async ([f, q]) => {
      try {
        const r = await run(f, q, o.json ? undefined : m => console.log(m));
        if (!o.json) console.log(report(r));
        return r;
      } catch (e) {
        if (!(e instanceof UseError) && !/^bad time/.test(e.message)) throw e;
        if (!o.json) console.error(e.message);
        return { ok: false, status: 'wrong_command', script: f, errors: [{ msg: e.message }] };
      }
    }),
  );
  if (o.json) print(all.length === 1 ? all[0] : { ok: all.every(r => r.ok), runs: all });
  const has = s => all.some(r => r.status === s);
  process.exitCode = has('wrong_command') ? 2 : has('stopped') ? 3 : all.every(r => r.ok) ? 0 : 1;
}

if (cmd === 'mcp') await import('./lib/mcp.mjs');
else if (cmd === 'run' && pos.length) await runAll();
else if (cmd === 'check' && pos.length) {
  const all = pos.map(f => {
    const c = check(readFileSync(f, 'utf8'));
    return { file: f, ok: !c.errors.length, errors: c.errors, warnings: c.warnings };
  });
  print(
    { ok: all.every(c => c.ok), files: all },
    all
      .map(c =>
        [
          `${basename(c.file)}  ${c.ok ? 'ok' : `${c.errors.length} ERROR(S)`}`,
          ...some(c.errors),
          ...c.warnings.map(w => 'warning: ' + where(w)),
        ].join('\n  '),
      )
      .join('\n'),
  );
  process.exitCode = all.every(c => c.ok) ? 0 : 1;
} else if (cmd === 'show' && pos[0]) {
  const { json, drawings } = await import('./lib/run.mjs'),
    { timeStr } = await import('./lib/provider.mjs'),
    r = json(join(pos[0], 'run.json')),
    all = {
      ...drawings(r),
      plots: Object.entries(r.series).map(([k, s]) => ({ plot: k, last: s.slice(-3).map(([t, v]) => [timeStr(t, r.tz), v]) })),
      trades: (r.trades ?? []).map(t => Object.fromEntries(Object.entries(t).filter(([, v]) => v != null && typeof v !== 'object'))),
      alerts: r.alerts,
    };
  if (pos[1] && !all[pos[1]]) die(`show what? ${Object.keys(all).join(', ')}`);
  const q = pos[1] ? { [pos[1]]: all[pos[1]] } : all;
  print(
    q,
    Object.entries(q)
      .filter(([, v]) => v.length)
      .map(([k, v]) => `${k} (${v.length})\n` + v.map(x => '  ' + JSON.stringify(x)).join('\n'))
      .join('\n') || 'nothing',
  );
} else if (cmd === 'diff' && pos[1]) await diff(pos[0], pos[1]);
else if (cmd === 'import' && pos[0]) {
  const { importCsv } = await import('./lib/data.mjs'),
    { timeStr } = await import('./lib/provider.mjs');
  try {
    const s = importCsv(pos[0], o);
    print({ ok: true, ...s }, `${s.ticker}: ${s.rows} bars of ${s.step} minute(s), ${timeStr(s.from, s.tz)} to ${timeStr(s.to, s.tz)} ${s.tz}`);
  } catch (e) {
    die(e.message);
  }
} else if (cmd === 'symbols') {
  const { manifest, timeStr } = await import('./lib/provider.mjs'),
    l = Object.entries(manifest().sets).map(([sym, s]) => {
      const tz = s.view_tz ?? s.tz,
        at = t => timeStr(t, tz);
      return {
        sym,
        ticker: s.ticker,
        from: at(s.from),
        to: at(s.to),
        tz,
        chart: !s.parts,
        only_5_minute: s.coarse?.length ? s.coarse.map(at) : undefined,
      };
    });
  print(
    l,
    l
      .map(
        s =>
          `${s.sym}  ${s.ticker}  ${s.from} to ${s.to} ${s.tz}` +
          (s.chart ? '' : '  (only for request.security: 1, 5, 15, D)') +
          (s.only_5_minute ? `  (5-minute bars only: ${s.only_5_minute.join(' to ')})` : ''),
      )
      .join('\n'),
  );
} else if (cmd === 'ps') {
  const slots = await import('./lib/slots.mjs'),
    l = slots.list();
  print(
    { places: slots.cap(), runs: l },
    [
      `${l.filter(x => x.state === 'running').length} running of ${slots.cap()}`,
      ...l.map(x => `  ${x.state}  ${x.who}  ${x.name}  ${Math.round((Date.now() - x.at) / 1000)} s`),
    ].join('\n'),
  );
} else if (cmd === 'list') {
  const { RUNS } = await import('./lib/run.mjs');
  mkdirSync(RUNS, { recursive: true });
  (await import('./lib/page.mjs')).writeIndex(RUNS);
  print({ page: join(RUNS, 'index.html') }, join(RUNS, 'index.html'));
} else {
  console.log(HELP);
  process.exitCode = cmd ? 2 : 0;
}
