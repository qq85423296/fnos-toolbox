# 远程应用源与在线更新配置

## 官方地址

| 用途 | GitHub | Gitee |
|---|---|---|
| 项目主页 | https://github.com/qq85423296/fnos-toolbox | https://gitee.com/zhpjuyun/fnos-toolbox |
| 远程应用源（目录） | https://github.com/qq85423296/fnos-toolbox | https://gitee.com/zhpjuyun/fnos-toolbox |
| 更新元数据 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/latest.json | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/latest.json |
| 2.9.2 包 | https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-2.9.2.fpk | https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-2.9.2.fpk |

## 远程应用列表

应用列表默认读取管理员添加仓库默认分支下的 `toolbox/` 目录：

- `toolbox/source.json`：来源 ID、名称、Ed25519 公钥与镜像声明；
- `toolbox/index.json` 与 `toolbox/index.json.sig`：签名目录（含应用条目、版本、发布描述摘要、撤销列表、序号与有效期）；
- `toolbox/releases/<appId>/<version>/release.json`、`.sig` 与 `app.zip`：声明式应用发布描述、签名与包。

当前官方目录包含声明式应用 `fn.toolbox.memory`（内存仪表，v1.0.0），权限仅为 `metrics.memory.read`，页面由壳渲染 `gauge / stat / button / notice`，无后台任务。应用源版本更新时需递增 `index.sequence` 并重新签名。

## 在线更新读取配置

工具箱底部“在线检测更新”和 `/api/update/check` 按 GitHub → Gitee 镜像顺序读取 `update/latest.json`；字段符合编辑器同风格元数据：`version`、`releasedAt`、`notes`、`changelogUrl`、`releaseUrl`、`installSupported` 与按架构列出的包大小/SHA-256。

当前 `installSupported: false`：工具箱只检测并展示版本与发布页，不自动下载或替换正在运行的程序；标准版升级按飞牛应用中心流程，独立分发版由管理员按发布说明确认安装。当前配置版本为 2.9.2；修改 `update/latest.json` 时需同步替换 `update/packages/` 中的包并核对 SHA-256。
