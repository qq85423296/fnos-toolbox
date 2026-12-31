# 第三方应用提交与上架指南

本文说明如何把第三方单应用提交到应用岛远程仓库，审核通过后显示在应用岛「应用列表」中，像应用岛官方应用一样供用户发现、安装和卸载。

- GitHub 仓库：<https://github.com/qq85423296/fnos-toolbox>
- Gitee 仓库：<https://gitee.com/zhpjuyun/fnos-toolbox>
- 官方远程应用源目录：仓库根目录下的 `toolbox/`

## 1. 先选择应用类型

| 类型 | 适用场景 | 提交文件 | 能力限制 |
|---|---|---|---|
| `declarative` 声明式应用 | 只读展示、指标、说明、有限按钮动作（例如内存、CPU、容量仪表） | `app.json`、`view.json`、`LICENSE`、可选 `icon.png`/`notes.json` | 由应用岛壳按签名 JSON 安全渲染；禁止 HTML、脚本、表达式、远程资源和后台运行；只读能力见下表 |
| `external` 外部 FPK 应用 | 自有独立进程/服务、需要后台任务、Docker Compose、自有后端或需要 `root`/`package` 权限的完整应用 | `external.json` 和对应平台 `.fpk` 制品 | 只做目录展示与安装入口；实际下载、权限确认、安装、启停、卸载由飞牛应用中心完成；不继承应用岛高级版权限 |

当前声明式只读能力白名单：`metrics.memory.read`、`metrics.cpu.read`、`metrics.storage.read`、`metrics.network.read`。新增能力需先向应用岛提交能力提案并接受版本评审，清单不能自行声明未开放能力。

## 2. 提交到哪个目录

在仓库的以下目录创建提交内容：

```text
toolbox-src/releases/<应用ID>/<版本号>/
```

- 应用 ID 必须是反向域名格式 `<发布者>.<应用>`，例如 `com.example.mytool`、`org.acme.smart-fan`。
- `publisherId` 必须是应用 ID 去掉最后一段的命名空间（上例分别为 `com.example`、`org.acme`）；不能使用官方命名空间 `fn.toolbox`，也不能冒用其他发布者。
- `<版本号>` 使用严格 SemVer，例如 `1.0.0`、`1.2.3`；更新应用时新建更高版本目录，不要覆盖旧版本目录。
- 提交 PR 时**只新增/修改 `toolbox-src/releases/...`**；不要修改 `toolbox/` 下的签名产物，不要提交任何私钥、令牌或生产凭据。

### 方式 A：声明式应用目录示例

```text
toolbox-src/releases/com.example.mytool/1.0.0/
├── app.json        # 必填：应用清单与权限声明
├── view.json       # 必填：页面视图（JSON）
├── LICENSE         # 必填：许可证正文
├── icon.png        # 可选；若 menu.icon="icon.png" 则必填，PNG ≤512×512
└── notes.json      # 可选：["1.0.0 更新说明", "..."]
```

`app.json` 必填信息：
- `schemaVersion: 1`、`id`、`publisherId`、`name`、`summary`、`version`（与目录名一致）
- `type: "declarative"`、`license`（SPDX 标识）
- `compatibility: { shell: ">=1.0.0 <2.0.0", api: 1, platforms: ["any"] }`
- `menu: { title, category, icon? }`、`entry: "view.json"`
- `permissions: [{ capability, reason }]`（只能使用当前只读白名单）
- `runtime: { mode: "onOpen" | "manual", background: false }`
- `data: { schemaVersion: 1, retention: "ask" }`、`requires: []`、`optional: []`
- `category`（必填二级分类）：`ai` / `tools` / `media` / `music` / `system` / `download` / `life` / `games` / `other`

`view.json` 必填信息：`schemaVersion: 1`、`title`、`actions`（最多 8 个，`trigger` 为 `open`/`button`，绑定已声明能力）和 `blocks`（最多 24 个，类型仅 `gauge`/`stat`/`text`/`notice`/`button`）。字段只能绑定 `action.field` 白名单字段，禁止脚本、表达式、HTML、自定义样式、远程图标和外部 URL。

### 方式 B：外部 FPK 应用目录示例

```text
toolbox-src/releases/com.example.myapp/1.0.0/
├── external.json       # 必填：目录元数据、权限与制品列表
├── myapp-x86.fpk       # 对应平台 FPK（文件名与 artifacts.path 一致）
└── myapp-arm.fpk       # 如有 ARM 制品则一并提交
```

