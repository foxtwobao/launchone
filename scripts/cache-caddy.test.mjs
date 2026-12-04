import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { cacheJobs } from "./cache-installers.mjs";

test("Caddy serves all named cache paths, HEAD and Range while hiding state and pending files", {
  skip: !process.env.CADDY_BINARY,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "cache-caddy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));

  const adapted = spawnSync(process.env.CADDY_BINARY, ["adapt", "--config",
    "deploy/Caddyfile.downloads.example", "--adapter", "caddyfile"], { encoding: "utf8" });
  assert.equal(adapted.status, 0, adapted.stderr);
  const config = JSON.parse(adapted.stdout);
  const server = Object.values(config.apps.http.servers)[0];
  const downloads = server.routes.find(route => route.match?.some(match => match.host?.includes("downloads.agentone.work")));
  assert.ok(downloads);
  downloads.match = [{ host: ["127.0.0.1"] }];
  function replaceRoot(value) {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (child === "/var/lib/launchone/manual-downloads") value[key] = root;
      else replaceRoot(child);
    }
  }
  replaceRoot(downloads);
  config.admin = { disabled: true };
  config.apps.http.servers = { test: {
    listen: [`127.0.0.1:${port}`], automatic_https: { disable: true }, routes: [downloads],
  } };
  const configFile = join(root, "caddy.json");
  await writeFile(configFile, JSON.stringify(config));
  for (const job of cacheJobs()) {
    await mkdir(dirname(join(root, job.path)), { recursive: true });
    await writeFile(join(root, job.path), "fixture-installer-bytes");
  }
  await mkdir(join(root, ".state"));
  await writeFile(join(root, ".state", "schedule.json"), "private");
  await writeFile(join(root, "claude/windows/x64/.download-test.pending"), "private");
  const child = spawn(process.env.CADDY_BINARY, ["run", "--config", configFile], { stdio: "ignore" });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      child.kill();
      await closed;
    }
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      ready = (await fetch(`${base}/not-public`, { signal: AbortSignal.timeout(500) })).status === 404;
      if (ready) break;
    } catch {}
    await delay(25);
  }
  assert.ok(ready, "Caddy did not start");
  for (const job of cacheJobs()) {
    const response = await fetch(`${base}/${job.path}`);
    assert.equal(response.status, 200, job.path);
    assert.equal(await response.text(), "fixture-installer-bytes");
    assert.equal((await fetch(`${base}/${job.path}`, { method: "HEAD" })).status, 200);
  }
  const path = cacheJobs()[0].path;
  const partial = await fetch(`${base}/${path}`, { headers: { Range: "bytes=0-6" } });
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), "fixture");
  for (const privatePath of [".state/schedule.json", "claude/windows/x64/.download-test.pending", "caddy.json", "claude/windows/x64/other.msix"]) {
    assert.equal((await fetch(`${base}/${privatePath}`)).status, 404, privatePath);
  }
  assert.equal((await fetch(`${base}/${path}`, { method: "POST" })).status, 404);
});
