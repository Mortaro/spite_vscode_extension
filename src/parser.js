'use strict';
// Reads one .spite file into tokens and declarations. Tolerant of half-typed code and free of any VS Code API.

const KEYWORDS = new Set(['var', 'func', 'return', 'if', 'else', 'while', 'switch', 'type', 'enum', 'union',
  'generic', 'fallback', 'crash', 'and', 'or', 'not', 'null', 'true', 'false', 'this', 'singleton']);
const CLOSERS = { '(': ')', '[': ']', '{': '}' };
const BINARY = new Set(['+', '-', '*', '/', '%', '=', '==', '===', '!=', '!==', '<=', '>=', '<', '>', 'and', 'or', 'not', '.', ',', ':']);
const MARKS = ['===', '!==', '==', '!=', '<=', '>='];

const isWord = (t) => !!t && (t.k === 'name' || t.k === 'class' || t.k === 'keyword');
const is = (t, text) => !!t && t.v === text && (t.k === 'mark' || t.k === 'keyword');

/** Tokens of text[from, to). Each text hole becomes a stream of its own, pushed to `streams`. */
function tokenize(text, from, to, streams, comments) {
  const tokens = [];
  streams.push(tokens);
  let i = from;
  let newline = true;
  const add = (k, v, s, e) => {
    tokens.push({ k, v, s, e, nl: newline });
    newline = false;
  };
  while (i < to) {
    const c = text[i];
    if (c === '\n') { newline = true; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\ufeff') { i++; continue; }
    if (c === '#') {
      const s = i;
      while (i < to && text[i] !== '\n') i++;
      comments.push({ s, e: text[i - 1] === '\r' ? i - 1 : i, own: newline });
      continue;
    }
    if (c === '"') {
      const s = i;
      const holes = [];
      i = readText(text, i, to, holes);
      add('text', text.slice(s, i), s, i);
      for (const [holeStart, holeEnd] of holes) tokenize(text, holeStart, holeEnd, streams, comments);
      continue;
    }
    const rest = text.slice(i, i + 200);
    let m;
    if ((m = /^'(\w*)'?/.exec(rest))) { add('symbol', m[1], i, i + m[0].length); i += m[0].length; continue; }
    if ((m = /^\$\w*/.exec(rest))) { add('codegen', m[0], i, i + m[0].length); i += m[0].length; continue; }
    if ((m = /^\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?/.exec(rest))) { add('number', m[0], i, i + m[0].length); i += m[0].length; continue; }
    if ((m = /^[A-Za-z_]\w*/.exec(rest))) {
      const word = m[0];
      const afterDot = is(tokens[tokens.length - 1], '.');
      const loads = (word === 'load' || word === 'preload') && newline && /^\w+[ \t]+"/.test(rest);
      const kind = !afterDot && (KEYWORDS.has(word) || loads) ? 'keyword' : /^[A-Z]/.test(word) ? 'class' : 'name';
      add(kind, word, i, i + word.length);
      i += word.length;
      continue;
    }
    const mark = MARKS.find((x) => rest.startsWith(x)) || c;
    add('mark', mark, i, i + mark.length);
    i += mark.length;
  }
  pair(tokens);
  return tokens;
}

/** Walks a text literal from its opening quote to past its closing one, collecting the ranges of its holes. */
function readText(text, start, to, holes) {
  let i = start + 1;
  while (i < to) {
    const c = text[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '"') return i + 1;
    if (c === '\n') return i;
    if (c === '{') {
      const open = i;
      let depth = 0;
      while (i < to && text[i] !== '\n') {
        if (text[i] === '"') { i = readText(text, i, to, []); continue; }
        if (text[i] === '{') depth++;
        if (text[i] === '}' && --depth === 0) break;
        i++;
      }
      if (text[i] !== '}') return i;
      holes.push([open + 1, i]);
    }
    i++;
  }
  return to;
}

/** Links every bracket with its partner (`match`) and every token with the bracket around it (`parent`). */
function pair(tokens) {
  const open = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    t.i = i;
    t.parent = open.length ? open[open.length - 1] : -1;
    if (t.k !== 'mark') continue;
    if (CLOSERS[t.v]) {
      open.push(i);
    } else if (t.v === ')' || t.v === ']' || t.v === '}') {
      const at = open.map((o) => CLOSERS[tokens[o].v]).lastIndexOf(t.v);
      if (at >= 0) {
        tokens[open[at]].match = i;
        t.match = open[at];
        open.length = at;
        t.parent = open.length ? open[open.length - 1] : -1;
      }
    } else if (t.v === '<' && i && tokens[i - 1].k === 'class' && tokens[i - 1].e === t.s) {
      const end = genericEnd(tokens, i);
      if (end > 0) { t.match = end; tokens[end].match = i; t.generic = tokens[end].generic = true; }
    }
  }
}

