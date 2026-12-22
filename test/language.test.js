'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Project, findLibrary } = require('../src/project');
const { Analysis } = require('../src/analysis');
const { parse } = require('../src/parser');
const { linkedSection } = require('../src/notes');
const { readColor, namedColors } = require('../src/colors');
const { readPlaces, resolvePlace } = require('../src/places');
const { readOutput } = require('../src/output');

const samples = path.join(__dirname, '..', 'samples');
const demo = path.join(samples, 'demo', 'demo.spite');
const monster = path.join(samples, 'demo', 'monster.spite');
const library = findLibrary(process.env.SPITE_LIBRARY, [__dirname]);

function open(files = {}) {
  const project = new Project({ libraryPath: library, boundaries: [samples] });
  project.scan(samples);
  for (const [p, text] of Object.entries(files)) project.update(p, text);
  return { project, analysis: new Analysis(project) };
}

/** Definitions of the `|`-marked place of `context` in a file, as `file:line kind name`. */
function goTo(analysis, project, p, context) {
  const { text } = project.file(p);
  const at = text.indexOf(context.replace('|', ''));
  assert.ok(at >= 0, `'${context}' is in the file`);
  return analysis.definitions(p, at + context.indexOf('|')).map((f) => {
    const target = project.file(f.path);
    return `${path.basename(f.path)}:${target.text.slice(0, f.s).split('\n').length} ${f.kind} ${f.name}`;
  });
}

test('goes to declarations', () => {
  const { project, analysis } = open();
  const cases = [
    ['arena.en|ter(troll)', 'arena.spite:3 function enter'],
    ['enter(tr|oll)', 'demo.spite:7 local troll'],
    ['= Mon|ster("troll"', 'monster.spite:10 constructor Monster'],
    ['arena: Are|na', 'arena.spite:1 class Demo.Arena'],
    ['ghost.mo|od', 'monster.spite:6 attribute mood'],
    ["ghost.mood = 'ang|ry'", 'monster.spite:3 value angry'],
    ["found.mood == 'an|gry'", 'monster.spite:3 value angry'],
    ['arena.fi|nd(name)', 'arena.spite:7 function find'],
    ['find(na|me)', 'demo.spite:20 parameter name'],
    ['has {found.hea|lth}', 'monster.spite:8 attribute health'],
    ['not found.al|ive()', 'monster.spite:16 function alive'],
    ['Ruler().li|ne(12)', 'ruler.spite:1 function line'],
    ['re|port(arena, "ghost")', 'demo.spite:20 function report'],
    ['load "../to|ols"', 'ruler.spite:1 class ../tools'],
  ];
  for (const [context, wanted] of cases) assert.deepStrictEqual(goTo(analysis, project, demo, context), [wanted], context);
});

test('reads types through the standard library', { skip: !library && 'no standard library on this machine' }, () => {
  const { project, analysis } = open();
  assert.match(goTo(analysis, project, demo, 'monsters.filter_al|ive()')[0], /^list\.spite:\d+ function filter_member$/);
  assert.deepStrictEqual(goTo(analysis, project, demo, 'first is {first.na|me}'), ['monster.spite:7 attribute name']);
  assert.match(goTo(analysis, project, demo, 'console.pr|int("first')[0], /^console\.spite:\d+ function print$/);
});

test('finds every use, and only of that name', () => {
  const { project, analysis } = open();
  const uses = (p, context) => analysis.references(p, project.file(p).text.indexOf(context) + context.length - 1)
    .map((u) => `${path.basename(u.path)}:${project.file(u.path).text.slice(0, u.s).split('\n').length}`).sort();
  assert.deepStrictEqual(uses(monster, 'var health'), ['demo.spite:24', 'monster.spite:12', 'monster.spite:17', 'monster.spite:8']);
  assert.deepStrictEqual(uses(demo, 'var found'), ['demo.spite:21', 'demo.spite:22', 'demo.spite:23', 'demo.spite:23', 'demo.spite:24', 'demo.spite:24']);
  assert.deepStrictEqual(uses(monster, "    'angry"), ['demo.spite:10', 'demo.spite:23', 'monster.spite:3']);
});

test('mutes whole guards and nothing else', () => {
  const text = [
    'func f(a: Thing?): Integer {', '    crash a', '    fallback a.b and (', '        a.c', '    )', '    switch a.kind {',
    "        'x': crash", '        \'y\': return 1', '    }', '    # crash in a comment', '    var fallback_count = "crash {a}"', '    a.crash()', '}',
  ].join('\n');
  assert.deepStrictEqual(parse(text).guards.map((g) => text.slice(g.s, g.e)), ['crash a', 'fallback a.b and (\n        a.c\n    )', 'crash']);
});

