# 应用岛

> 本仓库是应用岛**公开发布与应用目录仓库**：只保存签名安装包、更新清单、签名静态配置、官方应用源与第三方应用提交；应用岛源码位于私有源码仓库，不在此仓库保存。飞牛商城 5.9.2 及后续版本继续通过本仓库 `update/` 与 `toolbox/` 兼容路径获取新版本和更新。


**应用岛 6.1.0** 提供无需 root 的**标准版**（普通权限 `run-as=package`）和含受控 root 采集进程的**高级版**。6.1.0 标准版内置应用内自动更新：从 5.9.2 或 5.9.5 标准版可在线下载、校验并替换脚本/页面，失败自动回滚，不再依赖飞牛应用中心本地 FPK 更新入口。标准版提供应用列表、第三方应用源、首页导航、端口映射、网络诊断、系统监控；应用列表支持点击安装第三方应用（声明式应用由应用岛安装，外部 FPK 应用自动调用飞牛应用中心本地安装接口）。高级版另外提供端口扫描、存储空间分析与硬盘 SMART 等 root 能力。

| 设备架构 | 标准版（无需 root） | 高级版（含 root 采集） |
|---|---|---|
| x86-64（Intel、AMD） | [6.1.0 标准版](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-6.1.0-standard-x86.fpk) · [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-6.1.0-standard-x86.fpk) | [5.9.5 高级版](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-advanced-x86.fpk) · [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-advanced-x86.fpk) |
| ARM64 | [6.1.0 标准版](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-6.1.0-standard-arm.fpk) · [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-6.1.0-standard-arm.fpk) | [5.9.5 高级版](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-advanced-arm.fpk) · [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-advanced-arm.fpk) |

6.1.0 标准版为分架构签名包，高级版为 5.9.5 分架构签名包。下载后可对照 [SHA-256 校验值](update/packages/SHA256SUMS.txt)。6.1.0 标准版说明见 [docs/store-6.1.0.md](docs/store-6.1.0.md)；5.9.5 标准版说明见 [docs/store-5.9.5-standard.md](docs/store-5.9.5-standard.md)。

### 飞牛商城初始版本（5.9.2）与统一高级版升级说明

- **飞牛商城上架成功的初始版本为 5.9.2**，仅作为应用商城首次安装入口保留：`update/packages/fn-port-relay-5.9.2-standard-all.fpk`（277385 字节，SHA-256 `358498a04a5679e2ad62eca0659ca68b9f7fad457b2dec5a40c7ca93679ae031`）。备份记录见 [docs/store-5.9.2.md](docs/store-5.9.2.md)。**5.9.2 基础版不再发布更新**；5.9.5 起另行提供无需 root 的标准版完整包。
- **为什么在商城的 5.9.2 里点击更新不能直接升级到 root 版本**：商城安装的应用在飞牛应用中心登记为 `manualInstall=false`，应用中心拒绝用本地 FPK 更新这类应用：`download/status` 返回 `installedInfo.canUpgrade=false`，`update/info` 返回 `10371 本地应用不允许更新`；同时 5.9.2 包内自带的更新逻辑也只接受普通权限标准包，不能直接替换为 root 包。这是已安装 5.9.2 代码和飞牛应用中心的限制，远程更新配置无法绕过。
- **5.9.2 迁移到 5.9.5（保留应用数据）**：
  1. 先备份重要配置（端口映射、已安装应用、设置等）。
  2. 打开飞牛应用中心 → 应用岛 → 卸载，数据处理方式选择 **保留应用数据（推荐）**。
  3. 在飞牛应用中心选择 **手动安装**，上传对应架构的 5.9.5 标准版 FPK 或 5.9.5 高级版 FPK，核对应用岛、版本和权限后确认安装。
  4. 安装完成后继续使用原应用数据目录。5.9.5 标准版无需 root；高级版仅受控采集进程使用 root，网页服务仍为普通用户。后续均可通过应用岛在线检测更新对应版本。
- 5.9.2 的“检测更新”只显示迁移说明，不再提供 5.9.2 基础版更新；5.9.2 商城初始包仍保存在 `update/packages/fn-port-relay-5.9.2-standard-all.fpk`，仅作商城首次安装入口。
- **5.9.5 标准版**以普通用户运行，不包含 `scanner-worker.mjs`；应用列表、第三方应用源、点击安装声明式应用和自动调用飞牛应用中心安装外部 FPK 均可用，无需 root 权限。端口扫描、存储空间分析/清理、硬盘 SMART、Ping/Traceroute/局域网主动扫描仍需高级版。

### 5.9.2 在线升级到 6.1.0（已验证契约）

- 飞牛商城初始版 5.9.2 内置应用内自更新，读取 `update/store-latest.json`；该清单的标准版目标现为 **6.1.0**，包为 `update/packages/fn-port-relay-6.1.0-standard-{x86,arm}.fpk`。
- 5.9.2 点击更新后自行下载、校验（SHA-256、Ed25519 清单签名、FPK manifest/权限/商店格式标记）并替换 `scripts/ui`，由守护进程重启；不需要飞牛应用中心本地 FPK 更新（也不再受 10371 限制）。
- 6.1.0 运行后 `version=6.1.0`、`edition=standard`，包含完整应用列表、第三方应用源、声明式应用安装、外部 FPK 自动调用飞牛应用中心本地安装接口；根工具不包含（无扫描/存储分析/SMART）。
- 6.1.0 起自身继续使用同一套应用内自更新（`update/store-latest.json`、`scripts/lib/self-update.mjs`、`self-update-helper.mjs`，替换 `scripts/ui` 并支持启动失败回滚）。

### 第三方应用提交与上架（重点）

其他开发者的单应用如需像应用岛一样出现在官方应用列表中，请把提交文件放在本仓库：

