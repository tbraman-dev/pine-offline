// Serves bars to PineTS from data/*.bin only. Every timeframe is built from the imported bars, in the session and timezone of the symbol.
import { readFileSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BaseProvider } from 'pinets';
const MIN = 60000,
  DAY = 864e5,
  ROW = 48;
// PINE_HOME = folder with data/, runs/ and pine.json (settings). Default: this project.
export const HOME = process.env.PINE_HOME ? pathToFileURL(join(process.env.PINE_HOME, '/')) : new URL('../', import.meta.url);
export const DIR = new URL('data/', HOME);
export const manifest = () => {
  try {
    return JSON.parse(readFileSync(new URL('manifest.json', DIR), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return { sets: {} };
    throw e;
  }
};

const offsets = new Map(),
  formats = new Map();
export function off(t, tz) {
  // offset of the timezone in ms at UTC time t
  const h = Math.floor(t / 36e5),
    key = `${tz}|${h}`;
  if (!offsets.has(key)) {
    if (!formats.has(tz))
      formats.set(
        tz,
        new Intl.DateTimeFormat('en-US', {
          timeZone: tz,
          hourCycle: 'h23',
          year: 'numeric',
          month: 'numeric',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric',
        }),
      );
    const p = Object.fromEntries(
      formats
        .get(tz)
        .formatToParts(h * 36e5)
        .map(x => [x.type, +x.value]),
    );
    offsets.set(key, Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - h * 36e5);
  }
  return offsets.get(key);
}
export function utc(s, tz) {
  // "2026-01-30 10:55" in the timezone -> ms UTC
  const iso = String(s).trim().replace(' ', 'T'),
    local = Date.parse(iso + (iso.length === 10 ? 'T00:00' : '') + 'Z');
  if (Number.isNaN(local)) throw new Error(`bad time "${s}". Use "2026-01-30 10:55"`);
  const t = local - off(local - off(local, tz), tz);
  return t;
}
export const timeStr = (t, tz) => new Date(t + off(t, tz)).toISOString().slice(0, 16).replace('T', ' ');
export const hhmm = s => (+s.slice(0, 2) * 60 + +s.slice(2)) * MIN;

const intra = tf => /^\d+$/.test(tf);
// US futures: the short session of a holiday belongs to the next trade day (measured on TradingView: Labor Day and Thanksgiving)
const FUTURES = /^(CME|CBOT|COMEX|NYMEX)/,
  holidays = new Map();
function holiday(day) {
  const y = new Date(day).getUTCFullYear();
  if (!holidays.has(y)) {
    const nth = (m, wd, n) => {
        const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
        return Date.UTC(y, m, 1 + ((wd - first + 7) % 7) + (n - 1) * 7);
      },
      seen = t => t + ({ 6: -1, 0: 1 }[new Date(t).getUTCDay()] ?? 0) * DAY,
      may = nth(4, 1, 5);
    holidays.set(y, [
      nth(0, 1, 3), // Martin Luther King
      nth(1, 1, 3), // Presidents
      new Date(may).getUTCMonth() === 4 ? may : may - 7 * DAY, // Memorial
      ...(y > 2021 ? [seen(Date.UTC(y, 5, 19))] : []), // Juneteenth
      seen(Date.UTC(y, 6, 4)), // Independence
      nth(8, 1, 1), // Labor
      nth(10, 4, 4), // Thanksgiving
    ]);
  }
  return holidays.get(y).includes(day);
}
const weekend = day => [0, 6].includes(new Date(day).getUTCDay()),
  joins = (day, set) => set.type === 'futures' && FUTURES.test(set.ticker ?? '') && holiday(day);
function sameDay(day, set) {
  // [first, last] calendar day of the trade day that holds this session
  let a = day,
    z = day;
  while (joins(z, set))
    do z += DAY;
    while (weekend(z));
  for (let p = a; ; a = p) {
    do p -= DAY;
    while (weekend(p));
    if (!joins(p, set)) return [a, z];
  }
}
export function bucket(t, tf, set) {
  // [open, close] of the bar that holds t. A session that opens at 12:00 or later belongs to the next day.
  const [a0, z0] = set.session.split('-').map(hhmm),
    len = (z0 - a0 + DAY) % DAY || DAY,
    shift = a0 >= DAY / 2 ? DAY - a0 : -a0;
  const o = off(t, set.tz),
    s = t + o + shift,
    day = Math.floor(s / DAY) * DAY,
    back = x => x - shift - o;
  if (intra(tf)) {
    const n = tf * MIN,
      a = back(day + Math.floor((s - day) / n) * n),
      z = back(day) + len;
    return [a, a < z ? Math.min(a + n, z) : a + n];
  }
  const u = tf.replace(/^1(?=[DWM])/, '');
  if (u === 'D') {
    const [a, z] = sameDay(day, set);
    return [back(a), back(z) + len];
  }
  if (u === 'W') {
    const mon = day - ((day / DAY + 3) % 7) * DAY;
    return [back(mon), back(mon) + (set.days - 1) * DAY + len];
  }
  if (u === 'M') {
    const d = new Date(day);
    return [back(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)), back(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)) - DAY + len];
  }
  throw new Error(`timeframe "${tf}" is not supported (minutes, D, W, M only)`);
}
export const barClose = (t, set) => bucket(t, set.step === 1440 ? 'D' : String(set.step), { days: 5, ...set })[1]; // close of one imported bar
function slice(file, rows, from, to) {
  // rows with from <= time < to; reads only that part of the file
  const fd = openSync(new URL(file, DIR)),
    b = Buffer.alloc(8),
    at = i => {
      readSync(fd, b, 0, 8, i * ROW);
      return b.readDoubleLE(0);
    };
  const find = t => {
    let a = 0,
      z = rows;
    while (a < z) {
      const m = (a + z) >> 1;
      at(m) < t ? (a = m + 1) : (z = m);
    }
    return a;
  };
  const i = find(from),
    n = Math.max(0, find(to) - i),
    buf = new ArrayBuffer(n * ROW);
  if (n) readSync(fd, new Uint8Array(buf), 0, n * ROW, i * ROW);
  closeSync(fd);
  return new Float64Array(buf);
}

