# Claude Windows Manual Download

Windows Claude installation opens the official MSIX on `downloads.agentone.work`
for the native x64 or ARM64 architecture, like the existing Codex route.
It bypasses the unavailable auto-install mirror manifest and returns a
distinct `claude_windows_download` result after the browser opens successfully.
Existing installed-app detection, Codex downloads and macOS installation remain
in place.

The frontend reports that the official download was opened and waits for the
user to install and select refresh. It does not report installation success or
configure TokenOne merely because the browser opened. Browser errors use the
existing installation retry action.

A separate server-side command downloads each MSIX through the existing fixed
official source adapter, preserves the previous file on failure, and atomically
publishes successful downloads. Caddy serves only the two explicit package
paths. Its configuration must be merged with the existing Codex site.
This does not enable the disabled native-verification pipeline or claim
full offline dependencies. Windows performs its package trust checks when
the user opens the file.

Validation covers architecture routing, bridge serialization, frontend pending
installation, refresh after installation, retry, and preservation of Codex
messaging. Native installation is left to the user.