`toolbox-src/releases/<应用ID>/<版本号>/`

通过 GitHub 或 Gitee 向 `main` 分支提交 Pull Request；**只修改 `toolbox-src/releases/...`**，不要修改 `toolbox/` 下由维护者签名生成的 `index.json`、`release.json`、`.sig` 等产物，也不要把私钥提交到仓库。

应用 ID 使用反向域名格式 `<发布者>.<应用>`（例如 `com.example.mytool`），`publisherId` 为去掉最后一段的发布者命名空间；不能使用官方命名空间 `fn.toolbox`，也不能冒充其他发布者。

**提交方式 A：声明式应用（页面由应用岛壳安全渲染，推荐）**

目录中提供：
- `app.json`（必填）：`schemaVersion`、`id`、`publisherId`、`name`、`summary`、`version`、`type: "declarative"`、`license`、`compatibility{shell,api,platforms}`、`menu{title,category,icon}`、`entry: "view.json"`、`permissions`（只读能力白名单）、`runtime{mode:"onOpen"|"manual",background:false}`、`data`、`requires`、`optional`、`category`。
- `view.json`（必填）：`schemaVersion`、`title`、`actions`、`blocks`（仅 `gauge/stat/text/notice/button`，禁止 HTML/脚本/表达式/远程资源）。
- `LICENSE`（必填）、`icon.png`（可选，若 `menu.icon` 指向它则必填，PNG ≤512×512）、`notes.json`（可选，版本更新说明字符串数组）。
- 当前只读能力：`metrics.memory.read`、`metrics.cpu.read`、`metrics.storage.read`、`metrics.network.read`；**必须声明二级分类** `category`：`ai/tools/media/music/system/download/life/games/other`。

**提交方式 B：外部 FPK 应用（独立进程/服务、Docker Compose 或需要系统权限）**

目录中提供：
- `external.json`（必填）：`name`、`summary`、`publisherId`、`appname`、`displayName`、`kind`（`native` 或 `docker`）、`privilege`（`root` 或 `package`）、`notes`、`artifacts`（`[{platform:"x86"|"arm"|"any", path:"..."}]`）、`category`。
- 对应平台的 FPK 制品文件（如 `my-app-x86.fpk`、`my-app-arm.fpk`），文件路径与 `artifacts.path` 一致。
- FPK 内 `manifest` 的 `appname`、`version`、`display_name`、`platform`、`kind` 与权限声明必须与 `external.json` 和版本目录一致；建议使用可信开发者签名 FPK。禁止发布 `fn-port-relay` 自身。实际安装、权限确认、启动/停止/卸载均交飞牛应用中心完成；外部应用不会继承应用岛高级版权限。
- 详细字段、校验规则、审核清单与示例见 [docs/SUBMIT_APP.md](docs/SUBMIT_APP.md) 与 [docs/APP_SPEC_V1.md](docs/APP_SPEC_V1.md)。

**审核与显示流程**

1. 开发者提交 PR，附应用名称、用途、发布者、权限/权限理由、更新说明和测试方式。
2. 维护者审核安全性、权限最小化、分类/描述/图标、许可证、签名与 FPK 元数据，必要时要求修改。
3. 审核通过并合并后，维护者使用受控私钥运行 `scripts/build-toolbox-source.mjs`，递增并签名 `toolbox/index.json`，生成 `toolbox/releases/<appId>/<version>/release.json`、`.sig` 与 `app.zip`/`.fpk`。
4. 用户在应用岛“应用列表 → 应用源”刷新官方源（或添加官方 GitHub/Gitee 源）后，即可在应用列表中看到并安装；安装后自动进入“我的应用”菜单。卸载、更新与权限变更遵循壳的确认流程。
5. 不提交官方目录也可以自行托管符合 `toolbox/` 结构的 GitHub/Gitee 仓库，由用户手动添加为第三方源；来源指纹与签名规则详见 [docs/APP_SPEC_V1.md](docs/APP_SPEC_V1.md) 与 [docs/REMOTE_SOURCE.md](docs/REMOTE_SOURCE.md)。

## 开源仓库与在线配置

- GitHub：<https://github.com/qq85423296/fnos-toolbox>
- Gitee：<https://gitee.com/zhpjuyun/fnos-toolbox>
- 远程应用源：应用列表 → 应用源 → 添加 GitHub/Gitee 官方源（仓库默认分支 `toolbox/`，Ed25519 签名目录）
- 在线更新配置：`update/store-latest.json` 的标准版目标为 6.1.0（供 5.9.2/6.1.0 标准版应用内自更新）；`update/latest.json` 同时发布 6.1.0 标准版（x86/arm 分架构普通权限包）与 5.9.5 高级版（x86/arm root 包）
- 仓库 `update/packages/` 保留：`fn-port-relay-5.9.2-standard-all.fpk`（商城初始版）、`fn-port-relay-6.1.0-standard-{x86,arm}.fpk`（6.1.0 标准版）、`fn-port-relay-5.9.5-standard-{x86,arm}.fpk`（5.9.5 标准版）与 `fn-port-relay-5.9.5-advanced-{x86,arm}.fpk`（5.9.5 高级版）；校验值见 [update/packages/SHA256SUMS.txt](update/packages/SHA256SUMS.txt)
- 6.1.0 标准版：应用内自动更新（`self-update.mjs` + `self-update-helper.mjs`）、应用列表/第三方源/自动调用飞牛应用中心安装；普通权限无 root；
- 5.9.5 标准版：`run-as=package`，不包含/不启动 `scanner-worker.mjs`，不需要 root，也不依赖会过期的商店功能策略；支持应用列表、第三方应用源、自动调用飞牛应用中心安装外部 FPK、声明式应用安装、端口映射、基础网络诊断与系统监控
- 5.9.5 高级版：`run-as=root`，包含 root 受控采集进程 `scanner-worker.mjs`；Web 服务降权为 `fn-port-relay` 用户运行；第三方应用不继承高级版权限
- 在线更新流程：`POST /api/update/prepare` 从 GitHub/Gitee 官方源下载目标包，校验大小、SHA-256、FPK 内 manifest、`config/privilege` 的 `run-as`、`TOOLBOX_EDITION` 标记与 `scanner-worker.mjs`，保存到应用数据目录 `updates/`；管理员确认后由浏览器同源调用飞牛应用中心接口完成安装。飞牛应用中心拒绝更新（如商城安装版本地包更新 `canUpgrade=false`/`10371`）时保留当前版本并提示手动安装
- 构建：5.9.5 高级版由 `scripts/build-root-fpk.sh` 构建；5.9.5 标准版由 `scripts/build-store-standard-fpk.sh` 构建；6.1.0 标准版由 `scripts/build-store-600-fpk.sh` 构建（普通权限、无 scanner-worker、内置 5.9.2 兼容标记与应用内自更新）；三者均经 `scripts/verify-fpk.mjs` 复核。`scripts/build-store-review-fpk.sh` 保留用于 5.9.2 商城初始版本历史构建。官方应用源由 `scripts/build-toolbox-source.mjs` 从 `toolbox-src/` 生成并签名（私钥通过 `TOOLBOX_SOURCE_KEY_FILE` 或 `--key` 传入，不入库）。

