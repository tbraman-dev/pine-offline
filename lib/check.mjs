// Offline compile check for Pine v6: reads the script, then checks names, scopes, arguments, types and qualifiers. No network.
// Rules: pine_v6.txt (functions), pine_v6_vars.txt (variables and constants). Tests: tests/compile_cases.txt.
// What it can not know (a function argument with no type, an imported library) has the type "?" and is not checked.
import { readFileSync } from 'node:fs';
const Q = ['const', 'input', 'simple', 'series'],
  read = f =>
    readFileSync(new URL(f, import.meta.url), 'utf8')
      .split(/\r?\n/)
      .filter(l => l && l[0] !== '#');
const splitTop = (s, sep) => {
  const out = [];
  let d = 0,
    cur = '';
  for (const c of s) {
    if ('<[('.includes(c)) d++;
    if ('>])'.includes(c)) d--;
    if (c === sep && !d) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};
const VARS = new Map(),
  FN = new Map(),
  METHODS = new Set();
for (const l of read('pine_v6_vars.txt')) {
  const [ty, names] = [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)],
    m = ty.match(/^(const|input|simple|series) (.+)$/);
  for (const n of names.trim().split(' ')) VARS.set(n, { q: m ? Q.indexOf(m[1]) : 3, t: m ? m[2] : ty });
}
for (const l of read('pine_v6.txt')) {
  const m = l.match(/^([\w.]+)(!?)(<[^>]+>)?\((.*)\) -> (~?)((?<=~)simple )?(const |input )?(.+)$/);
  if (!m) throw new Error('pine_v6.txt: ' + l);
  const args = splitTop(m[4], ',').map(s => {
    const x = s.match(/^(\?)?(?:(const|input|simple) )?(.+) (\w+)(\.\.\.)?$/);
    return { opt: !!x[1], q: x[2] ? Q.indexOf(x[2]) : 3, t: x[3], name: x[4], rest: !!x[5] };
  });
  const f = {
    name: m[1],
    global: !!m[2],
    gen: m[3] ? splitTop(m[3].slice(1, -1), ',') : null,
    args,
    rq: m[5] ? (m[6] ? 2 : 0) : m[7] ? Q.indexOf(m[7].trim()) : 3,
    max: !!m[5],
    ret: m[8],
  };
  if (!FN.has(f.name)) FN.set(f.name, []);
  FN.get(f.name).push(f);
  if (/^(array|matrix|map|line|label|box|table|linefill|polyline|footprint|volume_row|chart\.point)\./.test(f.name))
    METHODS.add(f.name.split('.').pop());
}
const BASIC = new Set([
    'int',
    'float',
    'bool',
    'string',
    'color',
    'line',
    'label',
    'box',
    'table',
    'linefill',
    'polyline',
    'chart.point',
    'footprint',
    'volume_row',
    'plot',
    'hline',
  ]),
  DRAW = new Set(['line', 'label', 'box', 'table', 'linefill', 'polyline']);
const RESERVED = new Set('catch class do ellipse in is polygon range return struct text throw try to by export import'.split(' ')),
  KEY = new Set('if else for while switch and or not true false var varip break continue'.split(' '));
class Bad extends Error {
  constructor(msg, tok) {
    super(msg);
    this.tok = tok;
  }
}

