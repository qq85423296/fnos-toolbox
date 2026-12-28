> 仓库说明：本文为应用与软件源规范 v1设计文档，原文档中的相对源码链接按开发工作区路径书写；在本仓库中源码根为仓库根目录。

# 飞牛工具箱应用与软件源规范 v1

2026-12-27 · v1 实现约定（2.9.0）· 配套 [架构与产品方案](toolbox-app-architecture.md)

本文约定工具开发者、软件源维护者和壳各自的责任。第 1–7 节定义目标模型，第 8 节记录 2.9.2 已落地并与实现逐项对齐的 v1 约定；未在运行时启用的能力（独立应用适配器、FPK/Docker 代装、标准版与高级版在线切换、自动更新等）仍须按渠道和平台确认后另行实现。JSON 用于说明结构，域名和摘要为示例，无法用来安装。商城版可用范围以平台审核为准。

## 1. 先选交付方式

| 类型 | 能交付什么 | 执行与信任边界 |
|---|---|---|
| `bundled` 随包模块 | 经项目评审的前端、后端、迁移逻辑和静态资源 | 随签名主包发行。构建清单固定模块及入口，线上软件源不能声明成此类型 |
| `declarative` 声明工具 | 表单、列表、指标、图表、说明和有限的预置动作 | 壳渲染 JSON，执行已授权的固定操作。可以从已获准的多源目录安装 |
| `external` 独立应用 | 需要自定义服务、独立数据权限、额外设备权限或复杂后台业务的软件 | 自己的系统包和进程。目录仅描述兼容关系、发布方和经用户确认的连接方式，不能借壳执行安装脚本 |

把内存使用率做成大字仪表时，选 `declarative`。需要新的通用图表或只读能力，先向壳提交能力提案并接受版本评审。需要自行执行后端代码或管理容器，选独立应用。工具箱 v1 不开放从远端执行自定义 JavaScript、WASM、二进制、安装钩子或脚本。

## 2. 仓库结构与订阅

一个仓库可发布多个应用，一个应用可有多个版本。官网、GitHub、Gitee 使用同一份索引结构。官网可作为索引源或受信入口，不要求开发者同步到所有平台。

```text
toolbox/
  source.json                       源身份、目录签名公钥和镜像声明
  index.json                        签名目录正文
  index.json.sig                    目录的分离签名
  releases/org.example.memory/1.0.0/
    app.zip                         只读声明包，内含 app.json、view.json、icon.png、LICENSE
    release.json                    绑定应用、版本、制品摘要和权限摘要
    release.json.sig                开发者签名
```

- 管理员可直接添加 `https://github.com/<owner>/<repo>` 或 `https://gitee.com/<owner>/<repo>`。分别存储平台、仓库所有者、仓库名、分支和索引目录。默认读取仓库默认分支下的 `toolbox/index.json`，默认分支无法确定时让管理员选择。官网地址仅使用内置或明确确认的 HTTPS 域名。
- GitHub 用公开 Contents/Raw 接口，Gitee 用对应公开原始文件接口。适配器按字段构造路径，不拉整库，不执行 README 或构建脚本，不解析网页套取真实账号。仓库无标准索引时提供规范入口。v1 不接入私有仓库凭据。
- 初次添加显示来源和待核验指纹。工具箱官方源公钥随壳固定。第三方源应通过独立渠道比对指纹，未验证时只能预览纯文本信息。仅从同一仓库下载公钥与签名不足以建立信任。
- 信任源只允许展示该目录。第三方应用发布者还须有单独经确认的公钥及命名空间授权。管理员可一次确认同源同发布者，界面分项列明。索引不能自行授予「官方」身份或替换已信任密钥。
- 同源镜像要求源身份、公钥、目录序号和正文摘要一致。网络失败可切换，同序号不同正文或摘要失败则停止并报告。不同源同名工具按来源分别显示，同一应用不同发布者不能覆盖，保留官方命名空间。真正的镜像合并为一项。

## 3. 索引和版本

```json
{
  "schemaVersion": 1,
  "sourceId": "org.example.tools",
  "sequence": 42,
  "issuedAt": "2026-12-27T00:00:00Z",
  "expiresAt": "2027-01-03T00:00:00Z",
  "entries": [
    {
      "id": "org.example.memory",
      "publisherId": "org.example",
      "publisherKeyId": "example-app-key-1",
      "name": "内存仪表",
      "summary": "打开时读取一次本机内存使用率",
      "type": "declarative",
      "version": "1.0.0",
      "channel": "stable",
      "release": "releases/org.example.memory/1.0.0/release.json",
      "releaseSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  ],
  "revocations": []
}
```

