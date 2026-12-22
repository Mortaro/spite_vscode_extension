'use strict';
// Runs the compiler's own `spite --check` and shows its errors in the editor.
const vscode = require('vscode');
const path = require('path');
const { spawn } = require('child_process');
const { readOutput } = require('./output');

function registerCheck(context, { settings, entryOf, textOf }) {
  const problems = vscode.languages.createDiagnosticCollection('spite');
  const log = vscode.window.createOutputChannel('Spite');
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  const running = new Map();
  const shown = new Map();
  context.subscriptions.push(problems, log, status, { dispose: () => running.forEach((r) => r.child.kill()) });

  function check(folder) {
    const current = running.get(folder);
    // Two compiles of one folder would rewrite the same files: ask for one more once this one ends.
    if (current) { current.again = true; return; }
    const command = settings().get('compilerPath') || 'spite';
    const child = spawn(command, ['--check', ...settings().get('checkArguments')], { cwd: folder, windowsHide: true });
    const run = { child, again: false };
    running.set(folder, run);
    status.text = `$(sync~spin) spite: checking ${path.basename(folder)}`;
    status.show();
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('error', (error) => {
      running.delete(folder);
      status.hide();
      vscode.window.showErrorMessage(`Could not run '${command}': ${error.message}. Set "spite.compilerPath" to the Spite compiler.`);
    });
    child.on('close', (code) => {
      if (!running.delete(folder)) return;
      status.hide();
      log.appendLine(`> ${folder}: ${command} --check (exit ${code})\n${output}`);
      const byFile = new Map();
      const found = readOutput(output, folder);
      for (const { path: p, line, message } of found.filter((f) => f.kind === 'error')) {
        const written = (textOf(p).split('\n')[line - 1] || '').replace(/\r$/, '');
        const start = written.length - written.trimStart().length;
        const range = new vscode.Range(line - 1, start, line - 1, Math.max(written.length, start + 1));
        const problem = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
        problem.source = 'spite';
        if (!byFile.has(p)) byFile.set(p, []);
        byFile.get(p).push(problem);
      }
      for (const uri of shown.get(folder) || []) problems.delete(uri);
      shown.set(folder, [...byFile.keys()].map((p) => vscode.Uri.file(p)));
      for (const [p, list] of byFile) problems.set(vscode.Uri.file(p), list);
      if (code && !byFile.size) {
        vscode.window.showErrorMessage('spite --check failed without naming a line.', 'Show Output').then((pick) => pick && log.show());
      } else if (!code) {
        const fixes = found.filter((f) => f.kind === 'fixed').length;
        vscode.window.setStatusBarMessage(`$(check) spite: ${path.basename(folder)} compiles${fixes ? `, ${fixes} fixed` : ''}`, 5000);
      }
      if (run.again) check(folder);
    });
  }

  const usable = (document) => document && document.languageId === 'spite' && document.uri.scheme === 'file' && vscode.workspace.isTrusted;
  context.subscriptions.push(
    vscode.commands.registerCommand('spite.check', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !usable(editor.document)) {
        vscode.window.showInformationMessage('Open a .spite file of the program to check, in a trusted workspace.');
        return;
      }
      // The compiler reads and rewrites the files on the disk, so nothing may be left unsaved.
      for (const document of vscode.workspace.textDocuments) if (document.isDirty && document.languageId === 'spite') await document.save();
      check(entryOf(editor.document.uri.fsPath));
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (settings().get('checkOnSave') && usable(document)) check(entryOf(document.uri.fsPath));
    }),
  );
}

module.exports = { registerCheck };