// ---------- text -> logical lines of tokens. A line whose indent is not a multiple of 4, or inside open brackets, continues the line before it.
function lex(src, err) {
  const lines = [];
  let cur = null,
    depth = [];
  src.split(/\r?\n/).forEach((s, n) => {
    s = s.trimEnd();
    const line = n + 1,
      ind = s.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length;
    let i = s.match(/^[ \t]*/)[0].length;
    const toks = [];
    if (i === s.length || s.startsWith('//', i)) return;
    while (i < s.length) {
      const c = s[i],
        at = { line, col: i + 1 };
      let m;
      if (c === ' ' || c === '\t') {
        i++;
        continue;
      }
      if (s.startsWith('//', i)) break;
      const rest = s.slice(i);
      if ((m = rest.match(/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/))) toks.push({ k: 'num', v: m[0], ...at });
      else if ((m = rest.match(/^[A-Za-z_]\w*/))) toks.push({ k: 'id', v: m[0], ...at });
      else if ((m = rest.match(/^#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})(?!\w)/))) toks.push({ k: 'color', v: m[0], ...at });
      else if (c === '"' || c === "'") {
        m = rest.match(c === '"' ? /^"(\\.|[^"\\])*"/ : /^'(\\.|[^'\\])*'/);
        if (!m) {
          err(at, `The text that starts with ${c} has no end on this line`);
          return;
        }
        toks.push({ k: 'str', v: m[0], ...at });
      } else if ((m = rest.match(/^(:=|\+=|-=|\*=|\/=|%=|==|!=|<=|>=|=>|[-+*\/%<>=?:,.()[\]])/))) {
        if ('(['.includes(m[0])) depth.push(m[0]);
        else if (')]'.includes(m[0]) && !depth.pop()) {
          err(at, `Extra closing "${m[0]}"`);
          return;
        }
        toks.push({ k: 'op', v: m[0], ...at });
      } else {
        err(at, `Unknown character "${c}"`);
        i++;
        continue;
      }
      i += m[0].length;
    }
    if (!toks.length) return;
    if (cur && (cur.open || ind % 4)) {
      cur.toks.push(...toks);
      cur.open = depth.length > 0;
      if (!depth.length) cur.joined = line;
      return;
    }
    cur = { level: ind / 4, toks, line, open: depth.length > 0 };
    if (ind % 4) err(toks[0], 'The indent must be a multiple of 4 spaces');
    lines.push(cur);
  });
  if (depth.length) err({ line: cur.line, col: 1 }, 'Missing closing bracket');
  return lines;
}

// ---------- logical lines -> tree
function parse(lines, err) {
  let li = 0,
    ti = 0,
    T = [];
  const peek = (o = 0) => T[ti + o],
    is = (v, o = 0) => {
      const t = T[ti + o];
      return !!t && t.v === v && t.k !== 'str';
    },
    at = () => T[ti] ?? { ...T.at(-1), v: 'end of line' };
  const bad = (m, t = at()) => {
      throw new Bad(m, t);
    },
    want = v => (is(v) ? T[ti++] : bad(`"${v}" is expected here, not "${at().v}"`)),
    take = v => is(v) && !!T[ti++],
    isId = (o = 0) => T[ti + o]?.k === 'id' && !KEY.has(T[ti + o].v);
  const name = () => {
    if (!isId()) bad(`A name is expected here, not "${at().v}"`);
    const t = T[ti++];
    if (RESERVED.has(t.v)) bad(`"${t.v}" cannot be used as a variable or function name`, t);
    return t;
  };
  function typeAt(o) {
    // a type at token o? -> [text, next o]
    if (!isId(o)) return null;
    let s = T[ti + o].v;
    o++;
    while (is('.', o) && isId(o + 1)) {
      s += '.' + T[ti + o + 1].v;
      o += 2;
    }
    if (is('<', o)) {
      const a = [];
      do {
        const r = typeAt(o + 1);
        if (!r) return null;
        a.push(r[0]);
        o = r[1];
      } while (is(',', o));
      if (!is('>', o)) return null;
      o++;
      s += `<${a.join(', ')}>`;
    }
    if (is('[', o) && is(']', o + 1)) {
      s = `array<${s}>`;
      o += 2;
    }
    return [s, o];
  }
  const closing = o => {
    let d = 0;
    for (; T[ti + o]; o++) {
      if (is('(', o) || is('[', o)) d++;
      if ((is(')', o) || is(']', o)) && !--d) return o;
    }
    return -1;
  };
  function block(level, head) {
    // the lines below a header, one level deeper
    const L = lines[li + 1];
    if (T[ti]) bad(`Nothing is expected here: "${at().v}"`);
    if (!L || L.level <= level) throw new Bad('The local block is missing (4 spaces deeper than its header)', head);
    if (L.level !== level + 1) throw new Bad('The indent of the local block must be 4 spaces deeper than its header', L.toks[0]);
    li++;
    return body(level + 1);
  }
  function body(level) {
    const out = [];
    while (li < lines.length && lines[li].level >= level) {
      const L = lines[li];
      T = L.toks;
      ti = 0;
      try {
        if (L.level > level) bad('This line is too deep: it does not belong to a local block');
        out.push(...row(level));
        li++;
      } catch (e) {
        if (!(e instanceof Bad)) throw e;
        err(e.tok, e.message);
        while (lines[++li]?.level > level);
        out.push({ k: 'broken' });
      }
    }
    li--;
    return out;
  }
  function row(level) {
    const out = [stmt(level)];
    while (T[ti]) {
      if (!take(',')) bad(`Syntax error at "${at().v}"`);
      if (!T[ti]) break;
      out.push(stmt(level));
    }
    return out;
  }
  function arm(level, head) {
    // after =>
    if (T[ti]) {
      const out = [stmt(level)];
      while (is(',') && T[ti + 1]) {
        ti++;
        out.push(stmt(level));
      }
      return out;
    }
    const keep = [T, ti],
      b = block(level, head);
    T = [];
    ti = 0;
    return b;
  }
  function params() {
    want('(');
    const out = [];
    while (!is(')')) {
      const tok = at();
      let q = null,
        ty = null;
      if (['const', 'simple', 'series', 'input'].includes(peek()?.v) && isId(1)) q = T[ti++].v;
      const r = typeAt(0);
      if (r && isId(r[1] - 0) && r[1] > 0) {
        ty = r[0];
        ti += r[1];
      }
      const n = name(),
        p = { name: n.v, tok: n, q, ty };
      if (take('=')) p.def = expr();
      out.push(p);
      if (!is(')')) want(',');
    }
    want(')');
    return out;
  }
  function stmt(level) {
    const tok = at();
    let exp = false;
    if (is('import') && !is('=', 1)) {
      const t = T.map(x => x.v),
        i = t.indexOf('as');
      if (!/^\w+\/\w+\/\d+$/.test(t.slice(1, i > 0 ? i : undefined).join(''))) bad('An import must be: import user/library/version');
      ti = T.length;
      return { k: 'import', tok, path: t.slice(1, i > 0 ? i : undefined).join(''), name: i > 0 ? t[i + 1] : t[3] };
    }
    if (is('export') && isId(1)) {
      ti++;
      exp = true;
    }
    if ((is('type') || is('enum')) && isId(1) && !T[ti + 2]) {
      const kind = T[ti++].v,
        n = name();
      if (level) bad('A type must be declared in the global scope', n);
      const L = lines[li + 1];
      if (!L || L.level !== 1) bad('The fields are missing', n);
      const fields = [];
      while (lines[li + 1]?.level >= 1) {
        T = lines[++li].toks;
        ti = 0;
        try {
          if (lines[li].level !== 1) bad('Wrong indent');
          if (kind === 'type') {
            take('varip');
            const r = typeAt(0);
            if (!r || !isId(r[1])) bad('A field needs a type and a name');
            ti += r[1];
            const f = { tok: at(), ty: r[0], name: name().v };
            if (take('=')) f.def = expr();
            fields.push(f);
          } else {
            const f = { tok: at(), name: name().v };
            if (take('=')) f.def = expr();
            fields.push(f);
          }
          if (T[ti]) bad(`Syntax error at "${at().v}"`);
        } catch (e) {
          if (!(e instanceof Bad)) throw e;
          err(e.tok, e.message);
        }
      }
      T = [];
      ti = 0;
      return { k: kind, tok, name: n.v, fields, exp };
    }
    const meth = is('method') && isId(1) && is('(', 2);
    if (meth) ti++;
    if (isId() && is('(', 1)) {
      const c = closing(1);
      if (c > 0 && is('=>', c + 1)) {
        if (level) bad('A function can be declared in the global scope only');
        const n = name(),
          ps = params(),
          h = want('=>');
        return { k: 'fn', tok: n, name: n.v, ps, meth, exp, body: arm(level, h) };
      }
    }
    if (is('break') || is('continue')) {
      ti++;
      return { k: 'jump', tok, v: tok.v };
    }
    if (is('[')) {
      const c = closing(0);
      if (c > 0 && is('=', c + 1)) {
        ti++;
        const names = [];
        while (!is(']')) {
          names.push(name());
          if (!is(']')) want(',');
        }
        ti += 2;
        return { k: 'tupdecl', tok, names, init: rhs(level) };
      }
    }
    const st = ti;
    let vr = null,
      q = null,
      ty = null;
    if (is('var') || is('varip')) vr = T[ti++].v;
    if (['const', 'simple', 'series', 'input'].includes(peek()?.v) && isId(1)) q = T[ti++].v;
    const r = typeAt(0);
    if (r && isId(r[1]) && !KEY.has(T[ti + r[1]]?.v)) {
      if (is('=', r[1] + 1)) {
        ty = r[0];
        ti += r[1];
      } else if (!T[ti + r[1] + 1] || is(',', r[1] + 1)) bad(`"${T[ti + r[1]].v}" needs a value: "= ..."`);
    }
    if (isId() && is('=', 1)) {
      const n = name();
      ti++;
      return { k: 'decl', tok: n, name: n.v, vr, q, ty, exp, init: rhs(level) };
    }
    if (vr || q) bad('A variable declaration is expected here');
    ti = st;
    if (['if', 'for', 'while', 'switch'].includes(peek()?.v)) return { k: 'expr', tok, e: rhs(level) };
    const e = expr();
    const op = peek()?.v;
    if (peek()?.k === 'op' && [':=', '+=', '-=', '*=', '/=', '%='].includes(op)) {
      if (e.k !== 'id' && e.k !== 'member') bad('This can not get a new value', e.tok);
      ti++;
      return { k: 'set', tok, to: e, op, init: rhs(level) };
    }
    if (is('=')) bad(`Syntax error at "="`);
    return { k: 'expr', tok, e };
  }
  function rhs(level) {
    const tok = at();
    if (take('if')) {
      const n = { k: 'if', tok, arms: [] };
      for (;;) {
        const c = expr();
        n.arms.push({ c, body: block(level, tok) });
        T = [];
        ti = 0;
        const L = lines[li + 1];
        if (L?.level === level && L.toks[0].v === 'else' && L.toks[0].k === 'id') {
          li++;
          T = L.toks;
          ti = 1;
          if (take('if')) continue;
          n.other = block(level, L.toks[0]);
          T = [];
          ti = 0;
        }
        return n;
      }
    }
    if (take('while')) {
      const c = expr(),
        b = block(level, tok);
      T = [];
      ti = 0;
      return { k: 'while', tok, c, body: b };
    }
    if (take('for')) {
      let n;
      if (is('[')) {
        ti++;
        const a = name();
        want(',');
        const b = name();
        want(']');
        want('in');
        n = { k: 'forin', tok, names: [a, b], of: expr() };
      } else {
        const v = name();
        if (take('in')) n = { k: 'forin', tok, names: [v], of: expr() };
        else {
          want('=');
          n = { k: 'for', tok, v, a: expr() };
          want('to');
          n.b = expr();
          if (take('by')) n.by = expr();
        }
      }
      n.body = block(level, tok);
      T = [];
      ti = 0;
      return n;
    }
    if (take('switch')) {
      const n = { k: 'switch', tok, arms: [] };
      if (T[ti]) n.subj = expr();
      if (T[ti]) bad(`Syntax error at "${at().v}"`);
      if (!(lines[li + 1]?.level === level + 1)) throw new Bad('The switch has no cases (4 spaces deeper)', tok);
      while (lines[li + 1]?.level >= level + 1) {
        T = lines[++li].toks;
        ti = 0;
        if (lines[li].level !== level + 1) bad('Wrong indent in the switch');
        const c = is('=>') ? null : expr(),
          h = want('=>');
        n.arms.push({ c, tok: h, body: arm(level + 1, h) });
        if (T[ti]) bad(`Syntax error at "${at().v}"`);
      }
      T = [];
      ti = 0;
      return n;
    }
    return expr();
  }
  const BIN = [['or'], ['and'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
  function expr() {
    const c = bin(0);
    if (!is('?')) return c;
    const tok = T[ti++],
      a = expr();
    want(':');
    return { k: 'cond', tok, c, a, b: expr() };
  }
  function bin(p) {
    if (p === BIN.length) return unary();
    let l = bin(p + 1);
    while (peek() && peek().k !== 'str' && BIN[p].includes(peek().v)) {
      const tok = T[ti++];
      l = { k: 'bin', tok, op: tok.v, l, r: bin(p + 1) };
    }
    return l;
  }
  function unary() {
    if (is('-') || is('+') || is('not')) {
      const tok = T[ti++];
      if (tok.v !== 'not' && (is('-') || is('+'))) bad(`Syntax error at "${at().v}"`);
      return { k: 'un', tok, op: tok.v, e: unary() };
    }
    return post();
  }
  function args() {
    want('(');
    const out = [];
    while (!is(')')) {
      const tok = at(),
        n =
          isId() && is('=', 1)
            ? T[ti++].v
            : peek()?.k === 'id' && is('=', 1)
              ? bad(`"${at().v}" cannot be used as a variable or function name`)
              : null;
      if (n) ti++;
      else if (out.at(-1)?.n) bad('An argument without its name cannot come after an argument with a name');
      out.push({ n, tok, e: expr() });
      if (!is(')')) {
        want(',');
        if (is(')')) bad('Syntax error at ")": an argument is missing after the comma');
      }
    }
    want(')');
    return out;
  }
  function post() {
    const t = at();
    let e;
    if (t.k === 'num') {
      ti++;
      e = { k: 'num', tok: t, int: /^\d+$/.test(t.v) };
    } else if (t.k === 'str') {
      ti++;
      e = { k: 'str', tok: t };
    } else if (t.k === 'color') {
      ti++;
      e = { k: 'color', tok: t };
    } else if (is('true') || is('false')) {
      ti++;
      e = { k: 'bool', tok: t };
    } else if (take('(')) {
      e = { k: 'paren', tok: t, e: expr() };
      want(')');
    } else if (take('[')) {
      e = { k: 'tuple', tok: t, items: [] };
      while (!is(']')) {
        e.items.push(expr());
        if (!is(']')) want(',');
      }
      want(']');
      return e;
    } else if (isId()) {
      ti++;
      e = { k: 'id', tok: t, name: t.v };
    } else bad(`Syntax error at "${t.v}"`);
    for (;;) {
      if (is('.') && e.k !== 'num') {
        ti++;
        const n = T[ti++];
        if (n?.k !== 'id') bad('A name is expected after "."', n ?? t);
        e = { k: 'member', tok: t, obj: e, name: n.v, ntok: n };
      } else if (is('<') && e.k === 'member' && e.name === 'new') {
        const s = ti;
        let a = [],
          o = 0,
          r;
        do {
          r = typeAt(o + 1);
          if (!r) break;
          a.push(r[0]);
          o = r[1];
        } while (is(',', o));
        if (!r || !is('>', o) || !is('(', o + 1)) {
          ti = s;
          return e;
        }
        ti += o + 1;
        e = { k: 'call', tok: t, fn: e, targs: a, args: args() };
      } else if (is('(') && (e.k === 'id' || e.k === 'member')) e = { k: 'call', tok: t, fn: e, args: args() };
      else if (is('[')) {
        ti++;
        const i = expr();
        want(']');
        e = { k: 'hist', tok: t, e, i };
        if (is('[')) bad('Only one "[ ]" is possible after a value. Put the first part in ( )');
        if (is('.')) bad('After "[ ]" no "." is possible. Write (x[1]).field');
        return e;
      } else return e;
    }
  }
  const out = [];
  while (li < lines.length) {
    out.push(...body(0));
    li++;
  }
  return out;
}

// ---------- checks
const ANY = { q: 3, t: '?' },
  elem = t => splitTop(t.slice(t.indexOf('<') + 1, -1), ','),
  coll = t => /^(array|matrix|map)</.exec(t)?.[1],
  isNum = t => t === 'int' || t === 'float',
  show = x => (x.tup ? 'tuple' : (BASIC.has(x.t) || x.t === 'na' ? Q[x.q] + ' ' : '') + x.t);
function analyse(tree, report) {
  const types = new Map(),
    enums = new Map(),
    imports = new Set(),
    known = new Set(tree.filter(n => n.k === 'type' || n.k === 'enum').map(n => n.name));
  let errs = [],
    changed = true;
  const err = (tok, m) => {
      errs.push({ line: tok.line, col: tok.col, msg: m });
    },
    info = { decl: null, out: false };
  const okType = t => {
    const c = coll(t);
    if (c) return elem(t).every(okType);
    return BASIC.has(t) || known.has(t) || imports.has(t.split('.')[0]) || /^(float|int|bool|string|color)$/.test(t);
  };
  const pass = () => {
    errs = [];
    changed = false;
    types.clear();
    enums.clear();
    const paths = new Set();
    const fns = new Map(),
      methods = new Map(),
      G = { vars: new Map(), up: null, kind: 'global' };
    let S = G,
      fn = null,
      cq = 0,
      loop = 0;
    const find = n => {
        for (let s = S; s; s = s.up) if (s.vars.has(n)) return s.vars.get(n);
      },
      local = () => S !== G,
      inScope = (kind, f) => {
        const o = S;
        S = { vars: new Map(), up: o, kind };
        try {
          return f();
        } finally {
          S = o;
        }
      };
    const def = (tok, v) => {
      if (S.vars.has(tok.v) && tok.v !== '_') err(tok, `"${tok.v}" is already defined`);
      v.local = local();
      v.fn = fn;
      S.vars.set(tok.v, v);
    };
    // can a value of type a go where type p is expected?
    const fits = (a, p, b = {}) => {
      if (a.t === '?' || p === '?') return true;
      if (a.tup) return false;
      const t = a.t;
      for (const u of splitTop(p, '|')) {
        if (u === 'T' || u === 'K' || u === 'V') {
          if (t === 'void') continue;
          if (b[u] == null) {
            b[u] = t === 'na' ? null : t;
            return true;
          }
          if (t === 'na' || fits(a, b[u])) return true;
          continue;
        }
        if (u === 'ENUM') {
          if (enums.has(t)) {
            b.ENUM ??= t;
            if (b.ENUM === t) return true;
          }
          continue;
        }
        if (u === 'num') {
          if (isNum(t)) {
            b.nums = Math.max(b.nums ?? 0, t === 'float' ? 2 : 1);
            return true;
          }
          if (t === 'na') return true;
          continue;
        }
        if (u === t) return true;
        if (u === 'float' && t === 'int') return true;
        if (t === 'na' && u !== 'bool') return true;
        if (/_display$/.test(u) && /_display$/.test(t)) return true;
        const c = coll(u);
        if (c && c === coll(t)) {
          const x = elem(u),
            y = elem(t);
          if (
            x.every(
              (e, i) =>
                y[i] === '?' ||
                /^[TKV]$/.test(e) ||
                splitTop(e, '|').some(w =>
                  w === 'num' ? isNum(y[i]) : w === y[i] || (w === 'ENUM' && enums.has(y[i])) || (isNum(w) && isNum(y[i])),
                ),
            )
          ) {
            x.forEach((e, i) => {
              if (/^[TKV]$/.test(e)) b[e] ??= y[i];
              if (/num/.test(e) && isNum(y[i])) b.nums = Math.max(b.nums ?? 0, y[i] === 'float' ? 2 : 1);
            });
            return true;
          }
        }
      }
      return false;
    };
    const soft = (...xs) => xs.flatMap(x => x.soft ?? []),
      qOk = (a, q) =>
        a.q <= q ||
        a.t === 'na' ||
        a.t === '?' ||
        (q === 2 && a.soft?.length
          ? (a.soft.forEach(p => {
              if (q < (p.need ?? 3)) {
                p.need = q;
                changed = true;
              }
            }),
            true)
          : false);
    const desc = n =>
      n.k === 'str' || n.k === 'num'
        ? n.tok.v
        : n.k === 'id'
          ? n.name
          : n.k === 'member'
            ? (dotted(n) ?? n.name)
            : n.k === 'call'
              ? `${dotted(n.fn) ?? n.fn.name}(...)`
              : 'expression';
    const opErr = (tok, op, n, x, w) => err(tok, `"${op}" cannot use ${desc(n)}: it is "${show(x)}", but ${w} is expected`);
    const merge = (list, m) => {
      // one type for all branches; null = not possible
      let t = null;
      for (const x of list) {
        if (x.t === '?') {
          t = '?';
          break;
        }
        if (x.tup) {
          if (t && !t.tup) return null;
          if (t && t.tup.length !== x.tup.length) return null;
          t = t ? { tup: t.tup.map((y, i) => merge([y, x.tup[i]])) } : { tup: x.tup };
          if (t.tup.includes(null)) return null;
          continue;
        }
        if (t?.tup) return null;
        if (t == null || t === 'na') {
          if (t === 'na' && x.t === 'bool') return null;
          t = x.t;
        } else if (x.t === t) continue;
        else if (x.t === 'na') {
          if (t === 'bool') return null;
        } else if (isNum(t) && isNum(x.t)) t = 'float';
        else if (/_display$/.test(t) && /_display$/.test(x.t)) t = 'plot_display';
        else return null;
      }
      const q = Math.max(0, ...list.map(x => x.q));
      if (t === '?') return ANY;
      if (t?.tup) return { q, t: 'tuple', tup: t.tup };
      return { q, t: t ?? 'void', soft: soft(...list) };
    };
    const dotted = n => (n.k === 'id' ? n.name : n.k === 'member' ? (d => d && `${d}.${n.name}`)(dotted(n.obj)) : null),
      root = n => (n.k === 'member' ? root(n.obj) : n);
    const declared = (ty, tok) => {
      if (!okType(ty)) {
        err(tok, `"${ty}" is not a valid type`);
        return '?';
      }
      const c = coll(ty);
      if (c && elem(ty).some(coll)) err(tok, 'A collection cannot hold another collection. Use a type with that collection as a field');
      return ty;
    };
    function field(o, n, tok) {
      if (o.t === '?' || o.t === 'na') return ANY;
      if (o.t === 'chart.point') {
        const f = { index: 'int', time: 'int', price: 'float' }[n];
        if (f) return { q: 3, t: f, field: true };
      }
      const ty = types.get(o.t);
      if (o.t.includes('.') && imports.has(o.t.split('.')[0])) return ANY;
      const f = ty?.fields.find(f => f.name === n);
      if (!f) {
        err(tok, `Object has no field ${n}`);
        return ANY;
      }
      return { q: 3, t: f.ty, field: true };
    }
    function call(n) {
      const d = dotted(n.fn),
        vals = n.args.map(a => ({ ...a, x: ev(a.e, true) }));
      if (d) {
        if (n.fn.k === 'id' && fns.has(d)) return pick(n, d, fns.get(d).map(sigOf), vals);
        if (FN.has(d)) {
          if (!(n.fn.k === 'member' && find(root(n.fn).name) && !VARS.has(d) && methodNs(find(root(n.fn).name).t) && !FN.has(d)))
            return pick(n, d, FN.get(d), vals);
        }
        const r = root(n.fn).name;
        if (imports.has(r) && !find(r)) return ANY;
        if (n.fn.k === 'member' && n.fn.name === 'new' && types.has(dotted(n.fn.obj))) {
          const t = types.get(dotted(n.fn.obj));
          return pick(n, d, [{ name: d, args: t.fields.map(f => ({ opt: true, q: 3, t: f.ty, name: f.name })), rq: 3, ret: t.name }], vals);
        }
        if (n.fn.k === 'member' && n.fn.name === 'copy' && types.has(dotted(n.fn.obj))) return { q: 3, t: dotted(n.fn.obj) };
        if (n.fn.k === 'id' || (!find(r) && !VARS.has(dotted(n.fn.obj)) && !VARS.has(r) && !enums.has(r))) {
          err(n.tok, `Could not find function "${d}"`);
          return ANY;
        }
      }
      if (n.fn.k !== 'member') {
        err(n.tok, 'This can not be called');
        return ANY;
      }
      const o = ev(n.fn.obj),
        m = n.fn.name,
        self = { x: o, e: n.fn.obj, tok: n.tok };
      if (o.tup) {
        err(n.tok, 'A tuple has no methods');
        return ANY;
      }
      if (o.t === '?' || o.t === 'na') {
        if (!METHODS.has(m) && !methods.has(m) && m !== 'copy' && o.known !== false && !imports.size) err(n.tok, `Could not find method "${m}"`);
        return ANY;
      }
      const us = (methods.get(m) ?? []).filter(f => fits(o, f.ps[0].t)).map(sigOf);
      const ns = methodNs(o.t),
        own = ns && FN.get(`${ns}.${m}`)?.[0].args.length ? FN.get(`${ns}.${m}`).filter(f => fits(o, f.args[0]?.t ?? 'void')) : null;
      if (us.length || own) return pick(n, own ? `${ns}.${m}` : m, [...us, ...(own ?? [])], [self, ...vals]);
      if (types.has(o.t) && m === 'copy') return { q: 3, t: o.t };
      if (imports.size && !BASIC.has(o.t)) return ANY;
      err(n.tok, `Could not find method "${m}" for a value of type "${o.t}"`);
      return ANY;
    }
    const methodNs = t => coll(t) ?? (DRAW.has(t) || ['footprint', 'volume_row', 'chart.point'].includes(t) ? t : null),
      sigOf = f => ({
        name: f.name,
        user: f,
        args: f.ps.map(p => ({ opt: !!p.def, q: p.qn ?? p.need ?? 3, t: p.t, name: p.name })),
        rq: 3,
        ret: null,
      });
    function pick(n, name, sigs, vals) {
      if (!sigs.length) {
        err(n.tok, `"${name}" cannot be used with this type`);
        return ANY;
      }
      if (sigs[0].global && local()) err(n.tok, `Cannot use "${name}" in local scope`);
      if (/^(plot|hline|bgcolor|barcolor|fill|alert|log\.|strategy\.(entry|order)|(label|line|box|table|polyline|linefill)\.new)/.test(name))
        info.out = true;
      if (/^(indicator|strategy|library)$/.test(name)) info.decl = name;
      let best;
      for (const s of sigs) {
        const r = bind(n, name, s, vals);
        if (!r.e.length) {
          best = r;
          break;
        }
        if (!best || r.w < best.w) best = r;
      }
      for (const [t, m] of best.e) err(t, m);
      if (best.e.length) return ANY;
      if (
        name === 'strategy.exit' &&
        !best.got.some(a => ['profit', 'limit', 'loss', 'stop', 'trail_offset', 'trail_points', 'trail_price'].includes(a))
      )
        err(n.tok, 'strategy.exit needs profit, limit, loss, stop or a trailing stop');
      return best.ret();
    }
    function bind(n, name, s, vals) {
      const e = [],
        b = {},
        got = [];
      let w = 0,
        pos = 0,
        q = 0;
      const softs = [];
      if (s.gen) {
        if (!n.targs) {
          e.push([n.tok, `"${name}()" requires a type, like ${name}<float>()`]);
          w += 9;
        } else
          n.targs.forEach((t, i) => {
            declared(t, n.tok);
            if (coll(t)) e.push([n.tok, 'A collection cannot hold another collection. Use a type with that collection as a field']);
            b[s.gen[i]] = t;
          });
      }
      const last = s.args.at(-1),
        used = new Set();
      for (const v of vals) {
        let p;
        if (v.n) {
          p = s.args.find(a => a.name === v.n);
          if (last?.rest) {
            e.push([v.tok, `"${name}" takes a list of values, so its arguments cannot have names`]);
            w += 5;
            continue;
          }
          if (!p) {
            e.push([v.tok, `The "${name}" function does not have an argument with the name "${v.n}"`]);
            w += 5;
            continue;
          }
          if (used.has(p)) {
            e.push([v.tok, `Two or more values for the argument "${v.n}"`]);
            w += 5;
            continue;
          }
        } else {
          p = s.args[pos++] ?? (last?.rest ? last : null);
          if (!p) {
            e.push([v.tok, `Too many arguments for "${name}": ${vals.length}, expected at most ${s.args.length}`]);
            w += 5;
            break;
          }
        }
        used.add(p);
        got.push(p.name);
        const x = v.x;
        if (x.t !== '?') q = Math.max(q, x.t === 'na' ? 0 : x.q);
        if (x.soft) softs.push(...x.soft);
        if (x.t === 'na' && (s.user ? p.t === '?' : p.q === 0 && /^(input\.|indicator$|strategy$|library$)/.test(name))) {
          e.push([
            v.tok,
            s.user
              ? `"na" cannot go into the argument "${p.name}" of ${name}, because that argument has no type`
              : `"${p.name}" of ${name}() cannot be "na"`,
          ]);
          w += 2;
          continue;
        }
        if (p.t[0] === '[') {
          if (v.e.k !== 'tuple') {
            e.push([v.tok, `"${p.name}" of ${name} needs a list: [a, b]`]);
            w += 2;
          } else
            for (const y of x.tup)
              if (!fits(y, p.t.slice(1, -1), b) || !qOk(y, p.q)) {
                e.push([v.tok, `A value of "${p.name}" in ${name} is "${show(y)}"`]);
                w += 2;
              }
          continue;
        }
        if (p.rest && /^(str\.format|log\.)/.test(s.name)) {
          if (!fits(x, 'num|bool|string|ENUM|array<num|bool|string|ENUM>|matrix<num|bool|string>')) {
            e.push([v.tok, `"${name}" cannot print this value`]);
            w += 2;
          }
          continue;
        }
        if (p.rest && s.name === 'array.from' && b.T && isNum(b.T) && isNum(x.t)) {
          if (x.t === 'float') b.T = 'float';
          continue;
        }
        if (x.tup && /^T$/.test(p.t) && /^request\./.test(name)) {
          b.T = x;
          continue;
        }
        const ok = fits(x, p.t, b) && !(x.t === 'bool' && /^(na|fixnan)$/.test(name));
        if (!ok || !qOk(x, p.q)) {
          e.push([
            v.tok,
            `"${name}": the argument "${p.name}" is "${show(x)}" (${desc(v.e)}), but "${Q[p.q]} ${p.t === 'T' || p.t === 'V' || p.t === 'K' ? (b[p.t] ?? p.t) : p.t}" is expected`,
          ]);
          w += ok ? 1 : 2;
        }
      }
      for (const p of s.args)
        if (!p.opt && !used.has(p)) {
          e.push([n.tok, `No value for the argument "${p.name}" in ${name}()`]);
          w += 3;
        }
      const ret = () => {
        if (s.user) {
          const r = s.user.ret ?? ANY;
          return !s.user.loose ? r : r.tup ? { ...r, tup: r.tup.map(() => ANY) } : ANY;
        }
        const sub = t =>
          t
            .replace(/\b[TKV]\b/g, k => b[k] ?? (b[k] === null ? 'na' : '?'))
            .replace('ENUM', b.ENUM ?? '?')
            .replace(/\bnum\b/g, b.nums === 1 ? 'int' : 'float');
        if (s.ret[0] === '[') return { q: 3, t: 'tuple', tup: elem('<' + s.ret.slice(1, -1) + '>').map(t => ({ q: 3, t })) };
        if (b.T?.tup) return { q: 3, t: 'tuple', tup: b.T.tup.map(x => ({ q: 3, t: s.ret === 'T' ? x.t : `array<${x.t}>` })) };
        const t = sub(s.ret);
        return { q: s.max ? Math.max(s.rq, q) : s.rq, t: t === 'na' ? '?' : t, soft: s.max ? softs : undefined };
      };
      return { e, w, ret, got };
    }
    function ev(n, inCall) {
      switch (n.k) {
        case 'num':
          return { q: 0, t: n.int ? 'int' : 'float' };
        case 'str':
          return { q: 0, t: 'string' };
        case 'color':
          return { q: 0, t: 'color' };
        case 'bool':
          return { q: 0, t: 'bool' };
        case 'paren': {
          const x = ev(n.e);
          return { ...x, field: false };
        }
        case 'tuple':
          return { q: 3, t: 'tuple', tup: n.items.map(i => ev(i)) };
        case 'id': {
          const v = find(n.name);
          if (v) return { q: v.q, t: v.t, tup: v.tup, soft: v.soft };
          if (n.name === 'na') return { q: 2, t: 'na' };
          const b = VARS.get(n.name);
          if (b) return b;
          if (imports.has(n.name) || known.has(n.name)) return ANY;
          err(n.tok, `Undeclared identifier "${n.name}"`);
          return ANY;
        }
        case 'member': {
          const d = dotted(n);
          if (d && VARS.has(d)) return VARS.get(d);
          const r = root(n);
          if (d && !find(r.name)) {
            if (imports.has(r.name)) return ANY;
            if (enums.has(r.name) && n.obj === r) {
              if (!enums.get(r.name).has(n.name)) err(n.tok, `"${r.name}" has no field ${n.name}`);
              return { q: 0, t: r.name };
            }
            if (types.has(r.name)) {
              err(n.tok, `"${r.name}" is a type, not an object. Use ${r.name}.new()`);
              return ANY;
            }
            let p = n.obj;
            while (p && !VARS.has(dotted(p))) p = p.obj;
            if (!p) {
              err(n.tok, `Undeclared identifier "${d}"`);
              return ANY;
            }
          }
          return field(ev(n.obj), n.name, n.ntok);
        }
        case 'hist': {
          const x = ev(n.e),
            i = ev(n.i);
          if (x.field) err(n.tok, 'The history of a field is not possible. Write (object[1]).field');
          if (i.t !== '?' && !isNum(i.t) && i.t !== 'na') opErr(n.i.tok, '[ ]', n.i, i, 'a number');
          if (x.tup) return ANY;
          return { q: 3, t: x.t };
        }
        case 'un': {
          const x = ev(n.e);
          if (x.t === '?') return ANY;
          if (n.op === 'not') {
            if (x.t !== 'bool') opErr(n.tok, 'not', n.e, x, 'a bool');
            return { q: x.q, t: 'bool', soft: x.soft };
          }
          if (!isNum(x.t) && x.t !== 'na') {
            opErr(n.tok, n.op, n.e, x, 'a number');
            return ANY;
          }
          return { ...x, field: false };
        }
        case 'bin':
          return bin(n.op, n.tok, n.l, ev(n.l), n.r, ev(n.r));
        case 'cond': {
          const c = ev(n.c),
            a = ev(n.a),
            b = ev(n.b);
          if (c.t !== '?' && c.t !== 'bool') opErr(n.tok, '? :', n.c, c, 'a bool');
          if (a.tup || b.tup) {
            err(n.tok, 'The "? :" operator cannot give a tuple. Use if or switch');
            return ANY;
          }
          const m = merge([a, b]);
          if (!m) {
            err(n.tok, `The two results of "? :" do not fit together: "${show(a)}" and "${show(b)}"`);
            return ANY;
          }
          if (a.t === 'na' && b.t === 'na') m.t = 'int';
          return { ...m, q: Math.max(m.q, c.t === '?' ? 3 : c.q), soft: soft(a, b, c) };
        }
        case 'call':
          return call(n);
        default:
          return flow(n, true);
      }
    }
    function bin(op, tok, ln, l, rn, r) {
      const q = Math.max(l.t === 'na' ? 0 : l.q, r.t === 'na' ? 0 : r.q),
        s = soft(l, r),
        out = t => ({ q, t, soft: s });
      if (op === 'and' || op === 'or') {
        for (const [x, n] of [
          [l, ln],
          [r, rn],
        ])
          if (x.t !== '?' && x.t !== 'bool') opErr(tok, op, n, x, 'a bool');
        return l.t === '?' || r.t === '?' ? { q: 3, t: 'bool', soft: s } : out('bool');
      }
      if (op === '==' || op === '!=') {
        if (l.t === 'na' || r.t === 'na') {
          err(tok, 'A value cannot be compared with "na". Use na(x)');
          return out('bool');
        }
        if (l.t !== '?' && r.t !== '?') {
          const same = (isNum(l.t) && isNum(r.t)) || (l.t === r.t && !l.tup && !types.has(l.t) && !coll(l.t));
          if (!same) err(tok, `"${op}" cannot compare "${show(l)}" with "${show(r)}"`);
        }
        return l.t === '?' || r.t === '?' ? { q: 3, t: 'bool', soft: s } : out('bool');
      }
      const cmp = ['<', '>', '<=', '>='].includes(op);
      if (l.t === '?' || r.t === '?') {
        for (const [x, n] of [
          [l, ln],
          [r, rn],
        ])
          if (x.t !== '?' && !(isNum(x.t) || x.t === 'na' || (op === '+' && x.t === 'string') || (!cmp && /_display$|text_format/.test(x.t))))
            opErr(tok, op, n, x, 'a number');
        return cmp ? { q: 3, t: 'bool' } : ANY;
      }
      if (op === '+' && (l.t === 'string' || r.t === 'string') && [l.t, r.t].every(t => t === 'string' || t === 'na')) return out('string');
      if ((op === '+' || op === '-') && /_display$/.test(l.t) && /_display$/.test(r.t)) return out('plot_display');
      if (op === '+' && l.t === 'text_format' && r.t === l.t) return out(l.t);
      let bad = false;
      const str = op === '+' && l.t === 'string';
      for (const [x, n] of [
        [l, ln],
        [r, rn],
      ])
        if (str ? x.t !== 'string' : !isNum(x.t) && x.t !== 'na') {
          opErr(tok, op, n, x, str ? 'a string' : 'a number');
          bad = true;
        }
      if (bad) return cmp ? out('bool') : ANY;
      return out(cmp ? 'bool' : l.t === 'float' || r.t === 'float' ? 'float' : 'int');
    }
    function flow(n, used) {
      // if, switch, for, while: the result is the last line of the block
      const run = (b, q) => {
          const o = cq;
          cq = Math.max(cq, q);
          try {
            return inScope('block', () => body(b, used));
          } finally {
            cq = o;
          }
        },
        cond = (c, what) => {
          const x = ev(c);
          if (x.t !== '?' && x.t !== 'bool') err(c.tok, `The condition of "${what}" must be a bool, not "${show(x)}"`);
          return x.t === '?' ? { ...x, q: 3 } : x;
        };
      if (n.k === 'if' || n.k === 'switch') {
        let q = 0,
          subj = n.subj && ev(n.subj);
        if (subj) q = subj.q;
        const r = [],
          sf = [];
        for (const a of n.arms) {
          if (a.c) {
            if (n.k === 'switch' && n.subj) {
              const x = bin('==', a.c.tok, n.subj, subj, a.c, ev(a.c));
              q = Math.max(q, x.q);
              sf.push(...soft(x));
            } else {
              const x = cond(a.c, 'if');
              q = Math.max(q, x.q);
              sf.push(...soft(x));
            }
          }
          r.push(run(a.body, q));
        }
        if (n.other) r.push(run(n.other, q));
        if (!used) return { q: 3, t: 'void' };
        const m = merge(r);
        if (!m) {
          err(n.tok, `The branches of this "${n.k}" give different types: ${[...new Set(r.map(show))].join('; ')}`);
          return ANY;
        }
        return { ...m, q: Math.max(m.q, q), soft: [...(m.soft ?? []), ...sf] };
      }
      loop++;
      try {
        if (n.k === 'while') {
          cond(n.c, 'while');
          const x = run(n.body, 0);
          return { ...x, q: 3 };
        }
        if (n.k === 'for') {
          const a = ev(n.a),
            b = ev(n.b),
            c = n.by && ev(n.by);
          for (const [x, w, e] of [
            [a, 'start', n.a],
            [b, 'end', n.b],
            [c, 'step', n.by],
          ])
            if (x && x.t !== '?' && !isNum(x.t) && x.t !== 'na') err(e.tok, `The ${w} value of the "for" loop must be a number`);
          return inScope('block', () => {
            def(n.v, { q: 3, t: a.t === 'float' ? 'float' : 'int', fixed: 'loop' });
            return { ...run(n.body, 3), q: 3 };
          });
        }
        const o = ev(n.of),
          c = coll(o.t),
          two = n.names.length === 2;
        let t = ['?', '?'];
        if (o.t !== '?') {
          if (!c || (c === 'map' && !two))
            err(n.of.tok, c ? 'A map needs "for [key, value] in"' : `"for ... in" needs an array, matrix or map, not "${show(o)}"`);
          else {
            const e = elem(o.t);
            t = c === 'map' ? e : ['int', c === 'matrix' ? `array<${e[0]}>` : e[0]];
          }
        }
        return inScope('block', () => {
          if (two) {
            def(n.names[0], { q: 3, t: t[0], fixed: 'loop' });
            def(n.names[1], { q: 3, t: t[1], fixed: 'loop' });
          } else def(n.names[0], { q: 3, t: t[1], fixed: 'loop' });
          return { ...run(n.body, 3), q: 3 };
        });
      } finally {
        loop--;
      }
    }
    function body(list, used) {
      let r = { q: 0, t: 'void' };
      list.forEach((n, i) => {
        r = st(n, i === list.length - 1, used) ?? { q: 0, t: 'void' };
      });
      return r;
    }
    const assignable = (x, t) => x.t === '?' || t === '?' || (coll(t) ? x.t === t || x.t === 'na' || elem(x.t).includes('?') : fits(x, t));
    function st(n, last, used) {
      switch (n.k) {
        case 'broken':
          return ANY;
        case 'import':
          if (paths.has(n.path)) err(n.tok, 'Cannot import a library more than once');
          paths.add(n.path);
          imports.add(n.name);
          return;
        case 'enum':
          if (enums.has(n.name) || types.has(n.name)) err(n.tok, `"${n.name}" is already defined`);
          {
            const u = new Set();
            for (const f of n.fields) {
              if (u.has(f.name)) err(f.tok, `Duplicated field "${f.name}"`);
              u.add(f.name);
            }
            enums.set(n.name, u);
          }
          return;
        case 'type': {
          if (enums.has(n.name) || types.has(n.name)) err(n.tok, `"${n.name}" is already defined`);
          const seen = new Set(),
            t = { name: n.name, fields: n.fields.map(f => ({ name: f.name, ty: f.ty })) };
          types.set(n.name, t);
          n.fields.forEach((f, i) => {
            if (seen.has(f.name)) err(f.tok, `Duplicated field "${f.name}"`);
            seen.add(f.name);
            t.fields[i].ty = declared(f.ty, f.tok);
            if (f.def) {
              const lit = f.def.k === 'un' ? f.def.e : f.def;
              if (!['num', 'str', 'color', 'bool', 'id', 'member'].includes(lit.k))
                err(f.tok, 'The default value of a field must be one plain value or a built-in variable');
              else {
                const x = ev(f.def);
                if (x.t === 'na' && f.ty === 'bool') err(f.tok, 'The default value of a bool field cannot be "na"');
                else if (!assignable(x, t.fields[i].ty)) err(f.tok, `The field "${f.name}" is "${f.ty}", but its value is "${show(x)}"`);
              }
            }
          });
          return;
        }
        case 'fn':
          return func(n);
        case 'jump':
          if (!loop) err(n.tok, `"${n.v}" is only allowed inside loops`);
          return ANY;
        case 'decl': {
          if (n.init.k === 'tuple') {
            err(n.tok, `A tuple cannot be assigned to the variable "${n.name}"`);
            def(n.tok, { ...ANY });
            return ANY;
          }
          const x = ev(n.init);
          let t = x.t,
            q = x.q;
          if (x.tup) {
            err(n.tok, `A tuple cannot be assigned to the variable "${n.name}"`);
            t = '?';
          } else if (t === 'void') {
            err(n.tok, 'This call gives no value, so it cannot be assigned to a variable');
            t = '?';
          }
          if (n.q === 'input') err(n.tok, '"input" is not a valid type qualifier');
          if (n.ty) {
            const ty = declared(n.ty, n.tok);
            if (!assignable(x, ty)) err(n.tok, `The variable "${n.name}" is "${ty}", but its value is "${show(x)}"`);
            t = ty;
          } else if (t === 'na') {
            err(n.tok, `"${n.name} = na" needs a type, like: float ${n.name} = na`);
            t = '?';
          }
          if (n.q && n.q !== 'input') {
            const k = Q.indexOf(n.q);
            if (x.t !== '?' && x.t !== 'na' && !qOk(x, k)) err(n.tok, `The variable "${n.name}" is "${n.q}", but its value is "${show(x)}"`);
            q = k;
          }
          const v = { t, q: x.t === '?' && !n.ty ? 3 : q, soft: x.soft, node: n, fixed: n.q === 'const' ? 'const' : null };
          def(n.tok, v);
          return { ...v, q: v.q };
        }
        case 'tupdecl': {
          if (n.init.k === 'tuple')
            err(n.tok, 'A list cannot be assigned to a tuple. The right side must be a function, if, switch or loop that gives a tuple');
          const x = ev(n.init);
          let l = x.tup;
          if (!l && x.t !== '?') {
            err(n.tok, 'The right side does not give a tuple');
          }
          if (l && l.length !== n.names.length) {
            err(n.tok, `The tuple has ${l.length} values, but the left side has ${n.names.length}`);
            l = null;
          }
          n.names.forEach((t, i) => def(t, l ? { t: l[i].t, q: l[i].q, node: t } : { ...ANY, node: t }));
          return x;
        }
        case 'set':
          return set(n);
        case 'expr': {
          const e = n.e;
          if (['if', 'switch', 'for', 'while', 'forin'].includes(e.k)) return flow(e, last && used);
          if (!local() && e.k !== 'call') err(n.tok, 'This line does nothing: it is not a valid statement');
          return ev(e);
        }
      }
    }
    function set(n) {
      let x = ev(n.init);
      if (x.tup) {
        err(n.tok, 'A tuple cannot be assigned here');
        x = ANY;
      }
      if (x.t === 'void') {
        err(n.tok, 'This call gives no value, so it cannot be assigned');
        x = ANY;
      }
      const up = t => (n.op === ':=' ? x : bin(n.op[0], n.tok, n.to, t, n.init, x));
      if (n.to.k === 'member') {
        for (let p = n.to.obj; p; p = p.obj)
          if (p.k === 'call') {
            err(n.tok, 'Put the object into its own variable before you change its field');
            break;
          }
        const o = ev(n.to.obj),
          f = field(o, n.to.name, n.to.ntok),
          y = up(f);
        if (!fits(y, f.t) && f.t !== '?' && !coll(f.t)) err(n.tok, `The field "${n.to.name}" is "${f.t}", but the new value is "${show(y)}"`);
        return y;
      }
      const name = n.to.name,
        v = find(name);
      if (!v) {
        err(n.tok, `Undeclared identifier "${name}"`);
        return x;
      }
      if (v.fixed)
        err(
          n.tok,
          v.fixed === 'const'
            ? `"${name}" is declared with "const" and cannot change`
            : v.fixed === 'loop'
              ? `The loop variable "${name}" cannot change`
              : `The function argument "${name}" cannot change`,
        );
      else if (fn && !v.fn) err(n.tok, `Cannot change the global variable "${name}" in a function`);
      const y = up(v);
      if (v.t !== '?' && y.t !== '?' && !coll(v.t) && !fits(y, v.t))
        err(n.tok, `The variable "${name}" is "${v.t}", but the new value is "${show(y)}"`);
      if (v.node) {
        v.q = Math.max(v.q, y.t === 'na' ? 0 : y.q, cq, v.node.vr ? 2 : 0);
        if (y.soft) v.soft = [...new Set([...(v.soft ?? []), ...y.soft])];
      }
      return { t: v.t, q: Math.max(v.q, y.q), soft: y.soft };
    }
    function func(n) {
      const f = { name: n.name, ps: n.ps, node: n };
      n.loose = n.ps.some(p => !p.ty);
      f.loose = n.loose;
      for (const p of n.ps) {
        p.t = p.ty ? declared(p.ty, p.tok) : '?';
        p.qn = p.q ? Q.indexOf(p.q) : null;
        if (!p.ty && n.exp) err(p.tok, 'Each argument of an exported function needs a type');
        if (p.def) {
          const x = ev(p.def);
          if (p.t === 'bool' && x.t === 'na') err(p.tok, 'The default value of a bool argument cannot be "na"');
          else if (!assignable(x, p.t)) err(p.tok, `The default value of "${p.name}" is "${show(x)}", but "${p.t}" is expected`);
        }
      }
      if (n.meth && n.ps[0] && !n.ps[0].ty) err(n.tok, 'The first argument of a method needs a type');
      const sign = x =>
          x.ps
            .filter(p => !p.def)
            .map(p => p.t)
            .join(),
        old = fns.get(n.name) ?? [];
      for (const o of old) {
        const a = o.ps.filter(p => !p.def),
          b = n.ps.filter(p => !p.def);
        if (a.length === b.length && a.every((p, i) => p.t === b[i].t || p.t === '?' || b[i].t === '?')) {
          err(n.tok, `The function "${n.name}" is already defined with the same arguments`);
          break;
        }
      }
      const o = [fn, cq, loop];
      fn = f;
      cq = 0;
      loop = 0;
      f.ret = inScope('fn', () => {
        for (const p of n.ps) def(p.tok, { t: p.t, q: p.qn ?? 3, fixed: 'argument', soft: p.ty && p.qn == null ? [p] : undefined });
        return body(n.body, true);
      });
      [fn, cq, loop] = o;
      if (f.ret) f.ret = { ...f.ret, soft: undefined, field: false };
      fns.set(n.name, [...old, f]);
      if (n.meth) methods.set(n.name, [...(methods.get(n.name) ?? []), f]);
    }
    body(tree, false);
  };
  for (let i = 0; changed && i < 12; i++) pass();
  errs.forEach(e => report(e, e.msg));
  return info;
}
// Code that runs here but was seen to go wrong on the real platform: a function puts an array into a new object, writes to the
// array after that, and returns the object with no other use of the array. There the object can come back without the last writes.
const WRITES = new Set('set push unshift insert remove pop shift clear fill sort reverse concat'.split(' '));
function traps(tree) {
  const types = new Set(tree.filter(n => n.k === 'type').map(n => n.name)),
    out = [];
  const walk = (n, f) => {
    if (Array.isArray(n)) for (const x of n) walk(x, f);
    else if (n && typeof n === 'object' && !f(n)) for (const [k, x] of Object.entries(n)) if (!/tok$/.test(k)) walk(x, f);
  };
  const has = (n, name) => {
    let hit = false;
    walk(n, x => (hit ||= x.k === 'id' && x.name === name));
    return hit;
  };
  for (const fn of tree.filter(n => n.k === 'fn')) {
    const list = new Map(); // array name -> { into, write }
    walk(fn.body, n => {
      const call = n.init?.k === 'call' ? n.init : null,
        m = call?.fn;
      if (n.k === 'decl' && m?.k === 'member' && m.obj.name === 'array' && /^(new|new_\w+|from|copy)$/.test(m.name)) {
        walk(call.args, use);
        list.set(n.name, {});
        return true;
      }
      if (n.k === 'decl' && m?.k === 'member' && m.name === 'new' && types.has(m.obj.name)) {
        for (const a of call.args) if (a.e.k === 'id' && list.has(a.e.name)) list.set(a.e.name, { into: n.name });
        return true;
      }
      return use(n);
    });
    function use(n) {
      const f = n.k === 'call' && n.fn.k === 'member' && WRITES.has(n.fn.name) ? n.fn : null,
        free = f?.obj.name === 'array',
        name = f && (free ? n.args[0]?.e.name : f.obj.name);
      if (name && list.has(name)) {
        for (const a of free ? n.args.slice(1) : n.args) walk(a, use);
        list.get(name).write ??= n.tok;
        return true;
      }
      if (n.k === 'id' && list.has(n.name)) list.get(n.name).write = undefined;
    }
    for (const [name, { into, write }] of list)
      if (into && write && has(fn.body.at(-1), into))
        out.push({
          line: write.line,
          col: write.col,
          msg: `"${name}" gets new values after it was put into "${into}". This works here, but on TradingView the function was seen to return "${into}" without them. Put "${into}.<field> := ${name}" before the return`,
        });
  }
  return out;
}
export function check(src) {
  const errors = [],
    warnings = [],
    seen = new Set(),
    err = (tok, msg) => {
      const k = `${tok.line}|${tok.col}|${msg}`;
      if (!seen.has(k)) {
        seen.add(k);
        errors.push({ line: tok.line, col: tok.col, msg });
      }
    };
  const v = src.match(/^\s*\/\/\s*@version\s*=\s*(\d+)/m)?.[1];
  if (v !== '6')
    return {
      errors: [{ line: 1, col: 1, msg: `this checker knows Pine v6 only; this script ${v ? 'is v' + v : 'has no //@version=6 line'}` }],
      warnings,
    };
  const lines = lex(src.replace(/^\uFEFF/, ''), err);
  const tree = parse(lines, err);
  warnings.push(...traps(tree));
  const info = analyse(tree, err);
  if (!info.decl) warnings.push({ line: 1, col: 1, msg: 'no indicator(), strategy() or library() line' });
  else if (info.decl === 'indicator' && !info.out)
    warnings.push({ line: 1, col: 1, msg: 'the script has no output (plot, label, line, table, alert and so on)' });
  return { errors: errors.sort((a, b) => a.line - b.line || a.col - b.col), warnings };
}
