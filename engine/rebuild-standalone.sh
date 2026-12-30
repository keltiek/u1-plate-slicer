#!/usr/bin/env bash
# Rebuild the native U1 Plate Slicer module from the accompanying source.
# Copyright 2026 U1 Plate Slicer contributors. AGPL-3.0-only.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
project=$PWD
recipe=$project/engine
lock=$recipe/lock.json
native=$project/native
[[ -f "$native/SHA256SUMS" ]] || { echo "Extract the complete source ZIP before running this script." >&2; exit 1; }
(cd "$native" && sha256sum --quiet -c SHA256SUMS)
for tool in node git python3 tar xz make m4 makeinfo patch; do command -v "$tool" >/dev/null; done
get() { node -p "JSON.parse(require('fs').readFileSync(process.argv[1]))[process.argv[2]]" "$lock" "$1"; }
cache="$project/work"
B="$cache/sources"
mode="${U1_COMPATIBILITY:-0}"
case "$mode" in
    0) source_file=sources.tar.xz; port_patch=snapmaker-wasm.patch; dest="$recipe/artifacts"; export JPEG_BUILD= ;;
    1) source_file=sources-242.tar.xz; port_patch=snapmaker-242.patch; dest="$recipe/artifacts-217"; export JPEG_BUILD=20261215 ;;
    218) source_file=sources-242.tar.xz; port_patch=snapmaker-242.patch; dest="$recipe/artifacts-218"; export JPEG_BUILD=20261227 ;;
    *) echo "Use U1_COMPATIBILITY=0, 1 or 218." >&2; exit 1 ;;
esac
mkdir -p "$cache/tmp"
export TMPDIR="$cache/tmp" GIT_CEILING_DIRECTORIES="$cache"
if [[ ! -f "$cache/prepared" ]]; then
    [[ ! -e "$B" ]] || { echo "Previous preparation interrupted. Move work/ aside and try again." >&2; exit 1; }
    tar -xf "$native/$source_file" -C "$cache"
    git -C "$B/orca" apply "$recipe/$port_patch"
    git -C "$B/xr" apply "$recipe/orcaxr.patch"
    if [[ "$mode" != 1 ]]; then
        git -C "$B/orca" apply "$recipe/u1-headless.patch"
        git -C "$B/xr" apply "$recipe/u1-project.patch"
    fi
    shims="$B/xr/wasm/patches/untracked/src/libslic3r"
    cp -R "$shims"/{tbb,oneapi} "$B/orca/src/libslic3r/"
    cp "$shims/orcaxr_wasm_stubs_snapmaker.cpp" "$B/orca/src/libslic3r/orcaxr_wasm_stubs.cpp"
    # The pinned profiles already accompany the source. No Git submodule or
    # network fetch is needed. Point all 16 used upstream recipes at local files.
    test -f "$B/orca/resources/profiles/Snapmaker.json"
    printf 'return()\n' > "$B/orca/cmake/SyncSnapmakerProfiles.cmake"
    python3 -I - <<'PY'
from hashlib import sha256
from pathlib import Path
import os
import re
notes = Path('engine/engine-notices.txt').read_text()
records = re.findall(r'^([A-Za-z0-9]+) / ([a-zA-Z0-9_.-]+)\n(https://\S+)\nSHA-256 ([a-f0-9]{64})$', notes, re.M)
if len(records) != 16:
    raise ValueError('Check the archive list against your slicer release')
for name, archive, url, expected in records:
    file, = Path('native/downloads', name).iterdir()
    new_hash = sha256(file.read_bytes()).hexdigest()
    recipe = Path('work/sources/orca/deps', name, name + '.cmake')
    source = recipe.read_text()
    if url not in source or expected not in source:
        raise ValueError('Unrecognized dependency pin for ' + name)
    if name == "JPEG" and os.environ["JPEG_BUILD"]:
        # The release's libjpeg-turbo defaults to the current date. Keep the
        # exact release build identifier reproducible independently of today.
        source = source.replace('CMAKE_ARGS\n', 'CMAKE_ARGS\n        -DBUILD:STRING=' + os.environ['JPEG_BUILD'] + '\n')
    recipe.write_text(source.replace(url, file.absolute().as_uri()).replace(expected, new_hash))
PY
    echo "${U1_COMPATIBILITY:-0}" > "$cache/prepared"
fi
[[ "$(cat "$cache/prepared")" == "${U1_COMPATIBILITY:-0}" ]] || { echo "Use a fresh work directory for the other engine."; exit 1; }
if [[ "${1:-}" = --prepare-only ]]; then
    echo "Sources ready in $B"
    exit 0
fi
sdk="${EMSDK:-$cache/emsdk}"
if [[ ! -e "$sdk/emsdk_env.sh" ]]; then
    git init -q "$sdk"
    git -C "$sdk" fetch --no-tags --depth=1 https://github.com/emscripten-core/emsdk.git "$(get emsdk)"
    git -C "$sdk" checkout -q --detach "$(get emsdk)"
    "$sdk/emsdk" install "$(get emscripten)"
    "$sdk/emsdk" activate "$(get emscripten)"
fi
test "$(git -C "$sdk" rev-parse HEAD)" = "$(get emsdk)"
test "$(tr -d '"' < "$sdk/upstream/emscripten/emscripten-version.txt")" = "$(get emscripten)"
if [[ ! -d "$cache/py" ]]; then
    uv venv --python 3.12 "$cache/py"
    uv pip install --python "$cache/py/bin/python" cmake==3.31.10 ninja==1.13.2
fi
source "$sdk/emsdk_env.sh"
# Reuse the exact compiler flags, target list and link command in the original
# build recipe, omitting Git bootstrap, tool provisioning and installation.
sed -n '/^export PATH=.*EMSCRIPTEN=/,/^nice .*bash build_wasm_module_snapmaker.sh$/p' "$recipe/build.sh" > "$cache/compile.sh"
grep -q 'bash build_wasm_module_snapmaker.sh$' "$cache/compile.sh"
source "$cache/compile.sh"
mkdir -p "$dest"
cp "$B"/xr/wasm/dist/slic3r.{mjs,wasm} "$dest/"
sha256sum "$dest"/slic3r.{mjs,wasm}
