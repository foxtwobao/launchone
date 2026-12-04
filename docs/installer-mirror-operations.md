# 官方安装包 GitCode 下载

Codex / Claude 的安装包发布到公开 GitCode 仓库，用户直接从 GitCode 下载。
LaunchOne 服务器仅读取下载清单，不下载、缓存或定时同步安装包。
GitHub Actions 仅保留手动执行，不再定时检查官网。

## 一次性配置

1. 创建并用 README 初始化公开 GitCode 仓库，例如 `foxtwobao/launchone-releases`。
2. 在 GitHub 仓库的 `desktop-release` Environment 配置：
   - Variable `GITCODE_RELEASE_REPOSITORY=foxtwobao/launchone-releases`。
   - Secret `GITCODE_TOKEN`，使用该仓库个人命名空间账号的写入令牌。
3. 在 Actions 中手动执行 **Mirror official installers to GitCode**，选择 `main`。
4. 同步成功后在 Komodo 的 Stack 环境变量填写：

   ```dotenv
   LAUNCHONE_GITCODE_INSTALLER_REPOSITORY=foxtwobao/launchone-releases
   ```

5. 现有 Compose 已声明此变量。重新部署服务，新 Windows 客户端即可查询清单。
   服务器和客户端均不需要 GitCode Token；Token 仅保存在 GitHub Secret。

`LAUNCHONE_GITCODE_RELEASE_REPOSITORY` 管理 LaunchOne 自身发行与更新，
`LAUNCHONE_GITCODE_INSTALLER_REPOSITORY` 管理 Codex / Claude 安装包，两者可以指向同一仓库。

## 手动发布官方安装包

每次需要更新时，手动运行上述 Actions。GitHub runner 从固定官网入口下载原始文件，
不运行安装器，不使用 LaunchOne 发布证书：

| 应用 | 发布内容 |
| --- | --- |
| Codex macOS | Apple Silicon / Intel DMG |
| Claude macOS | 通用 DMG |
| Codex Windows x64 | `Codex-x86_64.msix` 与 `Codex-License.xml` |
| Claude Windows x64 | `Claude-x86_64.msix` |
| Claude Windows ARM64 | `Claude-aarch64.msix` |

Windows 文件名按架构区分，内容仍是官方原始 MSIX。
Release 标签采用 `SHA256(安装包哈希 + ":" + 许可证哈希)`，避免拼接两个完整哈希。
镜像改名不改变官网下载地址或文件内容。切换新清单前需要部署新版服务并更新 Windows 客户端；
新版校验兼容旧标签和旧文件名，旧客户端不支持新地址。
Codex 包和许可证绑定在同一
不可变 Release；任何一个变化都会产生新地址。发布任务检查完整传输、文件格式、
许可证 XML，上传后匿名下载核对大小及 SHA-256，成功才更新
`installers-production` 分支的 `installers.json`。某项失败时保留该项旧清单，
其他成功项可以更新。macOS 保持现有清单与自动安装流程。

这条 Windows 路径提供手动安装文件，没有完成自动安装所需的发布者固定和完整
离线依赖验收；不启用 Windows 自动安装适配器。

## Windows 客户端

新客户端下载入口使用匿名接口：

```text
GET /v1/installer-downloads/codex/windows/x86_64
GET /v1/installer-downloads/claude-desktop/windows/x86_64
GET /v1/installer-downloads/claude-desktop/windows/aarch64
```

接口只返回经过验证的 GitCode 地址，不重定向官网或旧下载域名。尚未发布时返回
503，用户可稍后重试；不支持的应用、平台和架构返回 404。

Claude 在浏览器打开对应架构 MSIX，由用户安装后点「重新检测」。
Codex 先从 GitCode 下载许可证并验证清单大小与 SHA-256，再以 `ChatGPT-License.xml` 保存到用户“下载”目录，
然后打开 MSIX 下载。请将 MSIX 也保存到该目录。按离线部署方式在管理员 PowerShell 执行：

```powershell
Add-AppxProvisionedPackage -Online -PackagePath .\Codex-x86_64.msix -LicensePath .\ChatGPT-License.xml -Regions all
```

如未出现在开始菜单，注销并重新登录 Windows，再回 LaunchOne 重新检测。
安装过程中仍可能需要系统授权或额外依赖。下载入口打开不代表安装完成。

## 撤销旧缓存部署

仅修改仓库不会停止服务器上已经运行的容器或 systemd timer。部署新配置时：

- 在 Komodo 删除 `installer-cache` 和曾额外配置的 `installer-files` 服务，并移除对应旧容器。
- 删除 `manual-downloads` 的缓存目录映射及 `LAUNCHONE_CACHE_*` 环境变量。
- 如果部署过 systemd 缓存任务，执行
  `sudo systemctl disable --now launchone-download-cache.timer`，
  并停止 `launchone-download-cache.service`；旧原生镜像定时器如曾启用，也应执行
  `sudo systemctl disable --now launchone-installers.timer`。
- Caddy 可以删除 Codex / Claude 固定路径缓存规则、只读缓存映射和 55401 源站。
  GitCode 下载不经过 Caddy。保留 LaunchOne 登录/API 代理。
- 旧客户端仍使用固定下载域名，需要先发布并升级 Windows 客户端，再停用旧下载规则。
  可先停同步服务，暂留已有文件供旧客户端过渡；不再拉取新安装包。

旧数据目录不会由应用删除，确认旧客户端下载入口已停用后由维护者自行清理。
`/data:ro` 若还承载旧更新清单或其他文件，可继续保留。

## 旧本地镜像兼容

旧 macOS 客户端仍可使用 `LAUNCHONE_INSTALLER_DIRECTORY` 和
`LAUNCHONE_DOWNLOAD_BASE_URL` 指定的原生校验镜像。`scripts/sync-installers.mjs` 与
校验工作流保留为手动维护工具，不随新部署自动启动或定时运行。
`deploy/Caddyfile.downloads.example` 只用于这些旧文件入口。
GitCode 下载不需要设置这两个本地镜像变量。

## 验收

手动运行 Actions 后检查各架构附件可匿名下载，清单中的大小和 SHA-256 一致。
在 Windows 真机上验证许可证保存、MSIX 下载、系统安装与重新检测。
客户端尚未升级时不会自动改用 GitCode；服务端清单变更不代替客户端发版。
