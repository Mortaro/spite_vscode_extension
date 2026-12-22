'use strict';
/** Reads what `spite --check` prints: `<path>:<line>: error: <message>` and `<path>:<line>: fixed: <message>`. */
function readOutput(output, folder) {
  const path = require('path');
  const found = [];
  for (const line of output.replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const m = /^((?:[A-Za-z]:)?[^:]+\.spite):(\d+): (error|fixed): (.*)$/.exec(line);
    if (m) found.push({ path: path.resolve(folder, m[1]), line: Number(m[2]), kind: m[3], message: m[4] });
  }
  return found;
}
module.exports = { readOutput };
