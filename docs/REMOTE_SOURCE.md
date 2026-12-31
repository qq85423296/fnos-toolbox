# 远程应用源与在线更新配置

## 官方地址

| 用途 | GitHub | Gitee |
|---|---|---|
| 项目主页 | https://github.com/qq85423296/fnos-toolbox | https://gitee.com/zhpjuyun/fnos-toolbox |
| 远程应用源（目录） | https://github.com/qq85423296/fnos-toolbox | https://gitee.com/zhpjuyun/fnos-toolbox |
| 更新元数据 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/latest.json | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/latest.json |
| 标准版 5.3.0 包 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.3.0-standard-x86.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.3.0-standard-x86.fpk |
| 高级版 5.3.1 包 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.3.1-advanced-x86.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.3.1-advanced-x86.fpk |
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

## 在线更新配置

`update/latest.json` 使用 `schemaVersion: 2`，包含：

- `version`（当前发布最高版本，5.3.1）、`releasedAt`、`notes`、`changelogUrl`、`releaseUrl`、`installSupported: true`；
- `editions.standard` / `editions.advanced`：各自的目标版本（5.3.0 / 5.3.1）、可用性与说明；
- `packages.x86`（标准版，`run-as=package`）与 `packages.root-x86`（高级版，`run-as=root`），每项含 `edition`、`version`、`platform`、`appname`、`privilege`、`url`、`gitee`、`size`、`sha256`。

工具箱“在线检测更新”和 `/api/update/check` 按 GitHub → Gitee 顺序读取并校验该配置；`/api/update/prepare` 下载目标包后校验大小、SHA-256、FPK 内 manifest（应用标识/版本/架构）、`config/privilege` 的 `run-as`、`TOOLBOX_EDITION` 标记及标准版不含/高级版包含 `scanner-worker.mjs`，再暂存到应用数据目录 `updates/`。管理员确认后，前端调用同源飞牛应用中心接口 `/app-center/v1/download/task`、`/app-center/v1/update/info`、`/app-center/v1/update/task`、`/app-center/v1/update/status` 完成安装并等待健康接口版本/版本类型变化。

**同版本限制**：飞牛应用中心对同版本替换返回 `installedInfo.canUpgrade=false`；因此标准版切换高级版必须选择更高版本的目标包（当前标准 5.3.0 → 高级 5.3.1）。普通更新保持当前版本类型。当前构建为未签名本地调试包，应用中心按未验证提示处理，不能作为商店正式发布件。修改 `update/latest.json` 时使用 `scripts/build-update-metadata.mjs` 同步更新 `update/packages/` 并核对 SHA-256。

## 商城审核模式远程开关

`update/store-mode.json`（Gitee 控制，GitHub 镜像）字段：`schemaVersion: 1`、`storeReviewMode`（布尔）、可选 `updatedAt`、`note`、`feedbackUrl`（反馈地址 HTTPS）。服务端优先读取 Gitee raw（带时间戳参数避免缓存），失败回退 GitHub raw；结果缓存到应用数据 `store_mode.json`。`storeReviewMode: true` 时隐藏应用列表/在线更新/仓库链接相关 UI，并从服务端隐藏 `/api/apps`（仅网络诊断/系统监控两项最小内置应用）/`/api/sources`/`/api/external`/`/api/update`、禁用端口映射/扫描/存储接口，`/api/about` 返回 `storeReviewMode: true` 且不返回更新地址/仓库信息；`false` 时恢复完整功能。商城提交包 `dist/store-review/x86/fn-port-relay-3.3.0-store-review.fpk` 使用 `TOOLBOX_STORE_MODE_DEFAULT=on` 作为远程不可用时的默认隐藏回退；发布包/代码说明见仓库 README。

## 4.0.x 导航/反馈配置

- 界面偏好存于应用数据 `ui_preferences.json`，通过 `GET/PATCH /api/ui/preferences` 保存（展示风格、导航/菜单显示与顺序、快捷指标、侧栏状态）。
- 反馈地址由远程 `update/store-mode.json` 的 `feedbackUrl` 控制（HTTPS，默认 surveyplus 表单），前端约 15 秒轮询更新；弹窗使用 iframe 展示，可关闭悬浮按钮。
- 上架审核模式最小权限：仅展示并允许网络诊断、系统监控两项内置应用；端口映射/端口扫描/存储空间默认不安装且在审核模式隐藏、接口返回 `403 STORE_REVIEW_MODE`；其他在线应用维持第三方/飞牛应用目录机制。


## 二级分类与单应用配置

- 远程索引条目、外部 FPK `release.json` 和声明式 `app.json` 均强制要求 `category`（`ai/tools/media/music/system/download/life/games/other`）。
- 用户可在工具箱中分别设置首页和左侧菜单的入口、顺序、快捷指标和自定义图标。飞牛系统桌面图标由系统管理。
- 分类来自开发者声明。卡片、列表和紧凑三种视图只在应用列表中切换。接口及字段详见 [应用规范](APP_SPEC_V1.md#92-通用界面能力由工具箱统一提供)。
