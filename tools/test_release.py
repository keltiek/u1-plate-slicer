# SPDX-License-Identifier: AGPL-3.0-only
"""Offline tests of the public mirror boundary."""
import io
import json
import stat
import sys
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

import release


def archive(extra=None):
    """Use tracked source and checksums, leaving out all native payloads."""
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as bundle:
        for name in sorted(release.TRACKED):
            bundle.write(release.ROOT / name, name)
        if extra is not None:
            bundle.writestr(extra, b"example")
    return buffer.getvalue()


class SourceChecks(unittest.TestCase):
    def test_hash_before_unpack(self):
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            release.validate(b"wrong file", "0" * 64)

    def test_symlink(self):
        link = ZipInfo("engine/artifacts/slic3r.mjs")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        data = archive(link)
        with self.assertRaisesRegex(ValueError, "regular source files"):
            release.validate(data, release.sha(data))

    def test_extra_path(self):
        extra = ZipInfo("../other.txt")
        extra.external_attr = (stat.S_IFREG | 0o644) << 16
        data = archive(extra)
        with self.assertRaisesRegex(ValueError, "allowlist"):
            release.validate(data, release.sha(data))

    def test_missing_native_payloads(self):
        data = archive()
        with self.assertRaisesRegex(ValueError, "allowlist"):
            release.validate(data, release.sha(data))

    def test_both_engine_ids_are_required(self):
        pair = {"release": "a" * 64, "standardRelease": "b" * 64}
        release.verify_engines(pair, pair)
        for key in pair:
            with self.assertRaisesRegex(ValueError, key):
                release.verify_engines({**pair, key: "c" * 64}, pair)
            with self.assertRaisesRegex(ValueError, key):
                release.verify_engines({k: v for k, v in pair.items() if k != key}, pair)

    def test_separate_modules_and_workers(self):
        files = {path: b"module" for path in release.BINARY}
        for name in ("worker.js", "worker-217.js", "version.js", "version-242.js", "profile.3mf"):
            files["engine/standalone/" + name] = b"fixture"
        current = release.engine_id(files, "artifacts", "worker.js")
        standard = release.engine_id(files, "compatibility", "worker-217.js")
        self.assertEqual(current, standard)
        for file in ["engine/artifacts-217/slic3r.wasm", "engine/standalone/worker-217.js"]:
            changed = {**files, file: b"changed"}
            self.assertEqual(release.engine_id(changed, "artifacts", "worker.js"), current)
            self.assertNotEqual(release.engine_id(changed, "compatibility", "worker-217.js"), standard)

    def test_previous_u1_engine_has_its_own_worker_and_binary(self):
        files = {path: b"module" for path in release.BINARY | release.TRACKED}
        previous = release.engine_id(files, "u1Compatibility", "worker-218.js")
        for path in ("engine/artifacts-218/slic3r.wasm", "engine/standalone/worker-218.js"):
            changed = {**files, path: b"changed"}
            self.assertNotEqual(release.engine_id(changed, "u1Compatibility", "worker-218.js"), previous)
            self.assertEqual(release.engine_id(changed, "artifacts", "worker.js"), previous)
            self.assertEqual(release.engine_id(changed, "compatibility", "worker-217.js"), previous)

    def test_older_workers_share_the_frozen_version_only(self):
        files = {path: b"module" for path in release.BINARY | release.TRACKED}
        initial = release.engine_id(files, "artifacts", "worker.js")
        files["engine/standalone/version.js"] = b"new"
        self.assertNotEqual(release.engine_id(files, "artifacts", "worker.js"), initial)
        for module, name in (("compatibility", "worker-214.js"), ("compatibility", "worker-217.js"),
                             ("u1Compatibility", "worker-218.js")):
            self.assertEqual(release.engine_id(files, module, name), initial)
            changed = {**files, "engine/standalone/version-242.js": b"new"}
            self.assertNotEqual(release.engine_id(changed, module, name), initial)

    def test_stage_rejects_archive_override(self):
        with patch.object(sys, "argv", ["release.py", "stage", "--archive", "other.zip"]), \
                patch.object(sys, "stderr", io.StringIO()), self.assertRaises(SystemExit) as failure:
            release.main()
        self.assertEqual(failure.exception.code, 2)

    def test_stage_rejects_wrong_deployment(self):
        manifest = {"sha256": "0" * 64, "files": ["source.zip.001"]}
        with patch.object(sys, "argv", ["release.py", "stage"]), \
                patch.object(release, "fetch", return_value=json.dumps(manifest)) as get, \
                patch.object(release, "write") as write:
            with self.assertRaisesRegex(ValueError, "Live archive differs"):
                release.main()
            get.assert_called_once_with(release.APP + "source.json", 16384)
            write.assert_not_called()

    def test_stage_rejects_mirror_drift_before_repack(self):
        files = {path: (release.ROOT / path).read_bytes() for path in release.TRACKED}
        files["engine/package.mjs"] += b"// changed"
        pin = json.loads((release.ROOT / release.PIN).read_bytes())
        with patch.object(sys, "argv", ["release.py", "stage"]), \
                patch.object(release, "live_source", return_value=b"test"), \
                patch.object(release, "validate", return_value=(files, pin)), \
                patch.object(release, "fetch", return_value=json.dumps(pin)), \
                patch.object(release, "check") as repack, patch.object(release, "write") as write:
            with self.assertRaisesRegex(ValueError, "Source differs at engine/package"):
                release.main()
            repack.assert_not_called()
            write.assert_not_called()

    def test_unexpected_part_not_requested(self):
        manifest = {"sha256": "1" * 64, "files": ["source.zip.001", "../extra"]}
        with patch.object(release, "fetch", return_value=json.dumps(manifest)) as get:
            with self.assertRaisesRegex(ValueError, "part names"):
                release.live_source(manifest["sha256"])
            get.assert_called_once()


if __name__ == "__main__":
    unittest.main()