- `source.json` 至少声明 `schemaVersion / sourceId / name / signingKeys / mirrors`。密钥 ID 是索引，指纹以实际公钥计算。新增镜像和密钥变更需按已信任的策略核验。来源删除和撤销信任是两个明确的操作。
- 目录用 UTC 时间和递增序号，持久化每源已接受的最大序号。拒绝回放、过期、未来时间异常、重复键或未知主版本。离线时只显示上次有效缓存和时间，不以过期声明安装新版本。时间异常显示需校时。
- 发布描述 `release.json` 必含 `id / publisherId / publisherKeyId / version / channel / type / releasedAt / notes / manifestSha256 / artifacts`。每个制品记录 `platform / path / size / sha256`，`path` 相对发布描述目录。签署的清单摘要涵盖权限和后台声明。声明包平台为 `any`，独立软件按 `x86` 或 `arm` 单列。独立应用仅展示经审核的安装信息，不从制品地址执行 FPK。
- 索引可列多版。按发布者身份、应用 ID、渠道和平台筛选兼容版本，再按语义化版本选最高可用版本。默认稳定版，预发行须明确选择。同一发布者的同一版本制品不可变，变更必须发布新版本。禁止按字符串比较版本，禁止从别的源静默接管。
- 工具箱主程序的标准版与高级版由官方单独维护。版本类型、发布渠道和版本号分别判断。第三方源无权发布主程序、触发版本类型切换、申请系统运行身份或继承高级版权限。独立软件必须自行完成受支持的授权流程。
- 典型安装链为「目录签名 → 发布描述摘要与发布者签名 → 包摘要 → 应用清单和资源验证」。索引仅用于预览，授权对话框依据已验证的清单生成。用仓库链接添加源不代表信任仓库中的所有文件。

以下为 `release.json` 的配套示例。实际发版需用真实文件长度、摘要与分离签名替换演示值。

```json
{
  "id": "org.example.memory",
  "publisherId": "org.example",
  "publisherKeyId": "example-app-key-1",
  "type": "declarative",
  "channel": "stable",
  "version": "1.0.0",
  "releasedAt": "2026-12-26T00:00:00Z",
  "notes": ["新增只读内存仪表"],
  "manifestSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "artifacts": [
    {
      "platform": "any",
      "path": "app.zip",
      "size": 8192,
      "sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
    }
  ]
}
```

## 4. 应用清单和页面

### 4.1 一个最小应用

`app.json` 描述安装后的工具。`menu` 是展示建议，最终路径由壳分配。

```json
{
  "schemaVersion": 1,
  "id": "org.example.memory",
  "publisherId": "org.example",
  "name": "内存仪表",
  "summary": "打开时读取一次本机内存使用率",
  "version": "1.0.0",
  "type": "declarative",
  "license": "MIT",
  "compatibility": {
    "shell": ">=1.0.0 <2.0.0",
    "api": 1,
    "platforms": ["any"]
  },
  "menu": { "title": "内存仪表", "category": "system", "icon": "icon.png" },
  "entry": "view.json",
  "permissions": [
    { "capability": "metrics.memory.read", "reason": "显示内存占用百分比" }
  ],
  "runtime": { "mode": "onOpen", "background": false },
  "data": { "schemaVersion": 1, "retention": "ask" },
  "requires": [],
  "optional": []
}
```

`view.json` 只能引用壳认可的组件、操作和返回字段。

```json
{
  "schemaVersion": 1,
  "title": "内存仪表",
  "actions": [
    { "id": "snapshot", "trigger": "open", "capability": "metrics.memory.read" }
  ],
  "blocks": [
    { "type": "gauge", "label": "内存使用率", "value": "snapshot.usedPercent", "unit": "%" },
    { "type": "button", "label": "刷新", "action": "snapshot" }
  ]
}
```

打开视图请求一次 `metrics.memory.read`，返回 `usedPercent` 和时间戳。只允许绑定已声明字段，不计算字符串表达式。再点刷新才请求第二次。取数由壳的只读接口完成，无需启动「系统监控」或其历史定时器。没有权限显示「授权后可用」，无指标显示「未提供」，不能用 0 代替缺失。

### 4.2 字段约束

| 字段 | v1 规则 |
|---|---|
| `id`、`publisherId` | 反向域名式小写 ID，字母开头，分段允许数字和短横线，总长不超过 96。发布者经核验后拥有命名空间。用户改显示名不改变 ID。首批官方工具同样使用完整 ID |
| `version`、`compatibility` | 工具版本为 SemVer，明确最低和最高兼容壳版本、能力 API 主版本、平台。fnOS 版本按平台规则独立比较，不把系统版本强转为 SemVer |
| `name / summary / menu` | 纯文本，禁止 HTML、控制字符和冒充系统身份。图标只接受包内已校验的 PNG，缺失使用壳默认图标。分类由壳枚举，排序由用户决定 |
| `type / entry` | 壳用渠道策略限制类型。声明工具固定为包内 `view.json`，不得传 URL、路由、可执行入口或加载外部内容 |
| `permissions` | 每条包含能力名和用途，涉及范围时附约束。未知权限拒绝，默认没有权限。请求不等于授予，最终范围保存在本地 |
| `runtime` | 默认 `onOpen`。声明工具 v1 只允许 `onOpen` 或 `manual`，`background=false`。随包工具的后台模式还需登记停止条件、最大并发、超时、休眠和资源上限 |
| `data` | 有版本的独立设置和保留策略。默认询问且预选保留设置。缓存随卸载清退，不能要求删除外部用户文件。v1 声明包无自定义数据迁移代码 |
| `requires / optional` | 仅允许版本化的壳能力，缺必需能力时阻止安装，缺可选能力时解释降级。v1 不允许第三方应用相互启动或静默安装依赖 |
| `license` | SPDX 标识及随包许可正文，列明素材、第三方代码的来源与许可。审核显示联系渠道、文档地址、更新记录和数据处理声明 |

