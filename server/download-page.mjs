import { createHash } from "node:crypto";

const platforms = [
  { key: "macos-universal", name: "macOS 通用版", detail: "Apple Silicon 和 Intel Mac", format: "DMG" },
  { key: "windows-x86_64", name: "Windows x64", detail: "64 位 Intel 和 AMD 电脑", format: "EXE" },
];
const formatSize = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const styles = `
  :root {
    color-scheme: light;
    color: #152239;
    background: #f6f8fc;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: linear-gradient(145deg, #edf3ff, #f6f8fc 60%); }
  main { width: min(920px, calc(100% - 48px)); margin: auto; padding: clamp(42px, 9vw, 104px) 0 40px; }
  h1, h2, p { margin: 0; }
  h1 { font-size: clamp(32px, 6vw, 58px); line-height: 1.13; letter-spacing: -.035em; font-weight: 720; }
  h2 { font-size: 24px; line-height: 1.3; letter-spacing: -.02em; }
  .intro { margin: 16px 0 0; color: #4b5b73; font-size: 16px; line-height: 1.6; }
  .version { margin: 26px 0 10px; color: #38507a; font-weight: 650; font-size: 14px; }
  .platforms { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .platform {
    display: flex; flex-direction: column; align-items: flex-start;
    min-width: 0; padding: clamp(20px, 4vw, 32px);
    background: #fff; border: 1px solid #dbe3f0; border-radius: 16px;
    box-shadow: 0 4px 16px #17335a0a;
  }
  .platform p { margin-top: 8px; color: #4b5b73; line-height: 1.5; }
  .action { margin-top: 27px; display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
  .button { padding: 11px 16px; border-radius: 8px; background: #2457eb; color: #fff; font-weight: 650; text-decoration: none; }
  .button:hover { background: #1947d2; }
  a:focus-visible { outline: 3px solid #3b69e3; outline-offset: 4px; }
  .file { font-size: 13px; color: #4b5b73; white-space: nowrap; }
  .unavailable { margin-top: 30px; color: #4b5b73; line-height: 1.6; }
  footer { margin-top: 25px; padding-top: 16px; border-top: 1px solid #dbe3f0; }
  footer a { color: #234fb9; font-size: 14px; text-underline-offset: 3px; }
  @media (max-width: 580px) {
    main { width: calc(100% - 32px); }
    .platforms { grid-template-columns: 1fr; }
  }
`;
const styleHash = createHash("sha256").update(styles).digest("base64");
const csp = `default-src 'none'; style-src 'sha256-${styleHash}'; frame-ancestors 'none'; base-uri 'none'`;

function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function platformCard({ key, name, detail, format }, downloads) {
  const installer = downloads[key];
  const action = installer
    ? `<div class="action">
        <a class="button" href="${escapeHtml(installer.url)}">下载 ${name}</a>
        <span class="file">${format} · ${formatSize.format(installer.size / 1_000_000)} MB</span>
      </div>`
    : '<p class="action">该平台暂未提供安装包。</p>';
  return `<article class="platform"><h2>${name}</h2><p>${detail}</p>${action}</article>`;
}

function renderDownloadPage(release, releasesUrl) {
  const installers = release
    ? `<p class="version">正式版 v${escapeHtml(release.version)}</p>
       <section class="platforms" aria-label="选择系统">${platforms.map(platform => platformCard(platform, release.downloads)).join("")}</section>`
    : '<p class="unavailable">暂时无法获取正式版安装包。你可以前往 GitCode 查看发行版。</p>';
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>下载 LaunchOne</title>
    <style>${styles}</style>
  </head>
  <body>
    <main>
      <h1>下载 LaunchOne</h1>
      <p class="intro">在桌面上为 Codex 和 Claude 配置 TokenOne。</p>
      ${installers}
      <footer><a href="${escapeHtml(releasesUrl)}">查看 GitCode 发行版</a></footer>
    </main>
  </body>
</html>`;
}

export function registerLaunchOneDownloads(app, repository, feed) {
  const releasesUrl = `https://gitcode.com/${repository ?? "foxtwobao/launchone-releases"}/releases`;
  async function currentDownloads() {
    const manifest = await feed?.get().catch(() => undefined);
    if (!manifest?.downloads || Object.keys(manifest.downloads).length === 0) return undefined;
    return { version: manifest.version, downloads: manifest.downloads };
  }

  app.get("/download", async (_req, res) => {
    const release = await currentDownloads();
    if (release) res.set("Cache-Control", "public, max-age=60");
    res.status(release ? 200 : 503).set("Content-Security-Policy", csp).type("html")
      .send(renderDownloadPage(release, releasesUrl));
  });

  app.get("/v1/downloads/launchone", async (_req, res) => {
    const release = await currentDownloads();
    if (!release) return res.status(503).json({ error: "APP_SERVICE_UNAVAILABLE", retryable: true });
    res.set("Cache-Control", "public, max-age=60").json(release);
  });
}
