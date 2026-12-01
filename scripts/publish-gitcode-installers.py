"""Mirror official macOS installers to GitCode and update the download feed."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import URLError

from gitcode_release import REPOSITORY, ReleaseError, checkout_feed, publish_assets, push_feed


ROOT = Path(__file__).resolve().parents[1]
FEED_REF = "refs/heads/installers-production"
FEED_NAME = "installers.json"


def synchronize(repository, token):
    if not REPOSITORY.fullmatch(repository) or not token:
        raise ReleaseError("Configure GITCODE_RELEASE_REPOSITORY and GITCODE_TOKEN.")
    with tempfile.TemporaryDirectory(prefix="launchone-installers-") as temporary:
        directory = Path(temporary)
        checkout = directory / "checkout"
        checkout.mkdir()
        env = checkout_feed(checkout, repository, token, FEED_REF)
        feed = checkout / FEED_NAME
        previous = json.loads(feed.read_text()) if feed.is_file() else {"packages": {}}
        snapshot = directory / FEED_NAME
        snapshot.write_text(json.dumps(previous))
        subprocess.run(["node", ROOT / "scripts/prepare-gitcode-installers.mjs", directory, snapshot], check=True)
        candidates = json.loads((directory / "candidates.json").read_text())
        packages = dict(previous["packages"])
        failed = candidates["failed"]
        for candidate in candidates["packages"]:
            app, name, sha256, size = (candidate[key] for key in ("app", "name", "sha256", "size"))
            keys = [f"{app}-macos-{arch}" for arch in candidate["targets"]]
            # The release tag is tied to the original bytes. Retrying the same
            # content reuses the attachment and downloads it for verification.
            tag = f"mirror-{app}-{sha256}"
            record = next((value for value in packages.values() if value["app"] == app and value["sha256"] == sha256), None)
            if record:
                url = record["url"]
            else:
                try:
                    base = publish_assets(
                        checkout, env, repository, token, tag, f"{app} official macOS installer",
                        [(directory / name, size, sha256)], download_hosts={"gitcode.com", "file-cdn.gitcode.com"},
                        prerelease=True,
                    )
                    url = f"{base}/{name}"
                except (ReleaseError, OSError, URLError, subprocess.SubprocessError) as error:
                    print(f"{name}: GitCode publication failed ({type(error).__name__}).", file=sys.stderr)
                    failed.append(name)
                    continue
            for arch, key in zip(candidate["targets"], keys):
                packages[key] = {
                    "app": app, "platform": "macos", "arch": arch, "format": "dmg",
                    "size": size, "sha256": sha256, "url": url,
                    "sourceUrl": candidate["sourceUrl"], "etag": candidate.get("etag"),
                    "lastModified": candidate.get("lastModified"),
                }
        if packages != previous["packages"]:
            feed.write_text(json.dumps({"packages": packages}, indent=2, sort_keys=True) + "\n")
            push_feed(checkout, env, repository, FEED_REF, FEED_NAME, "Refresh official installer mirror")
        if failed:
            raise ReleaseError(f"Could not refresh {', '.join(failed)}. Existing entries were kept.")
        print("GitCode installer mirror is current.", flush=True)


if __name__ == "__main__":
    try:
        synchronize(os.getenv("GITCODE_RELEASE_REPOSITORY", ""), os.getenv("GITCODE_TOKEN", ""))
    except ReleaseError as error:
        sys.exit(str(error))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(f"GitCode installer synchronization failed ({type(error).__name__}).")
