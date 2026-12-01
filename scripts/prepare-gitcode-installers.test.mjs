import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareInstallers } from "./prepare-gitcode-installers.mjs";

test("checks the official Mac sources, reuses the universal package, and rejects invalid DMGs", async t => {
  const directory = await mkdtemp(join(tmpdir(), "gitcode-installer-prepare-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const result = await prepareInstallers(directory, {}, async (adapter, url, file) => {
    calls.push(url);
    const bytes = Buffer.alloc(1024);
    if (adapter.app === "claude-desktop" || adapter.arch === "aarch64") bytes.write("koly", 512);
    await writeFile(file, bytes);
    return { size: bytes.length, sha256: "a".repeat(64), etag: '"example"' };
  });
  assert.equal(calls.length, 3);
  assert.ok(calls.some(url => url.endsWith("ChatGPT-latest-x64.dmg")));
  assert.deepEqual(result.failed, ["codex-x86_64.dmg"]);
  const universal = result.packages.find(entry => entry.app === "claude-desktop");
  assert.deepEqual(universal.targets, ["aarch64", "x86_64"]);
  assert.equal(universal.etag, '"example"');

  const skipped = [];
  const previous = Object.fromEntries(universal.targets.map(arch => [`claude-desktop-macos-${arch}`, universal]));
  const unchanged = await prepareInstallers(directory, previous, async (adapter, _url, _file, options) => {
    skipped.push(options.previous);
    return { unchanged: true };
  });
  assert.deepEqual(skipped, [undefined, undefined, universal]);
  assert.deepEqual(unchanged, { packages: [], failed: [] });
});
