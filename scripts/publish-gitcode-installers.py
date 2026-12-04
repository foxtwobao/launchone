"""Publish official desktop installers to GitCode on manual workflow dispatch."""

import json
import hashlib
import os
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.error import URLError

from gitcode_release import REPOSITORY, ReleaseError, checkout_feed, publication_error, publish_assets, push_feed


ROOT = Path(__file__).resolve().parents[1]
FEED_REF = "refs/heads/installers-production"
FEED_NAME = "installers.json"

def publish_windows(directory, checkout, env, repository, token, candidates, previous):
    downloads = dict(previous)
    failed = list(candidates["failed"])
    for candidate in candidates["packages"]:
        app, arch, sha256 = (candidate[key] for key in ("app", "arch", "sha256"))
        license = candidate.get("license")
        tag = f"mirror-{app}-windows-{arch}-{sha256}"
        if license:
            # Bind both artifacts without putting two full hashes in the release tag.
            digest = hashlib.sha256(f"{sha256}:{license['sha256']}".encode("ascii")).hexdigest()
            tag = f"mirror-{app}-windows-{arch}-{digest}"
        key = f"{app}-windows-{arch}"
        artifacts = [(directory / item["name"], item["size"], item["sha256"])
                     for item in [candidate] + ([license] if license else [])]
        try:
            if app == "codex":
                if not license or ET.parse(directory / license["name"]).getroot().tag.split("}")[-1] != "License":
                    raise ReleaseError("Codex requires a valid offline license.")
            base = publish_assets(
                checkout, env, repository, token, tag, f"{app} official Windows {arch} download",
                artifacts, download_hosts={"gitcode.com", "file-cdn.gitcode.com"}, prerelease=True,
            )
            def file_record(item):
                return {"url": f"{base}/{item['name']}", "size": item["size"], "sha256": item["sha256"]}
            downloads[key] = {
                "app": app, "platform": "windows", "arch": arch, "package": file_record(candidate),
                **({"license": file_record(license)} if license else {}),
            }
        except (ReleaseError, OSError, URLError, ET.ParseError, subprocess.SubprocessError) as error:
            print(f"{key}: GitCode publication failed: {publication_error(error)}", file=sys.stderr)
            failed.append(key)
    return downloads, failed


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
                    print(f"{name}: GitCode publication failed: {publication_error(error)}", file=sys.stderr)
                    failed.append(name)
                    continue
            for arch, key in zip(candidate["targets"], keys):
                packages[key] = {
                    "app": app, "platform": "macos", "arch": arch, "format": "dmg",
                    "size": size, "sha256": sha256, "url": url,
                    "sourceUrl": candidate["sourceUrl"], "etag": candidate.get("etag"),
                    "lastModified": candidate.get("lastModified"),
                }
        windows, windows_failed = publish_windows(
            directory, checkout, env, repository, token, candidates["windows"], previous.get("windowsDownloads", {}))
        failed.extend(windows_failed)
        if packages != previous["packages"] or windows != previous.get("windowsDownloads", {}):
            feed.write_text(json.dumps({"packages": packages, "windowsDownloads": windows}, indent=2, sort_keys=True) + "\n")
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
