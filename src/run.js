'use strict';
// Run buttons above a program's entry function, and links on the places a crash report names.
const vscode = require('vscode');
const path = require('path');
const { fold, nameKey } = require('./project');
const { readPlaces, resolvePlace } = require('./places');

function registerRun(context, { settings, projectNow, sync, ready }) {
  let lastRun = null;

  const configurations = (folder) => [
    { name: 'Run', arguments: [], tooltip: 'spite: the development build, which swaps in the files you save' },
    { name: 'Run release', arguments: ['--release'], tooltip: 'spite --release: the optimised build' },
    ...settings().get('runConfigurations').filter((c) => c && c.name && (!c.program || c.program === path.basename(folder)))
      .map((c) => ({ name: String(c.name), arguments: (c.arguments || []).map(String), tooltip: `spite ${(c.arguments || []).join(' ')}` })),
  ];

  /** The folder of the program whose entry file this is, or null. */
  const entryFolder = (p) => {
    const folder = path.dirname(p);
    if (nameKey(path.basename(p, '.spite')) !== nameKey(path.basename(folder))) return null;
    const project = projectNow();
    return !project.libraryOf(p) && fold(project.entryOf(p)) === fold(folder) ? folder : null;
  };

  async function run(folder, configuration) {
    if (!vscode.workspace.isTrusted) {
      vscode.window.showInformationMessage('Running a program needs a trusted workspace.');
      return;
    }
    for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.languageId === 'spite') await document.save();
    const name = `${path.basename(folder)}: ${configuration.name}`;
    const same = (task) => task.definition.type === 'spite' && task.definition.folder === folder && task.definition.name === configuration.name;
    const running = vscode.tasks.taskExecutions.filter((e) => same(e.task));
    for (const execution of running) {
      const ended = new Promise((resolve) => {
        const listening = vscode.tasks.onDidEndTask((e) => { if (e.execution === execution) { listening.dispose(); resolve(); } });
        setTimeout(() => { listening.dispose(); resolve(); }, 3000);
      });
      execution.terminate();
      await ended;
    }
    const command = settings().get('compilerPath') || 'spite';
    const task = new vscode.Task({ type: 'spite', folder, name: configuration.name }, vscode.TaskScope.Workspace, name, 'spite',
      new vscode.ProcessExecution(command, configuration.arguments, { cwd: folder }));
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true, focus: false };
    lastRun = folder;
    await vscode.tasks.executeTask(task);
  }

  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ language: 'spite', scheme: 'file' }, {
      onDidChangeCodeLenses: ready,
      provideCodeLenses(document) {
        if (!settings().get('runButtons')) return [];
        sync(document);
        const p = document.uri.fsPath;
        const folder = entryFolder(p);
        const file = projectNow().file(p);
        const entry = folder && file.functions.find((f) => nameKey(f.name) === nameKey(path.basename(folder)) && /^[A-Z]/.test(f.name) && !f.parameters.length);
        if (!entry) return [];
        const range = new vscode.Range(document.positionAt(entry.from), document.positionAt(entry.headEnd));
        return configurations(folder).map((c) => new vscode.CodeLens(range, {
          title: `$(play) ${c.name}`, tooltip: c.tooltip, command: 'spite.run', arguments: [folder, c.name],
        }));
      },
    }),
    vscode.commands.registerCommand('spite.run', async (folder, name) => {
      if (!folder) {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'spite' || editor.document.uri.scheme !== 'file') {
          vscode.window.showInformationMessage('Open a .spite file of the program to run.');
          return;
        }
        sync(editor.document);
        folder = projectNow().entryOf(editor.document.uri.fsPath);
        const picked = await vscode.window.showQuickPick(configurations(folder).map((c) => ({ label: c.name, description: c.arguments.join(' ') })), { placeHolder: `Run ${path.basename(folder)}` });
        if (!picked) return;
        name = picked.label;
      }
      const configuration = configurations(folder).find((c) => c.name === name);
      if (configuration) await run(folder, configuration);
    }),
    vscode.window.registerTerminalLinkProvider({
      provideTerminalLinks({ line }) {
        return readPlaces(line).map((place) => ({ startIndex: place.start, length: place.length, tooltip: 'Open the line', place }));
      },
      async handleTerminalLink({ place }) {
        const found = resolvePlace(projectNow(), place.written, lastRun);
        if (!found.length) {
          vscode.window.showInformationMessage(`No file of this workspace is ${place.written}.`);
          return;
        }
        let target = found[0];
        if (found.length > 1) {
          const picked = await vscode.window.showQuickPick(found.map((p) => ({ label: vscode.workspace.asRelativePath(p), p })), { placeHolder: `Which ${place.written}?` });
          if (!picked) return;
          target = picked.p;
        }
        const at = new vscode.Position(place.line - 1, 0);
        await vscode.window.showTextDocument(vscode.Uri.file(target), { selection: new vscode.Range(at, at) });
      },
    }),
  );
}

module.exports = { registerRun };
