// The MCP server: both forms of the protocol, each tool, wrong calls, and several runs at the same time.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const file = f => fileURLToPath(new URL(f, import.meta.url)),
  p = spawn(process.execPath, [file('../pine.mjs'), 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }),
  wait = new Map(),
  META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
let n = 0;
createInterface({ input: p.stdout }).on('line', l => {
  const m = JSON.parse(l); // each line on stdout must be one message
  assert.equal(m.jsonrpc, '2.0');
  wait.get(m.id)(m);
});
const ask = (method, params) =>
  new Promise(done => {
    const id = ++n;
    wait.set(id, done);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
const call = async (name, args = {}) => {
  const { result: r } = await ask('tools/call', { name, arguments: args, _meta: META });
  return { ...r, data: r.content[0].type === 'text' && /^[[{]/.test(r.content[0].text) ? JSON.parse(r.content[0].text) : r.content[0] };
};

// old form
const old = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
assert.equal(old.result.protocolVersion, '2025-06-18');
assert.equal(old.result.serverInfo.name, 'pine-offline');
p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
// new form
assert.ok((await ask('server/discover', { _meta: META })).result.supportedVersions.includes('2026-07-28'));
const strange = await ask('tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
assert.equal(strange.error.code, -32022);
const { tools } = (await ask('tools/list', { _meta: META })).result;
assert.deepEqual(
  tools.map(t => t.name),
  ['pine_check', 'pine_run', 'pine_show', 'pine_picture', 'pine_diff', 'pine_symbols', 'pine_import', 'pine_ps'],
);
assert.ok(tools.every(t => t.description && t.inputSchema.type === 'object'));
assert.equal((await ask('tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
assert.equal((await ask('nope', {})).error.code, -32601);

const bad = await call('pine_check', { source: '//@version=6\nindicator("x")\nplot(closee)' });
assert.deepEqual([bad.isError, bad.data.ok, bad.data.files[0].errors[0].line], [false, false, 3]); // a script error is a good answer
assert.equal((await call('pine_check', { file: 'x.pine', wrong: 1 })).isError, true);
assert.equal((await call('pine_check')).isError, true);
assert.equal((await call('pine_run', { file: file('basic.pine'), sym: 'NOPE' })).isError, true);

const [a, b, many] = await Promise.all([
  call('pine_run', { file: file('../examples/day_levels.pine'), as: 'mcp' }),
  call('pine_run', { file: file('../examples/day_levels.pine'), as: 'mcp', set: { 'Fast EMA': 9 }, picture: false }),
  call('pine_run', { file: file('basic.pine'), as: 'mcp', tf: '5,15', picture: false }),
]);
assert.deepEqual([a.data.status, b.data.status, many.data.runs.length], ['ok', 'ok', 2]);
assert.equal((await call('pine_show', { folder: a.data.files.dir, what: 'labels' })).data.labels.length, 3);
const d = await call('pine_diff', { a: a.data.files.dir, b: b.data.files.dir });
assert.deepEqual([d.isError, d.data.ok], [false, false]);
assert.match(d.data.differences.join('\n'), /plot "Fast"/);
const pic = await call('pine_picture', { folder: a.data.files.dir });
assert.deepEqual(Buffer.from(pic.data.data, 'base64'), readFileSync(a.data.files.picture));
assert.equal((await call('pine_picture', { folder: b.data.files.dir })).isError, true);
assert.ok((await call('pine_symbols')).data.some(s => s.sym === 'DEMO'));
assert.ok((await call('pine_ps')).data.places >= 1);
assert.ok(existsSync(a.data.files.page));
p.stdin.end(); // the server stops when the client goes away
assert.equal(await new Promise(r => p.on('close', r)), 0);
console.log('mcp test: ok');
