"""Publish the production desktop installers and switch the GitCode update feed."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.error import URLError

from gitcode_release import (
    REPOSITORY, ReleaseError, checkout_feed, publish_assets, push_feed, verify_bytes,
)


ROOT = Path(__file__).resolve().parents[1]
FEED_REF = "refs/heads/updates-production"
VERSION = re.compile(r"(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})")
CHECKSUM = re.compile(r"([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9._-]*)")


def version_parts(version):
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ReleaseError("Invalid desktop release version.")
    return tuple(map(int, version.split(".")))


def read_artifacts(directory, suffixes):
    rows = [CHECKSUM.fullmatch(row) for row in (directory / "SHA256SUMS.txt").read_text().splitlines()]
    if any(row is None for row in rows):
        raise ReleaseError(f"Invalid checksums for {directory.name}.")
    checksums = {row[2]: row[1] for row in rows}
    if len(checksums) != len(rows):
        raise ReleaseError(f"Duplicate filenames for {directory.name}.")
    artifacts = []
    for suffix in suffixes:
        names = [name for name in checksums if name.endswith(suffix)]
        if len(names) != 1 or not (directory / names[0]).is_file():
            raise ReleaseError(f"Expected one {suffix} file for {directory.name}.")
        path = directory / names[0]
        size = path.stat().st_size
        if not size:
            raise ReleaseError(f"Empty file: {path.name}.")
        with path.open("rb") as stream:
            verify_bytes(stream, size, checksums[path.name], path.name)
        artifacts.append((path, size, checksums[path.name]))
    return artifacts


def download_entry(base_url, artifact):
    path, size, sha256 = artifact
    return {"url": f"{base_url}/{path.name}", "size": size, "sha256": sha256}


def publish(repository, token, artifacts_dir, verifier):
    if not REPOSITORY.fullmatch(repository) or not token:
        raise ReleaseError("Configure GITCODE_RELEASE_REPOSITORY and GITCODE_TOKEN.")
    version = json.loads((ROOT / "package.json").read_text())["version"]
    parsed_version = version_parts(version)
    tag = f"v{version}"
    url = f"https://gitcode.com/{repository}/releases/download/{tag}"
    mac = read_artifacts(artifacts_dir / "macos", (".dmg", ".app.tar.gz", ".app.tar.gz.sig"))
    windows = read_artifacts(artifacts_dir / "windows", (".exe", ".exe.sig"))
    mac_package, mac_signature = mac[1][0], mac[2][0]
    win_package, win_signature = windows[0][0], windows[1][0]
    if mac_signature.name != f"{mac_package.name}.sig" or win_signature.name != f"{win_package.name}.sig":
        raise ReleaseError("Updater signature filenames do not match their packages.")

    with tempfile.TemporaryDirectory(prefix="launchone-release-") as temp:
        directory = Path(temp)
        public_key = directory / "public-key.json"
        public_key.write_text(json.dumps({"LAUNCHONE_UPDATE_PUBLIC_KEY": os.environ["LAUNCHONE_UPDATE_PUBLIC_KEY"]}))
        for package, signature in ((mac_package, mac_signature), (win_package, win_signature)):
            subprocess.run([verifier, public_key, package, signature, version], check=True)

        env = checkout_feed(directory, repository, token, FEED_REF)
        output = directory / "latest.json"
        previous = json.loads(output.read_text()) if output.is_file() else None
        if previous is not None and version_parts(previous["version"]) > parsed_version:
            raise ReleaseError("The production update feed already has a higher version.")
        subprocess.run(["node", ROOT / "scripts/create-update-manifest.mjs"], check=True, env={
            **os.environ,
            "LAUNCHONE_UPDATE_MANIFEST_OUTPUT": str(output),
            "LAUNCHONE_UPDATE_MACOS_URL": f"{url}/{mac_package.name}",
            "LAUNCHONE_UPDATE_MACOS_SIGNATURE_FILE": str(mac_signature),
            "LAUNCHONE_UPDATE_WINDOWS_URL": f"{url}/{win_package.name}",
            "LAUNCHONE_UPDATE_WINDOWS_SIGNATURE_FILE": str(win_signature),
        })
        manifest = json.loads(output.read_text())
        downloads = {
            "macos-universal": download_entry(url, mac[0]),
            "windows-x86_64": download_entry(url, windows[0]),
        }
        manifest["downloads"] = downloads
        same_version = previous is not None and previous["version"] == version
        if same_version:
            if previous["platforms"] != manifest["platforms"]:
                raise ReleaseError("This version already has different signed update packages. Increase the version.")
            published_downloads = previous.get("downloads", {})
            if not isinstance(published_downloads, dict) or any(
                downloads.get(platform) != entry for platform, entry in published_downloads.items()
            ):
                raise ReleaseError("This version already has different installer metadata. Increase the version.")
            manifest = {**previous, "downloads": downloads}

        checksums = directory / "SHA256SUMS.txt"
        checksums.write_text("".join(f"{digest}  {path.name}\n" for path, _, digest in mac + windows))
        checksums_asset = (checksums, checksums.stat().st_size, hashlib.sha256(checksums.read_bytes()).hexdigest())
        publish_assets(directory, env, repository, token, tag, f"LaunchOne {version}",
                       [*mac, *windows, checksums_asset])

        if manifest != previous:
            output.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
            push_feed(directory, env, repository, FEED_REF, output.name, f"Publish LaunchOne {version}")
        print(f"GitCode production update is ready: {version}.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifacts_dir", type=Path)
    parser.add_argument("verifier", type=Path)
    args = parser.parse_args()
    try:
        publish(os.getenv("GITCODE_RELEASE_REPOSITORY", ""), os.getenv("GITCODE_TOKEN", ""),
                args.artifacts_dir.resolve(), args.verifier.resolve())
    except ReleaseError as error:
        sys.exit(str(error))
    except (OSError, URLError, ValueError, KeyError, subprocess.SubprocessError) as error:
        # Avoid printing exceptions that could contain credential-bearing URLs.
        sys.exit(f"GitCode update publication failed ({type(error).__name__}).")
