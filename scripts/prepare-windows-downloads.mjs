import { open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { downloadOfficial } from "./installer-download.mjs";
import { getAdapter } from "./installer-sources.mjs";

export async function prepareWindowsDownloads(directory, download = downloadOfficial) {
  const codex = { app: "codex", platform: "windows", arch: "x86_64", format: "msix",
    maxSize: 4 * 1024 ** 3, allowedHosts: ["persistent.oaistatic.com"],
    sourceUrl: "https://persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix" };
  const license = { ...codex, format: "xml", maxSize: 1024 ** 2,
    sourceUrl: "https://persistent.oaistatic.com/codex-app-prod/ChatGPT-License.xml" };
  const jobs = [
    { ...codex, name: "ChatGPT-x64.msix", license },
    ...["x86_64", "aarch64"].map(arch => ({
      ...getAdapter("claude-desktop", "windows", arch), name: `Claude-${arch}.msix`,
    })),
  ];
  const packages = [], failed = [];
  async function prepare(adapter, name) {
    const file = join(directory, name);
    await rm(file, { force: true });
    const metadata = await download(adapter, adapter.sourceUrl, file);
    if (adapter.format === "msix") {
      const input = await open(file, "r");
      try {
        const magic = Buffer.alloc(4);
        if ((await input.read(magic, 0, 4, 0)).bytesRead !== 4 || magic.toString("hex") !== "504b0304") {
          throw new Error("Windows download is not an MSIX ZIP package");
        }
      } finally { await input.close(); }
    } else {
      const xml = await readFile(file, "utf8");
      if (!/^\s*(?:<\?xml[^>]*>\s*)?<License(?:\s|>)/i.test(xml) || !/<\/License>\s*$/i.test(xml)) {
        throw new Error("Windows license is not a complete License XML document");
      }
    }
    return { name, size: metadata.size, sha256: metadata.sha256 };
  }
  for (const job of jobs) {
    try {
      const artifact = await prepare(job, job.name);
      packages.push({ app: job.app, arch: job.arch, ...artifact,
        ...(job.license ? { license: await prepare(job.license, "ChatGPT-License.xml") } : {}) });
    } catch {
      failed.push(`${job.app}-windows-${job.arch}`);
    }
  }
  return { packages, failed };
}
