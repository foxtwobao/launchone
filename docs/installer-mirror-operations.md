# 官方安装包镜像部署与运行

## GitCode 镜像

GitHub Actions 的 **Mirror official installers to GitCode** 每 6 小时检查一次，也可以手动从 `main` 运行。工作流复用 `desktop-release` 的 `GITCODE_RELEASE_REPOSITORY` 和 `GITCODE_TOKEN`。由 GitHub runner 访问 OpenAI 和 Anthropic 的官方下载入口。GitCode 接收原始 DMG 附件，供客户端直接下载。

任务跳过未变化的内容，将新 DMG 上传到 GitCode 的镜像预发布，匿名下载核对大小和 SHA-256，再推进 `installers-production` 分支的 `installers.json`。某个来源失败时保留该组合的旧清单。

当前镜像覆盖 Codex 的 Apple Silicon 和 Intel 包，以及 Claude 的通用包。Windows 镜像待单独启用。首次同步成功后，在 LaunchOne 服务环境设置 `LAUNCHONE_GITCODE_INSTALLER_REPOSITORY=foxtwobao/launchone-releases` 并重建服务。支持新清单的桌面版通过原安装接口查询，再直接从 GitCode 下载；安装前在本机检查 SHA-256、官方签名、发布者、应用身份、实际架构及系统要求。

旧客户端继续读取本地镜像清单。迁移时先保留旧镜像配置，待使用新桌面版的客户端完成迁移后再停用旧定时任务。首次试运行时核对每种真实 DMG 的匿名完整下载和 Range 续传，再在相应 Mac 上通过 LaunchOne 完成安装。

## 本地镜像兼容路径

镜像代码已接入服务端、同步任务和客户端。部署域名、存储目录及 GitHub 校验凭据后才会产生可下载的清单；仓库中的配置模板不表示服务已上线。macOS / Windows 的原生校验和安装仍需在对应系统验收。

## 当前范围

- macOS：Codex / ChatGPT 与 Claude 的官方完整 DMG，按 Intel / Apple Silicon 请求清单；Universal 包需包含请求的架构。
- Claude Windows：与 Codex 类似，LaunchOne 根据本机架构打开 `downloads.agentone.work` 上的官方 MSIX，由用户手动安装，不经过安装包镜像清单。原有自动安装镜像适配器因发布者精确固定及完整安装依赖尚未验收，继续保持禁用。
- Codex Windows x64：LaunchOne 打开 `downloads.agentone.work` 上的 MSIX 和离线许可证，由用户手动安装；清单接口仍返回不支持。Windows ARM64 暂不提供此入口。
- LaunchOne 首期发行目标仍为 macOS Universal 和 Windows x64；协议中的 Windows ARM64 能力不代表已经发行或验收 ARM64 客户端。

镜像校验来源、官方签名、应用身份、包内版本、架构、系统要求和完整性；不维护每个上游版本的 TokenOne 兼容白名单，不逐版人工放行。TokenOne 配置时复用连接验证，用户遇到连接问题可重新连接。

## Codex Windows x64 离线安装

点击 Codex 的「安装」后，LaunchOne 会在后台将离线许可证保存到 Windows「下载」文件夹，并只在浏览器打开 MSIX 下载链接。将 MSIX 也保存到该文件夹。按 OpenAI 的 Windows 离线部署方式，在该目录打开管理员 PowerShell：

```powershell
Add-AppxProvisionedPackage -Online -PackagePath .\ChatGPT-x64.msix -LicensePath .\ChatGPT-License.xml -Regions all
```

安装后如未出现在开始菜单，注销并重新登录 Windows，再回到 LaunchOne 点「重新检测」。此入口不依赖 LaunchOne 安装包清单服务。

## Claude Windows 手动安装

点击 Claude 的「安装」后，LaunchOne 按本机架构在浏览器打开自有下载域名上的官方 MSIX：

