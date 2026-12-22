'use strict';
// Knows which files make a program: folders are classes, `load` lines add roots, the library is the root `Spite`.
const fs = require('fs');
const path = require('path');
const { SourceFile } = require('./parser');

const SYSTEMS = { win32: 'windows', darwin: 'mac', linux: 'linux' };
const fold = process.platform === 'linux' ? (p) => p : (p) => p.toLowerCase();
const normal = (p) => path.resolve(p);
/** `XYPlot`, `XyPlot` and `xy_plot` name one class. */
const nameKey = (name) => name.replace(/_/g, '').toLowerCase();
const pascal = (name) => name.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
const inside = (dir, file) => fold(file).startsWith(fold(dir) + path.sep);

class ClassNode {
  constructor(name, parent) {
    this.name = name;
    this.parent = parent;
    this.children = new Map();
    this.paths = [];
  }
  child(name) {
    const key = nameKey(name);
    let found = this.children.get(key);
    if (!found) this.children.set(key, (found = new ClassNode(pascal(name), this)));
    return found;
  }
  get fullName() {
    return this.parent && this.parent.parent ? `${this.parent.fullName}.${this.name}` : this.name;
  }
}

class Project {
  constructor(options = {}) {
    this.files = new Map();
    this.scanned = new Set();
    this.programs = new Map();
    this.libraryPath = options.libraryPath || null;
    this.boundaries = (options.boundaries || []).map(normal);
    this.targets = null;
  }

  // ---- files

  file(p) { return this.files.get(fold(normal(p))); }

  update(p, text) {
    p = normal(p);
    const old = this.files.get(fold(p));
    if (old && old.text === text) return old;
    const file = new SourceFile(p, text);
    this.files.set(fold(p), file);
    const loadsOf = (f) => f.loads.map((l) => l.path).join('\n');
    if (!old || loadsOf(old) !== loadsOf(file)) this.restructure();
    else for (const program of this.programs.values()) program.cache.clear();
    return file;
  }

  remove(p) {
    p = fold(normal(p));
    for (const key of [...this.files.keys()]) if (key === p || key.startsWith(p + path.sep)) this.files.delete(key);
    this.restructure();
  }

  restructure() {
    this.programs.clear();
    this.targets = null;
  }

  readFromDisk(p) {
    if (this.file(p)) return;
    try { this.update(p, fs.readFileSync(p, 'utf8')); } catch { /* gone since it was listed */ }
  }

