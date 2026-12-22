'use strict';
// Measures how many names of real Spite code go to a declaration:
//   node test/coverage.js <folder> [--library=<folder>] [--misses]
const { Project, findLibrary } = require('../src/project');
const { Analysis } = require('../src/analysis');
const folder = process.argv[2];
const flag = (n) => { const f = process.argv.find((a) => a.startsWith(`--${n}`)); return f && (f.split('=')[1] || true); };
const project = new Project({ libraryPath: findLibrary(flag('library'), [folder]) });
const analysis = new Analysis(project);
const started = Date.now();
project.scan(folder);
const files = [...project.files.values()];
const read = Date.now() - started;
const limit = Number(flag('seconds') || 25) * 1000;
const counts = { exact: 0, guess: 0, none: 0 };
const misses = new Map();
let done = 0, slowest = 0;
// A stride spreads the sample over the whole tree when there is no time for all of it.
const order = files.map((f, i) => [(i * 7919) % files.length, f]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
for (const file of order) {
  if (Date.now() - started - read > limit) break;
  done++;
  const view = analysis.view(file.path);
  if (!view) { console.log('no view', file.path); continue; }
  for (const stream of file.streams) for (const t of stream) {
    if (!['name', 'class', 'symbol', 'codegen'].includes(t.k)) continue;
    const s = process.hrtime.bigint();
    const found = analysis.define(view, stream, t);
    slowest = Math.max(slowest, Number(process.hrtime.bigint() - s) / 1e6);
    const kind = !found.length ? 'none' : found[0].guess ? 'guess' : 'exact';
    counts[kind]++;
    if (kind !== 'exact') {
      const key = `${kind} ${t.v}`;
      const line = file.text.slice(0, t.s).split('\n').length;
      const m = misses.get(key) || { n: 0, at: `${file.path}:${line}: ${file.text.split('\n')[line - 1].trim().slice(0, 100)}` };
      m.n++; misses.set(key, m);
    }
  }
}
const total = counts.exact + counts.guess + counts.none || 1;
const share = (n) => `${((100 * n) / total).toFixed(1)}%`;
console.log(`${folder}: ${done}/${files.length} files, ${total} names, exact ${share(counts.exact)}, by name ${share(counts.guess)}, none ${share(counts.none)}; read ${read}ms, slowest ${slowest.toFixed(0)}ms, library ${project.libraryPath}`);
if (flag('misses')) for (const [k, m] of [...misses].sort((a, b) => b[1].n - a[1].n).slice(0, 25)) console.log(`${m.n}\t${k}\t${m.at}`);