function genericEnd(tokens, start) {
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i];
    if (is(t, '<')) depth++;
    else if (is(t, '>')) { if (--depth === 0) return i; }
    else if (t.k === 'mark' && !'.,?'.includes(t.v)) return -1;
    else if (t.nl && !is(tokens[i - 1], ',') && !is(tokens[i - 1], '<')) return -1;
  }
  return -1;
}

/** Index of the first token after the expression that starts at `start`. */
function expressionEnd(tokens, start) {
  let i = start;
  while (i < tokens.length) {
    const t = tokens[i];
    if (is(t, '}') || is(t, ')') || is(t, ']') || is(t, ',')) return i;
    if (i > start && t.nl) {
      const before = tokens[i - 1];
      const goesOn = is(t, '.') || is(t, 'and') || is(t, 'or') || (BINARY.has(before.v) && before.k !== 'text' && !before.generic);
      if (!goesOn) return i;
    }
    i = t.match > i ? t.match + 1 : i + 1;
  }
  return i;
}

/** Reads `A.B<C, D>?`, `$name` or `attribute.class`; answers [type, next index]. */
function readType(tokens, start) {
  let i = start;
  const first = tokens[i];
  if (!first) return [null, i];
  const type = { segments: [], args: [], nullable: false, s: first.s, e: first.e };
  if (first.k === 'codegen') {
    type.segments.push(first.v);
    i++;
  } else if (first.k === 'class' || first.k === 'name') {
    type.segments.push(first.v);
    i++;
    while (is(tokens[i], '.') && isWord(tokens[i + 1])) {
      type.segments.push(tokens[i + 1].v);
      i += 2;
    }
    if (tokens[i] && tokens[i].generic && is(tokens[i], '<')) {
      const end = tokens[i].match;
      i++;
      while (i < end) {
        const [arg, next] = readType(tokens, i);
        type.args.push(arg);
        i = Math.max(next, i + 1);
        while (i < end && !is(tokens[i - 1], ',')) i++;
      }
      i = end + 1;
    }
  } else {
    return [null, i];
  }
  if (is(tokens[i], '?')) { type.nullable = true; i++; }
  type.e = tokens[i - 1].e;
  return [type, i];
}

function readParameters(tokens, open) {
  const end = tokens[open].match === undefined ? tokens.length : tokens[open].match;
  const parameters = [];
  let i = open + 1;
  while (i < end) {
    const t = tokens[i];
    if (isWord(t)) {
      const parameter = { kind: 'parameter', name: t.v, s: t.s, e: t.e, type: null };
      i++;
      if (is(tokens[i], ':')) [parameter.type, i] = readType(tokens, i + 1);
      parameters.push(parameter);
    }
    while (i < end && !is(tokens[i], ',')) i++;
    i++;
  }
  return parameters;
}

/** A variable from its `var` token; answers [declaration, next index]. */
function readVariable(tokens, at, kind) {
  const name = tokens[at + 1];
  if (!name || name.nl || !(name.k === 'name' || name.k === 'class')) return [null, at + 1];
  const variable = { kind, name: name.v, s: name.s, e: name.e, from: tokens[at].s, type: null, value: -1, stream: tokens };
  let i = at + 2;
  if (is(tokens[i], ':')) [variable.type, i] = readType(tokens, i + 1);
  if (is(tokens[i], '=')) variable.value = i + 1;
  return [variable, i];
}