// How much history a chart has, as measured on TradingView: at least 20000 bars, from the start of that week (up to 5 minutes), month or year.
const part = (tf, day) => {
  const d = new Date(day);
  return +tf <= 5 ? day - ((day / DAY + 3) % 7) * DAY : Date.UTC(d.getUTCFullYear(), +tf < 30 ? d.getUTCMonth() : 0, 1);
};
const sessionOf = (t, set) => {
    const a = hhmm(set.session.split('-')[0]),
      shift = a >= DAY / 2 ? DAY - a : -a;
    return { day: Math.floor((t + off(t, set.tz) + shift) / DAY) * DAY, open: day => utc(new Date(day - shift).toISOString().slice(0, 16), set.tz) };
  },
  lastPart = (tf, end, set) => {
    const s = sessionOf(end - 1, set);
    return s.open(part(tf, s.day));
  };
export function historyStart(tf, end, set) {
  const [a, z] = set.session.split('-').map(hhmm),
    perDay = Math.ceil(((z - a + DAY) % DAY || DAY) / (tf * MIN)),
    s = sessionOf(end - 1, set);
  let day = s.day;
  for (let n = Math.ceil(20000 / perDay) - 1; n > 0; n--)
    do day -= DAY;
    while (set.days !== 7 && weekend(day));
  return s.open(part(tf, day));
}
export const tradeDay = (t, set) => sameDay(sessionOf(t, set).day, set)[1]; // the date of the trade day, as midnight UTC
const INTRABARS = 45519; // 1-minute bars that a request from a 5 or 15-minute chart gets; older chart bars get none

