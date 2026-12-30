# U1 Plate Slicer source

The source download contains the independent browser slicer, its user interface, the 3MF and G-code file exchange, a Snapmaker U1 reference project, native engine and dependency sources, and the scripts needed to rebuild it. Run the following commands at the root of the extracted source tree. No separate editor, publisher login or printer is required.

## Repackage the app

Install Node.js 24.18+ from the Node 24 series and Python 3.11+. The included modules match the release pins. No npm dependencies or network access are needed to rebuild the browser packages from those modules.

```sh
node engine/package.mjs
cd output/slicer
sha256sum -c SHA256SUMS
```

Serve the contents of `output/slicer/web` on a dedicated HTTPS origin. Use literal HTML paths, support the redirects in `_redirects` and supply every response header specified by `_headers`. For local testing, localhost also qualifies as a secure browser context. With the optional Wrangler 4 CLI installed, start a local static server from `output/slicer`.

```sh
printf '%s\n' '{"name":"u1-slicer-local","compatibility_date":"2026-01-01","assets":{"directory":"./web","html_handling":"none"}}' > wrangler.json
wrangler dev --local
```

Open `/v1/index.html` at the displayed address. Cross-origin isolation enables the engine's shared WebAssembly memory. Select **Try the cube**, slice it and save the 62-layer file. The practice cube uses Cool Plate settings. This app has no printer connection or upload function.

Edit the files in `engine/standalone/`, then run the packaging command again from the root of the source tree. Reload the page after the browser updates its cached files. The generator bundles the checked Emscripten module and the worker at build time. The runtime verifies both the resulting worker and the WebAssembly before slicing. Only public assets go into the offline cache. Storage may be cleared or disabled by the browser.

The **Source code** link fetches the numbered parts and verifies their hashes as well as that of the assembled archive. To reassemble the direct downloads manually, concatenate the numbered parts in order and compare SHA-256 with the value in `/v1/source.json`. Each part is at most 20 MiB. Keep a copy of the complete matching source and the release hashes for every version distributed.

## Recompile the engine

Use x86-64 Linux, a directory outside an unrelated checkout with a simple path without spaces, and a few gigabytes of free disk. In addition to Node and Python, install Git, GNU make, GNU tar, xz, m4, makeinfo, patch, a C/C++ toolchain, uv and normal Linux development tools. Full compilation takes considerably more time, memory and disk than repackaging the browser application.

```sh
bash engine/rebuild-standalone.sh --prepare-only
# Optional edits to work/sources/orca or work/sources/xr go here.
bash engine/rebuild-standalone.sh
```

Preparation verifies the included source archive hashes, unpacks `native/sources.tar.xz` under `work/sources`, applies the two shared patches and the two U1 patches, adds the thread shims and configures the native build to consume the bundled dependency archives. For a fresh build move the `work` directory aside. To change the native code persistently, update the corresponding patch or source archive as well as the compiled output before repackaging.

The first full compile provisions the pinned Emscripten SDK, CMake 3.31.10 and Ninja 1.13.2 over the network. To use already installed tools offline, set `EMSDK` to an activated Git checkout at the SDK revision in `engine/lock.json` and use the matching Python 3.12 environment with CMake and Ninja at `work/py`. The SDK includes the standard runtime used for linking. The matching editable runtime sources are also supplied in `native/emscripten.tar.xz`. Use a separate SDK tree if modifying those files.

The compile places `slic3r.mjs` and `slic3r.wasm` in `engine/artifacts` and prints their SHA-256 values. Compare with `engine/lock.json`. Local changes or toolchain differences can change the hashes. Review changes and test the rebuilt module before updating the hashes in the lock and notices. Keep the engine version in `standalone/version.js`, the preset and the app aligned. Run `node engine/package.mjs` again to create packages carrying the updated source. The build intentionally rejects unknown artifact hashes.

### Matching earlier clients

Use **a fresh extraction per row**. Keep the same `U1_COMPATIBILITY` value if you run `--prepare-only` before compiling. The default rebuild uses the first row.

| Print Lab clients | Command | Snapmaker Orca | Destination | Lock field |
| --- | --- | --- | --- | --- |
| 2.24 and standalone app | `bash engine/rebuild-standalone.sh` | 2.4.3 | `engine/artifacts` | `artifacts` |
| 2.18 through 2.23 | `U1_COMPATIBILITY=218 bash engine/rebuild-standalone.sh` | 2.4.2 | `engine/artifacts-218` | `u1Compatibility` |
| 2.14 and standard PLA | `U1_COMPATIBILITY=1 bash engine/rebuild-standalone.sh` | 2.4.2 | `engine/artifacts-217` | `compatibility` |

Both compatibility builds use `native/sources-242.tar.xz`, `snapmaker-242.patch` and `orcaxr.patch`. The 2.18 build also applies the two U1 patches. The JPEG identifiers are fixed at `20261230` for the new engine, `20261227` for 2.18 through 2.23 and `20261215` for the standard engine so the day of compilation does not change the module. Preserve all three engine directories and all four workers when repackaging. Each client verifies the original combination of the engine, version, loader, worker and preset.

## Contents and provenance

- `engine/standalone/` contains the editable HTML, CSS, JS, icons, offline cache and static hosting rules. `EXCHANGE.md` documents the optional file interface. `profile.3mf` is the editable U1 reference. Like other 3MFs, it is also a ZIP containing XML model parts and JSON printer settings.
- `native/sources.tar.xz` contains the pinned headless Snapmaker Orca build inputs, the Snapmaker profiles at the revision recorded in `sources/PROFILE-REVISION`, and the OrcaXR bindings and compatibility code. Desktop application resources, other project examples and unrelated platform binaries are omitted.
- `engine/snapmaker-wasm.patch` and `engine/orcaxr.patch` port the current release. The earlier fork uses `engine/snapmaker-242.patch` with the same OrcaXR port. `engine/u1-headless.patch` and `engine/u1-project.patch` add the memory, geometry and diagnostic changes for the new engine. `engine/build.sh` is the original Git-based release build recipe. The standalone rebuild script reuses its compiler and linker commands with the local source files.
- `native/downloads/` holds all 16 dependencies used by that recipe. The Boost, CGAL and OpenEXR source archives are recompressed without some unused examples, test data, sample keys, images, meshes and documentation. Section 01 in `engine/engine-notices.txt` identifies the original downloads and their SHA-256 values. `native/SHA256SUMS` records the actual packaged source hashes.
- `engine/package-source.mjs` and `engine/BUILD-SOURCES.py` regenerate the accompanying source ZIP. An extracted copy reuses the supplied native archives. In a maintainer checkout with no `native/` directory, the generator instead exports the pinned Git trees and verified dependency downloads held by `engine/build.sh`, using bsdtar, GNU tar and xz. It accepts a cache location set through `WARMLAVA_ENGINE_CACHE`. For a fresh maintainer cache, first copy `native/sources-242.tar.xz` to `$WARMLAVA_ENGINE_CACHE/sources-242.tar.xz`. It must match `previousSources` in `engine/lock.json`.
- `engine/NOTICE`, `engine/AGPL-3.0.txt` and `engine/engine-notices.txt` give licensing, attribution and change information. The independent program is available under GNU AGPL version 3. Individual third-party notices and terms remain applicable.
