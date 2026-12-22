# Changelog

## 0.2.0 — 2026-12-22

- Run buttons above a program's entry function, with configurations of your own.
- Places named by crash reports open from the terminal.
- Color swatches.
- Type hints, off by default. Hover now says when a type may be null (`Monster?`).
- A `.spite` folder at the top of a drive no longer makes the extension read the whole drive.

## 0.1.0 — 2026-12-22

- Go to definition, type definition, references, rename of locals and parameters, hover, completion, parameter hints,
  outline, workspace symbols, and links on `load` paths and documentation comments.
- `fallback` and `crash` statements are faded; the opacity is a setting.
- `Spite: Check Program` shows the compiler's errors in the editor.
- The grammar follows the language as it is today: `fallback`, `crash`, `generic`, `this`, `singleton`, `load "x"`,
  `Type?`, tags, `{holes}` in text and `1_000`. `assert`, `generics` and `load(...)` are gone.

## 0.0.1 — 2026-09-19

- Initial release.
- `.spite` files recognized as the Spite language.
- TextMate grammar (`source.spite`) covering comments, strings, enum values, numbers,
  keywords, `$name` codegen values, classes/types, function declarations and calls.
- Symbol metaprogramming: `Symbol` parameters and `attribute.class` annotations are
  highlighted in the function-name color (`entity.name.function.metaprogramming`).
- Generic types (`List<Repository>`, `Weapon<Int, true>`) render as one readable unit:
  the `<`/`>` become type-parameter delimiters instead of operator-red, and inner
  arguments (types, literals, numbers) keep their own colors.