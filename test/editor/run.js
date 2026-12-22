'use strict';
// Runs test/editor/suite.js inside the VS Code installed on this machine, with a profile of its own.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const code = process.env.VSCODE_PATH || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spite-editor-'));
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
for (const name of Object.keys(environment)) if (name.startsWith('VSCODE_')) delete environment[name];
const run = spawnSync(code, [path.join(root, 'samples'), `--extensionDevelopmentPath=${root}`, `--extensionTestsPath=${path.join(__dirname, 'suite.js')}`,
  `--user-data-dir=${profile}`, `--extensions-dir=${path.join(profile, 'extensions')}`, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-gpu'],
{ env: { ...environment, SPITE_REPORT: path.join(profile, 'report.txt') }, timeout: 55000, encoding: 'utf8' });
const report = path.join(profile, 'report.txt');
console.log(fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : `no report\n${run.error || ''}\n${run.stdout}\n${run.stderr}`);
try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still held by a closing process */ }
process.exit(run.status === null ? 1 : run.status);