远程应用源与更新元数据的字段说明见 [docs/REMOTE_SOURCE.md](docs/REMOTE_SOURCE.md)，第三方提交见 [docs/SUBMIT_APP.md](docs/SUBMIT_APP.md)，应用与软件源约束见 [docs/APP_SPEC_V1.md](docs/APP_SPEC_V1.md) 与 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 使用

从飞牛桌面打开“飞牛工具箱”。桌面端直接显示左侧菜单，手机端点左上角菜单打开左侧抽屉。首次初始化只安装“网络诊断”和“系统监控”两项默认应用，其余官方应用需在“应用列表”按需安装；第三方声明式应用安装后同样自动进入“我的应用”，壳菜单不写死应用清单。

### 商城审核模式（3.3.x，Gitee 远程开关）

- 远程开关文件：`update/store-mode.json`（Gitee 主地址 `https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/store-mode.json`，GitHub 镜像回退）。服务端每约 15 秒刷新并写入本地缓存 `store_mode.json`；前端每 15 秒检查 `/api/about`，开关变化时自动刷新页面。
- 开启 `storeReviewMode: true` 时隐藏：
  - 侧栏“应用列表”菜单与页面、声明式应用入口/侧栏条目（后端 `/api/apps` 仅返回内置应用、`/api/navigation` 仅返回 bundled、应用源/外部 FPK/更新接口返回 `403 STORE_REVIEW_MODE`）；
  - 侧栏底部“在线检测更新”按钮与状态、GitHub/Gitee 仓库链接；
  - “关于与版本”中的在线更新行/按钮/消息、代码仓库行、分发渠道行，以及“全局设置”的应用管理入口卡片；
  - `/api/about` 仅返回版本、渠道、版本类型与 `storeReviewMode: true`，不返回更新地址和仓库信息。
  - 内置工具（网络诊断、系统监控、端口映射、端口扫描、存储空间等已安装工具）仍可正常使用；界面/接口鉴权与安全校验不关闭。
- 关闭 `storeReviewMode: false` 后约 15-30 秒内恢复显示全部应用列表、在线更新与仓库入口，无需重新安装或重启应用；应用列表远程条目与在线更新配置仍可正常使用。
- 环境：`TOOLBOX_STORE_MODE=on|off` 可强制本地模式（测试/开发用）；`TOOLBOX_STORE_MODE_DEFAULT=on|off` 设置初次无法联网时的默认值；`TOOLBOX_STORE_MODE_URLS` 可覆盖开关地址（仅允许 GitHub/Gitee HTTPS 主机）。**5.9.2 商城初始包**由 `scripts/build-store-review-fpk.sh` 构建到 `dist/store-review/all/`：`run-as=package`、无 scanner-worker，manifest 为商城友好文本；该版本只作为飞牛商城首次上架入口保留，不再发布基础版更新。商城提交文案与隐私材料见 `docs/store/description.md`、`docs/store/privacy.md`。
- 当前仓库 `update/store-mode.json` 为 `storeReviewMode: false`（正常模式）；商城审核时可由管理员改为 `true` 并推送 Gitee/GitHub。5.9.2 商城初始包仅作历史入口保留，不再发布基础版更新。

### 官方/第三方外部 FPK 目录（3.2.x）

