# Local plate file exchange, version 1

U1 Plate Slicer runs on its own at `/v1/index.html`. The app and its engine load as static files over HTTPS. A service worker confined to `/v1/` caches only public resources where the browser permits storage. Slicing takes place inside the browser. The app does not upload project files, connect to printers, store user content or start prints.

A top-level Chrome extension page can request a file through a direct child iframe. Use the exact HTTPS origin hosting the slicer, the path `/v1/exchange.html`, a no-referrer policy, sandbox permissions for scripts and same-origin access, and delegation of the cross-origin-isolated permission. The parent must itself be cross-origin isolated. Ordinary websites and their content scripts cannot use this interface. The iframe has no extension APIs.

On load, send one postMessage to the precise slicer origin with one fresh transferred MessagePort. Never use a wildcard target. A prepared project is an ordinary single-plate Snapmaker U1 PLA 3MF containing the slice settings. Only use files you trust.

| Request | Reply |
| --- | --- |
| {protocol: "plate-files/1", kind: "sample"} | {format: "3mf", bytes: ArrayBuffer, release: string} |
| {protocol: "plate-files/1", kind: "slice", bytes: ArrayBuffer} | {format: "gcode", bytes: ArrayBuffer, warnings: string[], inputSha256: string, release: string} |
| Either request | An error ends the exchange with {error: string, release: string} |

Include the expected release ID as the additional `release` field in both requests. Print Lab 2.15 accepts up to 128 MiB each for projects and G-code. Clients omitting the ID use the separately pinned 2.14 worker, with its original 100 MiB project limit. Transfer the buffer instead of copying it. The private port can deliver progress messages of the form {progress: string} before the final file. Close the port and remove the frame after a reply or to cancel. A fresh request needs a new frame and port. The local slicer checks the project and has a 15 minute deadline.

Clients should compare inputSha256 to the SHA-256 digest of the submitted 3MF, and pin the release ID and expected stock sample hash independently. These hashes detect stale or mismatched content. The HTTPS publisher remains a trust boundary. Check the notices, warnings and generated output before using any result.

## Current engine, materials and large assemblies

For the sample and ordinary PLA slices, the editor sends `standardRelease` from `release.json` as `release` and the current release ID as `preferred`. The server selects the worker matching the preference. An unknown preference can only use the explicitly requested standard PLA fallback. A cached 2.17 server ignores the preference and can still serve PLA. An older client specifying just the standard ID gets the original 2.17 bytes. All replies identify the worker actually used.

During an update, the editor can request the stock sample again in a fresh frame. It verifies the returned release and sample digest before reporting readiness. If only the standard worker is available, the editor labels it as limited to PLA. Never replay a model after a mismatched reply.

Verified PETG, TPU and mixed PLA/PETG support plates require the exact enhanced or current `release` and the Textured PEI bed. They cannot fall back to a PLA worker. The editor builds the Generic material vectors, checks the print and support tools against actual deposition, and requires review. The standalone page cannot verify what is loaded on a printer.

A successful current-worker slice also returns `repairs` with integer `attempts`, `succeeded` and `failed` counts. Attempts are counted separately from the native outcomes. A completed rotation can still require review. Missing evidence, failed rotations, unresolved warnings and incomplete counts cannot clear a path warning. A non-critical native recommendation to inspect unsupported areas is reported separately from the geometry diagnostics.

A large assembly also requires the exact enhanced or current `release` plus `largeAssembly: true` on the slice request.

This option is limited to a prepared single-item U1 plate with one external mesh, one root model, two configuration files, two relationship files and the content-types file. The mesh must expand to more than 224 MiB and at most 704 MiB, with expansion at most 12 times its compressed size. The other six entries together have a 16 MiB limit, each at most 4 MiB. The compressed input limit is 128 MiB. The current worker accepts output up to 192 MiB, subject to the separate preview limits. All tools must still use PLA with 0.4 mm nozzles.

Publish the matching standalone bundle and source archive before enabling enhanced jobs in a distributed editor. Ordinary editors can continue to use their existing release IDs.

## Release identifier

All hashes use lowercase hex. The build hashes the raw input files `version.js`, `worker.js`, `slic3r.mjs`, `slic3r.wasm` and `profile.3mf` in that order. Each line contains its SHA-256 digest followed by two ASCII spaces, the basename and a newline. SHA-256 of those five lines gives the release ID at `/v1/release.json`. The logical names for all generations remain the same. The deployed filenames depend on the verified ID. This ID tracks the slicing inputs, while the service worker cache revision also covers the app, notices and matching source link.

| Request | Worker file | Binary file | Snapmaker Orca |
| --- | --- | --- | --- |
| 2.24 or standalone | `worker-2.4.3.js` | `slic3r-u1-2.4.3.wasm` | 2.4.3 |
| 2.18–2.23 | `worker.js` | `slic3r-u1.wasm` | 2.4.2 |
| Standard PLA | `worker-217.js` | `slic3r.wasm` | 2.4.2 |
| 2.14 without a release field | `worker-214.js` | `slic3r.wasm` | 2.4.2 |

The exchange rejects an unknown explicit release ID. A large assembly requires the exact ID of a capable build, even if a capable worker is named in `preferred`. The host can replace its service worker without changing the engine files expected by an already open editor.
