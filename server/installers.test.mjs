import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createApp, readConfig } from "./app.mjs";
import { installerFile, manifestPath } from "./installers.mjs";

async function fixture(t, extraConfig = {}, request = globalThis.fetch) {
  const root = await mkdtemp(join(tmpdir(), "installer-service-"));
  const config = { installerDirectory: root, downloadBaseUrl: "https://downloads.test", issuer: "https://id.test", origin: "https://app.test", ...extraConfig };
  const data = Buffer.from("official-complete-package-bytes");
  const manifest = { app: "claude-desktop", platform: "macos", arch: "aarch64", supportedArchs: ["aarch64", "x86_64"],
    minOsVersion: "12.0", version: "1.2.3", build: "123", format: "dmg", size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  manifest.file = installerFile(manifest);
  await mkdir(dirname(join(root, "files", manifest.file)), { recursive: true });
  await writeFile(join(root, "files", manifest.file), data);
  await writeFile(join(dirname(join(root, "files", manifest.file)), "published.json"), JSON.stringify(manifest));
  const path = manifestPath(root, manifest.app, manifest.platform, manifest.arch);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(manifest));
  const app = createApp(config, { fetch: request });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { app.dispose(); server.closeAllConnections(); await new Promise(r => server.close(r)); await rm(root, { recursive: true, force: true }); });
  return { root, manifest, data, config, origin: `http://127.0.0.1:${server.address().port}` };
}
test("anonymous manifest uses download origin and refuses missing/unsupported combinations", async t => {
  const f = await fixture(t);
  const response = await fetch(`${f.origin}/v1/installers/claude-desktop/macos/aarch64`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.url, `https://downloads.test/downloads/files/${f.manifest.file}`);
  assert.equal(body.file, undefined);
  assert.equal(body.minOsVersion, "12.0");
  assert.equal((await fetch(`${f.origin}/v1/installers/claude-desktop/macos/x86_64`)).status, 503);
  assert.equal((await fetch(`${f.origin}/v1/installers/codex/windows/x86_64`)).status, 404);
  assert.equal((await fetch(`${f.origin}/v1/installers/unknown/macos/aarch64`)).status, 404);
});
test("immutable stream supports strong ETag, HEAD, valid Range/If-Range and range failures", async t => {
  const f = await fixture(t);
  const url = `${f.origin}/downloads/files/${f.manifest.file}`;
  const response = await fetch(url);
  const etag = `"${f.manifest.sha256}"`;
  assert.equal(response.headers.get("etag"), etag);
  assert.equal(await response.text(), f.data.toString());
  const range = await fetch(url, { headers: { Range: "bytes=4-10", "If-Range": etag } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-range"), `bytes 4-10/${f.data.length}`);
  assert.equal(await range.text(), f.data.subarray(4, 11).toString());
  const stale = await fetch(url, { headers: { Range: "bytes=4-", "If-Range": '"different"' } });
  assert.equal(stale.status, 200);
  assert.equal(await stale.text(), f.data.toString());
  const invalid = await fetch(url, { headers: { Range: "bytes=99999-" } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), `bytes */${f.data.length}`);
  const head = await fetch(url, { method: "HEAD" });
  assert.equal(head.headers.get("content-length"), String(f.data.length));
  assert.equal(await head.text(), "");
});
test("never exposes unpublished, private, symlinked or mismatched files", async t => {
  const f = await fixture(t);
  const url = `${f.origin}/downloads/files/${f.manifest.file}`;
  const record = join(dirname(join(f.root, "files", f.manifest.file)), "published.json");
  assert.equal((await fetch(url.replace("Claude.dmg", "published.json"))).status, 404);
  await rm(record);
  assert.equal((await fetch(url)).status, 404);
  await writeFile(record, JSON.stringify(f.manifest));
  const file = join(f.root, "files", f.manifest.file);
  await rm(file);
  await symlink(join(f.root, "secret"), file);
  await writeFile(join(f.root, "secret"), f.data);
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(`${f.origin}/v1/installers/claude-desktop/macos/aarch64`)).status, 503);
});
test("mirror config requires complete HTTPS origin and absolute storage, no implicit fallback", () => {
  const base = { LAUNCHONE_PUBLIC_ORIGIN: "https://app.test", IDONE_ISSUER: "https://id.test", RESELLER_ORIGIN: "https://r.test", RESELLER_APP_CREDENTIAL: "long-test-credential", NODE_ENV: "production" };
  assert.equal(readConfig(base).installerDirectory, undefined);
  assert.throws(() => readConfig({ ...base, LAUNCHONE_INSTALLER_DIRECTORY: "/var/installers" }));
  assert.throws(() => readConfig({ ...base, LAUNCHONE_DOWNLOAD_BASE_URL: "http://downloads.test", LAUNCHONE_INSTALLER_DIRECTORY: "/var/installers" }));
  assert.throws(() => readConfig({ ...base, LAUNCHONE_DOWNLOAD_BASE_URL: "https://downloads.test/path", LAUNCHONE_INSTALLER_DIRECTORY: "/var/installers" }));
  assert.equal(readConfig({ ...base, LAUNCHONE_DOWNLOAD_BASE_URL: "https://downloads.test", LAUNCHONE_INSTALLER_DIRECTORY: "/var/installers" }).downloadBaseUrl, "https://downloads.test");
  assert.throws(() => readConfig({ ...base, LAUNCHONE_GITCODE_INSTALLER_REPOSITORY: "https://bad.test/path" }));
  assert.equal(readConfig({ ...base, LAUNCHONE_GITCODE_INSTALLER_REPOSITORY: "example/releases" }).gitCodeInstallerRepository, "example/releases");
});