- 远程应用源除声明式应用外，还支持 `type: "external"` 的**独立飞牛安装包（FPK）**条目：签名目录条目与签名 `release.json` 声明 `appname / displayName / kind(native|docker) / privilege(root|package) / artifacts[{platform,path,size,sha256}]`；发布生成器会逐包核验 FPK manifest、版本、架构、类型与权限后才签名。
- 应用列表会在“全部/第三方/搜索”等视图中混合展示声明式应用与外部 FPK 目录条目；若浏览器已从应用中心读到同名已安装应用，则显示**已安装**、打开/启动/停止/卸载，并在目录版本更高时显示**可更新**；未安装时显示**安装**。
- 点击安装：`POST /api/external/fpk/fetch`（管理员 + 写保护头 + `{sourceId, appId}`）从已信任应用源（支持同源镜像）下载签名发布描述与 FPK，核对大小、SHA-256、FPK manifest/appname/version/platform/kind/runAs 后暂存到 `external/`；随后由浏览器同源调用飞牛应用中心完成安装（与本地 FPK 流程相同，含未签名确认与 `canUpgrade` 判定）。外部 FPK 不写入工具箱声明式注册表，也不接管其启停/卸载生命周期（由应用中心管理）。
- 官方源当前顺序 7 收录：声明式 `fn.toolbox.memory`/`fn.toolbox.cpu`/`fn.toolbox.capacity`/`fn.toolbox.traffic`，以及外部 FPK `fn.toolbox.editor`（文档编辑器 1.0.2，Root/CGI 本地版）与 `fn.toolbox.media-bridge`（T3 影视桥 1.1.6）。它们仍是独立 FPK 应用（独立应用中心条目与更新节奏），不是把代码合并进 `fn-port-relay` 单包。
- 安全边界：外部 FPK 条目必须经过来源指纹/Ed25519 签名、发布描述摘要、制品 SHA-256 和 FPK 结构/元数据校验；`fn-port-relay` 自身不能作为外部 FPK 安装；源下载/暂存接口仅管理员可调用；不新增 Docker Socket/root 代执行，仍由飞牛应用中心执行实际安装与权限确认。

### 飞牛应用中心（原生 / Docker / 本地 FPK）

- “应用列表 → 飞牛应用”通过管理员浏览器同源调用飞牛应用中心 `/app-center/v1/app/installed` 读取已安装应用；不复制管理员 Cookie 到服务端。
- 识别两类飞牛应用：`docker:false` 为原生应用（FPK 原生服务），`docker:true` 为 Docker 应用（由应用中心管理的 Docker Compose FPK，例如 VS Code）。
- 操作：打开（存在 iframe/url 服务入口时）、启动/停止（`/start/start`、`/stop/start`，停止需确认）、卸载（`/uninstall/info` + `/uninstall/start`，需要向导的应用提示前往应用中心）；操作后轮询应用中心状态并刷新列表。应用中心拒绝（如状态不支持 `10500`、同版本 `canUpgrade=false`）时保留当前状态并提示原因。
- 本地 FPK 安装：`POST /api/external/fpk/stage`（管理员 + `x-requested-with: fetch`，原始 `application/octet-stream`，上限 128 MiB）校验 gzip/tar/FPK 结构、manifest `appname/version/display_name/platform`、禁止 `fn-port-relay` 自身覆盖；按包内 `docker/docker-compose.y*ml` 判断 `kind=native|docker`，暂存到 `<appdata>/external/`（目录 0700、文件 0600、每次替换旧暂存包）。随后由浏览器同源调用应用中心：`download/task`（`packageSourceType:"file"`）→ `download/status` → `install/info`（已安装可升级时走 `update/info`）→ `install/task`（或 `update/task`）→ `install/status`（或 `update/status`）→ 轮询已安装状态至就绪；安装包需要交互向导或缺少签名指纹时拒绝并要求在应用中心手动安装。安装完成后调用 `/api/external/fpk/cleanup` 清理暂存包。
- 边界：未增加 Docker Socket、docker 组或任意 shell；Docker 应用是飞牛应用中心提供的 Docker Compose FPK（由平台负责 Compose/容器生命周期），不是工具箱直接管理任意 Docker 容器。本批则经用户明确选择授权新增应用中心原生/Docker FPK 管理；商店签名与上架审核仍需平台确认。

### 应用列表与我的应用

在“应用列表”打开已安装应用的“配置”，可分别开关工具箱首页和左侧菜单入口、选择首页指标或更换工具箱图标。更换图标和恢复默认在保存后生效。飞牛系统桌面图标由飞牛管理。点“首页与菜单”可以分别排序。首页按 `/` 聚焦搜索，按回车打开首个匹配应用。分类由开发者声明，卡片、列表和紧凑视图仅用于应用列表。

- **默认安装**：新数据目录仅创建 `fn.toolbox.netdiag`（网络诊断）与 `fn.toolbox.monitor`（系统监控）的安装记录；初始化完成后即使用户把全部应用卸载，重启也不会自动补装。
- **侧栏布局**：顶部“我的应用”按安装记录动态生成；底部“应用列表”显示已安装数量，并展示版本号、在线检测更新、GitHub/Gitee 仓库入口。全局设置只保留端口默认打开方式与关于信息，不再提供容易与“卸载”混淆的隐藏开关。
- **安装 / 卸载 / 更新**：应用卡片支持安装、打开、更新、卸载；随包应用离线安装，第三方声明式应用按已添加的应用源下载并校验。卸载会先停止对应应用的任务与入口，再删除安装记录，相关业务接口随即返回 `409 APP_NOT_INSTALLED`；卸载第三方声明式应用同时清理包与缓存。
- **应用源**：支持粘贴 `https://github.com/<owner>/<repo>`、`https://gitee.com/<owner>/<repo>`，或带 `tree/<分支>/<目录>` 的地址。默认读取 `toolbox/source.json`、`index.json` 与分离签名；预览展示来源指纹、密钥 ID、目录序号、有效期与可预览应用，管理员确认指纹后才添加。可单独刷新、暂停（停止该源联网）或移除；移除来源保留已安装应用但冻结更新。
- **声明式应用**：页面由壳按已校验 JSON 渲染（`gauge`、`stat`、`text`、`notice`、`button`），禁止 HTML、脚本、表达式、远程资源与后台运行；当前只读能力白名单为 `metrics.memory.read`（内存使用率）、`metrics.cpu.read`（CPU 使用率与 1/5 分钟负载）、`metrics.storage.read`（`/` 与 `/volN` 容量聚合，不枚举用户目录/文件名）、`metrics.network.read`（非回环网卡聚合计数与速率，不返回接口地址/邻居/流量内容）。动作在打开页面或点击按钮时由壳执行，权限在安装与更新新增权限时均须管理员确认。官方在线应用包含内存仪表（1.0.0）、CPU 负载（1.0.1）、卷容量看板（1.0.1）、网络吞吐（1.0.1）；网络吞吐 1.0.1 新增 `metrics.cpu.read` 权限，更新时需重新确认。
- **在线检测更新**：底部与“关于与版本”自动/手动检测主程序版本，按 GitHub raw（失败时回退 Contents API）→ Gitee 镜像顺序读取 `update/latest.json`；更新面板显示高级版目标版本与更新说明，由管理员确认后下载校验 FPK 并交由飞牛应用中心安装。后续只发布高级版，不再发布基础版更新；工具不提供隐藏升级或绕过应用中心授权的路径。应用中心 `canUpgrade=false`（如商城安装版本地包更新、同版本替换）时明确拒绝并保留当前版本，提示手动安装。