- x64：`https://downloads.agentone.work/claude/windows/x64/Claude.msix`
- ARM64：`https://downloads.agentone.work/claude/windows/arm64/Claude.msix`

运行下载的官方安装包，按 Windows 的提示完成安装，再回到 LaunchOne 点「重新检测」，登录 IDONE 后即可继续连接 TokenOne。打开下载入口不代表安装成功，LaunchOne 不会提前配置应用。此入口不需要 Codex 的离线许可证；Windows 若提示缺少依赖，需按系统提示处理。这条手动路径没有完成离线依赖验收，不能宣称完整离线安装。macOS 继续使用镜像校验和安装流程。

### 每天 01:00 自动缓存与 Caddy

手动下载缓存现已覆盖六个固定地址：Codex Windows x64 MSIX 和离线许可证、
Codex Mac DMG、Claude Windows x64 / ARM64 MSIX、Claude Mac DMG。客户端和浏览器
从自有域名读取缓存，Caddy 不再反向代理官网文件。下面的“原生校验镜像”
是 macOS 自动安装所用的另一条流程；手动缓存不替代它，也不会开启禁用的
Windows 自动安装适配器。Mac 客户端当前不会自动使用这些新增手动 DMG 地址。

同步检查完整传输、大小、SHA256、MSIX ZIP 头、DMG 尾部标记和许可证 XML；
没有在服务器运行安装包，也不声称完成原生发布者签名与离线依赖验收。
手动安装时由目标操作系统检查信任。下载成功后原子替换文件，失败保留已有版本，
并继续同步其他包。首次失败的对应地址返回 404，而不是临时回源。

已有文件与状态哈希一致时使用 ETag / Last-Modified 条件请求，官网返回 304 就不
下载文件正文；不支持这些响应头的官网可能仍需下载后比较哈希。不承诺每天“零回源
流量”，也不会减少用户从下载服务器取文件的出口流量。每次更新最多额外占用一个
候选包的空间；固定目录仅保留当前文件，没有历史版本备份。

#### Docker 部署

`deploy/compose.yml` 增加独立 `installer-cache` 服务，使用与登录服务相同的新镜像，
不读取登录凭据，也不暴露端口。部署前在 Compose 文件所在目录准备持久化目录：

```bash
sudo install -d -m 0755 -o 1000 -g 1000 ./data/manual-downloads
docker compose up -d installer-cache
docker compose logs --tail=100 installer-cache
```

首次启动立即执行，之后严格按北京时间每天 01:00 调度，与宿主机和容器时区无关。
关机错过的当天任务会在下次启动补跑；任务起始状态持久化，同一天重启不会反复回源。
失败后下一天再试，需要立即重试时执行：

```bash
docker compose exec installer-cache node scripts/cache-installers.mjs /cache
```

如果下载服务器需要出站代理，在 Compose 的 `.env` 设置
`LAUNCHONE_CACHE_HTTPS_PROXY`（可选 `LAUNCHONE_CACHE_HTTP_PROXY`）。
容器中的 `127.0.0.1` 指向容器自身，代理地址必须能从容器访问。
缓存 worker 镜像使用 Node.js 24（环境代理要求 24.5+）。

把相同宿主机目录只读挂载到 Caddy 容器：

```yaml
volumes:
  - /实际路径/data/manual-downloads:/var/lib/launchone/manual-downloads:ro
```

使用 `deploy/Caddyfile.downloads.example` 的 `@manualInstallers` 和对应 `handle`
替换原来的 Codex / Claude 回源代理，保留已有 TLS 配置
（如 `import agentone_cloudflare_tls`）。不要同时保留原来的相同路径代理规则。
Caddy 只暴露六个文件；`.state`、锁和临时文件均不可访问。文件支持 GET、HEAD、
Range，请检查新包下载、HEAD、断点续传以及未授权路径 404。

#### Caddy 与 LaunchOne 在不同服务器

