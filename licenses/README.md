# Upstream license texts

Some npm packages LUDYN ships leave their license text out of the published tarball. The texts
here were read from each project's own repository on 2026-11-17 and checked line by line; the
license check (`scripts/licenses.mjs`) includes them for those packages.

| Folder | Packages | Source |
|---|---|---|
| `onnxruntime/` | `onnxruntime-node`, `onnxruntime-common` (MIT in their package.json) | https://github.com/microsoft/onnxruntime/blob/main/LICENSE |
| `sqlite-vec/` | `sqlite-vec`, `sqlite-vec-windows-x64` (package.json says `MIT OR Apache`; the repository has `LICENSE-MIT` and `LICENSE-APACHE`; LUDYN uses it under MIT) | https://github.com/asg017/sqlite-vec/blob/main/LICENSE-MIT |

### What `onnxruntime.dll` is built from (2026-12-20)

`onnxruntime/ThirdPartyNotices.txt` is the project's own list for v1.31.1, the version of `onnxruntime-node` LUDYN ships
(`NOTICES_BY_VERSION` in `scripts/licenses.mjs`, bound to that version and to the sha256). Fetched on
2026-12-19 from https://github.com/microsoft/onnxruntime at tag `v1.31.1`. Kept byte for byte, CRLF
included: 338,088 bytes, git blob `75af6ad7e3db5c34e9ff923734ea49056c578d5f` (the same here with `core.autocrlf` on), sha256
`143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3`.

## Excalidraw's tree (2026-12-06)

Each text is kept as the source has it, not changed. `scripts/licenses.mjs` maps them by `name@version`
(`LICENSE_BY_VERSION`), so another version of a package is not covered and fails the check until its own source
is looked up. The three GitHub texts were fetched on 2026-12-06. sha256 is of
the file as committed (LF line endings).

| Folder | Packages | Source (commit) | Read | sha256 |
|---|---|---|---|---|
| `excalidraw/` | `@excalidraw/excalidraw@0.18.1` | https://raw.githubusercontent.com/excalidraw/excalidraw/a2ec2889babf7d2295469c6d90ebe77fae57df84/LICENSE (tag v0.18.1; git blob 8a844bc7) | 2026-12-06 | `1352d204fdb90d5e482c13139d848bc2c9300a9a7de358a0a558a23e72d0d8be` |
| `radix-ui-primitives/` | 35 `@radix-ui/*` packages (listed below) | https://raw.githubusercontent.com/radix-ui/primitives/3c5e05fab070dfa68212230e85baf0879269c57d/LICENSE (git blob a18858fb, the same blob at every commit below) | 2026-12-06 | `0e80a2d229d2fd4fc7e8636142ec5d0ff0bc031f14c15b682e2ac01dfd5b5138` |
| `react-remove-scroll-bar/` | `react-remove-scroll-bar@2.3.8` | https://raw.githubusercontent.com/theKashey/react-remove-scroll-bar/7301c160fda44cb8cf2b9fdfde61efad35736196/LICENSE (git blob 7c08c399) | 2026-12-06 | `a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84` |
| `fastdom/` | `fastdom@1.0.12` | the package's own `README.md`, its "## License" section (line 211 to the end); README sha256 `cc5669ab6f7741bb061c8a7244addc8e3af1f84ec7d2445744b59d0169a87d11` | 2026-12-06 | `50c0de64f5cd5e39859b43f7eca7f5843fb3c3d5ac7e34a453e27419ad51e08c` |
| `strictdom/` | `strictdom@1.0.1` | the package's own `README.md`, its "## License" section (line 99 to the end); README sha256 `9280accadb9c4d0aa2de2b304da7f477eacb0823504964b71370eb7ab99c202d` | 2026-12-06 | `2c0cd14e6202a458ca4831c68bbd5c6f22458fb95e9edce3c48a25db8cbb9273` |

