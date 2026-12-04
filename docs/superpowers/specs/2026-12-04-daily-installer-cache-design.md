# Daily installer download cache

Approved direction: the LaunchOne server checks official installers daily at
01:00 Asia/Shanghai; users download cached bytes through Caddy. No production
access is part of development.

Use a separate worker from the same server image, not the login HTTP process.
Cache Codex Windows x64 MSIX and license, Codex Mac DMG, Claude Windows x64 and
ARM64 MSIX, and Claude Mac DMG. Keep existing public download paths. Mac client
automatic installation continues using its separately verified mirror; these
manual DMG URLs do not bypass native verification.

Resolve official HTTPS redirects with the existing allowlist downloader.
Persist SHA256, size, final source URL, ETag and Last-Modified. Check local
content before trusting metadata. Send conditional requests when the local
cache is intact; do not replace unchanged bytes. Official servers without
validators may require a full download to detect changes.

Download into unique pending files, check complete transfer and expected
package format, then atomically rename. Failed jobs keep their old package and
do not block other packages. This manual cache does not claim native publisher,
architecture or dependency verification. Windows/macOS enforce trust during
manual installation.

Run once on first startup, recover a missed daily slot after restart, and
persist the last attempted slot so restarting does not repeatedly download.
Only one worker may own a cache directory; kernel-owned flock locks prevent
overlap and are released automatically on process exit or restart.

The worker has a writable persistent volume; Caddy mounts the same directory
read-only and exposes only the six named download paths. Pending files,
metadata and locks are not public. Logs identify package and outcome, never
credentials or upstream bodies. Include a manual one-shot command for initial
population/retry and deployment examples for Docker and systemd.
