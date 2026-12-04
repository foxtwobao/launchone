import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getAdapter } from "./installer-sources.mjs";

const cache = await import("./cache-installers.mjs").catch(() => ({}));
const msix = Buffer.from("PK\x03\x04official-installer");
const dmg = Buffer.concat([Buffer.from("official-dmg"), Buffer.from("koly"), Buffer.alloc(508)]);
const license = Buffer.from('<?xml version="1.0"?><License><Data>official</Data></License>');
const bodyFor = job => job.format === "msix" ? msix : job.format === "dmg" ? dmg : license;
test("Claude Mac cache follows the current official adapter entry point", () => {
  assert.equal(cache.cacheJobs({}).find(job => job.id === "claude-macos").sourceUrl,
    getAdapter("claude-desktop", "macos", "aarch64").sourceUrl);
});
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "launchone-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
function response(job, etag = '"v1"') {
  return new Response(bodyFor(job), { headers: { etag, "content-type": "application/octet-stream" } });
}

test("manual cache exposes six official package paths including Windows license and both Mac downloads", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  const jobs = cache.cacheJobs();
  assert.deepEqual(jobs.map(j => j.path).sort(), [
    "claude/macos/Claude.dmg", "claude/windows/arm64/Claude.msix", "claude/windows/x64/Claude.msix",
    "codex/macos/ChatGPT.dmg", "codex/windows/x64/ChatGPT-License.xml", "codex/windows/x64/ChatGPT-x64.msix",
  ]);
  const result = await cache.synchronizeCache(root, { request: async url => {
    const job = jobs.find(j => j.sourceUrl === String(url));
    assert.ok(job, String(url));
    return response(job);
  }, log: () => {} });
  assert.equal(result.ok, true);
  for (const job of jobs) assert.deepEqual(await readFile(join(root, job.path)), bodyFor(job));
});

test("intact cache uses validators and leaves the published file untouched on 304", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  const job = cache.cacheJobs()[0];
  const options = { jobs: [job], log: () => {} };
  await cache.synchronizeCache(root, { ...options, request: async () => response(job) });
  let conditional = false;
  const result = await cache.synchronizeCache(root, { ...options, request: async (url, opts) => {
    conditional = opts.headers["If-None-Match"] === '"v1"';
    return new Response(null, { status: 304 });
  } });
  assert.ok(conditional);
  assert.equal(result.results[0].status, "unchanged");
  assert.deepEqual(await readFile(join(root, job.path)), bodyFor(job));
});

test("complete changed package replaces the old file and same bytes preserve its timestamp", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  const job = cache.cacheJobs()[0];
  const options = { jobs: [job], log: () => {} };
  await cache.synchronizeCache(root, { ...options, request: async () => response(job) });
  const before = (await stat(join(root, job.path))).mtimeMs;
  assert.equal((await cache.synchronizeCache(root, { ...options, request: async () => response(job) })).results[0].status, "unchanged");
  assert.equal((await stat(join(root, job.path))).mtimeMs, before);
  const updated = Buffer.from("PK\x03\x04new-official-installer");
  const result = await cache.synchronizeCache(root, { ...options, request: async () => new Response(updated) });
  assert.equal(result.results[0].status, "updated");
  assert.deepEqual(await readFile(join(root, job.path)), updated);
});

test("official Windows license accepts text/xml without accepting HTML", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  const job = cache.cacheJobs().find(j => j.format === "xml");
  const result = await cache.synchronizeCache(root, { jobs: [job], log: () => {},
    request: async () => new Response(license, { headers: { "content-type": "text/xml" } }) });
  assert.equal(result.ok, true);
  assert.deepEqual(await readFile(join(root, job.path)), license);
});

test("corrupted cache is fetched without validators and repaired", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  const job = cache.cacheJobs()[0];
  const options = { jobs: [job], log: () => {} };
  await cache.synchronizeCache(root, { ...options, request: async () => response(job) });
  await writeFile(join(root, job.path), "corrupt");
  const result = await cache.synchronizeCache(root, { ...options, request: async (url, opts) => {
    assert.equal(opts.headers["If-None-Match"], undefined);
    return response(job);
  } });
  assert.equal(result.ok, true);
  assert.deepEqual(await readFile(join(root, job.path)), bodyFor(job));
});

test("failed, truncated, untrusted and wrong-format downloads keep the last cached package", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  for (const job of cache.cacheJobs()) {
    const options = { jobs: [job], log: () => {} };
    await cache.synchronizeCache(root, { ...options, request: async () => response(job) });
    const failures = [
      () => new Response("error", { status: 503 }),
      () => new Response(null, { status: 302, headers: { location: "https://evil.test/package" } }),
      () => new Response("short", { headers: { "content-length": "100" } }),
      () => new Response("<html>challenge</html>"),
      () => new Response("incorrect-format"),
    ];
    for (const request of failures) {
      const result = await cache.synchronizeCache(root, { ...options, request });
      assert.equal(result.ok, false, job.path);
      assert.deepEqual(await readFile(join(root, job.path)), bodyFor(job));
      assert.ok((await readdir(join(root, job.path, ".."))).every(n => !n.endsWith(".pending")));
    }
  }
});

test("one upstream failure does not prevent other packages from publishing", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  const jobs = cache.cacheJobs().slice(0, 2);
  const result = await cache.synchronizeCache(root, { jobs, log: () => {}, request: async url =>
    String(url) === jobs[0].sourceUrl ? new Response("bad", { status: 503 }) : response(jobs[1]) });
  assert.equal(result.ok, false);
  assert.deepEqual(await readFile(join(root, jobs[1].path)), bodyFor(jobs[1]));
});

test("interrupted streams preserve the old file and abandoned pending files are cleaned on retry", async t => {
  assert.equal(typeof cache.synchronizeCache, "function");
  const root = await fixture(t);
  const job = cache.cacheJobs()[0];
  const options = { jobs: [job], log: () => {} };
  await cache.synchronizeCache(root, { ...options, request: async () => response(job) });
  const stale = join(root, job.path, "..", ".download-00000000-0000-0000-0000-000000000000.pending");
  await writeFile(stale, "abandoned");
  const result = await cache.synchronizeCache(root, { ...options, request: async () => new Response(
    new ReadableStream({
      start(controller) { controller.enqueue(msix); },
      pull(controller) { controller.error(new Error("connection reset")); },
    }),
  ) });
  assert.equal(result.ok, false);
  assert.deepEqual(await readFile(join(root, job.path)), msix);
  assert.ok((await readdir(join(root, job.path, ".."))).every(n => !n.endsWith(".pending")));
});

test("live cache lock prevents overlap and is released after errors", async t => {
  assert.equal(typeof cache.withCacheLock, "function");
  const root = await fixture(t);
  await cache.withCacheLock(root, async () => {
    assert.equal(await cache.withCacheLock(root, () => assert.fail("overlap")), false);
  });
  await assert.rejects(cache.withCacheLock(root, () => { throw new Error("failure"); }), /failure/);
  let ran = false;
  await cache.withCacheLock(root, () => { ran = true; });
  assert.ok(ran);
});
