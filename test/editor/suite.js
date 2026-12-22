'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

exports.run = async () => {
  const lines = [];
  const failures = [];
  const step = async (name, body) => {
    try { await body(); lines.push(`ok   ${name}`); } catch (error) { failures.push(name); lines.push(`FAIL ${name}: ${error.stack}`); }
  };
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
  await step('toggle muted guards', async () => {
    await vscode.commands.executeCommand('spite.toggleMutedGuards');
    assert.strictEqual(vscode.workspace.getConfiguration('spite').get('mutedGuards.enabled'), false);
  });
  fs.writeFileSync(process.env.SPITE_REPORT, lines.join('\n'));
  if (failures.length) throw new Error(failures.join(', '));
};