export class StoreProvider extends BaseProvider {
  // sym, tf, start, end = the chart. htf = { D: ms } = first bar that a request on that timeframe can see. adj = back-adjusted chart.
  constructor({ sym, start, end, tf, htf = {}, adj = false }) {
    super({ requiresApiKey: false, providerName: 'Store' });
    Object.assign(this, {
      sym,
      start,
      end,
      tf,
      htf,
      adj,
      sets: manifest().sets,
      calls: [],
      notes: new Set(),
      info: new Set(),
      deep: new Set(),
      cache: new Map(),
    });
  }
  parse(id) {
    // "PREFIX:NAME", "NAME", or PineTS' '={"symbol": ...}' -> name of the data set
    let s = String(id ?? '');
    if (s.includes(';')) {
      this.notes.add(`${s}: the chart type after ";" is not supported, normal candles are used`);
      s = s.split(';')[0];
    }
    let mod = {};
    if (s.startsWith('=')) {
      mod = JSON.parse(s.slice(1));
      s = String(mod.symbol);
    }
    const isAdj = s.endsWith('#ADJ'); // the worker marks a back-adjusted request like this
    if (isAdj) s = s.slice(0, -4);
    const name = s.split(':').pop();
    return {
      full: s,
      adj: this.adj || isAdj || mod.backadjustment === 'default',
      sym: Object.keys(this.sets).find(k => k === name || this.sets[k].ticker.split(':').pop() === name),
    };
  }
  shiftAt(id, t) {
    // back-adjusted price minus contract price at time t
    if (this.adj) return 0;
    return (this.sets[this.parse(id).sym]?.rolls ?? []).reduce((s, r) => (r[0] > t && r[0] < this.end ? s + r[1] : s), 0);
  }
  index(sym, tf) {
    // an index with its own files per timeframe: { D: days before the 5-minute bars start, 5: ..., 1: ... }
    const out = [],
      set = this.sets[sym],
      { D, 5: five, 1: one } = set.parts,
      m = tf === '1' ? one : five,
      tz = set.view_tz ?? set.tz;
    let c;
    const add = (x, i) => {
      c.high = Math.max(c.high, x[i + 2]);
      c.low = Math.min(c.low, x[i + 3]);
      c.close = x[i + 4];
    };
    const open = (t, close, x, i) =>
      out.push((c = { openTime: t, closeTime: close, open: x[i + 1], high: x[i + 2], low: x[i + 3], close: x[i + 4], volume: 0 }));
    if (m && ['1', '5', '15'].includes(tf)) {
      const x = slice(m.file, m.rows, this.from(tf), this.end),
        n = tf * MIN;
      for (let i = 0; i < x.length; i += 6) {
        const t = Math.floor(x[i] / n) * n;
        if (c?.openTime !== t) open(t, t + n, x, i);
        add(x, i);
      }
      return out;
    }
    if (!/^1?D$/.test(tf)) {
      this.notes.add(`${sym}: only 1, 5, 15 and D are here, not ${tf}`);
      return out;
    }
    const days = D ? slice(D.file, D.rows, 0, this.end) : [],
      x = five ? slice(five.file, five.rows, 0, this.end) : [];
    for (let i = 0; i < days.length; i += 6) open(days[i], 0, days, i);
    for (let i = 0, last; i < x.length; i += 6) {
      const day = Math.floor((x[i] + off(x[i], tz)) / DAY);
      if (day !== last) open(x[i], 0, x, i);
      last = day;
      add(x, i);
    }
    out.forEach((b, i) => {
      b.closeTime = out[i + 1]?.openTime ?? Math.max(b.openTime + 13 * 36e5, this.end);
    }); // one day lasts until the next, so each chart bar finds one
    if (out.length && this.end - out.at(-1).openTime > 5 * DAY)
      this.notes.add(`${sym} stops at ${timeStr(out.at(-1).openTime, tz)}. Later bars use that old value`);
    return out;
  }
  from(tf) {
    const u = tf.replace(/^1(?=[DWM])/, '');
    if (this.htf[u] != null) return this.htf[u];
    if (!intra(u)) return 0;
    if (u === this.tf) return this.start;
    const set = this.sets[this.sym],
      full = historyStart(u, this.end, set),
      last = lastPart(u, this.end, set);
    if (+u < 5 && +this.tf < 30) return this.start;
    if (+u < +this.tf || !intra(this.tf)) return Math.max(this.start, full);
    // a higher timeframe: this week, month or year when the chart starts in it, else the full history. deep = asked from inside a daily request
    return this.start > last && !this.deep.has(u) ? last : Math.min(this.start, full);
  }
  build(sym, tf, adj) {
    const key = `${sym}|${tf}|${adj}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const out = [],
      set = this.sets[sym];
    this.cache.set(key, out);
    if (set.parts) {
      out.push(...this.index(sym, tf));
      return out;
    }
    if (intra(tf) && tf % set.step) {
      this.notes.add(`${sym} has ${set.step}-minute bars: no ${tf}-minute bars can be made from them`);
      return out;
    }
    let t0 = this.from(tf),
      c;
    if (t0) t0 = bucket(t0, tf, set)[0];
    const lower = intra(tf) && !(+tf >= +this.tf); // also for a daily chart
    let x = slice(set.file, set.rows, t0, this.end);
    if (lower && +tf < 5) x = x.subarray(-INTRABARS * (tf / set.step) * 6);
    let n = x.length;
    while (n && barClose(x[n - 6], set) > this.end) n -= 6; // a bar that is still open at the end of the chart would show the future
    const rolls = adj ? (set.rolls ?? []).filter(r => r[0] < this.end) : [];
    let k = 0;
    while (k < rolls.length && rolls[k][0] <= x[0]) k++;
    let add = rolls.slice(k).reduce((s, r) => s + r[1], 0);
    for (let i = 0; i < n; i += 6) {
      const t = x[i];
      while (k < rolls.length && t >= rolls[k][0]) add -= rolls[k++][1];
      if (add) for (let j = 1; j < 5; j++) x[i + j] += add;
      if (!c || t >= c.closeTime) {
        const [a, b] = bucket(t, tf, set);
        if (!c || a !== c.openTime)
          out.push((c = { openTime: a, closeTime: b, open: x[i + 1], high: x[i + 2], low: x[i + 3], close: x[i + 4], volume: 0 }));
      }
      if (x[i + 2] > c.high) c.high = x[i + 2];
      if (x[i + 3] < c.low) c.low = x[i + 3];
      c.close = x[i + 4];
      c.volume += x[i + 5];
    }
    if (lower && +tf < 5 && out.length > INTRABARS) out.splice(0, out.length - INTRABARS);
    if (lower && out[0]?.openTime > this.start + 4 * DAY && out[0].openTime > set.from)
      this.info.add(
        `${sym} ${tf}: a request on this lower timeframe goes back less far than the chart, as on TradingView. Chart bars before ${timeStr(out[0].openTime, set.view_tz ?? set.tz)} get none`,
      );
    if (!intra(tf) && set.session !== this.sets[this.sym].session)
      out.forEach((b, i) => {
        b.closeTime = Math.max(b.closeTime, out[i + 1]?.openTime ?? this.end);
      }); // other session than the chart: a day lasts until the next one, so each chart bar finds one
    if (set.coarse?.length && intra(tf) && +tf < 5 && t0 < set.coarse[1] && this.end > set.coarse[0])
      this.notes.add(
        `${sym}: only 5-minute bars from ${timeStr(set.coarse[0], set.view_tz ?? set.tz)} to ${timeStr(set.coarse[1], set.view_tz ?? set.tz)}. Use a chart of 5 minutes or higher there`,
      );
    if (this.end > set.to + 4 * DAY)
      this.notes.add(`${sym}: the bars stop at ${timeStr(set.to, set.view_tz ?? set.tz)}. Later chart bars use that old value`);
    return out;
  }
  async getMarketData(id, tf, limit, sDate, eDate) {
    const { sym, full, adj } = this.parse(id),
      T = String(tf),
      chart = T === this.tf;
    let r = [];
    if (!sym) this.notes.add(`no local data for "${full}" (import it: node pine.mjs import)`);
    else if (!/^(\d+|1?[DWM])$/.test(T)) this.notes.add(`timeframe "${T}" is not supported (only minutes, D, W, M): the request gets no bars`);
    else
      r = this.build(sym, T, adj)
        .filter(b => (!chart || !sDate || b.closeTime > sDate) && (!eDate || b.openTime <= eDate))
        .map(b => ({ ...b }));
    if (limit) r = r.slice(-limit);
    this.calls.push({ id, tf: T, n: r.length });
    return r;
  }
  _getMarketDataNative(...a) {
    return this.getMarketData(...a);
  }
  async getSymbolInfo(id) {
    const { sym } = this.parse(id);
    if (!sym) return null;
    const s = this.sets[sym],
      [prefix, ticker] = s.ticker.split(':'),
      scale = 10 ** (String(s.tick).split('.')[1]?.length ?? 0);
    return {
      ticker,
      tickerid: s.ticker,
      main_tickerid: s.ticker,
      prefix,
      root: ticker.replace(/\d!$/, ''),
      type: s.type,
      description: s.desc ?? sym,
      currency: s.currency,
      basecurrency: '',
      country: s.country ?? '',
      timezone: s.tz,
      session: `${s.session}:${s.days === 7 ? '1234567' : '23456'}`,
      volumetype: 'base',
      mincontract: 1,
      current_contract: s.contract ?? '',
      minmove: Math.round(s.tick * scale),
      pricescale: scale,
      mintick: s.tick,
      pointvalue: s.point,
    };
  }
}
