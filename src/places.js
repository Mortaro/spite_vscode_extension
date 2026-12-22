'use strict';
// Finds the source places a program's output names, such as `crashy/crashy.spite:9`.
const path = require('path');
const { fold } = require('./project');

const LIBRARY = 'spite_standard_library://';

function readPlaces(line) {
  const found = [];
  for (const m of line.matchAll(/(?:spite_standard_library:\/\/)?[\w./\\:-]*\w\.spite:(\d+)/g)) {
    const written = m[0].slice(0, m[0].lastIndexOf(':'));
    // A compile error names the whole path, which the terminal links by itself.
    if (/^([A-Za-z]:)?[\\/]/.test(written)) continue;
    found.push({ start: m.index, length: m[0].length, written, line: Number(m[1]) });
  }
  return found;
}

/**
 * The files a place can mean, the likeliest alone when it is certain. A report names a file from the folder it was
 * loaded as, `slop/content/clip.spite`, so the program last run is looked at first and then every known file.
 */
function resolvePlace(project, written, entry) {
  if (written.startsWith(LIBRARY)) {
    return project.libraryPath ? [path.join(project.libraryPath, written.slice(LIBRARY.length))] : [];
  }
  const [root, ...rest] = written.split(/[\\/]/).filter((part) => part && part !== '.');
  if (entry && rest.length) {
    const program = project.programOf(path.join(entry, path.basename(entry) + '.spite'));
    const own = program.roots.filter((r) => fold(r.name) === fold(root)).map((r) => path.join(r.dir, ...rest)).filter((p) => project.file(p));
    if (own.length) return [...new Set(own)];
  }
  const ending = fold(path.sep + path.join(root, ...rest));
  return [...project.files.values()].map((f) => f.path).filter((p) => fold(p).endsWith(ending));
}

module.exports = { readPlaces, resolvePlace };
