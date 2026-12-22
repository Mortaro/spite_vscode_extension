'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Registry, parseRawGrammar, INITIAL } = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const file = path.join(__dirname, '..', 'syntaxes', 'spite.tmLanguage.json');
async function scopes(text) {
  await oniguruma.loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'))).catch(() => {});
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner: (p) => new oniguruma.OnigScanner(p), createOnigString: (s) => new oniguruma.OnigString(s) }),
    loadGrammar: async () => parseRawGrammar(fs.readFileSync(file, 'utf8'), file),
  });
  const grammar = await registry.loadGrammar('source.spite');
  const out = [];
  let state = INITIAL;
  for (const line of text.split('\n')) {
    const read = grammar.tokenizeLine(line, state);
    state = read.ruleStack;
    for (const t of read.tokens) out.push([line.slice(t.startIndex, t.endIndex).trim(), t.scopes.join(' ')]);
  }
  return (word, scope, nth = 0) => {
    const found = out.filter((t) => t[0] === word)[nth];
    assert.ok(found && found[1].includes(scope), `'${word}' is ${scope}, got ${found && found[1]}`);
  };
}

test('colours the language as it is today', async () => {
  const has = await scopes([
    'singleton', 'generic $item', 'enum Job {', "    'mage'", '}', 'var size: Integer? = 1_000', 'func filter_member(member: AttributeDeclaration, other: List<$item>): Mode {',
    '    load "engine"', '    crash size', '    fallback not this.ready', '    var text = "has {found.name} left" # note',
    '    return <Theme.Panel title="x" on_press={go(1)} wrap>', '        <row/>', '    </Theme.Panel>', '}', 'var after = Thing(2 < 3)',
  ].join('\n'));
  has('singleton', 'storage.modifier');
  has('generic', 'keyword.control.declaration');
  has('Job', 'entity.name.type');
  has('1_000', 'constant.numeric');
  has('member', 'entity.name.function.metaprogramming');
  has('Mode', 'support.class.type');
  has('load', 'keyword.control.import');
  has('crash', 'keyword.control.guard');
  has('fallback', 'keyword.control.guard');
  has('this', 'variable.language');
  has('found', 'variable.other');
  has('left', 'string.quoted');
  has('# note', 'comment.line');
  has('Theme.Panel', 'entity.name.tag');
  has('title', 'entity.other.attribute-name');
  has('go', 'entity.name.function');
  has('wrap', 'entity.other.attribute-name');
  has('row', 'entity.name.tag');
  has('Theme.Panel', 'entity.name.tag', 1);
  has('after', 'variable.other');
  has('Thing', 'support.class.type');
  has('3', 'constant.numeric');
});
