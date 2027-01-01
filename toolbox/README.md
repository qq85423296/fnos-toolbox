# 飞牛工具箱官方应用源

本目录是工具箱可直接订阅的官方应用目录（索引序号 12），包含声明式应用与外部飞牛安装包（FPK）。

- GitHub 入口：`https://github.com/qq85423296/fnos-toolbox`
- Gitee 入口：`https://gitee.com/zhpjuyun/fnos-toolbox`
- 默认目录：仓库根目录下的 `toolbox/`

在工具箱“应用列表 → 应用源”中点击“添加 GitHub 官方源”或“添加 Gitee 官方源”，预览并确认来源指纹后即可看到并安装应用。来源目录签名公钥指纹由 `source.json` 计算；首次添加时管理员需核对预览指纹。

包含的应用：

- `fn.toolbox.memory` 1.0.0：内存仪表（`metrics.memory.read`）
- `fn.toolbox.cpu` 1.0.1：CPU 负载（`metrics.cpu.read`）
- `fn.toolbox.capacity` 1.0.1：卷容量看板（`metrics.storage.read`）
- `fn.toolbox.traffic` 1.0.1：网络吞吐（`metrics.network.read`、`metrics.cpu.read`，新增权限更新时需确认）
- `fn.toolbox.editor` 1.0.2（external FPK）：文档编辑器独立飞牛安装包，appname `com.qq85423296.fnos-editor`，x86 Root/CGI 本地版
- `fn.toolbox.media-bridge` 1.1.7（external FPK）：T3 影视桥独立飞牛安装包，appname `t3-media-bridge`，x86 / ARM，依赖 `nodejs_v24`

文件说明：

- `source.json`：来源身份、名称与 Ed25519 公钥；
- `index.json` + `index.json.sig`：目录内容与分离签名（序号只增）；
- `releases/<appId>/<version>/release.json` + `.sig` + `app.zip`：声明式应用发布描述、签名与白名单包；
- 外部 FPK 条目使用 `release.json` + `.sig` + 平台 `.fpk` 制品（`type: "external"`），由飞牛应用中心负责实际安装、卸载与权限确认。

应用源只展示与安装声明式应用，不执行任意脚本；能力、权限与视图字段约束见 [应用与软件源规范 v1](../docs/APP_SPEC_V1.md)。

## 第三方应用提交

其他开发者希望把自己的单应用加入官方应用列表时，请将文件提交到 `toolbox-src/releases/<应用ID>/<版本号>/`（声明式应用提供 `app.json`、`view.json`、`LICENSE` 等；外部 FPK 应用提供 `external.json` 与 `.fpk`），通过 GitHub/Gitee Pull Request 提交审核。不要直接修改本目录 `toolbox/` 下的签名产物。完整目录、字段、审核和显示流程见 [第三方应用提交与上架指南](../docs/SUBMIT_APP.md)。



## 第三方源开发规则（5.0.1）

- **Git 仓库地址**：公开 `https://github.com/<owner>/<repo>` 或 `https://gitee.com/<owner>/<repo>`（可用 `tree/<branch>/<dir>`）；默认 `toolbox/` 目录，禁止 HTTP、内网地址、凭据 URL 与未知主机。
- **必填二级分类**：`app.json`、外部 FPK `release.json`、`index.json` 条目必须包含 `category`，取值 `ai / tools / media / music / system / download / life / games / other`；缺失或非法会被拒绝。
- **签名与结构**：`source.json`（Ed25519 公钥、sourceId、mirrors）、`index.json + .sig`（sequence 只增）、`releases/<appId>/<version>/release.json + .sig`，制品仅允许白名单文件/外部 FPK；索引、release 与制品摘要全部校验。
- **界面设置**由工具箱提供。开发者声明分类、名称和图标。用户可设置工具箱首页和左侧菜单的显示与排序、首页快捷指标或自定义图标（PNG/JPEG/WebP，最大 256 KB）。应用列表独立切换卡片、列表和紧凑视图。飞牛系统桌面图标由飞牛管理。
- **声明式限制**：仅 `app.json / view.json / LICENSE / icon.png`；后台固定关闭；只读能力白名单 `metrics.memory.read / metrics.cpu.read / metrics.storage.read / metrics.network.read`。
- **外部 FPK**：必须声明 `appname/displayName/kind/privilege/artifacts`，与包内 manifest 一致；禁止发布 `fn-port-relay`；由飞牛应用中心安装。
- **大文件分片（强制）**：单个外部 FPK 超过 8 MiB 必须拆分为不超过 8 MiB 的分片，`release.json` 使用 `artifacts[].parts` 记录每片路径、大小与 SHA-256；构建脚本会自动切片，不能发布依赖 Gitee 登录才能下载的大文件。
- **安全/合规**：首次来源指纹 TOFU 确认；指纹变化必须重新预览确认；不得提权、绕过管理员确认、冒用发布者或携带脚本/远程资源；违反规则来源会被移除或暂停。