### 4.3 权限表

| 能力举例 | 首版可申请者 | 最小限制 |
|---|---|---|
| `settings.self` | 随包、声明工具 | 仅自己与当前用户的设置，限额，禁止读取其他应用配置 |
| `metrics.memory.read` | 随包、经授权的声明工具 | 只返回聚合指标，不含进程名、路径和身份 |
| `network.diagnostics` | 随包工具 | 受限类型和端点，用户明确触发，不能给第三方任意联网 |
| `proxy.manage` | 映射模块 | 仅管理员、目标受限、单独核验 HTTP 和 WS，不向目录提供 |
| `storage.metadata.read`、`storage.hash` | 经评审的随包工具 | UID、目录、读权限和限额分开核定。哈希涉及读取文件内容需单列 |
| `storage.move`、`storage.delete` | 经评审的随包工具 | 分开授权。逐次确认、校验源目标与权限，拒绝越界，禁后台自动执行 |
| `background.history` | 经评审的随包工具 | 明示频率、保留时间、停止开关，撤权立即停止 |

**2.9.0 实际开放范围：** 声明式应用 v1 只开放 `metrics.memory.read`（返回 `usedPercent / totalBytes / usedBytes / freeBytes / sampledAt`，由壳读取本机聚合内存占用，不包含进程或路径）。其余能力仅保留给经评审的随包模块；`proxy.manage`、`storage.*` 等不会授予第三方声明式应用。新增能力需一并提交用户可读的理由、参数和结果字段、风险、范围、超时、审计、撤销语义和拒绝用例；正式加入壳前清单不能自行定义它。

## 5. 服务端契约与持久化

以新包的网关前缀为根。以下 `/api/v1` 与 `/plans`、`/operations` 为后续版本规划；2.9.0 实际使用现有 `/api` 前缀与简化接口，详见第 8 节。管理 API 仅供工具箱自己的管理页面调用，业务动作由壳在 `/api/apps/{id}/actions/{name}` 下分发。

| 方法及相对路径 | 行为 |
|---|---|
| `GET /catalog`、`GET /apps` | 分别返回可见候选和安装状态，附来源、兼容原因、可用操作、注册表修订号和最近验证时间 |
| `POST /sources/preview`、`POST /sources` | 预检仓库、返回待核验指纹，管理员确认后订阅，均不安装 |
| `POST /sources/{source}/refresh`、`PATCH /sources/{source}`、`DELETE /sources/{source}` | 刷新、启停或移除，操作影响单独展示 |
| `POST /plans` | 指定来源、应用、版本和操作。返回不可修改的计划号、摘要、授权差异、占用、影响与有效期 |
| `POST /operations` | 提交计划号、确认范围和幂等键。校验发起人、当前版本与修订号，创建操作，返回 `202` 和操作号 |
| `GET /operations/{id}`、`POST /operations/{id}/cancel` | 读取阶段、进度、可取消状态和错误。进入不可中断的写入后不得误报取消成功 |
| `GET /navigation`、`PATCH /preferences/menu` | 返回当前用户可用条目，保存排序、置顶和隐藏偏好 |
| `GET /apps/{instance}/resources`、`GET /apps/{instance}/grants` | 查看当前任务、资源和授权范围。撤权走单独管理操作 |
| `POST /updates/check` | 根据渠道返回可核验版本和安装途径，不因检查执行安装。无支持能力的构建不注册该接口 |

**操作类型**包括 `install`、`enable`、`disable`、`update`、`uninstall`、`revoke` 和 `rollback`。低风险一键操作由同一按钮依次完成预检和提交，需确认的差异必须先展示。过期计划或并发写冲突返回 `409` 后重新预检，不重用旧确认。后台任务使用服务端生成的实例身份，视图不得自报应用、UID 或已授权路径。所有业务 API、WS 和静态资源都经过实例状态和权限校验。

**本地记录**建议先由单一管理服务串行写入小型注册表，元数据和用户文件隔离。不为第一版新增数据库服务。数据量需要时可替换底层存储，保持对外接口稳定。

| 逻辑记录 | 关键字段及约束 |
|---|---|
| 软件源 | 本地源 ID、平台、仓库、分支、目录、公钥指纹、序号、最近有效摘要、缓存、失败和暂停时间 |
| 安装 | 永久发布者身份 + 应用 ID 唯一，记录来源、版本、制品摘要、授权修订、运行策略、启停意图、实例代号、数据版本 |
| 授权和偏好 | 应用、用户、能力、范围引用、同意版本、到期与撤销记录。个人菜单与全局启停分表 |
| 操作和恢复 | 操作号、幂等键、预期修订、旧版本和目标、已完成步骤、待清退资源、恢复指针及错误 |
| 审计 | 时间、操作者标识、应用、版本、动作、结果。避免记录用户路径、正文、外联查询内容、登录信息 |

