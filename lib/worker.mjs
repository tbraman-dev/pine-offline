// One Pine run in its own process: node worker.mjs <run folder>. Reads params.json and patched.pine, writes run.json and model.js.
import './hooks.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Socket } from 'node:net';
const dir = process.argv[2],
  P = JSON.parse(readFileSync(join(dir, 'params.json'))),
  code = readFileSync(join(dir, 'patched.pine'), 'utf8');
globalThis.fetch = async u => {
  throw new Error('network is blocked: ' + u);
};
globalThis.WebSocket = undefined;
Socket.prototype.connect = () => {
  throw new Error('network is blocked');
}; // also stops http, https and every library on top of them
const { PineTS, Indicator, Context } = await import('pinets');
const V = await import('@luxalgo/vela-pinets'),
  { StoreProvider, bucket, manifest, timeStr, tradeDay } = await import('./provider.mjs');
const T0 = performance.now(),
  errors = [],
  { start, end, tf, sym, tz } = P,
  set = manifest().sets[sym],
  id = set.ticker;
if (P.clock !== 'real') {
  const R = Date;
  globalThis.Date = class extends R {
    constructor(...a) {
      a.length ? super(...a) : super(end);
    }
    static now() {
      return end;
    }
  };
} // the script thinks that "now" is the end of the data
V.ensurePineTablePatch();
V.ensurePineMarkerPatch();
const init = PineTS.prototype._initializeContext;
let nest = 0;
if (!init) throw new Error('PineTS changed: no _initializeContext');
// Back-adjusted requests: PineTS drops that setting, the provider knows #ADJ.
const isAdj = v => typeof v === 'string' && v.startsWith('={') && JSON.parse(v.slice(1)).backadjustment === 'default',
  adjId = v => (isAdj(v) ? JSON.parse(v.slice(1)).symbol + '#ADJ' : v),
  day = t => String(t).replace(/^1(?=[DWM])/, ''),
  raw = v => (v && typeof v === 'object' && typeof v.get === 'function' ? v.get(0) : v),
  fixSym = v => {
    const r = Array.isArray(v) ? raw(v[0]) : raw(v),
      n = adjId(r);
    return n === r ? v : Array.isArray(v) ? [n, ...v.slice(1)] : n;
  };
