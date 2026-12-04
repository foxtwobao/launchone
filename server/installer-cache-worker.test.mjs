import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const worker = await import("./installer-cache-worker.mjs").catch(() => ({}));

test("daily cache slot is 01:00 Asia/Shanghai regardless of host timezone", () => {
  assert.equal(typeof worker.dailySlot, "function");
  assert.equal(new Date(worker.dailySlot(Date.parse("2026-12-04T16:59:59Z"))).toISOString(), "2026-12-03T17:00:00.000Z");
  assert.equal(new Date(worker.dailySlot(Date.parse("2026-12-04T17:00:00Z"))).toISOString(), "2026-12-04T17:00:00.000Z");
});

test("worker populates on first run, skips restarts and catches up a missed daily slot", async t => {
  assert.equal(typeof worker.runDueCache, "function");
  const root = await mkdtemp(join(tmpdir(), "cache-worker-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0;
  let time = Date.parse("2026-12-04T08:00:00Z");
  const options = { now: () => time, run: async () => { calls++; return true; } };
  assert.equal(await worker.runDueCache(root, options), true);
  assert.equal(await worker.runDueCache(root, options), false);
  assert.equal(calls, 1);
  time = Date.parse("2026-12-05T08:00:00Z");
  assert.equal(await worker.runDueCache(root, options), true);
  assert.equal(calls, 2);
});

test("failed run is recorded without repeated restart traffic and next day retries", async t => {
  assert.equal(typeof worker.runDueCache, "function");
  const root = await mkdtemp(join(tmpdir(), "cache-worker-failure-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let time = Date.parse("2026-12-04T08:00:00Z");
  let calls = 0;
  const options = { now: () => time, run: async () => { calls++; throw new Error("network"); } };
  await assert.rejects(worker.runDueCache(root, options), /network/);
  assert.equal(await worker.runDueCache(root, options), false);
  time += 86400_000;
  await assert.rejects(worker.runDueCache(root, options), /network/);
  assert.equal(calls, 2);
});

test("a running job blocks a second tick", async t => {
  assert.equal(typeof worker.runDueCache, "function");
  const root = await mkdtemp(join(tmpdir(), "cache-worker-overlap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let release;
  const first = worker.runDueCache(root, { run: () => new Promise(resolve => { release = resolve; }) });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal(await worker.runDueCache(root, { run: () => assert.fail("overlap") }), false);
  release(true);
  await first;
});
