"""GitCode Release uploads and verified pushes from GitHub Actions."""

import base64
import hashlib
import json
import os
import re
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

IDENTITY = "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>"
REPOSITORY = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*")

class ReleaseError(RuntimeError):
    pass


def publication_error(error):
    # Only our own errors contain safe details; network errors may embed signed URLs.
    return str(error) if isinstance(error, ReleaseError) else type(error).__name__


class SecureRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if req.get_method() == "GET" and req.host != "api.gitcode.com" and urlsplit(newurl).scheme == "https":
            return super().redirect_request(req, fp, code, msg, headers, newurl)
        return None


def request(url, *, method="GET", data=None, headers=None):
    return build_opener(SecureRedirect()).open(Request(url, data=data, headers=headers or {}, method=method), timeout=60)


def verify_bytes(stream, size, checksum, name):
    digest = hashlib.sha256()
    total = 0
    while chunk := stream.read(1024 * 1024):
        total += len(chunk)
        if total > size:
            break
        digest.update(chunk)
    if total != size or digest.hexdigest() != checksum:
        raise ReleaseError(f"Size or SHA-256 mismatch for {name}.")


def git(directory, env, *args):
    result = subprocess.run(
        ["git", "-c", "user.useConfigOnly=true", "-c", "credential.helper=", *args],
        cwd=directory, env=env, capture_output=True, text=True, timeout=90,
    )
    if result.returncode:
        raise ReleaseError(f"GitCode git {args[0]} failed (exit {result.returncode}).")
    return result.stdout.strip()


def git_environment(repository, token):
    username = repository.split("/")[0]
    credential = base64.b64encode(f"{username}:{token}".encode()).decode()
    name, email = IDENTITY.split(" <")
    return {
        **os.environ,
        "GIT_AUTHOR_NAME": name,
        "GIT_AUTHOR_EMAIL": email[:-1],
        "GIT_COMMITTER_NAME": name,
        "GIT_COMMITTER_EMAIL": email[:-1],
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_CONFIG_COUNT": "2",
        "GIT_CONFIG_KEY_0": "http.https://gitcode.com/.extraHeader",
        "GIT_CONFIG_VALUE_0": f"Authorization: Basic {credential}",
        "GIT_CONFIG_KEY_1": "http.followRedirects",
        "GIT_CONFIG_VALUE_1": "false",
    }


def release_api(repository, token, path="", *, payload=None, query=None, missing_ok=False):
    params = urlencode({**(query or {}), "access_token": token})
    url = f"https://api.gitcode.com/api/v5/repos/{repository}/releases{path}?{params}"
    method = "POST" if payload is not None else "GET"
    try:
        with request(url, method=method, data=json.dumps(payload).encode() if payload is not None else None,
                     headers={"Content-Type": "application/json"}) as response:
            return json.load(response)
    except HTTPError as error:
        if error.code == 404 and missing_ok:
            return None
        operation = path.rsplit("/", 1)[-1] if path else "create"
        raise ReleaseError(f"GitCode Release API {method} {operation} failed (HTTP {error.code}).") from None


def upload(repository, token, tag, artifact):
    path, size, _ = artifact
    print(f"Requesting upload_url for {path.name} ({size} bytes).", flush=True)
    target = release_api(repository, token, f"/{tag}/upload_url", query={"file_name": path.name})
    url = urlsplit(target["url"])
    if url.scheme != "https" or not url.hostname or url.username or url.password:
        raise ReleaseError("GitCode returned an invalid attachment upload URL.")
    headers = {**target["headers"], "Content-Length": str(size)}
    print(f"Uploading attachment bytes for {path.name}.", flush=True)
    try:
        with path.open("rb") as stream, request(target["url"], method="PUT", data=stream, headers=headers):
            pass
    except HTTPError as error:
        raise ReleaseError(f"Upload of {path.name} failed (HTTP {error.code}).") from None


def verify_download(url, artifact, download_hosts=None):
    path, size, checksum = artifact
    for attempt in range(4):
        try:
            with request(f"{url}/{quote(path.name, safe='')}") as response:
                if download_hosts and urlsplit(response.geturl()).hostname not in download_hosts:
                    raise ReleaseError(f"Unexpected public download host for {path.name}.")
                verify_bytes(response, size, checksum, path.name)
            return
        except HTTPError as error:
            if attempt == 3 or error.code not in (404, 429, 500, 502, 503, 504):
                raise ReleaseError(f"Public download of {path.name} failed (HTTP {error.code}).") from None
            time.sleep(2 ** attempt)


def checkout_feed(directory, repository, token, ref):
    remote = f"https://gitcode.com/{repository}.git"
    env = git_environment(repository, token)
    git(directory, env, "init", "--quiet")
    exists = git(directory, env, "ls-remote", "--refs", remote, ref)
    git(directory, env, "fetch", "--no-tags", "--depth=1", remote, ref if exists else "HEAD")
    git(directory, env, "checkout", "--quiet", "--detach", "FETCH_HEAD")
    return env


def publish_assets(directory, env, repository, token, tag, title, artifacts, *, download_hosts=None, prerelease=False):
    remote = f"https://gitcode.com/{repository}.git"
    tag_ref = f"refs/tags/{tag}"
    if not git(directory, env, "ls-remote", "--refs", remote, tag_ref):
        # Anchor tags to the public release repository rather than the build checkout.
        git(directory, env, "fetch", "--no-tags", "--depth=1", remote, "HEAD")
        git(directory, env, "push", remote, f"FETCH_HEAD:{tag_ref}")
    release = release_api(repository, token, f"/tags/{tag}", missing_ok=True)
    if release is None:
        payload = {"tag_name": tag, "name": title, "body": title}
        if prerelease:
            payload["release_status"] = "pre"
        release = release_api(repository, token, payload=payload)
    published = {asset["name"] for asset in release.get("assets", [])}
    url = f"https://gitcode.com/{repository}/releases/download/{tag}"
    for artifact in artifacts:
        name = artifact[0].name
        if name not in published:
            print(f"Uploading {name} to GitCode.", flush=True)
            upload(repository, token, tag, artifact)
        verify_download(url, artifact, download_hosts)
        print(f"Verified anonymous download of {name}.", flush=True)
    return url


def push_feed(directory, env, repository, ref, filename, message):
    git(directory, env, "add", "--", filename)
    for variable in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"):
        if not git(directory, env, "var", variable).startswith(f"{IDENTITY} "):
            raise ReleaseError("Unexpected publisher Git identity.")
    git(directory, env, "commit", "--quiet", "-m", message)
    identities = git(directory, env, "show", "-s", "--format=%an <%ae>%n%cn <%ce>", "HEAD")
    if identities.splitlines() != [IDENTITY, IDENTITY]:
        raise ReleaseError("Unexpected author or committer on update feed commit.")
    git(directory, env, "push", f"https://gitcode.com/{repository}.git", f"HEAD:{ref}")