test("GitCode manifests are opt-in for compatible clients and retain the local mirror fallback", async t => {
  const repository = "example/releases";
  const sha256 = "a".repeat(64);
  const url = `https://gitcode.com/${repository}/releases/download/mirror-claude-desktop-${sha256}/claude-desktop-aarch64.dmg`;
  const entry = { app: "claude-desktop", platform: "macos", arch: "aarch64", format: "dmg", size: 16, sha256, url };
  const f = await fixture(t, { gitCodeInstallerRepository: repository }, async target => {
    assert.equal(target, `https://api.gitcode.com/api/v5/repos/${repository}/raw/installers.json?ref=installers-production`);
    return Response.json({ packages: { "claude-desktop-macos-aarch64": { ...entry, etag: "upstream" } } });
  });
  const endpoint = `${f.origin}/v1/installers/claude-desktop/macos/aarch64`;
  const legacy = await (await fetch(endpoint)).json();
  assert.equal(legacy.version, f.manifest.version);
  assert.equal(legacy.gitCode, undefined);
  const modern = await (await fetch(`${endpoint}?schema=2`)).json();
  assert.deepEqual(modern, { ...entry, gitCode: true, supportedArchs: ["aarch64"] });

  const invalid = await fixture(t, { gitCodeInstallerRepository: repository }, async () => Response.json({
    packages: { "claude-desktop-macos-aarch64": { ...entry, sha256: "b".repeat(64) } },
  }));
  const fallback = await (await fetch(`${invalid.origin}/v1/installers/claude-desktop/macos/aarch64?schema=2`)).json();
  assert.equal(fallback.sha256, invalid.manifest.sha256);
  assert.equal(fallback.gitCode, undefined);
});

