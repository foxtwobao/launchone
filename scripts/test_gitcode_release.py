import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import gitcode_release as release


class UploadDiagnosticsTests(unittest.TestCase):
    def test_upload_url_failure_identifies_stage_without_exposing_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            artifact = (Path(temporary) / "ChatGPT-x64.msix", 735827743, "a" * 64)
            output = io.StringIO()
            error = HTTPError("https://api.gitcode.com/?access_token=private-token", 400,
                              "Bad Request", {}, None)
            with patch.object(release, "request", side_effect=error), patch("sys.stdout", output):
                with self.assertRaises(release.ReleaseError) as caught:
                    release.upload("example/releases", "private-token", "test-tag", artifact)
            self.assertIn("upload_url", str(caught.exception))
            self.assertIn("HTTP 400", str(caught.exception))
            self.assertNotIn("private-token", str(caught.exception))
            self.assertIn("735827743 bytes", output.getvalue())


if __name__ == "__main__":
    unittest.main()