function readBlockMembers(tokens, open, kind) {
  const end = tokens[open].match === undefined ? tokens.length : tokens[open].match;
  const members = [];
  let i = open + 1;
  while (i < end) {
    const t = tokens[i];
    if (kind === 'enum') {
      if (t.k === 'symbol') members.push({ kind: 'value', name: t.v, s: t.s, e: t.e });
      i++;
    } else if (kind === 'union') {
      const [type, next] = readType(tokens, i);
      if (type) members.push({ kind: 'member', name: type.segments.join('.'), type, s: type.s, e: type.e });
      i = Math.max(next, i + 1);
    } else if (isWord(t) && t.v !== 'func' && t.v !== 'var') {
      const member = { kind: 'attribute', name: t.v, s: t.s, e: t.e, type: null, value: -1, parameters: null };
      i++;
      if (is(tokens[i], '(')) {
        member.kind = 'function';
        member.parameters = readParameters(tokens, i);
        member.locals = [];
        i = (tokens[i].match || i) + 1;
      }
      if (is(tokens[i], ':')) [member.type, i] = readType(tokens, i + 1);
      members.push(member);
    } else {
      i++;
    }
  }
  return members;
}

function parse(text) {
  const streams = [];
  const comments = [];
  const tokens = tokenize(text, 0, text.length, streams, comments);
  const file = { text, streams, comments, tokens, generics: [], types: [], variables: [], functions: [], guards: [], singleton: false };

  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    const name = tokens[i + 1];
    if (t.k !== 'keyword') { i = t.match > i ? t.match + 1 : i + 1; continue; }
    if (t.v === 'singleton') {
      file.singleton = true;
      i++;
    } else if (t.v === 'generic' && name && name.k === 'codegen') {
      const generic = { kind: 'generic', name: name.v, s: name.s, e: name.e, from: t.s, type: null };
      i += 2;
      if (is(tokens[i], ':')) [generic.type, i] = readType(tokens, i + 1);
      file.generics.push(generic);
    } else if ((t.v === 'enum' || t.v === 'union' || t.v === 'type') && isWord(name)) {
      const declared = { kind: t.v, name: name.v, s: name.s, e: name.e, from: t.s, members: [] };
      i += 2;
      if (is(tokens[i], '=')) i++;
      if (is(tokens[i], '{')) {
        declared.members = readBlockMembers(tokens, i, t.v);
        for (const member of declared.members) member.owner = declared;
        i = (tokens[i].match || i) + 1;
      }
      declared.to = tokens[Math.min(i, tokens.length) - 1].e;
      file.types.push(declared);
    } else if (t.v === 'var') {
      const [variable, next] = readVariable(tokens, i, 'attribute');
      i = next;
      if (variable) {
        if (variable.value > 0) i = Math.max(expressionEnd(tokens, variable.value), i + 1);
        variable.to = tokens[i - 1].e;
        file.variables.push(variable);
      }
    } else if (t.v === 'func' && isWord(name)) {
      const made = { kind: 'function', name: name.v, s: name.s, e: name.e, from: t.s, parameters: [], type: null, locals: [], stream: tokens };
      i += 2;
      if (is(tokens[i], '(')) {
        made.parameters = readParameters(tokens, i);
        i = (tokens[i].match || i) + 1;
      }
      made.headEnd = tokens[i - 1].e;
      if (is(tokens[i], ':')) {
        [made.type, i] = readType(tokens, i + 1);
        made.headEnd = tokens[i - 1].e;
      }
      if (is(tokens[i], '{')) {
        const end = tokens[i].match === undefined ? tokens.length - 1 : tokens[i].match;
        made.bodyStart = tokens[i].s;
        for (let j = i + 1; j < end; j++) {
          if (!is(tokens[j], 'var')) continue;
          const [local] = readVariable(tokens, j, 'local');
          if (!local) continue;
          const block = tokens[tokens[j].parent];
          local.scopeEnd = block && block.match !== undefined ? tokens[block.match].s : text.length;
          made.locals.push(local);
        }
        i = end + 1;
      }
      made.to = tokens[Math.min(i, tokens.length) - 1].e;
      file.functions.push(made);
    } else {
      i++;
    }
  }

  tokens.forEach((t, at) => {
    if (t.k !== 'keyword') return;
    if (t.v === 'fallback' || t.v === 'crash') {
      const next = tokens[at + 1];
      const end = next && !next.nl ? expressionEnd(tokens, at + 1) : at + 1;
      file.guards.push({ kind: t.v, s: t.s, e: tokens[Math.max(end, at + 1) - 1].e });
    }
  });
  markTags(tokens);
  return file;
}

