#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Maintain the standalone source mirror and verify matching release archives."""
import argparse
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
APP = "https://slicer.warmlava.com/v1/"
RELEASES = "https://github.com/keltiek/u1-plate-slicer/releases/download/"
NAME = "U1-Plate-Slicer-source.zip"
LIMIT = 160 * 1024 * 1024
PIN = "source-pin.json"
TRACKED = {"BUILD-STANDALONE.md", "native/SHA256SUMS"} | {
    "engine/" + name for name in (
        "AGPL-3.0.txt NOTICE engine-notices.txt lock.json BUILD-SOURCES.py "
        "package-source.mjs package.mjs rebuild-standalone.sh build.sh "
        "orcaxr.patch snapmaker-wasm.patch snapmaker-242.patch u1-headless.patch u1-project.patch BUILD-STANDALONE.md"
    ).split()
} | {
    "engine/standalone/" + name for name in (
        "EXCHANGE.md exchange.html exchange.js index.html index.js style.css icon.svg "
        "icon128.png worker.js worker-214.js worker-217.js worker-218.js version.js version-242.js profile.3mf sw.js boot.js _headers _redirects"
    ).split()
}
MODULES = {"artifacts": "engine/artifacts/", "compatibility": "engine/artifacts-217/",
           "u1Compatibility": "engine/artifacts-218/"}
BINARY = {folder + file for folder in MODULES.values() for file in ("slic3r.mjs", "slic3r.wasm")}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fetch(url, limit):
    request = urllib.request.Request(url, headers={
        "User-Agent": "U1-Plate-Slicer/1.0 (+https://github.com/keltiek/u1-plate-slicer)"
    })
    with urllib.request.urlopen(request, timeout=90) as response:
        require(response.url.startswith("https://"), "Insecure redirect")
        data = response.read(limit + 1)
    require(len(data) <= limit, "Unexpected download size")
    return data


def live_source(expected):
    manifest = json.loads(fetch(APP + "source.json", 16384))
    require(manifest["sha256"] == expected, "Live archive differs from supplied SHA-256")
    parts = manifest["files"]
    require(1 <= len(parts) <= 8 and
            parts == [f"source.zip.{n:03}" for n in range(1, len(parts) + 1)],
            "Unexpected archive part names")
    return b"".join(fetch(APP + part, 20 * 1024 * 1024) for part in parts)


def validate(data, expected):
    require(len(data) <= LIMIT and sha(data) == expected, "Source archive SHA-256 mismatch")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)), "Duplicate archive member")
        require(sum(f.file_size for f in archive.infolist()) <= LIMIT, "Archive too large")
        for f in archive.infolist():
            require(f.orig_filename == f.filename and stat.S_ISREG(f.external_attr >> 16),
                    "Expected regular source files only")
        hashes = {}
        for row in archive.read("native/SHA256SUMS").decode().splitlines():
            match = re.fullmatch(r"([0-9a-f]{64})  ((?:sources|sources-242|emscripten)\.tar\.xz|"
                                 r"downloads/[A-Za-z0-9]+/[A-Za-z0-9][A-Za-z0-9._-]*)", row)
            require(match, "Unknown native archive path")
            digest, path = match.groups()
            require("native/" + path not in hashes, "Repeated archive path")
            hashes["native/" + path] = digest
        required = {"native/sources.tar.xz", "native/sources-242.tar.xz", "native/emscripten.tar.xz"}
        require(len(hashes) == 19 and required <= hashes.keys(),
                "Review native dependency changes")
        require(set(names) == TRACKED | BINARY | hashes.keys(), "Review source file allowlist")
        files = {path: archive.read(path) for path in names}
    lock = json.loads(files["engine/lock.json"])
    require(re.fullmatch(r"\d+\.\d+\.\d+", lock["version"]), "Invalid Orca version")
    require(lock["previousVersion"] == "2.4.2" and
            hashes["native/sources-242.tar.xz"] == lock["previousSources"],
            "Previous engine sources differ from the lock")
    for key, folder in MODULES.items():
        require(set(lock[key]) == {"slic3r.mjs", "slic3r.wasm"}, "Unexpected binaries")
        hashes.update({folder + k: v for k, v in lock[key].items()})
    hashes["engine/standalone/profile.3mf"] = lock["profile"]
    for path, digest in hashes.items():
        require(sha(files[path]) == digest, f"Bad input digest for {path}")
    require(files["BUILD-STANDALONE.md"] == files["engine/BUILD-STANDALONE.md"],
            "Mismatched build instructions")
    pin = {"version": lock["version"],
           "release": engine_id(files, "artifacts", "worker.js"),
           "standardRelease": engine_id(files, "compatibility", "worker-217.js"),
           "legacyRelease": engine_id(files, "compatibility", "worker-214.js"),
           "previousU1Release": engine_id(files, "u1Compatibility", "worker-218.js"),
           "sha256": expected, "tag": "v" + lock["version"] + "-u1." + expected[:12]}
    return files, pin


