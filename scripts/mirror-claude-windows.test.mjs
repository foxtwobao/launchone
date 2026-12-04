import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mirrorClaudeWindows } from "./mirror-claude-windows.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "claude-manual-download-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("manual mirror stores official MSIX bytes at the Caddy download path for each architecture", async t => {
  const root = await fixture(t);
  for (const arch of ["x64", "arm64"]) {
    const bytes = Buffer.from("PK\x03\x04official-msix-fixture");
    const calls = [];
    const result = await mirrorClaudeWindows(root, arch, {
      request: async (url, options) => {
        calls.push({ url: String(url), options });
        return new Response(bytes, { headers: { "content-type": "application/octet-stream" } });
      },
    });
    assert.equal(calls[0].url, `https://claude.ai/api/desktop/win32/${arch}/msix/latest/redirect`);
    assert.equal(calls[0].options.redirect, "manual");
    assert.equal(calls[0].options.headers.Authorization, undefined);
    assert.deepEqual(await readFile(join(root, "claude", "windows", arch, "Claude.msix")), bytes);
    assert.equal(result.size, bytes.length);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
  }
});

test("failed or redirected manual downloads retain the previously published installer", async t => {
  const root = await fixture(t);
  const directory = join(root, "claude", "windows", "x64");
  await mkdir(directory, { recursive: true });
  const file = join(directory, "Claude.msix");
  await writeFile(file, "previous-official-installer");
  for (const response of [
    new Response("unavailable", { status: 503 }),
    new Response("<html>challenge</html>", { headers: { "content-type": "text/html" } }),
    new Response(null, { status: 302, headers: { location: "https://attacker.test/Claude.msix" } }),
  ]) {
    await assert.rejects(mirrorClaudeWindows(root, "x64", { request: async () => response }));
    assert.equal(await readFile(file, "utf8"), "previous-official-installer");
  }
});

test("manual mirror rejects invalid architecture or relative storage without downloading", async () => {
  const request = () => { throw new Error("must not download"); };
  await assert.rejects(mirrorClaudeWindows("relative", "x64", { request }), /absolute/);
  await assert.rejects(mirrorClaudeWindows(tmpdir(), "../x64", { request }), /architecture/);
});
