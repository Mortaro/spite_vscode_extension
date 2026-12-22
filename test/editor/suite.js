'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

exports.run = async () => {
  const lines = [];
  const failures = [];
  const step = async (name, body) => {
    const start = Date.now();
    try { await body(); lines.push(`ok   ${name} (${Date.now() - start} ms)`); } catch (error) { failures.push(name); lines.push(`FAIL ${name}: ${error.stack}`); }
    fs.writeFileSync(process.env.SPITE_REPORT, lines.join('\n')); // kept as it goes, so a run that hangs shows where
  };
  lines.push(`editor ready after ${Math.round(process.uptime() * 1000)} ms`);
  fs.writeFileSync(process.env.SPITE_REPORT, lines.join('\n'));
  const uri = vscode.Uri.file(path.join(__dirname, '..', '..', 'samples', 'demo', 'demo.spite'));
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  const at = (context) => document.positionAt(document.getText().indexOf(context.replace('|', '')) + context.indexOf('|'));
  const ask = (command, ...rest) => vscode.commands.executeCommand(`vscode.execute${command}`, uri, ...rest);

  await step('definition', async () => {
    const [found] = await ask('DefinitionProvider', at('arena.en|ter(troll)'));
    assert.ok(found.uri.fsPath.endsWith('arena.spite'));
    assert.strictEqual(found.range.start.line, 2);
  });
  await step('type definition', async () => {
    const [found] = await ask('TypeDefinitionProvider', at('var tr|oll'));
    assert.ok(found.uri.fsPath.endsWith('monster.spite'));
  });
  await step('references', async () => assert.strictEqual((await ask('ReferenceProvider', at('var gho|st'))).length, 3));
  await step('hover shows the linked section', async () => {
    const [hover] = await ask('HoverProvider', at('found.al|ive()'));
    const text = hover.contents.map((c) => c.value).join('\n');
    assert.match(text, /func alive\(\): Boolean/);
    assert.match(text, /stays in the arena/);
  });
  await step('outline', async () => assert.deepStrictEqual((await ask('DocumentSymbolProvider')).map((s) => s.name).sort(), ['Demo', 'console', 'report']));
  await step('workspace symbols', async () => {
    const found = await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', 'alive');
    assert.ok(found.some((s) => s.name === 'alive'));
  });
  await step('links', async () => {
    const links = await ask('LinkProvider');
    assert.deepStrictEqual(links.map((l) => path.basename(l.target.fsPath)).sort(), ['notes.md', 'ruler.spite']);
  });
  await step('completion', async () => {
    const list = await ask('CompletionItemProvider', at('ghost.|mood'), '.');
    assert.ok(list.items.some((i) => i.label === 'health'));
  });
  await step('signature help', async () => {
    const help = await ask('SignatureHelpProvider', at('Monster("ghost", |0)'));
    assert.strictEqual(help.activeParameter, 1);
  });
  await step('rename of a local', async () => {
    const edit = await ask('DocumentRenameProvider', at('var gho|st'), 'spirit');
    assert.strictEqual(edit.get(uri).length, 3);
  });
  await step('check shows the compiler\'s errors', async () => {
    const folder = path.join(path.dirname(process.env.SPITE_REPORT), 'broken');
    fs.mkdirSync(folder);
    const broken = vscode.Uri.file(path.join(folder, 'broken.spite'));
    fs.writeFileSync(broken.fsPath, 'var console = Console()\n\nfunc Broken() {\n    console.shout("hi")\n}\n');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(broken));
    await vscode.commands.executeCommand('spite.check');
    for (let i = 0; i < 100 && !vscode.languages.getDiagnostics(broken).length; i++) await new Promise((resolve) => setTimeout(resolve, 200));
    const [problem] = vscode.languages.getDiagnostics(broken);
    assert.ok(problem, 'a problem is shown');
    assert.strictEqual(problem.range.start.line, 3);
    assert.match(problem.message, /shout/);
  });
  await step('type hints are off until asked for', async () => {
    const whole = new vscode.Range(0, 0, document.lineCount, 0);
    assert.strictEqual((await ask('InlayHintProvider', whole)).length, 0);
    await vscode.workspace.getConfiguration('spite').update('typeHints.enabled', true, vscode.ConfigurationTarget.Global);
    const hints = (await ask('InlayHintProvider', whole)).map((h) => h.label);
    assert.ok(hints.includes(': List<Monster>') && hints.includes(': Monster?'), hints.join());
  });
  await step('run buttons only on the entry function', async () => {
    await vscode.workspace.getConfiguration('spite').update('runConfigurations', [{ name: 'Traced', program: 'demo', arguments: ['--trace-fallbacks'] }, { name: 'Other', program: 'game' }], vscode.ConfigurationTarget.Global);
    const lenses = await ask('CodeLensProvider', 10);
    assert.deepStrictEqual(lenses.map((l) => l.command.title), ['$(play) Run', '$(play) Run release', '$(play) Traced']);
    const arena = vscode.Uri.file(path.join(path.dirname(uri.fsPath), 'arena', 'arena.spite'));
    await vscode.workspace.openTextDocument(arena);
    assert.strictEqual((await vscode.commands.executeCommand('vscode.executeCodeLensProvider', arena)).length, 0);
  });
  await step('run starts the program in its folder', async () => {
    const folder = path.join(path.dirname(process.env.SPITE_REPORT), 'made');
    fs.mkdirSync(folder);
    const entry = vscode.Uri.file(path.join(folder, 'made.spite'));
    fs.writeFileSync(entry.fsPath, 'func Made() {\n    var file = File("ran.txt")\n    var written = file.write_string("yes")\n    crash written\n}\n');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(entry));
    const ended = new Promise((resolve, reject) => {
      vscode.tasks.onDidEndTaskProcess((e) => resolve(e.exitCode));
      setTimeout(() => reject(new Error('the task did not end')), 20000);
    });
    const [lens] = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', entry, 10);
    await vscode.commands.executeCommand(lens.command.command, ...lens.command.arguments);
    assert.strictEqual(await ended, 0);
    assert.strictEqual(fs.readFileSync(path.join(folder, 'ran.txt'), 'utf8'), 'yes');
  });
  await step('swatches', async () => {
    const painted = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(path.dirname(process.env.SPITE_REPORT), 'made', 'made.spite')));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(painted.uri, new vscode.Position(0, 0), 'var paint: Color = "#ff8000"\n\n');
    await vscode.workspace.applyEdit(edit);
    const [swatch] = await vscode.commands.executeCommand('vscode.executeDocumentColorProvider', painted.uri);
    assert.strictEqual(painted.getText(swatch.range), '#ff8000');
    await painted.save();
  });
  await step('toggle muted guards', async () => {
    await vscode.commands.executeCommand('spite.toggleMutedGuards');
    assert.strictEqual(vscode.workspace.getConfiguration('spite').get('mutedGuards.enabled'), false);
  });
  if (failures.length) throw new Error(failures.join(', '));
};
