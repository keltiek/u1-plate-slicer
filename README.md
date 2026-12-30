# U1 Plate Slicer

Slice one prepared Snapmaker U1 plate in your browser and save the G-code locally. The slicer runs on your computer using WebAssembly. It has no printer connection. You can try it without an account or a desktop slicer.

**[Open the slicer](https://slicer.warmlava.com/)** · [Full source releases](https://github.com/keltiek/u1-plate-slicer/releases) · [Build guide](BUILD-STANDALONE.md) · [File exchange](engine/standalone/EXCHANGE.md)

## Try a slice

1. Open the slicer while online and select **Try the cube** to load the example.
2. Review the build surface, then slice the plate. The example uses Cool Plate settings.
3. Check the estimated time, layer count and filament. Save the result to your computer.

For your own project, use a trusted single-plate 3MF prepared for the U1. Check your printer, surface, materials and toolpaths before using any G-code.

## Compatibility

The standalone app and current Print Lab use Snapmaker Orca 2.4.3. We also preserve the 2.4.2 WebAssembly engines for clients using the 2.18–2.23 U1 interface and the 2.14 and standard PLA interfaces. The complete archive includes all three modules, four workers and the corresponding sources. See [the build guide](BUILD-STANDALONE.md#matching-earlier-clients) for separate rebuild instructions.

## What’s here

This repository contains the standalone app, the local patches to [Snapmaker Orca](https://github.com/Snapmaker/OrcaSlicer) and [OrcaXR](https://github.com/ignacio82/OrcaXR), the U1 reference profile, the offline cache and build tools. The slicer can also exchange files through its [documented interface](engine/standalone/EXCHANGE.md). It works independently of the separate WarmLava Print Lab extension.

- [Engine lock](engine/lock.json) records the exact upstream revisions and module hashes.
- [Source pin](source-pin.json) identifies the release tag, the current and earlier engine identifiers and the checksum of the complete source archive for this checkout.
- [Native checksums](native/SHA256SUMS) cover the included upstream sources, runtime sources and dependency archives.

### Get the complete source

On the matching [release](https://github.com/keltiek/u1-plate-slicer/releases), download **U1-Plate-Slicer-source.zip** and **SHA256SUMS**. In their directory, run `sha256sum -c SHA256SUMS`. Extract the ZIP and follow [BUILD-STANDALONE.md](BUILD-STANDALONE.md). The **Source code** button in the live app offers the matching full archive for the deployed version.

GitHub’s automatically generated archives contain the smaller Git tree. The release asset additionally carries the native sources, dependency archives, prebuilt WebAssembly and its JavaScript bindings.

### Work from a Git checkout

Use Python 3.11+ and Node.js 24.18+ from the Node 24 series. No npm installation is required.

```sh
python3 tools/release.py check
python3 tools/release.py restore
node engine/package.mjs
```

**Check** downloads the pinned release archive, verifies its checksum and contents against this checkout and repackages the app in a temporary directory. It uses the included engine module. For a full C++ build see [Recompile the engine](BUILD-STANDALONE.md#recompile-the-engine).

**Restore** adds only the verified build inputs omitted from Git. Existing inputs must match the release, so use a fresh checkout when switching revisions. The Node command writes the static app under `output/slicer/web`. See the [build guide](BUILD-STANDALONE.md) for hosting headers and local preview steps.

For an earlier release, first check out its matching annotated tag so the allowlist and build instructions match that archive. For offline use, add `--archive /path/to/U1-Plate-Slicer-source.zip` to either Python command. Use `verify` in place of `check` to validate the source without running the build.

## Maintaining the public mirror

Start from a fresh, clean clone. Obtain the expected SHA-256 from the reviewed build independently of the public download. For the live site, compare it with the [source manifest](https://slicer.warmlava.com/v1/source.json).

```sh
python3 tools/release.py sync --sha256 "$EXPECTED_SHA256"
git diff --stat
git diff
```

The sync command downloads only the numbered source parts from the public slicer, checks the complete ZIP against the supplied hash and verifies the engine against the live [release identifier](https://slicer.warmlava.com/v1/release.json). To prepare an offline candidate, add `--archive /path/to/source.zip`. Only allowlisted source files, checksums and licensing metadata are mirrored. The script does not execute incoming code during sync.

Review the changes, especially patches, licenses and build scripts. Then run the offline check before publishing.

```sh
python3 -B tools/test_release.py
python3 tools/release.py check --archive dist/U1-Plate-Slicer-source.zip
(cd dist && sha256sum -c SHA256SUMS)
```

### Publish a source release

Commit the reviewed mirror changes. Once the corresponding build is live, run `python3 tools/release.py stage` to reproduce the release checks locally. This command downloads the public source, compares the checkout byte for byte with the mirrored files and repackages the app before writing the verified ZIP and checksum into `dist/`. It requires the deployed source and engine to match [source-pin.json](source-pin.json).

To approve a new release, push the reviewed commit to `main` and push its exact pinned tag. The tag combines the upstream version and a prefix of the full archive digest so browser-only revisions also get distinct tags.

```sh
tag=$(python3 -c 'import json; print(json.load(open("source-pin.json"))["tag"])')
git tag "$tag"
git push origin "refs/tags/$tag"
```

The [Slicer source release workflow](.github/workflows/source-release.yml) runs the tests and stages both files on a read-only runner. A separate job rechecks the digest and tag commit, then creates the release with **U1-Plate-Slicer-source.zip** and **SHA256SUMS**. Only this job can publish. It uses GitHub’s temporary repository token. Existing releases stay in place.

To check the current deployment and published GitHub archive again, select **Actions → Slicer source release → Run workflow** on `main`. Manual runs only verify. If the public build has moved on, sync and review the new pin before approving another tag.

## License and credits

U1 Plate Slicer is independent software released under [GNU AGPL version 3](LICENSE). See [NOTICE](engine/NOTICE) for authorship and modifications and [component notices](engine/engine-notices.txt) for third-party terms and credits.
