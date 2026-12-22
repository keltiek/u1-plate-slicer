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

## Release identifier

All hashes use lowercase hex. The build hashes the raw input files `version.js`, `worker.js`, `slic3r.mjs`, `slic3r.wasm` and `profile.3mf` in that order. Each line contains its SHA-256 digest followed by two ASCII spaces, the basename and a newline. SHA-256 of those five lines gives the release ID at `/v1/release.json`. This ID tracks the slicing inputs, while the service worker cache revision also covers the app, notices and matching source link.