**目录布局**以应用私有数据根为边界。`registry/` 存已提交状态和修订，`catalog/` 放可重建索引，`packages/<localId>/<digest>/` 放校验后的不可变材料，`apps/<localId>/` 放设置和按用户隔离的数据，`staging/<op>/` 仅存未提交候选。`localId` 由服务生成，不使用任意仓库字符串拼接目录。升级失败不能只改代码指针而不处理数据格式。

**提交和恢复**采用单写者、每应用独占和短时全局修订锁。持久化操作意图，先在同一文件系统暂存并验证新版本，再停旧实例，在隔离状态执行必要的数据格式升级和健康检查，原子切换注册表引用，最后对外开放。使用有版本的数据副本和恢复日志，多文件操作不能只靠一次 rename 宣称全部原子。启动时先核对日志、指针和摘要，未提交的恢复旧状态，已提交的继续完成清退。旧应用与新应用不能同时消费同一任务。状态损坏时只进入修复页，不恢复全开。

## 6. 验证、隔离和撤销

1. **地址。** 限 HTTPS 和允许的仓库、主机及路径，拒绝嵌入凭据、本机、内网、链路本地和元数据地址。对解析到的 IPv4/IPv6、实际连接和每次跳转复核，仅允许预先支持的必要跳转。全链路不转发 NAS 登录信息或业务数据。索引、图标和安装包共用受限下载器，不能让浏览器直接加载远端卡片。
2. **签名。** 建议使用成熟库提供的 Ed25519。分离签名覆盖原始 UTF-8 文件字节，`.sig` 含固定算法、keyId 与 Base64 签名。按预先信任的来源密钥核验索引，按索引摘要和发布者密钥核验发布描述，按签名描述核对制品大小、SHA-256、清单摘要、应用名、发布者、版本和平台。FPK 仍由平台验证开发者签名，本规范签名不能代替它。
3. **包。** 建议索引上限 1 MiB，单个声明包 5 MiB，解压后 20 MiB、最多 128 项，索引 8 秒超时。按所有源合计限并发、磁盘和速率。流式限制实际解压字节，拒绝绝对路径、越界、符号或硬链接、重复或规范化后重名、设备文件、嵌套归档和未知文件。对 PNG 检查格式与解码尺寸，只读加载验证过的白名单文件。
4. **页面。** 拒绝任意 HTML、脚本、可执行表达式、动态样式、远程图标和自定义网络目标。每页有组件数量、嵌套深度与调用频率限制，动作不能递归。声明式页面只能由壳绘制，工具不能获得管理 API 访问权。独立软件使用自己的安全来源和身份验证。
5. **撤销。** 密钥正常轮换需原信任链背书并经管理员确认。丢失密钥必须重新建立信任。已验证的撤销声明限定发布者、密钥或制品范围，命中时阻断新安装并停用受影响版本，保留数据和审计。过期、失联、删除来源不等同于已确认撤销。离线时无法获知新撤销，应明确显示最近核验时间，可由管理员本地紧急停用。

## 7. 开发者如何发布和验收

### 7.1 三条接入流程

1. **声明工具。** 用模板填写清单、页面、许可和图标，在本地校验页面、能力和权限。生成不可变版本包，计算包和清单摘要，发布描述由应用开发者签名。仓库维护者核对发布描述后更新并签署索引，最后发布索引。使用方只需订阅一个仓库，工具箱代码不跟随每次发版修改。
2. **随包模块。** 开发者提交代码和清单，构建过程生成静态模块映射。壳给实例提供带作用域的存储、任务、网络、路由和审计接口。视图实现 `mount / unmount`，服务按需实现 `activate / deactivate / dispose`。关闭须幂等，禁止在 import 时启动任务，所有长任务必须通过壳登记、支持取消、超时和资源回收。同进程代码仅接受随包审核的可信模块，不能用逻辑命名空间代替系统隔离。
3. **独立应用。** 发布方提供独立安装说明、支持平台、已审查的入口标识、接口版本、授权与撤销方式、权限清单、后台工作和真实卸载路径。壳只通过已批准的适配器连接，认证失败、版本不符或无公开接口时提供清晰指引。不得自动接入同名本机服务。

计划提供开发者模板、JSON Schema、离线校验器、合成能力样本、版本签名与索引生成工具、兼容性检查和发布检查表。签名在发布者自己的受控环境完成。密钥不进仓库，工具箱不保存第三方签名私钥。这些开发工具均待实现。

### 7.2 最低验收集

