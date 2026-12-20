import hashlib
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import local_grounder as runner  # noqa: E402


def pin(value):
    return len(value), hashlib.sha256(value).hexdigest()


def response(value, status=200, content_range=None):
    body = io.BytesIO(value)
    body.status = status
    body.url = "https://example.invalid/file"
    body.headers = {"Content-Range": content_range}
    return body


class TestLocalGrounder(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_full_download_resume_and_tamper(self):
        dest = self.root / runner.MODEL
        with patch.object(runner, "urlopen", return_value=response(b"public")):
            runner.fetch(dest, pin(b"public"))
        self.assertEqual(dest.read_bytes(), b"public")
        with self.assertRaises(ValueError):
            runner.verify(dest, pin(b"PUBLIC"))
        dest = self.root / runner.PROJECTOR
        dest.with_suffix(".gguf.partial").write_bytes(b"pub")
        with patch.object(runner, "urlopen", return_value=response(b"lic", 206, "bytes 3-5/6")) as read:
            runner.fetch(dest, pin(b"public"))
            self.assertEqual(read.call_args.args[0].headers["Range"], "bytes=3-5")
        self.assertEqual(dest.read_bytes(), b"public")

    def test_invalid_response_never_promoted(self):
        dest = self.root / runner.MODEL
        for r in [response(b"too long"), response(b"123", 206, "bytes 2-4/5"), response(b"bad")]:
            with self.subTest(status=r.status), patch.object(runner, "urlopen", return_value=r):
                with self.assertRaises(ValueError):
                    runner.fetch(dest, pin(b"abc"))
                self.assertFalse(dest.exists())

    def test_runtime_must_match_zip_including_side_libraries(self):
        archive = self.root / runner.ARCHIVE
        with ZipFile(archive, "w") as z:
            z.writestr("llama-server.exe", b"server")
            z.writestr("ggml.dll", b"original")
        with patch.object(runner, "PINS", {runner.ARCHIVE: pin(archive.read_bytes())}), \
                patch.object(runner, "urlopen", side_effect=AssertionError):
            exe = runner.prepare(self.root, install=True)
            self.assertEqual(runner.prepare(self.root), exe)
            (exe.parent / "ggml.dll").write_bytes(b"modified")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                runner.prepare(self.root)
            (exe.parent / "extra.dll").write_bytes(b"extra")
            with self.assertRaisesRegex(ValueError, "contents"):
                runner.prepare(self.root)

    def test_path_escape_rejected(self):
        archive = self.root / runner.ARCHIVE
        with ZipFile(archive, "w") as z:
            z.writestr("llama-server.exe", b"server")
            z.writestr("../nope", b"outside")
        with patch.object(runner, "PINS", {runner.ARCHIVE: pin(archive.read_bytes())}):
            with self.assertRaisesRegex(ValueError, "layout"):
                runner.prepare(self.root, install=True)
            self.assertFalse((self.root / "nope").exists())

    def test_loopback_only_and_key_absent_from_arguments(self):
        key = "a" * 64
        exe = self.root / "test.exe"
        with patch.dict(os.environ, {"DSH_LOCAL_GROUNDING_KEY": "", "LLAMA_ARG_HOST": "0.0.0.0"}), \
                patch.object(runner.subprocess, "call", return_value=0) as start:
            with self.assertRaises(ValueError):
                runner.serve(self.root, exe, 18941, "Vulkan0")
            os.environ["DSH_LOCAL_GROUNDING_KEY"] = key
            for port, device in [(80, "Vulkan0"), (70000, "Vulkan0"), (18941, "Vulkan0 --host")]:
                with self.assertRaises(ValueError):
                    runner.serve(self.root, exe, port, device)
            start.assert_not_called()
            self.assertEqual(runner.serve(self.root, exe, 18941, "Vulkan0"), 0)
            argv = start.call_args.args[0]
            self.assertNotIn(key, " ".join(argv))
            self.assertEqual(argv[argv.index("--host") + 1], "127.0.0.1")
            self.assertIn("--offline", argv)
            env = start.call_args.kwargs["env"]
            self.assertEqual(env["LLAMA_API_KEY"], key)
            self.assertNotIn("LLAMA_ARG_HOST", env)
            self.assertNotIn("DSH_LOCAL_GROUNDING_KEY", env)
