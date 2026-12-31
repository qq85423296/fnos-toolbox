# 飞牛应用商城初始上架版本 5.9.2 备份记录

本文件记录应用岛在飞牛应用商城成功上架的初始版本，作为后续唯一保留的基础版/初始化版本凭证。后续所有新版本统一为高级版，不再发布基础版更新。

| 项目 | 内容 |
|---|---|
| 应用名称 | 应用岛 |
| 应用包名 `appname` | `fn-port-relay` |
| 上架版本 | **5.9.2** |
| 平台 | `all`（x86 / ARM 通用） |
| 运行权限 | `run-as=package`（普通权限，无 root 采集进程） |
| 商城应用中心来源 | `source: thirdparty`，`sourceID: 2616`，`versionID: 11792` |
| 包大小 | 277385 字节 |
| SHA-256 | `358498a04a5679e2ad62eca0659ca68b9f7fad457b2dec5a40c7ca93679ae031` |
| 仓库保留文件 | [`update/packages/fn-port-relay-5.9.2-standard-all.fpk`](../update/packages/fn-port-relay-5.9.2-standard-all.fpk) |
| 商城送审包 | `dist/store-review/all/fn-port-relay-5.9.2-store-review.fpk`（与仓库包同哈希） |

## 上架时 manifest 关键字段

```text
appname     = fn-port-relay
version     = 5.9.2
display_name= 应用岛
desc        = 常用工具，一岛即达。应用岛把网络诊断和系统监控放在飞牛 NAS 的同一个入口。你可以检查外网连接、查看域名证书有效期、唤醒局域网设备，也能随时查看 CPU 和内存占用、存储空间与网络流量，通过历史曲线了解设备负载变化。
changelog   = 5.9.2：优化网络诊断与系统监控的功能介绍，修复弹窗重复提示。
platform    = all
source      = thirdparty
```

## 上架描述与材料

- 商店描述：[description.md](store/description.md)
- 功能说明：[features.md](store/features.md)
- 隐私说明：[privacy.md](store/privacy.md)
- 工作区备份：`var/state/fnos/port-helper/backups/fnos-store-5.9.2-approved/`（含签名送审包、仓库包、manifest、商店文档与 `release-record.json`）。

## 重要限制与迁移

- 5.9.2 从飞牛应用商城安装后，应用中心登记 `manualInstall=false`。飞牛应用中心不允许商城安装的应用用本地 FPK 升级（`installedInfo.canUpgrade=false`，错误 `10371 本地应用不允许更新`），因此无法通过 5.9.2 内置更新或应用内桥接直接升级为 root 高级版。
- 5.9.2 仅保留为商城首次安装入口，不再发布基础版更新。迁移方式：飞牛应用中心卸载应用岛时选择「保留应用数据（推荐）」，再通过「手动安装」安装最新 5.9.5 高级版 FPK；安装后继续使用原数据目录，之后所有更新均为高级版。
