# LaunchOne 安装、更新与发布方案

修订日期：2026-11-16。状态：本次确定的目标方案，尚未全部实现。本文取代原来的自建 Codex / Claude 镜像方案；现有代码、工作流和部署模板需要按本文改造，不能把下面的目标行为当成已经上线。

## 1. 用户最终怎么用

用户在 LaunchOne 里点按钮，就能安装、打开和更新 Codex / Claude，并选择 TokenOne 或官方订阅。正常流程不需要终端、不需要选安装文件，也不需要填写模型地址和 Key。

| 情况 | 用户操作 |
| --- | --- |
| 没装 Codex / Claude | 点击“安装”，程序自动选包、下载、校验并安装 |
| 已安装 | 主按钮始终是“打开”，无需先登录 LaunchOne |
| 想用 TokenOne | 登录 IDONE，点击 TokenOne，自动取 Key、备份、配置和验证连接 |
| 想用官方订阅 | 点击订阅，由原应用处理官方账号登录和订阅状态 |
| Codex / Claude 有新版 | 点击卡片上的“更新到 ××”，可以稍后更新 |
| LaunchOne 自己有新版 | 使用 LaunchOne 自己的更新入口，确认后安装 |

首次安装和检查更新不要求登录 IDONE。安装、更新和切换使用方式分别处理；应用升级不主动切换账号或接入方式，不清理会话历史。

首次开放一种平台组合时完成真实安装及 TokenOne 任务验收。以后不维护逐个上游版本的兼容白名单，不要求每次上游更新都人工放行；正常校验后跟进，具体兼容问题发生后再修复。

## 2. 整体结构

```text
LaunchOne 客户端
  ├─ LaunchOne 服务：登录、取 Key、下发配置、更新和安装包清单
  ├─ GitCode Release：LaunchOne 正式安装包、更新包，以及 Codex / Claude 官方安装包
  └─ 原应用配置好后直接请求 TokenOne 模型

手动打包 LaunchOne → 校验并发布到 GitCode Release → 切换更新清单
手动执行 GitHub Actions 同步 Codex / Claude 官方 macOS、Windows 安装包及 Codex 离线许可证 → 校验 GitCode 下载 → 切换安装清单
main 更新服务代码 → 自动发布 DockerHub 镜像 → Komodo 部署
```

LaunchOne 服务读取 GitCode 清单，桌面端直接从 GitCode 下载并在本机校验安装包。

下载检查失败不应阻止打开已安装应用，或使用已有 TokenOne 配置。模型请求仍由原应用直接发送到 TokenOne，不经过下载服务。

## 3. Codex / Claude 的下载来源

同步任务直接从 OpenAI 和 Anthropic 获取官方 DMG，保留原始字节。GitCode 上的附件以 SHA-256 标识，匿名下载核对大小和 SHA-256 后才进入镜像清单。安装前由 LaunchOne 在本机检查官方签名和发布者。

| 本机系统和芯片 | Codex | Claude |
| --- | --- | --- |
| Mac M 系列 | 官方 Apple Silicon DMG | 官方通用 DMG |
| Mac Intel | 官方 Intel DMG | 官方通用 DMG |
| Windows | 镜像待启用 | 镜像待启用 |

Claude 的 Mac 包是 Universal，同一文件支持 Intel 和 M 系列。客户端识别机器原生架构，不能只看当前进程架构；通过 Rosetta 运行的 M 系列 Mac 仍选择 ARM 包。没有对应架构时提示暂不可用，不猜测其他架构。

GitCode 镜像清单记录安装包的架构入口、大小和 SHA-256。实际架构、版本和最低系统要求在客户端读取包内信息确认，所以这份清单仅用来下载安装包，暂不用于判断原位置升级是否可用。配置与迁移见 [安装包镜像部署](installer-mirror-operations.md)。

## 4. 首次安装

1. 检测已有桌面应用，读取身份、安装类型、安装位置和版本。检测失败提示重试，不能直接当成“未安装”；CLI 存在也不代表桌面应用已安装。已有应用先判断是否支持原地升级，不能因为升级方式不支持就按新装处理。
2. 读取镜像信息，按系统与原生芯片自动选包。清单有最低系统版本时提前检查，安装前再核对包内要求；缺少字段时不能假装已经确认兼容。
3. 下载到用户私有缓存目录，显示进度，支持取消、重试和断点续传。
4. 完成后检查大小、SHA256、应用身份、芯片、系统要求、官方签名和发布者。macOS 使用系统签名与安全检查；Windows 使用受信任签名和精确包身份，不能只搜索发布者名称里的公司名。
5. macOS 从完整 DMG 安装应用；Windows 使用完整 MSIX 交给系统安装。需要管理员权限时请求系统授权，不绕过系统策略，不把联网引导器当成完整包。
6. 安装完成后重新检测，成功才显示“打开”；取消、失败、需要重启分别显示实际状态。

