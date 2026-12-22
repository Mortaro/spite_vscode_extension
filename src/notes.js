'use strict';
// A Spite comment is a link to a markdown section, `# docs/memory.md#cycles`, relative to its file.
const fs = require('fs');
const path = require('path');

const slug = (heading) => heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');

/** The section a comment links to: { path, line, text }, or null when it names no file that exists. */
function linkedSection(fromFile, comment) {
  const m = /([\w./ -]*[\w-]\.md)(?:#([^\s)]+))?/.exec(comment);
  if (!m) return null;
  const target = path.resolve(path.dirname(fromFile), m[1].trim());
  let lines;
  try { lines = fs.readFileSync(target, 'utf8').split(/\r?\n/); } catch { return null; }
  const found = { path: target, line: 0, text: '', s: m.index + m[0].length - m[0].trimStart().length, e: m.index + m[0].length };
  let fenced = false;
  const headings = [];
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const h = !fenced && /^(#+)\s+(.*?)\s*$/.exec(line);
    if (h) headings.push({ line: i, level: h[1].length, slug: slug(h[2]) });
  });
  const at = m[2] ? headings.findIndex((h) => h.slug === m[2].toLowerCase()) : 0;
  if (at < 0 || !headings.length) return found;
  const end = headings[at + 1] ? headings[at + 1].line : lines.length;
  found.line = headings[at].line;
  const body = lines.slice(headings[at].line, end);
  body[0] = `**${body[0].replace(/^#+\s+/, '')}**`;
  found.text = body.slice(0, 30).join('\n').trim() + (body.length > 30 ? '\n\n...' : '');
  // An unfinished code block would swallow whatever is shown after it.
  if ((found.text.match(/^\s*```/gm) || []).length % 2) found.text += '\n```';
  return found;
}

module.exports = { linkedSection };
