# 远程应用源与在线更新配置

## 官方地址

| 用途 | GitHub | Gitee |
|---|---|---|
| 项目主页 | https://github.com/qq85423296/fnos-toolbox | https://gitee.com/zhpjuyun/fnos-toolbox |
| 远程应用源（目录） | https://github.com/qq85423296/fnos-toolbox | https://gitee.com/zhpjuyun/fnos-toolbox |
| 更新元数据 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/latest.json | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/latest.json |
| 统一高级版 5.9.5（x86） | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-advanced-x86.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-advanced-x86.fpk |
| 统一高级版 5.9.5（ARM） | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-advanced-arm.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-advanced-arm.fpk |
| 飞牛商城初始版 5.9.2 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.2-standard-all.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.2-standard-all.fpk |
| 5.9.5 标准版（x86 普通权限包） | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-standard-x86.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-standard-x86.fpk |
| 5.9.5 标准版（ARM 普通权限包） | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-standard-arm.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-standard-arm.fpk |
| 包校验值 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/SHA256SUMS.txt | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/SHA256SUMS.txt |
| 商城审核远程开关 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/store-mode.json | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/store-mode.json |

## 远程应用列表

应用列表默认读取管理员添加仓库默认分支下的 `toolbox/` 目录（当前索引序号 7）：

- `toolbox/source.json`：来源 ID、名称、Ed25519 公钥与镜像声明；
- `toolbox/index.json` 与 `toolbox/index.json.sig`：签名目录（含应用条目、版本、发布描述摘要、撤销列表、序号与有效期）；
- `toolbox/releases/<appId>/<version>/release.json`、`.sig` 与 `app.zip`：声明式应用发布描述、签名与包；
- 外部 FPK 应用使用同目录结构的 `release.json`、`.sig` 与平台 `.fpk` 制品；`release.json` 类型为 `external`，声明 `appname/displayName/kind/privilege/artifacts`，目录条目同时携带对应字段，安装由应用中心执行。

当前官方目录包含四个签名声明式应用：

| 应用 | 版本 | 权限 | 说明 |
|---|---|---|---|
| `fn.toolbox.memory` | 1.0.0 | `metrics.memory.read` | 内存使用率仪表 |
| `fn.toolbox.cpu` | 1.0.1 | `metrics.cpu.read` | CPU 使用率与 1/5 分钟平均负载 |
| `fn.toolbox.capacity` | 1.0.1 | `metrics.storage.read` | `/` 与 `/volN` 容量聚合看板 |
| `fn.toolbox.traffic` | 1.0.1 | `metrics.network.read`、`metrics.cpu.read` | 非回环网卡吞吐；1.0.1 新增 CPU 权限需重新确认 |
| `fn.toolbox.editor`（外部 FPK） | 1.0.2 | —（root/CGI） | 文档编辑器独立 FPK，appname `com.qq85423296.fnos-editor`，x86 Root 本地版 |
| `fn.toolbox.media-bridge`（外部 FPK） | 1.1.6 | —（root/systemd） | T3 影视桥独立 FPK，appname `t3-media-bridge`，x86；依赖 nodejs_v24 |

所有应用页面由壳安全渲染 `gauge / stat / text / notice / button`，无后台任务、无脚本或表达式。来源内容位于 `toolbox-src/releases/`，通过 `scripts/build-toolbox-source.mjs`（私钥通过 `TOOLBOX_SOURCE_KEY_FILE` 或 `--key` 传入，不入库）生成签名目录；更新应用版本时需递增 `index.sequence` 并重新签名。

GitHub raw/API 失败时，官方源可回退同源 Gitee 镜像；第三方源可在 `source.json` 的 `mirrors` 中声明同源镜像。镜像切换仍须通过来源指纹、Ed25519 签名、发布描述摘要与制品 SHA-256 校验。

第三方开发者提交单应用到官方目录的目录、文件和审核流程见 [SUBMIT_APP.md](SUBMIT_APP.md)；提交路径为 `toolbox-src/releases/<应用ID>/<版本号>/`，审核通过后由维护者签名生成 `toolbox/` 官方源产物。

## 在线更新配置

5.9.5 同时提供标准版（普通权限，不需要 root）和高级版（root 受控采集进程 + 普通权限网页服务）。`update/latest.json` 使用 `schemaVersion: 2`，包含：

- `version`（当前发布最高版本，6.0.1）、`releasedAt`、`notes`、`changelogUrl`、`releaseUrl`、`installSupported: true`；
- `editions.standard`：6.0.1 标准版，`available: true`，说明标准版无需 root、内置应用内自动更新并列出高级版才提供的功能；
- `editions.advanced`：5.9.5 高级版，`available: true`；
- `packages.x86` / `packages.arm`：6.0.1 标准版分架构包（`platform: x86` / `arm`、`privilege: package`、`edition: standard`），地址 `fn-port-relay-6.0.1-standard-{x86,arm}.fpk`；
- `packages.root-x86` / `packages.root-arm`：5.9.5 高级版 x86/ARM 包（`privilege: root`、`edition: advanced`），地址 `fn-port-relay-5.9.5-advanced-{x86,arm}.fpk`。
- 仓库 `update/packages/` 保留 5.9.2 商城初始版、6.0.1 标准版 x86/ARM 包、5.9.5 标准版 x86/ARM 包和 5.9.5 高级版 x86/ARM 包，校验值见 `update/packages/SHA256SUMS.txt`。
- **6.0.1 标准版应用内自动更新**：`update/store-latest.json` 标准版目标为 6.0.1（x86/arm 分架构包，`platform` 与设备一致），6.0.1 包内置 `scripts/lib/self-update.mjs` 与 `self-update-helper.mjs`，下载并校验签名清单、FPK manifest/权限/商店格式兼容标记后本地替换 `scripts/ui`，由守护进程重启并健康检查，失败回滚；不依赖飞牛应用中心本地 FPK 更新入口。5.9.2 商城初始版也会读取同一 `store-latest.json` 在线升级到 6.0.1。