test("Windows manual downloads select GitCode assets and require the paired Codex license", async t => {
  const sha256 = "a".repeat(64);
  const base = `https://gitcode.com/example/releases/releases/download/mirror-codex-windows-x86_64-3bef8b777d4b0dc782fbba98c00b622da35e098642e8e103b94e395679b5499a`;
  const entry = { app: "codex", platform: "windows", arch: "x86_64",
    package: { url: `${base}/Codex-x86_64.msix`, size: 100, sha256 },
    license: { url: `${base}/Codex-License.xml`, size: 25, sha256 } };
  const f = await fixture(t, { gitCodeInstallerRepository: "example/releases" }, async () =>
    Response.json({ packages: {}, windowsDownloads: { "codex-windows-x86_64": entry } }));
  const response = await fetch(`${f.origin}/v1/installer-downloads/codex/windows/x86_64`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), entry);
  const legacyBase = base.replace("3bef8b777d4b0dc782fbba98c00b622da35e098642e8e103b94e395679b5499a", `${sha256}-${sha256}`);
  const legacy = { ...entry, package: { ...entry.package, url: `${legacyBase}/ChatGPT-x64.msix` },
    license: { ...entry.license, url: `${legacyBase}/ChatGPT-License.xml` } };
  const old = await fixture(t, { gitCodeInstallerRepository: "example/releases" }, async () =>
    Response.json({ packages: {}, windowsDownloads: { "codex-windows-x86_64": legacy } }));
  assert.deepEqual(await (await fetch(`${old.origin}/v1/installer-downloads/codex/windows/x86_64`)).json(), legacy);
  assert.equal((await fetch(`${f.origin}/v1/installer-downloads/codex/windows/aarch64`)).status, 404);
  assert.equal((await fetch(`${f.origin}/v1/installer-downloads/codex/macos/x86_64`)).status, 404);
  const missing = await fixture(t);
  assert.equal((await fetch(`${missing.origin}/v1/installer-downloads/codex/windows/x86_64`)).status, 503);
  for (const invalid of [
    { ...entry, license: undefined },
    { ...entry, license: { ...entry.license, sha256: "b".repeat(64) } },
    { ...entry, package: { ...entry.package, sha256: "b".repeat(64) } },
    { ...entry, license: { ...entry.license, url: "https://evil.test/license.xml" } },
    { ...entry, package: { ...entry.package, url: `${base}/Claude.msix` } },
  ]) {
    const f = await fixture(t, { gitCodeInstallerRepository: "example/releases" }, async () =>
      Response.json({ packages: {}, windowsDownloads: { "codex-windows-x86_64": invalid } }));
    assert.equal((await fetch(`${f.origin}/v1/installer-downloads/codex/windows/x86_64`)).status, 503);
  }
});

test("Claude Windows GitCode downloads keep x64 and ARM64 packages distinct", async t => {
  const windowsDownloads = Object.fromEntries(["x86_64", "aarch64"].map(arch => {
    const sha256 = (arch === "x86_64" ? "a" : "b").repeat(64);
    return [`claude-desktop-windows-${arch}`, { app: "claude-desktop", platform: "windows", arch,
      package: { url: `https://gitcode.com/example/releases/releases/download/mirror-claude-desktop-windows-${arch}-${sha256}/Claude-${arch}.msix`,
        size: 100, sha256 } }];
  }));
  const f = await fixture(t, { gitCodeInstallerRepository: "example/releases" }, async () =>
    Response.json({ packages: {}, windowsDownloads }));
  for (const arch of ["x86_64", "aarch64"]) {
    const response = await fetch(`${f.origin}/v1/installer-downloads/claude-desktop/windows/${arch}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), windowsDownloads[`claude-desktop-windows-${arch}`]);
  }
});

test("a malformed Windows entry cannot disable existing macOS installs or another Windows architecture", async t => {
  const hash = "a".repeat(64);
  const mac = { app: "claude-desktop", platform: "macos", arch: "aarch64", format: "dmg",
    size: 16, sha256: hash,
    url: `https://gitcode.com/example/releases/releases/download/mirror-claude-desktop-${hash}/claude-desktop-aarch64.dmg` };
  const windows = { app: "claude-desktop", platform: "windows", arch: "aarch64",
    package: { size: 100, sha256: hash,
      url: `https://gitcode.com/example/releases/releases/download/mirror-claude-desktop-windows-aarch64-${hash}/Claude-aarch64.msix` } };
  const f = await fixture(t, { gitCodeInstallerRepository: "example/releases" }, async () => Response.json({
    packages: { "claude-desktop-macos-aarch64": mac },
    windowsDownloads: { "codex-windows-x86_64": { invalid: true }, "claude-desktop-windows-aarch64": windows },
  }));
  const response = await fetch(`${f.origin}/v1/installers/claude-desktop/macos/aarch64?schema=2`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).gitCode, true);
  assert.equal((await fetch(`${f.origin}/v1/installer-downloads/claude-desktop/windows/aarch64`)).status, 200);
  assert.equal((await fetch(`${f.origin}/v1/installer-downloads/codex/windows/x86_64`)).status, 503);
});
