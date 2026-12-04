import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("prepares all Windows packages and pairs the Codex license before publication", async t => {
  const { prepareWindowsDownloads } = await import("./prepare-windows-downloads.mjs");
  const directory = await mkdtemp(join(tmpdir(), "windows-downloads-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const download = async (adapter, url, file) => {
    calls.push({ adapter, url });
    const bytes = adapter.format === "xml" ? Buffer.from("<License>offline</License>") : Buffer.from("PK\x03\x04msix");
    await writeFile(file, bytes);
    return { size: bytes.length, sha256: "a".repeat(64) };
  };
  const result = await prepareWindowsDownloads(directory, download);
  assert.equal(calls.length, 4);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.packages.map(p => [p.app, p.arch]), [
    ["codex", "x86_64"], ["claude-desktop", "x86_64"], ["claude-desktop", "aarch64"],
  ]);
  assert.equal(result.packages[0].name, "Codex-x86_64.msix");
  assert.equal(result.packages[0].license.name, "Codex-License.xml");
  assert.ok(calls[0].url.endsWith("/ChatGPT-x64.msix"));
  assert.ok(calls[1].url.endsWith("/ChatGPT-License.xml"));
  assert.equal(new Set(result.packages.map(p => p.name)).size, 3);
  const failed = await prepareWindowsDownloads(directory, async (adapter, url, file) => {
    if (adapter.format === "xml") throw new Error("unavailable");
    return download(adapter, url, file);
  });
  assert.equal(failed.packages.some(p => p.app === "codex"), false);
  assert.equal(failed.packages.length, 2);
  assert.deepEqual(failed.failed, ["codex-windows-x86_64"]);
});

test("rejects document responses in place of a license", async t => {
  const { prepareWindowsDownloads } = await import("./prepare-windows-downloads.mjs");
  const directory = await mkdtemp(join(tmpdir(), "windows-invalid-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = await prepareWindowsDownloads(directory, async (adapter, url, file) => {
    const bytes = Buffer.from(adapter.format === "xml" ? "<html>denied</html>" : "PK\x03\x04msix");
    await writeFile(file, bytes);
    return { size: bytes.length, sha256: "a".repeat(64) };
  });
  assert.deepEqual(result.failed, ["codex-windows-x86_64"]);
});