| 情形 | 预期 |
|---|---|
| 新增符合规范的应用 | 刷新目录即可发现，安装后自动加入菜单，点击直接加载。壳的菜单源码无变化 |
| 同一开发者的 GitHub 和 Gitee 镜像，另一个第三方有同名条目 | 同一可信身份只显示一次，第三方独立展示。镜像故障不改变作者、摘要、版本和权限 |
| 索引被替换、摘要不符、过期、回放、冒用官方标识或撤销 | 拒绝生效，显示具体原因，不能隐式改用不可信镜像 |
| 索引不可达、限流、断网 | 缓存带时间标识，已安装工具可用。暂停该源后无新外联 |
| 越界路径、重复文件、解压超额、执行内容、未知能力 | 安装在生效前失败，不新增菜单、任务或权限 |
| 切换应用、关页、刷新、掉线和多标签页 | 按视图引用回收资源。异常断线由短期会话租约兜底，不无限采样 |
| 两人同时更新与卸载，同一按钮重复点击 | 最多一次提交，冲突明确。已卸载应用不能被先前的下载或任务重新激活 |
| 更新需扩大权限、增加后台需求或变更发布者 | 不能静默更新。保留当前可信版本，变更发布者须重新核定身份 |
| 标准版在线检查、全部更新或用户取消选择高级版 | 保持标准版权限，不提交高级版安装。只有管理员针对本次目标和权限明确确认后，才允许交给受支持的系统流程 |
| 高级版已安装，第三方工具尝试访问新增能力 | 原权限不变。未经单独评审和授权的调用被拒绝，恢复标准版时相关任务和授权一并停止 |
| 磁盘满、切换时断电、健康检查失败 | 指针与数据一致，可恢复或显示修复入口，无半安装状态 |
| 卸载时仍有监控、扫描、长连接或文件操作 | 安全中止或等当前提交完成，后台归零后才显示成功。重启、时间推进和重新联网均不复活 |
| 用户只解除独立软件的关联 | 工具箱侧停止调用，明确提示独立软件需要在其管理界面卸载 |

## 8. 5.0.1 已实现约定

### 8.1 内置应用与默认安装

- 内置应用固定为 `fn.toolbox.netdiag`、`fn.toolbox.monitor`、`fn.toolbox.mappings`、`fn.toolbox.scan`、`fn.toolbox.storage`；全新注册表只安装前两项并写入 `initialized: true`。空安装列表是有效状态，启动、升级或时间推进都不会补装。
- 随包应用版本跟随主程序版本；第三方声明式应用独立使用自身 SemVer。应用类型 `bundled / declarative / external` 中，2.9.0 只实现前两类的生命周期；`external` 只定义目录展示与连接边界，不代装。

### 8.2 仓库地址与来源信任

- 支持的地址：`https://github.com/<owner>/<repo>`、`https://gitee.com/<owner>/<repo>`、带 `tree/<分支>/<目录>` 的地址；无协议输入按 HTTPS 处理。默认分支优先用 GitHub/Gitee 公开 API 的 `default_branch`，失败时探测 `main`、`master`；默认目录 `toolbox`。拒绝非 HTTPS、凭据、非 github/gitee 主机、路径 `..`/`.`、非法分支/目录。
- 远端主机白名单：`github.com`、`api.github.com`、`raw.githubusercontent.com`、`objects.githubusercontent.com`、`gitee.com`、`raw.giteeusercontent.com`；仅 443，最多 3 次同白名单重定向；GitHub raw 连接失败时回退 GitHub Contents API；统一超时 12 秒、索引上限 1 MiB、`source.json`/发布描述 64 KiB、制品 5 MiB。
- `source.json` 支持 `schemaVersion=1`、`sourceId`、`name`、`signingKeys[{keyId, algorithm:"ed25519", publicKey(PEM)}]`、`mirrors`（同源镜像仓库地址列表）。来源信任为 TOFU：首次预览计算 `source.json` 原始字节 SHA-256 指纹，管理员确认后保存；后续刷新指纹变化直接失败（`SOURCE_CHANGED`）并保留旧缓存与错误记录，需移除后重新预览确认。下载时依次尝试主地址与已声明/服务端配置的同源镜像（当前官方源为 Gitee），GitHub raw/API 失败时自动回退；切换镜像不影响来源指纹、Ed25519 签名、发布描述摘要与制品 SHA-256 校验。
- `index.json` 与 `release.json` 各由同目录 `<文件名>.sig` 校验，`.sig` 为 `{algorithm:"ed25519",keyId,signature(Base64 64字节)}`。2.9.0 中 `source.json` 的 `signingKeys` 同时作为目录与发布描述签名信任根；`publisherKeyId` 必须指向已信任 keyId 并与目录条目一致。来源暂停（`paused=true`）后刷新和安装均不联网；移除来源保留已安装应用但冻结更新，移除时不清除其应用数据。
- 索引校验：`schemaVersion=1`、`sequence` 非负整数只增不回退；同序号必须摘要一致，否则 `INDEX_CONFLICT`；`expiresAt` 必须晚于当前时间，`issuedAt` 不得晚于当前时间 5 分钟以上；阻挡过期/回放/未来时间异常。`revocations` 支持字符串应用 ID 或 `{id, version?, publisherId?, keyId?, reason?}`；命中者不可安装，也不计入可更新目录。

### 8.3 声明式包与清单