不同宿主机的目录映射不共享。缓存仍放在 LaunchOne 服务器的
`/opt/launchone/data/manual-downloads`。在该服务器增加只读文件源站：

```yaml
  installer-files:
    image: caddy:2
    restart: unless-stopped
    ports:
      - "10.60.0.1:55401:80"
    volumes:
      - /opt/launchone/data/manual-downloads:/srv:ro
      - /opt/launchone/Caddyfile.cache-origin:/etc/caddy/Caddyfile:ro
```

将 `deploy/Caddyfile.cache-origin` 放到宿主机上述配置路径，`installer-cache`
的目录映射使用 `/opt/launchone/data/manual-downloads:/cache`。
`10.60.0.1` 示例来自现有 LaunchOne 端口配置，应换成实际可被公网 Caddy 访问的
LaunchOne 主机内网 IP；主机上必须有这个地址。防火墙只允许 Caddy 主机访问 55401，
使用可信内网或加密隧道，不开放公网文件端口。

公网 Caddy 使用 `deploy/Caddyfile.downloads.remote.example` 的配置，保留已有
`import agentone_cloudflare_tls`，六个路径保持原样转发到
`http://10.60.0.1:55401`。它不需要挂载缓存目录，也不直接回源官网。
源站同样只暴露六个文件，不暴露状态或临时文件。55400 仍是登录/API 服务端口，
不能代替这里的 55401 文件源站。

#### 宿主机 systemd 部署（与 Docker worker 二选一）

安装 Node.js 24.5+ 与 util-linux `flock`。将
`deploy/download-cache.env.example` 放到 `/etc/launchone/download-cache.env`，
准备 `/var/lib/launchone/manual-downloads`，赋予 `launchone` 用户写权限及 Caddy
用户读权限。按实际代码和 Node 路径调整
`deploy/launchone-download-cache.service`，安装同名 service / timer 后执行：

```bash
sudo systemctl daemon-reload
sudo systemctl start launchone-download-cache.service
sudo systemctl enable --now launchone-download-cache.timer
sudo systemctl list-timers launchone-download-cache.timer
journalctl -u launchone-download-cache.service
```

timer 显式使用 `Asia/Shanghai`，每天 01:00 运行，错过后补跑。手动 CLI
与调度使用同一个内核文件锁，退出、崩溃或重启自动释放；不要使用内部的 `--locked`
参数绕过它。原来的 `mirror-claude-windows.mjs` 仅保留旧单文件兼容入口，
不要与新缓存任务同时写同一个目录。

官网路径更新时可设置对应的 `LAUNCHONE_CACHE_<ID>_SOURCE_URL`，ID 为日志中的
包名转大写并将连字符换为下划线，例如
`LAUNCHONE_CACHE_CLAUDE_MACOS_SOURCE_URL`。只允许适配器已有的官方 HTTPS 主机。
Docker 可在 worker 的 `environment` 显式添加这些可选覆盖。Claude 官网可能返回
403 验证页，脚本会拒绝发布该页面；需要解决服务器出口或确认新的官方入口，
不会绕过验证。日志只输出包名和 updated / unchanged / failed，不记录上游响应或密钥。

## 原生校验镜像的一次性部署

1. 将代码和 Node 依赖安装到服务机器；同步任务要求 Node.js 22.12+、`flock` 和 `unzip`。提供足够的磁盘空间保存各架构当前版、上一版、7 天保留期旧包和候选包。
2. 建立安装包根目录，例如 `/var/lib/launchone/installers`。同步任务用户可写，HTTP 服务用户只读。使用同一 Unix 用户/组或配置读取权限；现有 HTTP 服务的只读文件系统保护可以保留。
3. 在 HTTP 服务环境中填写以下两项；两者必须同时设置，或同时留空禁用镜像：

   ```dotenv
   LAUNCHONE_DOWNLOAD_BASE_URL=https://downloads.example.com
   LAUNCHONE_INSTALLER_DIRECTORY=/var/lib/launchone/installers
   ```