应用岛“在线检测更新”和 `/api/update/check` 按 GitHub → Gitee 顺序读取并校验该配置；`/api/update/prepare` 下载目标包后校验大小、SHA-256、FPK 内 manifest（应用标识/版本/架构）、`config/privilege` 的 `run-as`、`TOOLBOX_EDITION` 标记及标准版不含/高级版包含 `scanner-worker.mjs`，再暂存到应用数据目录 `updates/`。管理员确认后，前端调用同源飞牛应用中心接口 `/app-center/v1/download/task`、`/app-center/v1/update/info`、`/app-center/v1/update/task`、`/app-center/v1/update/status` 完成安装并等待健康接口版本/版本类型变化。同版本不再提供版本类型切换（仅当目标版本严格高于当前版本）。

**5.9.5 标准版说明**：由 `scripts/build-store-standard-fpk.sh` 构建，`run-as=package`、无 `scanner-worker.mjs`、`TOOLBOX_EDITION=standard`、`TOOLBOX_STORE_MODE=off`，以正常模式运行，不依赖会过期的商店功能策略。保留完整应用壳、应用列表、第三方应用源、声明式应用安装、外部 FPK 暂存并自动调用飞牛应用中心本地安装接口（无需手动到应用中心上传）、端口映射、基础网络诊断与系统监控；`/api/scan`、`/api/storage`、SMART 和 Ping/Traceroute/局域网主动扫描返回 `403 ADVANCED_REQUIRED`。

**5.9.2 商城初始版与不可直接升级原因**：飞牛商城上架成功的初始版本为 5.9.2，仅作为商城首次安装入口保留（`update/packages/fn-port-relay-5.9.2-standard-all.fpk`，SHA-256 `358498a04a5679e2ad62eca0659ca68b9f7fad457b2dec5a40c7ca93679ae031`）。商城安装的应用在应用中心登记为 `manualInstall=false`，飞牛应用中心不允许本地 FPK 升级这类应用：`download/status` 返回 `installedInfo.canUpgrade=false`，`update/info` 返回 `10371 本地应用不允许更新`；同时 5.9.2 自带更新逻辑只接受普通权限标准包。5.9.2 内置的应用内自更新可用于在线升级到 6.0.1（`update/store-latest.json` 标准版目标 6.0.1，含商店格式兼容标记的普通权限包）。迁移/升级：应用中心卸载应用岛并选择「保留应用数据（推荐）」，再通过「手动安装」上传对应 FPK；也可从全新 5.9.2 商城安装直接点击应用内更新到 6.0.1（6.0.1 标准版使用应用内自更新，不再受应用中心 10371 本地应用限制）。

**同版本/商城限制**：飞牛应用中心对同版本替换返回 `installedInfo.canUpgrade=false`，对商城安装应用用本地文件更新返回 `10371 本地应用不允许更新`；出现这些拒绝时保留当前版本并提示手动安装。修改 `update/latest.json` 时需同步核对 `update/packages/` 与 SHA-256。

## 商城审核模式远程开关

`update/store-mode.json`（Gitee 控制，GitHub 镜像）字段：`schemaVersion: 1`、`storeReviewMode`（布尔）、可选 `updatedAt`、`note`、`feedbackUrl`（反馈地址 HTTPS）。服务端优先读取 Gitee raw（带时间戳参数避免缓存），失败回退 GitHub raw；结果缓存到应用数据 `store_mode.json`。`storeReviewMode: true` 时隐藏应用列表/在线更新/仓库链接相关 UI，并从服务端隐藏 `/api/apps`（仅网络诊断/系统监控两项最小内置应用）/`/api/sources`/`/api/external`/`/api/update`、禁用端口映射/扫描/存储接口，`/api/about` 返回 `storeReviewMode: true` 且不返回更新地址/仓库信息；`false` 时恢复完整功能。5.9.2 商城初始包 `dist/store-review/all/fn-port-relay-5.9.2-store-review.fpk` 仅作历史入口保留，不再发布基础版更新；发布包/代码说明见仓库 README。

## 4.0.x 导航/反馈配置

- 界面偏好存于应用数据 `ui_preferences.json`，通过 `GET/PATCH /api/ui/preferences` 保存（展示风格、导航/菜单显示与顺序、快捷指标、侧栏状态）。
- 反馈地址由远程 `update/store-mode.json` 的 `feedbackUrl` 控制（HTTPS，默认 surveyplus 表单），前端约 15 秒轮询更新；弹窗使用 iframe 展示，可关闭悬浮按钮。
- 上架审核模式最小权限：仅展示并允许网络诊断、系统监控两项内置应用；端口映射/端口扫描/存储空间默认不安装且在审核模式隐藏、接口返回 `403 STORE_REVIEW_MODE`；其他在线应用维持第三方/飞牛应用目录机制。


## 二级分类与单应用配置

- 远程索引条目、外部 FPK `release.json` 和声明式 `app.json` 均强制要求 `category`（`ai/tools/media/music/system/download/life/games/other`）。
- 用户可在工具箱中分别设置首页和左侧菜单的入口、顺序、快捷指标和自定义图标。飞牛系统桌面图标由系统管理。
- 分类来自开发者声明。卡片、列表和紧凑三种视图只在应用列表中切换。接口及字段详见 [应用规范](APP_SPEC_V1.md#92-通用界面能力由工具箱统一提供)。