- **Radix.** The repository's LICENSE changed twice: created 2020-12-16 (8d65bb8), then Modulz to WorkOS on
  2022-06-01 (ee4e3197bffe7dde669d6bbf8c30fef97b65e49d).
  - 21 packages carry a gitHead in the registry. The LICENSE at each of those commits is git blob a18858fb, the
    WorkOS text:
    - 3c5e05fab070dfa68212230e85baf0879269c57d: primitive 1.1.1, react-compose-refs 1.1.1, react-presence 1.1.2;
    - e1bdb77ea2445407b239558f2902c2e1950586fe: react-arrow 1.1.2, react-dismissable-layer 1.1.5, react-focus-scope 1.1.2, react-popover 1.1.6, react-popper 1.2.2, react-portal 1.1.4, react-primitive 2.0.2, react-slot 1.1.2;
    - 157415ed1f34c53b5afbf53a047895ed6a7f957f: react-context 1.1.1, react-focus-guards 1.1.1;
    - 704069ee4c40c3b6f342c104dff5ad873ee39c43: react-id 1.1.0, react-use-callback-ref 1.1.0, react-use-controllable-state 1.1.0, react-use-escape-keydown 1.1.0, react-use-layout-effect 1.1.0, react-use-rect 1.1.0, react-use-size 1.1.0, rect 1.1.0.
  - 14 packages at 1.0.x have no gitHead. They were published 2022-07-20 to 2023-01-17, after 2022-06-01, so they
    take the WorkOS text (blob a18858fb at ee4e319): primitive 1.0.0, react-collection 1.0.1, react-compose-refs 1.0.0,
    react-context 1.0.0, react-direction 1.0.0, react-id 1.0.0, react-presence 1.0.0, react-primitive 1.0.1,
    react-roving-focus 1.0.2, react-slot 1.0.1, react-tabs 1.0.2, react-use-callback-ref 1.0.0,
    react-use-controllable-state 1.0.0, react-use-layout-effect 1.0.0.
- **react-remove-scroll-bar 2.3.8.** When it was published, the repository had no license file. This is the one
  its author added on 2025-05-21 ("chore: add LICENSE file"); its year (2025) is kept as it is.
- **fastdom, strictdom.** The repositories have no license file. The license is the README's own section, taken
  from the package's README.
- **khroma 2.1.0** is not here. Its package.json has no license field, and the package ships its own `license`
  file (MIT). The script uses that file and records it as a single exception (`DECLARED_BY_OWN_FILE`).
- git blob ids were compared with GitHub's before use (`git hash-object` of each download is the same id).

## Built into Excalidraw's font chunk (2026-12-12; `EMBEDDED` in `scripts/licenses.mjs`)

`@excalidraw/excalidraw@0.18.1`'s `dist/prod/chunk-EIO257PC.js` (sha256 `6ca0a6b4…5659493`) carries two wasm modules in
base64: harfbuzzjs 0.3.6 and fonteditor-core 2.4.0's woff2. These eight texts were
fetched on 2026-12-12. Each is kept as the source has it. Every GitHub text is taken at a fixed commit, and `git hash-object`
of each download is the blob id GitHub gives for that path at that commit. sha256 is of the file as committed (LF).

