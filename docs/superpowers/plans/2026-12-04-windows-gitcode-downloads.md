# Windows GitCode Downloads

Goal: remove server-side installer caching and scheduled installer synchronization.
Windows retains manual installation, downloads MSIX packages from GitCode, and
saves the Codex offline license before opening the package link. macOS retains
its current manifest and installation behavior.

## Implementation

- [x] Remove cache worker, scripts, systemd units, Compose service and Caddy origins.
- [x] Add tests for Windows preparation, MSIX/license pairing, feed validation and unavailable feeds.
- [x] Extend the manual GitHub workflow to publish Windows assets and license;
      update windowsDownloads in installers.json only after verified anonymous downloads.
- [x] Add an anonymous service endpoint for validated Windows download entries.
- [x] Replace Windows hardcoded URLs with that endpoint; verify the license hash
      before saving, follow only GitCode HTTPS redirects, preserve manual outcomes.
- [x] Update deployment guidance with manual Actions instructions and migration steps.
- [x] Run script/service/frontend/core tests, build, and request independent review.
- [ ] Commit and push a dedicated branch and open a PR. Main merge requires authorization.

## Validation

Use `node --test scripts/prepare-gitcode-installers.test.mjs server/installers.test.mjs`
to verify the feed contract, cross-architecture selection and refusal of foreign URLs.
Use `npm run test:core` for native routing and license integrity checks. Use
`npm test` and `npm run build` to verify existing UI outcomes and bridge types.
Publishing tests must simulate GitCode; no production publication occurs during tests.

Verified locally: 76 Rust tests, 30 frontend tests, 62 initial Node tests, one
Python publication test and production frontend build. Follow-up service tests
cover both Windows architectures and malformed-entry isolation; existing
macOS-only feeds remain accepted. The preexisting Windows symlink test requires
privileges unavailable on this machine and is left to Linux CI. Docker is not
available locally. Independent review findings about Windows entry isolation
and optional feed compatibility were reproduced and fixed.