def engine_id(files, module, worker):
    """The exchange identifies each engine by its original logical filenames."""
    folder = MODULES[module]
    version = "version.js" if module == "artifacts" else "version-242.js"
    resources = {"version.js": "engine/standalone/" + version,
                 "worker.js": "engine/standalone/" + worker,
                 "slic3r.mjs": folder + "slic3r.mjs",
                 "slic3r.wasm": folder + "slic3r.wasm",
                 "profile.3mf": "engine/standalone/profile.3mf"}
    inner = "".join(sha(files[path]) + "  " + name + "\n" for name, path in resources.items())
    return sha(inner.encode())


def verify_engines(actual, expected):
    for key in ("release", "standardRelease"):
        require(actual.get(key) == expected[key], "Unexpected engine identifier for " + key)


def destination(name):
    target = ROOT / name
    require(target.resolve() == target and not target.is_symlink(), "Refusing link at " + name)
    return target


def write(name, data):
    target = destination(name)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    target.chmod(0o755 if name.endswith(".sh") else 0o644)


def check(files, metadata):
    """Use a scratch directory. Never run code from a new sync automatically."""
    env = os.environ.copy()
    env.pop("WARMLAVA_ENGINE_DIR", None)
    scratch = destination("output")
    scratch.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix="slicer-check-", dir=scratch) as tmp:
        base = Path(tmp)
        for name, blob in files.items():
            output = base / name
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(blob)
        subprocess.run(["node", "engine/package.mjs"], cwd=base, env=env, check=True)
        generated = base / "output/slicer"
        actual = json.loads((generated / "web/v1/release.json").read_bytes())
        verify_engines(actual, metadata)
        for key, binary, worker in [
            ("artifacts", "slic3r-u1-" + metadata["version"] + ".wasm", "worker-" + metadata["version"] + ".js"),
            ("u1Compatibility", "slic3r-u1.wasm", "worker.js"),
            ("compatibility", "slic3r.wasm", "worker-217.js"),
        ]:
            require((generated / "web/v1" / binary).read_bytes() == files[MODULES[key] + "slic3r.wasm"],
                    "Wrong deployed module for " + worker)
        exchange = (generated / "web/v1/exchange.js").read_text()
        for key in ("release", "previousU1Release", "standardRelease", "legacyRelease"):
            require(metadata[key] in exchange, "Missing worker identity for " + key)
        for line in (generated / "SHA256SUMS").read_text().splitlines():
            digest, name = line.split("  ", 1)
            path = generated / name
            require(path.resolve().is_relative_to(generated), "Unexpected output path")
            require(sha(path.read_bytes()) == digest, "Bad output digest for " + name)
        require(sha((generated / "source.zip").read_bytes()) == metadata["sha256"],
                "Source ZIP differs. Check source bytes and Python zlib version.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["sync", "verify", "restore", "check", "stage"])
    parser.add_argument("--archive", type=Path, help="Local full source ZIP for offline use")
    parser.add_argument("--sha256", help="Reviewed source archive hash required for sync")
    args = parser.parse_args()
    sync = args.action == "sync"
    stage = args.action == "stage"
    if stage and args.archive:
        parser.error("Stage requires the live public source.")
    if sync != bool(args.sha256):
        parser.error("Pass --sha256 only with sync, which requires a reviewed hash.")
    if sync:
        project = subprocess.check_output(["git", "rev-parse", "--show-toplevel"], cwd=ROOT, text=True)
        require(Path(project.strip()).resolve() == ROOT, "Run sync in the public repository root")
        status = subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT)
        require(not status, "Run sync in a clean clone")
        expected = args.sha256
    else:
        pin = json.loads(destination(PIN).read_bytes())
        expected = pin["sha256"]
    require(re.fullmatch(r"[a-f0-9]{64}", expected), "Expected lowercase SHA-256")
    if args.archive:
        require(args.archive.stat().st_size <= LIMIT, "Archive too large")
        data = args.archive.read_bytes()
    elif sync or stage:
        data = live_source(expected)
    else:
        require(re.fullmatch(r"v\d+\.\d+\.\d+-u1\.[a-f0-9]{12}", pin["tag"]), "Invalid tag")
        data = fetch(RELEASES + pin["tag"] + "/" + NAME, LIMIT)
    files, metadata = validate(data, expected)
    if (sync or stage) and not args.archive:
        verify_engines(json.loads(fetch(APP + "release.json", 1024)), metadata)
    tracked = {name: files[name] for name in TRACKED}
    tracked["LICENSE"] = files["engine/AGPL-3.0.txt"]
    tracked[PIN] = (json.dumps(metadata, indent=2) + "\n").encode()
    if sync:
        for name, blob in tracked.items():
            write(name, blob)
    else:
        for name, blob in tracked.items():
            require(destination(name).read_bytes() == blob, "Source differs at " + name)
    if args.action == "check" or stage:
        check(files, metadata)
    if sync or stage:
        write("dist/" + NAME, data)
        write("dist/SHA256SUMS", (expected + "  " + NAME + "\n").encode())
    if args.action == "restore":
        inputs = files.keys() - TRACKED
        for name in inputs:
            path = destination(name)
            require(not path.exists() or path.read_bytes() == files[name],
                    f"Move aside the existing file at {name} before restoring")
        for name in inputs:
            if not destination(name).exists():
                write(name, files[name])
    print(f"{args.action} OK · {metadata['tag']} · SHA-256 {expected}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        sys.exit(f"Release check failed: {error}")