- 发布描述 `release.json` 必含 `id / publisherId / publisherKeyId / type("declarative") / channel("stable"|"beta") / version / releasedAt / notes / manifestSha256 / artifacts`；`manifestSha256` 为 `app.json` 原始字节 SHA-256。制品 `path` 相对发布描述所在目录，平台支持 `any / x86 / arm`，2.9.0 选择 `any` 或当前架构；大小 1 B–5 MiB。
- `app.zip` 仅允许根目录文件 `app.json`、`view.json`、`LICENSE`、可选 `icon.png`，未知文件直接拒绝。ZIP 解析拒绝绝对路径、`..`、反斜杠、重复名、加密、ZIP64、未知压缩方法、数据溢出；上限 5 MiB 压缩、20 MiB 解压、128 项、单项 5 MiB，并校验 CRC32。PNG 需有效签名与 IHDR，宽高不超过 512×512。
- `app.json` 字段严格白名单：`schemaVersion=1`、反向域名式 `id` 属于 `publisherId` 命名空间、`name/summary` 纯文本、`version` SemVer、`type="declarative"`、`license` SPDX 标识、`compatibility.shell` 满足当前壳 `1.0.0`、`api=1`、`platforms` 含 `any` 或 `x86`、`menu{title,category,icon?}`、`entry="view.json"`、`permissions`、`runtime{mode:"onOpen"|"manual",background:false}`、`data{schemaVersion,retention}`、`requires=[]`、`optional=[]`。`name/summary/menu/notes` 禁止 `<`、`>`、NUL 与控制字符，长度受限。
- `view.json` 字段严格白名单：`schemaVersion=1`、`title`、最多 8 个 `actions{id,trigger:"open"|"button",capability}`、最多 24 个 `blocks`。块类型仅 `gauge / stat / text / notice / button`；`gauge/stat` 只允许 `action.field` 绑定，字段必须属于该能力白名单；`button` 必须引用已声明动作；禁止 HTML、脚本、表达式、动态样式、远程图标与自定义 URL。
- 所有约束由 `app-spec.mjs` 在写入磁盘和加载视图时重新校验；任一失败在安装生效前拒绝，不产生安装记录、菜单或权限。
- 当前只读能力白名单：`metrics.memory.read`（`usedPercent,totalBytes,usedBytes,freeBytes,sampledAt`）、`metrics.cpu.read`（`usagePercent,load1,load5,sampledAt`）、`metrics.storage.read`（`mountCount,usedPercent,totalBytes,usedBytes,freeBytes,mounts,sampledAt`，仅聚合 `/` 与 `/volN` 挂载点，不枚举用户文件/目录名）、`metrics.network.read`（`interfaceCount,rxBytes,txBytes,rxBytesPerSec,txBytesPerSec,sampledAt`，仅非回环网卡聚合，不返回接口地址/邻居/流量内容）。能力执行器不启用后台定时器，首次 CPU/网络速率采样在请求内短暂等待后完成。

### 8.4 权限确认与更新

- 安装声明式应用时，壳先下载、验签并验证完整清单；如清单有权限，首次不带 `acceptPermissions` 的请求返回 `409 PERMISSIONS_REVIEW_REQUIRED`，`details.permissions` 为实际清单权限。管理员确认后以 `acceptPermissions: true`（及 `reviewedPermissions`）重试才落盘：先写入校验后的包目录，再原子更新注册表。
- 更新必须由管理员显式触发并指定目标应用。新增权限不在原授权集合时，必须返回 `409 PERMISSIONS_REVIEW_REQUIRED` 与 `details.addedPermissions`；只有 `acceptPermissions: true` 且 `reviewedPermissions` 覆盖全部新增能力时才替换版本与授权，旧可信版本在确认前保持有效。
- 更新失败、断电或摘要不符时不留下半安装记录；旧版本包在成功切换后清理。声明式应用 v1 不执行迁移代码，保留的旧数据由壳按 `data.retention` 策略处理。官方 `fn.toolbox.traffic` 1.0.1 新增 `metrics.cpu.read` 权限，更新时需管理员重新确认；无新增权限的更新也需先确认实际清单权限后再提交 `acceptPermissions: true`。

### 8.5 实际 HTTP 接口（管理页同源，均需管理员与写操作 `x-requested-with: fetch`）