// Same symbol and timeframe, only back-adjusted: each price of the bar moves by the roll gap. No second run of the script is needed.
// Anything that is not a price of this bar: undefined (normal request).
function shift(c, s, e) {
  const d = c.data,
    id0 = [s].flat()[0],
    now = c.isSecondaryContext ? c.tickerId : id;
  if (p.parse(id0).sym !== p.parse(now).sym) return;
  const val = v => (Array.isArray(v) ? v.map(val) : raw(v)),
    v = val(Array.isArray(e) && e.length === 2 && typeof e[1] === 'string' ? e[0] : e),
    px = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'].map(k => raw(d[k])),
    add = p.shiftAt(id0, raw(d.openTime)),
    list = Array.isArray(v) ? v : [v];
  if (!list.length || !list.every(q => typeof q === 'number' && px.includes(q))) return;
  return Array.isArray(v) ? [v.map(q => q + add)] : v + add;
}
PineTS.prototype._initializeContext = function (...a) {
  const c = init.apply(this, a);
  const S = c.pine.str,
    text = S.tostring;
  S.tostring = function (x, f) {
    // format.mintick: rounded to the tick, with all decimals of the tick (5111.00 for a tick of 0.25). PineTS gives 5111.0
    const tick = c.pine?.syminfo?.mintick;
    if (f !== 'mintick' || typeof x !== 'number' || !Number.isFinite(x) || !(tick > 0)) return text.apply(this, arguments);
    return (Math.floor(x / tick + 0.5 + 1e-9) * tick).toFixed(tick < 1e-6 ? 10 : (String(tick).split('.')[1]?.length ?? 0));
  };
  const cut = S.substring;
  S.substring = function (s, a) {
    const n = String(raw(s) ?? '').length,
      i = raw(a);
    if (typeof i === 'number' && (i < 0 || i > n))
      throw new Error(
        `Invalid value '${i}' for 'begin_pos' parameter of the 'str.substring' function. It must be >= 0 or lower than the 'source' length: (${n}).`,
      );
    return cut.apply(this, arguments);
  };
  Object.defineProperty(c.pine, 'time_tradingday', { configurable: true, get: () => tradeDay(raw(c.data.openTime) ?? NaN, set) });
  for (const [i, fn] of [c.pine.time, c.pine.time_close].entries()) {
    const any = fn.any;
    fn.any = function (...x) {
      const now = raw(c.data.openTime); // time("D")
      return x.length === 1 && /^1?D$/.test(raw([x[0]].flat()[0])) && Number.isFinite(now) ? bucket(now, 'D', set)[i] : any.apply(this, x);
    };
  }
  const tfs = c.pine.timeframe,
    change = tfs.change;
  tfs.change = function (f) {
    // a holiday session and the next day are one trade day
    const u = raw([f].flat()[0]),
      [now, old] = [0, 1].map(i => c.data.openTime.get?.(i) ?? c.get(c.data.openTime, i));
    if (!/^1?D$/.test(u) || !Number.isFinite(now) || !Number.isFinite(old)) return change.apply(this, arguments);
    return bucket(now, 'D', set)[0] !== bucket(old, 'D', set)[0];
  };
  for (const k of ['security', 'security_lower_tf']) {
    const f = c.request[k];
    c.request[k] = (...x) => {
      const last = x.at(-1),
        named = last && typeof last === 'object' && !Array.isArray(last) && 'symbol' in last,
        arg = named ? last.symbol : x[0],
        s = fixSym(arg);
      if (s === arg) return f(...x);
      const t = raw([x[1]].flat()[0]),
        same = k === 'security' && !named && (t === '' || day(t) === day(c.timeframe)) && /^(\d+|1?D)$/.test(c.timeframe),
        moved = same ? shift(c, s, x[2]) : undefined;
      if (moved !== undefined) return Promise.resolve(moved);
      if (named) x[x.length - 1] = { ...last, symbol: s };
      else x[0] = s;
      return f(...x);
    };
  }
  if (c.isSecondaryContext) {
    // a request inside a function that is passed to request.security gets its own data (one level deep)
    if (!nest)
      for (const k of ['security', 'security_lower_tf']) {
        const f = c.request[k];
        c.request[k] = async (...x) => {
          if (k === 'security_lower_tf' && day(c.timeframe) === 'D') p.deep.add(String(raw([x[1]].flat()[0])));
          if (/^p\d+$/.test(String(x[2]?.[1] ?? 'p0'))) return f(...x);
          nest++;
          c.isSecondaryContext = false;
          try {
            return await f(...x);
          } finally {
            c.isSecondaryContext = true;
            nest--;
          }
        };
      }
  }
  const b = c.pine?.barstate;
  if (b && !P.live)
    Object.defineProperties(b, {
      isrealtime: { get: () => false },
      ishistory: { get: () => true },
      isconfirmed: { get: () => true },
      islastconfirmedhistory: { get: () => c.idx === c.length - 1 },
    }); // the last bar is a closed bar, as on TradingView after the close or in replay
  return c;
};
const p = new StoreProvider({ sym, start, end, tf, htf: P.htf, adj: P.adj }),
  pine = new PineTS(p, id, tf, undefined, start, end - 1);
let ctx,
  model,
  bars = [];
try {
  await pine.ready();
  bars = pine.data?.length ? pine.data : await p.getMarketData(id, tf);
  if (!bars.length) throw new Error(`no ${sym} bars between ${timeStr(start, tz)} and ${timeStr(end, tz)}`);
  pine.setVisibleRange(bars.at(-Math.min(P.bars, bars.length)).openTime, bars.at(-1).openTime);
  if (P.live) pine.setAlertMode('realtime');
  else pine.setAlertMode('all');
  const prep = V.preparePine(code, 'run'),
    keys = prep.inputs.flatMap(i => [i.key, i.title]);
  for (const k of Object.keys(P.inputs))
    if (!keys.includes(k)) throw new Error(`no input "${k}". Inputs: ${[...new Set(prep.inputs.map(i => i.title))].join(' | ')}`);
  ctx = await pine.run(new Indicator(code, P.inputs));
  model = V.pineCtxToModel(
    ctx,
    'run',
    prep,
    Object.fromEntries(prep.inputs.filter(i => i.key in P.inputs || i.title in P.inputs).map(i => [i.key, P.inputs[i.key] ?? P.inputs[i.title]])),
    {},
    bars[0].openTime,
  );
} catch (e) {
  errors.push(String(e?.stack ?? e).slice(0, 3000));
}
const clean = v => {
  const seen = new WeakSet();
  return JSON.stringify(v, (k, x) => {
    if (typeof x === 'number' && !Number.isFinite(x)) return null;
    if (x && typeof x === 'object') {
      if (seen.has(x)) return undefined;
      seen.add(x);
    }
    return x;
  });
};
const plots = {},
  series = {},
  warn = [...p.notes],
  notes = [...p.info],
  live = k => (ctx?.plots?.[k]?.data ?? []).flatMap(d => d?.value ?? []).filter(x => x && !x._deleted);
