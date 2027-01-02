# ZeppLens runtime and source

ZeppLens is MIT licensed. The standalone programs embed Bun 1.4.3. Bun links JavaScriptCore from WebKit and other libraries with their own terms. See the accompanying LICENSE and THIRD_PARTY_NOTICES.md, including the GNU Library General Public License version 2 and GNU Lesser General Public License version 2.1. You may modify the application for your own use and reverse engineer it to debug changes to these libraries.

## Corresponding source

The runtime source for this release is mirrored in the maintainer's GitHub account, tagged `zepplens-bun-v1.4.3` at the exact revisions Bun 1.4.3 uses.

| Component                                                  | License                                            | Source                                                                                                                              |
| ---------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Bun 1.4.3, including its build scripts and dependency pins | MIT, with bundled components under their own terms | [benceHornyak/bun](https://github.com/benceHornyak/bun/tree/zepplens-bun-v1.4.3) (`c6da4a4d3010e5553438c60f6bd76d981976867c`)       |
| WebKit and JavaScriptCore                                  | LGPL-2.0 / LGPL-2.1 and BSD                        | [benceHornyak/WebKit](https://github.com/benceHornyak/WebKit/tree/zepplens-bun-v1.4.3) (`0c06faadf65bf8e8c8ad3a5a8aca83e1e9ed653f`) |
| TinyCC                                                     | LGPL-2.1                                           | [benceHornyak/tinycc](https://github.com/benceHornyak/tinycc/tree/zepplens-bun-v1.4.3) (`05f0fafaa3be31e31d7b4b5c17dc60f62c991171`) |
| Bun's CSS parser, derived from Lightning CSS               | MPL-2.0                                            | `src/css` in the Bun source above                                                                                                   |

The upstream projects are [oven-sh/bun](https://github.com/oven-sh/bun), [oven-sh/WebKit](https://github.com/oven-sh/WebKit) and [oven-sh/tinycc](https://github.com/oven-sh/tinycc). If a link stops working, open an issue in the ZeppLens repository to request the source.

## Run with another runtime

The release includes the bundled application and dashboard as `zepplens.js`, the input to the standalone compiler. This file does not embed Bun. Homebrew installs it under `$(brew --prefix zepplens)/libexec`. To run it with a compatible Bun build, use that executable directly.

```sh
/path/to/modified/bun ./zepplens.js version
/path/to/modified/bun ./zepplens.js serve --open
```

To produce the bundle from source, extract the ZeppLens source archive for the same release from [GitHub](https://github.com/benceHornyak/zepplens/releases). Run `bun install --frozen-lockfile` and `bun run build` in the project directory. The application bundle is `dist/cli/index.js`.

## Build a modified runtime

1. Follow the [Bun build instructions](https://github.com/oven-sh/bun/blob/bun-v1.4.3/CONTRIBUTING.md) for your system. Check out [Bun 1.4.3](https://github.com/oven-sh/bun/tree/c6da4a4d3010e5553438c60f6bd76d981976867c) with its build scripts and dependencies.
2. In that checkout, follow [Bun's instructions for relinking WebKit](https://github.com/oven-sh/bun/blob/bun-v1.4.3/docs/project/license.mdx). Clone [oven-sh/WebKit](https://github.com/oven-sh/WebKit) into `vendor/WebKit` and run `bun sync-webkit-source`. Confirm the [pinned revision](https://github.com/oven-sh/WebKit/tree/0c06faadf65bf8e8c8ad3a5a8aca83e1e9ed653f) before applying changes.
3. Apply modifications, run `bun run build:local` in the Bun checkout, then use your resulting executable with the bundle above. Bun's [dependency definitions](https://github.com/oven-sh/bun/tree/bun-v1.4.3/scripts/build/deps) include the source pins for other libraries, including [TinyCC](https://github.com/oven-sh/tinycc/tree/05f0fafaa3be31e31d7b4b5c17dc60f62c991171).

## Notice collection

The standalone build appends license texts from `tooling/runtime-licenses/bun-1.4.3.txt` to the generated notices. Entries identify their upstream source. The collection follows Bun's [release licensing statement](https://github.com/oven-sh/bun/blob/bun-v1.4.3/docs/project/license.mdx), its build pins and [fallback lockfile](https://github.com/oven-sh/bun/blob/bun-v1.4.3/src/node-fallbacks/bun.lock). It includes reference notices for components without exact pins in those files, including base64, simdutf, ICU, esbuild, Lightning CSS and some browser polyfills. The collection is not a complete inventory of transitive native dependencies. Recheck source availability, exact versions and notices for each release.
