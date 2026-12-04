import { randomUUID } from "node:crypto";
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { downloadOfficial } from "./installer-download.mjs";
import { getAdapter } from "./installer-sources.mjs";

// Manual distribution is separate from the disabled, fully verified auto-install mirror.
export async function mirrorClaudeWindows(root, arch, { request = fetch } = {}) {
  if (!isAbsolute(root || "")) throw new Error("Configure an absolute manual download directory");
  if (!["x64", "arm64"].includes(arch)) throw new Error("Unsupported Windows architecture");
  const adapter = getAdapter("claude-desktop", "windows", arch === "arm64" ? "aarch64" : "x86_64");
  const directory = join(root, "claude", "windows", arch);
  await mkdir(directory, { recursive: true, mode: 0o755 });
  const pending = join(directory, `.Claude-${randomUUID()}.pending`);
  try {
    const result = await downloadOfficial(adapter, adapter.sourceUrl, pending, { request });
    await chmod(pending, 0o644);
    await rename(pending, join(directory, "Claude.msix"));
    return { arch, size: result.size, sha256: result.sha256 };
  } finally {
    await rm(pending, { force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, arch = "x64"] = process.argv.slice(2);
  console.log(JSON.stringify(await mirrorClaudeWindows(root, arch)));
}