  scan(dir) {
    dir = normal(dir);
    if (this.scanned.has(fold(dir))) return;
    this.scanned.add(fold(dir));
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') this.scan(full);
      } else if (entry.name.endsWith('.spite')) {
        this.readFromDisk(full);
      }
    }
  }

  // ---- roots

  /** The folder a `load` names, or null. A pinned repository is read from its checkout, else from the compiler's copy. */
  loadTarget(fromFile, written) {
    const dir = path.dirname(fromFile);
    const pin = /^(.*?)@([0-9a-f]{7,40})(?:\/(.*))?$/.exec(written);
    if (!pin) return written ? path.resolve(dir, written) : null;
    const [, repository, commit, folder = ''] = pin;
    if (/^\.\.?\//.test(repository)) {
      const checkout = path.resolve(dir, repository, folder);
      if (fs.existsSync(checkout)) return checkout;
    }
    const name = path.basename(repository).replace(/\.git$/, '');
    for (let up = dir; ; up = path.dirname(up)) {
      const copies = path.join(up, '.spite', 'git');
      if (fs.existsSync(copies)) {
        for (const entry of fs.readdirSync(copies)) {
          const copy = path.join(copies, entry, commit, folder);
          if (entry.startsWith(name + '_') && fs.existsSync(copy)) return copy;
        }
      }
      if (path.dirname(up) === up) return null;
    }
  }

  /** Every loaded folder, with the files that load it. */
  loadTargets() {
    if (this.targets) return this.targets;
    this.targets = new Map();
    for (const file of this.files.values()) {
      for (const load of file.loads) {
        const target = this.loadTarget(file.path, load.path);
        if (!target) continue;
        const key = fold(target);
        if (!this.targets.has(key)) this.targets.set(key, { dir: target, from: [] });
        this.targets.get(key).from.push(file.path);
      }
    }
    return this.targets;
  }

  /** The library folder a file belongs to when it is a file of a standard library. */
  libraryOf(p) {
    const m = /^(.*)[\\/](?:common|windows|linux|mac)[\\/]spite[\\/]/i.exec(p);
    return m && fs.existsSync(path.join(m[1], 'common', 'spite', 'string.spite')) ? m[1] : null;
  }

  rootOf(p) {
    const targets = this.loadTargets();
    let entry = null;
    for (let dir = path.dirname(p); ; dir = path.dirname(dir)) {
      if (targets.has(fold(dir))) return dir;
      // A drive has no name, so a `.spite` build folder on it would pass for its entry file.
      if (path.basename(dir) && fs.existsSync(path.join(dir, path.basename(dir) + '.spite'))) entry = dir;
      if (path.dirname(dir) === dir || this.boundaries.some((b) => fold(b) === fold(dir)) || fs.existsSync(path.join(dir, '.git'))) break;
    }
    return entry || path.dirname(p);
  }

  /** The entry folder whose program holds this file: its own root, or the nearest program that loads that root. */
  entryOf(p) {
    const own = this.rootOf(p);
    const targets = this.loadTargets();
    const seen = new Set([fold(own)]);
    const queue = [own];
    const entries = [];
    while (queue.length) {
      const root = queue.shift();
      const loaded = targets.get(fold(root));
      const from = loaded ? loaded.from.filter((f) => !inside(root, f)) : [];
      if (!from.length) entries.push(root);
      for (const loader of from) {
        const next = this.rootOf(loader);
        if (!seen.has(fold(next))) { seen.add(fold(next)); queue.push(next); }
      }
    }
    const shared = (dir) => {
      const a = fold(dir).split(path.sep);
      const b = fold(p).split(path.sep);
      let n = 0;
      while (n < a.length && a[n] === b[n]) n++;
      return n;
    };
    return entries.sort((a, b) => shared(b) - shared(a) || a.length - b.length)[0] || own;
  }

  programOf(p) {
    p = normal(p);
    const library = this.libraryOf(p);
    const own = library ? path.join(library, path.relative(library, p).split(path.sep)[0], 'spite') : this.rootOf(p);
    const entry = library ? path.join(library, 'common', 'spite') : this.entryOf(p);
    const key = fold(entry) + '|' + fold(own);
    if (this.programs.has(key)) return this.programs.get(key);
    let program;
    // Reading a root can bring in new loads, which moves the roots: build again until nothing new was read.
    for (let round = 0; round < 6; round++) {
      const before = this.files.size;
      program = this.build(entry, own, library || this.libraryPath);
      if (this.files.size === before) break;
    }
    this.programs.set(key, program);
    return program;
  }

  build(entry, own, library) {
    const roots = [];
    const seen = new Set();
    const add = (dir, name) => {
      if (seen.has(fold(dir))) return;
      seen.add(fold(dir));
      this.scan(dir);
      const files = [...this.files.values()].filter((f) => inside(dir, f.path));
      roots.push({ dir, name: name || path.basename(dir), files });
      for (const file of files) {
        for (const load of file.loads) {
          const target = this.loadTarget(file.path, load.path);
          if (target && fs.existsSync(target)) add(target);
        }
      }
    };
    if (library) {
      const written = inside(library, own) ? path.relative(library, own).split(path.sep)[0] : 'common';
      const system = written === 'common' ? SYSTEMS[process.platform] || 'linux' : written;
      for (const part of ['common', system]) {
        const dir = path.join(library, part, 'spite');
        if (fs.existsSync(dir)) add(dir, 'spite');
      }
    }
    add(entry);
    add(own);

    const program = { entry, roots, top: new ClassNode('', null), nodes: new Map(), cache: new Map() };
    const rootNames = new Set(roots.map((r) => nameKey(r.name)));
    for (const root of roots) {
      const rootNode = program.top.child(root.name);
      for (const file of root.files) {
        // A loaded folder inside this one is a root of its own, never a class of this one.
        if (roots.some((other) => other !== root && inside(root.dir, other.dir) && inside(other.dir, file.path))) continue;
        const parts = path.relative(root.dir, file.path).split(path.sep);
        const last = parts.pop().slice(0, -'.spite'.length);
        // A folder named like another loaded root reopens that root's classes.
        let node = rootNode;
        if (parts.length && nameKey(parts[0]) !== nameKey(root.name) && rootNames.has(nameKey(parts[0]))) {
          node = program.top.child(parts.shift());
        }
        for (const part of parts) node = node.child(part);
        if (nameKey(last) !== nameKey(node.name)) node = node.child(last);
        node.paths.push(file.path);
        program.nodes.set(fold(file.path), node);
      }
    }
    return program;
  }

  nodeOf(program, p) { return program.nodes.get(fold(normal(p))) || null; }
  filesOf(node) { return node.paths.map((p) => this.file(p)).filter(Boolean); }
}

/** Looks for a standard library: the folder set by hand, one beside the compiler on the PATH, or one in the workspace. */
function findLibrary(configured, folders = []) {
  const good = (dir) => !!dir && fs.existsSync(path.join(dir, 'common', 'spite', 'string.spite'));
  if (configured) return good(configured) ? normal(configured) : null;
  const starts = [...folders];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && ['spite.exe', 'spite'].some((n) => fs.existsSync(path.join(dir, n)))) starts.push(dir);
  }
  for (const start of starts) {
    for (let dir = normal(start); ; dir = path.dirname(dir)) {
      for (const name of ['', 'standard_library', 'spite_standard_library', 'spite_compiler/standard_library']) {
        if (good(path.join(dir, name))) return path.join(dir, name);
      }
      if (path.dirname(dir) === dir) break;
    }
  }
  return null;
}

module.exports = { Project, findLibrary, nameKey, pascal, fold };