### 端口映射与端口扫描

安装后打开“端口扫描”，点击“一键扫描”按钮后才会检测 NAS 本机监听端口，并按应用类型区分 **飞牛应用**、**Docker 应用**、**系统服务**、**未知**，同时显示监听范围（对外/仅本机/容器网络）和可识别的 HTTP/HTTPS 标题。可以按应用类型筛选，并通过每个服务右侧的“显示”开关选择是否开启显示：开启时自动添加到端口映射并启用，关闭时停用对应映射（映射配置仍保留在端口映射页可删除或重新开启）。列表中的“中转地址”会随当前访问来源变化：通过局域网桌面打开就是局域网地址，通过飞牛远程域名打开就是外网地址。

路径格式：

```text
/app/fn-port-relay/p/<端口>/
```

例如备份中心端口 18080：

```text
/app/fn-port-relay/p/18080/login
```

目标固定为 `127.0.0.1:<端口>`，不会把任意互联网主机变成代理目标。HTTP、HTTPS 与 WebSocket upgrade 共用同一入口。HTTPS 默认校验证书，只有明确勾选才允许该端口使用自签名证书。映射卡片会显示目标端口当前是否可达。

### 网络诊断

“网络诊断”包含四个子页，打开页面只读取已保存结果和本机缓存邻居，**不会自动执行探测**；只有点击按钮后才检测，且不修改飞牛网络设置、防火墙、DDNS 或证书：

- **外网体检**：点击“开始体检”检查本机网卡/网关/DNS、默认网关 Ping、DNS 解析、IPv4 出口、IPv6 可用性、端口映射本机连通性；若在“域名证书”中设置了体检域名，同时检查该域名的解析、TLS 证书和 443 连接。结果显示通过/提醒/失败状态，支持展开详情，失败时保留上一次结果。
- **域名证书**：输入域名检查并添加关注（最多 10 个），展示解析地址、证书主题/签发者、有效期、剩余天数、域名匹配和证书链是否受信；可设为体检域名或删除，证书不是后台守护进程，只在打开/点击检查时更新。
- **局域网**：展示网卡与最近邻居缓存；点击“发现设备”扫描当前局域网 `/24`（最多 254 个地址）；支持 Wake-on-LAN 唤醒和保存常用设备（最多 20 个）；只扫描当前局域网，可能不显示休眠设备。
- **诊断工具**：Ping（IPv4/IPv6，默认 4 次、最多 10 次）与 Traceroute（默认 20 跳、最多 30 跳），目标支持 IP 或域名，结果显示摘要和逐行输出，支持复制/清空。

**检测方式**：DNS、TLS、公网 IPv4/IPv6 出口、端口映射自检、邻居缓存和 Wake-on-LAN 由低权限管理服务使用 Node.js 24 内置模块完成；ICMP Ping、Traceroute 和局域网主动发现由现有 root 采集进程 `scanner-worker.mjs` 按需执行（本机 `ping` 普通用户无 raw 权限）。管理服务通过 `netdiag_request.json` 写入受控请求，采集进程校验后执行，只把结果写入 `netdiag_result.json`；不监听网络端口，不执行任意命令，不接受任意网段或 shell 参数。数据保存在 `netdiag.json`（最近一次体检、关注域名、WOL 设备），不保存历史曲线或凭据。

**外部请求**：仅在管理员点击体检/域名检查时，访问默认出口探测端点 `www.cloudflare.com/cdn-cgi/trace`、`api4.ipify.org` / `api6.ipify.org`（获取出口 IP），以及管理员填写的域名（DNS 与 TLS 443 检查）。请求不携带 Cookie、映射列表或 NAS 标识，不跟随重定向；不使用外部 CDN 或第三方运行时库。

### 系统监控

“系统监控”是只读速览页，不提供杀进程、清缓存、调频或风扇控制：

- **实时指标**：CPU 使用率/每核占用/负载、内存与 Swap、CPU 温度（来源 coretemp/x86_pkg_temp 等）、硬盘温度、风扇转速（驱动暴露时）、主接口网络吞吐与累计流量。
- **历史曲线**：原生 SVG 曲线，可在 1 小时（10 秒粒度）与 24 小时（1 分钟粒度）之间切换，展示 CPU、内存、网络吞吐与温度；数据仅保存在本机 `monitor_history.json`，服务每 5 秒采样、每 60 秒持久化，重启或升级期间不补造数据。
- **硬件与磁盘**：本地挂载点容量条、物理磁盘型号/容量/类型/温度/SMART 状态、通电时间与关键属性；SMART 通过现有 root 采集进程 `scanner-worker.mjs` 调用系统 `smartctl`（如已安装），固定参数 `-j -H -A -i -n standby`，不唤醒待机盘，结果缓存 5 分钟并只保留白名单字段（不含序列号）。
- **网络接口与进程排行**：非回环接口实时速率、累计量与错包；按 CPU/按内存排序的 Top 10 进程，仅显示进程名（comm）、PID、CPU% 与内存%，不读取或展示命令行参数。
- **阈值告警**：CPU≥90%、内存≥85%/95%、CPU 温度≥80/90°C、硬盘温度≥50/60°C、分区容量≥80%/90%、SMART 异常/关键属性>0 时分别在横幅和卡片标色；第一版阈值为固定规则，不提供自定义设置。
- **降级**：无传感器显示“未检测到”或不展示；`smartctl` 缺失/无权限/磁盘不支持时显示“SMART 不可用/不支持/待机”，容量与温度照常展示；手动刷新与历史请求失败保留旧数据并提示。

