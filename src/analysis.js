'use strict';
// Answers what a name means: its declaration, its type, its uses. Free of any VS Code API.
const { is, isWord, commentAbove, expressionEnd, readType } = require('./parser');
const { nameKey, fold } = require('./project');
const { readColor } = require('./colors');
const fs = require('fs');
const path = require('path');

const TEMPLATE_TYPES = new Set(['AttributeDeclaration', 'FunctionDeclaration', 'Argument']);
const COMPARISONS = new Set(['==', '!=', '===', '!==', '<=', '>=', '<', '>', 'and', 'or']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);
const REFLECTION = new Set(['class', 'attributes', 'functions']);
const GUESS_LIMIT = 40;

class Analysis {
  constructor(project) {
    this.project = project;
    this.depth = 0;
  }

  /** Everything needed to look at one file, or null when it is not a known Spite file. */
  view(p) {
    const file = this.project.file(p);
    if (!file) return null;
    const program = this.project.programOf(p);
    const node = this.project.nodeOf(program, p);
    return node ? { file, program, node } : null;
  }

  tokenAt(file, offset) {
    let touching = null;
    // Holes come after the text that holds them, so the innermost token is the last one found.
    for (const stream of file.streams) {
      let low = 0;
      let high = stream.length - 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        const t = stream[middle];
        if (t.e < offset) low = middle + 1;
        else if (t.s > offset) high = middle - 1;
        else {
          const next = stream[middle + 1];
          const best = t.e === offset && next && next.s === offset && next.k !== 'mark' ? next : t;
          touching = { stream, token: best };
          break;
        }
      }
    }
    return touching;
  }

  functionAt(file, offset) {
    return file.functions.find((f) => f.from <= offset && offset <= f.to) || null;
  }

  // ---- names of classes and types

  found(node, file, declaration, extra) {
    return { path: file.path, s: declaration.s, e: declaration.e, kind: declaration.kind, name: declaration.name, declaration, node, file, ...extra };
  }

  classFound(node) {
    // A folder with no file of its own is still a class: going to it shows the classes it holds.
    if (!node.paths.length) {
      return [...node.children.values()].flatMap((child) => this.project.filesOf(child)
        .map((file) => ({ path: file.path, s: 0, e: 0, kind: 'class', name: node.fullName, declaration: null, node, file })));
    }
    return this.project.filesOf(node).map((file) => ({ path: file.path, s: 0, e: 0, kind: 'class', name: node.fullName, declaration: null, node, file }));
  }

  constructorsOf(node) {
    const made = [];
    for (const file of this.project.filesOf(node)) {
      for (const f of file.functions) if (nameKey(f.name) === nameKey(node.name) && /^[A-Z]/.test(f.name)) made.push(this.found(node, file, f, { kind: 'constructor' }));
    }
    return made;
  }

  declaredType(node, name) {
    for (const file of this.project.filesOf(node).reverse()) {
      const declaration = file.types.find((t) => t.name === name);
      if (declaration) return { declared: declaration, node, file };
    }
    return null;
  }

  descend(start, segments) {
    let node = start;
    for (let i = 0; i < segments.length; i++) {
      const next = node.children.get(nameKey(segments[i]));
      if (next) { node = next; continue; }
      if (i === segments.length - 1) {
        const declared = this.declaredType(node, segments[i]);
        if (declared) return declared;
      }
      if (node.name && nameKey(node.name) === nameKey(segments[i])) continue;
      return null;
    }
    return { node };
  }

  /** Looks a class or type up from the inside out, then in the library, then in the loaded roots. */
  lookup(program, from, segments) {
    if (!segments.length || !/^[A-Z]/.test(segments[0])) return null;
    for (let node = from; node && node.parent; node = node.parent) {
      const declared = segments.length === 1 && this.declaredType(node, segments[0]);
      if (declared) return declared;
      const nested = this.descend(node, segments);
      if (nested && !(nested.node === node && !nested.declared && nameKey(segments[0]) !== nameKey(node.name))) return nested;
    }
    const library = program.top.children.get('spite');
    if (library) {
      const found = this.descend(library, segments);
      if (found) return found;
    }
    const direct = this.descend(program.top, segments);
    if (direct) return direct;
    for (const root of program.top.children.values()) {
      const found = this.descend(root, segments);
      if (found) return found;
    }
    return null;
  }

  // ---- types of values

  genericsOf(node) {
    for (const file of this.project.filesOf(node)) if (file.generics.length) return file.generics;
    return [];
  }

  bindings(type) {
    const bound = {};
    if (type && type.node && type.args) this.genericsOf(type.node).forEach((g, i) => { bound[g.name] = type.args[i]; });
    return bound;
  }

  resolveType(program, node, written, bound = {}) {
    if (!written) return null;
    const name = written.segments.join('.');
    if (name in bound) return bound[name] && { ...bound[name], nullable: bound[name].nullable || written.nullable };
    if (name.startsWith('$')) return null;
    const found = this.lookup(program, node, written.segments);
    if (!found) return null;
    return { ...found, nullable: written.nullable, args: written.args.map((arg) => this.resolveType(program, node, arg, bound)) };
  }

  library(program, name, args = []) {
    const found = this.lookup(program, null, [name]);
    return found && { ...found, args };
  }

  typeOfDeclaration(program, found, receiver) {
    const { declaration, node, file } = found;
    if (!declaration) return { node };
    if (found.kind === 'constructor') return { node, args: (receiver && receiver.args) || [] };
    const bound = { ...this.bindings(receiver), ...found.bound };
    if (declaration.type) return this.resolveType(program, node, declaration.type, bound);
    if (!(declaration.value > 0)) return null;
    if (program.cache.has(declaration)) return program.cache.get(declaration);
    program.cache.set(declaration, null);
    let type = this.typeOfExpression({ file, program, node }, declaration.stream, declaration.value);
    if (type && type.nullable && declaration.kind === 'local') type = this.provenPresent(file, declaration, type);
    program.cache.set(declaration, type);
    return type;
  }

  /**
   * The compiler proves some reads are always there (`rows[index]` under `index < rows.count()`). The code tells: a
   * local whose member is read with no check before it cannot be null. With neither a check nor such a read, unsure.
   */
  provenPresent(file, local, type) {
    const after = file.text.slice(local.e, local.scopeEnd);
    // `if ready(byte)` hands the value on, it does not check it.
    const checked = new RegExp(`\\b(?:crash|fallback|if|while|switch|and|or|not) ${local.name}(?=\\s*(?:$|\\n|\\r|\\{|and\\b|or\\b))`).exec(after);
    const read = new RegExp(`(?<![\\w.])${local.name}(?:\\.|\\[)`).exec(after);
    if (read && (!checked || read.index < checked.index)) return { ...type, nullable: false };
    return checked ? type : { ...type, unsure: true };
  }

  typeOfExpression(view, stream, start) {
    if (this.depth > 24) return null;
    this.depth++;
    try {
      const end = expressionEnd(stream, start);
      const operands = [start];
      for (let i = start; i < end; i++) {
        const t = stream[i];
        if (i === start && is(t, '<') && t.tagName !== undefined) break;
        if ((t.k === 'mark' || t.k === 'keyword') && !t.generic) {
          if (COMPARISONS.has(t.v)) return this.library(view.program, 'Boolean');
          if (i > operands[operands.length - 1] && ARITHMETIC.has(t.v)) operands.push(i + 1);
        }
        if (t.match > i) i = t.match;
      }
      if (is(stream[start], 'not')) return this.library(view.program, 'Boolean');
      if (operands.length > 1) return this.typeOfArithmetic(view, stream, operands, end);
      const { type } = this.chain(view, stream, start, end);
      return type && type.nullable && this.mayBeNarrowed(view, stream, start, end) ? { ...type, unsure: true } : type;
    } finally {
      this.depth--;
    }
  }

  /** The type its operands share; a written number takes the type of what stands beside it. Unsure of any other mix. */
  typeOfArithmetic(view, stream, operands, end) {
    const read = operands.map((from, i) => {
      const to = i + 1 < operands.length ? operands[i + 1] - 1 : end;
      return { type: this.chain(view, stream, from, to).type, written: stream[from].k === 'number' && to === from + 1 };
    });
    const nameOf = (r) => (r.type && r.type.node ? r.type.node.fullName : '');
    const text = read.find((r) => nameOf(r) === 'Spite.String');
    if (text) return { ...text.type, nullable: false };
    const strong = read.filter((r) => !r.written);
    const judged = strong.length ? strong : read;
    const first = judged[0].type;
    if (!first) return null;
    const alike = judged.every((r) => r.type && nameOf(r) === nameOf(judged[0])) && !(strong.length && read.some((r) => r.written && nameOf(r) === 'Spite.Float' && nameOf(judged[0]) !== 'Spite.Float'));
    return { ...first, nullable: false, unsure: !alike };
  }

  /** Whether a check written before this place could have proven the value is there, which its declaration cannot say. */
  mayBeNarrowed(view, stream, start, end) {
    const last = stream[end - 1];
    const f = this.functionAt(view.file, stream[start].s);
    if (!f || !last || is(last, ')')) return false;
    const { text } = view.file;
    const written = text.slice(stream[start].s, last.e);
    const before = text.slice(f.from, stream[start].s);
    return before.split('\n').some((line) => /\b(fallback|crash|if|while|switch)\b/.test(line) && line.includes(written));
  }

  /** Follows `a.b(c)[d].e` from `start`, stopping before `stop`; answers the type reached. */
  chain(view, stream, start, stop) {
    const { program, node } = view;
    let i = start;
    let type = null;
    const first = stream[i];
    if (!first || i >= stop) return { type };
    if (is(first, '-')) return this.chain(view, stream, start + 1, stop);
    if (is(first, '<') && first.tagName !== undefined) return { type: this.tagType(view, stream, first.tagName) };
    if (first.k === 'text') { type = this.library(program, 'String'); i++; }
    else if (first.k === 'number') { type = this.library(program, /[.eE]/.test(first.v) ? 'Float' : 'Integer'); i++; }
    else if (is(first, 'true') || is(first, 'false')) { type = this.library(program, 'Boolean'); i++; }
    else if (is(first, 'this')) { type = { node, args: [] }; i++; }
    else if (is(first, '(')) { type = this.typeOfExpression(view, stream, i + 1); i = (first.match || i) + 1; }
    else if (is(first, '[')) {
      const item = first.match > i + 1 ? this.typeOfExpression(view, stream, i + 1) : null;
      type = this.library(program, 'List', [item]);
      i = (first.match || i) + 1;
    } else if (is(first, '{')) {
      let colon = i + 1;
      while (colon < first.match && !is(stream[colon], ':')) colon++;
      if (stream[i + 1] && stream[i + 1].k !== 'name') {
        type = this.library(program, 'Dictionary', [this.typeOfExpression(view, stream, i + 1), colon < first.match ? this.typeOfExpression(view, stream, colon + 1) : null]);
      }
      i = (first.match || i) + 1;
    } else if (first.k === 'class') {
      const segments = [first.v];
      let found = this.lookup(program, node, segments);
      i++;
      while (i + 1 < stop && is(stream[i], '.') && stream[i + 1].k === 'class') {
        const longer = this.lookup(program, node, [...segments, stream[i + 1].v]);
        if (!longer) break;
        segments.push(stream[i + 1].v);
        found = longer;
        i += 2;
      }
      if (!found) return { type: null };
      type = { ...found, args: [], named: true };
      if (stream[i] && stream[i].generic && i < stop) {
        const written = readType(stream, i - 1)[0];
        type.args = written ? written.args.map((arg) => this.resolveType(program, node, arg)) : [];
        i = stream[i].match + 1;
      }
      if (i < stop && is(stream[i], '(')) { type = { ...type, named: false }; i = (stream[i].match || i) + 1; }
    } else if (first.k === 'name') {
      const found = this.bareName(view, first);
      i++;
      const called = i < stop && is(stream[i], '(') && !stream[i].nl;
      type = found.length ? this.typeOfUse(program, found[0], null, called) : null;
      if (called) i = (stream[i].match || i) + 1;
    } else {
      return { type: null };
    }
    while (i < stop && type) {
      const t = stream[i];
      if (is(t, '.') && isWord(stream[i + 1]) && i + 1 < stop) {
        const found = this.membersNamed(program, type, stream[i + 1].v);
        i += 2;
        const called = i < stop && is(stream[i], '(') && !stream[i].nl;
        // Every object answers `copy()` and `deep_copy()` with one of its own class.
        const copied = !found.length && called && /^(deep_)?copy$/.test(stream[i - 1].v);
        if (!copied) type = found.length ? this.typeOfUse(program, found[0], found[0].receiver || type, called) : null;
        if (called) i = (stream[i].match || i) + 1;
      } else if (is(t, '[') && !t.nl) {
        const found = this.membersNamed(program, type, 'get_at');
        type = found.length ? this.typeOfUse(program, found[0], type, true) : null;
        i = (t.match || i) + 1;
      } else {
        break;
      }
    }
    return { type };
  }

  typeOfUse(program, found, receiver, called) {
    const callable = found.declaration && found.declaration.parameters;
    if (found.kind === 'class') return { node: found.node, args: [], named: true };
    if (callable && !called && !found.read) return { functionValue: found };
    return this.typeOfDeclaration(program, found, receiver);
  }

  tagType(view, stream, start) {
    const first = stream[start];
    if (first.k !== 'class') {
      const found = this.tagFunction(view, first.v);
      return found.length ? this.typeOfDeclaration(view.program, found[0]) : null;
    }
    const segments = [first.v];
    for (let i = start + 1; is(stream[i], '.') && stream[i + 1] && stream[i + 1].tag === start; i += 2) segments.push(stream[i + 1].v);
    const found = this.lookup(view.program, view.node, segments);
    return found && { ...found, args: [] };
  }

  tagFunction(view, name) {
    const exact = this.own(view.node, name);
    return exact.length ? exact : this.own(view.node, `render_${name}`);
  }

  // ---- members

  own(node, name) {
    const found = [];
    for (const file of this.project.filesOf(node).reverse()) {
      for (const d of file.functions) if (d.name === name) found.push(this.found(node, file, d));
      for (const d of file.variables) if (d.name === name) found.push(this.found(node, file, d));
    }
    return found;
  }

  accessors(node, name) {
    return [...this.own(node, `get_${name}`), ...this.own(node, `set_${name}`)].map((f) => ({ ...f, read: true }));
  }

  /** Functions like `filter_member(member: AttributeDeclaration)` that answer a call such as `filter_alive()`. */
  templates(node, name) {
    const found = [];
    for (const file of this.project.filesOf(node)) {
      for (const f of file.functions) {
        const ranged = f.parameters.filter((p) => p.type && TEMPLATE_TYPES.has(p.type.segments[p.type.segments.length - 1]));
        if (!ranged.length) continue;
        let pattern = f.name;
        const names = [];
        for (const p of ranged) {
          const spelled = new RegExp(`(^|_)(${p.name}s?)(?=_|$)`).exec(pattern);
          if (!spelled) continue;
          pattern = pattern.replace(spelled[0], `${spelled[1]}(\\w+)`);
          names.push([p.name, spelled[2] !== p.name]);
        }
        const matched = names.length && new RegExp(`^${pattern}$`).exec(name);
        if (matched) found.push(this.found(node, file, f, { template: names.map(([n, plural], i) => [n, matched[i + 1], plural]), rank: pattern.length }));
      }
    }
    return found.sort((a, b) => b.rank - a.rank).slice(0, 1);
  }

  bindTemplate(program, found, type) {
    const element = type.args && type.args[0];
    if (!found.template || !element) return found;
    const bound = {};
    for (const [parameter, written, plural] of found.template) {
      const names = plural ? [written, written.replace(/ies$/, 'y'), written.replace(/es$/, ''), written.replace(/s$/, '')] : [written, `is_${written}`];
      for (const name of names) {
        const member = this.membersNamed(program, element, name)[0];
        if (!member || member.template) continue;
        bound[`${parameter}.class`] = this.typeOfDeclaration(program, member, element);
        break;
      }
    }
    return { ...found, bound };
  }

  membersNamed(program, type, name) {
    if (!type || this.depth > 24) return [];
    this.depth++;
    try {
      if (type.functionValue) return this.membersNamed(program, this.library(program, 'Function'), name);
      if (REFLECTION.has(name) && (type.declared || !this.own(type.node, name).length)) return this.reflected(program, type, name);
      if (type.declared) {
        const { declared, node, file } = type;
        if (declared.kind === 'type') {
          return declared.members.filter((m) => m.name === name).map((m) => this.found(node, file, m));
        }
        if (declared.kind === 'union') {
          return declared.members.flatMap((m) => {
            const one = this.resolveType(program, node, m.type);
            return this.membersNamed(program, one, name).map((f) => ({ ...f, receiver: one }));
          });
        }
        return this.membersNamed(program, this.library(program, 'EnumValue'), name);
      }
      const { node } = type;
      if (type.named) {
        const nested = /^[A-Z]/.test(name) && this.descend(node, [name]);
        if (nested) return this.asFound(nested);
      }
      const exact = this.own(node, name);
      if (exact.length) return exact;
      const accessors = this.accessors(node, name);
      if (accessors.length) return accessors;
      const template = this.templates(node, name).map((f) => this.bindTemplate(program, f, type));
      if (template.length) return template;
      const reflected = type.named && this.library(program, 'Class');
      return reflected && reflected.node !== node ? this.own(reflected.node, name) : [];
    } finally {
      this.depth--;
    }
  }

  /** `class`, `attributes`, `functions`: what every object and class answers without declaring it. */
  reflected(program, type, name) {
    if (name === 'class' && type.node && !type.declared) return this.classFound(type.node).slice(0, 1);
    const all = this.library(program, 'Class');
    if (!all) return [];
    return name === 'class' ? this.classFound(all.node) : this.own(all.node, name);
  }

  asFound(named) {
    return named.declared ? [this.found(named.node, named.file, named.declared)] : this.classFound(named.node);
  }

  localNamed(file, name, offset) {
    const f = this.functionAt(file, offset);
    if (!f) return null;
    const locals = f.locals.filter((l) => l.name === name && l.s <= offset && offset <= l.scopeEnd);
    return locals[locals.length - 1] || f.parameters.find((p) => p.name === name) || null;
  }

  bareName(view, token) {
    const { file, node, program } = view;
    const local = this.localNamed(file, token.v, token.s);
    if (local) return [this.found(node, file, local)];
    const exact = this.own(node, token.v);
    if (exact.length) return exact;
    const accessors = this.accessors(node, token.v);
    if (accessors.length) return accessors;
    if (REFLECTION.has(token.v)) return this.reflected(program, { node }, token.v);
    return this.templates(node, token.v).map((f) => this.bindTemplate(program, f, { node }));
  }

  /** Every member of the program with this name, for a receiver whose type is not known. */
  guess(program, name) {
    if (name.startsWith('_')) return [];
    if (REFLECTION.has(name)) return this.reflected(program, {}, name);
    const found = [];
    for (const node of new Set(program.nodes.values())) {
      if (!this.project.filesOf(node).some((f) => f.text.includes(name))) continue;
      found.push(...this.own(node, name), ...this.accessors(node, name));
      for (const file of this.project.filesOf(node)) {
        for (const t of file.types) if (t.kind === 'type') for (const m of t.members) if (m.name === name) found.push(this.found(node, file, m));
      }
      if (found.length > GUESS_LIMIT) return [];
    }
    return found.map((f) => ({ ...f, guess: true }));
  }

  chainStart(stream, at) {
    let i = at;
    while (i > 0 && is(stream[i - 1], '.')) {
      i -= 2;
      while (i >= 0) {
        const t = stream[i];
        const closes = is(t, ')') || is(t, ']') || is(t, '}') || (t.generic && is(t, '>'));
        if (!closes) break;
        if (t.match === undefined) return i;
        i = t.match;
        const before = stream[i - 1];
        const callee = before && !stream[i].nl && (before.k === 'name' || before.k === 'class' || is(before, ')') || is(before, ']') || (before.generic && is(before, '>')));
        if (!callee) return i;
        i--;
      }
      if (i < 0) return 0;
    }
    return i;
  }

  // ---- what stands under the cursor

  definitions(p, offset) {
    const view = this.view(p);
    const at = view && this.tokenAt(view.file, offset);
    return at ? this.define(view, at.stream, at.token) : [];
  }

  define(view, stream, token) {
    const { file, node, program } = view;
    const i = token.i;
    if (token.k === 'text') {
      const load = file.loads.find((l) => l.s - 1 === token.s);
      const target = load && this.loadedFile(file, load);
      return target ? [{ path: target, s: 0, e: 0, kind: 'class', name: load.path }] : [];
    }
    if (token.k === 'codegen') {
      const generic = file.generics.find((g) => g.name === token.v) || this.genericsOf(node).find((g) => g.name === token.v);
      const holder = generic && this.project.filesOf(node).find((f) => f.generics.includes(generic));
      return holder ? [this.found(node, holder, generic)] : [];
    }
    if (token.k === 'symbol') return this.defineSymbol(view, stream, token);
    if (is(token, 'this')) return this.classFound(node);
    if (!isWord(token) || token.k === 'keyword') return [];

    const declared = this.declarationAt(view, token);
    if (declared) return [declared];
    if (token.attributeOf !== undefined) {
      const type = this.tagType(view, stream, token.attributeOf);
      const members = this.membersNamed(program, type, token.v);
      if (members.length) return members;
      const called = this.tagFunction(view, stream[token.attributeOf].v)[0];
      const parameter = called && called.declaration.parameters && called.declaration.parameters.find((x) => x.name === token.v);
      if (parameter) return [this.found(called.node, called.file, parameter)];
      return type ? [] : this.guess(program, token.v);
    }
    if (token.tag !== undefined && token.k !== 'class') return this.tagFunction(view, token.v);

    if (is(stream[i - 1], '.')) {
      const start = this.chainStart(stream, i);
      if (token.k === 'class' && stream[start].k === 'class') {
        const segments = [];
        for (let j = start; j <= i; j += 2) segments.push(stream[j].v);
        const found = this.lookup(program, node, segments);
        if (found) return this.classUse(found, stream, i);
      }
      const { type } = this.chain(view, stream, start, i - 1);
      if (type) {
        const members = this.membersNamed(program, type, token.v);
        if (members.length) return members;
      }
      return this.guess(program, token.v);
    }
    if (token.k === 'class') {
      const found = this.lookup(program, node, [token.v]);
      if (found) return this.classUse(found, stream, i);
      return this.own(node, token.v);
    }
    // The key of an object literal such as `{ weapon: "bow" }`.
    const inBraces = token.parent >= 0 && is(stream[token.parent], '{') && is(stream[i + 1], ':');
    if (inBraces && !this.localNamed(file, token.v, token.s)) return this.guess(program, token.v);
    return this.bareName(view, token);
  }

  classUse(found, stream, i) {
    if (found.declared) return this.asFound(found);
    let next = i + 1;
    if (stream[next] && stream[next].generic) next = stream[next].match + 1;
    const made = is(stream[next], '(') ? this.constructorsOf(found.node) : [];
    return made.length ? made : this.classFound(found.node);
  }

  declarationAt(view, token) {
    const { file, node } = view;
    const at = (d) => d.s === token.s;
    for (const d of [...file.variables, ...file.generics]) if (at(d)) return this.found(node, file, d);
    for (const d of file.types) {
      if (at(d)) return this.found(node, file, d);
      const member = d.kind === 'type' && d.members.find(at);
      if (member) return this.found(node, file, member);
    }
    for (const f of file.functions) {
      if (at(f)) return this.found(node, file, f, nameKey(f.name) === nameKey(node.name) && /^[A-Z]/.test(f.name) ? { kind: 'constructor' } : {});
      const inner = [...f.parameters, ...f.locals].find(at);
      if (inner) return this.found(node, file, inner);
    }
    return null;
  }

  loadedFile(file, load) {
    const target = this.project.loadTarget(file.path, load.path);
    if (!target) return null;
    const own = path.join(target, path.basename(target) + '.spite');
    if (fs.existsSync(own)) return own;
    try {
      const first = fs.readdirSync(target).find((n) => n.endsWith('.spite'));
      return first ? path.join(target, first) : null;
    } catch {
      return null;
    }
  }

  // ---- enum values

  valuesIn(type, name) {
    if (!type || !type.declared) return [];
    if (type.declared.kind !== 'enum') return [];
    return type.declared.members.filter((m) => name === undefined || m.name === name).map((m) => this.found(type.node, type.file, m));
  }

  /** The type the place of `stream[i]` wants, read from what it is compared with, assigned to, passed to or returned from. */
  wantedType(view, stream, i) {
    const { program, node, file } = view;
    const before = stream[i - 1];
    if (!before) return null;
    if (before.k === 'mark' && ['==', '!=', '='].includes(before.v)) {
      const left = stream[i - 2];
      if (!left) return null;
      if (left.attributeOf !== undefined) {
        const owner = this.tagType(view, stream, left.attributeOf);
        const attribute = this.membersNamed(program, owner, left.v)[0] || this.define(view, stream, left)[0];
        return attribute ? this.settable(program, attribute, owner) : null;
      }
      const declared = before.v === '=' && [...file.variables, ...file.functions.flatMap((f) => f.locals)].find((v) => v.value === i && v.stream === stream);
      if (declared) return this.resolveType(program, node, declared.type);
      const last = left.match < left.i ? left.match : left.i;
      return this.chain(view, stream, this.chainStart(stream, is(left, ')') || is(left, ']') ? last - 1 : last), i - 1).type;
    }
    if (is(before, 'return')) {
      const f = this.functionAt(file, stream[i].s);
      return f && this.resolveType(program, node, f.type);
    }
    const open = stream[stream[i].parent];
    if (!open) return null;
    if (is(open, '{') && (before === open || stream[i].nl || is(before, ','))) {
      let j = open.i - 1;
      while (j > 0 && !stream[j].nl && !is(stream[j], 'switch')) j--;
      if (is(stream[j], 'switch')) return this.typeOfExpression(view, stream.slice(0, open.i), j + 1);
    }
    if (is(open, '(') && (before === open || is(before, ','))) {
      const call = this.callAt(view, stream, open.i, i);
      const parameter = call && call.parameters[call.active];
      return parameter ? this.resolveType(program, call.found.node, parameter.type, this.bindings(call.receiver)) : null;
    }
    return null;
  }

  settable(program, found, owner) {
    const d = found.declaration;
    if (d && d.parameters && d.parameters.length) return this.resolveType(program, found.node, d.parameters[0].type, this.bindings(owner));
    return this.typeOfDeclaration(program, found, owner);
  }

  defineSymbol(view, stream, token) {
    const { file, node, program } = view;
    for (const t of file.types) {
      const member = t.members.find((m) => m.s === token.s);
      if (member) return [this.found(node, file, member)];
    }
    const wanted = this.valuesIn(this.wantedType(view, stream, token.i), token.v);
    if (wanted.length) return wanted;
    const near = [];
    for (let up = node; up && up.parent; up = up.parent) {
      for (const f of this.project.filesOf(up)) for (const t of f.types) near.push(...this.valuesIn({ declared: t, node: up, file: f }, token.v));
      if (near.length) return near;
    }
    const all = [];
    for (const one of new Set(program.nodes.values())) {
      for (const f of this.project.filesOf(one)) if (f.text.includes(`'${token.v}'`)) for (const t of f.types) all.push(...this.valuesIn({ declared: t, node: one, file: f }, token.v));
    }
    return all.length > GUESS_LIMIT ? [] : all.map((f) => ({ ...f, guess: true }));
  }

  // ---- calls

  /** The function called by the parenthesis at `open`, and which argument `at` stands in. */
  callAt(view, stream, open, at) {
    let callee = open - 1;
    if (callee < 0 || stream[open].nl) return null;
    if (stream[callee].generic) callee = stream[callee].match - 1;
    const token = stream[callee];
    if (!isWord(token) || token.k === 'keyword' || is(stream[callee - 1], 'func')) return null;
    const found = this.define(view, stream, token).find((f) => f.declaration && f.declaration.parameters);
    if (!found) return null;
    const receiver = is(stream[callee - 1], '.') ? this.chain(view, stream, this.chainStart(stream, callee), callee - 1).type : null;
    // A template's own parameter is spelled in the call's name, never passed.
    const spelled = new Set((found.template || []).map(([name]) => name));
    let active = 0;
    for (let i = open + 1; i < at; i++) {
      if (stream[i].match > i) i = stream[i].match;
      else if (is(stream[i], ',')) active++;
    }
    return { found, receiver, active, parameters: found.declaration.parameters.filter((x) => !spelled.has(x.name)) };
  }

  callAround(p, offset) {
    const view = this.view(p);
    if (!view) return null;
    for (const stream of [...view.file.streams].reverse()) {
      if (!stream.length || stream[0].s > offset) continue;
      const open = stream.filter((t) => is(t, '(') && t.e <= offset && (t.match === undefined || stream[t.match].s >= offset)).pop();
      if (!open) continue;
      const next = stream.findIndex((t) => t.s >= offset);
      return this.callAt(view, stream, open.i, next < 0 ? stream.length : next);
    }
    return null;
  }

  // ---- uses

  references(p, offset, includeDeclaration = true) {
    const view = this.view(p);
    const at = view && this.tokenAt(view.file, offset);
    if (!at) return [];
    const targets = this.define(view, at.stream, at.token).filter((f) => !f.guess);
    if (!targets.length) return [];
    const keyOf = (f) => `${f.path}:${f.s}:${f.kind === 'class' || f.kind === 'constructor' ? 'class' : 'name'}`;
    const wanted = new Set(targets.map(keyOf));
    const classNodes = new Set(targets.filter((f) => f.kind === 'class' || f.kind === 'constructor').map((f) => f.node));
    const target = targets[0];
    const local = target.kind === 'local' || target.kind === 'parameter';
    const names = new Set(targets.map((f) => (f.kind === 'class' && f.node ? f.node.name : f.name)));
    for (const n of [...names]) {
      const accessor = /^[gs]et_(\w+)$/.exec(n);
      if (accessor) names.add(accessor[1]);
    }
    if (target.template) names.add(at.token.v);
    const keys = new Set([...names].map(nameKey));

    const uses = [];
    const files = local ? [view.file] : [...view.program.nodes.keys()].map((k) => this.project.file(k)).filter(Boolean);
    const spelled = classNodes.size ? null : [...names];
    for (const file of files) {
      if (spelled && !spelled.some((n) => file.text.includes(n))) continue;
      const node = view.program.nodes.get(fold(file.path));
      if (!node) continue;
      for (const stream of file.streams) {
        for (const token of stream) {
          if (token.k === 'mark' || token.k === 'text' || token.k === 'number' || token.k === 'keyword') continue;
          if (!(names.has(token.v) || (token.k === 'class' && keys.has(nameKey(token.v))))) continue;
          const found = this.define({ file, node, program: view.program }, stream, token);
          if (!found.some((f) => !f.guess && (wanted.has(keyOf(f)) || (f.node && classNodes.has(f.node) && (f.kind === 'class' || f.kind === 'constructor'))))) continue;
          const declares = targets.some((f) => f.path === file.path && f.s === token.s);
          const quote = token.k === 'symbol' ? 1 : 0;
          if (includeDeclaration || !declares) uses.push({ path: file.path, s: token.s + quote, e: token.e - quote, declares });
        }
      }
    }
    return uses;
  }

  // ---- words for people

  typeText(type) {
    if (!type) return '';
    const args = type.args.length ? `<${type.args.map((a) => this.typeText(a)).join(', ')}>` : '';
    return type.segments.join('.') + args + (type.nullable ? '?' : '');
  }

  resolvedText(type) {
    if (!type) return '';
    if (type.functionValue) return 'Function';
    const name = type.declared ? `${type.node.fullName}.${type.declared.name}` : type.node.fullName;
    const args = (type.args || []).filter(Boolean);
    return name.replace(/^Spite\./, '') + (args.length ? `<${args.map((a) => this.resolvedText(a)).join(', ')}>` : '') + (type.nullable ? '?' : '');
  }

  /** Whether a type is known whole, its arguments included, so it can be shown as a fact. */
  isCertain(type) {
    if (!type || type.unsure || type.functionValue || type.named || !(type.node || type.declared)) return false;
    const wanted = type.declared ? 0 : this.genericsOf(type.node).length;
    return (type.args || []).length >= wanted && (type.args || []).every((a) => this.isCertain(a));
  }

  /** Every variable whose type is left out and is not spelled on its own line, with that type. */
  unwrittenTypes(p) {
    const view = this.view(p);
    if (!view) return [];
    const { file, node, program } = view;
    const hints = [];
    for (const d of [...file.variables, ...file.functions.flatMap((f) => f.locals)]) {
      if (d.type || !(d.value > 0)) continue;
      const first = d.stream[d.value];
      const end = expressionEnd(d.stream, d.value);
      const type = this.typeOfDeclaration(program, this.found(node, file, d));
      if (!this.isCertain(type)) continue;
      const made = first && first.k === 'class' && is(d.stream[end - 1], ')') && file.text.slice(first.s).startsWith(this.shortName(view, type));
      if (!made) hints.push({ offset: d.e, text: this.shortName(view, type), name: d.name, s: d.s });
    }
    return hints;
  }

  /** A type as this file would write it: without the folders the file is in. */
  shortName(view, type) {
    let full = type.declared ? `${type.node.fullName}.${type.declared.name}` : type.node.fullName;
    if (type.declared && type.node === view.node) full = type.declared.name;
    for (let up = view.node; up && up.parent; up = up.parent) {
      if (full.startsWith(`${up.fullName}.`)) { full = full.slice(up.fullName.length + 1); break; }
    }
    const args = (type.args || []).filter(Boolean).map((a) => this.shortName(view, a));
    return full.replace(/^Spite\./, '') + (args.length ? `<${args.join(', ')}>` : '') + (type.nullable ? '?' : '');
  }

  // ---- colours

  colors(p, named) {
    const view = this.view(p);
    if (!view) return [];
    const found = [];
    for (const stream of view.file.streams) {
      for (const t of stream) {
        if (t.k !== 'text' || t.v.length > 60) continue;
        const written = t.v.slice(1, -1);
        const value = readColor(written, named);
        if (!value) continue;
        if (/^\s*[a-z]+\s*$/i.test(written)) {
          // "red" is a word like any other unless a colour is wanted there.
          const wanted = this.wantedType(view, stream, t.i);
          if (!wanted || !wanted.node || wanted.node.fullName !== 'Spite.Color') continue;
        }
        found.push({ s: t.s + 1, e: t.e - 1, value });
      }
    }
    return found;
  }

  signature(program, found) {
    const d = found.declaration;
    if (!d) return `# class\n${found.name}`;
    if (d.parameters) {
      const parameters = d.parameters.map((x) => x.name + (x.type ? `: ${this.typeText(x.type)}` : '')).join(', ');
      return `func ${d.name}(${parameters})${d.type ? `: ${this.typeText(d.type)}` : ''}`;
    }
    if (d.kind === 'value') return `enum ${d.owner.name}\n'${d.name}'`;
    if (d.kind === 'generic') return `generic ${d.name}${d.type ? `: ${this.typeText(d.type)}` : ''}`;
    if (d.members) {
      const lines = d.members.map((m) => `    ${d.kind === 'enum' ? `'${m.name}'` : m.name}${d.kind === 'type' && m.type ? `: ${this.typeText(m.type)}` : ''}`);
      return `${d.kind} ${d.name} {\n${lines.slice(0, 12).join('\n')}${lines.length > 12 ? '\n    # ...' : ''}\n}`;
    }
    const read = d.type ? null : this.typeOfDeclaration(program, found);
    const type = d.type ? this.typeText(d.type) : read && !read.unsure ? this.resolvedText(read) : '';
    return `${d.kind === 'parameter' ? '' : 'var '}${d.name}${type ? `: ${type}` : ''}`;
  }

  documentation(found) {
    const d = found.declaration;
    return d && found.file && d.kind !== 'parameter' ? commentAbove(found.file, d.from === undefined ? d.s : d.from) : '';
  }

  // ---- completion

  membersOf(program, type, own) {
    const out = new Map();
    const put = (found, name) => { if (!out.has(name || found.name)) out.set(name || found.name, { ...found, label: name || found.name }); };
    if (!type) return [];
    if (type.functionValue) return this.membersOf(program, this.library(program, 'Function'), false);
    if (type.declared) {
      const { declared, node, file } = type;
      if (declared.kind === 'type') declared.members.forEach((m) => put(this.found(node, file, m)));
      if (declared.kind === 'union') declared.members.forEach((m) => this.membersOf(program, this.resolveType(program, node, m.type), false).forEach((f) => put(f, f.label)));
      if (declared.kind === 'enum') return this.membersOf(program, this.library(program, 'EnumValue'), false);
      return [...out.values()];
    }
    const { node } = type;
    if (type.named) {
      for (const child of node.children.values()) put({ kind: 'class', name: child.name, node: child, declaration: null });
      for (const file of this.project.filesOf(node)) for (const t of file.types) put(this.found(node, file, t));
    }
    for (const file of this.project.filesOf(node)) {
      for (const d of [...file.variables, ...file.functions]) {
        if (d.name.startsWith('_') && !own) continue;
        if (d.parameters && /^[A-Z]/.test(d.name) && nameKey(d.name) === nameKey(node.name)) continue;
        const accessor = d.parameters && /^get_(\w+)$/.exec(d.name);
        if (accessor && !d.parameters.length) put({ ...this.found(node, file, d), kind: 'attribute' }, accessor[1]);
        else put(this.found(node, file, d));
      }
    }
    return [...out.values()];
  }

  visibleClasses(view) {
    const out = new Map();
    const put = (found) => { if (!out.has(found.name)) out.set(found.name, { ...found, label: found.name }); };
    const childrenOf = (node) => {
      for (const file of this.project.filesOf(node)) for (const t of file.types) put(this.found(node, file, t));
      for (const child of node.children.values()) put({ kind: 'class', name: child.name, node: child, declaration: null });
    };
    for (let up = view.node; up && up.parent; up = up.parent) childrenOf(up);
    const library = view.program.top.children.get('spite');
    if (library) childrenOf(library);
    childrenOf(view.program.top);
    return [...out.values()];
  }

  completions(p, offset) {
    const view = this.view(p);
    if (!view) return { items: [] };
    const { file, program, node } = view;
    if (file.comments.some((c) => c.s < offset && offset <= c.e)) return { items: [] };
    let stream = null;
    for (const s of file.streams) if (s.length && s[0].s <= offset && offset <= s[s.length - 1].e + 1) stream = s;
    stream = stream || file.tokens;
    let at = stream.length - 1;
    while (at >= 0 && stream[at].s >= offset) at--;
    const current = stream[at];
    if (current && current.k === 'symbol') return { items: this.valuesIn(this.wantedType(view, stream, at), undefined).map((f) => ({ ...f, label: f.name })), symbols: true };
    if (current && current.k === 'text' && offset < current.e) return { items: [] };
    const typing = isWord(current) && current.e >= offset;
    const before = typing ? at - 1 : at;
    if (is(stream[before], '.')) {
      const stub = { v: '', k: 'name', i: before + 1 };
      const start = this.chainStart([...stream.slice(0, before + 1), stub], before + 1);
      const { type } = this.chain(view, stream, start, before);
      return { items: this.membersOf(program, type, is(stream[start], 'this') && start === before - 1), member: true };
    }
    const tag = typing && current.attributeOf;
    if (tag !== undefined && tag !== false) return { items: this.membersOf(program, this.tagType(view, stream, tag), false), member: true };
    const classes = this.visibleClasses(view);
    if (is(stream[before], ':') || is(stream[before], '<')) return { items: classes };
    const f = this.functionAt(file, offset);
    const locals = f ? [...f.parameters, ...f.locals.filter((l) => l.s < offset && offset <= l.scopeEnd)].map((d) => ({ ...this.found(node, file, d), label: d.name })) : [];
    return { items: [...locals, ...this.membersOf(program, { node, args: [] }, true), ...classes], keywords: true };
  }
}

module.exports = { Analysis };
