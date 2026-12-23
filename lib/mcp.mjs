// MCP server over stdin/stdout: "node pine.mjs mcp". Each tool starts the same command that a person would type, so the answers are the same.
// Speaks the stateless form of the protocol (2026-07-28) and the older one that starts with "initialize".
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const PINE = fileURLToPath(new URL('../pine.mjs', import.meta.url)),
  { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
  NOW = '2026-07-28',
  OLD = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'],
  INFO = { name: 'pine-offline', version },
  ABOUT = `Checks and runs Pine Script v6 on this computer, on local bars. No TradingView, no network.
Loop: pine_check (fast) -> fix the lines -> pine_run -> read status, errors, warnings, notes -> pine_show for exact drawings, pine_picture to look at the chart -> edit -> pine_run again -> pine_diff.
Tell the user when a result has warnings. A good result here is not a promise: the last test on the real platform is still needed.`;
const S = (description, more) => ({ type: 'string', description, ...more }),
  N = description => ({ type: 'number', description }),
  B = description => ({ type: 'boolean', description });
const FOLDER = S('the run folder: files.dir in the answer of pine_run');
// args(a) gives the command line. A path is made absolute, so it can never look like an option.
const option = (a, ...names) =>
  names.flatMap(n => {
    const v = a[n];
    return v === undefined || v === false ? [] : v === true ? [`--${n.replace(/_/g, '-')}`] : [`--${n.replace(/_/g, '-')}`, String(v)];
  });
const TOOLS = {
  pine_check: {
    description:
      'Compile check of a Pine v6 script: names, arguments, types, scopes, indents. Gives errors with line and column in less than a second. Give a file or the source text.',
    properties: { file: S('path of the .pine file'), source: S('the script as text, when there is no file') },
    args: a => ['check', script(a)],
  },
  pine_run: {
    description:
      'Runs a Pine v6 script on local bars. Gives status, errors with lines, warnings, notes, the last value of each plot, tables, counts of drawings, closed trades and the run folder. A list in sym or tf makes all the runs at the same time.',
    properties: {
      file: S('path of the .pine file'),
      source: S('the script as text, when there is no file'),
      as: S('your own name: the folder for your runs. Use the same one each time'),
      sym: S('symbol from pine_symbols, or a list: ES,NQ. Default DEMO (made-up bars)'),
      tf: S('timeframe: minutes, D, W or M, or a list: 1,5,15. Default 5'),
      start: S('first bar, "2026-01-02". A later start is faster'),
      end: S('close of the last bar, "2026-01-30 10:55", in the timezone of the symbol'),
      set: { type: 'object', description: 'inputs to change: { "Input title": value }' },
      bars: N('bars that are visible on the chart'),
      live: B('the last bar is still open'),
      picture: B('also make chart.png (needs Chrome or Edge). Default true; false is faster'),
    },
    args: a => [
      'run',
      script(a),
      ...option(a, 'as', 'sym', 'tf', 'start', 'end', 'bars', 'live'),
      ...Object.entries(a.set ?? {}).flatMap(([k, v]) => ['--set', `${k}=${v}`]),
      ...(a.picture === false ? ['--no-shot'] : []),
    ],
  },
  pine_show: {
    description: 'The exact last drawings, plot values, trades or alerts of a run, as data.',
    properties: { folder: FOLDER, what: S('which kind', { enum: 'labels lines boxes polylines tables plots trades alerts'.split(' ') }) },
    required: ['folder', 'what'],
    args: a => ['show', resolve(a.folder), a.what],
  },
  pine_picture: {
    description: 'The chart of a run as a picture.',
    properties: { folder: FOLDER },
    required: ['folder'],
    picture: a => join(resolve(a.folder), 'chart.png'),
  },
  pine_diff: {
    description: 'What changed between two runs: plots and last drawings. Use it after an edit.',
    properties: { a: S('run folder before'), b: S('run folder after') },
    required: ['a', 'b'],
    args: a => ['diff', resolve(a.a), resolve(a.b)],
  },
  pine_symbols: { description: 'The symbols that have local bars, with first and last bar.', properties: {}, args: () => ['symbols'] },
  pine_import: {
    description: 'Adds bars from a CSV file (columns: time, open, high, low, close, volume). One-minute bars are best. The same symbol again replaces its bars.',
    properties: {
      csv: S('path of the CSV file'),
      sym: S('short name, ES'),
      ticker: S('the name that scripts use, CME_MINI:ES1!'),
      tz: S('timezone, America/New_York (default)'),
      session: S('0930-1600, default 0000-0000 (all day)'),
      tick: N('smallest price step, default 0.01'),
      point: N('money per point, default 1'),
      type: S('stock (default), futures, crypto, forex, index'),
      currency: S('USD (default)'),
      stamp: S('close: the times in the file are bar closes. Default open', { enum: ['open', 'close'] }),
    },
    required: ['csv', 'sym'],
    args: a => ['import', resolve(a.csv), ...option(a, 'sym', 'ticker', 'tz', 'session', 'tick', 'point', 'type', 'currency', 'stamp')],
  },
  pine_ps: { description: 'Busy and waiting runs on this computer.', properties: {}, args: () => ['ps'] },
};
const LIST = Object.entries(TOOLS).map(([name, t]) => ({
  name,
  description: t.description,
  inputSchema: { type: 'object', properties: t.properties, ...(t.required ? { required: t.required } : {}), additionalProperties: false },
  annotations: { readOnlyHint: !['pine_run', 'pine_import'].includes(name), destructiveHint: name === 'pine_import', openWorldHint: false },
}));
let tmp,
  count = 0;
function script(a) {
  if (!a.file === !a.source) throw new Error('give "file" or "source"');
  if (a.file) return resolve(a.file);
  tmp ??= mkdtempSync(join(tmpdir(), 'pine_mcp_'));
  const f = join(tmp, `script_${++count}.pine`);
  writeFileSync(f, a.source);
  return f;
}
const busy = new Map(); // id -> process
const pine = (id, args) =>
  new Promise(done => {
    const p = spawn(process.execPath, [PINE, ...args, '--json'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    busy.set(id, p);
    let out = '',
      log = '';
    p.stdout.setEncoding('utf8').on('data', d => (out += d));
    p.stderr.setEncoding('utf8').on('data', d => (log += d));
    p.on('close', code => {
      busy.delete(id);
      done({ code, text: out.trim() || log.trim() || `no answer (code ${code})` });
    });
  });
async function call(id, name, a) {
  const t = TOOLS[name],
    text = (s, isError) => ({ content: [{ type: 'text', text: s }], isError });
  try {
    for (const k of Object.keys(a)) if (!t.properties[k]) throw new Error(`unknown argument "${k}". Arguments: ${Object.keys(t.properties).join(', ')}`);
    for (const k of t.required ?? []) if (a[k] === undefined) throw new Error(`"${k}" is missing`);
    if (t.picture) {
      const f = t.picture(a);
      if (!existsSync(f)) return text('this run has no picture. Run it again without picture: false; Chrome or Edge is needed', true);
      return { content: [{ type: 'image', data: readFileSync(f).toString('base64'), mimeType: 'image/png' }], isError: false };
    }
    const { code, text: s } = await pine(id, t.args(a));
    return text(s, code > 1); // 1 = the script has an error, or two runs differ: that is a good answer
  } catch (e) {
    return text(e.message, true);
  }
}
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'),
  fault = (id, code, message, data) => send({ id, error: { code, message, data } });
async function answer(m) {
  const { id, method, params = {} } = m;
  if (method === 'notifications/cancelled') return busy.get(params.requestId)?.kill();
  if (id === undefined || id === null || !method) return; // other notifications and answers
  const asked = params._meta?.['io.modelcontextprotocol/protocolVersion'],
    good = r => send({ id, result: { resultType: 'complete', ...r, _meta: { 'io.modelcontextprotocol/serverInfo': INFO } } }),
    keep = { ttlMs: 3600000, cacheScope: 'public' };
  if (asked && asked !== NOW && !OLD.includes(asked)) return fault(id, -32022, 'Unsupported protocol version', { supported: [NOW, ...OLD], requested: asked });
  if (method === 'initialize')
    return good({
      protocolVersion: OLD.includes(params.protocolVersion) ? params.protocolVersion : OLD[0],
      capabilities: { tools: {} },
      serverInfo: INFO,
      instructions: ABOUT,
    });
  if (method === 'server/discover') return good({ supportedVersions: [NOW, ...OLD], capabilities: { tools: {} }, instructions: ABOUT, ...keep });
  if (method === 'ping') return good({});
  if (method === 'tools/list') return good({ tools: LIST, ...keep });
  if (method === 'tools/call') {
    if (!Object.hasOwn(TOOLS, params.name)) return fault(id, -32602, `Unknown tool: ${params.name}`);
    return good(await call(id, params.name, params.arguments ?? {}));
  }
  fault(id, -32601, `Unknown method: ${method}`);
}
process.on('exit', () => {
  for (const p of busy.values()) p.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});
createInterface({ input: process.stdin })
  .on('line', l => {
    if (!l.trim()) return;
    let m;
    try {
      m = JSON.parse(l);
    } catch {
      return fault(null, -32700, 'Parse error');
    }
    answer(m).catch(e => fault(m.id, -32603, String(e?.message ?? e)));
  })
  .on('close', () => process.exit(0));
