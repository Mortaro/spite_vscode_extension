'use strict';
// Reads the texts the library's `Color` reads: `#rgb[a]`, `#rrggbb[aa]`, `rgb()`, `hsl()` and the names it lists itself.

/** [red, green, blue, alpha] from 0 to 1, or null when the text is no colour. */
function readColor(text, named = new Map()) {
  const cleaned = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(cleaned);
  if (hex) {
    const digits = hex[1].length < 6 ? [...hex[1]].map((d) => d + d).join('') : hex[1];
    return [0, 2, 4, 6].map((i) => (i < digits.length ? parseInt(digits.slice(i, i + 2), 16) / 255 : 1));
  }
  const call = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(cleaned);
  if (call) {
    const parts = call[2].replace(/[,/]/g, ' ').trim().split(/\s+/);
    if (parts.length < 3 || parts.length > 4 || !parts.every((p) => /^[+-]?\d*\.?\d+(%|deg)?$/.test(p))) return null;
    const share = (part, whole) => Math.min(1, Math.max(0, parseFloat(part) / (part.endsWith('%') ? 100 : whole)));
    const alpha = parts[3] === undefined ? 1 : share(parts[3], 1);
    if (call[1] === 'rgb') return [...parts.slice(0, 3).map((p) => share(p, 255)), alpha];
    const hue = parseFloat(parts[0]);
    const saturation = share(parts[1], 100);
    const lightness = share(parts[2], 100);
    const channel = (n) => {
      const k = (((n + hue / 30) % 12) + 12) % 12;
      return lightness - saturation * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [channel(0), channel(8), channel(4), alpha];
  }
  return named.has(cleaned) ? readColor(named.get(cleaned)) : null;
}

/** The colour names of the library, read from `named_hex` in its own `color.spite`. */
function namedColors(source) {
  const start = source.indexOf('func named_hex(');
  const body = start < 0 ? '' : source.slice(start, source.indexOf('\n}', start));
  const texts = [...body.matchAll(/"([^"\n]+)"/g)].map((m) => m[1]);
  const names = texts.filter((t) => /^[a-z]+$/.test(t));
  const values = texts.filter((t) => t.startsWith('#'));
  return new Map(names.length === values.length ? names.map((n, i) => [n, values[i]]) : []);
}

module.exports = { readColor, namedColors };
