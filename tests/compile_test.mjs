// Compares lib/check.mjs with the expected answer (the lines with an error) of each small script. node tests/compile_test.mjs [show]
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { check } from '../lib/check.mjs';
const read = f => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r/g, ''),
  expected = JSON.parse(read('compile_expected.json'));
const cases = read('compile_cases.txt')
  .split('\n---\n')
  .slice(1)
  .map(b => b.replace(/\n$/, ''));
let same = 0,
  missed = 0,
  wrong = 0,
  other = 0;
for (const src of cases) {
  const want = expected[createHash('sha1').update(src).digest('hex').slice(0, 12)];
  if (!want) throw new Error('no saved answer for: ' + src);
  const { errors } = check((src.startsWith('//@version') ? '' : '//@version=6\nindicator("e", overlay=true)\n') + src + '\n'),
    got = [...new Set(errors.map(e => e.line))];
  if (want.length === got.length && want.every(l => got.includes(l))) {
    same++;
    continue;
  }
  const kind = !want.length ? (wrong++, 'FALSE ALARM') : !got.length ? (missed++, 'MISSED') : (other++, 'OTHER LINE');
  if (kind === 'OTHER LINE' && process.argv[2] !== 'show') continue;
  console.log(
    `${kind}: ${src.replace(/\n/g, ' | ').slice(0, 300)}\n   expected lines: ${want.join(', ') || 'none'}\n   here: ${errors.map(e => `[${e.line}] ${e.msg}`).join(' ; ') || 'ok'}`,
  );
}
// the warning about an array that gets new values after it was put into an object
const trap = end =>
  check(
    `//@version=6\nindicator("t")\ntype S\n    array<float> k\nf() =>\n    K = array.new<float>(3, 0.0)\n    x = S.new(K)\n    for i = 0 to 2\n        K.set(i, i)\n${end}    x\nplot(f().k.sum())`,
  ).warnings.map(w => w.line);
if (trap('').join() !== '9' || trap('    x.k := K\n').length) throw new Error('the warning about lost array writes is wrong');
console.log(`${cases.length} cases: ${same} the same, ${missed} faults missed, ${wrong} false alarms, ${other} refused by both, but on another line`);
process.exitCode = missed + wrong ? 1 : 0;
