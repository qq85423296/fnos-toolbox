# 应用岛 5.9.5 标准版（无需 root）

5.9.5 标准版是提供给不需要 root 权限用户的普通权限完整版，与应用岛 5.9.5 高级版共用同一应用标识 `fn-port-relay`、同一数据目录结构和同一升级逻辑，但不会启动任何 root 采集进程。

| 项目 | 内容 |
|---|---|
| 应用包名 | `fn-port-relay` |
| 版本 | **5.9.5** |
| 平台 | 分架构：x86 包 `platform=x86`，ARM 包 `platform=arm` |
| 运行权限 | `run-as=package`（专用用户 `fn-port-relay`，无 root） |
| 后台采集进程 | 无；包内不包含 `scanner-worker.mjs` |
| 模式 | 独立正常模式（`TOOLBOX_EDITION=standard`、`TOOLBOX_STORE_MODE=off`），不依赖会过期的商店功能策略 |
| x86 包 | 443455 字节，SHA-256 `a3b20f18c363b933c87b447404c788ae073867d331c7a1367c0156b12df771dd`，[Gitee](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-standard-x86.fpk) / [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-standard-x86.fpk) |
| ARM 包 | 443447 字节，SHA-256 `b854a630a1c8decac357b1bec51adc89e4e248b58a244d06bb2500f7485ea230`，[Gitee](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-5.9.5-standard-arm.fpk) / [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-5.9.5-standard-arm.fpk) |

## 已支持的功能

- 应用列表、第三方 GitHub/Gitee 应用源（签名目录/来源指纹/Ed25519 校验）、官方源与本地 FPK 安装入口；
- 第三方应用安装：声明式应用由应用岛直接下载校验安装；外部 FPK 应用由应用岛校验暂存后，浏览器同源自动调用飞牛应用中心本地文件安装接口（`download/task` → `install/info` → `install/task` → `install/status`），无需用户到飞牛应用中心手动上传安装；
- 未签名测试包：飞牛应用中心返回 `unsigned` 指纹，管理员在应用岛确认一次后自动提交安装；
- 飞牛应用中心已安装应用管理（查看状态、启动、停止、卸载），以及应用源管理、权限确认、卸载清理；
- 端口映射（管理员安装后使用）、基础网络诊断（外网体检、域名证书、设备唤醒）、系统监控（CPU/内存/容量/网络/温度/历史曲线）、版本检测与在线更新；
- 应用岛自身在线更新使用 `update/latest.json`：5.9.5 标准版目标相同版本时不会提示同版本切换；后续发布更高版本标准包时可正常在线更新（飞牛应用中心如拒绝本地更新时会明确提示）。

## 不包含的高级版功能

以下功能需要 root 权限的受控采集进程，5.9.5 标准版不会提供，相关接口返回 `403 ADVANCED_REQUIRED`：

- 端口扫描；
- 存储空间分析、存储清理与重复文件扫描；
- 硬盘 SMART 健康与温度采集；
- 网络诊断中的 Ping、Traceroute 与局域网主动扫描。

5.9.5 标准版不申请 root 权限，安装时飞牛应用中心显示普通权限。首次从飞牛商城 5.9.2 迁移仍需在应用中心卸载时选择「保留应用数据（推荐）」，再手动安装本安装包（选择对应架构）；迁移后可继续使用原数据目录。更新时 `update/latest.json` 中的标准版包按 `x86`/`arm` 分架构声明，避免旧版更新器报“架构不一致”。