新装优先使用用户可写的标准位置；升级沿用已有合法安装位置，避免装出第二份。Mac 下载前检查目标目录是否可写，不可写时先说明需要管理员授权，后续通过系统 Finder 安装交互在原位置替换；取消或无法授权则保留原应用。不为了避开权限而改装到另一个目录，也不新增常驻提权服务。

下载不携带 IDONE Token 或 TokenOne Key；重定向限制为 HTTPS、公网地址和有限次数，不访问本机、内网或向目标转发业务凭据。

## 5. Codex / Claude 的更新

### 自动发现，点击升级

LaunchOne 启动时检查，每天最多自动检查一次，并保留手动“检查更新”。只读取小文件，不提前下载完整安装包。失败时显示暂时无法检查，不误报“已是最新版本”。未安装应用点击安装时仍立即获取信息，不受每日检查间隔限制。

镜像版本比本机新且已有安装支持原地升级时，在应用卡片上显示“更新到 ××”，主按钮仍保留“打开”。相同版本不重复升级，本机更新时不降级。Windows 比较 MSIX 四段包版本，macOS 比较应用版本和构建号；不能拿 Codex 内部版本与 Windows 包版本直接比较。无法可靠比较时不自动判定可升级。

Windows 只对包族标识（由包名称和发布者确定）与目标匹配的已有 MSIX 安装提供升级。旧 EXE 安装、其他包身份或无法确认类型的安装保留“打开”，说明需使用原应用的更新方式；不拿新 MSIX 当作原地升级，不自动迁移格式、卸载旧版或另装一份。

用户点击更新后：

1. 先确认现有安装类型支持升级；Mac 检查原位置写权限，不可写时说明系统授权及安装交互，用户继续后再下载。复用首次安装的下载与校验流程，下载完整新版包。
2. 安装前提示保存工作、退出原应用，可以稍后；不强制杀进程，不在任务进行中替换文件。
3. 再次读取实际版本和运行状态。原应用已自行升级到同版或更新版就跳过；有其他安装进行中时不并行执行，文件被占用则提示稍后重试。
4. macOS 目录可写时，在同一安装位置暂存、验证新版，保留旧应用直到替换成功，文件替换失败恢复旧应用；不可写时通过系统 Finder 安装交互完成原位置替换，取消或失败则不报告升级成功。Windows 安装前再次核对包族标识，通过系统升级同一包身份，不预先卸载；系统升级失败如实报告，不承诺一定自动回滚。
5. 重新检测实际版本，成功后提供“打开”。失败不自动卸载重装、不清用户数据，也不提前显示成功。

升级只处理应用文件。LaunchOne 不清理或迁移官方登录、会话数据库、项目列表及用户配置；上游应用自身的数据迁移仍由上游决定。升级后读取实际接入状态，TokenOne 配置失效时提供已有“重新连接”入口，不静默切换账号。

### 原应用自身更新保持原状

通过镜像安装，不会让原应用的内置更新也改走镜像。官方更新在国内失败时，用户可以回到 LaunchOne 点击升级。

GitCode 镜像提供官方完整安装包。