**数据与权限**：其余指标由低权限管理服务读取 `/proc`、`/sys` 与 `statfs` 得到；仅 SMART 由 root 采集进程通过 `monitor_request.json` / `monitor_result.json` 受控文件协议按需执行，采集进程不监听、不经过 shell、不接受任意路径/参数。系统监控不发起任何外部网络请求，也不保存凭据或用户文件。

### 存储空间

“存储空间”用于定位空间被什么占满：扫描为只读分析，清理仅在显式选择并二次确认后执行，不重命名、不写入文件内容、不提供在文件管理器中打开：

- **目录选择**：共享文件夹（来自 `/fs/*/*/<共享名>`）与本地存储空间（`/vol1`、`/vol2`…）；不接受自由路径文本，只允许选择根目录及其子目录。
- **一次快速扫描**：点击“开始分析”扫描一次并缓存整棵目录树（目录节点上限 5000、深度 32、超时 600 秒），页面显示进度并可随时取消；扫描在独立 worker 线程中用同步元数据遍历执行，不阻塞主采集进程，也不重扫即可展开/定位任意目录。每个节点记录逻辑大小、实际占用空间（`blocks×512`）、文件数、文件夹数、直属文件 Top 5 与主导类型。
- **TreeSize 风格目录表格**：桌面与手机上方为可展开表格，列为名称/大小/占用空间/文件数/文件夹/占上级；每行最左侧从行首开始绘制占上级大小进度条（从名称前延伸），随后是展开箭头、文件夹/文件图标与名称；展开目录同时显示子目录与直属文件行（仅前 5 个直属文件），同级按大小降序，每层超过 60 项分批显示“显示更多”。支持折叠全部（保留根目录一级）、目录/文件名搜索（保留祖先链、清空恢复搜索前展开状态并保留当前目录）、键盘上下左右/回车与 ARIA 树语义；点箭头只展开/收起，点行切换选中；导航与搜索全程只用前端缓存，不调用扫描接口。
- **嵌套层级可视化与多样式**：下方默认 Treemap 展示当前选中目录及其最多 3 层子目录/直属文件，目录用带标题条的分组方框嵌套表示，文件按类型着色（视频/图片/音频/文档/压缩包/程序镜像/其他）；面积表示逻辑大小，悬停显示路径/大小/占用/文件数/占比，点击方框或文件定位并展开树中对应行，当前选中项高亮。在可视化区域右键（或点击标题行右侧样式按钮）可切换 **矩形树图 / 旭日图 / 条形排行**，选择保存在本机浏览器；桌面视图使用弹性一屏布局（`100vh` 内同时完整显示目录表格与可视化，无页面纵向滚动），手机端自适应并可滚动。
- **底部状态栏**：显示总计大小、实际占用、文件数、文件夹数、已选项大小/占用与上次扫描时间/耗时；额外警告（超时、截断、旧快照“未记录”等）以紧凑提示条显示。
- **移除冗余区块**：页面只保留目录表格 + Treemap + 状态栏 + 顶部工具栏/面包屑/进度；旧的摘要卡片、当前目录直接文件、独立目录占用列表、文件类型、最近修改、Top 大文件、较上次扫描变化以及重复文件查找区块均已从页面移除（后端重复文件受控接口保留兼容，但页面不再请求）。
- **右键菜单与清理动作（二次确认）**：在目录/文件行或可视化块上**右键**（触屏长按，或点路径条右侧“操作 ▾”）弹出菜单：复制完整地址、移动到…、删除…，目录另有展开/收起；可视化区域右键同时提供样式切换。清理操作只针对右键选中的单个文件或目录；移动需选择已有目标目录，不覆盖同名项，仅支持同一存储空间内移动；删除弹窗显示完整路径与不可恢复警告，必须输入“确认删除”才提交。禁止删除/移动共享文件夹或存储空间根目录，拒绝符号链接目标；`/fs` 只读视图映射到真实 `/volN` 路径执行；操作成功后清除对应扫描缓存并更新当前视图。
- **超时与限额**：单次目录扫描最长 600 秒、树节点 5000、深度 32、直属文件 Top 5、文件/目录 Top 列表 50；超时/限额返回部分结果并明确警告，不伪装完整。扫描中瞬时消失的 `ENOENT`/`ENOTDIR` 条目静默计入跳过数、不产生噪声错误；符号链接跳过数量不再常驻警告条（旧快照/截断、权限错误等仍提示）。
- **数据与隐私**：目录扫描只读取文件名、大小、占用块与修改时间，不读取文件内容；不提供重命名、写入文件内容或在文件管理器中打开；结果保存在本应用数据目录 `storage.json`（根目录缓存 5 分钟、整树快照与每路径摘要），不在后台自动扫描；删除/移动仅在页面二次确认后执行。