`external.json` 必填信息：
- `name`：应用显示名称；`summary`：一句话简介
- `publisherId`：发布者命名空间；`appname`：飞牛应用包名（与应用 ID 域名无关，但必须与 FPK 内 `manifest` 一致）
- `displayName`：应用中心显示名称；`kind`：`native` 或 `docker`；`privilege`：`root` 或 `package`
- `notes`：更新说明字符串数组；`category`：同上九个二级分类之一
- `artifacts`：`[{ "platform": "x86" | "arm" | "any", "path": "<相对当前版本目录的 FPK 文件名>" }]`

FPK 包要求：
- 推荐使用飞牛开发者签名打包；包内 `manifest` 的 `appname`、`version`、`display_name`、`platform` 必须与 `external.json`、版本目录一致，`config/privilege` 的 `run-as` 必须与 `privilege` 一致，`kind` 按包内容为原生服务或 Docker Compose。
- 禁止发布 `fn-port-relay` 自身；外部 FPK 只进入应用目录，不会写入声明式注册表，不直接执行或继承应用岛高级版权限；安装时由飞牛应用中心展示权限并确认，需交互向导或平台拒绝时提示用户到应用中心手动安装。

## 3. 提交 PR 需要附带的信息

每个 PR 描述中请写清：
1. 应用名称、应用 ID、版本号、发布者/作者与联系方式；
2. 用途概述、目标用户、主要功能与界面截图（如有）；
3. 权限清单及每个权限的必要理由（声明式应用列出 capability；外部 FPK 列出 `kind`/`privilege` 与所需系统能力）；
4. 第三方代码、素材与图标来源及许可证；
5. 是否支持 x86 / ARM，以及已在哪些飞牛版本/设备测试；
6. 更新说明（已写入 `notes.json` 或 `external.json` 时注明）。

请只提交一个应用/一个版本的改动，保持目录完整；不要在 PR 中包含构建缓存、私钥、账号密码、用户数据或签名密钥。

## 4. 审核与显示流程

1. **提交**：在 GitHub 或 Gitee 向 `main` 分支提交 Pull Request（或先开 Issue 说明意向）。
2. **审核**：维护者检查应用类型、目录结构、字段/权限是否符合规范、分类与描述是否准确、图标/许可证是否合规、是否存在脚本/越权/冒名/隐私风险、FPK 元数据与签名是否匹配。
3. **合并与签名**：审核通过后合并到 `main`，维护者运行 `scripts/build-toolbox-source.mjs`（使用受控私钥，私钥不入库）重建并签名以下产物：
   - `toolbox/index.json`、`toolbox/index.json.sig`（递增目录序号）
   - `toolbox/releases/<应用ID>/<版本号>/release.json`、`release.json.sig`
   - 声明式应用：`app.zip`；外部 FPK 应用：对应 `.fpk`
   未通过审核或直接修改 `toolbox/` 下生成文件的 PR 不会合并。
4. **用户可见**：用户打开应用岛「应用列表 → 应用源」刷新官方 GitHub/Gitee 源后，应用出现在“应用列表”，可查看详情、查看权限并安装；声明式应用安装后自动进入“我的应用”菜单，外部 FPK 应用安装后由应用中心管理生命周期。
5. **后续更新**：发布新版本时新增 `toolbox-src/releases/<应用ID>/<新版本>/` 并再次提交 PR。声明式应用新增权限时用户需要在应用岛重新确认；外部 FPK 升级由飞牛应用中心处理权限确认。
6. **下架/撤销**：违规或存在安全问题的应用可由维护者从目录撤销/暂停，已安装应用保留但冻结更新；详情见 [APP_SPEC_V1.md](APP_SPEC_V1.md)。

## 5. 不想提交官方目录？

开发者也可以自行托管一个包含 `toolbox/` 目录的 GitHub/Gitee 仓库，按 [APP_SPEC_V1.md](APP_SPEC_V1.md) 生成自己的 `source.json`、签名 `index.json`、`release.json`/`.sig` 和制品，然后由用户在应用岛「应用列表 → 应用源」粘贴仓库地址添加为第三方源。第三方源同样需要管理员首次确认来源指纹，规则和校验与官方源一致。

## 6. 官方现有应用示例

官方源当前条目可参考仓库 `toolbox-src/releases/`：
- 声明式示例：`fn.toolbox.memory`、`fn.toolbox.cpu`、`fn.toolbox.capacity`、`fn.toolbox.traffic`
- 外部 FPK 示例：`fn.toolbox.editor`、`fn.toolbox.media-bridge`

更完整的字段、安全边界和能力说明见 [APP_SPEC_V1.md](APP_SPEC_V1.md)，远程源签名结构见 [REMOTE_SOURCE.md](REMOTE_SOURCE.md)。
