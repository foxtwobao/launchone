import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allAdapters } from "./installer-sources.mjs";
import { downloadOfficial } from "./installer-download.mjs";
import { prepareWindowsDownloads } from "./prepare-windows-downloads.mjs";

export async function prepareInstallers(directory, previous, download = downloadOfficial) {
  const sources = new Map();
  for (const adapter of allAdapters().filter(item => item.platform === "macos" && item.dependenciesVerified)) {
    const adapters = sources.get(adapter.sourceUrl) ?? [];
    adapters.push(adapter);
    sources.set(adapter.sourceUrl, adapters);
  }
  const packages = [];
  const failed = [];
  for (const [sourceUrl, adapters] of sources) {
    const [adapter] = adapters;
    const name = `${adapter.app}-${adapter.arch}.dmg`;
    const keys = adapters.map(({ app, platform, arch }) => `${app}-${platform}-${arch}`);
    const cached = previous[keys[0]];
    const matching = cached?.sourceUrl === sourceUrl && keys.every(key =>
      previous[key]?.sha256 === cached.sha256 && previous[key]?.sourceUrl === sourceUrl);
    const file = join(directory, name);
    try {
      const candidate = await download(adapter, sourceUrl, file, { previous: matching ? cached : undefined });
      if (candidate.unchanged) continue;
      const image = await open(file, "r");
      try {
        const magic = Buffer.alloc(4);
        if (candidate.size < 512 || (await image.read(magic, 0, magic.length, candidate.size - 512)).bytesRead !== 4
          || magic.toString("ascii") !== "koly") throw new Error("Official download is not a complete DMG");
      } finally {
        await image.close();
      }
      packages.push({
        app: adapter.app, targets: adapters.map(({ arch }) => arch), name, sourceUrl,
        size: candidate.size, sha256: candidate.sha256, etag: candidate.etag, lastModified: candidate.lastModified,
      });
    } catch (error) {
      console.error(`${name}: ${error instanceof Error ? error.message : "Download failed"}`);
      failed.push(name);
    }
  }
  return { packages, failed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, feed] = process.argv.slice(2);
  const previous = JSON.parse(await readFile(feed, "utf8")).packages;
  const result = await prepareInstallers(directory, previous);
  const windows = await prepareWindowsDownloads(directory);
  await writeFile(join(directory, "candidates.json"), JSON.stringify({ ...result, windows }));
}
