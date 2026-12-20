"""Negative cases for the release archive gate. Never extract a tar entry."""
from importlib.util import module_from_spec, spec_from_file_location
from io import BytesIO
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

root = Path(__file__).resolve().parents[2]
spec = spec_from_file_location("verify_package", root / "scripts/verify_package.py")
gate = module_from_spec(spec)
spec.loader.exec_module(gate)


class ReleaseArchive(unittest.TestCase):
    def test_only_exact_regular_members_once(self):
        name = "LICENSE"
        raw = (root / name).read_bytes()
        item = ("package/" + name, raw, tarfile.REGTYPE)
        with TemporaryDirectory() as directory, patch.object(gate, "expected_files", return_value={name}):
            archive = Path(directory) / "test.tgz"

            def build(entries):
                with tarfile.open(archive, "w:gz") as output:
                    for path, data, kind in entries:
                        entry = tarfile.TarInfo(path)
                        entry.type, entry.size = kind, len(data)
                        output.addfile(entry, BytesIO(data))

            build([item])
            self.assertEqual(gate.verify(archive)["files"], 1)
            for entries in ([], [item, item], [item, ("package/python_service/probe.jpg", b"test", tarfile.REGTYPE)],
                            [("package/../LICENSE", raw, tarfile.REGTYPE)],
                            [(item[0], b"", tarfile.SYMTYPE)], [(item[0], b"!" + raw[1:], tarfile.REGTYPE)]):
                build(entries)
                with self.assertRaises(ValueError):
                    gate.verify(archive)
