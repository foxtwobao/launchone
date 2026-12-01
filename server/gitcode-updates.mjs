import { z } from "zod";

export const gitCodeRepository = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const platform = z.object({ url: z.string(), signature: z.string().trim().min(1).max(4096) });
const download = z.object({
  url: z.string(), size: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const manifestSchema = z.object({
  version: z.string().regex(/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/),
  pub_date: z.iso.datetime().optional(),
  notes: z.string().max(8192).optional(),
  downloads: z.unknown().optional(),
  platforms: z.object({
    "darwin-aarch64": platform,
    "darwin-x86_64": platform,
    "windows-x86_64-nsis": platform,
  }),
});

function parseManifest(body, repository) {
  const manifest = manifestSchema.parse(JSON.parse(body));
  const macArm = manifest.platforms["darwin-aarch64"];
  const macIntel = manifest.platforms["darwin-x86_64"];
  const windows = manifest.platforms["windows-x86_64-nsis"];
  const base = `https://gitcode.com/${repository}/releases/download/v${manifest.version}/`;
  const filename = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  const isAsset = (url, suffix) => url.startsWith(base) && filename.test(url.slice(base.length)) && url.endsWith(suffix);
  for (const [entry, suffix] of [[macArm, ".app.tar.gz"], [windows, ".exe"]]) {
    if (!isAsset(entry.url, suffix)) {
      throw new Error("Invalid GitCode update download URL");
    }
  }
  if (macArm.url !== macIntel.url || macArm.signature !== macIntel.signature) {
    throw new Error("GitCode macOS update must use one universal artifact");
  }
  if (manifest.downloads !== undefined) {
    const macDownload = download.safeParse(manifest.downloads?.["macos-universal"]);
    const windowsDownload = download.safeParse(manifest.downloads?.["windows-x86_64"]);
    manifest.downloads = {
      ...(macDownload.success && isAsset(macDownload.data.url, ".dmg") ? { "macos-universal": macDownload.data } : {}),
      ...(windowsDownload.success && windowsDownload.data.url === windows.url ? { "windows-x86_64": windowsDownload.data } : {}),
    };
  }
  return manifest;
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
  const url = `https://api.gitcode.com/api/v5/repos/${repository}/raw/latest.json?ref=updates-production`;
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
