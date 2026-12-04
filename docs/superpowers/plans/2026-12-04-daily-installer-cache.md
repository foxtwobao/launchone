# Daily Installer Cache Implementation Plan

> Execute inline in the existing dedicated feature branch, as requested.

**Goal:** Serve cached Codex and Claude Windows/Mac official packages and refresh
at 01:00 Asia/Shanghai.

**Architecture:** A separate worker uses the existing official downloader,
persists conditional request metadata, and atomically publishes fixed paths.
Caddy serves those paths locally. The login service and native verifier stay
separate.

**Tech Stack:** Node.js built-ins, existing fetch downloader, Docker Compose,
Caddy and optional systemd timer.

### Task 1: Cache synchronizer

- [x] Add `scripts/cache-installers.test.mjs`: six fixed paths; all official
  sources; conditional 304; changed content; local corruption recovery;
  interrupted download preservation; untrusted redirect and document rejection;
  one failure does not prevent other jobs.
- [x] Run `node --test scripts/cache-installers.test.mjs` and confirm missing
  implementation fails.
- [x] Add `scripts/cache-installers.mjs`, reusing `downloadOfficial`, with
  private state, process locking, atomic writes, and one-shot CLI.
- [x] Pass the new tests and existing installer tests.

### Task 2: Daily worker

- [x] Add `server/installer-cache-worker.test.mjs`: next 01:00 UTC+8 slot,
  first-run population, missed-slot recovery, no redundant restart run,
  daily failure recovery and overlap prevention.
- [x] Confirm tests fail before adding `server/installer-cache-worker.mjs`.
- [x] Implement an independently stoppable worker with injected clock
  for deterministic tests and persisted last-attempt state.

### Task 3: Deployment

- [x] Copy the worker and its three script dependencies into `Dockerfile`;
  explicitly include them in `.dockerignore`.
- [x] Add the separate cache worker and writable persistent mount to
  `deploy/compose.yml`; expose only named public files in the Caddy template.
- [x] Add daily systemd service/timer alternatives and an environment template.
- [x] Update container smoke inventory and cache operational instructions.

### Task 4: Validation and delivery

- [x] Run `node --test scripts/*.test.mjs server/*.test.mjs`, `npm test`,
  and `npm run build`.
- [x] Validate Caddy syntax locally if its binary is available; document any
  unavailable container or production network checks.
- [x] Review diff and commit only this task's files for feature branch delivery.

Validation: 13 cache/worker tests passed; 30 frontend tests and frontend build
passed. Final Node suite including real Caddy passed 66 tests when excluding the preexisting symlink test
that requires Windows symlink privileges (the full initial run failed with EPERM
in `server/installers.test.mjs`). Added an optional real Caddy integration test:
Caddy 2.10.2 adapt/validate and six GETs, HEAD, Range and private-path 404 passed.
Docker and Linux kernel flock/shutdown cannot be exercised on this Windows host;
container smoke now checks shipped worker dependencies, schedule import and flock.
Independent review found no actionable issue. No production operations performed.
