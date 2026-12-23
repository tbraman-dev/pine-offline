// Finds Pine that this runtime runs WRONG with no error, and rewrites it in the copy (same meaning on TradingView). The real script is never changed.
// Returns { code, notes: [what was rewritten], stop: [what cannot be fixed here] }
const mask = s =>
  s.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\/[^\n]*/g, m =>
    /^\/\//.test(m) ? ' '.repeat(m.length) : m[0] + '_'.repeat(m.length - 2) + m[0],
  ); // same length, no text or comments
const close = (m, i) => {
  let d = 0;
  for (; i < m.length; i++) {
    if ('([{'.includes(m[i])) d++;
    else if (')]}'.includes(m[i]) && !--d) return i;
  }
  return -1;
};
const split = (s, m) => {
  const out = [];
  let d = 0,
    a = 0;
  for (let i = 0; i <= m.length; i++) {
    if (i === m.length || (m[i] === ',' && !d)) {
      out.push(s.slice(a, i).trim());
      a = i + 1;
    } else if ('([{'.includes(m[i])) d++;
    else if (')]}'.includes(m[i])) d--;
  }
  return out;
};
const ind = l => l.match(/^ */)[0].length,
  NAMES = ['nz', 'fixnan', 'plot', 'fill', 'hline', 'alert', 'timestamp'];
