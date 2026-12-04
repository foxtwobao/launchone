import { mkdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { readCacheJson, runCacheCommand, withCacheLock, writeCacheJson } from "../scripts/cache-installers.mjs";

const day = 86400_000;
const offset = 8 * 3600_000;
const hour = 3600_000;

// Latest 01:00 slot in UTC+8, independent of the container's TZ setting.
export function dailySlot(now) {
  return Math.floor((now + offset - hour) / day) * day - offset + hour;
}

export async function runDueCache(root, { now = Date.now, run = runCacheCommand } = {}) {
  if (!isAbsolute(root || "")) throw new Error("Configure an absolute cache directory");
  return withCacheLock(root, async () => {
    const file = join(root, ".state", "schedule.json");
    const slot = dailySlot(now());
    const previous = await readCacheJson(file);
    if (Number.isFinite(previous?.slot) && previous.slot >= slot) return false;
    await writeCacheJson(file, { slot, startedAt: now(), status: "running" });
    try {
      const ok = await run(root);
      await writeCacheJson(file, { slot, completedAt: now(), status: ok ? "complete" : "failed" });
    } catch (error) {
      await writeCacheJson(file, { slot, completedAt: now(), status: "failed" });
      throw error;
    }
    return true;
  });
}

async function work(root) {
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  try {
    while (!stop.signal.aborted) {
      const slot = dailySlot(Date.now());
      try { await runDueCache(root); }
      catch { console.error("Installer cache daily run failed; cached packages remain available"); }
      if (stop.signal.aborted) break;
      const wait = Math.max(1000, slot + day - Date.now());
      await delay(wait, undefined, { signal: stop.signal }).catch(error => {
        if (error.name !== "AbortError") throw error;
      });
    }
  } finally {
    process.removeListener("SIGTERM", shutdown);
    process.removeListener("SIGINT", shutdown);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const root = process.env.LAUNCHONE_DOWNLOAD_CACHE_DIRECTORY;
    if (!isAbsolute(root || "")) throw new Error("Configure absolute cache directory");
    await mkdir(root, { recursive: true, mode: 0o755 });
    if (!process.argv.includes("--locked")) {
      const child = spawn("flock", ["--nonblock", "--no-fork", "--conflict-exit-code", "75",
        join(root, ".worker.lock"), process.execPath, fileURLToPath(import.meta.url), "--locked"], { stdio: "inherit" });
      const stop = () => child.kill("SIGTERM");
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      child.once("error", () => { console.error("Installer cache worker requires util-linux flock"); process.exitCode = 1; });
      child.once("exit", code => {
        process.removeListener("SIGTERM", stop);
        process.removeListener("SIGINT", stop);
        process.exitCode = code ?? 1;
      });
    } else await work(root);
  } catch {
    console.error("Installer cache worker configuration is invalid");
    process.exitCode = 1;
  }
}