test('understands tags, setters, unions, singletons and folder classes', () => {
  const at = (name) => path.join(samples, 'ui', name);
  const { project, analysis } = open({
    [at('ui.spite')]: 'var _size = 1\n\nfunc Ui() {\n    var card = Parts.Card()\n    card.width = 2\n}\n\nfunc render(): Parts.Card {\n    return <Parts.Card width={_size} tone=\'loud\'>\n        <badge label="x"/>\n    </Parts.Card>\n}\n\nfunc render_badge(label: String): Parts.Card {\n    return Parts.Card()\n}\n\nfunc feed(pet: Pets.Pet) {\n    pet.eat()\n}\n',
    [at('parts/card.spite')]: "enum Tone {\n    'loud'\n}\n\nvar tone: Tone = 'loud'\nvar _width = 0\n\nfunc set_width(value: Integer) {\n    _width = value\n}\n",
    [at('pets/pets.spite')]: 'union Pet {\n    Cat\n    Dog\n}\n',
    [at('pets/cat.spite')]: 'func eat() {\n}\n',
    [at('pets/dog.spite')]: 'func eat() {\n}\n',
  });
  // These files live only in memory, so their root is given by a load.
  const ui = at('ui.spite');
  project.update(path.join(samples, 'demo', 'loads_ui.spite'), 'func LoadsUi() {\n    load "../ui"\n}\n');
  const go = (context) => goTo(analysis, project, ui, context);
  assert.deepStrictEqual(go('card.wi|dth'), ['card.spite:8 function set_width']);
  assert.deepStrictEqual(go('<Parts.Card wi|dth'), ['card.spite:8 function set_width']);
  assert.deepStrictEqual(go("tone='lo|ud'"), ['card.spite:2 value loud']);
  assert.deepStrictEqual(go('<bad|ge'), ['ui.spite:14 function render_badge']);
  assert.deepStrictEqual(go('<badge la|bel'), ['ui.spite:14 parameter label']);
  assert.deepStrictEqual(go('</Parts.Ca|rd>'), ['card.spite:1 class Ui.Parts.Card']);
  assert.deepStrictEqual(go('pet.ea|t()'), ['cat.spite:1 function eat', 'dog.spite:1 function eat']);
  assert.deepStrictEqual(go('pet: Pe|ts.Pet'), ['pets.spite:1 class Ui.Pets']);
});

test('completes members, enum values and visible names', () => {
  const text = fs.readFileSync(demo, 'utf8');
  const ask = (from, to) => {
    const changed = text.replace(from, to.replace('|', ''));
    const { analysis } = open({ [demo]: changed });
    return analysis.completions(demo, text.indexOf(from) + to.indexOf('|')).items.map((i) => i.label);
  };
  const members = ask('ghost.mood = \'angry\'', 'ghost.|');
  assert.ok(['name', 'health', 'mood', 'alive'].every((n) => members.includes(n)) && !members.includes('Monster'), members.join());
  assert.deepStrictEqual(ask("ghost.mood = 'angry'", "ghost.mood = '|'"), ['calm', 'angry']);
  const names = ask('    crash first', '    |');
  assert.ok(['living', 'troll', 'report', 'console', 'Monster', 'Arena'].every((n) => names.includes(n)), names.join());
});

test('shows the call being written', () => {
  const { project, analysis } = open();
  const call = analysis.callAround(demo, project.file(demo).text.indexOf('10)'));
  assert.strictEqual(call.active, 1);
  assert.deepStrictEqual(call.parameters.map((p) => p.name), ['new_name', 'new_health']);
});

test('never throws on half-typed code', () => {
  const text = fs.readFileSync(demo, 'utf8');
  const { project, analysis } = open();
  for (let cut = 0; cut < text.length; cut += 3) {
    project.update(demo, text.slice(0, cut));
    analysis.definitions(demo, cut);
    analysis.completions(demo, cut);
    analysis.callAround(demo, cut);
  }
});

test('reads the section a comment links to', () => {
  const section = linkedSection(monster, '# notes.md#alive');
  assert.strictEqual(section.line, 6);
  assert.match(section.text, /^\*\*Alive\*\*\n\nA monster/);
  assert.strictEqual('# notes.md#alive'.slice(section.s, section.e), 'notes.md#alive');
  assert.strictEqual(linkedSection(monster, '# nowhere.md#alive'), null);
});

test('reads what the compiler prints', () => {
  const output = 'formatted C:/p/a.spite\nC:/p/a.spite:5: error: a P.A has no attribute (in P.P)\nb.spite:2: fixed: wrote it\n';
  const found = readOutput(output, samples);
  assert.deepStrictEqual(found.map((f) => [path.basename(f.path), f.line, f.kind, f.message]),
    [['a.spite', 5, 'error', 'a P.A has no attribute (in P.P)'], ['b.spite', 2, 'fixed', 'wrote it']]);
});