export function patch(src) {
  const notes = [],
    stop = [];
  let code = src.replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  const lineOf = (s, i) => s.slice(0, i).split('\n').length;
  // 1. a variable with the name of a built-in function
  for (const n of NAMES) {
    const m = mask(code);
    if (!new RegExp(`^\\s*(?:(?:var|varip)\\s+)?(?:\\w+\\s+)?${n}\\s*(?::?=)(?!=)`, 'm').test(m)) continue;
    let out = '',
      a = 0;
    for (const x of m.matchAll(new RegExp(`(?<![\\w.])${n}(?!\\w|\\s*\\()`, 'g'))) {
      out += code.slice(a, x.index) + n + '_v';
      a = x.index + n.length;
    }
    code = out + code.slice(a);
    notes.push(`variable "${n}" renamed to "${n}_v" (it has the name of a built-in)`);
  }
  // 2. a lower timeframe request above the chart timeframe stops the script
  for (let i = 0; ;) {
    const m = mask(code),
      k = m.indexOf('request.security_lower_tf', i);
    if (k < 0) break;
    const p = m.indexOf('(', k),
      e = close(m, p);
    i = k + 10;
    if (e < 0) break;
    const own = /^\S/.test(m.slice(m.lastIndexOf('\n', k) + 1)); // on a line of its own it always runs: the runtime stops with the same error as TradingView
    if (!own && !/ignore_invalid_timeframe/.test(m.slice(p, e))) {
      code = code.slice(0, e) + ', ignore_invalid_timeframe=true' + code.slice(e);
      notes.push(
        `line ${lineOf(code, k)}: ignore_invalid_timeframe=true added. TradingView stops with an error if this line asks for a timeframe above the chart timeframe`,
      );
    }
  }
  // 3. one array from request.security on the chart timeframe comes back as na: ask for a tuple
  let L = code.split('\n'),
    M = mask(code).split('\n');
  L = L.map((l, i) => {
    const h = M[i].match(/^(\s*)(?:array<[^=]+>|\w+\[\])\s+(\w+)\s*=\s*request\.security\(/);
    if (!h) return l;
    const p = h[0].length - 1,
      e = close(M[i], p);
    if (e < 0) {
      notes.push(`line ${i + 1}: CHECK: request.security gives one array over more than one line; on the chart timeframe it can be na here`);
      return l;
    }
    const a = split(l.slice(p + 1, e), M[i].slice(p + 1, e));
    if (a.length < 3 || /^\w+\s*=[^=]/.test(a[2]) || a[2].startsWith('[')) return l;
    notes.push(`line ${i + 1}: array request changed to a tuple`);
    return `${h[1]}[${h[2]}, ${h[2]}_x] = request.security(${[a[0], a[1], `[${a[2]}, close]`, ...a.slice(3)].join(', ')})${l.slice(e + 1)}`;
  });
  // 4. var table t = cond ? table.new() : na  makes a new table on each bar
  L = L.flatMap((l, i) => {
    const h = l.match(/^var\s+table\s+(\w+)\s*=\s*(.+?)\s*\?\s*(table\.new\(.*\))\s*:\s*na\s*$/);
    if (!h) return [l];
    notes.push(`line ${i + 1}: table "${h[1]}" is now made on the first bar only`);
    return [`var table ${h[1]} = na`, `if barstate.isfirst and (${h[2]})`, `    ${h[1]} := ${h[3]}`];
  });
  // 5. a lower timeframe request inside an if / for block gives empty arrays: move it above the block
  for (let i = 0, id = 0; i < L.length; i++) {
    M = mask(L.join('\n')).split('\n');
    const h = M[i].match(/^( +)\[([\w ,]+)\]\s*=\s*request\.security_lower_tf\(/);
    if (!h) {
      if (/^ +.*request\.security_lower_tf\(/.test(M[i]) && !h && inBlock(i))
        stop.push(`line ${i + 1}: request.security_lower_tf inside a block gives empty arrays here. Move it above the block`);
      continue;
    }
    const b = inBlock(i);
    if (!b) continue;
    const e = close(M[i], h[0].length - 1),
      args = M[i].slice(h[0].length, e),
      set = new Set();
    for (let j = b.line; j < i; j++) for (const x of M[j].matchAll(/(\w+)\s*(?::?=)(?!=)/g)) set.add(x[1]);
    if (e < 0 || [...args.matchAll(/(?<![.\w])[A-Za-z_]\w*/g)].some(x => set.has(x[0]) && x[0] !== 'ignore_invalid_timeframe')) {
      stop.push(
        `line ${i + 1}: request.security_lower_tf inside a block gives empty arrays here, and it uses values made in that block. Move it above the block`,
      );
      continue;
    }
    const v = h[2].split(',').map(x => x.trim()),
      t = `_up${++id}`,
      pad = ' '.repeat(b.indent),
      call = L[i].slice(h[0].length - 'request.security_lower_tf('.length);
    L.splice(i, 1, ...v.map(x => `${h[1]}${x} = ${x}${t}`));
    L.splice(b.line, 0, `${pad}[${v.map(x => x + t).join(', ')}] = ${call}`);
    notes.push(`line ${i + 1}: lower timeframe request moved above the "${b.word}" block`);
  }
  function inBlock(i) {
    // outermost if / for / while / switch around line i, inside the same function
    let cur = ind(L[i]),
      hit = null;
    for (let j = i - 1; j >= 0 && cur > 0; j--) {
      if (!M[j].trim() || ind(M[j]) >= cur) continue;
      cur = ind(M[j]);
      if (/=>\s*$/.test(M[j])) break;
      const w = M[j].trim().match(/^(if|else|for|while|switch)\b/) ?? M[j].match(/=\s*(if|for|switch)\b/);
      if (w) hit = { line: j, indent: cur, word: w[1] };
    }
    if (hit?.word === 'else')
      for (let j = hit.line - 1; j >= 0; j--)
        if (M[j].trim() && ind(M[j]) === hit.indent && /^\s*if\b/.test(M[j])) {
          hit.line = j;
          break;
        }
    return hit;
  }
  code = L.join('\n');
  const m = mask(code);
  // 6. things that run, but not as on TradingView
  if (/request\.footprint/.test(m)) notes.push('request.footprint gives na here: the parts that use it are not tested');
  if (/ticker\.\w+\([^\n]*session\.regular/.test(m)) notes.push('CHECK: session.regular in ticker.*: the full session is served here');
  if (/ticker\.(heikinashi|renko|kagi|linebreak|pointfigure)/.test(m)) notes.push('CHECK: non-standard chart types are not built here');
  if (/backadjustment\.on/.test(m)) notes.push('CHECK: back-adjusted prices are not built here: the request gets the normal prices');
  const n = (m.match(/request\.(security|security_lower_tf|footprint|economic|seed|financial)\s*\(/g) ?? []).length,
    pl = (m.match(/(?<![\w.])(plot|plotshape|plotchar|plotarrow|plotbar|plotcandle|bgcolor|barcolor|hline|fill|alertcondition)\s*\(/g) ?? []).length;
  if (n > 40) notes.push(`CHECK: ${n} request calls in the text; TradingView allows 40`);
  if (pl > 64) notes.push(`CHECK: ${pl} plot calls in the text; TradingView allows 64`);
  return { code, notes, stop };
}
