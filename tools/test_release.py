# SPDX-License-Identifier: AGPL-3.0-only
"""Offline tests of the public mirror boundary."""
import io
import json
import stat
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

    def test_unexpected_part_not_requested(self):
        manifest = {"sha256": "1" * 64, "files": ["source.zip.001", "../extra"]}
        with patch.object(release, "fetch", return_value=json.dumps(manifest)) as get:
            with self.assertRaisesRegex(ValueError, "part names"):
                release.live_source(manifest["sha256"])
            get.assert_called_once()


if __name__ == "__main__":
    unittest.main()