| 方法与路径 | 行为 |
|---|---|
| `GET /api/apps` | 返回合并后的全部应用（内置 + 各源最新版 + 仅剩安装记录的应用）、来源状态、修订号、`repairRequired` 与更新计数 |
| `GET /api/apps/{id}` | 返回应用详情、清单、授权；声明式应用附已校验 `view` 与已安装包内容 |
| `POST /api/apps/{id}/install`、`/update` | 安装/更新；body 可含 `sourceId`、`acceptPermissions`、`reviewedPermissions` |
| `POST /api/apps/{id}/uninstall` | 执行生命周期停止钩子、移除记录；返回 `resources.backgroundTasks` 与当前资源状态 |
| `GET /api/apps/{id}/resources` | 返回安装状态与该应用后台资源（监控计时器、存储任务等） |
| `GET /api/apps/{id}/icon` | 返回声明包内已校验 PNG 图标 |
| `POST /api/apps/{id}/actions/{action}` | 校验安装状态、清单声明与本地授权后执行只读壳能力，返回白名单字段 |
| `GET /api/navigation` | 仅按当前安装记录生成“我的应用”导航；空列表返回 `items: []` |
| `GET /api/sources`、`POST /api/sources/preview`、`POST /api/sources` | 列出、预览（返回指纹/序号/密钥/可预览条目）与添加来源；添加需携带预览指纹 |
| `POST /api/sources/{id}/refresh`、`PATCH /api/sources/{id}`、`DELETE /api/sources/{id}` | 刷新（校验指纹/序号）、启停（`paused`）与移除；路径中的 id 需 URL 编码 |
| `POST /api/apps/refresh` | 顺序刷新所有未暂停来源并汇总结果 |
| `POST /api/apps/repair` | 注册表/来源损坏时以确认文本 `重置应用注册表` 显式恢复默认两项并清空来源 |
| `GET /api/about` | 主程序版本、版本类型（standard/advanced）、能力表、GitHub/Gitee 仓库与配置的更新地址 |
| `POST /api/update/check` | 检查主程序更新；响应包含 currentEdition、editions（standard/advanced 目标版本、可用性、更新说明）、switchOptions 与 `available/latestVersion`；只检查不下载 |
| `POST /api/update/prepare` | 管理员确认后下载指定 edition 的更新包，校验大小、SHA-256、FPK 内 manifest/version/platform、run-as、TOOLBOX_EDITION 与 scanner 约束，暂存到 `updates/`；不自动安装 |
| `GET /health` | 返回 `version`、`edition`、映射数、应用修订号与已启用内置工具数 |
| `POST /api/external/fpk/stage` | 管理员 + 写保护头 + `application/octet-stream` 原始 FPK；校验 gzip/tar/manifest（appname/version/display_name/platform）、禁止 `fn-port-relay` 自身、按 `docker/docker-compose.y*ml` 识别 `native|docker`；暂存到 `external/` 0600（每次清理旧 `.fpk`） |
| `POST /api/external/fpk/cleanup` | 清理 `external/` 下暂存的 `.fpk` 文件 |
| `POST /api/external/fpk/fetch` | 管理员 + 写保护头 + JSON `{sourceId, appId}`；从已信任应用源下载外部 FPK 条目（签名 `release.json` + 制品），核对大小、SHA-256 与 FPK manifest/appname/version/platform/kind/runAs 后暂存到 `external/`；不写入声明式注册表 |
| `GET/PATCH /api/settings` | 仅保留 `portOpenMode`；传入 `enabledTools` 会返回 `400 USE_APP_LIST` 并提示使用应用列表 |

### 8.6 数据文件与资源清理

- 应用数据根下：`apps.json` 保存 `schemaVersion / initialized / revision / installed / order / preferences`；`apps_sources.json` 保存来源、指纹、公钥、条目与最近错误；`apps/<localId>/<version>/` 保存已校验声明包；`updates/` 暂存已下载校验的更新 FPK（每次准备清理旧 `.fpk`）。`localId` 由服务按应用 ID 的 SHA-256 前缀生成，不接受仓库输入拼接。
- 卸载顺序：标记卸载中（业务接口立即拒绝）→ 执行内置应用停止钩子（监控停计时器并落盘、存储取消并等待、网络诊断中止、端口扫描清触发）→ 原子移除注册表记录 → 清理声明式包目录与授权。若清退抛错则不删除记录并恢复可操作状态，错误可见。
- 端口映射、端口扫描、网络诊断、系统监控、存储空间的业务 API 在对应应用未安装时统一返回 `409 {code:"APP_NOT_INSTALLED"}`；`/p/*` 代理与 WebSocket upgrade 返回 503。应用列表、版本与设置接口始终可用。标准版（`TOOLBOX_EDITION=standard`、`run-as=package`、无 scanner-worker）对端口扫描、存储空间分析、网络诊断 ICMP/局域网扫描、SMART 相关接口返回 `403 {code:"ADVANCED_REQUIRED"}`；基础监控、端口映射、声明式只读能力与在线更新仍可用。
- 3.0.2 已完成：标准版/高级版分离构建与门禁；在线更新 schema 2 元数据、`/api/update/prepare` 下载校验、前端管理员确认与同源飞牛应用中心安装流程（同版本切换受应用中心 `canUpgrade=false` 限制，故目标版本需更高）；Gitee 同源镜像回退；CPU/容量/网络只读能力与官方声明应用；深色侧栏滚动条。
- 3.1.1 已完成：应用列表“飞牛应用”视图（浏览器同源读取 `/app-center/v1/app/installed`，区分原生应用与 Docker Compose FPK，支持打开/启动/停止/卸载并二次确认）；本地 FPK 校验暂存与本地安装流程（原生/Docker）；不引入 Docker Socket 或 docker 组权限。飞牛应用中心外部应用不写入工具箱 `apps.json` 注册表，列表/状态由应用中心维护；卸载向导、同版本升级、签名确认仍由应用中心判定。
- 4.0.1 已完成：概览改为简约应用导航页并支持导航/菜单显示与排序、快捷指标自定义（`ui_preferences.json`、`/api/ui/preferences`）；应用列表卡片/列表/紧凑视图、一级/二级分类、应用源配置弹窗及第三方源开发规则；反馈悬浮按钮与 Gitee 可配置 `feedbackUrl`；PC 侧栏缩小/收起；上架审核模式最小权限仅展示网络诊断/系统监控。
- 3.3.1 已完成：新增 Gitee 远程 `update/store-mode.json` 商城审核模式开关（服务端缓存+15s 轮询，前端 15s 轮询自动刷新），开启时隐藏应用列表/更新/仓库相关 UI 与接口、`/api/about` 不返回更新地址/仓库信息、`/api/apps` 仅返回内置应用、`/api/navigation` 仅 bundled，内置工具接口保持；新增 `scripts/build-store-review-fpk.sh` 与 `docs/store/` 提交材料；环境 `TOOLBOX_STORE_MODE`/`TOOLBOX_STORE_MODE_DEFAULT`/`TOOLBOX_STORE_MODE_URLS` 支持测试/默认回退。
- 3.2.2 已完成：应用源索引/发布描述新增 `type: "external"` 外部 FPK 条目（`appname/displayName/kind/privilege/artifacts`），应用列表混合展示声明式应用与外部 FPK 目录（按应用中心已安装列表叠加已安装/可更新状态），支持从应用源下载校验后交应用中心安装；官方源序号 5 收录文档编辑器 1.0.2 与 T3 影视桥 1.1.5 独立 FPK（不合并单包，不迁移）。
- 后续仍待完成：无托管页面的任意 Docker 容器管理（当前仅应用中心 Compose FPK；直接 Docker API/Socket 需单独安全评审）、跨重启持久化操作日志/计划号、声明式应用数据迁移与开发者打包签名工具、平台签名包/商店合规审核。当前本地构建为未签名调试包（标准版 `run-as=package`，高级版 `run-as=root` + 降权 Web），不能宣称为已通过商店签名发布件。


