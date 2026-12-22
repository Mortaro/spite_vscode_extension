# Spite for VS Code

Language support for [Spite](https://github.com/Mortaro/spite) (`.spite` files).

![fallback and crash lines are faded](images/muted_guards.png)

[Installation](#installation) · [Features](#what-it-does) · [Settings](#settings) · [Limits](#limits) · [Development](#working-on-it)

## Installation

You need [VS Code](https://code.visualstudio.com) 1.75 or newer. The extension is not on the Marketplace.

1. Download [`spite.vsix`](https://github.com/Mortaro/spite_vscode_extension/releases/latest/download/spite.vsix) from
   the [latest release](https://github.com/Mortaro/spite_vscode_extension/releases/latest).
2. In the folder you downloaded it to, run:

   ```sh
   code --install-extension spite.vsix --force
   ```

   If `code` is not found, use `Extensions: Install from VSIX...` in the command palette (Ctrl+Shift+P) and pick the file.
3. Run `Developer: Reload Window` from the command palette and open the folder of a Spite program.

**The compiler** is needed only by the run buttons and `Spite: Check Program`.
[Getting started](https://github.com/Mortaro/spite/blob/master/documentation/getting_started.md) installs it. If `spite`
is not on your PATH, set `spite.compilerPath` to it.

**The standard library's source** is needed to open names such as `List` or `String`. It is found on its own when it is
in the workspace or beside the compiler. Otherwise clone [Spite](https://github.com/Mortaro/spite) and set
`spite.standardLibraryPath` to its `standard_library` folder.

**To update**, download the newest `spite.vsix` and do the same again.

**To uninstall**, run `code --uninstall-extension spite-lang.spite-language`.

### From source

This needs [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22 or newer.

```sh
git clone https://github.com/Mortaro/spite_vscode_extension.git
cd spite_vscode_extension
npm install
npx vsce package --out spite.vsix
code --install-extension spite.vsix --force
```

## What it does

- **Go to definition** (F12, Ctrl+click) on classes, functions, attributes, locals, parameters, enum values, tags and
  their attributes, names inside `"{holes}"`, and `load` lines. It follows types through calls, generics, unions,
  setters and getters, and templates: `monsters.filter_alive()` goes to `List.filter_member`.
- **Muted `fallback` and `crash`**: guards are faded so the lines that do the work stand out.
  `Spite: Toggle Muted fallback and crash Lines` switches it.
- **Find all references**, **go to type definition**, and **rename** for locals and parameters.
- **Hover** with the signature, and the markdown section the comment above it links to.
- **Completion** and **parameter hints**, plus a few snippets.
- **Run buttons** above a program's entry function. `Run` is plain `spite`, which swaps in the files you save while it
  runs; `Run release` is `spite --release`. Add your own with `spite.runConfigurations`.
- **Clickable crash reports**: Ctrl+click `game/monster.spite:14` in the terminal to open that line, in loaded folders
  and the standard library too.
- **Color swatches** beside texts the library's `Color` reads. They only show the color, they never edit it.
- **Type hints**, off by default: `Spite: Toggle Type Hints` writes the type beside every variable that leaves it out.
  Otherwise types show on hover.
- **Outline**, breadcrumbs, and **symbol search** over the workspace (Ctrl+T).
- **Links** on `load` paths and on `# docs/page.md#section` comments.
- **Compiler errors in the editor**: `Spite: Check Program` runs `spite --check`. The compiler also formats and fixes
  the program's files on the disk, so running it on save is off until `spite.checkOnSave` is set.
- **Highlighting** for the whole language, tags and text holes included.

## Settings

| Setting | Default | |
|---|---|---|
| `spite.mutedGuards.enabled` | `true` | fade `fallback` and `crash` |
| `spite.mutedGuards.opacity` | `0.45` | how visible they stay, `1` is not faded |
| `spite.typeHints.enabled` | `false` | show types beside variables, not only on hover |
| `spite.runButtons` | `true` | show the run buttons |
| `spite.runConfigurations` | `[]` | more run buttons, see below |
| `spite.checkOnSave` | `false` | run `spite --check` on every save |
| `spite.checkArguments` | `[]` | more flags for it, such as `--client` |
| `spite.compilerPath` | | the compiler, `spite` from the PATH when empty |
| `spite.standardLibraryPath` | | the library's source, looked for beside the compiler and in the workspace when empty |
| `spite.index.exclude` | `**/{.spite,.git,node_modules}/**` | files the index skips; add folders of worktrees here |
| `spite.index.maximumFiles` | `10000` | the most files the index reads |

```json
"spite.runConfigurations": [
  { "name": "Character view", "program": "spite_theseus", "arguments": ["--client", "--view=character"] }
]
```

`program` is the name of the program's folder; without it every program gets the button.

## Limits

- The extension reads code and leaves judging and fixing it to the compiler. A type it is not sure of gets no hint.
- The standard library built into `spite.exe` has no files to open: its names resolve only when its source is found.
- Where a value's type cannot be worked out, F12 lists every member of the program with that name.
- A folder with no file of its own is still a class: going to it lists the classes it holds.
- Attributes and functions are not renamed, since a template call can spell their names (`filter_alive`).

## Working on it

There is no build step. Press F5 in this folder to open `samples/` in a development window.

```sh
npm install
npm test                 # parser, resolver and grammar
npm run test:editor      # inside the installed VS Code, with a profile of its own
node test/coverage.js <folder> --misses   # how many names of real code resolve
npm run package          # makes the .vsix
```

| | |
|---|---|
| `src/parser.js` | tokens and declarations of one file |
| `src/project.js` | which files make a program: folders, `load` lines, the library |
| `src/analysis.js` | what a name means, its type and its uses |
| `src/check.js` | runs the compiler |
| `src/extension.js` | hands all of it to VS Code |

## License

MIT