| File | For | Source (commit) | git blob | sha256 |
|---|---|---|---|---|
| `harfbuzzjs/LICENSE` | harfbuzzjs 0.3.6 (MIT; names the Apache parts) | https://raw.githubusercontent.com/harfbuzz/harfbuzzjs/54e9968f3e641534eb4a2480b2c118696974a522/LICENSE (tag v0.3.6) | `14ad32eb` | `c85596583d1b7e4cfb4f21165ce0988aabd72e80a8c3a2ab6aaeedc1965e8288` |
| `harfbuzz/COPYING` | HarfBuzz inside harfbuzzjs 0.3.6 | https://raw.githubusercontent.com/harfbuzz/harfbuzz/e079dd20304bacd8d753eee2ceacbaa1a3978a34/COPYING (the commit harfbuzzjs v0.3.6's `harfbuzz` submodule points to) | `1dd917e9` | `ba8f810f2455c2f08e2d56bb49b72f37fcf68f1f4fade38977cfd7372050ad64` |
| `apache-2.0/LICENSE-2.0.txt` | the Apache parts harfbuzzjs names (zephyr-string.c, emmalloc.cpp) | https://www.apache.org/licenses/LICENSE-2.0.txt | — | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |
| `emscripten/LICENSE` | emscripten's runtime in both modules | https://raw.githubusercontent.com/emscripten-core/emscripten/bec6d1c1c1c982ecba787b8d51907d2ba51e6555/LICENSE (tag 1.38.48, the emsdk fonteditor-core's woff2 says it was built with) | `70cabe38` | `620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86` |
| `fonteditor-core/LICENSE` | fonteditor-core 2.4.0 | https://raw.githubusercontent.com/kekee000/fonteditor-core/cff7621adf444a0899ba413dd9339bbcddfda4fc/LICENSE (tag v2.4.0) | `3dd643aa` | `56da234b06e4b46e2d3ad7c83721ebc98493849972c7eeadfa5079308261f0b1` |
| `woff2/LICENSE` | Google woff2, compiled into fonteditor-core's `woff2/woff2.wasm` | https://raw.githubusercontent.com/google/woff2/a0d0ed7da27b708c0a4e96ad7a998bddc933c06e/LICENSE (woff2's last commit before that wasm was last built, 2020-03-02) | `4f9441b6` | `d42a3e363d99da22b860ab760faa37dfa9781d74c9f3ed634d05109081616513` |
| `brotli/LICENSE` | Google brotli, compiled in with woff2 | https://raw.githubusercontent.com/google/brotli/533843e3546cd24c8344eaa899c6b0b681c8d222/LICENSE (the commit woff2 a0d0ed7's `brotli` submodule points to) | `33b7cdd2` | `3d180008e36922a4e8daec11c34c7af264fed5962d07924aea928c38e8663c94` |
| `woff2-wasm/LICENSE` | the wasm build fonteditor-core's woff2 says it is modified from | https://raw.githubusercontent.com/39ali/woff2-wasm/aa9483856061ead72e039287a31fa8611fe1e4c1/LICENSE (the repository was `alimilhim/woff2-wasm`; GitHub id 211316099) | `1d252a50` | `f721b0cdc2ff82937d8c291141534487ed22ee1cf579c4699adceb4e93b92989` |

- **Which commit, when the build does not say.** fonteditor-core's `woff2src/Readme.md` says the wasm was built from a
  fresh clone of google/woff2 with emsdk 1.38.48, without a commit. The texts did not change in the years around it:
  woff2's LICENSE is the same blob since its MIT relicense (2017-10-04), brotli's since 2016-06-14, emscripten's since
  2016-04-13 (the same blob `70cabe38` at tag 1.38.48 and at 4.0.0, so it also covers the newer emscripten harfbuzzjs
  0.3.6 was built with in 2024).
- harfbuzzjs changed its LICENSE again on 2026-04-27, after 0.3.6. The text here is 0.3.6's.

This is an engineering comparison, not legal advice.

## EPL-2.0 for elkjs (2026-12-14)

elkjs 0.12.2 is offered under `EPL-2.0 OR GPL-3.0-or-later`; LUDYN uses it under EPL-2.0 and does not change its
files. `scripts/licenses.mjs` (`CHOSEN_LICENSE`, keyed by `elkjs@0.12.2`) writes the choice and where the source code
is (https://www.npmjs.com/package/elkjs/v/0.12.2 and https://github.com/kieler/elkjs) into the notices, with this text.

| File | For | Source | sha256 |
|---|---|---|---|
| `epl-2.0/LICENSE.md` | elkjs 0.12.2 (EPL-2.0, the license LUDYN takes) | the package's own `LICENSE.md` (elkjs 0.12.2 from registry.npmjs.org, installed on 2026-12-14), copied byte for byte; nothing else was downloaded | `637e81f4a1b6b4079535c499fca05e238cf7605c1ff5b76d60d7da7ce96700c9` |

- If elkjs's files are ever changed, the changed files have to be published under EPL-2.0.