两种更新可能碰到一起，所以安装前必须复检并处理系统包占用错误。Claude 官方也提示外部部署与应用自动更新可能产生注册冲突；不替用户修改企业更新策略，不用卸载清数据来自动修复。见 [Claude Windows 部署说明](https://support.claude.com/en/articles/12622703-deploy-claude-desktop-for-windows)。

## 6. 断点续传与镜像换版

镜像清单可以切到新版本。安装任务使用绑定了内容 SHA-256 的 GitCode Release 地址。

- 每次任务保存清单快照、架构、大小和 SHA-256，部分文件保存在用户私有缓存目录。同一任务只允许一个写入者。
- GitCode 续传使用 Range，校验 `206` 的范围和总大小，完成后验整包 SHA-256。本地镜像兼容路径继续使用 SHA-256 对应的强 ETag 和 If-Range。
- 下载地址失效时重新读取清单。内容变化就开始新任务，不把新版字节拼到旧文件。
- 文件存在不等于可信，安装前仍验证完整文件；下载恢复不自动重复启动安装器。磁盘不足明确提示，下载不能超过声明大小与合理上限。
- 安装成功后清理缓存，超过 7 天未使用的未完成任务可清理，正在使用的文件不清理。

镜像故障保留“打开”和重试入口。某个组合的同步失败时，继续返回其上一份有效清单。

## 7. LaunchOne 自己的发布与更新

### 一处版本号，手动发布两端

以 `package.json.version` 为唯一版本来源，打包脚本自动同步或生成 Tauri / Cargo 所需版本，并检查成品版本。维护者不再改多个文件，不在 Docker 中填写“最新版本号”。

正式发布时，修改版本号并合并 main，再手动运行 `Desktop packages`，选择 `production` 和 `all` 并勾选 `publish`。

| 操作 | 结果 |
| --- | --- |
| 正式环境，勾选发布且两端构建成功 | 校验后发布 `v<版本号>` 的正式 GitCode Release 并推进更新清单 |
| 正式环境，只构建一端 | 保留 Actions Artifact 供排查，不推进正式更新 |
| 任一正式平台失败 | 不发布不完整的正式 Release，线上继续提供已有版本 |
| Lab 构建 | 使用 Lab 身份、密钥和内网更新服务 |
| main 服务代码更新 | 延续现有 DockerHub 自动发布，不自动打桌面安装包 |

正式发布固定同一提交，两端文件、版本和签名齐全后才发布。正式 tag 和附件发布后不覆盖，修复提高版本号重新打包；并发或重复发布同一版本只能有一个成功。

Release 包含 macOS Universal `.dmg`、更新 `.app.tar.gz` 及签名，Windows x64 `.exe` 及更新签名，以及 SHA-256 清单。GitCode 写入令牌由 GitHub 发布任务使用，发布标签建立在独立公开仓库的提交上。

macOS 正式包继续签名、公证，复用 Botone 在用的苹果材料。Windows 继续允许没有系统代码签名证书时构建，但两端的 LaunchOne 更新签名始终必需。LaunchOne 更新私钥与苹果、Windows 系统签名证书用途不同，单独保管。

### GitCode 提供下载，LaunchOne 服务提供版本查询

发布任务先检查成品及 Tauri 签名，再从公开地址重新下载并核对大小与 SHA-256。两端通过后，更新 GitCode `main` 分支上的 `latest.json`。正式服务启动时读取该清单，之后每 5 分钟刷新，使用缓存和条件请求。刷新失败时继续返回进程内上一份有效清单，首次读取失败时告知客户端暂时不可用。

用户从 LaunchOne 原更新接口获取版本信息，然后直接下载 GitCode Release 附件并用内置公钥验签。首次安装使用正式服务的 `/download` 页面，该页面读取同一份清单的 `downloads`，提供 macOS DMG 和 Windows EXE 的直接下载。GitCode 凭据保存在 GitHub Actions，读取清单和下载安装包均使用公开地址。

Lab 继续通过服务机的本地更新清单和文件目录分发，使用 Lab 自己的签名和应用标识。

## 8. 维护者配置什么，分别放在哪里

以下是改造后的配置约定。日常使用 Docker 环境变量，改完重新创建容器生效，不维护服务端 JSON 文件，不手工搬安装包。

### GitHub：打包与签名

| 位置 | 配置内容 | 从哪里来 |
| --- | --- | --- |
| `desktop-release` Variables | `LAUNCHONE_SERVICE_URL` | 你部署 LaunchOne 服务的正式 HTTPS 域名 |
| `desktop-release` Variables | `LAUNCHONE_UPDATE_PUBLIC_KEY` | 开发机生成的正式更新密钥对中 `.pub` 的完整内容 |
| `desktop-release` Secrets | `TAURI_SIGNING_PRIVATE_KEY`、有密码时的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 同一密钥对的私钥和密码；TAURI 是现有打包工具的变量前缀 |
| `desktop-release` Secrets | macOS 签名、公证材料 | 复用 Botone 在用的一组；变量名和获取方法见 [打包操作说明](build-and-updates.md) |
| `lab` Secrets | lab 更新私钥及密码 | 使用 lab 自己的密钥；服务地址、公钥继续读取 `config/lab.json` |
| 仓库 Secrets | `DOCKERHUB_USERNAME`、`DOCKERHUB_TOKEN` | DockerHub 用户名和令牌，继续使用已经维护的两项 |

版本、应用身份和官方发布者校验规则随客户端发布。模型、TokenOne 地址、登录参数和镜像根地址从服务器读取，不作为 GitHub 桌面打包变量。

### Komodo / Docker：运行配置

| 配置 | 填什么、从哪里拿 |
| --- | --- |
| `LAUNCHONE_PUBLIC_ORIGIN` | LaunchOne 服务对外的 HTTPS 域名，与对应环境客户端服务地址一致 |
| `IDONE_ISSUER` | IDONE 的 issuer，复制其公开 OIDC 配置中的值 |
| `LAUNCHONE_CLIENT_ID` | IDONE 后台登记的公开 Client ID；桌面设备登录不配置 Client Secret |
| `LAUNCHONE_TOKENONE_URL` | TokenOne 的 HTTPS 根地址，不加 `/v1`，程序内部处理接口路径 |
| `LAUNCHONE_CODEX_MODEL`、`LAUNCHONE_CLAUDE_MODEL` | TokenOne 对应分组实际可用的模型名称；换模型只改这里 |
| `RESELLER_ORIGIN` | 已有取 Key 服务的根地址 |
| `RESELLER_APP_CREDENTIAL` | 取 Key 服务后台给 LaunchOne 的服务端应用凭证，不是 IDONE Client Secret，不下发客户端 |
| `LAUNCHONE_GITCODE_RELEASE_REPOSITORY` | 正式更新的公开 GitCode 发布仓库，填 `foxtwobao/launchone-releases` |
| `LAUNCHONE_GITCODE_INSTALLER_REPOSITORY` | Codex / Claude 安装包的公开 GitCode 发布仓库，首次同步成功后填 `foxtwobao/launchone-releases` |

以下可选项不填就采用默认行为：

| 可选环境变量 | 默认行为 |
| --- | --- |
| `LAUNCHONE_TOKENONE_PORTAL_URL` | 账号网页复用 TokenOne 根地址，域名确实不同时才填 |

Lab 和正式服务分别使用自己的域名、登录参数、Key 服务凭证和数据卷，不跨环境回退。模型配置改动在重建容器后生效，客户端刷新后用于后续连接，不静默覆盖用户当前接入选择。

Lab 的本地更新继续使用 `LAUNCHONE_UPDATE_MANIFEST_FILE` 和 `LAUNCHONE_UPDATE_ARTIFACT_DIRECTORY`。Codex / Claude 改用镜像后，清理旧官方安装包镜像所用的 `LAUNCHONE_INSTALLER_DIRECTORY` 和同步校验任务配置。

## 9. 现有代码需要做哪些改动

LaunchOne 正式更新与 Codex / Claude macOS 安装包的 GitCode 路径分别见第 7 节和第 3 节。原位置升级仍待接通。

| 部分 | 实施内容 |
| --- | --- |
| 应用升级 | 增加版本比较、更新按钮、退出提示、原位置升级、安装前复检与升级后检测；Mac 下载前检查目录权限，不可写时使用系统安装交互 |
| Windows 识别 | 修正精确包身份及发布者规则，区分 MSIX 与旧 EXE 安装；只升级匹配的包族，处理管理员授权和真实安装错误 |
| 桌面打包 | 自动同步 Tauri 和 Cargo 版本 |
| 部署示例 | 更新 Komodo 可粘贴的 Compose / 环境变量，去掉手工存文件和三项路径配置 |
| 旧镜像实现 | 迁移后删除 Codex / Claude 专用同步脚本、校验 workflow、systemd timer 及其配置；保留 LaunchOne 自己需要的文件分发能力 |

完成 Codex / Claude 的镜像安装和客户端升级后，再清理旧的官方安装包镜像实现和部署配置。保留已有 LaunchOne 客户端使用的更新接口。

## 10. 验收与边界

| 场景 | 必须确认 |
| --- | --- |
| 自动选包 | Intel、M 系列、Rosetta 都选对；Windows x64 正常，ARM64 另行实机验收后开放 |
| 完整安装 | 包签名、身份、架构、系统要求及管理员授权正确，取消或重启状态如实显示 |
| 下载故障 | 网络中断、重启、镜像换版、错误 Range 和校验失败时保持内容一致 |
| 已有安装和升级 | Windows 匹配包族的 MSIX 可升级，旧 EXE 或其他身份不误当新装；Mac 不可写目录在下载前提示，授权取消不改位置、不误报成功；本机更新不降级，原应用自行更新、包占用及稍后等情况处理正确 |
| 配置和历史 | 升级前后验证接入方式、登录、会话和项目；不主动编辑历史数据库或清数据 |
| 实际任务 | 在无法直连官方下载站的网络完成安装、打开及 TokenOne 任务，不能只用安装成功代替功能成功 |
| LaunchOne 发布 | 两端齐全才推进正式版本；失败不影响线上，lab 不进入生产；lab 单端发布后两端分别返回各自实际版本与文件，不能把旧包标成新版 |
| GitCode 分发 | LaunchOne 和官方镜像均可匿名下载，实际大文件可续传、签名有效 |
| 部署维护 | 重建容器保留数据；GitHub 故障仍提供已有文件；换模型无需重新打客户端 |

镜像覆盖安装主包和整包升级。应用内置更新、Cowork 环境、插件、系统组件或其他按需下载可能仍访问上游，不能宣传所有功能永久离线可用。有实际必需依赖时补充必要流程，不建设通用依赖管理系统。

Codex 的模型配置不代表 ChatGPT 所有聊天模式都切到 TokenOne；Claude 各模式也以实际任务为准。接入范围沿用 [TokenOne 桌面客户端方案](tokenone-desktop-plan.md)，不因换下载源扩大承诺。