4. 参照 `deploy/Caddyfile.downloads.example`，分别配置服务域名和下载域名。下载入口只代理 `/downloads/files/*`、`/updates/files/*`，保留原路径；服务入口提供 API。替换域名、上游监听地址，签发 HTTPS 证书，验证大文件及 Range 请求。下载 Caddy 可以单独部署，但必须能访问同一 HTTP 服务。
5. 将 `.github/workflows/verify-installers.yml` 和校验脚本提交到目标 GitHub 仓库的受保护分支。同步任务仅接受该分支的预期提交、workflow 和具体运行记录；分支未保护会拒绝验证。macOS / Windows runner 只检查候选包，不运行其中的应用或安装器，不使用 LaunchOne 发布签名密钥。
6. 将 `deploy/installers.env.example` 复制到 `/etc/launchone/installers.env`，限制为运维用户读取。填写实际仓库、受保护分支和该仓库专用 GitHub 凭据。凭据需要 Actions 读写（触发、查询运行及读取报告）及 Contents 读取（查询分支）；只放同步任务环境中。Lab / production 分别使用自己的目录、环境文件及域名。
7. 按实际部署路径和运行用户调整 `deploy/launchone-installers.service`，再安装 service 和 timer。模板默认 `/opt/launchone`、`launchone` 用户及 `/usr/bin/node`，不是当前开发目录。安装后执行：

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl start launchone-installers.service
   sudo systemctl enable --now launchone-installers.timer
   ```

首次同步立即运行，之后每 6 小时执行；关机错过的计划在开机后补跑。手动运行可以使用 `node --env-file=/etc/launchone/installers.env scripts/sync-installers.mjs`，或在已加载环境变量的 shell 执行 `npm run installers:sync`。手动运行与定时任务使用同一文件锁。

客户端只编译服务域名，无需编译下载域名。下载域名迁移时修改服务端配置；未完成任务会在旧地址失效后重新获取清单，只有同一内容哈希才继续已有部分文件。

## 发布与故障处理

服务从 `manifests/<app>/<platform>/<arch>.json` 读取当前清单，从 `files/` 提供不可变安装包。`jobs/` 和 `pending/` 保存可恢复的校验任务，文件旁的验证报告可用于审计；这些目录不作为文件下载入口暴露。

通过 `journalctl -u launchone-installers.service` 查看每个应用、平台和架构的同步结果。下载失败、原生验证失败、GitHub 排队超时或身份不匹配时继续提供已有版本；首次尚未成功则返回 `503 INSTALLER_UNAVAILABLE`。未知组合及 Codex Windows 返回 `404 INSTALLER_UNSUPPORTED`，客户端不跳转海外下载站。

原始包先完整落盘并校验，再切换清单。当前版和上一版保留，退出清单的其他版本至少保留 7 天；清理与同步共用锁。下载文件使用 SHA256 强 ETag，支持 `HEAD`、`Range` 和 `If-Range`。清单缓存 60 秒，版本文件长缓存。

官方入口路径变化时更新内置适配器，或通过同步任务环境中的受限来源 URL 配置更新路径；允许的主机仍由代码中的适配器约束。官方发布者身份变化需更新固定身份并重新验证。用户无需手动下载、上传或切版本。

## 最小上线验收

- 未登录 IDONE 的客户端可获取清单、下载安装包；错误架构或过低系统版本在下载前被拒绝。
- 从下载域名下载、暂停和续传；中断重启、发布新版和返回 `200/206/416/404` 时不混合内容；篡改包在安装前被拒绝。
- GitHub 校验报告绑定同一候选 SHA256 与任务；错误 run、ref、提交、attempt、环境或过期报告都不发布。
- 在不能访问官方下载域名的目标系统上完成安装、重新检测、打开；记录必要的系统授权和依赖。Windows 完整安装条件验证通过之前继续保持该组合不可用。
