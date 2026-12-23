// Many agents at the same time: 20 processes start together. Each must get its own folder, the right exit code and the same numbers as a run alone.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const PINE = fileURLToPath(new URL('../pine.mjs', import.meta.url)),
  file = f => fileURLToPath(new URL(f, import.meta.url)),
  N = +(process.argv[2] ?? 20);
const pine = (...a) =>
  new Promise(done => {
    const p = spawn(process.execPath, [PINE, ...a, '--json'], { windowsHide: true });
    let s = '';
    p.stdout.on('data', d => (s += d));
    p.stderr.on('data', d => (s += d));
    p.on('close', code => {
      let r;
      try {
        r = JSON.parse(s);
      } catch {
        throw new Error(`--json gave something else: ${s.slice(0, 300)}`);
      }
      done({ code, r });
    });
  });
const dir = mkdtempSync(join(tmpdir(), 'pine_')),
  put = (name, body) => {
    const f = join(dir, name);
    writeFileSync(f, `//@version=6\n${body}\n`);
    return f;
  };
const broken = put('broken.pine', 'indicator("x")\nplot(closee)'),
  crash = put('crash.pine', 'indicator("x")\na = array.new<float>(1)\nplot(a.get(bar_index + 5))'),
  shapes = put(
    'shapes.pine',
    'indicator("x", overlay = true)\nplotshape(bar_index % 9 == 0, style = shape.triangleup, text = "t")\nif barstate.islast\n    label.new(bar_index, close, "end")',
  );

// exit codes and the form of --json
const [alone, bad, stop, wrong, check, many, marks] = await Promise.all([
  pine('run', file('basic.pine'), '--as', 'alone', '--no-shot'),
  pine('run', broken, '--as', 'alone'),
  pine('run', crash, '--as', 'alone', '--no-shot'),
  pine('run', file('basic.pine'), '--as', 'alone', '--sym', 'NOPE'),
  pine('check', broken, file('basic.pine')),
  pine('run', file('basic.pine'), '--as', 'alone', '--no-shot', '--tf', '5,15,60'),
  pine('run', shapes, '--as', 'alone'),
]);
assert.deepEqual(
  [alone, bad, stop, wrong, check, many, marks].map(x => x.code),
  [0, 1, 1, 2, 1, 0, 0],
);
assert.equal(bad.r.status, 'compile_error');
assert.equal(bad.r.errors[0].line, 3);
assert.equal(stop.r.status, 'runtime_error');
assert.equal(wrong.r.status, 'wrong_command');
assert.deepEqual(
  check.r.files.map(f => f.ok),
  [false, true],
);
assert.deepEqual(
  many.r.runs.map(r => r.tf),
  ['5', '15', '60'],
);
assert.deepEqual([marks.r.status, marks.r.drawn.labels], ['ok', 1]); // plotshape marks are not labels
assert.ok(existsSync(marks.r.files.picture));
const shown = await pine('show', alone.r.files.dir, 'labels');
assert.equal(shown.r.labels.length, 1);

// a run process that dies gets one more turn
const { list } = await import('../lib/slots.mjs'),
  hit = pine('run', file('basic.pine'), '--as', 'hit', '--no-shot');
for (let child; !child; await new Promise(r => setTimeout(r, 5))) {
  child = list().find(x => x.who === 'hit' && x.child)?.child;
  if (child) process.kill(child);
}
const again = await hit;
assert.equal(again.code, 0);
assert.match(again.r.notes[0], /started again/);
assert.deepEqual(again.r.plots_last_bar, alone.r.plots_last_bar);

// all together, two agents per name, with pictures
const t0 = Date.now(),
  all = await Promise.all(Array.from({ length: N }, (_, i) => pine('run', file('basic.pine'), '--as', `agent_${i >> 1}`)));
assert.ok(all.every(x => x.code === 0));
assert.equal(new Set(all.map(x => x.r.files.dir)).size, N);
for (const x of all) {
  assert.deepEqual(x.r.plots_last_bar, alone.r.plots_last_bar);
  assert.deepEqual(x.r.drawn, alone.r.drawn);
  assert.ok(existsSync(x.r.files.picture));
}
console.log(`agents test: ok (${N} runs with pictures at the same time: ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
