import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "./app.mjs";
import { createGitCodeUpdateFeed } from "./gitcode-updates.mjs";

const repository = "example/launchone-releases";
const rawUrl = `https://api.gitcode.com/api/v5/repos/${repository}/raw/latest.json?ref=updates-production`;
const interval = 5 * 60_000;

function manifest(version) {
  const base = `https://gitcode.com/${repository}/releases/download/v${version}`;
  const mac = { url: `${base}/LaunchOne.app.tar.gz`, signature: "mac-signature" };
  return { version, platforms: {
    "darwin-aarch64": mac,
    "darwin-x86_64": { ...mac },
    "windows-x86_64-nsis": { url: `${base}/LaunchOne.exe`, signature: "windows-signature" },
  }};
}

function wire(state) {
  const targets = {};
  for (const [key, nativeKey, downloadKey, format] of [
    ["macos-universal", "darwin-aarch64", "macos-universal", "app.tar.gz"],
    ["windows-x64", "windows-x86_64-nsis", "windows-x86_64", "exe"],
  ]) {
    const update = state.platforms[nativeKey];
    if (!update) continue;
    const download = state.downloads?.[downloadKey];
    targets[key] = { version: state.version,
      installer: download && { url: download.url, sizeBytes: download.size, sha256: download.sha256,
        format: key === "windows-x64" ? "exe" : "dmg" },
      update: { url: update.url, sizeBytes: 123, sha256: "a".repeat(64), format,
        verification: { kind: "tauri", signature: update.signature } },
    };
  }
  return { schemaVersion: 1, product: "launchone", channel: "production", targets };
}

async function serve(t, request) {
  const app = createApp({ gitCodeReleaseRepository: repository }, { fetch: request });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    app.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("refreshes one GitCode feed and keeps the last good version on throttling or invalid data", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const incomplete = manifest("0.2.6");
  delete incomplete.platforms["windows-x86_64-nsis"];
  const external = manifest("0.2.6");
  external.platforms["windows-x86_64-nsis"].url = "https://other.test/LaunchOne.exe";
  const responses = [
    Response.json(wire(manifest("0.2.5")), { headers: { ETag: '"first"' } }),
    new Response(null, { status: 304 }),
    new Response(null, { status: 429 }),
    Response.json(wire(incomplete)),
    Response.json(wire(external)),
    new Response("x".repeat(65_537)),
    Response.json(wire(manifest("0.2.6"))),
  ];
  const seen = [];
  const state = createGitCodeUpdateFeed(repository, async (url, options) => {
    seen.push(options.headers);
    assert.equal(url, rawUrl);
    assert.equal(options.redirect, "error");
    return responses.shift();
  });
  t.after(() => state.dispose());
  assert.deepEqual(await Promise.all([state.get(), state.get()]), [manifest("0.2.5"), manifest("0.2.5")]);
  assert.deepEqual(seen, [undefined]);
  for (let count = 0; count < 5; count++) {
    t.mock.timers.tick(interval);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(await state.get(), manifest("0.2.5"));
  }
  assert.deepEqual(seen.slice(1), Array.from({ length: 5 }, () => ({ "If-None-Match": '"first"' })));
  t.mock.timers.tick(interval);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await state.get(), manifest("0.2.6"));
});

test("serves GitCode packages on the existing anonymous update route", async t => {
  const state = manifest("0.2.5");
  const origin = await serve(t, async () => Response.json(wire(state)));
  const base = `${origin}/v1/updates`;
  const response = await fetch(`${base}/windows/x86_64/0.2.4`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { version: "0.2.5", ...state.platforms["windows-x86_64-nsis"] });
  assert.equal((await fetch(`${base}/linux/x86_64/0.2.4`)).status, 204);
  assert.equal((await fetch(`${origin}/v1/downloads/launchone`)).status, 503);
  const page = await fetch(`${origin}/download`);
  assert.equal(page.status, 503);
  assert.match(await page.text(), /查看 GitCode 发行版/);
});

test("the page, download API, and updater share one validated release", async t => {
  const state = manifest("0.2.5");
  const windowsUrl = state.platforms["windows-x86_64-nsis"].url;
  const macUrl = state.platforms["darwin-aarch64"].url.replace(".app.tar.gz", ".dmg");
  state.downloads = {
    "macos-universal": { url: macUrl, size: 123_000_000, sha256: "a".repeat(64) },
    "windows-x86_64": { url: windowsUrl, size: 95_000_000, sha256: "b".repeat(64) },
  };
  let reads = 0;
  const origin = await serve(t, async target => {
    assert.equal(target, rawUrl);
    reads++;
    return Response.json(wire(state));
  });
  const [page, api, update] = await Promise.all([
    fetch(`${origin}/download`),
    fetch(`${origin}/v1/downloads/launchone`),
    fetch(`${origin}/v1/updates/darwin/aarch64/0.2.4`),
  ]);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /正式版 v0\.2\.5/);
  assert.ok(html.includes(`href="${macUrl}"`));
  assert.ok(html.includes(`href="${windowsUrl}"`));
  assert.match(html, /123 MB/);
  assert.doesNotMatch(html, /mac-signature|\.app\.tar\.gz|<script/);
  const [, css] = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(page.headers.get("content-security-policy").includes(`'sha256-${createHash("sha256").update(css).digest("base64")}'`));
  assert.equal(api.status, 200);
  assert.deepEqual(await api.json(), { version: state.version, downloads: state.downloads });
  assert.deepEqual(await update.json(), { version: state.version, ...state.platforms["darwin-aarch64"] });
  assert.equal(reads, 1);
});

test("a bad download link leaves valid platforms and in-app updates available", async t => {
  const state = manifest("0.2.5");
  const windows = { url: state.platforms["windows-x86_64-nsis"].url, size: 95_000_000, sha256: "b".repeat(64) };
  state.downloads = {
    "macos-universal": { ...windows, url: "https://other.test/LaunchOne.dmg" },
    "windows-x86_64": windows,
  };
  const origin = await serve(t, async () => Response.json(wire(state)));
  const api = await fetch(`${origin}/v1/downloads/launchone`);
  assert.deepEqual((await api.json()).downloads, { "windows-x86_64": windows });
  const page = await (await fetch(`${origin}/download`)).text();
  assert.match(page, /该平台暂未提供安装包/);
  assert.ok(page.includes(windows.url));
  assert.doesNotMatch(page, /other\.test/);
  const updater = await fetch(`${origin}/v1/updates/darwin/aarch64/0.2.4`);
  assert.equal(updater.status, 200);
});

test("reports an unavailable GitCode feed before any valid manifest is cached", async t => {
  const state = createGitCodeUpdateFeed(repository, async () => new Response(null, { status: 429 }));
  t.after(() => state.dispose());
  await assert.rejects(state.get(), /unavailable/);
});
