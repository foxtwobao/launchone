import importlib.util
import io
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("publisher", Path(__file__).with_name("publish-gitcode-installers.py"))
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


class WindowsPublicationTests(unittest.TestCase):
    def test_publication_failure_logs_safe_http_detail_and_keeps_previous_entry(self):
        candidate = {"app": "claude-desktop", "arch": "x86_64", "name": "Claude-x86_64.msix",
                     "size": 100, "sha256": "a" * 64}
        previous = {"claude-desktop-windows-x86_64": {"old": True}}
        for error, expected in [
            (publisher.ReleaseError("Upload of Claude-x86_64.msix failed (HTTP 413)."), "HTTP 413"),
            (publisher.URLError("https://upload.example/?secret=private-token"), "URLError"),
        ]:
            with self.subTest(error=type(error).__name__), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                output = io.StringIO()
                with patch.object(publisher, "publish_assets", side_effect=error), patch("sys.stderr", output):
                    result, failed = publisher.publish_windows(
                        root, root, {}, "example/releases", "test-only",
                        {"packages": [candidate], "failed": []}, previous)
                self.assertEqual(result, previous)
                self.assertEqual(failed, ["claude-desktop-windows-x86_64"])
                self.assertIn(expected, output.getvalue())
                self.assertNotIn("private-token", output.getvalue())

    def test_feed_switch_requires_package_and_license_anonymous_verification(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "ChatGPT-License.xml").write_text("<License>offline</License>")
            artifact = {"name": "ChatGPT-x64.msix", "size": 100, "sha256": "a" * 64}
            candidate = {"app": "codex", "arch": "x86_64", **artifact,
                         "license": {"name": "ChatGPT-License.xml", "size": 26, "sha256": "b" * 64}}
            previous = {"codex-windows-x86_64": {"old": True}}
            with patch.object(publisher, "publish_assets", side_effect=publisher.ReleaseError("download failed")):
                result, failed = publisher.publish_windows(
                    root, root, {}, "example/releases", "test-only", {"packages": [candidate], "failed": []}, previous)
                self.assertEqual(result, previous)
                self.assertEqual(failed, ["codex-windows-x86_64"])
            with patch.object(publisher, "publish_assets", return_value="https://gitcode.com/test/release") as publish:
                result, failed = publisher.publish_windows(
                    root, root, {}, "example/releases", "test-only", {"packages": [candidate], "failed": []}, {})
                self.assertEqual(failed, [])
                self.assertEqual(len(publish.call_args.args[6]), 2)
                expected = hashlib.sha256(('a' * 64 + ':' + 'b' * 64).encode()).hexdigest()
                self.assertEqual(publish.call_args.args[4], f"mirror-codex-windows-x86_64-{expected}")
                self.assertLess(len(publish.call_args.args[4]), 100)
                self.assertTrue(result["codex-windows-x86_64"]["license"]["url"].endswith("ChatGPT-License.xml"))
            (root / "ChatGPT-License.xml").write_text("<License>broken")
            with patch.object(publisher, "publish_assets") as publish:
                result, failed = publisher.publish_windows(
                    root, root, {}, "example/releases", "test-only", {"packages": [candidate], "failed": []}, previous)
                publish.assert_not_called()
                self.assertEqual(result, previous)
                self.assertEqual(len(failed), 1)


if __name__ == "__main__":
    unittest.main()