for (const [k, v] of Object.entries(ctx?.plots ?? {}))
  if (/^__/.test(k)) plots[k] = v.data;
  else {
    series[k] = (v.data ?? []).map(x => [x.time, x.value]);
    plots[k] = { last: v.data?.at(-1) };
  }
// faults that give no error
const count = Object.fromEntries(['labels', 'lines', 'boxes', 'polylines', 'tables', 'linefills'].map(k => [k, live(`__${k}__`).length])),
  empty = v => v == null || (typeof v === 'number' && !Number.isFinite(v));
if (ctx) {
  const dead = Object.entries(series)
    .filter(([k, s]) => ctx.plots[k].options?.style !== 'fill' && s.length && s.every(x => empty(x[1])))
    .map(([k]) => k);
  if (dead.length)
    (dead.length === Object.keys(series).length && !Object.values(count).some(Boolean) ? warn : notes).push(
      `${dead.length} plot(s) have no value on any bar (off in the settings, or a fault): ${dead.slice(0, 8).join(', ')}${dead.length > 8 ? ' ...' : ''}`,
    );
  for (const t of live('__tables__')) if (!(t.cells ?? []).flat().some(c => String(c?.text ?? '').trim())) warn.push('a table is empty');
  for (const c of new Map(p.calls.filter(c => !c.n).map(c => [`${c.id}|${c.tf}`, c])).values()) warn.push(`request got no bars: ${c.id} ${c.tf}`);
  if (!Object.keys(series).length && !Object.values(count).some(Boolean) && !ctx.strategy) warn.push('the script draws nothing');
  if (ctx.strategy?.config && Object.keys(ctx.strategy.config).length && !ctx.strategy.closedtrades?.length && !ctx.strategy.opentrades?.length)
    warn.push(
      'the strategy made no trade. An order that costs more than the capital is refused, as on TradingView (margin_long and margin_short are 100 unless the script sets them)',
    );
  for (const w of new Set((ctx.warnings ?? []).map(w => w.message))) warn.push('runtime: ' + w);
}
const closed = ctx?.strategy?.closedtrades,
  trades = Array.isArray(closed) ? closed.map(t => ({ ...t })) : undefined;
const res = {
  script: P.script,
  sym,
  tf,
  tz,
  startAt: timeStr(start, tz),
  endAt: P.endAt,
  ms: Math.round(performance.now() - T0),
  peakMB: Math.round(process.resourceUsage().maxRSS / 1024),
  errors,
  warnings: [...new Set(warn)],
  notes,
  count,
  calls: p.calls,
  nbars: bars.length,
  data: p.sets[sym].file,
  lastOpen: bars.at(-1)?.openTime,
  tfMs: (/^\d+$/.test(tf) ? +tf : 1440) * 6e4,
  lastIdx: bars.length - 1,
  view: bars.slice(-P.bars).map(b => [b.openTime, b.high, b.low]),
  alerts: (ctx?.alerts ?? []).map(a => ({ time: a.time, title: a.title, message: a.message })),
  ...(trades ? { trades, openTrades: ctx.strategy.opentrades?.length ?? 0 } : {}),
  plots,
  series,
};
writeFileSync(join(dir, 'run.json'), clean(res));
if (model)
  writeFileSync(
    join(dir, 'model.js'),
    `window.RUN=${clean({ ticker: id, sym, tf, tz: P.chartTz ?? tz, desc: set.desc ?? sym, exchange: set.exchange ?? set.ticker.split(':')[0], tick: set.tick, rth: set.rth, chart: P.chart, behind: !/behind_chart\s*=\s*false/.test(code), bars: bars.map(b => ({ time: b.openTime, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })), model })}`.replace(
      /<\//g,
      '<\\/',
    ),
  );
process.exit(errors.length ? 1 : 0);