test('gives types nobody wrote, and only the ones it is sure of', { skip: !library && 'no standard library on this machine' }, () => {
  const p = path.join(samples, 'demo', 'typed.spite');
  const text = [
    'var count = 3', 'var _names = List<String>()', '', 'func typed(given: Monster?, share: Float) {', '    var troll = Monster("troll", 10)', '    var found = _names[0]', '    crash found', '    var proven = _names[1]', '    var size = proven.length()', '    var unclear = _names[2]',
    '    var living = [troll]', '    var alive = troll.alive() and count > 2', '    var more = count + 1', '    var half = share * count', '    var mood = troll.mood',
    '    fallback given', '    var copied = given', '    var what = nothing_known()', '    var line = "a" + "b"', '    var health = troll.copy().health', '}', '',
  ].join('\n');
  const { analysis } = open({ [p]: text });
  assert.deepStrictEqual(analysis.unwrittenTypes(p).map((h) => `${h.name}: ${h.text}`), [
    'count: Integer', 'found: String?', 'proven: String', 'size: Integer', 'living: List<Monster>', 'alive: Boolean', 'more: Integer', 'mood: Monster.Mood', 'line: String', 'health: Integer',
  ]);
});

test('reads colours as the library does', () => {
  const bytes = (text, named) => { const c = readColor(text, named); return c && c.map((v) => Math.round(v * 255)); };
  assert.deepStrictEqual(bytes('#ff8000'), [255, 128, 0, 255]);
  assert.deepStrictEqual(bytes(' #F80c '), [255, 136, 0, 204]);
  assert.deepStrictEqual(bytes('rgba(255, 0, 50%, 0.5)'), [255, 0, 128, 128]);
  assert.deepStrictEqual(bytes('hsl(120, 100%, 50%)'), [0, 255, 0, 255]);
  for (const none of ['#12345', '#', 'rgb(1, 2)', 'rgb(a, b, c)', 'tomato', '']) assert.strictEqual(readColor(none), null, none);
  assert.deepStrictEqual(bytes('Tomato', new Map([['tomato', '#ff6347']])), [255, 99, 71, 255]);
});

test('shows a colour name only where a colour is wanted', { skip: !library && 'no standard library on this machine' }, () => {
  const named = namedColors(fs.readFileSync(path.join(library, 'common', 'spite', 'color.spite'), 'utf8'));
  assert.ok(named.size > 100 && named.get('tomato') === '#ff6347', `${named.size} names`);
  const p = path.join(samples, 'demo', 'painted.spite');
  const text = 'var paint: Color = "tomato"\nvar word: String = "tomato"\nvar hex = "#fff"\nvar issue = "see #fff"\n';
  const { analysis } = open({ [p]: text });
  assert.deepStrictEqual(analysis.colors(p, named).map((c) => `${text.slice(0, c.s).split('\n').length} ${text.slice(c.s, c.e)}`), ['1 tomato', '3 #fff']);
});

test('finds the lines a crash report names', () => {
  const line = 'spite: the program stopped at demo/monster.spite:14 in Demo.Monster.alive, site 8f08ef15 (value=-9)';
  assert.deepStrictEqual(readPlaces(line).map((x) => [line.slice(x.start, x.start + x.length), x.line]), [['demo/monster.spite:14', 14]]);
  assert.strictEqual(readPlaces('spite.frame\ttools/ruler.spite:3\tRuler\tline')[0].written, 'tools/ruler.spite');
  assert.deepStrictEqual(readPlaces('C:/games/demo/demo.spite:5: error: no'), []);
  const { project } = open();
  const entry = path.join(samples, 'demo');
  assert.deepStrictEqual(resolvePlace(project, 'demo/monster.spite', entry), [monster]);
  assert.deepStrictEqual(resolvePlace(project, 'demo/arena/arena.spite', null), [path.join(samples, 'demo', 'arena', 'arena.spite')]);
  assert.deepStrictEqual(resolvePlace(project, 'tools/ruler.spite', entry), [path.join(samples, 'tools', 'ruler.spite')]);
  assert.deepStrictEqual(resolvePlace(project, 'other/monster.spite', entry), []);
  if (library) assert.ok(fs.existsSync(resolvePlace(project, 'spite_standard_library://common/spite/list.spite', entry)[0]));
});

test('never takes a whole drive for a program', (t) => {
  const drive = path.parse(samples).root;
  const alone = path.join(drive, 'nowhere', 'broken', 'broken.spite');
  const real = fs.existsSync;
  t.mock.method(fs, 'existsSync', (p) => p === path.join(drive, '.spite') || p === alone || real(p));
  assert.strictEqual(new Project().rootOf(alone), path.dirname(alone));
});
