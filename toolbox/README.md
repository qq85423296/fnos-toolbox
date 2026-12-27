# 飞牛工具箱官方应用源

本目录是工具箱可直接订阅的官方声明式应用目录（索引序号 4）。

- GitHub 入口：`https://github.com/qq85423296/fnos-toolbox`
- Gitee 入口：`https://gitee.com/zhpjuyun/fnos-toolbox`
- 默认目录：仓库根目录下的 `toolbox/`

在工具箱“应用列表 → 应用源”中点击“添加 GitHub 官方源”或“添加 Gitee 官方源”，预览并确认来源指纹后即可看到并安装应用。来源目录签名公钥指纹由 `source.json` 计算；首次添加时管理员需核对预览指纹。

包含的应用：

- `fn.toolbox.memory` 1.0.0：内存仪表（`metrics.memory.read`）
- `fn.toolbox.cpu` 1.0.1：CPU 负载（`metrics.cpu.read`）
- `fn.toolbox.capacity` 1.0.1：卷容量看板（`metrics.storage.read`）
- `fn.toolbox.traffic` 1.0.1：网络吞吐（`metrics.network.read`、`metrics.cpu.read`，新增权限更新时需确认）

文件说明：

- `source.json`：来源身份、名称与 Ed25519 公钥；
- `index.json` + `index.json.sig`：目录内容与分离签名（序号只增）；
- `releases/<appId>/<version>/release.json` + `.sig` + `app.zip`：声明式应用发布描述、签名与白名单包。

应用源只展示与安装声明式应用，不执行任意脚本；能力、权限与视图字段约束见 [应用与软件源规范 v1](../docs/APP_SPEC_V1.md)。