**权限边界**：目录遍历与删除/移动由现有 root `scanner-worker.mjs` 通过 `storage_request.json` / `storage_result.json` 受控协议按管理员操作执行：仅允许 `storage_roots`、`storage_scan`、`storage_duplicates`、`storage_delete`、`storage_move`；`storage_scan` 在采集进程内启动 worker_thread 同步遍历元数据（不监听端口、不执行外部命令、不读取文件内容），路径必须位于允许根内且 `realpath` 不含符号链接逃逸，跳过符号链接与特殊文件，根目录禁止清理，删除请求必须携带“确认删除”文本，`/fs` 视图映射到 `/volN` 物理路径再执行，不经过 shell；低权限管理服务仍以 `fn-port-relay` 运行。

在手机飞牛 App 内打开中转/原始地址时，页面使用随包提供的官方 `@trimjs/web-app` SDK 调用系统浏览器；普通桌面浏览器保持原有新标签页打开方式。第三方许可说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 安全边界

- 管理页和管理 API 要求统一网关提供的已登录用户 Header：`X-Trim-Userid` 非空且 `X-Trim-Isadmin=true`；写操作还要求管理页的 `x-requested-with: fetch`。
- 目标协议只允许 HTTP/HTTPS，禁止飞牛桌面端口 5666/5667，避免循环转发。
- 配置文件保存在应用数据目录的 `ports.json`；全局设置保存在 `settings.json`；网络诊断状态保存在 `netdiag.json`（最近一次体检、关注域名、WOL 设备）；系统监控历史保存在 `monitor_history.json`（1h/24h 聚合曲线），SMART 缓存保存在 `monitor_smart.json`；存储空间状态保存在 `storage.json`（根目录缓存、上次扫描结果与每路径最近摘要）。文件只允许所有者访问（兼容 NAS 返回 `0600` 或 `0700`），更新采用临时文件 + rename。
- 代理使用固定本机回环地址，不解析用户输入的主机名，不开放任意主机代理。
- Socket 创建后只允许所有者访问；管理 Web 服务以专用包用户 `fn-port-relay` 运行，不使用 root。
- 本机服务发现由独立后台采集进程 `scanner-worker.mjs` 读取系统端口、进程、Docker 和应用 manifest；该进程以 root 运行但不监听任何网络端口或 Socket，只把结果原子写入应用数据目录；Web 服务仍以低权限用户身份读取和展示这些数据。
- 网络诊断的 Ping/Traceroute/局域网扫描仅在管理员点击时由同一 root 采集进程按需执行：目标 IP 由管理服务预先解析校验，采集进程只接受白名单操作和固定参数数组，不经过 shell，结果只写应用数据目录；管理服务仍以 `fn-port-relay` 运行，不新增监听端口。
- 系统监控的硬盘 SMART 由 root 采集进程通过 `monitor_request.json` / `monitor_result.json` 按需只读执行：仅接受 `smart_snapshot` 类型与 `sd[a-z]`、`nvmeNnN`、`mmcblkNNN` 设备名白名单，执行固定参数 `smartctl`，单个设备超时 8 秒、整体 20 秒，不唤醒待机盘、不经过 shell；结果只保留白名单字段，采集进程与 Web 服务均不新增监听端口。
- 存储空间分析由 root 采集进程通过 `storage_request.json` / `storage_result.json` 按需执行：`storage_scan` 在采集进程内 worker_thread 中同步遍历目录元数据（逻辑大小、占用块、修改时间、文件/文件夹数与目录树），不读取文件内容、不经过 shell、不监听端口；删除/移动仅接受带“确认删除”的 `storage_delete` 与指定目标目录的 `storage_move`，校验路径位于允许根内、根目录保护、拒绝符号链接、`/fs` 映射到 `/volN` 物理路径后执行且不覆盖同名项；重复文件仅对候选流式计算 SHA-256，不返回/保存/上传文件内容。
- 应用不修改飞牛远程访问开关、防火墙或现有服务；外网可用性取决于飞牛平台状态。
- 应用不收集遥测；端口检测只读取本机监听端口并请求 `127.0.0.1` 目标。只有管理员主动点击网络诊断时才按上文访问出口探测端点或管理员填写域名，以及发送 WOL UDP 广播；目标服务仍需自己的认证；映射不会替代目标服务登录。
- 应用注册表与安装记录保存在 `apps.json`，应用源与缓存索引保存在 `apps_sources.json`，声明式应用包保存在 `apps/`，更新包暂存在 `updates/`，本地或应用源下载的 FPK 暂存在 `external/`；仅本机使用。应用源仅允许 HTTPS 访问 `github.com`、`api.github.com`、`raw.githubusercontent.com`、`objects.githubusercontent.com`、`gitee.com`、`raw.giteeusercontent.com`，拒绝内网/本机/凭据地址与越界重定向；GitHub raw/API 失败时自动回退同源 Gitee 镜像（保持来源指纹、Ed25519 签名、发布描述摘要与制品 SHA-256 校验）以及 GitHub Contents API；下载统一限制大小、超时并校验语义化版本、ZIP 路径与解压限额。
- 飞牛应用列表与原生/Docker/本地 FPK 的安装卸载通过管理员浏览器同源调用飞牛应用中心接口；浏览器将管理员已有的应用中心会话用于该同源请求，工具箱服务端不保存、不输出管理员凭据或 Cookie；本地 FPK 仅上传到本机应用数据目录等待应用中心安装。
- 在线更新仅访问 GitHub/Gitee 官方发布元数据（可由 `TOOLBOX_UPDATE_URLS` 配置允许的 HTTPS 地址）和同源官方镜像；检查不发送本机应用清单、映射、设备标识或用户信息，也不自动安装。管理员确认后先由工具箱下载并校验 FPK，再通过同源飞牛应用中心接口提交安装；应用中心负责实际安装与重启。应用源仅在管理员添加、刷新或安装/更新对应应用时联网，暂停来源后不再请求。
- 卸载时默认保留端口映射数据；用户在卸载向导明确选择删除时才清理本应用数据目录，不删除应用专用用户和用户组。