## 9. 第三方应用开发与界面配置规则（5.0.1）

### 9.1 必填二级分类

- 声明式应用 `app.json`、外部 FPK `release.json` 与远程目录 `index.json` 条目均**必须**声明 `category`，取值仅限：`ai`、`tools`、`media`、`music`、`system`、`download`、`life`、`games`、`other`。缺失或非法值会被导入、发布签名与来源刷新直接拒绝。
- 旧字段 `menu.category`（`system/network/storage/utilities/other`）仅保留为应用壳内部兼容菜单路由字段，不再作为对外二级分类；第三方开发请使用新的 `category`。
- 官方源 `toolbox/index.json` 已升级至序号 6，全部声明式与外部 FPK 条目均带 `category`（编辑器 `tools`、影视桥 `media`、容量/CPU/内存/吞吐 `system`）。

### 9.2 通用界面能力（由工具箱统一提供）

工具箱为内置应用、声明式应用、目录中的外部 FPK 和从飞牛应用中心读取的自装应用提供统一的显示设置。

- 在应用列表中打开单个已安装应用的“配置”，分别决定是否在工具箱首页、左侧菜单显示。快捷指标仅在首页启用时显示，隐藏入口会保留指标选择。用户可更换图标或改用名称首字。
- “首页与菜单”可分别设置两个位置的显示开关和排列顺序。飞牛系统桌面图标由飞牛管理，以上设置不会修改它。
- 开发者通过清单与目录中的 `category` 指定分类。自装应用没有可识别的分类时，工具箱根据元数据归类。卡片、列表和紧凑三种视图只作用于应用列表。
- 界面偏好通过 `GET/PATCH /api/ui/preferences` 读取与保存，存入本机 `ui_preferences.json`。每个应用保留 `overview`、`menu`、`overviewOrder`、`menuOrder`、`metrics`、`showIcon` 和 `customIcon`。旧的个人分类与卡片样式字段会被忽略。列表风格由顶层的 `appsViewMode` 控制。
- 图标优先使用用户自定义图片，其次为应用包图标、飞牛同源图标或内置符号，无法加载时回退到名称首字。上传仅支持 PNG、JPEG 和 WebP，最大 256 KB，按文件魔数校验并存入本机私有目录 `ui_icons/`。
- 选择或重置图标仅预览，点击保存后通过 `POST /api/ui/app-icon` 或 `POST /api/ui/app-icon/reset` 提交。两个接口均可用 `display` 同时保存本应用的 `overview`、`menu`、`showIcon`、`metrics`，保留排序。图片通过同源受鉴权接口 `GET /api/ui/app-icon?key=...` 读取。

### 9.3 其他规则整理

1. 应用 ID 必须位于 `publisherId` 命名空间，版本 SemVer；索引、release、制品摘要、签名与来源指纹必须全部通过校验。
2. 声明式包仅允许 `app.json / view.json / LICENSE / icon.png`，后台固定关闭；禁止 HTML、远程资源、脚本、任意表达式与未开放能力。
3. 外部 FPK 必须声明 `category`、`appname/displayName/kind(native|docker)/privilege(root|package)` 与制品平台/大小/SHA-256；禁止发布 `fn-port-relay` 自身，安装交由飞牛应用中心。
4. 来源地址仅允许 GitHub/Gitee HTTPS（含 raw/内容 CDN 主机）；首次添加确认指纹，之后指纹变化必须重新确认；不得冒用来源或接管同名应用。
5. 界面配置属于壳能力，第三方应用不得要求额外 shell/root/文件权限来绘制工具箱首页图标或菜单；未声明能力的应用默认仅获得只读聚合能力。
6. 违规来源可被暂停/移除；已安装声明式应用保留但冻结更新。商城审核模式下应用列表/反馈等界面能力按远程开关受到限制，第三方应用规则不得绕过审核模式门禁。
