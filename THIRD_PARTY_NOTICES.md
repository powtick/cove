# Third-party notices

Cove's own code is released under the [MIT License](LICENSE). The `cove` binary, the hub container image and the desktop and iOS apps
also contain third-party software. This file lists it product by product, with each component's license and source, and reproduces the
license texts and copyright notices those licenses require. Each license text appears once, under [License texts](#license-texts),
together with the notices of the components that use it.

These notices are kept in this repository. The release assets themselves (the `cove` binaries, the hub image and the app bundles) do not
include this file yet; the desktop app does carry the notices Electron ships for itself and for Chromium (see [The desktop app](#the-desktop-app)).

Versions are the ones resolved at the time of writing: [`bun.lock`](bun.lock) for npm packages, [`apple/project.yml`](apple/project.yml)
and the manifests it points to for Swift packages, and Bun's own files for the Bun runtime.

The names and logos of agents and platforms are trademarks of their owners and are not covered by any of these licenses; see
[TRADEMARK.md](TRADEMARK.md).

## Summary

| Product | Built by | Third-party content | Details |
|---|---|---|---|
| `cove` binary for macOS and Linux, arm64 and x64 | `bun build --compile` in [`scripts/release/backend.ts`](scripts/release/backend.ts) | The Bun runtime, including JavaScriptCore (LGPL 2) and TinyCC (LGPL 2.1); xterm.js, lean-qr and zod | [The `cove` binary](#the-cove-binary) |
| Hub container image `ghcr.io/powtick/cove-hub` | [`deploy/docker/Dockerfile.hub`](deploy/docker/Dockerfile.hub), `FROM postgres:18` | PostgreSQL 18, Debian packages, gosu, and the `cove` binary | [The hub container image](#the-hub-container-image) |
| Desktop app for macOS | Electron and electron-builder, in [`scripts/release/desktop.ts`](scripts/release/desktop.ts) | Electron (with Chromium, Node.js and V8) and the npm packages, grammars and fonts bundled by electron-vite | [The desktop app](#the-desktop-app) |
| iOS app | Xcode, from [`apple/project.yml`](apple/project.yml) | MarkdownUI, NetworkImage, swift-cmark, HighlightSwift and highlight.js | [The iOS app](#the-ios-app) |
| Design assets | [`design/`](design/) | Fonts, icons and agent and platform marks used by the clients | [Design assets](#design-assets) |

Cove does not redistribute herdr-core (`hc`), which the node installers download from herdr's own release server
([`deploy/check-hc.sh`](deploy/check-hc.sh)), or the agents (Claude Code, Codex, Antigravity), which are installed separately.

## The `cove` binary

`cove` is compiled with `bun build --compile`, so every copy contains a complete Bun runtime together with the backend and its npm
packages. The release builds four binaries: `macos-arm64`, `macos-x64`, `linux-arm64` and `linux-x64` (`RELEASE_TARGETS` in
[`backend/src/shared/release.ts`](backend/src/shared/release.ts)).

### npm packages compiled into `cove`

| Package | Version | License | Source |
|---|---|---|---|
| `@xterm/headless`, `@xterm/addon-serialize`, `@xterm/addon-unicode-graphemes` | 6.0.0, 0.14.0, 0.4.0 | MIT | [xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) |
| `lean-qr` | 2.7.4 | MIT | [davidje13/lean-qr](https://github.com/davidje13/lean-qr) |
| `zod` | 4.6.7 | MIT | [colinhacks/zod](https://github.com/colinhacks/zod) |
| The Agent Bridge Protocol packages (`@agent-bridge/*`) | this repository | MIT | [`abp/`](abp/) |

### Bun version

The release workflow ([`.github/workflows/release.yml`](.github/workflows/release.yml)) sets up Bun with `bun-version: "1.4"`, so each
release is compiled with the newest Bun 1.4.x of that day; the root [`package.json`](package.json) requires `@types/bun` ^1.4.5. At the
time of writing that is **Bun 1.4.5** (tag `bun-v1.4.5`, revision `826ef2a6f`). The Bun sections below describe that version and are
taken from Bun's own files at that tag: [`LICENSE.md`](https://github.com/oven-sh/bun/blob/bun-v1.4.5/LICENSE.md),
[`docs/project/license.mdx`](https://github.com/oven-sh/bun/blob/bun-v1.4.5/docs/project/license.mdx), the pinned dependencies in
[`scripts/build/deps/`](https://github.com/oven-sh/bun/tree/bun-v1.4.5/scripts/build/deps),
[`Cargo.lock`](https://github.com/oven-sh/bun/blob/bun-v1.4.5/Cargo.lock) and
[`src/node-fallbacks/bun.lock`](https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/node-fallbacks/bun.lock).

Bun's [license page](https://bun.com/docs/project/license) follows Bun's main branch and already lists changes made after 1.4.5: code
derived from llhttp, rcedit, stb_image and the ZIP classes of Node.js, and embedded type declarations from `@types/node`, `undici-types`,
`expect-type` and `jest-mock`. A release compiled with a Bun that contains them needs those entries here as well.

To see which Bun a binary contains, run `BUN_BE_BUN=1 cove --revision`. It prints the Bun version and commit, for example
`1.4.5+826ef2a6f`.

### The Bun runtime

Bun itself is under the MIT License; its license file names no copyright holder. Bun 1.4.5 also contains the components below.

#### JavaScriptCore and WebKit

Bun statically links JavaScriptCore, WebKit's JavaScript engine, built from Bun's patched WebKit,
[oven-sh/WebKit](https://github.com/oven-sh/WebKit). Bun 1.4.5 pins WebKit commit
[`d6375c72affe0f70222cdcb45012b10f0bf3a9d5`](https://github.com/oven-sh/WebKit/tree/d6375c72affe0f70222cdcb45012b10f0bf3a9d5)
(`WEBKIT_VERSION` in [`scripts/build/deps/webkit.ts`](https://github.com/oven-sh/bun/blob/bun-v1.4.5/scripts/build/deps/webkit.ts)); for
another Bun version, read the same constant at that version's tag. WebKit's source files carry their own license headers:

- JavaScriptCore's LGPL files are under the [GNU Library General Public License, version 2](#gnu-library-general-public-license-version-2) (LGPL 2), whose text WebKit ships as `Source/JavaScriptCore/COPYING.LIB`.
  Bun also uses files from WebCore, which Bun's license page describes as LGPL 2 as well.
- Many WebKit files are under Apple's BSD 2-Clause license, reproduced as [WebKit (BSD 2-Clause)](#webkit-bsd-2-clause).
- WTF's number conversion code (`Source/WTF/wtf/dtoa`) is under the V8 project's license, reproduced as [double-conversion in WebKit (BSD 3-Clause)](#double-conversion-in-webkit-bsd-3-clause).

Because JavaScriptCore is linked statically, the LGPL lets you relink `cove` with a modified version; see
[Relinking `cove`](#relinking-cove-with-a-modified-javascriptcore-or-tinycc).

#### Libraries Bun links or derives code from

Commits and versions are the ones Bun 1.4.5 pins in `scripts/build/deps/`.

| Component | Version | License | Source | Notice |
|---|---|---|---|---|
| BoringSSL (Bun's fork) | `fe703e9` | Apache 2.0. Its LICENSE also covers Go-licensed TLS tests, which are not compiled into the library | [oven-sh/boringssl](https://github.com/oven-sh/boringssl/tree/fe703e9faa3bfd22b04eb192066856557b7e015c) | [Apache 2.0](#apache-license-20) |
| Brotli | 1.2.1 (`db24a98`) | MIT | [google/brotli](https://github.com/google/brotli/tree/db24a98aed38a16de78cc05ca15cdd8dc2a0d92d) | [MIT](#mit-license) |
| c-ares | `0b88066` | MIT | [c-ares/c-ares](https://github.com/c-ares/c-ares/tree/0b88066f79ac9745d6819899f1794df91b73c873) | [c-ares](#c-ares) |
| HdrHistogram_c | `18c7a32` | CC0 1.0 or BSD 2-Clause; used under CC0, which needs no notice | [HdrHistogram/HdrHistogram_c](https://github.com/HdrHistogram/HdrHistogram_c/tree/18c7a324383dded1451d15621cd018b0048057d0) | None |
| Highway | `2607d3b` | Apache 2.0 or BSD 3-Clause; used under Apache 2.0 | [google/highway](https://github.com/google/highway/tree/2607d3b5b0113992fe84d3848859eae13b3b52c1) | [Apache 2.0](#apache-license-20) |
| ICU | 78 | Unicode License V3 and the other terms in ICU's LICENSE. Statically linked on Linux; the macOS builds use the system ICU (`/usr/lib/libicucore.A.dylib`) | [unicode-org/icu](https://github.com/unicode-org/icu) | [ICU](#icu-and-unicode-licenses) |
| libarchive | `27cbc78` | BSD 2-Clause, with the exceptions listed in its COPYING | [libarchive/libarchive](https://github.com/libarchive/libarchive/tree/27cbc7827172698143e440801fc0ba39ccb4f1f5) | [libarchive](#libarchive) |
| libbase64 | Not pinned in `scripts/build/deps/` | BSD 2-Clause | [aklomp/base64](https://github.com/aklomp/base64) | [libbase64 (BSD 2-Clause)](#libbase64-bsd-2-clause) |
| libdeflate | `92e6a0d` | MIT | [ebiggers/libdeflate](https://github.com/ebiggers/libdeflate/tree/92e6a0db9fa848d742f9eb286c92afc60f2c3dda) | [MIT](#mit-license) |
| libjpeg-turbo | 3.2.0 (`c85e6b9`) | IJG License, BSD 3-Clause and zlib | [libjpeg-turbo/libjpeg-turbo](https://github.com/libjpeg-turbo/libjpeg-turbo/tree/c85e6b905bf237038faa936dab160ebfc5da0344) | [libjpeg-turbo](#libjpeg-turbo) |
| libspng | 0.7.4 (`fb76800`) | BSD 2-Clause; portions derived from libpng (PNG Reference Library License version 2) | [randy408/libspng](https://github.com/randy408/libspng/tree/fb768002d4288590083a476af628e51c3f1d47cd) | [libspng (BSD 2-Clause)](#libspng-bsd-2-clause) |
| libuv | Windows only | MIT. Not part of Cove's macOS and Linux builds | [libuv/libuv](https://github.com/libuv/libuv) | None |
| libwebp | 1.6.0 (`b7e29b9`) | BSD 3-Clause, with a separate patent grant in its PATENTS file | [webmproject/libwebp](https://github.com/webmproject/libwebp/tree/b7e29b9d75bd31422b00c2a446d49d7af06c328d) | [libwebp (BSD 3-Clause)](#libwebp-bsd-3-clause) |
| lol-html (Bun's fork) | `725ce49` | BSD 3-Clause. Built from Rust; its crates are listed under [Rust crates](#rust-crates) | [oven-sh/lol-html](https://github.com/oven-sh/lol-html/tree/725ce499aa9b71e38b7a2d0a9fbb6d7294a4079e) | [lol-html (BSD 3-Clause)](#lol-html-bsd-3-clause) |
| ls-hpack | `cf0f70d` | MIT; its bundled xxHash is BSD 2-Clause | [litespeedtech/ls-hpack](https://github.com/litespeedtech/ls-hpack/tree/cf0f70dd10b352194c97448eb5d00b4aa484f531) | [MIT](#mit-license), [xxHash (BSD 2-Clause)](#xxhash-bsd-2-clause) |
| ls-qpack | `9156770` | MIT; its bundled xxHash is BSD 2-Clause | [litespeedtech/ls-qpack](https://github.com/litespeedtech/ls-qpack/tree/91567706c41c0d97ab8dc576873ecd472d7869fa) | [MIT](#mit-license), [xxHash (BSD 2-Clause)](#xxhash-bsd-2-clause) |
| lsquic | `f52c001` | MIT; portions derived from Chromium proto-quic are BSD 3-Clause | [litespeedtech/lsquic](https://github.com/litespeedtech/lsquic/tree/f52c00172e04f9b889ab9e28d21e5d1805133cfb) | [MIT](#mit-license), [lsquic: Chromium proto-quic portions (BSD 3-Clause)](#lsquic-chromium-proto-quic-portions-bsd-3-clause) |
| mimalloc (Bun's fork) | `92ef658` | MIT | [oven-sh/mimalloc](https://github.com/oven-sh/mimalloc/tree/92ef6587c57b262f6e6abf513f7776a2f8d12aeb) | [MIT](#mit-license) |
| picohttpparser | `f4d94b4` | MIT or the Perl License; used under MIT | [h2o/picohttpparser](https://github.com/h2o/picohttpparser/tree/f4d94b48b31e0abae029ebeafcfd9ca0680ede58) | [MIT](#mit-license) |
| rust-argon2 | 3.0.0 (`ed81866`) | MIT or Apache 2.0; used under Apache 2.0. Pinned in `scripts/build/deps/` but not named on Bun's license page | [sru-systems/rust-argon2](https://github.com/sru-systems/rust-argon2/tree/ed81866f163f0c7026aa6fd8388adf37242eb32a) | [Apache 2.0](#apache-license-20) |
| simdutf | Not pinned in `scripts/build/deps/` | Apache 2.0 (the project also offers MIT) | [simdutf/simdutf](https://github.com/simdutf/simdutf) | [Apache 2.0](#apache-license-20) |
| SQLite | Amalgamation in Bun's `src/jsc/bindings/sqlite` | Public domain. Statically linked on Linux; the macOS builds load the system `libsqlite3` | [sqlite.org/copyright.html](https://sqlite.org/copyright.html) | None |
| TinyCC (Bun's fork) | `05f0faf` | LGPL 2.1; see [Relinking `cove`](#relinking-cove-with-a-modified-javascriptcore-or-tinycc) | [oven-sh/tinycc](https://github.com/oven-sh/tinycc/tree/05f0fafaa3be31e31d7b4b5c17dc60f62c991171) | [LGPL 2.1](#gnu-lesser-general-public-license-version-21) |
| uSockets (Bun's copy of uNetworking/uSockets) | `packages/bun-usockets` in Bun | Apache 2.0 | [oven-sh/bun](https://github.com/oven-sh/bun/tree/bun-v1.4.5/packages/bun-usockets) | [Apache 2.0](#apache-license-20) |
| uWebSockets (Bun's fork of jarred-sumner/uwebsockets) | `packages/bun-uws` in Bun | Apache 2.0 | [oven-sh/bun](https://github.com/oven-sh/bun/tree/bun-v1.4.5/packages/bun-uws) | [Apache 2.0](#apache-license-20) |
| uucode | Not pinned in `scripts/build/deps/` | MIT | [jacobsandlund/uucode](https://github.com/jacobsandlund/uucode) | [MIT](#mit-license) |
| xxHash (in ls-hpack and ls-qpack) | Bundled with them | BSD 2-Clause | [Cyan4973/xxHash](https://github.com/Cyan4973/xxHash) | [xxHash (BSD 2-Clause)](#xxhash-bsd-2-clause) |
| zlib-ng | 2.3.3 (`1273109`) | zlib | [zlib-ng/zlib-ng](https://github.com/zlib-ng/zlib-ng/tree/12731092979c6d07f42da27da673a9f6c7b13586) | [zlib License](#zlib-license) |
| Zstandard | `f8745da` | BSD 3-Clause or GPLv2; used under BSD 3-Clause | [facebook/zstd](https://github.com/facebook/zstd/tree/f8745da6ff1ad1e7bab384bd1f9d742439278e99) | [Zstandard (BSD 3-Clause)](#zstandard-bsd-3-clause) |
| Parts of TigerBeetle's IO code | `532c8b7` | Apache 2.0 | [tigerbeetle/tigerbeetle](https://github.com/tigerbeetle/tigerbeetle/blob/532c8b70b9142c17e07737ab6d3da68d7500cbca/src/io/windows.zig) | [Apache 2.0](#apache-license-20) |
| `__cxa_thread_atexit` fallback from LLVM libc++abi | llvmorg-19.1.0 | Apache 2.0 with LLVM exception | [llvm/llvm-project](https://github.com/llvm/llvm-project/blob/llvmorg-19.1.0/libcxxabi/src/cxa_thread_atexit.cpp) | [Apache 2.0](#apache-license-20) |
| The Rust standard library | The Rust toolchain Bun builds with | MIT or Apache 2.0; used under Apache 2.0. Not named on Bun's license page | [rust-lang/rust](https://github.com/rust-lang/rust) | [Apache 2.0](#apache-license-20) |

#### Code ported for `bun lint`, `bun fmt` and `bun check`

Bun's `LICENSE.md` at 1.4.5 lists code that its linter, formatter and type checker port from other projects: rules, options, messages,
parsers, printers and lookup tables. That code is part of every Bun binary, so it is part of `cove`.

| Project | What Bun uses | License | Source |
|---|---|---|---|
| typescript-go | The type checker of `bun check` and the parser shared with `bun lint` and `bun fmt`, with TypeScript's diagnostic messages and `lib.*.d.ts` files | Apache 2.0, with a NOTICE file | [github.com/microsoft/typescript-go](https://github.com/microsoft/typescript-go) |
| ESLint | Code path analysis, rule helpers, config and comment handling, many rules, presets, and parts of Bun's lint bindings | MIT | [github.com/eslint/eslint](https://github.com/eslint/eslint) |
| typescript-eslint | Rules, `type-utils`, plugin helpers, presets, `typescript-estree` messages, `scope-manager` globals | MIT | [github.com/typescript-eslint/typescript-eslint](https://github.com/typescript-eslint/typescript-eslint) |
| esquery | Selectors | BSD 3-Clause | [github.com/estools/esquery](https://github.com/estools/esquery) |
| @eslint-community/regexpp | Port | MIT | [github.com/eslint-community/regexpp](https://github.com/eslint-community/regexpp) |
| @eslint-community/eslint-utils | Port | MIT | [github.com/eslint-community/eslint-utils](https://github.com/eslint-community/eslint-utils) |
| levn | Port | MIT | [github.com/gkz/levn](https://github.com/gkz/levn) |
| natural-compare-lite | Port | MIT | [github.com/litejs/natural-compare-lite](https://github.com/litejs/natural-compare-lite) |
| ts-api-utils | Parts | MIT | [github.com/JoshuaKGoldberg/ts-api-utils](https://github.com/JoshuaKGoldberg/ts-api-utils) |
| @eslint/eslintrc | Parts | MIT | [github.com/eslint/eslintrc](https://github.com/eslint/eslintrc) |
| ajv | Error messages | MIT | [github.com/ajv-validator/ajv](https://github.com/ajv-validator/ajv) |
| acorn | Error messages | MIT | [github.com/acornjs/acorn](https://github.com/acornjs/acorn) |
| optionator | Error messages | MIT | [github.com/gkz/optionator](https://github.com/gkz/optionator) |
| globals | Lists of globals | MIT | [github.com/sindresorhus/globals](https://github.com/sindresorhus/globals) |
| is-core-module | List of core modules | MIT | [github.com/inspect-js/is-core-module](https://github.com/inspect-js/is-core-module) |
| espree | Error messages | BSD 2-Clause | [github.com/eslint/js/tree/main/packages/espree](https://github.com/eslint/js/tree/main/packages/espree) |
| V8 | `JSON.parse` error messages | BSD 3-Clause | [github.com/v8/v8](https://github.com/v8/v8) |
| @eslint/plugin-kit, @eslint/config-array, @eslint/config-helpers, @eslint/compat | Parts | Apache 2.0 | [github.com/eslint/rewrite](https://github.com/eslint/rewrite) |
| ignore | Pattern-to-regular-expression table | MIT | [github.com/kaelzhang/node-ignore](https://github.com/kaelzhang/node-ignore) |
| is-glob | Port | MIT | [github.com/micromatch/is-glob](https://github.com/micromatch/is-glob) |
| is-extglob | Port | MIT | [github.com/jonschlinkert/is-extglob](https://github.com/jonschlinkert/is-extglob) |
| glob-parent | Port | ISC | [github.com/gulpjs/glob-parent](https://github.com/gulpjs/glob-parent) |
| eslint-plugin-react-hooks | Rules | MIT | [github.com/facebook/react/tree/main/packages/eslint-plugin-react-hooks](https://github.com/facebook/react/tree/main/packages/eslint-plugin-react-hooks) |
| eslint-plugin-import | Rules | MIT | [github.com/import-js/eslint-plugin-import](https://github.com/import-js/eslint-plugin-import) |
| eslint-plugin-n | Rules and Node.js version tables | MIT | [github.com/eslint-community/eslint-plugin-n](https://github.com/eslint-community/eslint-plugin-n) |
| eslint-plugin-es-x | Rules | MIT | [github.com/eslint-community/eslint-plugin-es-x](https://github.com/eslint-community/eslint-plugin-es-x) |
| eslint-plugin-react | Rules | MIT | [github.com/jsx-eslint/eslint-plugin-react](https://github.com/jsx-eslint/eslint-plugin-react) |
| eslint-plugin-prettier | Rules | MIT | [github.com/prettier/eslint-plugin-prettier](https://github.com/prettier/eslint-plugin-prettier) |
| jsx-ast-utils | A few functions | MIT | [github.com/jsx-eslint/jsx-ast-utils](https://github.com/jsx-eslint/jsx-ast-utils) |
| prettier-linter-helpers | A few functions | MIT | [github.com/prettier/prettier-linter-helpers](https://github.com/prettier/prettier-linter-helpers) |
| diff-match-patch | Parts of the text diff of `bun test` and `prettier/prettier` | Apache 2.0 | [github.com/google/diff-match-patch](https://github.com/google/diff-match-patch) |
| fast-diff | Parts of the same text diff | Apache 2.0 | [github.com/jhchen/fast-diff](https://github.com/jhchen/fast-diff) |
| oxc (oxlint, `oxc_jsdoc`, `oxc_react_compiler`, `oxc_formatter`) | Rules, messages and help text; the JavaScript and TypeScript printer of `bun fmt` | MIT | [github.com/oxc-project/oxc](https://github.com/oxc-project/oxc) |
| tsgolint | Messages | MIT | [github.com/oxc-project/tsgolint](https://github.com/oxc-project/tsgolint) |
| eslint-plugin-unicorn | Rules, by way of oxlint | MIT | [github.com/sindresorhus/eslint-plugin-unicorn](https://github.com/sindresorhus/eslint-plugin-unicorn) |
| eslint-plugin-react-perf | Rules, by way of oxlint | MIT | [github.com/cvazac/eslint-plugin-react-perf](https://github.com/cvazac/eslint-plugin-react-perf) |
| eslint-plugin-jsx-a11y | Rules, by way of oxlint | MIT | [github.com/jsx-eslint/eslint-plugin-jsx-a11y](https://github.com/jsx-eslint/eslint-plugin-jsx-a11y) |
| @next/eslint-plugin-next | Rules, by way of oxlint | MIT | [github.com/vercel/next.js/tree/canary/packages/eslint-plugin-next](https://github.com/vercel/next.js/tree/canary/packages/eslint-plugin-next) |
| eslint-plugin-jest | Rules, by way of oxlint | MIT | [github.com/jest-community/eslint-plugin-jest](https://github.com/jest-community/eslint-plugin-jest) |
| @vitest/eslint-plugin | Rules, by way of oxlint | MIT | [github.com/vitest-dev/eslint-plugin-vitest](https://github.com/vitest-dev/eslint-plugin-vitest) |
| eslint-plugin-promise | Rules, by way of oxlint | ISC | [github.com/eslint-community/eslint-plugin-promise](https://github.com/eslint-community/eslint-plugin-promise) |
| aria-query | ARIA tables, by way of oxlint | Apache 2.0 | [github.com/A11yance/aria-query](https://github.com/A11yance/aria-query) |
| Prettier | Printers, document printer, option, pragma, range and cursor handling, HTML tables | MIT | [github.com/prettier/prettier](https://github.com/prettier/prettier) |
| Biome | The formatter IR and printer, by way of `oxc_formatter` | MIT | [github.com/biomejs/biome](https://github.com/biomejs/biome) |
| postcss | Parser | MIT | [github.com/postcss/postcss](https://github.com/postcss/postcss) |
| postcss-scss | Parser | MIT | [www.npmjs.com/package/postcss-scss](https://www.npmjs.com/package/postcss-scss) |
| postcss-less | Parser | MIT | [www.npmjs.com/package/postcss-less](https://www.npmjs.com/package/postcss-less) |
| postcss-selector-parser | Parser | MIT | [github.com/postcss/postcss-selector-parser](https://github.com/postcss/postcss-selector-parser) |
| postcss-media-query-parser | Parser | MIT (the package has no license file) | [github.com/dryoma/postcss-media-query-parser](https://github.com/dryoma/postcss-media-query-parser) |
| postcss-values-parser 2.0.1 (the version Prettier uses; later versions are MPL 2.0) | Parser | MIT | [www.npmjs.com/package/postcss-values-parser/v/2.0.1](https://www.npmjs.com/package/postcss-values-parser/v/2.0.1) |
| angular-html-parser | Parser | MIT | [www.npmjs.com/package/angular-html-parser](https://www.npmjs.com/package/angular-html-parser) |
| graphql-js | Parser | MIT | [github.com/graphql/graphql-js](https://github.com/graphql/graphql-js) |
| @glimmer/syntax | Parser | MIT | [github.com/glimmerjs/glimmer-vm](https://github.com/glimmerjs/glimmer-vm) |
| simple-html-tokenizer | Parser | MIT | [github.com/tildeio/simple-html-tokenizer](https://github.com/tildeio/simple-html-tokenizer) |
| @angular/compiler | Parser | MIT | [github.com/angular/angular](https://github.com/angular/angular) |
| yaml-unist-parser | Parts | MIT | [www.npmjs.com/package/yaml-unist-parser](https://www.npmjs.com/package/yaml-unist-parser) |
| angular-estree-parser | Parts | MIT | [www.npmjs.com/package/angular-estree-parser](https://www.npmjs.com/package/angular-estree-parser) |
| @handlebars/parser | Port | ISC (the package has no license file) | [github.com/handlebars-lang/handlebars-parser](https://github.com/handlebars-lang/handlebars-parser) |
| yaml | One file | ISC | [www.npmjs.com/package/yaml](https://www.npmjs.com/package/yaml) |
| @trivago/prettier-plugin-sort-imports | Import sorting | Apache 2.0 | [github.com/trivago/prettier-plugin-sort-imports](https://github.com/trivago/prettier-plugin-sort-imports) |
| @ianvs/prettier-plugin-sort-imports | Import sorting | Apache 2.0 | [github.com/ianvs/prettier-plugin-sort-imports](https://github.com/ianvs/prettier-plugin-sort-imports) |
| TypeScript | `organizeImports.ts` | Apache 2.0, with a NOTICE file | [github.com/microsoft/TypeScript](https://github.com/microsoft/TypeScript) |
| jest-docblock | Port | MIT | [github.com/jestjs/jest/tree/main/packages/jest-docblock](https://github.com/jestjs/jest/tree/main/packages/jest-docblock) |
| sort-package-json (crate) | Port | MIT | [crates.io/crates/sort-package-json](https://crates.io/crates/sort-package-json) |
| oxc-toml (crate, a fork of taplo) | Port | MIT | [crates.io/crates/oxc-toml](https://crates.io/crates/oxc-toml) |
| @babel/generator | Parts | MIT | [github.com/babel/babel](https://github.com/babel/babel) |
| micromark | Parts | MIT | [github.com/micromark/micromark](https://github.com/micromark/micromark) |
| editorconfig-core-js-without-wasm | Parts | MIT | [github.com/fisker/editorconfig-core-js-without-wasm](https://github.com/fisker/editorconfig-core-js-without-wasm) |
| emoji-regex | Source of the character width tables | MIT | [github.com/mathiasbynens/emoji-regex](https://github.com/mathiasbynens/emoji-regex) |
| get-east-asian-width | Source of the character width tables | MIT | [github.com/sindresorhus/get-east-asian-width](https://github.com/sindresorhus/get-east-asian-width) |
| narrow-emojis | Source of the character width tables | MIT | [www.npmjs.com/package/narrow-emojis](https://www.npmjs.com/package/narrow-emojis) |
| prettier-plugin-tailwindcss | Parts of Tailwind class sorting | MIT | [github.com/tailwindlabs/prettier-plugin-tailwindcss](https://github.com/tailwindlabs/prettier-plugin-tailwindcss) |
| prettier-plugin-svelte | Svelte formatting | MIT | [github.com/sveltejs/prettier-plugin-svelte](https://github.com/sveltejs/prettier-plugin-svelte) |
| Svelte | Template parser | MIT | [github.com/sveltejs/svelte](https://github.com/sveltejs/svelte) |
| sort-package-json (npm) | `package.json` sorting | MIT | [github.com/keithamus/sort-package-json](https://github.com/keithamus/sort-package-json) |
| git-hooks-list | List | MIT | [github.com/fisker/git-hooks-list](https://github.com/fisker/git-hooks-list) |

Notices: [MIT](#mit-license), [ISC](#isc-license), [Apache 2.0](#apache-license-20), [esquery (BSD 3-Clause)](#esquery-bsd-3-clause), [espree (BSD 2-Clause)](#espree-bsd-2-clause) and [V8 (BSD 3-Clause)](#v8-bsd-3-clause).

#### Polyfills

Bun embeds browser polyfills of Node.js modules and uses them when code bundled for the browser imports such a module. Bun 1.4.5 builds
them in [`src/node-fallbacks`](https://github.com/oven-sh/bun/tree/bun-v1.4.5/src/node-fallbacks) from files of its own (`path`, `url`
and `util` there are derived from Node.js and keep Node.js's MIT notice; `vendor/` holds copies of `base64-js` and `ieee754`) and from
the npm packages below, which are the complete lockfile of that directory. Each package's source is on npm at
`https://www.npmjs.com/package/<name>`.

Bun's license page also lists `acorn`, `acorn-walk`, `constants-browserify`, `os-browserify`, `path-browserify`, `stream-browserify`,
`timers-browserify`, `tty-browserify`, `url` and `vm-browserify` as polyfills (all MIT). None of them is in that lockfile at 1.4.5.

| License | Packages |
|---|---|
| MIT | `abort-controller` 3.0.0, `asn1.js` 4.10.1, `assert` 2.1.0, `available-typed-arrays` 1.0.7, `base64-js` 1.5.1, `bn.js` 4.12.2, `bn.js` 5.2.2, `brorand` 1.1.0, `browserify-aes` 1.2.0, `browserify-cipher` 1.0.1, `browserify-des` 1.0.2, `browserify-rsa` 4.1.1, `browserify-zlib` 0.2.0, `buffer` 5.0.5, `buffer` 6.0.3, `buffer-xor` 1.0.3, `builtin-status-codes` 3.0.0, `call-bind` 1.0.8, `call-bind-apply-helpers` 1.0.2, `call-bound` 1.0.4, `cipher-base` 1.0.7, `core-util-is` 1.0.3, `create-ecdh` 4.0.4, `create-hash` 1.2.0, `create-hmac` 1.1.7, `crypto-browserify` 3.12.1, `define-data-property` 1.1.4, `define-properties` 1.2.1, `des.js` 1.1.0, `diffie-hellman` 5.0.3, `dunder-proto` 1.0.1, `elliptic` 6.6.1, `es-define-property` 1.0.1, `es-errors` 1.3.0, `es-object-atoms` 1.1.1, `event-target-shim` 5.0.1, `events` 3.3.0, `evp_bytestokey` 1.0.3, `for-each` 0.3.5, `function-bind` 1.1.2, `generator-function` 2.0.1, `get-intrinsic` 1.3.0, `get-proto` 1.0.1, `gopd` 1.2.0, `has-property-descriptors` 1.0.2, `has-symbols` 1.1.0, `has-tostringtag` 1.0.2, `hash-base` 3.0.5, `hash-base` 3.1.2, `hash.js` 1.1.7, `hasown` 2.0.2, `hmac-drbg` 1.0.1, `https-browserify` 1.0.0, `is-arguments` 1.2.0, `is-callable` 1.2.7, `is-generator-function` 1.1.2, `is-nan` 1.3.2, `is-regex` 1.2.1, `is-typed-array` 1.1.15, `isarray` 1.0.0, `isarray` 2.0.5, `math-intrinsics` 1.1.0, `md5.js` 1.3.5, `miller-rabin` 4.0.1, `minimalistic-crypto-utils` 1.0.1, `object-is` 1.1.6, `object-keys` 1.1.1, `object.assign` 4.1.7, `pbkdf2` 3.1.5, `possible-typed-array-names` 1.1.0, `process` 0.11.10, `process-nextick-args` 2.0.1, `public-encrypt` 4.0.3, `punycode` 2.3.1, `querystring-es3` 1.0.0-0, `randombytes` 2.1.0, `randomfill` 1.0.4, `react-refresh` 0.17.0, `readable-stream` 2.3.8, `readable-stream` 3.6.2, `readable-stream` 4.7.0, `ripemd160` 2.0.3, `safe-buffer` 5.1.2, `safe-buffer` 5.2.1, `safe-regex-test` 1.1.0, `set-function-length` 1.2.2, `stream-http` 3.2.0, `string_decoder` 1.1.1, `string_decoder` 1.3.0, `to-buffer` 1.2.2, `typed-array-buffer` 1.0.3, `util` 0.12.5, `util-deprecate` 1.0.2, `which-typed-array` 1.1.19, `xtend` 4.0.2 |
| ISC | `browserify-sign` 4.2.5, `inherits` 2.0.4, `minimalistic-assert` 1.0.1, `parse-asn1` 5.1.9 |
| BSD 3-Clause ([ieee754 (BSD 3-Clause)](#ieee754-bsd-3-clause)) | `ieee754` 1.2.1 |
| MIT and BSD 3-Clause ([sha.js: Paul Johnston's code (BSD 3-Clause)](#shajs-paul-johnstons-code-bsd-3-clause)) | `sha.js` 2.4.12 |
| MIT and zlib | `pako` 1.0.11 |
| [Artistic License 2.0](#artistic-license-20) | `domain-browser` 4.23.0 |

#### Rust crates

Bun 1.4.5 contains Rust code. Its [`Cargo.lock`](https://github.com/oven-sh/bun/blob/bun-v1.4.5/Cargo.lock) resolves the
crates below from crates.io (`https://crates.io/crates/<name>/<version>`). Some of them are only used to build Bun (procedural macros,
build scripts, benchmarks) or only on other platforms (Windows, WebAssembly); all are listed. Where a crate offers a choice of licenses,
the table says which one applies here.

| Crates | License used | Notice |
|---|---|---|
| `allocator-api2` 0.2.21, `anes` 0.1.6, `anstyle` 1.0.14, `anyhow` 1.0.102, `arrayvec` 0.7.6, `base64` 0.22.1, `bitflags` 2.11.1, `blake2` 0.10.6, `block-buffer` 0.10.4, `blowfish` 0.9.1, `bstr` 1.12.1, `bumpalo` 3.20.2, `cast` 0.3.0, `cfg-if` 1.0.4, `cipher` 0.4.4, `clap` 4.6.1, `clap_builder` 4.6.0, `clap_lex` 1.1.0, `cpufeatures` 0.2.17, `crossbeam-deque` 0.8.6, `crossbeam-epoch` 0.9.18, `crossbeam-utils` 0.8.21, `crypto-common` 0.1.7, `digest` 0.10.7, `dtoa` 1.0.11, `either` 1.15.0, `enum-map` 2.7.3, `enum-map-derive` 0.17.0, `errno` 0.3.14, `futures-core` 0.3.32, `futures-task` 0.3.32, `futures-util` 0.3.32, `getrandom` 0.4.2, `half` 2.7.1, `hashbrown` 0.15.5, `hashbrown` 0.16.1, `hashbrown` 0.17.0, `heck` 0.5.0, `hermit-abi` 0.5.2, `inout` 0.1.4, `itoa` 1.0.18, `js-sys` 0.3.98, `leb128fmt` 0.1.0, `libc` 0.2.186, `log` 0.4.29, `mime` 0.3.17, `num-traits` 0.2.19, `once_cell` 1.21.4, `paste` 1.0.15, `prettyplease` 0.2.37, `proc-macro2` 1.0.106, `quote` 1.0.45, `rayon` 1.12.0, `rayon-core` 1.13.0, `regex` 1.12.3, `regex-automata` 0.4.14, `regex-syntax` 0.8.10, `roxmltree` 0.20.0, `rustc_version` 0.4.1, `rustversion` 1.0.22, `scopeguard` 1.2.0, `semver` 1.0.28, `serde` 1.0.228, `serde_core` 1.0.228, `serde_derive` 1.0.228, `serde_json` 1.0.149, `servo_arc` 0.4.3, `sha3` 0.10.9, `smallvec` 1.15.1, `stable_deref_trait` 1.2.1, `syn` 2.0.117, `thiserror` 2.0.18, `thiserror-impl` 2.0.18, `typenum` 1.20.0, `unicode-xid` 0.2.6, `wasm-bindgen` 0.2.121, `wasm-bindgen-macro` 0.2.121, `wasm-bindgen-macro-support` 0.2.121, `wasm-bindgen-shared` 0.2.121, `web-sys` 0.3.98, `windows-link` 0.2.1, `windows-sys` 0.59.0, `windows-sys` 0.61.2, `windows-targets` 0.52.6, `windows_aarch64_gnullvm` 0.52.6, `windows_aarch64_msvc` 0.52.6, `windows_i686_gnu` 0.52.6, `windows_i686_gnullvm` 0.52.6, `windows_i686_msvc` 0.52.6, `windows_x86_64_gnu` 0.52.6, `windows_x86_64_gnullvm` 0.52.6, `windows_x86_64_msvc` 0.52.6, `criterion-plot` 0.5.0, `enumset` 1.1.10, `enumset_derive` 0.14.0, `id-arena` 2.3.0, `ident_case` 1.0.1, `itertools` 0.10.5, `siphasher` 1.0.3, `version_check` 0.9.5, `autocfg` 1.5.0, `criterion` 0.5.1, `equivalent` 1.0.2, `fastrand` 2.4.1, `indexmap` 2.14.0, `keccak` 0.1.6, `pin-project-lite` 0.2.17, `rustc-hash` 2.1.2, `tinytemplate` 1.2.1, `zeroize` 1.8.2, `fnv` 1.0.7, `linux-raw-sys` 0.4.15, `rustix` 0.38.44, `wasip2` 1.0.3+wasi-0.2.9, `wasip3` 0.4.0+wasi-0.3.0-rc-2026-01-06, `wasm-encoder` 0.244.0, `wasm-metadata` 0.244.0, `wasmparser` 0.244.0, `wit-bindgen` 0.51.0, `wit-bindgen` 0.57.1, `wit-bindgen-core` 0.51.0, `wit-bindgen-rust` 0.51.0, `wit-bindgen-rust-macro` 0.51.0, `wit-component` 0.244.0, `wit-parser` 0.244.0, `zerocopy` 0.8.48, `zerocopy-derive` 0.8.48, `bytemuck` 1.25.0, `r-efi` 6.0.0, `ciborium` 0.2.2, `ciborium-io` 0.2.2, `ciborium-ll` 0.2.2 | Apache 2.0 (where a crate also offers MIT, BSD 2-Clause, zlib or LGPL 2.1, Apache 2.0 is the one used) | [Apache 2.0](#apache-license-20) |
| `encoding_rs` 0.8.35 | Apache 2.0, and BSD 3-Clause for its WHATWG data | [Apache 2.0](#apache-license-20), [encoding_rs: WHATWG data (BSD 3-Clause)](#encoding_rs-whatwg-data-bsd-3-clause) |
| `unicode-ident` 1.0.24 | Apache 2.0, and the Unicode License V3 for its Unicode data | [Apache 2.0](#apache-license-20), [Unicode](#icu-and-unicode-licenses) |
| `bcrypt` 0.19.0, `blake2b_simd` 1.0.4, `crunchy` 0.2.4, `darling` 0.21.3, `darling_core` 0.21.3, `darling_macro` 0.21.3, `derive_more` 2.1.1, `derive_more-impl` 2.1.1, `generic-array` 0.14.7, `is-terminal` 0.4.17, `new_debug_unreachable` 1.0.6, `oorandom` 11.1.5, `phf` 0.13.1, `phf_codegen` 0.13.1, `phf_generator` 0.13.1, `phf_macros` 0.13.1, `phf_shared` 0.13.1, `plotters` 0.3.7, `plotters-backend` 0.3.7, `plotters-svg` 0.3.7, `precomputed-hash` 0.1.1, `quick-xml` 0.38.4, `slab` 0.4.12, `strum` 0.26.3, `strum_macros` 0.26.4, `xml-rs` 0.8.29, `zmij` 1.0.21 | MIT | [MIT](#mit-license) |
| `aho-corasick` 1.1.4, `byteorder` 1.5.0, `memchr` 2.8.0, `winapi-util` 0.1.11, `same-file` 1.0.6, `walkdir` 2.5.0 | The Unlicense (offered with MIT), which needs no notice | None |
| `constant_time_eq` 0.4.2 | CC0 1.0 (offered with MIT-0 and Apache 2.0), which needs no notice | None |
| `const_format` 0.2.36, `const_format_proc_macros` 0.2.34, `foldhash` 0.1.5, `foldhash` 0.2.0, `konst` 0.2.20, `konst_macro_rules` 0.2.19 | zlib | [zlib License](#zlib-license) |
| `arrayref` 0.3.9 | BSD 2-Clause | [arrayref (BSD 2-Clause)](#arrayref-bsd-2-clause) |
| `subtle` 2.6.1 | BSD 3-Clause | [subtle (BSD 3-Clause)](#subtle-bsd-3-clause) |
| `cssparser` 0.36.0, `cssparser-macros` 0.6.1, `dtoa-short` 0.3.5, `selectors` 0.33.0 | Mozilla Public License 2.0 | [MPL 2.0](#mozilla-public-license-20) |

The MPL 2.0 crates' source code is on crates.io at the versions above and in their repositories ([servo/rust-cssparser](https://github.com/servo/rust-cssparser),
[servo/stylo](https://github.com/servo/stylo) for `selectors`, [servo/dtoa-short](https://github.com/servo/dtoa-short)).

#### Other credits

- Bun's JavaScript transpiler, CSS lexer and Node.js module resolver are ports of [esbuild](https://github.com/evanw/esbuild) (MIT).
- Bun's CSS parser is derived from [Lightning CSS](https://github.com/parcel-bundler/lightningcss) and [Servo](https://github.com/servo/servo),
  both under the [Mozilla Public License 2.0](#mozilla-public-license-20). That code is in Bun's source at the matching tag (`src/css`).

### Relinking `cove` with a modified JavaScriptCore or TinyCC

JavaScriptCore (LGPL 2) and TinyCC (LGPL 2.1) are linked statically into Bun, and Bun's executable is the base of every `cove` binary. The
LGPL lets you modify these libraries and relink `cove` with them (section 6 of both licenses). Everything needed is public:

- Cove's complete source: this repository. `cove version` prints the version; the matching source is the tag `v<version>`.
- Bun's source at the matching tag (for example `bun-v1.4.5`), including the C++ bindings that use JavaScriptCore:
  [oven-sh/bun](https://github.com/oven-sh/bun).
- JavaScriptCore's source: [oven-sh/WebKit](https://github.com/oven-sh/WebKit) at the commit that Bun version pins (above).
- TinyCC's source: [oven-sh/tinycc](https://github.com/oven-sh/tinycc) at the commit pinned in
  [`scripts/build/deps/tinycc.ts`](https://github.com/oven-sh/bun/blob/bun-v1.4.5/scripts/build/deps/tinycc.ts) (`05f0faf` for Bun 1.4.5).

1. Build Bun with your changes, following [Bun's license page](https://bun.com/docs/project/license) and its
   [contributing guide](https://github.com/oven-sh/bun/blob/bun-v1.4.5/docs/project/contributing.mdx), which also lists the toolchain:

   ```sh
   git clone --branch bun-v1.4.5 https://github.com/oven-sh/bun && cd bun
   git clone https://github.com/oven-sh/WebKit vendor/WebKit
   bun sync-webkit-source        # checks out the WebKit commit pinned in WEBKIT_VERSION
   # change vendor/WebKit; for TinyCC see scripts/build/deps/README.md (local checkouts) or change TINYCC_COMMIT
   bun run build:release:local   # release build against the local WebKit, written to build/release-local/
   ```

   `bun run build:local` (the command on Bun's license page) makes a debug build in `build/debug-local/` instead. Build one Bun for
   each platform you want a `cove` for.

2. Compile `cove` the way [`scripts/release/backend.ts`](scripts/release/backend.ts) does, with your Bun both running the build and
   embedded as the runtime:

   ```sh
   git clone --branch v<version> https://github.com/powtick/cove && cd cove
   MYBUN=/path/to/bun/build/release-local/bun
   "$MYBUN" install --frozen-lockfile
   "$MYBUN" build --conditions=source --compile --target=bun-darwin-arm64 \
     --compile-executable-path="$MYBUN" \
     backend/src/cli.ts --outfile cove \
     --define 'COVE_BUILD_VERSION="<version>"' \
     --define 'COVE_RELEASE_SPKI="<release public key>"'
   ```

   - `--conditions=source` is required. The default entry points of the Agent Bridge Protocol packages name build output (`dist/`),
     which is not in the repository; the `source` condition compiles their TypeScript sources, as the release does.
   - `--target` is `bun-darwin-arm64`, `bun-darwin-x64`, `bun-linux-arm64` or `bun-linux-x64` (the release script writes `macos` as
     `darwin`). `--compile-executable-path` makes Bun embed the given executable instead of an official Bun for that target, so pass a
     Bun built for the same platform as `--target`.
   - `COVE_BUILD_VERSION` is the version `cove version` prints. `COVE_RELEASE_SPKI` is the release signing public key (base64 SPKI) that
     the hub and nodes check downloaded `cove` releases against; to keep accepting official releases, use the `public_key` value in the
     `install-hub.sh` attached to the release.
   - Compiling can leave a copy of the embedded executable (a hidden `*.bun-build` file) in the working directory; delete it
     afterwards. The release script compiles in a temporary directory for this reason.
   - `bun run backend:dist` runs the same compile for all four targets but does not pass `--compile-executable-path`, and it signs with
     a key of its own in `~/.config/cove/` (or `$XDG_CONFIG_HOME/cove/`), so use the command above for a modified runtime.

3. Check the result: `BUN_BE_BUN=1 ./cove --revision` prints the version and commit of the Bun you built.

## The hub container image

`ghcr.io/powtick/cove-hub` is built from [`deploy/docker/Dockerfile.hub`](deploy/docker/Dockerfile.hub): `FROM postgres:18`, the official
PostgreSQL image, with the Linux `cove` binary added. It therefore redistributes everything in that image.

| Component | License | Source |
|---|---|---|
| PostgreSQL 18 (server and client tools, including `pg_dump` and `pg_restore`), installed as Debian packages from the PostgreSQL apt repository | [PostgreSQL License](#postgresql-license) | [postgresql.org](https://www.postgresql.org/about/licence/) |
| The Debian 13 ("trixie") base system and the other Debian packages in the image | Each package's own license, in `/usr/share/doc/<package>/copyright` inside the image | [Debian package sources](https://sources.debian.org) |
| gosu, which the official image downloads from its releases | [Apache 2.0](#apache-license-20) | [tianon/gosu](https://github.com/tianon/gosu) |
| `cove` | See [The `cove` binary](#the-cove-binary) | This repository |

The `postgres:18` tag follows PostgreSQL 18 point releases and Debian updates; the image is defined in
[docker-library/postgres](https://github.com/docker-library/postgres) (`18/trixie`). At the time of writing it is PostgreSQL 18.7 on
Debian 13.

The Docker Compose setup created by `deploy/install-hub.sh` also runs the unmodified official `postgres:18` image as the database; that
image is pulled from Docker Hub, not redistributed by Cove.

## The desktop app

The desktop app is an [Electron](https://www.electronjs.org) 45.6.1 application (MIT). Electron contains Chromium, Node.js, V8 and
other components. electron-builder 26.18.1 moves Electron's `LICENSE` and Chromium's `LICENSES.chromium.html`, which lists the licenses of
Chromium and everything it includes, into the app bundle as `Cove.app/Contents/Resources/LICENSE.electron.txt` and
`Cove.app/Contents/Resources/LICENSES.chromium.html`.

electron-vite bundles the main process, the preload script and the renderer, with every npm dependency, into `out/`, and the app ships
only that output ([`scripts/release/bundled.mjs`](scripts/release/bundled.mjs) keeps electron-builder from adding `node_modules`). These
packages end up in the bundle; the list follows the import graph of `desktop/src` with the production build conditions. Fonts are under
[Design assets](#design-assets).

| Packages | License | Source |
|---|---|---|
| `bail` 2.0.2 | MIT | [github.com/wooorm/bail](https://github.com/wooorm/bail) |
| `@base-ui/react` 1.9.0, `@base-ui/utils` 0.5.0 | MIT | [github.com/mui/base-ui](https://github.com/mui/base-ui) |
| `ccount` 2.0.1 | MIT | [github.com/wooorm/ccount](https://github.com/wooorm/ccount) |
| `character-entities-html4` 2.1.0 | MIT | [github.com/wooorm/character-entities-html4](https://github.com/wooorm/character-entities-html4) |
| `character-entities-legacy` 3.0.0 | MIT | [github.com/wooorm/character-entities-legacy](https://github.com/wooorm/character-entities-legacy) |
| `@codemirror/autocomplete` 6.20.4 | MIT | [code.haverbeke.berlin/codemirror/autocomplete](https://code.haverbeke.berlin/codemirror/autocomplete) |
| `@codemirror/commands` 6.11.2 | MIT | [code.haverbeke.berlin/codemirror/commands](https://code.haverbeke.berlin/codemirror/commands) |
| `@codemirror/lang-css` 6.3.1 | MIT | [github.com/codemirror/lang-css](https://github.com/codemirror/lang-css) |
| `@codemirror/lang-html` 6.4.12 | MIT | [code.haverbeke.berlin/codemirror/lang-html](https://code.haverbeke.berlin/codemirror/lang-html) |
| `@codemirror/lang-javascript` 6.2.5 | MIT | [github.com/codemirror/lang-javascript](https://github.com/codemirror/lang-javascript) |
| `@codemirror/lang-json` 6.0.2 | MIT | [github.com/codemirror/lang-json](https://github.com/codemirror/lang-json) |
| `@codemirror/lang-markdown` 6.5.3 | MIT | [code.haverbeke.berlin/codemirror/lang-markdown](https://code.haverbeke.berlin/codemirror/lang-markdown) |
| `@codemirror/lang-vue` 0.1.3 | MIT | [github.com/codemirror/lang-vue](https://github.com/codemirror/lang-vue) |
| `@codemirror/language` 6.13.1 | MIT | [code.haverbeke.berlin/codemirror/language](https://code.haverbeke.berlin/codemirror/language) |
| `@codemirror/legacy-modes` 6.5.5, `@codemirror/streamparser` 6.0.0 | MIT | [code.haverbeke.berlin/codemirror/legacy-modes](https://code.haverbeke.berlin/codemirror/legacy-modes) |
| `@codemirror/state` 6.7.6 | MIT | [code.haverbeke.berlin/codemirror/state](https://code.haverbeke.berlin/codemirror/state) |
| `@codemirror/view` 6.44.3 | MIT | [code.haverbeke.berlin/codemirror/view](https://code.haverbeke.berlin/codemirror/view) |
| `comma-separated-tokens` 2.0.3 | MIT | [github.com/wooorm/comma-separated-tokens](https://github.com/wooorm/comma-separated-tokens) |
| `crelt` 1.0.7 | MIT | [code.haverbeke.berlin/marijn/crelt](https://code.haverbeke.berlin/marijn/crelt) |
| `decode-named-character-reference` 1.3.0 | MIT | [github.com/wooorm/decode-named-character-reference](https://github.com/wooorm/decode-named-character-reference) |
| `devlop` 1.1.0 | MIT | [github.com/wooorm/devlop](https://github.com/wooorm/devlop) |
| `escape-string-regexp` 5.0.0 | MIT | [github.com/sindresorhus/escape-string-regexp](https://github.com/sindresorhus/escape-string-regexp) |
| `estree-util-is-identifier-name` 3.0.0 | MIT | [github.com/syntax-tree/estree-util-is-identifier-name](https://github.com/syntax-tree/estree-util-is-identifier-name) |
| `extend` 3.0.2 | MIT | [github.com/justmoon/node-extend](https://github.com/justmoon/node-extend) |
| `@floating-ui/core` 1.8.0, `@floating-ui/dom` 1.8.0, `@floating-ui/react-dom` 2.1.9, `@floating-ui/utils` 0.2.12 | MIT | [github.com/floating-ui/floating-ui](https://github.com/floating-ui/floating-ui) |
| `get-east-asian-width` 1.7.0 | MIT | [github.com/sindresorhus/get-east-asian-width](https://github.com/sindresorhus/get-east-asian-width) |
| `hast-util-to-html` 9.0.7 | MIT | [github.com/syntax-tree/hast-util-to-html](https://github.com/syntax-tree/hast-util-to-html) |
| `hast-util-to-jsx-runtime` 2.3.7 | MIT | [github.com/syntax-tree/hast-util-to-jsx-runtime](https://github.com/syntax-tree/hast-util-to-jsx-runtime) |
| `hast-util-whitespace` 3.0.0 | MIT | [github.com/syntax-tree/hast-util-whitespace](https://github.com/syntax-tree/hast-util-whitespace) |
| `html-url-attributes` 3.0.1 | MIT | [github.com/rehypejs/rehype-minify/tree/main/packages/html-url-attributes](https://github.com/rehypejs/rehype-minify/tree/main/packages/html-url-attributes) |
| `html-void-elements` 3.0.0 | MIT | [github.com/wooorm/html-void-elements](https://github.com/wooorm/html-void-elements) |
| `inline-style-parser` 0.2.9 | MIT | [github.com/remarkablemark/inline-style-parser](https://github.com/remarkablemark/inline-style-parser) |
| `is-plain-obj` 4.1.0 | MIT | [github.com/sindresorhus/is-plain-obj](https://github.com/sindresorhus/is-plain-obj) |
| `lean-qr` 2.7.4 | MIT | [github.com/davidje13/lean-qr](https://github.com/davidje13/lean-qr) |
| `@lezer/common` 1.5.7 | MIT | [code.haverbeke.berlin/lezer/common](https://code.haverbeke.berlin/lezer/common) |
| `@mermaid-js/tiny` 12.4.1, which bundles Mermaid with DOMPurify (Apache 2.0 or MPL 2.0), lodash-es (MIT), d3 (ISC) and the other packages named in its `THIRD_PARTY_NOTICES` | MIT | [github.com/mermaid-js/mermaid](https://github.com/mermaid-js/mermaid) |
| `@lezer/css` 1.3.9 | MIT | [code.haverbeke.berlin/lezer/css](https://code.haverbeke.berlin/lezer/css) |
| `@lezer/highlight` 1.2.5 | MIT | [code.haverbeke.berlin/lezer/highlight](https://code.haverbeke.berlin/lezer/highlight) |
| `@lezer/html` 1.3.14 | MIT | [code.haverbeke.berlin/lezer/html](https://code.haverbeke.berlin/lezer/html) |
| `@lezer/javascript` 1.5.8 | MIT | [code.haverbeke.berlin/lezer/javascript](https://code.haverbeke.berlin/lezer/javascript) |
| `@lezer/json` 1.0.3 | MIT | [github.com/lezer-parser/json](https://github.com/lezer-parser/json) |
| `@lezer/lr` 1.4.13 | MIT | [code.haverbeke.berlin/lezer/lr](https://code.haverbeke.berlin/lezer/lr) |
| `@lezer/markdown` 1.8.3 | MIT | [code.haverbeke.berlin/lezer/markdown](https://code.haverbeke.berlin/lezer/markdown) |
| `longest-streak` 3.1.0 | MIT | [github.com/wooorm/longest-streak](https://github.com/wooorm/longest-streak) |
| `lucide-react` 1.87.0 | ISC; icons derived from Feather are MIT ([Lucide](#lucide-isc-with-mit-for-icons-derived-from-feather)) | [github.com/lucide-icons/lucide](https://github.com/lucide-icons/lucide) |
| `@marijn/find-cluster-break` 1.0.4 | MIT | [code.haverbeke.berlin/marijn/find-cluster-break](https://code.haverbeke.berlin/marijn/find-cluster-break) |
| `markdown-table` 3.1.0 | MIT | [github.com/wooorm/markdown-table](https://github.com/wooorm/markdown-table) |
| `mdast-util-find-and-replace` 3.0.5 | MIT | [github.com/syntax-tree/mdast-util-find-and-replace](https://github.com/syntax-tree/mdast-util-find-and-replace) |
| `mdast-util-from-markdown` 2.1.0 | MIT | [github.com/syntax-tree/mdast-util-from-markdown](https://github.com/syntax-tree/mdast-util-from-markdown) |
| `mdast-util-gfm` 3.1.0 | MIT | [github.com/syntax-tree/mdast-util-gfm](https://github.com/syntax-tree/mdast-util-gfm) |
| `mdast-util-gfm-autolink-literal` 2.1.2 | MIT | [github.com/syntax-tree/mdast-util-gfm-autolink-literal](https://github.com/syntax-tree/mdast-util-gfm-autolink-literal) |
| `mdast-util-gfm-footnote` 2.1.0 | MIT | [github.com/syntax-tree/mdast-util-gfm-footnote](https://github.com/syntax-tree/mdast-util-gfm-footnote) |
| `mdast-util-gfm-strikethrough` 2.0.1 | MIT | [github.com/syntax-tree/mdast-util-gfm-strikethrough](https://github.com/syntax-tree/mdast-util-gfm-strikethrough) |
| `mdast-util-gfm-table` 2.0.1 | MIT | [github.com/syntax-tree/mdast-util-gfm-table](https://github.com/syntax-tree/mdast-util-gfm-table) |
| `mdast-util-gfm-task-list-item` 2.0.1 | MIT | [github.com/syntax-tree/mdast-util-gfm-task-list-item](https://github.com/syntax-tree/mdast-util-gfm-task-list-item) |
| `mdast-util-phrasing` 4.1.0 | MIT | [github.com/syntax-tree/mdast-util-phrasing](https://github.com/syntax-tree/mdast-util-phrasing) |
| `mdast-util-to-hast` 13.2.2 | MIT | [github.com/syntax-tree/mdast-util-to-hast](https://github.com/syntax-tree/mdast-util-to-hast) |
| `mdast-util-to-markdown` 2.2.6 | MIT | [github.com/syntax-tree/mdast-util-to-markdown](https://github.com/syntax-tree/mdast-util-to-markdown) |
| `mdast-util-to-markdown-cjk-friendly` 1.0.2, `micromark-extension-cjk-friendly` 2.0.2, `micromark-extension-cjk-friendly-util` 3.0.1, `remark-cjk-friendly` 2.3.4 | MIT | [github.com/tats-u/markdown-cjk-friendly](https://github.com/tats-u/markdown-cjk-friendly) |
| `mdast-util-to-string` 4.0.0 | MIT | [github.com/syntax-tree/mdast-util-to-string](https://github.com/syntax-tree/mdast-util-to-string) |
| `micromark` 4.0.3, `micromark-core-commonmark` 2.0.4, `micromark-factory-destination` 2.0.1, `micromark-factory-label` 2.0.1, `micromark-factory-space` 2.1.0, `micromark-factory-title` 2.0.1, `micromark-factory-whitespace` 2.0.1, `micromark-util-character` 2.1.1, `micromark-util-chunked` 2.0.1, `micromark-util-classify-character` 2.0.1, `micromark-util-combine-extensions` 2.0.1, `micromark-util-decode-numeric-character-reference` 2.0.2, `micromark-util-decode-string` 2.0.1, `micromark-util-edit-map` 1.0.0, `micromark-util-html-tag-name` 2.0.1, `micromark-util-normalize-identifier` 2.0.1, `micromark-util-resolve-all` 2.0.1, `micromark-util-sanitize-uri` 2.0.1, `micromark-util-subtokenize` 2.1.0, `micromark-util-symbol` 2.0.1 | MIT | [github.com/micromark/micromark](https://github.com/micromark/micromark) |
| `micromark-extension-gfm` 3.0.0 | MIT | [github.com/micromark/micromark-extension-gfm](https://github.com/micromark/micromark-extension-gfm) |
| `micromark-extension-gfm-autolink-literal` 2.1.0 | MIT | [github.com/micromark/micromark-extension-gfm-autolink-literal](https://github.com/micromark/micromark-extension-gfm-autolink-literal) |
| `micromark-extension-gfm-footnote` 2.1.0 | MIT | [github.com/micromark/micromark-extension-gfm-footnote](https://github.com/micromark/micromark-extension-gfm-footnote) |
| `micromark-extension-gfm-strikethrough` 2.1.0 | MIT | [github.com/micromark/micromark-extension-gfm-strikethrough](https://github.com/micromark/micromark-extension-gfm-strikethrough) |
| `micromark-extension-gfm-table` 2.1.2 | MIT | [github.com/micromark/micromark-extension-gfm-table](https://github.com/micromark/micromark-extension-gfm-table) |
| `micromark-extension-gfm-task-list-item` 2.1.0 | MIT | [github.com/micromark/micromark-extension-gfm-task-list-item](https://github.com/micromark/micromark-extension-gfm-task-list-item) |
| `oniguruma-parser` 0.12.2 | MIT | [github.com/slevithan/oniguruma-parser](https://github.com/slevithan/oniguruma-parser) |
| `oniguruma-to-es` 4.3.6 | MIT | [github.com/slevithan/oniguruma-to-es](https://github.com/slevithan/oniguruma-to-es) |
| `property-information` 7.2.0 | MIT | [github.com/wooorm/property-information](https://github.com/wooorm/property-information) |
| `react` 19.3.1, `react-dom` 19.3.1, `scheduler` 0.28.0, `use-sync-external-store` 1.7.0 | MIT | [github.com/react/react](https://github.com/react/react) |
| `react-markdown` 10.1.0 | MIT | [github.com/remarkjs/react-markdown](https://github.com/remarkjs/react-markdown) |
| `regex` 6.1.0 | MIT | [github.com/slevithan/regex](https://github.com/slevithan/regex) |
| `regex-recursion` 6.0.2 | MIT | [github.com/slevithan/regex-recursion](https://github.com/slevithan/regex-recursion) |
| `regex-utilities` 2.3.0 | MIT | [github.com/slevithan/regex-utilities](https://github.com/slevithan/regex-utilities) |
| `remark-gfm` 4.0.1 | MIT | [github.com/remarkjs/remark-gfm](https://github.com/remarkjs/remark-gfm) |
| `remark-parse` 11.0.0 | MIT | [github.com/remarkjs/remark](https://github.com/remarkjs/remark) |
| `remark-rehype` 11.1.2 | MIT | [github.com/remarkjs/remark-rehype](https://github.com/remarkjs/remark-rehype) |
| `@shikijs/core` 4.6.1, `@shikijs/engine-javascript` 4.6.1, `@shikijs/langs` 4.6.1, `@shikijs/primitive` 4.6.1, `@shikijs/types` 4.6.1, `shiki` 4.6.1 | MIT | [github.com/shikijs/shiki](https://github.com/shikijs/shiki) |
| `@shikijs/vscode-textmate` 10.1.0 | MIT | [github.com/shikijs/vscode-textmate](https://github.com/shikijs/vscode-textmate) |
| `smol-toml` 1.9.1 | BSD 3-Clause ([smol-toml (BSD 3-Clause)](#smol-toml-bsd-3-clause)) | [github.com/squirrelchat/smol-toml](https://github.com/squirrelchat/smol-toml) |
| `space-separated-tokens` 2.0.2 | MIT | [github.com/wooorm/space-separated-tokens](https://github.com/wooorm/space-separated-tokens) |
| `stringify-entities` 4.0.5 | MIT | [github.com/wooorm/stringify-entities](https://github.com/wooorm/stringify-entities) |
| `style-mod` 4.1.5 | MIT | [code.haverbeke.berlin/marijn/style-mod](https://code.haverbeke.berlin/marijn/style-mod) |
| `style-to-object` 2.0.2 | MIT | [github.com/remarkablemark/style-to-object](https://github.com/remarkablemark/style-to-object) |
| `tailwindcss` 4.3.5 | MIT | [github.com/tailwindlabs/tailwindcss](https://github.com/tailwindlabs/tailwindcss) |
| `@tanstack/react-virtual` 3.14.32, `@tanstack/virtual-core` 3.19.17 | MIT | [github.com/TanStack/virtual](https://github.com/TanStack/virtual) |
| `trim-lines` 3.0.1 | MIT | [github.com/wooorm/trim-lines](https://github.com/wooorm/trim-lines) |
| `trough` 2.2.0 | MIT | [github.com/wooorm/trough](https://github.com/wooorm/trough) |
| `@ungap/structured-clone` 1.4.0 | ISC | [github.com/ungap/structured-clone](https://github.com/ungap/structured-clone) |
| `unified` 11.0.5 | MIT | [github.com/unifiedjs/unified](https://github.com/unifiedjs/unified) |
| `unist-util-is` 6.0.1 | MIT | [github.com/syntax-tree/unist-util-is](https://github.com/syntax-tree/unist-util-is) |
| `unist-util-position` 5.0.0 | MIT | [github.com/syntax-tree/unist-util-position](https://github.com/syntax-tree/unist-util-position) |
| `unist-util-stringify-position` 4.0.0 | MIT | [github.com/syntax-tree/unist-util-stringify-position](https://github.com/syntax-tree/unist-util-stringify-position) |
| `unist-util-visit` 5.2.0 | MIT | [github.com/syntax-tree/unist-util-visit](https://github.com/syntax-tree/unist-util-visit) |
| `unist-util-visit-parents` 6.1.0 | MIT | [github.com/syntax-tree/unist-util-visit-parents](https://github.com/syntax-tree/unist-util-visit-parents) |
| `vfile` 6.0.3 | MIT | [github.com/vfile/vfile](https://github.com/vfile/vfile) |
| `vfile-message` 4.0.4 | MIT | [github.com/vfile/vfile-message](https://github.com/vfile/vfile-message) |
| `w3c-keyname` 2.2.8 | MIT | [github.com/marijnh/w3c-keyname](https://github.com/marijnh/w3c-keyname) |
| `@xterm/addon-fit` 0.11.0, `@xterm/addon-search` 0.16.0, `@xterm/addon-unicode-graphemes` 0.4.0, `@xterm/addon-web-links` 0.12.0, `@xterm/addon-webgl` 0.19.0, `@xterm/xterm` 6.0.0 | MIT | [github.com/xtermjs/xterm.js](https://github.com/xtermjs/xterm.js) |
| `zod` 4.6.7 | MIT | [github.com/colinhacks/zod](https://github.com/colinhacks/zod) |
| `zustand` 5.1.0 | MIT | [github.com/pmndrs/zustand](https://github.com/pmndrs/zustand) |
| `zwitch` 2.0.4 | MIT | [github.com/wooorm/zwitch](https://github.com/wooorm/zwitch) |

Notices: [MIT](#mit-license), [ISC](#isc-license), [smol-toml (BSD 3-Clause)](#smol-toml-bsd-3-clause) and [Lucide](#lucide-isc-with-mit-for-icons-derived-from-feather).

### Syntax grammars

Code in Markdown is highlighted with Shiki's JavaScript engine and these TextMate grammars from `@shikijs/langs` 4.6.1. No Shiki themes
are bundled; the colors come from Cove's design tokens. The grammar sources are the ones recorded by
[tm-grammars](https://github.com/shikijs/textmate-grammars-themes) 1.32.22, which `@shikijs/langs` 4.6.1 is built from.

| Grammars | Upstream | License |
|---|---|---|
| CSS, Diff, Go, HTML, JavaScript, JSON, JSX, Markdown, Python, Rust, Shell, SQL, TSX, TypeScript | [microsoft/vscode](https://github.com/microsoft/vscode) (`extensions/*/syntaxes`) | [MIT](#mit-license) |
| Swift | [jtbandes/swift-tmlanguage](https://github.com/jtbandes/swift-tmlanguage) | [MIT](#mit-license) |
| TOML, YAML | [textmate/toml.tmbundle](https://github.com/textmate/toml.tmbundle), [textmate/yaml.tmbundle](https://github.com/textmate/yaml.tmbundle) | [TextMate bundle license](#textmate-bundle-license) |

## The iOS app

The app's Swift packages are declared in [`apple/project.yml`](apple/project.yml); the repository does not track `Package.resolved`.
MarkdownUI and HighlightSwift are pinned to exact versions. MarkdownUI's own dependencies resolve, when Xcode builds the app, to the
newest versions its [`Package.swift`](https://github.com/gonzalezreal/swift-markdown-ui/blob/2.4.1/Package.swift) allows, so they can
be newer than the versions listed here. Its test-only dependency swift-snapshot-testing is not part of the app.

| Swift package | Version | License | Source |
|---|---|---|---|
| AgentBridgeKit | This repository | MIT | [`abp/swift/AgentBridgeKit`](abp/swift/AgentBridgeKit) |
| MarkdownUI (swift-markdown-ui) | 2.4.1 | [MIT](#mit-license) | [gonzalezreal/swift-markdown-ui](https://github.com/gonzalezreal/swift-markdown-ui) |
| NetworkImage, required by MarkdownUI `from: "6.0.0"` | 6.0.1 at the time of writing | [MIT](#mit-license) | [gonzalezreal/NetworkImage](https://github.com/gonzalezreal/NetworkImage) |
| swift-cmark (`cmark-gfm`, `cmark-gfm-extensions`), required by MarkdownUI `from: "0.4.0"` | 0.9.0 at the time of writing | BSD 2-Clause, with MIT-licensed parts ([swift-cmark](#swift-cmark)) | [swiftlang/swift-cmark](https://github.com/swiftlang/swift-cmark) |
| HighlightSwift | 1.2.0 | [MIT](#mit-license) | [appstefan/HighlightSwift](https://github.com/appstefan/HighlightSwift) |
| highlight.js, bundled in HighlightSwift as `highlight.min.js` | 11.12.0 | BSD 3-Clause, with a NOTICE ([highlight.js (BSD 3-Clause)](#highlightjs-bsd-3-clause)) | [highlightjs/highlight.js](https://github.com/highlightjs/highlight.js) |
| `@mermaid-js/tiny`, copied into the app as `apple/App/FilePage/mermaid.js` by `scripts/gen-file-page.ts` (the file page's diagrams); it bundles Mermaid with DOMPurify, lodash-es, d3 and the packages named in its `THIRD_PARTY_NOTICES` | 12.4.1 | MIT (bundled parts: Apache 2.0 or MPL 2.0, MIT, ISC) | [github.com/mermaid-js/mermaid](https://github.com/mermaid-js/mermaid) |

## Design assets

### Fonts

Bundled with the desktop app through the [Fontsource](https://fontsource.org) packages. The iOS app uses the system fonts.

| Font | License | Source |
|---|---|---|
| Geist, Geist Mono | [SIL Open Font License 1.1](#sil-open-font-license-11) | [vercel/geist-font](https://github.com/vercel/geist-font), via `@fontsource-variable/geist` 5.3.0 and `@fontsource-variable/geist-mono` 5.3.0 |
| JetBrains Mono | [SIL Open Font License 1.1](#sil-open-font-license-11) | [JetBrains/JetBrainsMono](https://github.com/JetBrains/JetBrainsMono), via `@fontsource-variable/jetbrains-mono` 5.3.1 |

### Icons

| Icons | License | Where Cove uses them |
|---|---|---|
| [Lucide](https://lucide.dev) | ISC; icons derived from Feather are MIT ([Lucide](#lucide-isc-with-mit-for-icons-derived-from-feather)) | Desktop interface icons (`lucide-react`); the shell mark in `design/tokens/marks.js` (Lucide `square-terminal`); the iOS `AgentBot` image (Lucide `bot`) |
| [Phosphor Icons](https://phosphoricons.com) 2.1.1, regular weight | MIT ([Phosphor](#phosphor-icons-mit)) | Platform glyphs `AppleLogo`, `LinuxLogo` and `WindowsLogo` in `design/tokens/marks.js` |
| [SF Symbols](https://developer.apple.com/sf-symbols/) | Apple's SF Symbols license | iOS interface icons, drawn by the operating system; not redistributed |

### Agent and platform marks

These marks only identify which agent runs a session or which platform a device runs. They are trademarks
of their owners, used without endorsement; see [TRADEMARK.md](TRADEMARK.md).

| Mark | Owner | Source of the drawing |
|---|---|---|
| Claude | Anthropic | Path data from [Simple Icons](https://simpleicons.org) (CC0 1.0) |
| OpenAI (shown for Codex) | OpenAI | Traced from the icon on OpenAI's website |
| Antigravity | Google | Traced from the icon on the Antigravity website; the multi-color fill is simplified to one gradient |
| Apple, Linux, Windows | Apple; Linus Torvalds (the Linux mark); Microsoft | Phosphor Icons glyphs (MIT, above) |

The drawings live in `design/tokens/marks.js` and are copied into `apple/App/Theme/BrandMark.swift`, the
notification images generated by `scripts/gen-notice-icons.ts` and the desktop app.

## License texts

### MIT License

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The text above, with the copyright notices below, applies to these components. The MIT-licensed parts of c-ares and swift-cmark are
reproduced with their own wording under [c-ares](#c-ares) and [swift-cmark](#swift-cmark); Lucide's and Phosphor's under their own sections.

#### `cove`: npm packages

```text
xterm.js (@xterm/headless, @xterm/addon-serialize, @xterm/addon-unicode-graphemes):
  Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
  Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
  Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)
  Contains code from Visual Studio Code: Copyright (c) Microsoft Corporation. All rights reserved.
  Contains code from term.js and jslinux: Copyright (c) 2011 Fabrice Bellard
lean-qr:
  Copyright (c) 2021-2025 David Evans
zod:
  Copyright (c) 2025 Colin McDonnell
```

#### `cove`: Bun runtime and the libraries it links

```text
Bun (https://github.com/oven-sh/bun):
  Bun's LICENSE.md states that Bun is MIT-licensed and names no copyright holder.
Brotli:
  Copyright (c) 2009, 2010, 2013-2016 by the Brotli Authors.
libdeflate:
  Copyright 2016 Eric Biggers
  Copyright 2024 Google LLC
ls-hpack:
  Copyright (c) 2018 - 2023 LiteSpeed Technologies Inc
ls-qpack:
  Copyright (c) 2018 - 2026 LiteSpeed Technologies Inc
lsquic:
  Copyright (c) 2017 - 2026 LiteSpeed Technologies Inc
mimalloc:
  Copyright (c) 2018-2025 Microsoft Corporation, Daan Leijen
picohttpparser:
  Copyright (c) 2009-2014 Kazuho Oku, Tokuhiro Matsuno, Daisuke Murase, Shigeo Mitsunari
uucode:
  Copyright (c) 2026 Jacob Sandlund
esbuild (ported for Bun's transpiler, CSS lexer and module resolver):
  Copyright (c) 2020 Evan Wallace
```

#### `cove`: code ported by Bun's linter, formatter and type checker

```text
ESLint, @eslint/eslintrc:
  Copyright OpenJS Foundation and other contributors, <www.openjsf.org>
typescript-eslint:
  Copyright (c) 2019 typescript-eslint and other contributors
@eslint-community/regexpp, @eslint-community/eslint-utils, eslint-plugin-es-x:
  Copyright (c) 2018 Toru Nagashima
levn, optionator:
  Copyright (c) George Zahariev
natural-compare-lite:
  Copyright (c) Lauri Rooden <lauri@rooden.ee>
ts-api-utils:
  Its license file names no copyright holder.
ajv:
  Copyright (c) 2015-2021 Evgeny Poberezkin
acorn:
  Copyright (C) 2012-2022 by various contributors (see AUTHORS)
globals, eslint-plugin-unicorn, get-east-asian-width:
  Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)
is-core-module:
  Copyright (c) 2014 Dave Justice
ignore:
  Copyright (c) 2013 Kael Zhang <i@kael.me>, contributors
is-glob:
  Copyright (c) 2014-2017, Jon Schlinkert.
is-extglob:
  Copyright (c) 2014-2016, Jon Schlinkert
eslint-plugin-react-hooks:
  Copyright (c) Meta Platforms, Inc. and affiliates.
eslint-plugin-import:
  Copyright (c) 2015 Ben Mosher
eslint-plugin-n:
  Copyright (c) 2015 Toru Nagashima
eslint-plugin-react:
  Copyright (c) 2014 Yannick Croissant
eslint-plugin-prettier, prettier-linter-helpers:
  Copyright © 2017 Andres Suarez and Teddy Katz
jsx-ast-utils, eslint-plugin-jsx-a11y:
  Copyright (c) 2016 Ethan Cohen
oxc (oxlint, `oxc_jsdoc`, `oxc_react_compiler`, `oxc_formatter`):
  Copyright (c) 2024-present VoidZero Inc. & Contributors
  Copyright (c) 2023 Boshen
tsgolint:
  Copyright (c) 2025 July-present VoidZero Inc. & Contributors
  Copyright (c) 2025 July typescript-eslint and other contributors
eslint-plugin-react-perf:
  Copyright (c) 2016 Charles Vazac
@next/eslint-plugin-next:
  Copyright (c) 2025 Vercel, Inc.
eslint-plugin-jest:
  Copyright (c) 2018 Jonathan Kim
@vitest/eslint-plugin:
  Copyright (c) 2022 - PRESENT Verité Mugabo  Makuza
Prettier:
  Copyright © James Long and contributors
Biome:
  Copyright (c) 2023-present Biome Developers and Contributors.
  Copyright (c) 2020-2023 Rome Tools is Rome Tools, Inc. and its affiliates.
postcss:
  Copyright 2013 Andrey Sitnik <andrey@sitnik.es>
postcss-scss:
  Copyright 2013 Andrey Sitnik <andrey@sitnik.ru>
postcss-less:
  Copyright (c) 2013 Andrey Sitnik <andrey@sitnik.ru>
  Copyright (c) 2016 Denys Kniazevych <webschik@gmail.com>
  Copyright (c) 2016 Pat Sissons <patricksissons@gmail.com>
  Copyright (c) 2017 Andrew Powell <andrew@shellscape.org>
postcss-selector-parser:
  Copyright (c) Ben Briggs <beneb.info@gmail.com> (http://beneb.info)
postcss-media-query-parser:
  The package declares MIT and names its author as dryoma; it contains no copyright line.
postcss-values-parser 2.0.1 (the version Prettier uses; later versions are MPL 2.0):
  Copyright (c) Andrew Powell <andrew@shellscape.org>
angular-html-parser, yaml-unist-parser, angular-estree-parser:
  Copyright (c) Ika <ikatyang@gmail.com> (https://github.com/ikatyang)
graphql-js:
  Copyright (c) GraphQL Contributors
@glimmer/syntax:
  Copyright (c) 2015 Tilde, Inc.
simple-html-tokenizer:
  Copyright (c) 2014 Yehuda Katz and contributors
@angular/compiler:
  Copyright (c) 2010-2026 Google LLC. https://angular.dev/license
jest-docblock:
  Copyright (c) Meta Platforms, Inc. and affiliates.
  Copyright Contributors to the Jest project.
sort-package-json (crate):
  Copyright (c) 2024-present VoidZero Inc. & Contributors
oxc-toml (crate, a fork of taplo):
  Copyright (c) 2025 Boshen (oxc-toml - Formatter-only fork)
  Copyright (c) 2020 Ferenc Tamás (Original Taplo project)
@babel/generator:
  Copyright (c) 2014-present Sebastian McKenzie and other contributors
micromark:
  Copyright (c) Titus Wormer <tituswormer@gmail.com>
editorconfig-core-js-without-wasm:
  Copyright © 2012 EditorConfig Team
emoji-regex:
  Copyright Mathias Bynens <https://mathiasbynens.be/>
narrow-emojis, git-hooks-list:
  Copyright (c) fisker Cheung <lionkay@gmail.com> (https://www.fiskercheung.com/)
prettier-plugin-tailwindcss:
  Copyright (c) Tailwind Labs Inc.
prettier-plugin-svelte:
  Copyright (c) 2019 [Contributors](https://github.com/sveltejs/prettier-plugin-svelte/graphs/contributors)
Svelte:
  Copyright (c) 2016-2026 [Svelte Contributors](https://github.com/sveltejs/svelte/graphs/contributors)
sort-package-json (npm):
  Copyright (c) 2015 Keith Cirkel
```

#### `cove`: Bun's polyfills

```text
Bun's polyfills for path, url and util, derived from Node.js, events 3.3.0:
  Copyright Joyent, Inc. and other Node contributors.
abort-controller 3.0.0:
  Copyright (c) 2017 Toru Nagashima
asn1.js 4.10.1:
  Copyright Fedor Indutny, 2013.
assert 2.1.0, util 0.12.5:
  Copyright Joyent, Inc. and other Node contributors. All rights reserved.
available-typed-arrays 1.0.7:
  Copyright (c) 2020 Inspect JS
base64-js 1.5.1:
  Copyright (c) 2014 Jameson Little
bn.js 4.12.2, bn.js 5.2.2, des.js 1.1.0:
  Copyright Fedor Indutny, 2015.
brorand 1.1.0, elliptic 6.6.1, hash.js 1.1.7, miller-rabin 4.0.1:
  Copyright Fedor Indutny, 2014.
browserify-aes 1.2.0:
  Copyright (c) 2014-2017 browserify-aes contributors
browserify-cipher 1.0.1:
  Copyright (c) 2014-2017 Calvin Metcalf & contributors
browserify-des 1.0.2:
  Copyright (c) 2014-2017 Calvin Metcalf, Fedor Indutny & contributors
browserify-rsa 4.1.1:
  Copyright (c) 2014-2016 Calvin Metcalf & contributors
browserify-zlib 0.2.0:
  Copyright (c) 2014-2015 Devon Govett <devongovett@gmail.com>
  Copyright Node.js contributors. All rights reserved.
  Copyright Joyent, Inc. and other Node contributors. All rights reserved.
buffer 5.0.5, buffer 6.0.3:
  Copyright (c) Feross Aboukhadijeh, and other contributors.
buffer-xor 1.0.3:
  Copyright (c) 2015 Daniel Cousens
builtin-status-codes 3.0.0:
  Copyright (c) Ben Drucker <bvdrucker@gmail.com> (bendrucker.me)
call-bind 1.0.8, get-intrinsic 1.3.0:
  Copyright (c) 2020 Jordan Harband
call-bind-apply-helpers 1.0.2, call-bound 1.0.4, es-define-property 1.0.1, es-errors 1.3.0, es-object-atoms 1.1.1, possible-typed-array-names 1.1.0:
  Copyright (c) 2024 Jordan Harband
cipher-base 1.0.7, create-hash 1.2.0, create-hmac 1.1.7, evp_bytestokey 1.0.3:
  Copyright (c) 2017 crypto-browserify contributors
core-util-is 1.0.3, querystring-es3 1.0.0-0:
  Copyright Node.js contributors. All rights reserved.
create-ecdh 4.0.4:
  Copyright (c) 2014-2017 createECDH contributors
crypto-browserify 3.12.1:
  Copyright (c) 2013 Dominic Tarr
define-data-property 1.1.4, typed-array-buffer 1.0.3:
  Copyright (c) 2023 Jordan Harband
define-properties 1.2.1:
  Copyright (C) 2015 Jordan Harband
diffie-hellman 5.0.3, public-encrypt 4.0.3:
  Copyright (c) 2017 Calvin Metcalf
dunder-proto 1.0.1, math-intrinsics 1.1.0:
  Copyright (c) 2024 ECMAScript Shims
event-target-shim 5.0.1:
  Copyright (c) 2015 Toru Nagashima
for-each 0.3.5:
  Copyright (c) 2012 Raynos.
function-bind 1.1.2:
  Copyright (c) 2013 Raynos.
generator-function 2.0.1:
  Copyright (c) 2015 Tiancheng “Timothy” Gu
get-proto 1.0.1:
  Copyright (c) 2025 Jordan Harband
gopd 1.2.0, safe-regex-test 1.1.0:
  Copyright (c) 2022 Jordan Harband
has-property-descriptors 1.0.2:
  Copyright (c) 2022 Inspect JS
has-symbols 1.1.0:
  Copyright (c) 2016 Jordan Harband
has-tostringtag 1.0.2:
  Copyright (c) 2021 Inspect JS
hash-base 3.0.5, hash-base 3.1.2, md5.js 1.3.5:
  Copyright (c) 2016 Kirill Fomichev
hasown 2.0.2, set-function-length 1.2.2:
  Copyright (c) Jordan Harband and contributors
hmac-drbg 1.0.1, minimalistic-crypto-utils 1.0.1:
  Copyright Fedor Indutny, 2017.
https-browserify 1.0.0:
  Copyright (c) James Halliday
is-arguments 1.2.0, is-generator-function 1.1.2, is-nan 1.3.2, is-regex 1.2.1, object-is 1.1.6, object.assign 4.1.7:
  Copyright (c) 2014 Jordan Harband
is-callable 1.2.7, is-typed-array 1.1.15, which-typed-array 1.1.19:
  Copyright (c) 2015 Jordan Harband
isarray 1.0.0, isarray 2.0.5:
  Copyright (c) 2013 Julian Gruber <julian@juliangruber.com>
object-keys 1.1.1:
  Copyright (C) 2013 Jordan Harband
pako 1.0.11:
  Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn
  Portions from zlib: (C) 1995-2013 Jean-loup Gailly and Mark Adler (zlib License)
pbkdf2 3.1.5:
  Copyright (c) 2014 Daniel Cousens
process 0.11.10:
  Copyright (c) 2013 Roman Shtylman <shtylman@gmail.com>
process-nextick-args 2.0.1:
  Copyright (c) 2015 Calvin Metcalf
punycode 2.3.1:
  Copyright Mathias Bynens <https://mathiasbynens.be/>
randombytes 2.1.0, randomfill 1.0.4:
  Copyright (c) 2017 crypto-browserify
react-refresh 0.17.0:
  Copyright (c) Meta Platforms, Inc. and affiliates.
readable-stream 2.3.8, readable-stream 3.6.2, readable-stream 4.7.0, string_decoder 1.1.1, string_decoder 1.3.0:
  Copyright Node.js contributors. All rights reserved.
  Copyright Joyent, Inc. and other Node contributors. All rights reserved.
ripemd160 2.0.3:
  Copyright (c) 2016 crypto-browserify
safe-buffer 5.1.2, safe-buffer 5.2.1:
  Copyright (c) Feross Aboukhadijeh
sha.js 2.4.12:
  Copyright (c) 2013-2018 sha.js contributors
stream-http 3.2.0:
  Copyright (c) 2015 John Hiesey
to-buffer 1.2.2:
  Copyright (c) 2016 Mathias Buus
util-deprecate 1.0.2:
  Copyright (c) 2014 Nathan Rajlich <nathan@tootallnate.net>
xtend 4.0.2:
  Copyright (c) 2012-2014 Raynos.
```

#### `cove`: Rust crates used under MIT

```text
bcrypt 0.19.0:
  Copyright (c) 2020 Vincent Prouillet
blake2b_simd 1.0.4:
  Copyright (c) 2018 Jack O'Connor (license file of the blake2_simd repository; the crate ships none)
crunchy 0.2.4:
  Copyright 2017-2023 Eira Fransham.
darling 0.21.3, darling_core 0.21.3, darling_macro 0.21.3:
  Copyright (c) 2017 Ted Driggs
derive_more 2.1.1, derive_more-impl 2.1.1:
  Copyright (c) 2016 Jelte Fennema
generic-array 0.14.7:
  Copyright (c) 2015 Bartłomiej Kamiński
is-terminal 0.4.17:
  Its license file names no copyright holder. Portions derived from atty: Copyright (c) 2015-2019 Doug Tangren
new_debug_unreachable 1.0.6:
  Copyright (c) 2015 Jonathan Reem
oorandom 11.1.5:
  Copyright (c) 2019 Simon Heath
phf 0.13.1, phf_codegen 0.13.1, phf_generator 0.13.1, phf_macros 0.13.1, phf_shared 0.13.1:
  Copyright (c) 2014-2022 Steven Fackler, Yuki Okushi
plotters 0.3.7, plotters-backend 0.3.7, plotters-svg 0.3.7:
  Copyright (c) 2019-2022 Hao Hou <haohou302@gmail.com>
  Copyright (c) 2022-2025 The plotters-rs contributors
precomputed-hash 0.1.1:
  Copyright (c) 2017 Emilio Cobos Álvarez
quick-xml 0.38.4:
  Copyright (c) 2016 Johann Tuffe
slab 0.4.12:
  Copyright (c) 2019 Carl Lerche
strum 0.26.3, strum_macros 0.26.4:
  Copyright (c) 2019 Peter Glotfelty
xml-rs 0.8.29:
  Copyright (c) 2014 Vladimir Matveev
zmij 1.0.21:
  Its license file names no copyright holder.
```

#### Desktop app

```text
Electron:
  Copyright (c) Electron contributors
  Copyright (c) 2013-2020 GitHub Inc.
@base-ui/react 1.9.0, @base-ui/utils 0.5.0:
  Copyright (c) 2019 Material-UI SAS
@codemirror/autocomplete 6.20.4, @codemirror/commands 6.11.2, @codemirror/lang-css 6.3.1, @codemirror/lang-html 6.4.12, @codemirror/lang-javascript 6.2.5, @codemirror/lang-json 6.0.2, @codemirror/lang-markdown 6.5.3, @codemirror/lang-vue 0.1.3, @codemirror/language 6.13.1, @codemirror/legacy-modes 6.5.5, @codemirror/state 6.7.6, @codemirror/streamparser 6.0.0, @codemirror/view 6.44.3:
  Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
@floating-ui/core 1.8.0, @floating-ui/dom 1.8.0, @floating-ui/react-dom 2.1.9, @floating-ui/utils 0.2.12:
  Copyright (c) 2021-present Floating UI contributors
@lezer/common 1.5.7, @lezer/css 1.3.9, @lezer/highlight 1.2.5, @lezer/html 1.3.14, @lezer/javascript 1.5.8, @lezer/lr 1.4.13, style-mod 4.1.5:
  Copyright (C) 2018 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
@lezer/json 1.0.3:
  Copyright (C) 2020 by Marijn Haverbeke <marijn@haverbeke.berlin>, Arun Srinivasan <rulfzid@gmail.com>, and others
@lezer/markdown 1.8.3:
  Copyright (C) 2020 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
@marijn/find-cluster-break 1.0.4:
  Copyright (C) 2024 by Marijn Haverbeke <marijn@haverbeke.berlin>
@mermaid-js/tiny 12.4.1:
  Copyright (c) 2014 - 2022 Knut Sveidqvist
@shikijs/core 4.6.1, @shikijs/engine-javascript 4.6.1, @shikijs/langs 4.6.1, @shikijs/primitive 4.6.1, @shikijs/types 4.6.1, shiki 4.6.1:
  Copyright (c) 2021 Pine Wu
  Copyright (c) 2023 Anthony Fu <https://github.com/antfu>
@shikijs/vscode-textmate 10.1.0:
  Copyright (c) Microsoft Corporation
@tanstack/react-virtual 3.14.32, @tanstack/virtual-core 3.19.17:
  Copyright (c) 2021-present Tanner Linsley
@xterm/addon-fit 0.11.0, @xterm/addon-search 0.16.0, @xterm/addon-unicode-graphemes 0.4.0, @xterm/addon-web-links 0.12.0, @xterm/addon-webgl 0.19.0, @xterm/xterm 6.0.0:
  Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
  Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
  Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)
  Contains code from Visual Studio Code: Copyright (c) Microsoft Corporation. All rights reserved.
  Contains code from term.js and jslinux: Copyright (c) 2011 Fabrice Bellard
bail 2.0.2, ccount 2.0.1, character-entities-html4 2.1.0, character-entities-legacy 3.0.0, mdast-util-to-string 4.0.0, unified 11.0.5, unist-util-is 6.0.1, unist-util-position 5.0.0:
  Copyright (c) 2015 Titus Wormer <tituswormer@gmail.com>
comma-separated-tokens 2.0.3, hast-util-whitespace 3.0.0, html-void-elements 3.0.0, space-separated-tokens 2.0.2, trough 2.2.0, unist-util-stringify-position 4.0.0, zwitch 2.0.4:
  Copyright (c) 2016 Titus Wormer <tituswormer@gmail.com>
crelt 1.0.7:
  Copyright (C) 2020 by Marijn Haverbeke <marijn@haverbeke.berlin>
decode-named-character-reference 1.3.0, hast-util-to-html 9.0.7, hast-util-to-jsx-runtime 2.3.7, markdown-table 3.1.0, mdast-util-find-and-replace 3.0.5, mdast-util-from-markdown 2.1.0, mdast-util-gfm 3.1.0, mdast-util-gfm-autolink-literal 2.1.2, mdast-util-gfm-footnote 2.1.0, mdast-util-gfm-strikethrough 2.0.1, mdast-util-gfm-table 2.0.1, mdast-util-gfm-task-list-item 2.0.1, mdast-util-to-hast 13.2.2, mdast-util-to-markdown 2.2.6, micromark 4.0.3, micromark-core-commonmark 2.0.4, micromark-extension-gfm-table 2.1.2, micromark-factory-destination 2.0.1, micromark-factory-label 2.0.1, micromark-factory-space 2.1.0, micromark-factory-title 2.0.1, micromark-factory-whitespace 2.0.1, micromark-util-character 2.1.1, micromark-util-chunked 2.0.1, micromark-util-classify-character 2.0.1, micromark-util-combine-extensions 2.0.1, micromark-util-decode-numeric-character-reference 2.0.2, micromark-util-decode-string 2.0.1, micromark-util-edit-map 1.0.0, micromark-util-html-tag-name 2.0.1, micromark-util-normalize-identifier 2.0.1, micromark-util-resolve-all 2.0.1, micromark-util-sanitize-uri 2.0.1, micromark-util-subtokenize 2.1.0, micromark-util-symbol 2.0.1, remark-gfm 4.0.1, remark-rehype 11.1.2, unist-util-visit 5.2.0, unist-util-visit-parents 6.1.0, vfile-message 4.0.4:
  Copyright (c) Titus Wormer <tituswormer@gmail.com>
devlop 1.1.0:
  Copyright (c) 2023 Titus Wormer <tituswormer@gmail.com>
escape-string-regexp 5.0.0, get-east-asian-width 1.7.0, is-plain-obj 4.1.0:
  Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)
estree-util-is-identifier-name 3.0.0, micromark-extension-gfm 3.0.0, micromark-extension-gfm-autolink-literal 2.1.0, micromark-extension-gfm-strikethrough 2.1.0, micromark-extension-gfm-task-list-item 2.1.0:
  Copyright (c) 2020 Titus Wormer <tituswormer@gmail.com>
extend 3.0.2:
  Copyright (c) 2014 Stefan Thomas
html-url-attributes 3.0.1:
  Copyright (c) Titus Wormer
inline-style-parser 0.2.9:
  Copyright (c) 2012 TJ Holowaychuk <tj@vision-media.ca>
lean-qr 2.7.4:
  Copyright (c) 2021-2025 David Evans
longest-streak 3.1.0, trim-lines 3.0.1:
  Copyright (c) 2015 Titus Wormer <mailto:tituswormer@gmail.com>
mdast-util-phrasing 4.1.0:
  Copyright (c) 2017 Titus Wormer <tituswormer@gmail.com>
  Copyright (c) 2017 Victor Felder <victor@draft.li>
mdast-util-to-markdown-cjk-friendly 1.0.2, micromark-extension-cjk-friendly 2.0.2, micromark-extension-cjk-friendly-util 3.0.1, remark-cjk-friendly 2.3.4:
  Copyright (c) 2025 Tatsunori Uchino <tats.u@live.jp>
  Copyright (c) Titus Wormer <tituswormer@gmail.com>
micromark-extension-gfm-footnote 2.1.0:
  Copyright (c) 2021 Titus Wormer <tituswormer@gmail.com>
oniguruma-parser 0.12.2:
  Copyright (c) 2025-2026 Steven Levithan
oniguruma-to-es 4.3.6:
  Copyright (c) 2024-2026 Steven Levithan
property-information 7.2.0, stringify-entities 4.0.5:
  Copyright (c) Titus Wormer <mailto:tituswormer@gmail.com>
react 19.3.1, react-dom 19.3.1, scheduler 0.28.0, use-sync-external-store 1.7.0:
  Copyright (c) Meta Platforms, Inc. and affiliates.
react-markdown 10.1.0:
  Copyright (c) Espen Hovlandsdal
regex 6.1.0, regex-recursion 6.0.2:
  Copyright (c) 2025 Steven Levithan
regex-utilities 2.3.0:
  Copyright (c) 2024 Steven Levithan
remark-parse 11.0.0:
  Copyright (c) 2014 Titus Wormer <tituswormer@gmail.com>
style-to-object 2.0.2:
  Copyright (c) 2017 Menglin "Mark" Xu <mark@remarkablemark.org>
tailwindcss 4.3.5:
  Copyright (c) Tailwind Labs, Inc.
vfile 6.0.3:
  Copyright (c) 2015 Titus Wormer <tituswormer@gmail.com>
  Contains code from Node.js: Copyright Joyent, Inc. and other Node contributors.
  Contains code from path-browserify: Copyright (c) 2013 James Halliday
w3c-keyname 2.2.8:
  Copyright (C) 2016 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
zod 4.6.7:
  Copyright (c) 2025 Colin McDonnell
zustand 5.1.0:
  Copyright (c) 2019 Paul Henschel
Visual Studio Code grammars:
  Copyright (c) 2015 - present Microsoft Corporation
swift-tmlanguage:
  Copyright 2023 Jacob Bandes-Storch
```

#### iOS app

```text
MarkdownUI (swift-markdown-ui) 2.4.1:
  Copyright (c) 2020 Guillermo Gonzalez
NetworkImage 6.0.1:
  Copyright (c) 2020 Guille Gonzalez
HighlightSwift 1.2.0:
  Copyright (c) 2023 Stefan Britton
```

### ISC License

```text
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

The text above, with the copyright notices below, applies to these components. Lucide's text is under [Lucide](#lucide-isc-with-mit-for-icons-derived-from-feather).

#### `cove`: code ported by Bun's linter and formatter

```text
glob-parent:
  Copyright (c) 2015, 2019 Elan Shanker, 2021, 2026 Blaine Bublitz <blaine.bublitz@gmail.com> and Eric Schoffstall <yo@contra.io>
eslint-plugin-promise:
  Copyright (c) 2020, Jamund Ferguson
@handlebars/parser:
  The package declares ISC and contains no license file or copyright line.
yaml:
  Copyright Eemeli Aro <eemeli@gmail.com>
```

#### `cove`: Bun's polyfills

```text
browserify-sign 4.2.5:
  Copyright (c) 2014-2015 Calvin Metcalf and browserify-sign contributors
inherits 2.0.4:
  Copyright (c) Isaac Z. Schlueter
minimalistic-assert 1.0.1:
  Copyright 2015 Calvin Metcalf
parse-asn1 5.1.9:
  Copyright (c) 2017, crypto-browserify contributors
```

#### Desktop app

```text
@ungap/structured-clone 1.4.0:
  Copyright (c) 2021, Andrea Giammarchi, @WebReflection
```

### Apache License 2.0

Used by: @eslint/plugin-kit, @eslint/config-array, @eslint/config-helpers, @eslint/compat; @ianvs/prettier-plugin-sort-imports; @trivago/prettier-plugin-sort-imports; aria-query; BoringSSL (Bun's fork); diff-match-patch; fast-diff; gosu; Highway; LLVM libc++abi `__cxa_thread_atexit` fallback (with the LLVM exception below); rust-argon2; simdutf; The Rust standard library; TigerBeetle IO code; TypeScript; typescript-go; uSockets; uWebSockets; and the Rust crates listed as Apache 2.0 under [Rust crates](#rust-crates).

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

#### LLVM exception

The `__cxa_thread_atexit` fallback from LLVM libc++abi is under Apache 2.0 with this exception:

```text
---- LLVM Exceptions to the Apache 2.0 License ----

As an exception, if, as a result of your compiling your source code, portions
of this Software are embedded into an Object form of such source code, you
may redistribute such embedded portions in such Object form without complying
with the conditions of Sections 4(a), 4(b) and 4(d) of the License.

In addition, if you combine or link compiled forms of this Software with
software that is licensed under the GPLv2 ("Combined Software") and if a
court of competent jurisdiction determines that the patent provision (Section
3), the indemnity provision (Section 9) or other Section of the License
conflicts with the conditions of the GPLv2, you may retroactively and
prospectively choose to deem waived or otherwise exclude such Section(s) of
the License, but only in their entirety and only with respect to the Combined
Software.
```

#### NOTICE of typescript-go

typescript-go, which Bun ports for `bun check`, ships this NOTICE file; Apache 2.0 section 4(d) asks that its attribution notices travel
with derived works. The `NOTICE.txt` in TypeScript's repository lists the same components, some at other versions.

```text
NOTICES AND INFORMATION
Do Not Translate or Localize

This software incorporates material from third parties.
Microsoft makes certain open source code available at https://3rdpartysource.microsoft.com,
or you may send a check or money order for US $5.00, including the product name,
the open source component name, platform, and version number, to:

Source Code Compliance Team
Microsoft Corporation
One Microsoft Way
Redmond, WA 98052
USA

Notwithstanding any other terms, you may reverse engineer this software to the extent
required to debug changes to any libraries licensed under the GNU Lesser General Public License.

------------------- DefinitelyTyped --------------------
This file is based on or incorporates material from the projects listed below (collectively "Third Party Code"). Microsoft is not the original author of the Third Party Code. The original copyright notice and the license, under which Microsoft received such Third Party Code, are set forth below. Such licenses and notices are provided for informational purposes only. Microsoft, not the third party, licenses the Third Party Code to you under the terms set forth in the EULA for the Microsoft Product. Microsoft reserves all other rights not expressly granted under this agreement, whether by implication, estoppel or otherwise.
DefinitelyTyped
This project is licensed under the MIT license. Copyrights are respective of each contributor listed at the beginning of each definition file. Provided for Informational Purposes Only

MIT License
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the ""Software""), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
--------------------------------------------------------------------------------------

------------------- Unicode --------------------
UNICODE, INC. LICENSE AGREEMENT - DATA FILES AND SOFTWARE

Unicode Data Files include all data files under the directories
http://www.unicode.org/Public/, http://www.unicode.org/reports/,
http://www.unicode.org/cldr/data/, http://source.icu-project.org/repos/icu/, and
http://www.unicode.org/utility/trac/browser/.

Unicode Data Files do not include PDF online code charts under the
directory http://www.unicode.org/Public/.

Software includes any source code published in the Unicode Standard
or under the directories
http://www.unicode.org/Public/, http://www.unicode.org/reports/,
http://www.unicode.org/cldr/data/, http://source.icu-project.org/repos/icu/, and
http://www.unicode.org/utility/trac/browser/.

NOTICE TO USER: Carefully read the following legal agreement.
BY DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING UNICODE INC.'S
DATA FILES ("DATA FILES"), AND/OR SOFTWARE ("SOFTWARE"),
YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT.
IF YOU DO NOT AGREE, DO NOT DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE
THE DATA FILES OR SOFTWARE.

COPYRIGHT AND PERMISSION NOTICE

Copyright (c) 1991-2017 Unicode, Inc. All rights reserved.
Distributed under the Terms of Use in http://www.unicode.org/copyright.html.

Permission is hereby granted, free of charge, to any person obtaining
a copy of the Unicode data files and any associated documentation
(the "Data Files") or Unicode software and any associated documentation
(the "Software") to deal in the Data Files or Software
without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, and/or sell copies of
the Data Files or Software, and to permit persons to whom the Data Files
or Software are furnished to do so, provided that either
(a) this copyright and permission notice appear with all copies
of the Data Files or Software, or
(b) this copyright and permission notice appear in associated
Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT OF THIRD PARTY RIGHTS.
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS
NOTICE BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL
DAMAGES, OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE,
DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THE DATA FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder
shall not be used in advertising or otherwise to promote the sale,
use or other dealings in these Data Files or Software without prior
written authorization of the copyright holder.
-------------------------------------------------------------------------------------

-------------------Document Object Model-----------------------------
DOM

W3C License
This work is being provided by the copyright holders under the following license.
By obtaining and/or copying this work, you (the licensee) agree that you have read, understood, and will comply with the following terms and conditions.
Permission to copy, modify, and distribute this work, with or without modification, for any purpose and without fee or royalty is hereby granted, provided that you include the following
on ALL copies of the work or portions thereof, including modifications:
* The full text of this NOTICE in a location viewable to users of the redistributed or derivative work.
* Any pre-existing intellectual property disclaimers, notices, or terms and conditions. If none exist, the W3C Software and Document Short Notice should be included.
* Notice of any changes or modifications, through a copyright statement on the new code or document such as "This software or document includes material copied from or derived
from [title and URI of the W3C document]. Copyright © [YEAR] W3C® (MIT, ERCIM, Keio, Beihang)."
Disclaimers
THIS WORK IS PROVIDED "AS IS," AND COPYRIGHT HOLDERS MAKE NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO, WARRANTIES OF MERCHANTABILITY OR
FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF THE SOFTWARE OR DOCUMENT WILL NOT INFRINGE ANY THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER RIGHTS.
COPYRIGHT HOLDERS WILL NOT BE LIABLE FOR ANY DIRECT, INDIRECT, SPECIAL OR CONSEQUENTIAL DAMAGES ARISING OUT OF ANY USE OF THE SOFTWARE OR DOCUMENT.
The name and trademarks of copyright holders may NOT be used in advertising or publicity pertaining to the work without specific, written prior permission.
Title to copyright in this work will at all times remain with copyright holders.

---------

DOM
Copyright © 2018 WHATWG (Apple, Google, Mozilla, Microsoft). This work is licensed under a Creative Commons Attribution 4.0 International License: Attribution 4.0 International
=======================================================================
Creative Commons Corporation ("Creative Commons") is not a law firm and does not provide legal services or legal advice. Distribution of Creative Commons public licenses does not create a lawyer-client or other relationship. Creative Commons makes its licenses and related information available on an "as-is" basis. Creative Commons gives no warranties regarding its licenses, any material licensed under their terms and conditions, or any related information. Creative Commons disclaims all liability for damages resulting from their use to the fullest extent possible. Using Creative Commons Public Licenses Creative Commons public licenses provide a standard set of terms and conditions that creators and other rights holders may use to share original works of authorship and other material subject to copyright and certain other rights specified in the public license below. The following considerations are for informational purposes only, are not exhaustive, and do not form part of our licenses. Considerations for licensors: Our public licenses are intended for use by those authorized to give the public permission to use material in ways otherwise restricted by copyright and certain other rights. Our licenses are irrevocable. Licensors should read and understand the terms and conditions of the license they choose before applying it. Licensors should also secure all rights necessary before applying our licenses so that the public can reuse the material as expected. Licensors should clearly mark any material not subject to the license. This includes other CC- licensed material, or material used under an exception or limitation to copyright. More considerations for licensors:

wiki.creativecommons.org/Considerations_for_licensors Considerations for the public: By using one of our public licenses, a licensor grants the public permission to use the licensed material under specified terms and conditions. If the licensor's permission is not necessary for any reason--for example, because of any applicable exception or limitation to copyright--then that use is not regulated by the license. Our licenses grant only permissions under copyright and certain other rights that a licensor has authority to grant. Use of the licensed material may still be restricted for other reasons, including because others have copyright or other rights in the material. A licensor may make special requests, such as asking that all changes be marked or described. Although not required by our licenses, you are encouraged to respect those requests where reasonable. More_considerations for the public: wiki.creativecommons.org/Considerations_for_licensees =======================================================================
Creative Commons Attribution 4.0 International Public License By exercising the Licensed Rights (defined below), You accept and agree to be bound by the terms and conditions of this Creative Commons Attribution 4.0 International Public License ("Public License"). To the extent this Public License may be interpreted as a contract, You are granted the Licensed Rights in consideration of Your acceptance of these terms and conditions, and the Licensor grants You such rights in consideration of benefits the Licensor receives from making the Licensed Material available under these terms and conditions. Section 1 -- Definitions. a. Adapted Material means material subject to Copyright and Similar Rights that is derived from or based upon the Licensed Material and in which the Licensed Material is translated, altered, arranged, transformed, or otherwise modified in a manner requiring permission under the Copyright and Similar Rights held by the Licensor. For purposes of this Public License, where the Licensed Material is a musical work, performance, or sound recording, Adapted Material is always produced where the Licensed Material is synched in timed relation with a moving image. b. Adapter's License means the license You apply to Your Copyright and Similar Rights in Your contributions to Adapted Material in accordance with the terms and conditions of this Public License. c. Copyright and Similar Rights means copyright and/or similar rights closely related to copyright including, without limitation, performance, broadcast, sound recording, and Sui Generis Database Rights, without regard to how the rights are labeled or categorized. For purposes of this Public License, the rights specified in Section 2(b)(1)-(2) are not Copyright and Similar Rights. d. Effective Technological Measures means those measures that, in the absence of proper authority, may not be circumvented under laws fulfilling obligations under Article 11 of the WIPO Copyright Treaty adopted on December 20, 1996, and/or similar international agreements. e. Exceptions and Limitations means fair use, fair dealing, and/or any other exception or limitation to Copyright and Similar Rights that applies to Your use of the Licensed Material. f. Licensed Material means the artistic or literary work, database, or other material to which the Licensor applied this Public License. g. Licensed Rights means the rights granted to You subject to the terms and conditions of this Public License, which are limited to all Copyright and Similar Rights that apply to Your use of the Licensed Material and that the Licensor has authority to license. h. Licensor means the individual(s) or entity(ies) granting rights under this Public License. i. Share means to provide material to the public by any means or process that requires permission under the Licensed Rights, such as reproduction, public display, public performance, distribution, dissemination, communication, or importation, and to make material available to the public including in ways that members of the public may access the material from a place and at a time individually chosen by them. j. Sui Generis Database Rights means rights other than copyright resulting from Directive 96/9/EC of the European Parliament and of the Council of 11 March 1996 on the legal protection of databases, as amended and/or succeeded, as well as other essentially equivalent rights anywhere in the world. k. You means the individual or entity exercising the Licensed Rights under this Public License. Your has a corresponding meaning. Section 2 -- Scope. a. License grant. 1. Subject to the terms and conditions of this Public License, the Licensor hereby grants You a worldwide, royalty-free, non-sublicensable, non-exclusive, irrevocable license to exercise the Licensed Rights in the Licensed Material to: a. reproduce and Share the Licensed Material, in whole or in part; and b. produce, reproduce, and Share Adapted Material. 2. Exceptions and Limitations. For the avoidance of doubt, where Exceptions and Limitations apply to Your use, this Public License does not apply, and You do not need to comply with its terms and conditions. 3. Term. The term of this Public License is specified in Section 6(a). 4. Media and formats; technical modifications allowed. The Licensor authorizes You to exercise the Licensed Rights in all media and formats whether now known or hereafter created, and to make technical modifications necessary to do so. The Licensor waives and/or agrees not to assert any right or authority to forbid You from making technical modifications necessary to exercise the Licensed Rights, including technical modifications necessary to circumvent Effective Technological Measures. For purposes of this Public License, simply making modifications authorized by this Section 2(a) (4) never produces Adapted Material. 5. Downstream recipients. a. Offer from the Licensor -- Licensed Material. Every recipient of the Licensed Material automatically receives an offer from the Licensor to exercise the Licensed Rights under the terms and conditions of this Public License. b. No downstream restrictions. You may not offer or impose any additional or different terms or conditions on, or apply any Effective Technological Measures to, the Licensed Material if doing so restricts exercise of the Licensed Rights by any recipient of the Licensed Material. 6. No endorsement. Nothing in this Public License constitutes or may be construed as permission to assert or imply that You are, or that Your use of the Licensed Material is, connected with, or sponsored, endorsed, or granted official status by, the Licensor or others designated to receive attribution as provided in Section 3(a)(1)(A)(i). b. Other rights. 1. Moral rights, such as the right of integrity, are not licensed under this Public License, nor are publicity, privacy, and/or other similar personality rights; however, to the extent possible, the Licensor waives and/or agrees not to assert any such rights held by the Licensor to the limited extent necessary to allow You to exercise the Licensed Rights, but not otherwise. 2. Patent and trademark rights are not licensed under this Public License. 3. To the extent possible, the Licensor waives any right to collect royalties from You for the exercise of the Licensed Rights, whether directly or through a collecting society under any voluntary or waivable statutory or compulsory licensing scheme. In all other cases the Licensor expressly reserves any right to collect such royalties. Section 3 -- License Conditions. Your exercise of the Licensed Rights is expressly made subject to the following conditions. a. Attribution. 1. If You Share the Licensed Material (including in modified form), You must: a. retain the following if it is supplied by the Licensor with the Licensed Material: i. identification of the creator(s) of the Licensed Material and any others designated to receive attribution, in any reasonable manner requested by the Licensor (including by pseudonym if designated); ii. a copyright notice; iii. a notice that refers to this Public License; iv. a notice that refers to the disclaimer of warranties; v. a URI or hyperlink to the Licensed Material to the extent reasonably practicable; b. indicate if You modified the Licensed Material and retain an indication of any previous modifications; and c. indicate the Licensed Material is licensed under this Public License, and include the text of, or the URI or hyperlink to, this Public License. 2. You may satisfy the conditions in Section 3(a)(1) in any reasonable manner based on the medium, means, and context in which You Share the Licensed Material. For example, it may be reasonable to satisfy the conditions by providing a URI or hyperlink to a resource that includes the required information. 3. If requested by the Licensor, You must remove any of the information required by Section 3(a)(1)(A) to the extent reasonably practicable. 4. If You Share Adapted Material You produce, the Adapter's License You apply must not prevent recipients of the Adapted Material from complying with this Public License. Section 4 -- Sui Generis Database Rights. Where the Licensed Rights include Sui Generis Database Rights that apply to Your use of the Licensed Material: a. for the avoidance of doubt, Section 2(a)(1) grants You the right to extract, reuse, reproduce, and Share all or a substantial portion of the contents of the database; b. if You include all or a substantial portion of the database contents in a database in which You have Sui Generis Database Rights, then the database in which You have Sui Generis Database Rights (but not its individual contents) is Adapted Material; and c. You must comply with the conditions in Section 3(a) if You Share all or a substantial portion of the contents of the database. For the avoidance of doubt, this Section 4 supplements and does not replace Your obligations under this Public License where the Licensed Rights include other Copyright and Similar Rights. Section 5 -- Disclaimer of Warranties and Limitation of Liability. a. UNLESS OTHERWISE SEPARATELY UNDERTAKEN BY THE LICENSOR, TO THE EXTENT POSSIBLE, THE LICENSOR OFFERS THE LICENSED MATERIAL AS-IS AND AS-AVAILABLE, AND MAKES NO REPRESENTATIONS OR WARRANTIES OF ANY KIND CONCERNING THE LICENSED MATERIAL, WHETHER EXPRESS, IMPLIED, STATUTORY, OR OTHER. THIS INCLUDES, WITHOUT LIMITATION, WARRANTIES OF TITLE, MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, NON-INFRINGEMENT, ABSENCE OF LATENT OR OTHER DEFECTS, ACCURACY, OR THE PRESENCE OR ABSENCE OF ERRORS, WHETHER OR NOT KNOWN OR DISCOVERABLE. WHERE DISCLAIMERS OF WARRANTIES ARE NOT ALLOWED IN FULL OR IN PART, THIS DISCLAIMER MAY NOT APPLY TO YOU. b. TO THE EXTENT POSSIBLE, IN NO EVENT WILL THE LICENSOR BE LIABLE TO YOU ON ANY LEGAL THEORY (INCLUDING, WITHOUT LIMITATION, NEGLIGENCE) OR OTHERWISE FOR ANY DIRECT, SPECIAL, INDIRECT, INCIDENTAL, CONSEQUENTIAL, PUNITIVE, EXEMPLARY, OR OTHER LOSSES, COSTS, EXPENSES, OR DAMAGES ARISING OUT OF THIS PUBLIC LICENSE OR USE OF THE LICENSED MATERIAL, EVEN IF THE LICENSOR HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH LOSSES, COSTS, EXPENSES, OR DAMAGES. WHERE A LIMITATION OF LIABILITY IS NOT ALLOWED IN FULL OR IN PART, THIS LIMITATION MAY NOT APPLY TO YOU. c. The disclaimer of warranties and limitation of liability provided above shall be interpreted in a manner that, to the extent possible, most closely approximates an absolute disclaimer and waiver of all liability. Section 6 -- Term and Termination. a. This Public License applies for the term of the Copyright and Similar Rights licensed here. However, if You fail to comply with this Public License, then Your rights under this Public License terminate automatically. b. Where Your right to use the Licensed Material has terminated under Section 6(a), it reinstates: 1. automatically as of the date the violation is cured, provided it is cured within 30 days of Your discovery of the violation; or 2. upon express reinstatement by the Licensor. For the avoidance of doubt, this Section 6(b) does not affect any right the Licensor may have to seek remedies for Your violations of this Public License. c. For the avoidance of doubt, the Licensor may also offer the Licensed Material under separate terms or conditions or stop distributing the Licensed Material at any time; however, doing so will not terminate this Public License. d. Sections 1, 5, 6, 7, and 8 survive termination of this Public License. Section 7 -- Other Terms and Conditions. a. The Licensor shall not be bound by any additional or different terms or conditions communicated by You unless expressly agreed. b. Any arrangements, understandings, or agreements regarding the Licensed Material not stated herein are separate from and independent of the terms and conditions of this Public License. Section 8 -- Interpretation. a. For the avoidance of doubt, this Public License does not, and shall not be interpreted to, reduce, limit, restrict, or impose conditions on any use of the Licensed Material that could lawfully be made without permission under this Public License. b. To the extent possible, if any provision of this Public License is deemed unenforceable, it shall be automatically reformed to the minimum extent necessary to make it enforceable. If the provision cannot be reformed, it shall be severed from this Public License without affecting the enforceability of the remaining terms and conditions. c. No term or condition of this Public License will be waived and no failure to comply consented to unless expressly agreed to by the Licensor. d. Nothing in this Public License constitutes or may be interpreted as a limitation upon, or waiver of, any privileges and immunities that apply to the Licensor or You, including from the legal processes of any jurisdiction or authority. ======================================================================= Creative Commons is not a party to its public licenses. Notwithstanding, Creative Commons may elect to apply one of its public licenses to material it publishes and in those instances will be considered the "Licensor." Except for the limited purpose of indicating that material is shared under a Creative Commons public license or as otherwise permitted by the Creative Commons policies published at creativecommons.org/policies, Creative Commons does not authorize the use of the trademark "Creative Commons" or any other trademark or logo of Creative Commons without its prior written consent including, without limitation, in connection with any unauthorized modifications to any of its public licenses or any other arrangements, understandings, or agreements concerning use of licensed material. For the avoidance of doubt, this paragraph does not form part of the public licenses. Creative Commons may be contacted at creativecommons.org.

--------------------------------------------------------------------------------

----------------------Web Background Synchronization------------------------------

Web Background Synchronization Specification
Portions of spec © by W3C

W3C Community Final Specification Agreement
To secure commitments from participants for the full text of a Community or Business Group Report, the group may call for voluntary commitments to the following terms; a "summary" is
available. See also the related "W3C Community Contributor License Agreement".
1. The Purpose of this Agreement.
This Agreement sets forth the terms under which I make certain copyright and patent rights available to you for your implementation of the Specification.
Any other capitalized terms not specifically defined herein have the same meaning as those terms have in the "W3C Patent Policy", and if not defined there, in the "W3C Process Document".
2. Copyrights.
2.1. Copyright Grant. I grant to you a perpetual (for the duration of the applicable copyright), worldwide, non-exclusive, no-charge, royalty-free, copyright license, without any obligation for accounting to me, to reproduce, prepare derivative works of, publicly display, publicly perform, sublicense, distribute, and implement the Specification to the full extent of my copyright interest in the Specification.
2.2. Attribution. As a condition of the copyright grant, you must include an attribution to the Specification in any derivative work you make based on the Specification. That attribution must include, at minimum, the Specification name and version number.
3. Patents.
3.1. Patent Licensing Commitment. I agree to license my Essential Claims under the W3C Community RF Licensing Requirements. This requirement includes Essential Claims that I own and any that I have the right to license without obligation of payment or other consideration to an unrelated third party. W3C Community RF Licensing Requirements obligations made concerning the Specification and described in this policy are binding on me for the life of the patents in question and encumber the patents containing Essential Claims, regardless of changes in participation status or W3C Membership. I also agree to license my Essential Claims under the W3C Community RF Licensing Requirements in derivative works of the Specification so long as all normative portions of the Specification are maintained and that this licensing commitment does not extend to any portion of the derivative work that was not included in the Specification.
3.2. Optional, Additional Patent Grant. In addition to the provisions of Section 3.1, I may also, at my option, make certain intellectual property rights infringed by implementations of the Specification, including Essential Claims, available by providing those terms via the W3C Web site.
4. No Other Rights. Except as specifically set forth in this Agreement, no other express or implied patent, trademark, copyright, or other property rights are granted under this Agreement, including by implication, waiver, or estoppel.
5. Antitrust Compliance. I acknowledge that I may compete with other participants, that I am under no obligation to implement the Specification, that each participant is free to develop competing technologies and standards, and that each party is free to license its patent rights to third parties, including for the purpose of enabling competing technologies and standards.
6. Non-Circumvention. I agree that I will not intentionally take or willfully assist any third party to take any action for the purpose of circumventing my obligations under this Agreement.
7. Transition to W3C Recommendation Track. The Specification developed by the Project may transition to the W3C Recommendation Track. The W3C Team is responsible for notifying me that a Corresponding Working Group has been chartered. I have no obligation to join the Corresponding Working Group. If the Specification developed by the Project transitions to the W3C Recommendation Track, the following terms apply:
7.1. If I join the Corresponding Working Group. If I join the Corresponding Working Group, I will be subject to all W3C rules, obligations, licensing commitments, and policies that govern that Corresponding Working Group.
7.2. If I Do Not Join the Corresponding Working Group.
7.2.1. Licensing Obligations to Resulting Specification. If I do not join the Corresponding Working Group, I agree to offer patent licenses according to the W3C Royalty-Free licensing requirements described in Section 5 of the W3C Patent Policy for the portions of the Specification included in the resulting Recommendation. This licensing commitment does not extend to any portion of an implementation of the Recommendation that was not included in the Specification. This licensing commitment may not be revoked but may be modified through the exclusion process defined in Section 4 of the W3C Patent Policy. I am not required to join the Corresponding Working Group to exclude patents from the W3C Royalty-Free licensing commitment, but must otherwise follow the normal exclusion procedures defined by the W3C Patent Policy. The W3C Team will notify me of any Call for Exclusion in the Corresponding Working Group as set forth in Section 4.5 of the W3C Patent Policy.
7.2.2. No Disclosure Obligation. If I do not join the Corresponding Working Group, I have no patent disclosure obligations outside of those set forth in Section 6 of the W3C Patent Policy.
8. Conflict of Interest. I will disclose significant relationships when those relationships might reasonably be perceived as creating a conflict of interest with my role. I will notify W3C of any change in my affiliation using W3C-provided mechanisms.
9. Representations, Warranties and Disclaimers. I represent and warrant that I am legally entitled to grant the rights and promises set forth in this Agreement. IN ALL OTHER RESPECTS THE SPECIFICATION IS PROVIDED “AS IS.” The entire risk as to implementing or otherwise using the Specification is assumed by the implementer and user. Except as stated herein, I expressly disclaim any warranties (express, implied, or otherwise), including implied warranties of merchantability, non-infringement, fitness for a particular purpose, or title, related to the Specification. IN NO EVENT WILL ANY PARTY BE LIABLE TO ANY OTHER PARTY FOR LOST PROFITS OR ANY FORM OF INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES OF ANY CHARACTER FROM ANY CAUSES OF ACTION OF ANY KIND WITH RESPECT TO THIS AGREEMENT, WHETHER BASED ON BREACH OF CONTRACT, TORT (INCLUDING NEGLIGENCE), OR OTHERWISE, AND WHETHER OR NOT THE OTHER PARTY HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGE. All of my obligations under Section 3 regarding the transfer, successors in interest, or assignment of Granted Claims will be satisfied if I notify the transferee or assignee of any patent that I know contains Granted Claims of the obligations under Section 3. Nothing in this Agreement requires me to undertake a patent search.
10. Definitions.
10.1. Agreement. “Agreement” means this W3C Community Final Specification Agreement.
10.2. Corresponding Working Group. “Corresponding Working Group” is a W3C Working Group that is chartered to develop a Recommendation, as defined in the W3C Process Document, that takes the Specification as an input.
10.3. Essential Claims. “Essential Claims” shall mean all claims in any patent or patent application in any jurisdiction in the world that would necessarily be infringed by implementation of the Specification. A claim is necessarily infringed hereunder only when it is not possible to avoid infringing it because there is no non-infringing alternative for implementing the normative portions of the Specification. Existence of a non-infringing alternative shall be judged based on the state of the art at the time of the publication of the Specification. The following are expressly excluded from and shall not be deemed to constitute Essential Claims:
10.3.1. any claims other than as set forth above even if contained in the same patent as Essential Claims; and
10.3.2. claims which would be infringed only by:
portions of an implementation that are not specified in the normative portions of the Specification, or
enabling technologies that may be necessary to make or use any product or portion thereof that complies with the Specification and are not themselves expressly set forth in the Specification (e.g., semiconductor manufacturing technology, compiler technology, object-oriented technology, basic operating system technology, and the like); or
the implementation of technology developed elsewhere and merely incorporated by reference in the body of the Specification.
10.3.3. design patents and design registrations.
For purposes of this definition, the normative portions of the Specification shall be deemed to include only architectural and interoperability requirements. Optional features in the RFC 2119 sense are considered normative unless they are specifically identified as informative. Implementation examples or any other material that merely illustrate the requirements of the Specification are informative, rather than normative.
10.4. I, Me, or My. “I,” “me,” or “my” refers to the signatory.
10.5 Project. “Project” means the W3C Community Group or Business Group for which I executed this Agreement.
10.6. Specification. “Specification” means the Specification identified by the Project as the target of this agreement in a call for Final Specification Commitments. W3C shall provide the authoritative mechanisms for the identification of this Specification.
10.7. W3C Community RF Licensing Requirements. “W3C Community RF Licensing Requirements” license shall mean a non-assignable, non-sublicensable license to make, have made, use, sell, have sold, offer to sell, import, and distribute and dispose of implementations of the Specification that:
10.7.1. shall be available to all, worldwide, whether or not they are W3C Members;
10.7.2. shall extend to all Essential Claims owned or controlled by me;
10.7.3. may be limited to implementations of the Specification, and to what is required by the Specification;
10.7.4. may be conditioned on a grant of a reciprocal RF license (as defined in this policy) to all Essential Claims owned or controlled by the licensee. A reciprocal license may be required to be available to all, and a reciprocal license may itself be conditioned on a further reciprocal license from all.
10.7.5. may not be conditioned on payment of royalties, fees or other consideration;
10.7.6. may be suspended with respect to any licensee when licensor issued by licensee for infringement of claims essential to implement the Specification or any W3C Recommendation;
10.7.7. may not impose any further conditions or restrictions on the use of any technology, intellectual property rights, or other restrictions on behavior of the licensee, but may include reasonable, customary terms relating to operation or maintenance of the license relationship such as the following: choice of law and dispute resolution;
10.7.8. shall not be considered accepted by an implementer who manifests an intent not to accept the terms of the W3C Community RF Licensing Requirements license as offered by the licensor.
10.7.9. The RF license conforming to the requirements in this policy shall be made available by the licensor as long as the Specification is in effect. The term of such license shall be for the life of the patents in question.
I am encouraged to provide a contact from which licensing information can be obtained and other relevant licensing information. Any such information will be made publicly available.
10.8. You or Your. “You,” “you,” or “your” means any person or entity who exercises copyright or patent rights granted under this Agreement, and any person that person or entity controls.

-------------------------------------------------------------------------------------

------------------- WebGL -----------------------------
Copyright (c) 2018 The Khronos Group Inc.

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and/or associated documentation files (the
"Materials"), to deal in the Materials without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Materials, and to
permit persons to whom the Materials are furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be included
in all copies or substantial portions of the Materials.

THE MATERIALS ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
MATERIALS OR THE USE OR OTHER DEALINGS IN THE MATERIALS.
------------------------------------------------------

---------------------------------------------------------

github.com/zeebo/xxh3 v1.1.0 - BSD-2-Clause

Copyright (c) 2019, Jeff Wendling
Copyright (c) 2012-2014, Yann Collet

Copyright (c) <year> <owner> . All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

   1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

   2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

---------------------------------------------------------

---------------------------------------------------------

github.com/go-json-experiment/json v0.0.0-20260623181947-01eb4420fa68 - BSD-3-Clause

Copyright 2010 The Go Authors
Copyright 2011 The Go Authors
Copyright 2016 The Go Authors
Copyright 2018 The Go Authors
Copyright 2020 The Go Authors
Copyright 2021 The Go Authors
Copyright 2022 The Go Authors
Copyright 2023 The Go Authors
Copyright 2024 The Go Authors
Copyright (c) 2020 The Go Authors

Copyright (c) <year> <owner> . All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

   1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

   2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

   3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

---------------------------------------------------------

---------------------------------------------------------

golang.org/x/sync v0.21.0 - BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

Copyright 2009 The Go Authors
Copyright 2013 The Go Authors
Copyright 2016 The Go Authors
Copyright 2017 The Go Authors
Copyright 2019 The Go Authors

BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

---------------------------------------------------------

---------------------------------------------------------

golang.org/x/sys v0.46.0 - BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

Copyright 2009 The Go Authors
Copyright 2010 The Go Authors
Copyright 2011 The Go Authors
Copyright 2012 The Go Authors
Copyright 2013 The Go Authors
Copyright 2014 The Go Authors
Copyright 2015 The Go Authors
Copyright 2016 The Go Authors
Copyright 2017 The Go Authors
Copyright 2018 The Go Authors
Copyright 2019 The Go Authors
Copyright 2020 The Go Authors
Copyright 2021 The Go Authors
Copyright 2022 The Go Authors
Copyright 2023 The Go Authors
Copyright 2024 The Go Authors
Copyright 2025 The Go Authors
Copyright 2009,2010 The Go Authors

BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

---------------------------------------------------------

---------------------------------------------------------

golang.org/x/term v0.44.0 - BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

Copyright 2009 The Go Authors
Copyright 2011 The Go Authors
Copyright 2013 The Go Authors
Copyright 2019 The Go Authors
Copyright 2021 The Go Authors

BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

---------------------------------------------------------

---------------------------------------------------------

golang.org/x/text v0.38.0 - BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

(c) AeHa (c)
(c) EeAoq (c)
(c) EAiE (c) A
(c) lEEe (c) AE
(c) (c) AAEE (c)
(c) oav!A (c) AY
(c) aA"AE (c) 1AE (c)
Copyright 2009 The Go Authors
Copyright 2011 The Go Authors
Copyright 2012 The Go Authors
Copyright 2013 The Go Authors
Copyright 2014 The Go Authors
Copyright 2015 The Go Authors
Copyright 2016 The Go Authors
Copyright 2017 The Go Authors
Copyright 2018 The Go Authors
Copyright 2019 The Go Authors
Copyright 2021 The Go Authors
Copyright 2025 The Go Authors

BSD-3-Clause AND LicenseRef-scancode-google-patent-license-golang

---------------------------------------------------------

---------------------------------------------------------

github.com/klauspost/cpuid/v2 v2.2.10 - MIT

Copyright (c) 2015 Klaus Post
Copyright (c) 2020 Klaus Post
Copyright (c) 2021 Klaus Post
Copyright 2018 The Go Authors
Copyright (c) 2015- Klaus Post & Contributors

MIT License

Copyright (c) <year> <copyright holders>

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---------------------------------------------------------

---------------------------------------------------------

github.com/Microsoft/go-winio v0.6.2 - MIT

Copyright (c) 2015 Microsoft
Copyright 2013 The Go Authors

MIT License

Copyright (c) <year> <copyright holders>

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---------------------------------------------------------

---------------------------------------------------------

github.com/mackerelio/go-osstat v0.2.7 - Apache-2.0

Copyright 2017-2019 Hatena Co., Ltd.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

---------------------------------------------------------

---------------------------------------------------------

parcel-bundler/watcher 8926bb8b281733bbfcaf69bb4e62ab7a1431c42a - MIT

Copyright Node.js contributors
Copyright 2012-2020 Facebook, Inc.
Copyright (c) 2017-present Devon Govett

MIT License

Copyright (c) 2017-present Devon Govett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---------------------------------------------------------
```

### BSD licenses

Each of these is reproduced as its project distributes it.

#### lol-html (BSD 3-Clause)

```text
Copyright (C) 2019, Cloudflare, Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation and/or
other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
may be used to endorse or promote products derived from this software without
specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### Zstandard (BSD 3-Clause)

```text
BSD License

For Zstandard software

Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

 * Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

 * Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

 * Neither the name Facebook, nor Meta, nor the names of its contributors may
   be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### libwebp (BSD 3-Clause)

```text
Copyright (c) 2010, Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in
    the documentation and/or other materials provided with the
    distribution.

  * Neither the name of Google nor the names of its contributors may
    be used to endorse or promote products derived from this software
    without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

libwebp also grants patent rights in its [`PATENTS`](https://github.com/webmproject/libwebp/blob/v1.6.0/PATENTS) file.

#### lsquic: Chromium proto-quic portions (BSD 3-Clause)

```text
A few parts of LiteSpeed QUIC library are based on proto-quic.  That
code is covered by this additional license:

------------------------------

Copyright 2015 The Chromium Authors. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

* Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
* Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
* Neither the name of Google Inc. nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### double-conversion in WebKit (BSD 3-Clause)

```text
Copyright 2006-2011, the V8 project authors. All rights reserved.
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided
      with the distribution.
    * Neither the name of Google Inc. nor the names of its
      contributors may be used to endorse or promote products derived
      from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### V8 (BSD 3-Clause)

```text
Copyright 2014, the V8 project authors. All rights reserved.
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided
      with the distribution.
    * Neither the name of Google Inc. nor the names of its
      contributors may be used to endorse or promote products derived
      from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### esquery (BSD 3-Clause)

```text
Copyright (c) 2013, Joel Feenstra
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * Neither the name of the ESQuery nor the names of its contributors may
      be used to endorse or promote products derived from this software without
      specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL JOEL FEENSTRA BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### ieee754 (BSD 3-Clause)

```text
Copyright 2008 Fair Oaks Labs, Inc.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### sha.js: Paul Johnston's code (BSD 3-Clause)

```text
Copyright (c) 1998 - 2009, Paul Johnston & Contributors
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

Redistributions of source code must retain the above copyright notice, this
list of conditions and the following disclaimer.

Redistributions in binary form must reproduce the above copyright notice, this
list of conditions and the following disclaimer in the documentation and/or
other materials provided with the distribution.

Neither the name of the author nor the names of its contributors may be used to
endorse or promote products derived from this software without specific prior
written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### encoding_rs: WHATWG data (BSD 3-Clause)

```text
Copyright © WHATWG (Apple, Google, Mozilla, Microsoft).

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### subtle (BSD 3-Clause)

```text
Copyright (c) 2016-2017 Isis Agora Lovecruft, Henry de Valence. All rights reserved.
Copyright (c) 2016-2024 Isis Agora Lovecruft. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

1. Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS
IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED
TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### smol-toml (BSD 3-Clause)

```text
Copyright (c) Squirrel Chat et al., All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### highlight.js (BSD 3-Clause)

```text
BSD 3-Clause License

Copyright (c) 2006, Ivan Sagalaev.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

highlight.js also ships this `NOTICE.txt`:

```text
This project includes material Copyright (c) 2025, Oracle and/or its affiliates.
```

#### WebKit (BSD 2-Clause)

```text
Copyright (C) 2005, 2006, 2007, 2008, 2009 Apple Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1.  Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.
2.  Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in the
    documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY APPLE INC. AND ITS CONTRIBUTORS ``AS IS'' AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL APPLE INC. OR ITS CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### libspng (BSD 2-Clause)

```text
BSD 2-Clause License

Copyright (c) 2018-2023, Randy <randy408@protonmail.com>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### libbase64 (BSD 2-Clause)

```text
Copyright (c) 2005-2007, Nick Galbreath
Copyright (c) 2015-2018, Wojciech Muła
Copyright (c) 2016-2017, Matthieu Darbois
Copyright (c) 2013-2022, Alfred Klomp
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

- Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.

- Redistributions in binary form must reproduce the above copyright
  notice, this list of conditions and the following disclaimer in the
  documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS
IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED
TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### xxHash (BSD 2-Clause)

```text
xxHash Library
Copyright (c) 2012-2021 Yann Collet
All rights reserved.

BSD 2-Clause License (https://www.opensource.org/licenses/bsd-license.php)

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice, this
  list of conditions and the following disclaimer in the documentation and/or
  other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### espree (BSD 2-Clause)

```text
BSD 2-Clause License

Copyright (c) Open JS Foundation
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### arrayref (BSD 2-Clause)

```text
Copyright (c) 2015 David Roundy <roundyd@physics.oregonstate.edu>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the
   distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### zlib License

zlib-ng's text. The same license covers the `const_format`, `const_format_proc_macros`, `foldhash` and `konst` crates, the zlib-derived
parts of `pako`, and the SIMD extensions of libjpeg-turbo; it places no conditions on binary distribution.

```text
(C) 1995-2024 Jean-loup Gailly and Mark Adler

This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.

2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.

3. This notice may not be removed or altered from any source distribution.
```

### c-ares

```text
MIT License

Copyright (c) 1998 Massachusetts Institute of Technology
Copyright (c) 2007 - 2023 Daniel Stenberg with many contributors, see AUTHORS
file.

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice (including the next
paragraph) shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### libarchive

libarchive's COPYING, followed by the notice of `libarchive/archive_write_add_filter_compress.c`, which Bun compiles:

```text
The libarchive distribution as a whole is Copyright by Tim Kientzle
and is subject to the copyright notice reproduced at the bottom of
this file.

Each individual file in this distribution should have a clear
copyright/licensing statement at the beginning of the file.  If any do
not, please let me know and I will rectify it.  The following is
intended to summarize the copyright status of the individual files;
the actual statements in the files are controlling.

* Except as listed below, all C sources (including .c and .h files)
  and documentation files are subject to the copyright notice reproduced
  at the bottom of this file.

* The following source files are also subject in whole or in part to
  a 3-clause UC Regents copyright; please read the individual source
  files for details:
   libarchive/archive_read_support_filter_compress.c
   libarchive/archive_write_add_filter_compress.c
   libarchive/mtree.5

* The following source files are in the public domain:
   libarchive/archive_parse_date.c

* The following source files are triple-licensed with the ability to choose
  from CC0 1.0 Universal, OpenSSL or Apache 2.0 licenses:
   libarchive/archive_blake2.h
   libarchive/archive_blake2_impl.h
   libarchive/archive_blake2s_ref.c
   libarchive/archive_blake2sp_ref.c

* The build files---including Makefiles, configure scripts,
  and auxiliary scripts used as part of the compile process---have
  widely varying licensing terms.  Please check individual files before
  distributing them to see if those restrictions apply to you.

I intend for all new source code to use the license below and hope over
time to replace code with other licenses with new implementations that
do use the license below.  The varying licensing of the build scripts
seems to be an unavoidable mess.

Copyright (c) 2003-2018 <author(s)>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer
   in this position and unchanged.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE AUTHOR(S) ``AS IS'' AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES
OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.
IN NO EVENT SHALL THE AUTHOR(S) BE LIABLE FOR ANY DIRECT, INDIRECT,
INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT
NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

```text
Copyright (c) 1985, 1986, 1992, 1993
	The Regents of the University of California.  All rights reserved.

This code is derived from software contributed to Berkeley by
Diomidis Spinellis and James A. Woods, derived from original
work by Spencer Thomas and Joseph Orost.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the University nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
SUCH DAMAGE.
```

### libjpeg-turbo

libjpeg-turbo's LICENSE.md. As its IJG License requires: this software is based in part on the work of the Independent JPEG Group.

```text
libjpeg-turbo Licenses
======================

libjpeg-turbo is covered by two compatible BSD-style open source licenses:

- The IJG (Independent JPEG Group) License, which is listed in
  [README.ijg](README.ijg)

  This license applies to the libjpeg API library and associated programs,
  including any code inherited from libjpeg and any modifications to that
  code.

- The Modified (3-clause) BSD License, which is listed below

  This license applies to the TurboJPEG API library and associated programs,
  [libspng](https://libspng.org) (which is used by cjpeg and djpeg), and the
  build/test system.

  * The TurboJPEG API library wraps the libjpeg API library, so in the context
    of the overall TurboJPEG API library, both the terms of the IJG License and
    the terms of the Modified (3-clause) BSD License apply.
  * cjpeg and djpeg use libspng, so in the context of those programs, both the
    terms of the IJG License and the terms of the Modified (3-clause) BSD
    License apply.

Component Licenses
==================

Some of libjpeg-turbo's modules and internal dependencies are covered by less
restrictive licenses, but in the context of libjpeg-turbo as a whole, the terms
of the less restrictive licenses are subsumed by either the IJG License or the
Modified BSD License.  (In other words, the terms of the less restrictive
licenses are satisfied if the terms of the IJG and Modified BSD Licenses are
satisfied.)

- The libjpeg-turbo SIMD source code and zlib are covered by the
  [zlib License](https://spdx.org/licenses/Zlib.html), which is subsumed by the
  IJG License in the context of the cjpeg and djpeg programs and the libjpeg
  API library.

- Some of the libspng source code is covered by the
  [PNG Reference Library License v2](https://spdx.org/licenses/libpng-2.0.html),
  which is subsumed by the IJG License in the context of the cjpeg and djpeg
  programs and the TurboJPEG API library.

- Most of the libspng source code is covered by the
  [Simplified (2-clause) BSD License](https://spdx.org/licenses/BSD-2-Clause.html),
  which is subsumed by the Modified BSD License in the context of the cjpeg and
  djpeg programs and the TurboJPEG API library.

Complying with the libjpeg-turbo Licenses
=========================================

This section provides a roll-up of the libjpeg-turbo licensing terms, to the
best of our understanding.  This is not a license in and of itself.  It is
intended solely for clarification.

1.  If you are distributing a modified version of the libjpeg-turbo source,
    then:

    1.  You cannot alter or remove any existing copyright or license notices
        from the source.

        **Origin**
        - Clause 1 of the IJG License
        - Clause 1 of the Modified BSD License

    2.  You must add your own copyright notice to the header of each source
        file you modified, so others can tell that you modified that file.  (If
        there is not an existing copyright header in that file, then you can
        simply add a notice stating that you modified the file.)

        **Origin**
        - Clause 1 of the IJG License

    3.  You must include the IJG README file, and you must not alter any of the
        copyright or license text in that file.

        **Origin**
        - Clause 1 of the IJG License

2.  If you are distributing only libjpeg-turbo binaries without the source, or
    if you are distributing an application that statically links with
    libjpeg-turbo, then:

    1.  Your product documentation must include a message stating:

        This software is based in part on the work of the Independent JPEG
        Group.

        **Origin**
        - Clause 2 of the IJG license

    2.  If your binary distribution includes or uses the TurboJPEG API or
        associated programs, cjpeg, or djpeg, then your product documentation
        must include the text of the Modified BSD License (see below.)

        **Origin**
        - Clause 2 of the Modified BSD License

3.  You cannot use the name of the IJG or The libjpeg-turbo Project or the
    contributors thereof in advertising, publicity, etc.

    **Origin**
    - IJG License
    - Clause 3 of the Modified BSD License

4.  The authors and distributors do not warrant libjpeg-turbo to be free of
    defects, nor do we accept any liability for undesirable consequences
    resulting from your use of the software.

    **Origin**
    - IJG License
    - Modified BSD License

The Modified (3-clause) BSD License
===================================

Copyright (C) 2009-2026 D. R. Commander<br>
Copyright (C) 2018-2023 Randy <randy408@protonmail.com>

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

- Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.
- Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.
- Neither the name of the libjpeg-turbo Project nor the names of its
  contributors may be used to endorse or promote products derived from this
  software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS",
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT HOLDERS OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

### swift-cmark

swift-cmark's COPYING, as of 0.9.0:

```text
Copyright (c) 2014, John MacFarlane

All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.

    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided
      with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

-----

houdini.h, houdini_href_e.c, houdini_html_e.c, houdini_html_u.c

derive from https://github.com/vmg/houdini (with some modifications)

Copyright (C) 2012 Vicent Martí

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

-----

buffer.h, buffer.c, chunk.h

are derived from code (C) 2012 Github, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

-----

utf8.c and utf8.c

are derived from utf8proc
(<http://www.public-software-group.org/utf8proc>),
(C) 2009 Public Software Group e. V., Berlin, Germany.

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the "Software"),
to deal in the Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.

-----

The normalization code in normalize.py was derived from the
markdowntest project, Copyright 2013 Karl Dubost:

The MIT License (MIT)

Copyright (c) 2013 Karl Dubost

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

-----

The CommonMark spec (test/spec.txt) is

Copyright (C) 2014-15 John MacFarlane

Released under the Creative Commons CC-BY-SA 4.0 license:
<http://creativecommons.org/licenses/by-sa/4.0/>.

-----

The test software in test/ is

Copyright (c) 2014, John MacFarlane

All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.

    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided
      with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### ICU and Unicode licenses

ICU's LICENSE, as of ICU 78. The Unicode data in the `unicode-ident` crate are under the same Unicode License V3 (Copyright © 1991-2023
Unicode, Inc.).

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 2016-2025 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.

SPDX-License-Identifier: Unicode-3.0

----------------------------------------------------------------------

Third-Party Software Licenses

This section contains third-party software notices and/or additional
terms for licensed third-party software components included within ICU
libraries.

----------------------------------------------------------------------

ICU License - ICU 1.8.1 to ICU 57.1

COPYRIGHT AND PERMISSION NOTICE

Copyright (c) 1995-2016 International Business Machines Corporation and others
All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, and/or sell copies of the Software, and to permit persons
to whom the Software is furnished to do so, provided that the above
copyright notice(s) and this permission notice appear in all copies of
the Software and that both the above copyright notice(s) and this
permission notice appear in supporting documentation.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF THIRD PARTY RIGHTS. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
HOLDERS INCLUDED IN THIS NOTICE BE LIABLE FOR ANY CLAIM, OR ANY
SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES, OR ANY DAMAGES WHATSOEVER
RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF
CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

Except as contained in this notice, the name of a copyright holder
shall not be used in advertising or otherwise to promote the sale, use
or other dealings in this Software without prior written authorization
of the copyright holder.

All trademarks and registered trademarks mentioned herein are the
property of their respective owners.

----------------------------------------------------------------------

Chinese/Japanese Word Break Dictionary Data (cjdict.txt)

 #     The Google Chrome software developed by Google is licensed under
 # the BSD license. Other software included in this distribution is
 # provided under other licenses, as set forth below.
 #
 #  The BSD License
 #  http://opensource.org/licenses/bsd-license.php
 #  Copyright (C) 2006-2008, Google Inc.
 #
 #  All rights reserved.
 #
 #  Redistribution and use in source and binary forms, with or without
 # modification, are permitted provided that the following conditions are met:
 #
 #  Redistributions of source code must retain the above copyright notice,
 # this list of conditions and the following disclaimer.
 #  Redistributions in binary form must reproduce the above
 # copyright notice, this list of conditions and the following
 # disclaimer in the documentation and/or other materials provided with
 # the distribution.
 #  Neither the name of  Google Inc. nor the names of its
 # contributors may be used to endorse or promote products derived from
 # this software without specific prior written permission.
 #
 #
 #  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND
 # CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
 # INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
 # MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 # DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
 # LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
 # CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
 # SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR
 # BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
 # LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
 # NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 # SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 #
 #
 #  The word list in cjdict.txt are generated by combining three word lists
 # listed below with further processing for compound word breaking. The
 # frequency is generated with an iterative training against Google web
 # corpora.
 #
 #  * Libtabe (Chinese)
 #    - https://sourceforge.net/project/?group_id=1519
 #    - Its license terms and conditions are shown below.
 #
 #  * IPADIC (Japanese)
 #    - http://chasen.aist-nara.ac.jp/chasen/distribution.html
 #    - Its license terms and conditions are shown below.
 #
 #  ---------COPYING.libtabe ---- BEGIN--------------------
 #
 #  /*
 #   * Copyright (c) 1999 TaBE Project.
 #   * Copyright (c) 1999 Pai-Hsiang Hsiao.
 #   * All rights reserved.
 #   *
 #   * Redistribution and use in source and binary forms, with or without
 #   * modification, are permitted provided that the following conditions
 #   * are met:
 #   *
 #   * . Redistributions of source code must retain the above copyright
 #   *   notice, this list of conditions and the following disclaimer.
 #   * . Redistributions in binary form must reproduce the above copyright
 #   *   notice, this list of conditions and the following disclaimer in
 #   *   the documentation and/or other materials provided with the
 #   *   distribution.
 #   * . Neither the name of the TaBE Project nor the names of its
 #   *   contributors may be used to endorse or promote products derived
 #   *   from this software without specific prior written permission.
 #   *
 #   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 #   * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 #   * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 #   * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 #   * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 #   * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 #   * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 #   * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 #   * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
 #   * STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 #   * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
 #   * OF THE POSSIBILITY OF SUCH DAMAGE.
 #   */
 #
 #  /*
 #   * Copyright (c) 1999 Computer Systems and Communication Lab,
 #   *                    Institute of Information Science, Academia
 #       *                    Sinica. All rights reserved.
 #   *
 #   * Redistribution and use in source and binary forms, with or without
 #   * modification, are permitted provided that the following conditions
 #   * are met:
 #   *
 #   * . Redistributions of source code must retain the above copyright
 #   *   notice, this list of conditions and the following disclaimer.
 #   * . Redistributions in binary form must reproduce the above copyright
 #   *   notice, this list of conditions and the following disclaimer in
 #   *   the documentation and/or other materials provided with the
 #   *   distribution.
 #   * . Neither the name of the Computer Systems and Communication Lab
 #   *   nor the names of its contributors may be used to endorse or
 #   *   promote products derived from this software without specific
 #   *   prior written permission.
 #   *
 #   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 #   * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 #   * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 #   * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 #   * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 #   * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 #   * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 #   * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 #   * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
 #   * STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 #   * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
 #   * OF THE POSSIBILITY OF SUCH DAMAGE.
 #   */
 #
 #  Copyright 1996 Chih-Hao Tsai @ Beckman Institute,
 #      University of Illinois
 #  c-tsai4@uiuc.edu  http://casper.beckman.uiuc.edu/~c-tsai4
 #
 #  ---------------COPYING.libtabe-----END--------------------------------
 #
 #
 #  ---------------COPYING.ipadic-----BEGIN-------------------------------
 #
 #  Copyright 2000, 2001, 2002, 2003 Nara Institute of Science
 #  and Technology.  All Rights Reserved.
 #
 #  Use, reproduction, and distribution of this software is permitted.
 #  Any copy of this software, whether in its original form or modified,
 #  must include both the above copyright notice and the following
 #  paragraphs.
 #
 #  Nara Institute of Science and Technology (NAIST),
 #  the copyright holders, disclaims all warranties with regard to this
 #  software, including all implied warranties of merchantability and
 #  fitness, in no event shall NAIST be liable for
 #  any special, indirect or consequential damages or any damages
 #  whatsoever resulting from loss of use, data or profits, whether in an
 #  action of contract, negligence or other tortuous action, arising out
 #  of or in connection with the use or performance of this software.
 #
 #  A large portion of the dictionary entries
 #  originate from ICOT Free Software.  The following conditions for ICOT
 #  Free Software applies to the current dictionary as well.
 #
 #  Each User may also freely distribute the Program, whether in its
 #  original form or modified, to any third party or parties, PROVIDED
 #  that the provisions of Section 3 ("NO WARRANTY") will ALWAYS appear
 #  on, or be attached to, the Program, which is distributed substantially
 #  in the same form as set out herein and that such intended
 #  distribution, if actually made, will neither violate or otherwise
 #  contravene any of the laws and regulations of the countries having
 #  jurisdiction over the User or the intended distribution itself.
 #
 #  NO WARRANTY
 #
 #  The program was produced on an experimental basis in the course of the
 #  research and development conducted during the project and is provided
 #  to users as so produced on an experimental basis.  Accordingly, the
 #  program is provided without any warranty whatsoever, whether express,
 #  implied, statutory or otherwise.  The term "warranty" used herein
 #  includes, but is not limited to, any warranty of the quality,
 #  performance, merchantability and fitness for a particular purpose of
 #  the program and the nonexistence of any infringement or violation of
 #  any right of any third party.
 #
 #  Each user of the program will agree and understand, and be deemed to
 #  have agreed and understood, that there is no warranty whatsoever for
 #  the program and, accordingly, the entire risk arising from or
 #  otherwise connected with the program is assumed by the user.
 #
 #  Therefore, neither ICOT, the copyright holder, or any other
 #  organization that participated in or was otherwise related to the
 #  development of the program and their respective officials, directors,
 #  officers and other employees shall be held liable for any and all
 #  damages, including, without limitation, general, special, incidental
 #  and consequential damages, arising out of or otherwise in connection
 #  with the use or inability to use the program or any product, material
 #  or result produced or otherwise obtained by using the program,
 #  regardless of whether they have been advised of, or otherwise had
 #  knowledge of, the possibility of such damages at any time during the
 #  project or thereafter.  Each user will be deemed to have agreed to the
 #  foregoing by his or her commencement of use of the program.  The term
 #  "use" as used herein includes, but is not limited to, the use,
 #  modification, copying and distribution of the program and the
 #  production of secondary products from the program.
 #
 #  In the case where the program, whether in its original form or
 #  modified, was distributed or delivered to or received by a user from
 #  any person, organization or entity other than ICOT, unless it makes or
 #  grants independently of ICOT any specific warranty to the user in
 #  writing, such person, organization or entity, will also be exempted
 #  from and not be held liable to the user for any such damages as noted
 #  above as far as the program is concerned.
 #
 #  ---------------COPYING.ipadic-----END----------------------------------

----------------------------------------------------------------------

Lao Word Break Dictionary Data (laodict.txt)

 # Copyright (C) 2016 and later: Unicode, Inc. and others.
 # License & terms of use: http://www.unicode.org/copyright.html
 # Copyright (c) 2015 International Business Machines Corporation
 # and others. All Rights Reserved.
 #
 # Project: https://github.com/rober42539/lao-dictionary
 # Dictionary: https://github.com/rober42539/lao-dictionary/laodict.txt
 # License: https://github.com/rober42539/lao-dictionary/LICENSE.txt
 #          (copied below)
 #
 #	This file is derived from the above dictionary version of Nov 22, 2020
 #  ----------------------------------------------------------------------
 #  Copyright (C) 2013 Brian Eugene Wilson, Robert Martin Campbell.
 #  All rights reserved.
 #
 #  Redistribution and use in source and binary forms, with or without
 #  modification, are permitted provided that the following conditions are met:
 #
 #  Redistributions of source code must retain the above copyright notice, this
 #  list of conditions and the following disclaimer. Redistributions in binary
 #  form must reproduce the above copyright notice, this list of conditions and
 #  the following disclaimer in the documentation and/or other materials
 #  provided with the distribution.
 #
 # THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 # "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 # LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 # FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 # COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,
 # INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 # (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 # SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 # HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT,
 # STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 # ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED
 # OF THE POSSIBILITY OF SUCH DAMAGE.
 #  --------------------------------------------------------------------------

----------------------------------------------------------------------

Burmese Word Break Dictionary Data (burmesedict.txt)

 #  Copyright (c) 2014 International Business Machines Corporation
 #  and others. All Rights Reserved.
 #
 #  This list is part of a project hosted at:
 #    github.com/kanyawtech/myanmar-karen-word-lists
 #
 #  --------------------------------------------------------------------------
 #  Copyright (c) 2013, LeRoy Benjamin Sharon
 #  All rights reserved.
 #
 #  Redistribution and use in source and binary forms, with or without
 #  modification, are permitted provided that the following conditions
 #  are met: Redistributions of source code must retain the above
 #  copyright notice, this list of conditions and the following
 #  disclaimer.  Redistributions in binary form must reproduce the
 #  above copyright notice, this list of conditions and the following
 #  disclaimer in the documentation and/or other materials provided
 #  with the distribution.
 #
 #    Neither the name Myanmar Karen Word Lists, nor the names of its
 #    contributors may be used to endorse or promote products derived
 #    from this software without specific prior written permission.
 #
 #  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND
 #  CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
 #  INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
 #  MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 #  DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS
 #  BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 #  EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
 #  TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
 #  DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
 #  ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
 #  TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF
 #  THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 #  SUCH DAMAGE.
 #  --------------------------------------------------------------------------

----------------------------------------------------------------------

Time Zone Database

  ICU uses the public domain data and code derived from Time Zone
Database for its time zone support. The ownership of the TZ database
is explained in BCP 175: Procedure for Maintaining the Time Zone
Database section 7.

 # 7.  Database Ownership
 #
 #    The TZ database itself is not an IETF Contribution or an IETF
 #    document.  Rather it is a pre-existing and regularly updated work
 #    that is in the public domain, and is intended to remain in the
 #    public domain.  Therefore, BCPs 78 [RFC5378] and 79 [RFC3979] do
 #    not apply to the TZ Database or contributions that individuals make
 #    to it.  Should any claims be made and substantiated against the TZ
 #    Database, the organization that is providing the IANA
 #    Considerations defined in this RFC, under the memorandum of
 #    understanding with the IETF, currently ICANN, may act in accordance
 #    with all competent court orders.  No ownership claims will be made
 #    by ICANN or the IETF Trust on the database or the code.  Any person
 #    making a contribution to the database or code waives all rights to
 #    future claims in that contribution or in the TZ Database.

----------------------------------------------------------------------

Google double-conversion

Copyright 2006-2011, the V8 project authors. All rights reserved.
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided
      with the distribution.
    * Neither the name of Google Inc. nor the names of its
      contributors may be used to endorse or promote products derived
      from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

----------------------------------------------------------------------

JSON parsing library (nlohmann/json)

File: vendor/json/upstream/single_include/nlohmann/json.hpp (only for ICU4C)

MIT License

Copyright (c) 2013-2022 Niels Lohmann

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

----------------------------------------------------------------------

File: aclocal.m4 (only for ICU4C)
Section: pkg.m4 - Macros to locate and utilise pkg-config.

Copyright © 2004 Scott James Remnant <scott@netsplit.com>.
Copyright © 2012-2015 Dan Nicholson <dbn.lists@gmail.com>

This program is free software; you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation; either version 2 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, write to the Free Software
Foundation, Inc., 59 Temple Place - Suite 330, Boston, MA
02111-1307, USA.

As a special exception to the GNU General Public License, if you
distribute this file as part of a program that contains a
configuration script generated by Autoconf, you may include it under
the same distribution terms that you use for the rest of that
program.

(The condition for the exception is fulfilled because
ICU4C includes a configuration script generated by Autoconf,
namely the `configure` script.)

----------------------------------------------------------------------

File: config.guess (only for ICU4C)

This file is free software; you can redistribute it and/or modify it
under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program; if not, see <https://www.gnu.org/licenses/>.

As a special exception to the GNU General Public License, if you
distribute this file as part of a program that contains a
configuration script generated by Autoconf, you may include it under
the same distribution terms that you use for the rest of that
program.  This Exception is an additional permission under section 7
of the GNU General Public License, version 3 ("GPLv3").

(The condition for the exception is fulfilled because
ICU4C includes a configuration script generated by Autoconf,
namely the `configure` script.)

----------------------------------------------------------------------

File: install-sh (only for ICU4C)

Copyright 1991 by the Massachusetts Institute of Technology

Permission to use, copy, modify, distribute, and sell this software and its
documentation for any purpose is hereby granted without fee, provided that
the above copyright notice appear in all copies and that both that
copyright notice and this permission notice appear in supporting
documentation, and that the name of M.I.T. not be used in advertising or
publicity pertaining to distribution of the software without specific,
written prior permission.  M.I.T. makes no representations about the
suitability of this software for any purpose.  It is provided "as is"
without express or implied warranty.

----------------------------------------------------------------------

File: sorttable.js (only for ICU4J)

The MIT Licence, for code from kryogenix.org

Code downloaded from the Browser Experiments section of kryogenix.org is
licenced under the so-called MIT licence. The licence is below.

Copyright (c) 1997-date Stuart Langridge

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the "Software"),
to deal in the Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### GNU Library General Public License, version 2

Applies to JavaScriptCore and the WebKit files Bun uses under it. The text as WebKit ships it in `Source/WebCore/LICENSE-LGPL-2`:

```text
                  GNU LIBRARY GENERAL PUBLIC LICENSE
                       Version 2, June 1991

 Copyright (C) 1991 Free Software Foundation, Inc.
     51 Franklin Street, Fifth Floor, Boston, MA  02110-1301  USA
 Everyone is permitted to copy and distribute verbatim copies
 of this license document, but changing it is not allowed.

[This is the first released version of the library GPL.  It is
 numbered 2 because it goes with version 2 of the ordinary GPL.]

                            Preamble

  The licenses for most software are designed to take away your
freedom to share and change it.  By contrast, the GNU General Public
Licenses are intended to guarantee your freedom to share and change
free software--to make sure the software is free for all its users.

  This license, the Library General Public License, applies to some
specially designated Free Software Foundation software, and to any
other libraries whose authors decide to use it.  You can use it for
your libraries, too.

  When we speak of free software, we are referring to freedom, not
price.  Our General Public Licenses are designed to make sure that you
have the freedom to distribute copies of free software (and charge for
this service if you wish), that you receive source code or can get it
if you want it, that you can change the software or use pieces of it
in new free programs; and that you know you can do these things.

  To protect your rights, we need to make restrictions that forbid
anyone to deny you these rights or to ask you to surrender the rights.
These restrictions translate to certain responsibilities for you if
you distribute copies of the library, or if you modify it.

  For example, if you distribute copies of the library, whether gratis
or for a fee, you must give the recipients all the rights that we gave
you.  You must make sure that they, too, receive or can get the source
code.  If you link a program with the library, you must provide
complete object files to the recipients so that they can relink them
with the library, after making changes to the library and recompiling
it.  And you must show them these terms so they know their rights.

  Our method of protecting your rights has two steps: (1) copyright
the library, and (2) offer you this license which gives you legal
permission to copy, distribute and/or modify the library.

  Also, for each distributor's protection, we want to make certain
that everyone understands that there is no warranty for this free
library.  If the library is modified by someone else and passed on, we
want its recipients to know that what they have is not the original
version, so that any problems introduced by others will not reflect on
the original authors' reputations.

  Finally, any free program is threatened constantly by software
patents.  We wish to avoid the danger that companies distributing free
software will individually obtain patent licenses, thus in effect
transforming the program into proprietary software.  To prevent this,
we have made it clear that any patent must be licensed for everyone's
free use or not licensed at all.

  Most GNU software, including some libraries, is covered by the ordinary
GNU General Public License, which was designed for utility programs.  This
license, the GNU Library General Public License, applies to certain
designated libraries.  This license is quite different from the ordinary
one; be sure to read it in full, and don't assume that anything in it is
the same as in the ordinary license.

  The reason we have a separate public license for some libraries is that
they blur the distinction we usually make between modifying or adding to a
program and simply using it.  Linking a program with a library, without
changing the library, is in some sense simply using the library, and is
analogous to running a utility program or application program.  However, in
a textual and legal sense, the linked executable is a combined work, a
derivative of the original library, and the ordinary General Public License
treats it as such.

  Because of this blurred distinction, using the ordinary General
Public License for libraries did not effectively promote software
sharing, because most developers did not use the libraries.  We
concluded that weaker conditions might promote sharing better.

  However, unrestricted linking of non-free programs would deprive the
users of those programs of all benefit from the free status of the
libraries themselves.  This Library General Public License is intended to
permit developers of non-free programs to use free libraries, while
preserving your freedom as a user of such programs to change the free
libraries that are incorporated in them.  (We have not seen how to achieve
this as regards changes in header files, but we have achieved it as regards
changes in the actual functions of the Library.)  The hope is that this
will lead to faster development of free libraries.

  The precise terms and conditions for copying, distribution and
modification follow.  Pay close attention to the difference between a
"work based on the library" and a "work that uses the library".  The
former contains code derived from the library, while the latter only
works together with the library.

  Note that it is possible for a library to be covered by the ordinary
General Public License rather than by this special one.

                  GNU LIBRARY GENERAL PUBLIC LICENSE
   TERMS AND CONDITIONS FOR COPYING, DISTRIBUTION AND MODIFICATION

  0. This License Agreement applies to any software library which
contains a notice placed by the copyright holder or other authorized
party saying it may be distributed under the terms of this Library
General Public License (also called "this License").  Each licensee is
addressed as "you".

  A "library" means a collection of software functions and/or data
prepared so as to be conveniently linked with application programs
(which use some of those functions and data) to form executables.

  The "Library", below, refers to any such software library or work
which has been distributed under these terms.  A "work based on the
Library" means either the Library or any derivative work under
copyright law: that is to say, a work containing the Library or a
portion of it, either verbatim or with modifications and/or translated
straightforwardly into another language.  (Hereinafter, translation is
included without limitation in the term "modification".)

  "Source code" for a work means the preferred form of the work for
making modifications to it.  For a library, complete source code means
all the source code for all modules it contains, plus any associated
interface definition files, plus the scripts used to control compilation
and installation of the library.

  Activities other than copying, distribution and modification are not
covered by this License; they are outside its scope.  The act of
running a program using the Library is not restricted, and output from
such a program is covered only if its contents constitute a work based
on the Library (independent of the use of the Library in a tool for
writing it).  Whether that is true depends on what the Library does
and what the program that uses the Library does.

  1. You may copy and distribute verbatim copies of the Library's
complete source code as you receive it, in any medium, provided that
you conspicuously and appropriately publish on each copy an
appropriate copyright notice and disclaimer of warranty; keep intact
all the notices that refer to this License and to the absence of any
warranty; and distribute a copy of this License along with the
Library.

  You may charge a fee for the physical act of transferring a copy,
and you may at your option offer warranty protection in exchange for a
fee.

  2. You may modify your copy or copies of the Library or any portion
of it, thus forming a work based on the Library, and copy and
distribute such modifications or work under the terms of Section 1
above, provided that you also meet all of these conditions:

    a) The modified work must itself be a software library.

    b) You must cause the files modified to carry prominent notices
    stating that you changed the files and the date of any change.

    c) You must cause the whole of the work to be licensed at no
    charge to all third parties under the terms of this License.

    d) If a facility in the modified Library refers to a function or a
    table of data to be supplied by an application program that uses
    the facility, other than as an argument passed when the facility
    is invoked, then you must make a good faith effort to ensure that,
    in the event an application does not supply such function or
    table, the facility still operates, and performs whatever part of
    its purpose remains meaningful.

    (For example, a function in a library to compute square roots has
    a purpose that is entirely well-defined independent of the
    application.  Therefore, Subsection 2d requires that any
    application-supplied function or table used by this function must
    be optional: if the application does not supply it, the square
    root function must still compute square roots.)

These requirements apply to the modified work as a whole.  If
identifiable sections of that work are not derived from the Library,
and can be reasonably considered independent and separate works in
themselves, then this License, and its terms, do not apply to those
sections when you distribute them as separate works.  But when you
distribute the same sections as part of a whole which is a work based
on the Library, the distribution of the whole must be on the terms of
this License, whose permissions for other licensees extend to the
entire whole, and thus to each and every part regardless of who wrote
it.

Thus, it is not the intent of this section to claim rights or contest
your rights to work written entirely by you; rather, the intent is to
exercise the right to control the distribution of derivative or
collective works based on the Library.

In addition, mere aggregation of another work not based on the Library
with the Library (or with a work based on the Library) on a volume of
a storage or distribution medium does not bring the other work under
the scope of this License.

  3. You may opt to apply the terms of the ordinary GNU General Public
License instead of this License to a given copy of the Library.  To do
this, you must alter all the notices that refer to this License, so
that they refer to the ordinary GNU General Public License, version 2,
instead of to this License.  (If a newer version than version 2 of the
ordinary GNU General Public License has appeared, then you can specify
that version instead if you wish.)  Do not make any other change in
these notices.

  Once this change is made in a given copy, it is irreversible for
that copy, so the ordinary GNU General Public License applies to all
subsequent copies and derivative works made from that copy.

  This option is useful when you wish to copy part of the code of
the Library into a program that is not a library.

  4. You may copy and distribute the Library (or a portion or
derivative of it, under Section 2) in object code or executable form
under the terms of Sections 1 and 2 above provided that you accompany
it with the complete corresponding machine-readable source code, which
must be distributed under the terms of Sections 1 and 2 above on a
medium customarily used for software interchange.

  If distribution of object code is made by offering access to copy
from a designated place, then offering equivalent access to copy the
source code from the same place satisfies the requirement to
distribute the source code, even though third parties are not
compelled to copy the source along with the object code.

  5. A program that contains no derivative of any portion of the
Library, but is designed to work with the Library by being compiled or
linked with it, is called a "work that uses the Library".  Such a
work, in isolation, is not a derivative work of the Library, and
therefore falls outside the scope of this License.

  However, linking a "work that uses the Library" with the Library
creates an executable that is a derivative of the Library (because it
contains portions of the Library), rather than a "work that uses the
library".  The executable is therefore covered by this License.
Section 6 states terms for distribution of such executables.

  When a "work that uses the Library" uses material from a header file
that is part of the Library, the object code for the work may be a
derivative work of the Library even though the source code is not.
Whether this is true is especially significant if the work can be
linked without the Library, or if the work is itself a library.  The
threshold for this to be true is not precisely defined by law.

  If such an object file uses only numerical parameters, data
structure layouts and accessors, and small macros and small inline
functions (ten lines or less in length), then the use of the object
file is unrestricted, regardless of whether it is legally a derivative
work.  (Executables containing this object code plus portions of the
Library will still fall under Section 6.)

  Otherwise, if the work is a derivative of the Library, you may
distribute the object code for the work under the terms of Section 6.
Any executables containing that work also fall under Section 6,
whether or not they are linked directly with the Library itself.

  6. As an exception to the Sections above, you may also compile or
link a "work that uses the Library" with the Library to produce a
work containing portions of the Library, and distribute that work
under terms of your choice, provided that the terms permit
modification of the work for the customer's own use and reverse
engineering for debugging such modifications.

  You must give prominent notice with each copy of the work that the
Library is used in it and that the Library and its use are covered by
this License.  You must supply a copy of this License.  If the work
during execution displays copyright notices, you must include the
copyright notice for the Library among them, as well as a reference
directing the user to the copy of this License.  Also, you must do one
of these things:

    a) Accompany the work with the complete corresponding
    machine-readable source code for the Library including whatever
    changes were used in the work (which must be distributed under
    Sections 1 and 2 above); and, if the work is an executable linked
    with the Library, with the complete machine-readable "work that
    uses the Library", as object code and/or source code, so that the
    user can modify the Library and then relink to produce a modified
    executable containing the modified Library.  (It is understood
    that the user who changes the contents of definitions files in the
    Library will not necessarily be able to recompile the application
    to use the modified definitions.)

    b) Accompany the work with a written offer, valid for at
    least three years, to give the same user the materials
    specified in Subsection 6a, above, for a charge no more
    than the cost of performing this distribution.

    c) If distribution of the work is made by offering access to copy
    from a designated place, offer equivalent access to copy the above
    specified materials from the same place.

    d) Verify that the user has already received a copy of these
    materials or that you have already sent this user a copy.

  For an executable, the required form of the "work that uses the
Library" must include any data and utility programs needed for
reproducing the executable from it.  However, as a special exception,
the source code distributed need not include anything that is normally
distributed (in either source or binary form) with the major
components (compiler, kernel, and so on) of the operating system on
which the executable runs, unless that component itself accompanies
the executable.

  It may happen that this requirement contradicts the license
restrictions of other proprietary libraries that do not normally
accompany the operating system.  Such a contradiction means you cannot
use both them and the Library together in an executable that you
distribute.

  7. You may place library facilities that are a work based on the
Library side-by-side in a single library together with other library
facilities not covered by this License, and distribute such a combined
library, provided that the separate distribution of the work based on
the Library and of the other library facilities is otherwise
permitted, and provided that you do these two things:

    a) Accompany the combined library with a copy of the same work
    based on the Library, uncombined with any other library
    facilities.  This must be distributed under the terms of the
    Sections above.

    b) Give prominent notice with the combined library of the fact
    that part of it is a work based on the Library, and explaining
    where to find the accompanying uncombined form of the same work.

  8. You may not copy, modify, sublicense, link with, or distribute
the Library except as expressly provided under this License.  Any
attempt otherwise to copy, modify, sublicense, link with, or
distribute the Library is void, and will automatically terminate your
rights under this License.  However, parties who have received copies,
or rights, from you under this License will not have their licenses
terminated so long as such parties remain in full compliance.

  9. You are not required to accept this License, since you have not
signed it.  However, nothing else grants you permission to modify or
distribute the Library or its derivative works.  These actions are
prohibited by law if you do not accept this License.  Therefore, by
modifying or distributing the Library (or any work based on the
Library), you indicate your acceptance of this License to do so, and
all its terms and conditions for copying, distributing or modifying
the Library or works based on it.

  10. Each time you redistribute the Library (or any work based on the
Library), the recipient automatically receives a license from the
original licensor to copy, distribute, link with or modify the Library
subject to these terms and conditions.  You may not impose any further
restrictions on the recipients' exercise of the rights granted herein.
You are not responsible for enforcing compliance by third parties to
this License.

  11. If, as a consequence of a court judgment or allegation of patent
infringement or for any other reason (not limited to patent issues),
conditions are imposed on you (whether by court order, agreement or
otherwise) that contradict the conditions of this License, they do not
excuse you from the conditions of this License.  If you cannot
distribute so as to satisfy simultaneously your obligations under this
License and any other pertinent obligations, then as a consequence you
may not distribute the Library at all.  For example, if a patent
license would not permit royalty-free redistribution of the Library by
all those who receive copies directly or indirectly through you, then
the only way you could satisfy both it and this License would be to
refrain entirely from distribution of the Library.

If any portion of this section is held invalid or unenforceable under any
particular circumstance, the balance of the section is intended to apply,
and the section as a whole is intended to apply in other circumstances.

It is not the purpose of this section to induce you to infringe any
patents or other property right claims or to contest validity of any
such claims; this section has the sole purpose of protecting the
integrity of the free software distribution system which is
implemented by public license practices.  Many people have made
generous contributions to the wide range of software distributed
through that system in reliance on consistent application of that
system; it is up to the author/donor to decide if he or she is willing
to distribute software through any other system and a licensee cannot
impose that choice.

This section is intended to make thoroughly clear what is believed to
be a consequence of the rest of this License.

  12. If the distribution and/or use of the Library is restricted in
certain countries either by patents or by copyrighted interfaces, the
original copyright holder who places the Library under this License may add
an explicit geographical distribution limitation excluding those countries,
so that distribution is permitted only in or among countries not thus
excluded.  In such case, this License incorporates the limitation as if
written in the body of this License.

  13. The Free Software Foundation may publish revised and/or new
versions of the Library General Public License from time to time.
Such new versions will be similar in spirit to the present version,
but may differ in detail to address new problems or concerns.

Each version is given a distinguishing version number.  If the Library
specifies a version number of this License which applies to it and
"any later version", you have the option of following the terms and
conditions either of that version or of any later version published by
the Free Software Foundation.  If the Library does not specify a
license version number, you may choose any version ever published by
the Free Software Foundation.

  14. If you wish to incorporate parts of the Library into other free
programs whose distribution conditions are incompatible with these,
write to the author to ask for permission.  For software which is
copyrighted by the Free Software Foundation, write to the Free
Software Foundation; we sometimes make exceptions for this.  Our
decision will be guided by the two goals of preserving the free status
of all derivatives of our free software and of promoting the sharing
and reuse of software generally.

                            NO WARRANTY

  15. BECAUSE THE LIBRARY IS LICENSED FREE OF CHARGE, THERE IS NO
WARRANTY FOR THE LIBRARY, TO THE EXTENT PERMITTED BY APPLICABLE LAW.
EXCEPT WHEN OTHERWISE STATED IN WRITING THE COPYRIGHT HOLDERS AND/OR
OTHER PARTIES PROVIDE THE LIBRARY "AS IS" WITHOUT WARRANTY OF ANY
KIND, EITHER EXPRESSED OR IMPLIED, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE.  THE ENTIRE RISK AS TO THE QUALITY AND PERFORMANCE OF THE
LIBRARY IS WITH YOU.  SHOULD THE LIBRARY PROVE DEFECTIVE, YOU ASSUME
THE COST OF ALL NECESSARY SERVICING, REPAIR OR CORRECTION.

  16. IN NO EVENT UNLESS REQUIRED BY APPLICABLE LAW OR AGREED TO IN
WRITING WILL ANY COPYRIGHT HOLDER, OR ANY OTHER PARTY WHO MAY MODIFY
AND/OR REDISTRIBUTE THE LIBRARY AS PERMITTED ABOVE, BE LIABLE TO YOU
FOR DAMAGES, INCLUDING ANY GENERAL, SPECIAL, INCIDENTAL OR
CONSEQUENTIAL DAMAGES ARISING OUT OF THE USE OR INABILITY TO USE THE
LIBRARY (INCLUDING BUT NOT LIMITED TO LOSS OF DATA OR DATA BEING
RENDERED INACCURATE OR LOSSES SUSTAINED BY YOU OR THIRD PARTIES OR A
FAILURE OF THE LIBRARY TO OPERATE WITH ANY OTHER SOFTWARE), EVEN IF
SUCH HOLDER OR OTHER PARTY HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH
DAMAGES.

                     END OF TERMS AND CONDITIONS

           How to Apply These Terms to Your New Libraries

  If you develop a new library, and you want it to be of the greatest
possible use to the public, we recommend making it free software that
everyone can redistribute and change.  You can do so by permitting
redistribution under these terms (or, alternatively, under the terms of the
ordinary General Public License).

  To apply these terms, attach the following notices to the library.  It is
safest to attach them to the start of each source file to most effectively
convey the exclusion of warranty; and each file should have at least the
"copyright" line and a pointer to where the full notice is found.

    <one line to give the library's name and a brief idea of what it does.>
    Copyright (C) <year>  <name of author>

    This library is free software; you can redistribute it and/or
    modify it under the terms of the GNU Library General Public
    License as published by the Free Software Foundation; either
    version 2 of the License, or (at your option) any later version.

    This library is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
    Library General Public License for more details.

    You should have received a copy of the GNU Library General Public
    License along with this library; if not, write to the Free
    Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301  USA

Also add information on how to contact you by electronic and paper mail.

You should also get your employer (if you work as a programmer) or your
school, if any, to sign a "copyright disclaimer" for the library, if
necessary.  Here is a sample; alter the names:

  Yoyodyne, Inc., hereby disclaims all copyright interest in the
  library `Frob' (a library for tweaking knobs) written by James Random Hacker.

  <signature of Ty Coon>, 1 April 1990
  Ty Coon, President of Vice

That's all there is to it!
```

### GNU Lesser General Public License, version 2.1

Applies to TinyCC. The text as WebKit ships it in `Source/WebCore/LICENSE-LGPL-2.1`:

```text
                  GNU LESSER GENERAL PUBLIC LICENSE
                       Version 2.1, February 1999

 Copyright (C) 1991, 1999 Free Software Foundation, Inc.
     51 Franklin Street, Fifth Floor, Boston, MA  02110-1301  USA
 Everyone is permitted to copy and distribute verbatim copies
 of this license document, but changing it is not allowed.

[This is the first released version of the Lesser GPL.  It also counts
 as the successor of the GNU Library Public License, version 2, hence
 the version number 2.1.]

                            Preamble

  The licenses for most software are designed to take away your
freedom to share and change it.  By contrast, the GNU General Public
Licenses are intended to guarantee your freedom to share and change
free software--to make sure the software is free for all its users.

  This license, the Lesser General Public License, applies to some
specially designated software packages--typically libraries--of the
Free Software Foundation and other authors who decide to use it.  You
can use it too, but we suggest you first think carefully about whether
this license or the ordinary General Public License is the better
strategy to use in any particular case, based on the explanations below.

  When we speak of free software, we are referring to freedom of use,
not price.  Our General Public Licenses are designed to make sure that
you have the freedom to distribute copies of free software (and charge
for this service if you wish); that you receive source code or can get
it if you want it; that you can change the software and use pieces of
it in new free programs; and that you are informed that you can do
these things.

  To protect your rights, we need to make restrictions that forbid
distributors to deny you these rights or to ask you to surrender these
rights.  These restrictions translate to certain responsibilities for
you if you distribute copies of the library or if you modify it.

  For example, if you distribute copies of the library, whether gratis
or for a fee, you must give the recipients all the rights that we gave
you.  You must make sure that they, too, receive or can get the source
code.  If you link other code with the library, you must provide
complete object files to the recipients, so that they can relink them
with the library after making changes to the library and recompiling
it.  And you must show them these terms so they know their rights.

  We protect your rights with a two-step method: (1) we copyright the
library, and (2) we offer you this license, which gives you legal
permission to copy, distribute and/or modify the library.

  To protect each distributor, we want to make it very clear that
there is no warranty for the free library.  Also, if the library is
modified by someone else and passed on, the recipients should know
that what they have is not the original version, so that the original
author's reputation will not be affected by problems that might be
introduced by others.

  Finally, software patents pose a constant threat to the existence of
any free program.  We wish to make sure that a company cannot
effectively restrict the users of a free program by obtaining a
restrictive license from a patent holder.  Therefore, we insist that
any patent license obtained for a version of the library must be
consistent with the full freedom of use specified in this license.

  Most GNU software, including some libraries, is covered by the
ordinary GNU General Public License.  This license, the GNU Lesser
General Public License, applies to certain designated libraries, and
is quite different from the ordinary General Public License.  We use
this license for certain libraries in order to permit linking those
libraries into non-free programs.

  When a program is linked with a library, whether statically or using
a shared library, the combination of the two is legally speaking a
combined work, a derivative of the original library.  The ordinary
General Public License therefore permits such linking only if the
entire combination fits its criteria of freedom.  The Lesser General
Public License permits more lax criteria for linking other code with
the library.

  We call this license the "Lesser" General Public License because it
does Less to protect the user's freedom than the ordinary General
Public License.  It also provides other free software developers Less
of an advantage over competing non-free programs.  These disadvantages
are the reason we use the ordinary General Public License for many
libraries.  However, the Lesser license provides advantages in certain
special circumstances.

  For example, on rare occasions, there may be a special need to
encourage the widest possible use of a certain library, so that it becomes
a de-facto standard.  To achieve this, non-free programs must be
allowed to use the library.  A more frequent case is that a free
library does the same job as widely used non-free libraries.  In this
case, there is little to gain by limiting the free library to free
software only, so we use the Lesser General Public License.

  In other cases, permission to use a particular library in non-free
programs enables a greater number of people to use a large body of
free software.  For example, permission to use the GNU C Library in
non-free programs enables many more people to use the whole GNU
operating system, as well as its variant, the GNU/Linux operating
system.

  Although the Lesser General Public License is Less protective of the
users' freedom, it does ensure that the user of a program that is
linked with the Library has the freedom and the wherewithal to run
that program using a modified version of the Library.

  The precise terms and conditions for copying, distribution and
modification follow.  Pay close attention to the difference between a
"work based on the library" and a "work that uses the library".  The
former contains code derived from the library, whereas the latter must
be combined with the library in order to run.

                  GNU LESSER GENERAL PUBLIC LICENSE
   TERMS AND CONDITIONS FOR COPYING, DISTRIBUTION AND MODIFICATION

  0. This License Agreement applies to any software library or other
program which contains a notice placed by the copyright holder or
other authorized party saying it may be distributed under the terms of
this Lesser General Public License (also called "this License").
Each licensee is addressed as "you".

  A "library" means a collection of software functions and/or data
prepared so as to be conveniently linked with application programs
(which use some of those functions and data) to form executables.

  The "Library", below, refers to any such software library or work
which has been distributed under these terms.  A "work based on the
Library" means either the Library or any derivative work under
copyright law: that is to say, a work containing the Library or a
portion of it, either verbatim or with modifications and/or translated
straightforwardly into another language.  (Hereinafter, translation is
included without limitation in the term "modification".)

  "Source code" for a work means the preferred form of the work for
making modifications to it.  For a library, complete source code means
all the source code for all modules it contains, plus any associated
interface definition files, plus the scripts used to control compilation
and installation of the library.

  Activities other than copying, distribution and modification are not
covered by this License; they are outside its scope.  The act of
running a program using the Library is not restricted, and output from
such a program is covered only if its contents constitute a work based
on the Library (independent of the use of the Library in a tool for
writing it).  Whether that is true depends on what the Library does
and what the program that uses the Library does.

  1. You may copy and distribute verbatim copies of the Library's
complete source code as you receive it, in any medium, provided that
you conspicuously and appropriately publish on each copy an
appropriate copyright notice and disclaimer of warranty; keep intact
all the notices that refer to this License and to the absence of any
warranty; and distribute a copy of this License along with the
Library.

  You may charge a fee for the physical act of transferring a copy,
and you may at your option offer warranty protection in exchange for a
fee.

  2. You may modify your copy or copies of the Library or any portion
of it, thus forming a work based on the Library, and copy and
distribute such modifications or work under the terms of Section 1
above, provided that you also meet all of these conditions:

    a) The modified work must itself be a software library.

    b) You must cause the files modified to carry prominent notices
    stating that you changed the files and the date of any change.

    c) You must cause the whole of the work to be licensed at no
    charge to all third parties under the terms of this License.

    d) If a facility in the modified Library refers to a function or a
    table of data to be supplied by an application program that uses
    the facility, other than as an argument passed when the facility
    is invoked, then you must make a good faith effort to ensure that,
    in the event an application does not supply such function or
    table, the facility still operates, and performs whatever part of
    its purpose remains meaningful.

    (For example, a function in a library to compute square roots has
    a purpose that is entirely well-defined independent of the
    application.  Therefore, Subsection 2d requires that any
    application-supplied function or table used by this function must
    be optional: if the application does not supply it, the square
    root function must still compute square roots.)

These requirements apply to the modified work as a whole.  If
identifiable sections of that work are not derived from the Library,
and can be reasonably considered independent and separate works in
themselves, then this License, and its terms, do not apply to those
sections when you distribute them as separate works.  But when you
distribute the same sections as part of a whole which is a work based
on the Library, the distribution of the whole must be on the terms of
this License, whose permissions for other licensees extend to the
entire whole, and thus to each and every part regardless of who wrote
it.

Thus, it is not the intent of this section to claim rights or contest
your rights to work written entirely by you; rather, the intent is to
exercise the right to control the distribution of derivative or
collective works based on the Library.

In addition, mere aggregation of another work not based on the Library
with the Library (or with a work based on the Library) on a volume of
a storage or distribution medium does not bring the other work under
the scope of this License.

  3. You may opt to apply the terms of the ordinary GNU General Public
License instead of this License to a given copy of the Library.  To do
this, you must alter all the notices that refer to this License, so
that they refer to the ordinary GNU General Public License, version 2,
instead of to this License.  (If a newer version than version 2 of the
ordinary GNU General Public License has appeared, then you can specify
that version instead if you wish.)  Do not make any other change in
these notices.

  Once this change is made in a given copy, it is irreversible for
that copy, so the ordinary GNU General Public License applies to all
subsequent copies and derivative works made from that copy.

  This option is useful when you wish to copy part of the code of
the Library into a program that is not a library.

  4. You may copy and distribute the Library (or a portion or
derivative of it, under Section 2) in object code or executable form
under the terms of Sections 1 and 2 above provided that you accompany
it with the complete corresponding machine-readable source code, which
must be distributed under the terms of Sections 1 and 2 above on a
medium customarily used for software interchange.

  If distribution of object code is made by offering access to copy
from a designated place, then offering equivalent access to copy the
source code from the same place satisfies the requirement to
distribute the source code, even though third parties are not
compelled to copy the source along with the object code.

  5. A program that contains no derivative of any portion of the
Library, but is designed to work with the Library by being compiled or
linked with it, is called a "work that uses the Library".  Such a
work, in isolation, is not a derivative work of the Library, and
therefore falls outside the scope of this License.

  However, linking a "work that uses the Library" with the Library
creates an executable that is a derivative of the Library (because it
contains portions of the Library), rather than a "work that uses the
library".  The executable is therefore covered by this License.
Section 6 states terms for distribution of such executables.

  When a "work that uses the Library" uses material from a header file
that is part of the Library, the object code for the work may be a
derivative work of the Library even though the source code is not.
Whether this is true is especially significant if the work can be
linked without the Library, or if the work is itself a library.  The
threshold for this to be true is not precisely defined by law.

  If such an object file uses only numerical parameters, data
structure layouts and accessors, and small macros and small inline
functions (ten lines or less in length), then the use of the object
file is unrestricted, regardless of whether it is legally a derivative
work.  (Executables containing this object code plus portions of the
Library will still fall under Section 6.)

  Otherwise, if the work is a derivative of the Library, you may
distribute the object code for the work under the terms of Section 6.
Any executables containing that work also fall under Section 6,
whether or not they are linked directly with the Library itself.

  6. As an exception to the Sections above, you may also combine or
link a "work that uses the Library" with the Library to produce a
work containing portions of the Library, and distribute that work
under terms of your choice, provided that the terms permit
modification of the work for the customer's own use and reverse
engineering for debugging such modifications.

  You must give prominent notice with each copy of the work that the
Library is used in it and that the Library and its use are covered by
this License.  You must supply a copy of this License.  If the work
during execution displays copyright notices, you must include the
copyright notice for the Library among them, as well as a reference
directing the user to the copy of this License.  Also, you must do one
of these things:

    a) Accompany the work with the complete corresponding
    machine-readable source code for the Library including whatever
    changes were used in the work (which must be distributed under
    Sections 1 and 2 above); and, if the work is an executable linked
    with the Library, with the complete machine-readable "work that
    uses the Library", as object code and/or source code, so that the
    user can modify the Library and then relink to produce a modified
    executable containing the modified Library.  (It is understood
    that the user who changes the contents of definitions files in the
    Library will not necessarily be able to recompile the application
    to use the modified definitions.)

    b) Use a suitable shared library mechanism for linking with the
    Library.  A suitable mechanism is one that (1) uses at run time a
    copy of the library already present on the user's computer system,
    rather than copying library functions into the executable, and (2)
    will operate properly with a modified version of the library, if
    the user installs one, as long as the modified version is
    interface-compatible with the version that the work was made with.

    c) Accompany the work with a written offer, valid for at
    least three years, to give the same user the materials
    specified in Subsection 6a, above, for a charge no more
    than the cost of performing this distribution.

    d) If distribution of the work is made by offering access to copy
    from a designated place, offer equivalent access to copy the above
    specified materials from the same place.

    e) Verify that the user has already received a copy of these
    materials or that you have already sent this user a copy.

  For an executable, the required form of the "work that uses the
Library" must include any data and utility programs needed for
reproducing the executable from it.  However, as a special exception,
the materials to be distributed need not include anything that is
normally distributed (in either source or binary form) with the major
components (compiler, kernel, and so on) of the operating system on
which the executable runs, unless that component itself accompanies
the executable.

  It may happen that this requirement contradicts the license
restrictions of other proprietary libraries that do not normally
accompany the operating system.  Such a contradiction means you cannot
use both them and the Library together in an executable that you
distribute.

  7. You may place library facilities that are a work based on the
Library side-by-side in a single library together with other library
facilities not covered by this License, and distribute such a combined
library, provided that the separate distribution of the work based on
the Library and of the other library facilities is otherwise
permitted, and provided that you do these two things:

    a) Accompany the combined library with a copy of the same work
    based on the Library, uncombined with any other library
    facilities.  This must be distributed under the terms of the
    Sections above.

    b) Give prominent notice with the combined library of the fact
    that part of it is a work based on the Library, and explaining
    where to find the accompanying uncombined form of the same work.

  8. You may not copy, modify, sublicense, link with, or distribute
the Library except as expressly provided under this License.  Any
attempt otherwise to copy, modify, sublicense, link with, or
distribute the Library is void, and will automatically terminate your
rights under this License.  However, parties who have received copies,
or rights, from you under this License will not have their licenses
terminated so long as such parties remain in full compliance.

  9. You are not required to accept this License, since you have not
signed it.  However, nothing else grants you permission to modify or
distribute the Library or its derivative works.  These actions are
prohibited by law if you do not accept this License.  Therefore, by
modifying or distributing the Library (or any work based on the
Library), you indicate your acceptance of this License to do so, and
all its terms and conditions for copying, distributing or modifying
the Library or works based on it.

  10. Each time you redistribute the Library (or any work based on the
Library), the recipient automatically receives a license from the
original licensor to copy, distribute, link with or modify the Library
subject to these terms and conditions.  You may not impose any further
restrictions on the recipients' exercise of the rights granted herein.
You are not responsible for enforcing compliance by third parties with
this License.

  11. If, as a consequence of a court judgment or allegation of patent
infringement or for any other reason (not limited to patent issues),
conditions are imposed on you (whether by court order, agreement or
otherwise) that contradict the conditions of this License, they do not
excuse you from the conditions of this License.  If you cannot
distribute so as to satisfy simultaneously your obligations under this
License and any other pertinent obligations, then as a consequence you
may not distribute the Library at all.  For example, if a patent
license would not permit royalty-free redistribution of the Library by
all those who receive copies directly or indirectly through you, then
the only way you could satisfy both it and this License would be to
refrain entirely from distribution of the Library.

If any portion of this section is held invalid or unenforceable under any
particular circumstance, the balance of the section is intended to apply,
and the section as a whole is intended to apply in other circumstances.

It is not the purpose of this section to induce you to infringe any
patents or other property right claims or to contest validity of any
such claims; this section has the sole purpose of protecting the
integrity of the free software distribution system which is
implemented by public license practices.  Many people have made
generous contributions to the wide range of software distributed
through that system in reliance on consistent application of that
system; it is up to the author/donor to decide if he or she is willing
to distribute software through any other system and a licensee cannot
impose that choice.

This section is intended to make thoroughly clear what is believed to
be a consequence of the rest of this License.

  12. If the distribution and/or use of the Library is restricted in
certain countries either by patents or by copyrighted interfaces, the
original copyright holder who places the Library under this License may add
an explicit geographical distribution limitation excluding those countries,
so that distribution is permitted only in or among countries not thus
excluded.  In such case, this License incorporates the limitation as if
written in the body of this License.

  13. The Free Software Foundation may publish revised and/or new
versions of the Lesser General Public License from time to time.
Such new versions will be similar in spirit to the present version,
but may differ in detail to address new problems or concerns.

Each version is given a distinguishing version number.  If the Library
specifies a version number of this License which applies to it and
"any later version", you have the option of following the terms and
conditions either of that version or of any later version published by
the Free Software Foundation.  If the Library does not specify a
license version number, you may choose any version ever published by
the Free Software Foundation.

  14. If you wish to incorporate parts of the Library into other free
programs whose distribution conditions are incompatible with these,
write to the author to ask for permission.  For software which is
copyrighted by the Free Software Foundation, write to the Free
Software Foundation; we sometimes make exceptions for this.  Our
decision will be guided by the two goals of preserving the free status
of all derivatives of our free software and of promoting the sharing
and reuse of software generally.

                            NO WARRANTY

  15. BECAUSE THE LIBRARY IS LICENSED FREE OF CHARGE, THERE IS NO
WARRANTY FOR THE LIBRARY, TO THE EXTENT PERMITTED BY APPLICABLE LAW.
EXCEPT WHEN OTHERWISE STATED IN WRITING THE COPYRIGHT HOLDERS AND/OR
OTHER PARTIES PROVIDE THE LIBRARY "AS IS" WITHOUT WARRANTY OF ANY
KIND, EITHER EXPRESSED OR IMPLIED, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE.  THE ENTIRE RISK AS TO THE QUALITY AND PERFORMANCE OF THE
LIBRARY IS WITH YOU.  SHOULD THE LIBRARY PROVE DEFECTIVE, YOU ASSUME
THE COST OF ALL NECESSARY SERVICING, REPAIR OR CORRECTION.

  16. IN NO EVENT UNLESS REQUIRED BY APPLICABLE LAW OR AGREED TO IN
WRITING WILL ANY COPYRIGHT HOLDER, OR ANY OTHER PARTY WHO MAY MODIFY
AND/OR REDISTRIBUTE THE LIBRARY AS PERMITTED ABOVE, BE LIABLE TO YOU
FOR DAMAGES, INCLUDING ANY GENERAL, SPECIAL, INCIDENTAL OR
CONSEQUENTIAL DAMAGES ARISING OUT OF THE USE OR INABILITY TO USE THE
LIBRARY (INCLUDING BUT NOT LIMITED TO LOSS OF DATA OR DATA BEING
RENDERED INACCURATE OR LOSSES SUSTAINED BY YOU OR THIRD PARTIES OR A
FAILURE OF THE LIBRARY TO OPERATE WITH ANY OTHER SOFTWARE), EVEN IF
SUCH HOLDER OR OTHER PARTY HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH
DAMAGES.

                     END OF TERMS AND CONDITIONS

           How to Apply These Terms to Your New Libraries

  If you develop a new library, and you want it to be of the greatest
possible use to the public, we recommend making it free software that
everyone can redistribute and change.  You can do so by permitting
redistribution under these terms (or, alternatively, under the terms of the
ordinary General Public License).

  To apply these terms, attach the following notices to the library.  It is
safest to attach them to the start of each source file to most effectively
convey the exclusion of warranty; and each file should have at least the
"copyright" line and a pointer to where the full notice is found.

    <one line to give the library's name and a brief idea of what it does.>
    Copyright (C) <year>  <name of author>

    This library is free software; you can redistribute it and/or
    modify it under the terms of the GNU Lesser General Public
    License as published by the Free Software Foundation; either
    version 2.1 of the License, or (at your option) any later version.

    This library is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
    Lesser General Public License for more details.

    You should have received a copy of the GNU Lesser General Public
    License along with this library; if not, write to the Free Software
    Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301  USA

Also add information on how to contact you by electronic and paper mail.

You should also get your employer (if you work as a programmer) or your
school, if any, to sign a "copyright disclaimer" for the library, if
necessary.  Here is a sample; alter the names:

  Yoyodyne, Inc., hereby disclaims all copyright interest in the
  library `Frob' (a library for tweaking knobs) written by James Random Hacker.

  <signature of Ty Coon>, 1 April 1990
  Ty Coon, President of Vice

That's all there is to it!
```

### PostgreSQL License

PostgreSQL's COPYRIGHT file:

```text
PostgreSQL Database Management System
(also known as Postgres, formerly known as Postgres95)

Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group

Portions Copyright (c) 1994, The Regents of the University of California

Permission to use, copy, modify, and distribute this software and its
documentation for any purpose, without fee, and without a written agreement
is hereby granted, provided that the above copyright notice and this
paragraph and the following two paragraphs appear in all copies.

IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.

THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
```

### TextMate bundle license

From the README of the TOML and YAML bundles; files there that carry their own license information are excepted:

```text
Permission to copy, use, modify, sell and distribute this
software is granted. This software is provided "as is" without
express or implied warranty, and with no claim as to its
suitability for any purpose.
```

### Mozilla Public License 2.0

The full text is at <https://www.mozilla.org/en-US/MPL/2.0/>. It applies to the `cssparser`, `cssparser-macros`, `dtoa-short` and
`selectors` crates and to Bun's CSS code derived from Lightning CSS and Servo. Their source code is available as described under
[Rust crates](#rust-crates) and [Other credits](#other-credits).

### Artistic License 2.0

The full text is at <https://spdx.org/licenses/Artistic-2.0.html>. It applies to `domain-browser` 4.23.0 (Copyright © 2013+ Bevry Pty
Ltd), one of Bun's polyfills. Its source is the npm package <https://www.npmjs.com/package/domain-browser/v/4.23.0> and the repository
<https://github.com/bevry/domain-browser>.

### SIL Open Font License 1.1

Geist and Geist Mono: Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font).
JetBrains Mono: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono).

```text
-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

### Lucide (ISC, with MIT for icons derived from Feather)

```text
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Phosphor Icons (MIT)

```text
MIT License

Copyright (c) 2023 Phosphor Icons

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
