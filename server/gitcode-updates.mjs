import { z } from "zod";

export const gitCodeRepository = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const version = z.string().regex(/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/);
const asset = z.object({
  url: z.string(), format: z.string(), size: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const target = asset.extend({
  version, verification: z.object({ kind: z.literal("tauri"), signature: z.string().trim().min(1).max(4096) }),
  downloadUrl: z.unknown().optional(), downloadFormat: z.unknown().optional(),
  downloadSha256: z.unknown().optional(), downloadSize: z.unknown().optional(),
});
const manifestSchema = z.object({
  schemaVersion: z.literal(1), channel: z.literal("production"), product: z.literal("launchone"),
  macos: target, windows: target,
});

function parseManifest(body, repository) {
  const { macos: mac, windows } = manifestSchema.parse(JSON.parse(body));
  if (mac.version !== windows.version) throw new Error("Inconsistent desktop release versions");
  const base = `https://gitcode.com/${repository}/releases/download/v${mac.version}/`;
  function valid(entry, format) {
    return entry.format === format && entry.url.startsWith(base) && entry.url.endsWith(`.${format}`) &&
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.url.slice(base.length));
  }
  const downloads = {};
  for (const [key, entry, installerFormat, updateFormat] of [
    ["macos-universal", mac, "dmg", "app.tar.gz"], ["windows-x86_64", windows, "exe", "exe"],
  ]) {
    if (!valid(entry, updateFormat)) throw new Error("Invalid GitCode update download URL");
    const result = asset.safeParse({ url: entry.downloadUrl, size: entry.downloadSize,
      sha256: entry.downloadSha256, format: entry.downloadFormat });
    if (result.success && valid(result.data, installerFormat) &&
        (installerFormat !== "exe" || result.data.url === entry.url)) {
      const { url, size, sha256 } = result.data;
      downloads[key] = { url, size, sha256 };
    }
  }
  const native = entry => ({ url: entry.url, signature: entry.verification.signature });
  return { version: mac.version, platforms: {
    "darwin-aarch64": native(mac), "darwin-x86_64": native(mac), "windows-x86_64-nsis": native(windows),
  }, ...(Object.keys(downloads).length ? { downloads } : {}) };
}

async function readManifestBody(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString("utf8");
      size += value.byteLength;
      if (size > 65_536) throw new Error("GitCode update manifest is too large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
}

export function createGitCodeUpdateFeed(repository, request) {
  const url = `https://api.gitcode.com/api/v5/repos/${repository}/raw/latest.json?ref=main`;
  return createGitCodeFeed(url, request, body => parseManifest(body, repository));
}

export function createGitCodeFeed(url, request, parse) {
  let current;
  let etag;
  let inFlight;

  async function fetchManifest() {
    const response = await request(url, {
      headers: etag ? { "If-None-Match": etag } : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 304 && current) return;
      throw new Error(`GitCode update manifest returned HTTP ${response.status}`);
    }
    current = parse(await readManifestBody(response));
    etag = response.headers.get("etag");
  }

  function refresh() {
    inFlight ??= fetchManifest().catch(() => {
      // GitCode may temporarily throttle requests. Keep serving the last valid manifest.
    }).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  const timer = setInterval(refresh, 5 * 60_000);
  timer.unref();
  void refresh();
  return {
    async get() {
      if (!current) await inFlight;
      if (!current) throw new Error("GitCode update manifest is unavailable");
      return current;
    },
    dispose() { clearInterval(timer); },
  };
}
