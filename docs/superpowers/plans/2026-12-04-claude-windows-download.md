# Claude Windows Manual Download Implementation Plan

**Goal:** Open a mirrored official Claude Windows MSIX for manual installation,
using the same download domain as Codex.

**Architecture:** Extend the existing Windows browser-download branch with an
architecture-specific Claude route and a distinct serialized result.

**Tech Stack:** Rust, Tauri, React, TypeScript, Vitest.

- [x] Confirm native architecture routes and reuse the official MSIX source adapter.
- [x] Add frontend regression tests in `tests/App.test.tsx`; observe failure
  because Claude downloads currently display Codex messaging.
- [x] Add `claude_windows_download` and `ClaudeWindowsDownload` in
  `src-tauri/src/service.rs`, before the mirror branch.
- [x] Extend `InstallOutcome` in `src/lib/types.ts` and display a Claude-specific
  pending-installation notice in `src/App.tsx`.
- [x] Add `scripts/mirror-claude-windows.mjs`, its download/failure tests, and
  exact Caddy static-file routes without changing the native auto-install gate.
- [x] Update `docs/installer-mirror-operations.md` with manual installation,
  server-side package preparation and network requirements.
- [x] Run `npm test -- tests/App.test.tsx` and `npm run build`.
- [ ] Run `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features
  download_route_tests` when dependencies are available. Current validation is
  blocked by registry connection resets and a missing offline `keyring` cache.
- [x] Review routing, error propagation, state handling and platform boundaries.
