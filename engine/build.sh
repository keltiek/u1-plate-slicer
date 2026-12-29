#!/usr/bin/env bash
# Build in a detached cache. A failed upgrade never changes the active package.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
project=$PWD
recipe=$project/engine
lock="${1:-$recipe/lock.json}"
get() { node -p "JSON.parse(require('fs').readFileSync(process.argv[1]))[process.argv[2]]" "$lock" "$1"; }
version=$(get version)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
cache="${WARMLAVA_ENGINE_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/warmlava-engine}"
mkdir -p "$cache"
cache=$(cd "$cache" && pwd)
key=$({ get snapmaker; get orcaxr; get emsdk; get emscripten; cat "$recipe"/{orcaxr.patch,snapmaker-wasm.patch,u1-headless.patch,u1-project.patch,build.sh}; } | sha256sum | cut -c1-16)
B="$cache/$version-$key"
mkdir -p "$B" "$cache/tmp"
export TMPDIR="$cache/tmp"
echo "Building $version in $B"
for cmd in git uv make m4 makeinfo patch; do command -v "$cmd" >/dev/null; done
checkout() {
  local name=$1 repo=$2 ref=$3 dir=$4
  [[ "$ref" =~ ^[0-9a-f]{40}$ ]]
  if [[ ! -e "$dir/.git" ]]; then git init -q "$dir"; fi
  if ! git -C "$dir" cat-file -e "$ref^{commit}" 2>/dev/null; then
    local url="https://github.com/$repo.git"
    if [[ "$name" != xr && -n "${WARMLAVA_ENGINE_MIRROR:-}" && -d "$WARMLAVA_ENGINE_MIRROR/$name/.git" ]]; then url="$WARMLAVA_ENGINE_MIRROR/$name"; fi
    if [[ "$name" == xr ]]; then
      if ! git -C "$dir" remote get-url origin >/dev/null 2>&1; then git -C "$dir" remote add origin "$url"; fi
      git -C "$dir" fetch --no-tags --filter=blob:none --depth=1 origin "$ref"
    else
      git -C "$dir" fetch --no-tags --depth=1 "$url" "$ref"
    fi
  fi
  if ! git -C "$dir" rev-parse --verify -q HEAD >/dev/null; then
    if [[ "$name" == xr ]]; then git -C "$dir" sparse-checkout set wasm; fi
    git -C "$dir" -c advice.detachedHead=false checkout -q --detach "$ref"
  fi
  [[ "$(git -C "$dir" rev-parse HEAD)" == "$ref" ]]
}
apply_patchset() {
  local tree=$1 file=$2
  if ! git -C "$tree" apply --reverse --check "$file" 2>/dev/null; then
    git -C "$tree" apply --check "$file"
    git -C "$tree" apply "$file"
  fi
}
checkout orca Snapmaker/OrcaSlicer "$(get snapmaker)" "$B/orca"
checkout xr ignacio82/OrcaXR "$(get orcaxr)" "$B/xr"
grep -Fqx "#define Snapmaker_VERSION \"$version\"" "$B/orca/src/common_func/common_func.hpp"
apply_patchset "$B/orca" "$recipe/snapmaker-wasm.patch"
apply_patchset "$B/xr" "$recipe/orcaxr.patch"
apply_patchset "$B/orca" "$recipe/u1-headless.patch"
apply_patchset "$B/xr" "$recipe/u1-project.patch"
shims="$B/xr/wasm/patches/untracked/src/libslic3r"
cp -R "$shims"/{tbb,oneapi} "$B/orca/src/libslic3r/"
cp "$shims/orcaxr_wasm_stubs_snapmaker.cpp" "$B/orca/src/libslic3r/orcaxr_wasm_stubs.cpp"
sdk="$cache/sdk-$(get emscripten)-$(get emsdk)"
checkout emsdk emscripten-core/emsdk "$(get emsdk)" "$sdk"
"$sdk/emsdk" install "$(get emscripten)"
"$sdk/emsdk" activate "$(get emscripten)"
if [[ ! -d "$cache/py" ]]; then uv venv --python 3.12 "$cache/py"; fi
uv pip install --python "$cache/py/bin/python" cmake==3.31.10 ninja==1.13.2
source "$sdk/emsdk_env.sh"
export PATH="$cache/py/bin:$PATH" EMSCRIPTEN="$EMSDK/upstream/emscripten" SNAPMAKER_TREE="$B/orca" CMAKE_BUILD_PARALLEL_LEVEL=4 EMCC_CORES=4
# Keep absolute builder paths out of assertions and exception strings.
export EMCC_CFLAGS="-ffile-prefix-map=$B=/src"
cd "$B/orca"
emcmake cmake -S deps -B deps/build-wasm -G Ninja -DCMAKE_BUILD_TYPE=Release -DDESTDIR=$PWD/deps/build-wasm/destdir -DDEP_DOWNLOAD_DIR="$cache/downloads" -DFLATPAK=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5
nice -n 8 ninja -j 3 -k 0 -C deps/build-wasm dep_Boost dep_CGAL dep_GMP dep_MPFR dep_TBB dep_ZLIB dep_EXPAT dep_PNG dep_JPEG dep_FREETYPE dep_NLopt dep_Qhull dep_Cereal dep_libnoise dep_Blosc dep_OpenEXR dep_OpenVDB
emcmake cmake -S . -B build-wasm -G Ninja -DCMAKE_BUILD_TYPE=Release -DSLIC3R_GUI=OFF -DORCA_TOOLS=OFF -DSLIC3R_STATIC=ON -DSLIC3R_ENC_CHECK=OFF -DSLIC3R_SENTRY=OFF -DCMAKE_PREFIX_PATH=$PWD/deps/build-wasm/destdir/usr/local -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH -DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=BOTH -DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=BOTH -DCMAKE_POLICY_VERSION_MINIMUM=3.5 "-DCMAKE_CXX_FLAGS=-pthread -fwasm-exceptions -DORCAXR_TBB_SERIAL_ACTIVE -I$B/xr/wasm/shim-include" "-DCMAKE_C_FLAGS=-pthread -fwasm-exceptions" "-DCMAKE_CXX_FLAGS_RELEASE=-O2 -DNDEBUG"
nice -n 8 ninja -j "${WARMLAVA_JOBS:-6}" -C build-wasm libslic3r libslic3r_cgal admesh clipper glu-libtess mcut miniz_static qoi semver
cd "$B/xr/wasm"
nice -n 8 bash build_wasm_module_snapmaker.sh
mkdir -p "$cache/candidate"
cp dist/slic3r.{mjs,wasm} "$cache/candidate/"
cp "$lock" "$cache/candidate/lock.json"
echo "Candidate $version ready in $cache/candidate"