/** A file that is parsed only once something asks for more than its text and its loads: a workspace holds thousands. */
class SourceFile {
  constructor(p, text) {
    this.path = p;
    this.text = text;
    this.loads = [...text.matchAll(/^[ \t]*(load|preload)[ \t]+"([^"\n]*)"/gm)].map((m) => {
      const e = m.index + m[0].length - 1;
      return { kind: m[1], path: m[2], s: e - m[2].length, e };
    });
    this.parsed = null;
  }

  /** The names a file declares at its top level, read without parsing it. */
  outline() {
    return [...this.text.matchAll(/^(func|var|enum|union|type)[ \t]+(\w+)/gm)].map((m) => {
      const e = m.index + m[0].length;
      return { kind: { func: 'function', var: 'attribute' }[m[1]] || m[1], name: m[2], s: e - m[2].length, e };
    });
  }
}
for (const field of ['streams', 'comments', 'tokens', 'generics', 'types', 'variables', 'functions', 'guards', 'singleton']) {
  Object.defineProperty(SourceFile.prototype, field, { get() { return (this.parsed || (this.parsed = parse(this.text)))[field]; } });
}

/** Marks a tag's name tokens (`tag`) and the names of the attributes it sets (`attributeOf`). */
function markTags(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!is(t, '<') || t.generic) continue;
    const before = tokens[i - 1];
    if (before && !t.nl && (before.k !== 'mark' || before.v === ')' || before.v === ']') && !is(before, 'return')) continue;
    let j = i + 1;
    if (is(tokens[j], '/')) j++;
    const start = j;
    if (!isWord(tokens[j]) || tokens[j].s !== tokens[j - 1].e) continue;
    while (is(tokens[j + 1], '.') && isWord(tokens[j + 2])) j += 2;
    for (let n = start; n <= j; n++) tokens[n].tag = start;
    let last = j;
    j++;
    if (tokens[j] && tokens[j].generic && is(tokens[j], '<')) { last = tokens[j].match; j = last + 1; }
    t.tagName = start;
    while (j < tokens.length && !is(tokens[j], '>') && !is(tokens[j], '/')) {
      if (isWord(tokens[j])) { tokens[j].attributeOf = start; tokens[j].k = 'name'; }
      j++;
      if (is(tokens[j], '=')) { j++; j = tokens[j] && tokens[j].match > j ? tokens[j].match + 1 : j + 1; }
    }
  }
}

/** The comment block written right above `offset`, as plain text. */
function commentAbove(file, offset) {
  const lines = [];
  let at = file.text.lastIndexOf('\n', offset - 1);
  while (at > 0) {
    const start = file.text.lastIndexOf('\n', at - 1) + 1;
    const line = file.text.slice(start, at).trim();
    if (!line.startsWith('#')) break;
    lines.unshift(line.slice(1).trim());
    at = start - 1;
  }
  return lines.join('\n');
}

module.exports = { parse, SourceFile, readType, expressionEnd, commentAbove, isWord, is, KEYWORDS };