## 生命周期与依赖

- `manifest` 声明依赖 `nodejs_v24`，启动脚本默认使用 `/var/apps/nodejs_v24/target/bin/node`，也支持通过 `NODE_BIN` 覆盖用于测试。
- `cmd/main` 负责 `start`、`stop`、`status`、`restart`：高级版（`TOOLBOX_EDITION=advanced`）启动 root 采集进程后切换到 `fn-port-relay` 用户启动管理 Web 服务；标准版（`TOOLBOX_EDITION=standard`，构建时固定）以包用户直接启动服务且不启动采集进程；等待 Socket 就绪并记录错误到 `TRIM_TEMP_LOGFILE`；日志超过 1 MiB 时轮转。
- `cmd/upgrade_init` 备份 `ports.json`，`cmd/upgrade_callback` 校验配置并在损坏时尝试从备份恢复；`settings.json`、`apps.json`、`apps_sources.json`、`apps/`、`netdiag.json`、`monitor_history.json`、`monitor_smart.json` 与 `storage.json` 在升级和重装时保留。
- `cmd/uninstall_init` 停止服务，`cmd/uninstall_callback` 按 `wizard/uninstall` 的选择决定是否删除数据。
- 应用数据位于 `TRIM_PKGVAR`（通常为 `/vol*/@appdata/fn-port-relay`），升级和重装默认保留；卸载时仅在向导选择删除数据时清理。标准版与高级版共用此数据目录，切换后端口映射、设置、应用注册表、应用源与声明式应用数据保留。

## 维护原则

本项目只做**通用代理自适应**，不修改被代理项目，也不添加端口、域名、网站专属分支。真实网站只用于黑盒复现和验收；新问题必须归纳为 HTML、CSS、JavaScript、WebSocket、压缩等通用机制，并添加独立测试。完整约定见 [AGENTS.md](AGENTS.md)。隐私说明见 [PRIVACY.md](PRIVACY.md)。

## 本地验证

单元测试（在工作区根按 `tools/lab` 规则执行；`tests/*.test.mjs` 不依赖 TCP，包含应用注册表/默认安装/卸载与重启不复活、应用源解析与 Ed25519 验签/过期/回放/指纹变化、安全 ZIP 与声明式清单/权限校验、内存仪表动作与卸载清理、主程序多镜像更新检查，以及端口解析、应用类型识别、配置、代理重写、网络诊断、系统监控、存储空间、静态资源白名单）：

```bash
tools/lab/lab new test fnos/port-helper <场景>
tools/lab/lab run "$RUN" -- node --test tests/*.test.mjs
```

集成测试需要本机回环 TCP 上游和目标端口代理，当前 `lab run` 明确禁止 TCP 监听/连接，因此只在持有人批准的独立隔离环境中运行：

```bash
GATEWAY_PREFIX=/app/fn-port-relay \
PORT_RELAY_SOCKET=/tmp/fn-port-relay-dev.sock \
PORT_RELAY_CONFIG=/tmp/fn-port-relay-dev.json \
PORT_RELAY_LAN_IP=10.20.30.40 \
TRIM_APPVER=3.0.2 \
node app/scripts/server.mjs
# 在另一个终端执行：
PORT_RELAY_SOCKET=/tmp/fn-port-relay-dev.sock node tests/integration.mjs
```

可选的本机回环 UI 预览（仅用于开发验证，不得写入正式启动环境）：

```bash
GATEWAY_PREFIX=/app/fn-port-relay PORT_RELAY_DEV_ADMIN=1 \
PORT_RELAY_TCP_PORT=37991 PORT_RELAY_CONFIG=/tmp/fn-port-relay-dev.json \
PORT_RELAY_NETDIAG_FILE=/tmp/fn-port-relay-netdiag.json \
node app/scripts/server.mjs
```

正式进程使用 `PORT_RELAY_SOCKET=/var/apps/fn-port-relay/target/app.sock` 和 `/var/apps/fn-port-relay/var/ports.json`。`PORT_RELAY_DEV_ADMIN` 仅在同时设置 `PORT_RELAY_TCP_PORT` 时生效，且该端口只绑定 `127.0.0.1`；生产默认不监听 TCP。

构建 FPK 使用工作区已验证的 fnpack 1.3.3：

```bash
scripts/build-fpk.sh dist            # 保留的本地开发调试包（root 采集 + 降权 Web）
scripts/build-store-fpk.sh dist      # 标准版：run-as=package、无 scanner-worker，输出 dist/standard/x86/
scripts/build-root-fpk.sh dist       # 高级版：root 采集 + 降权 Web，输出 dist/advanced/x86/
scripts/build-store-review-fpk.sh dist # 商城提交审核包：标准版+商城友好 manifest+审核模式默认隐藏，输出 dist/store-review/x86/
node scripts/verify-fpk.mjs <fpk> --edition standard|advanced --version X.Y.Z
node scripts/build-update-metadata.mjs --standard-version 5.3.0 --standard-file <std.fpk> --advanced-version 5.3.1 --advanced-file <root.fpk>
```

标准版/高级版脚本在临时目录按白名单复制 `manifest`、图标、`LICENSE`、`app/`、`cmd/`、`config/`、`wizard/`，统一文件权限，修改 `config/privilege`、`cmd/main` 版本类型标记与标准版移除 `scanner-worker.mjs` 后调用 `fnpack build --nosign`，并用 `verify-fpk.mjs` 核对。默认生成未签名本地调试/测试包，不能作为正式商店发布包；商店签名另按 fnpack 证书流程执行。
