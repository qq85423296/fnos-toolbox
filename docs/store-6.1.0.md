# 应用岛 6.1.0 标准版（无需 root，内置应用内自动更新）

6.1.0 标准版是面向不需要 root 用户的普通权限完整版。它恢复并延续了 5.9.2 的应用内自更新能力，同时保留完整应用壳和应用列表/第三方应用安装功能。

## 6.1.0 新增（签名静态配置）

新增 `config/app-island.json(.sig)`，由 Ed25519 签名控制「应用列表」菜单与更新入口；缺失/无效/过期默认全开。配置详见 [APP_CONFIG.md](APP_CONFIG.md)。5.9.2 商城初始版与 6.0.x 标准版均可通过应用内自更新在线升级到 6.1.0。

## 6.1.0 修复（依赖状态与证书提示）

飞牛应用中心会把运行库类依赖（例如 `nodejs_v24`）返回为 `isInstalled=true`、`isMatch=true`、`installedAppInfo.status="nostart"`。6.1.0 的安装前检查按飞牛的前端规则，只在依赖**未安装**或**版本不匹配**时阻止安装，不再把 `nostart` 的运行库误判为“未运行”。6.0.0/6.0.1 可通过应用内自更新在线升级到 6.1.0。

## 6.0.1 修复（证书校验提示）

外部 FPK 安装时，飞牛应用中心可能对签名包返回 `packageVerification.status="invalid"`、`reason="certificate_rejected"`、`requiresConfirmation=true` 和确认指纹（例如官方 T3 影视桥 1.1.6）。6.1.0 不再直接拒绝此类返回，而是显示“证书不被信任或签名无效”的警告和指纹，要求管理员明确勾选信任后，按飞牛要求提交 `signatureConfirmation` 指纹继续安装；没有可信指纹的包仍拒绝。6.0.0 可通过应用内自更新在线升级到 6.1.0。

| 项目 | 内容 |
|---|---|
| 应用包名 | `fn-port-relay` |
| 版本 | **6.1.0** |
| 平台 | 分架构：x86 包 `platform=x86`，ARM 包 `platform=arm` |
| 运行权限 | `run-as=package`（普通用户 `fn-port-relay`，无 root） |
| 后台采集进程 | 无；包内不包含 `scanner-worker.mjs` |
| 模式 | 独立正常模式（`TOOLBOX_EDITION=standard`、`TOOLBOX_STORE_MODE=off`）；兼容 5.9.2 更新器的商店格式标记 |
| x86 包 | 466200 字节，SHA-256 `93f0542d89947ec33cdf569e5fdfc06bf6e6438534c4ba7cde089bb750900465`，[Gitee](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-6.1.0-standard-x86.fpk) / [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-6.1.0-standard-x86.fpk) |
| ARM 包 | 466197 字节，SHA-256 `360c99dfa7ad619f3e946884e1d49a01c1f953272d070395bc809de9680bda3d`，[Gitee](https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/update/packages/fn-port-relay-6.1.0-standard-arm.fpk) / [GitHub](https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/update/packages/fn-port-relay-6.1.0-standard-arm.fpk) |

## 自动更新

- 更新清单：`update/store-latest.json`（Ed25519 分离签名 `store-latest.json.sig`），标准版目标 6.1.0；后续 6.0.x 版本发布后，应用岛检测到新版本即显示更新入口。
- 更新执行：应用内下载 → 校验大小/SHA-256/清单签名/FPK manifest/权限/格式标记 → 暂存 `scripts/ui` → 启动独立更新守护进程确认 → 本地替换脚本与页面 → 重启并健康检查 → 失败自动回滚（旧版脚本/页面备份保留到确认成功）。
- 不依赖飞牛应用中心本地 FPK 更新入口，因此不会再出现 `installedInfo.canUpgrade=false` / `10371` 本地应用不允许更新；也不会替换 `cmd/main` 与权限配置，保持普通权限。
- 5.9.2 内置更新器也能识别 6.1.0 包（兼容标记），可从 5.9.2 在线升级到 6.1.0。

## 已支持功能

- 应用列表、第三方 GitHub/Gitee 应用源、官方源、签名来源校验；
- 点击安装声明式应用（应用岛直接安装）；
- 点击安装外部 FPK 应用（应用岛校验暂存后自动调用飞牛应用中心本地安装接口，无需手动去应用中心上传；未签名测试包由管理员确认指纹后自动安装）；
- 飞牛应用中心已安装应用查看/启停/卸载；
- 端口映射、基础网络诊断（外网体检、域名证书、设备唤醒）、系统监控；
- 应用内自动更新与失败回滚。

## 不包含

需要 root 的端口扫描、存储空间分析/清理、硬盘 SMART、Ping/Traceroute/局域网主动扫描不包含在标准版中；这些接口返回 `403 ADVANCED_REQUIRED`。如需这些能力可安装 5.9.5 高级版。
