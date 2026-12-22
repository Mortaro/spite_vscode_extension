'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { Project, findLibrary, fold, pascal } = require('./project');
const { Analysis } = require('./analysis');
const { KEYWORDS, parse } = require('./parser');
const { linkedSection } = require('./notes');
const { namedColors } = require('./colors');
const { registerRun } = require('./run');
const { registerCheck } = require('./check');

const SPITE = { language: 'spite', scheme: 'file' };
const Kinds = vscode.SymbolKind;
const SYMBOLS = {
  class: Kinds.Class, constructor: Kinds.Constructor, function: Kinds.Method, attribute: Kinds.Field, enum: Kinds.Enum,
  value: Kinds.EnumMember, union: Kinds.Interface, type: Kinds.Interface, generic: Kinds.TypeParameter, member: Kinds.Class,
};
const Items = vscode.CompletionItemKind;
const ITEMS = {
  class: Items.Class, function: Items.Method, attribute: Items.Field, enum: Items.Enum, value: Items.EnumMember,
  union: Items.Interface, type: Items.Interface, local: Items.Variable, parameter: Items.Variable, generic: Items.TypeParameter,
};

function activate(context) {
  const settings = () => vscode.workspace.getConfiguration('spite');
  const folders = () => (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
  let project;
  let analysis;
  let generation = 0;
  let named = new Map();
  const read = new vscode.EventEmitter();
  context.subscriptions.push(read);

  const isSpite = (document) => document.languageId === 'spite' && document.uri.scheme === 'file';
  const sync = (document) => { if (isSpite(document)) project.update(document.uri.fsPath, document.getText()); };

  async function start() {
    const mine = ++generation;
    project = new Project({ libraryPath: findLibrary(settings().get('standardLibraryPath'), folders()), boundaries: folders() });
    analysis = new Analysis(project);
    named = new Map();
    if (project.libraryPath) {
      try { named = namedColors(fs.readFileSync(path.join(project.libraryPath, 'common', 'spite', 'color.spite'), 'utf8')); } catch { /* a library with no Color */ }
    }
    vscode.workspace.textDocuments.forEach(sync);
    // The whole workspace is read in the background: it tells which programs load a folder, and feeds the symbol search.
    const found = await vscode.workspace.findFiles('**/*.spite', settings().get('index.exclude') || undefined, settings().get('index.maximumFiles'));
    for (let i = 0; i < found.length && mine === generation; i++) {
      project.readFromDisk(found[i].fsPath);
      if (i % 40 === 39) await new Promise((resolve) => setImmediate(resolve));
    }
    if (mine === generation) read.fire();
  }
  start();

  const textOf = (p) => {
    const file = project.file(p);
    if (file) return file.text;
    try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
  };
  const lineStarts = new WeakMap();
  const positionIn = (p, offset) => {
    const file = project.file(p);
    if (!file) return new vscode.Position(0, 0);
    let starts = lineStarts.get(file);
    if (!starts) {
      starts = [0];
      for (let i = file.text.indexOf('\n'); i >= 0; i = file.text.indexOf('\n', i + 1)) starts.push(i + 1);
      lineStarts.set(file, starts);
    }
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle; else high = middle - 1;
    }
    return new vscode.Position(low, offset - starts[low]);
  };
  const rangeIn = (p, s, e) => new vscode.Range(positionIn(p, s), positionIn(p, e));
  const location = (f) => new vscode.Location(vscode.Uri.file(f.path), rangeIn(f.path, f.s, f.e));
  const unique = (list) => [...new Map(list.map((f) => [`${fold(f.path)}:${f.s}`, f])).values()];
  const add = (...disposables) => context.subscriptions.push(...disposables);

  add(vscode.languages.registerDefinitionProvider(SPITE, {
    provideDefinition(document, position) {
      sync(document);
      return unique(analysis.definitions(document.uri.fsPath, document.offsetAt(position))).map(location);
    },
  }));

  add(vscode.languages.registerTypeDefinitionProvider(SPITE, {
    provideTypeDefinition(document, position) {
      sync(document);
      const view = analysis.view(document.uri.fsPath);
      const found = view && analysis.definitions(document.uri.fsPath, document.offsetAt(position))[0];
      const type = found && analysis.typeOfDeclaration(view.program, found);
      return type && !type.functionValue ? unique(analysis.asFound(type)).map(location) : [];
    },
  }));

  add(vscode.languages.registerReferenceProvider(SPITE, {
    provideReferences(document, position, { includeDeclaration }) {
      vscode.workspace.textDocuments.forEach(sync);
      return analysis.references(document.uri.fsPath, document.offsetAt(position), includeDeclaration).map(location);
    },
  }));

  add(vscode.languages.registerRenameProvider(SPITE, {
    prepareRename(document, position) {
      sync(document);
      const found = analysis.definitions(document.uri.fsPath, document.offsetAt(position))[0];
      if (!found || !['local', 'parameter'].includes(found.kind)) {
        throw new Error('Only local variables and parameters can be renamed: other names may be spelled inside template calls.');
      }
      return document.getWordRangeAtPosition(position);
    },
    provideRenameEdits(document, position, name) {
      if (!/^[a-z_]\w*$/.test(name) || KEYWORDS.has(name)) throw new Error(`'${name}' is not a snake_case name Spite accepts.`);
      const edit = new vscode.WorkspaceEdit();
      for (const use of analysis.references(document.uri.fsPath, document.offsetAt(position))) {
        edit.replace(document.uri, rangeIn(use.path, use.s, use.e), name);
      }
      return edit;
    },
  }));

  add(vscode.languages.registerHoverProvider(SPITE, {
    provideHover(document, position) {
      sync(document);
      const view = analysis.view(document.uri.fsPath);
      const all = unique(analysis.definitions(document.uri.fsPath, document.offsetAt(position)));
      if (!view || !all.length) return null;
      const found = all[0];
      const text = new vscode.MarkdownString();
      text.appendCodeblock(analysis.signature(view.program, found), 'spite');
      const words = analysis.documentation(found);
      const section = words && linkedSection(found.path, words);
      if (section && section.text) text.appendMarkdown(`\n\n${section.text}`);
      if (found.node && !['local', 'parameter', 'class'].includes(found.kind)) text.appendMarkdown(`\n\n*in* \`${found.node.fullName}\``);
      if (found.guess && all.length > 1) text.appendMarkdown(`\n\n*The type here is not known: one of ${all.length} members with this name.*`);
      return new vscode.Hover(text);
    },
  }));

  add(vscode.languages.registerDocumentSymbolProvider(SPITE, {
    provideDocumentSymbols(document) {
      sync(document);
      const p = document.uri.fsPath;
      const file = project.file(p);
      const make = (d, kind) => {
        const whole = rangeIn(p, d.from === undefined ? d.s : d.from, d.to || d.e);
        const detail = d.type ? analysis.typeText(d.type) : '';
        return new vscode.DocumentSymbol(d.name, detail, SYMBOLS[kind || d.kind] || Kinds.Variable, whole, rangeIn(p, d.s, d.e));
      };
      const types = file.types.map((t) => {
        const symbol = make(t);
        symbol.children = t.members.map((m) => make(m));
        return symbol;
      });
      const functions = file.functions.map((f) => make(f, /^[A-Z]/.test(f.name) ? 'constructor' : 'function'));
      return [...file.generics.map((g) => make(g)), ...types, ...file.variables.map((v) => make(v)), ...functions];
    },
  }));

  add(vscode.languages.registerWorkspaceSymbolProvider({
    provideWorkspaceSymbols(query) {
      const letters = query.toLowerCase().replace(/[_\s]/g, '');
      if (!letters) return [];
      const fits = (name) => {
        let at = 0;
        for (const c of name.toLowerCase()) if (c === letters[at]) at++;
        return at === letters.length;
      };
      const out = [];
      for (const file of project.files.values()) {
        const owner = pascal(path.basename(file.path, '.spite'));
        const put = (d, kind) => out.push(new vscode.SymbolInformation(d.name, kind, owner, location({ path: file.path, s: d.s, e: d.e })));
        if (fits(owner)) out.push(new vscode.SymbolInformation(owner, Kinds.Class, vscode.workspace.asRelativePath(path.dirname(file.path)), location({ path: file.path, s: 0, e: 0 })));
        for (const d of file.outline()) if (fits(d.name)) put(d, SYMBOLS[d.kind]);
        if (out.length > 2000) break;
      }
      return out;
    },
  }));

  add(vscode.languages.registerDocumentLinkProvider(SPITE, {
    provideDocumentLinks(document) {
      sync(document);
      const file = project.file(document.uri.fsPath);
      const links = [];
      const link = (s, e, target, tooltip) => {
        const made = new vscode.DocumentLink(new vscode.Range(document.positionAt(s), document.positionAt(e)), target);
        made.tooltip = tooltip;
        links.push(made);
      };
      for (const load of file.loads) {
        const target = analysis.loadedFile(file, load);
        if (target) link(load.s, load.e, vscode.Uri.file(target), 'Open the loaded folder\'s class');
      }
      for (const comment of file.comments) {
        const section = linkedSection(file.path, file.text.slice(comment.s, comment.e));
        if (section) link(comment.s + section.s, comment.s + section.e, vscode.Uri.file(section.path).with({ fragment: `L${section.line + 1}` }), 'Open the section');
      }
      return links;
    },
  }));

  add(vscode.languages.registerSignatureHelpProvider(SPITE, {
    provideSignatureHelp(document, position) {
      sync(document);
      const call = analysis.callAround(document.uri.fsPath, document.offsetAt(position));
      if (!call) return null;
      const d = call.found.declaration;
      const parameters = call.parameters.map((x) => `${x.name}${x.type ? `: ${analysis.typeText(x.type)}` : ''}`);
      const information = new vscode.SignatureInformation(`${d.name}(${parameters.join(', ')})${d.type ? `: ${analysis.typeText(d.type)}` : ''}`);
      information.parameters = parameters.map((label) => new vscode.ParameterInformation(label));
      const help = new vscode.SignatureHelp();
      help.signatures = [information];
      help.activeSignature = 0;
      help.activeParameter = Math.min(call.active, Math.max(0, parameters.length - 1));
      return help;
    },
  }, '(', ','));

  add(vscode.languages.registerCompletionItemProvider(SPITE, {
    provideCompletionItems(document, position) {
      sync(document);
      const view = analysis.view(document.uri.fsPath);
      if (!view) return [];
      const { items, keywords } = analysis.completions(document.uri.fsPath, document.offsetAt(position));
      const out = items.map((f) => {
        const item = new vscode.CompletionItem(f.label, ITEMS[f.kind] || Items.Variable);
        if (f.declaration) {
          const d = f.declaration;
          item.detail = d.members ? d.kind : analysis.signature(view.program, f).split('\n')[0];
        }
        return item;
      });
      if (keywords) for (const word of KEYWORDS) out.push(new vscode.CompletionItem(word, Items.Keyword));
      return out;
    },
  }, '.', '\'', ':', '<'));

  add(vscode.languages.registerInlayHintsProvider(SPITE, {
    onDidChangeInlayHints: read.event,
    provideInlayHints(document, range) {
      if (!settings().get('typeHints.enabled')) return [];
      sync(document);
      return analysis.unwrittenTypes(document.uri.fsPath)
        .map((h) => new vscode.InlayHint(document.positionAt(h.offset), `: ${h.text}`, vscode.InlayHintKind.Type))
        .filter((h) => range.contains(h.position));
    },
  }));

  add(vscode.languages.registerColorProvider(SPITE, {
    provideDocumentColors(document) {
      sync(document);
      return analysis.colors(document.uri.fsPath, named)
        .map((c) => new vscode.ColorInformation(new vscode.Range(document.positionAt(c.s), document.positionAt(c.e)), new vscode.Color(...c.value)));
    },
    // The swatch only shows the colour: picking another one leaves the text as it is written.
    provideColorPresentations: (_, { document, range }) => [new vscode.ColorPresentation(document.getText(range))],
  }));

  // ---- quiet guards

  let quiet;
  const makeQuiet = () => {
    if (quiet) quiet.dispose();
    const opacity = Math.min(1, Math.max(0.1, settings().get('mutedGuards.opacity')));
    quiet = settings().get('mutedGuards.enabled') ? vscode.window.createTextEditorDecorationType({ opacity: String(opacity) }) : null;
  };
  const paint = (editor) => {
    if (!editor || !quiet || editor.document.languageId !== 'spite') return;
    const { document } = editor;
    const file = isSpite(document) ? project.update(document.uri.fsPath, document.getText()) : parse(document.getText());
    editor.setDecorations(quiet, file.guards.map((g) => new vscode.Range(document.positionAt(g.s), document.positionAt(g.e))));
  };
  const paintAll = () => vscode.window.visibleTextEditors.forEach(paint);
  makeQuiet();
  paintAll();
  add({ dispose: () => quiet && quiet.dispose() });

  let waiting;
  add(
    vscode.window.onDidChangeVisibleTextEditors(paintAll),
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (document.languageId !== 'spite') return;
      clearTimeout(waiting);
      waiting = setTimeout(paintAll, 80);
    }),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration('spite.mutedGuards')) { makeQuiet(); paintAll(); }
      if (change.affectsConfiguration('spite.standardLibraryPath') || change.affectsConfiguration('spite.index')) start();
      if (change.affectsConfiguration('spite.typeHints') || change.affectsConfiguration('spite.runButtons') || change.affectsConfiguration('spite.runConfigurations')) read.fire();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(start),
    vscode.commands.registerCommand('spite.toggleTypeHints', () => settings().update('typeHints.enabled', !settings().get('typeHints.enabled'), vscode.ConfigurationTarget.Global)),
    vscode.commands.registerCommand('spite.toggleMutedGuards', () => {
      const enabled = settings().get('mutedGuards.enabled');
      return settings().update('mutedGuards.enabled', !enabled, vscode.ConfigurationTarget.Global);
    }),
  );

  // ---- files changing on the disk

  const watcher = vscode.workspace.createFileSystemWatcher('**/*.spite');
  const changed = (uri) => {
    // An open document is read from the editor; the compiler's own folder is only read when a pin names it.
    if (uri.fsPath.includes(`${path.sep}.spite${path.sep}`)) return;
    if (vscode.workspace.textDocuments.some((d) => d.isDirty && fold(d.uri.fsPath) === fold(uri.fsPath))) return;
    fs.readFile(uri.fsPath, 'utf8', (error, text) => { if (!error) project.update(uri.fsPath, text); });
  };
  add(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete((uri) => project.remove(uri.fsPath)));
  add(vscode.workspace.onDidDeleteFiles(({ files }) => files.forEach((uri) => project.remove(uri.fsPath))));
  add(vscode.workspace.onDidRenameFiles(({ files }) => files.forEach(({ oldUri }) => project.remove(oldUri.fsPath))));

  registerRun(context, { settings, sync, projectNow: () => project, ready: read.event });
  registerCheck(context, { settings, entryOf: (p) => { project.readFromDisk(p); return project.entryOf(p); }, textOf });
  
}

module.exports = { activate, deactivate() {} };
