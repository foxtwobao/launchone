import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { downloadOfficial } from "./installer-download.mjs";
import { allowedSource, getAdapter } from "./installer-sources.mjs";

export function cacheJobs(env = process.env) {
  const codex = getAdapter("codex", "macos", "aarch64");
  const claude = getAdapter("claude-desktop", "macos", "aarch64");
  const jobs = [
    { ...codex, id: "codex-windows-x64", format: "msix",
      path: "codex/windows/x64/ChatGPT-x64.msix",
      sourceUrl: "https://persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix" },
    { ...codex, id: "codex-windows-license", format: "xml", maxSize: 8 * 1024 ** 2,
      path: "codex/windows/x64/ChatGPT-License.xml",
      sourceUrl: "https://persistent.oaistatic.com/codex-app-prod/ChatGPT-License.xml" },
    { ...codex, id: "codex-macos", path: "codex/macos/ChatGPT.dmg" },
    ...["x64", "arm64"].map(arch => ({
      ...getAdapter("claude-desktop", "windows", arch === "x64" ? "x86_64" : "aarch64"),
      id: `claude-windows-${arch}`, path: `claude/windows/${arch}/Claude.msix`,
    })),
    { ...claude, id: "claude-macos", path: "claude/macos/Claude.dmg",
      sourceUrl: "https://claude.ai/api/desktop/darwin/universal/dmg/latest/redirect" },
  ];
  return jobs.map(job => ({ ...job, sourceUrl: allowedSource(
    env[`LAUNCHONE_CACHE_${job.id.replaceAll("-", "_").toUpperCase()}_SOURCE_URL`] || job.sourceUrl, job,
  ).href }));
}

export async function readCacheJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function writeCacheJson(file, value) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const pending = `${file}.${randomUUID()}.pending`;
  try {
    const output = await open(pending, "wx", 0o600);
    try { await output.writeFile(`${JSON.stringify(value, null, 2)}\n`); await output.sync(); }
    finally { await output.close(); }
    await rename(pending, file);
  } finally { await rm(pending, { force: true }); }
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function validatePackage(file, job, size) {
  if (job.format === "dmg") {
    if (size < 512) throw new Error("DMG trailer is missing");
    const input = await open(file, "r");
    try {
      const trailer = Buffer.alloc(4);
      await input.read(trailer, 0, 4, size - 512);
      if (trailer.toString("ascii") !== "koly") throw new Error("DMG trailer is invalid");
    } finally { await input.close(); }
  }
  if (job.format === "xml") {
    const xml = await readFile(file, "utf8");
    if (!/^\s*(?:<\?xml[^>]*>\s*)?<License(?:\s|>)/i.test(xml) || !/<\/License>\s*$/i.test(xml)) {
      throw new Error("Windows license is not a complete License XML document");
    }
  }
}

// Guards concurrent callers in one process; CLI invocations also use kernel flock.
const active = new Set();
export async function withCacheLock(root, task) {
  const key = resolve(root);
  if (active.has(key)) return false;
  active.add(key);
  try { return await task(); }
  finally { active.delete(key); }
}

export async function synchronizeCache(root, {
  jobs = cacheJobs(), request = fetch, log = console.log, now = Date.now,
} = {}) {
  if (!isAbsolute(root || "")) throw new Error("Configure an absolute LAUNCHONE_DOWNLOAD_CACHE_DIRECTORY");
  return withCacheLock(root, async () => {
    const results = [];
    for (const job of jobs) {
      const file = join(root, job.path);
      const stateFile = join(root, ".state", `${job.id}.json`);
      const pending = join(dirname(file), `.download-${randomUUID()}.pending`);
      try {
        await mkdir(dirname(file), { recursive: true, mode: 0o755 });
        for (const entry of await readdir(dirname(file), { withFileTypes: true })) {
          if (entry.isFile() && /^\.download-[a-f0-9-]{36}\.pending$/.test(entry.name)) {
            await rm(join(dirname(file), entry.name));
          }
        }
        const state = await readCacheJson(stateFile);
        const intact = state?.sha256 && (await stat(file).catch(() => null))?.size === state.size
          && await digest(file) === state.sha256;
        const previous = intact && state.entryUrl === job.sourceUrl ? state : null;
        const downloaded = await downloadOfficial(job, job.sourceUrl, pending, { request, previous });
        let status = "unchanged";
        if (!downloaded.unchanged) {
          await validatePackage(pending, job, downloaded.size);
          if (!intact || state.sha256 !== downloaded.sha256) {
            await chmod(pending, 0o644);
            await rename(pending, file);
            status = "updated";
          }
          await writeCacheJson(stateFile, { ...downloaded, entryUrl: job.sourceUrl, checkedAt: now() });
        } else {
          await writeCacheJson(stateFile, { ...state, checkedAt: now() });
        }
        const result = { package: job.id, status };
        results.push(result);
        log(JSON.stringify(result));
      } catch {
        const result = { package: job.id, status: "failed" };
        results.push(result);
        log(JSON.stringify(result));
      } finally { await rm(pending, { force: true }); }
    }
    return { ok: results.every(r => r.status !== "failed"), results };
  });
}

export function runCacheCommand(root, args = []) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), root, ...args], { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", code => resolveRun(code === 0));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = process.argv[2] || process.env.LAUNCHONE_DOWNLOAD_CACHE_DIRECTORY;
    if (!isAbsolute(root || "")) throw new Error("Configure absolute cache directory");
    await mkdir(root, { recursive: true, mode: 0o755 });
    if (!process.argv.includes("--locked")) {
      // A kernel-owned lock survives neither process termination nor reboot.
      const child = spawn("flock", ["--nonblock", "--no-fork", "--conflict-exit-code", "75", join(root, ".cache.lock"),
        process.execPath, fileURLToPath(import.meta.url), root, "--locked"], { stdio: "inherit" });
      child.once("error", () => { console.error("Cache synchronization requires util-linux flock"); process.exitCode = 1; });
      child.once("exit", code => { process.exitCode = code ?? 1; });
    } else {
      process.exitCode = (await synchronizeCache(root)).ok ? 0 : 1;
    }
  } catch {
    console.error("Installer cache could not start; check its directory and official source configuration");
    process.exitCode = 1;
  }
}
