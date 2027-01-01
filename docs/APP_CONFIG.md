# 应用岛静态配置（config/app-island.json）

应用岛 6.1.0 起读取签名静态配置，只控制两个界面开关：

- `menu.apps`：是否显示左侧「应用列表」菜单；
- `update.enabled`：是否显示更新状态/检测更新按钮，并允许 `/api/update/check`、`/api/update/prepare`、`/api/update/apply`。

其他菜单（首页、网络诊断、系统监控、端口映射、设置）不受此配置控制；设置页始终可用。

## 文件与签名

- 地址：
  - Gitee：`https://gitee.com/zhpjuyun/fnos-toolbox/raw/main/config/app-island.json`
  - GitHub：`https://raw.githubusercontent.com/qq85423296/fnos-toolbox/main/config/app-island.json`
- 分离签名：同目录 `<文件>.sig`，Ed25519，使用 `toolbox/source.json` 的更新公钥校验。
- 修改配置后需递增 `sequence` 并重新签名，例如：

```bash
node scripts/sign-store-update-metadata.mjs --file config/app-island.json --key <release-private-key.pem>
```

## 字段

```json
{
  "schemaVersion": 1,
  "app": "fn-port-relay",
  "channel": "release",
  "minAppVersion": "6.1.0",
  "sequence": 1,
  "issuedAt": "2027-01-01T11:30:00.000Z",
  "expiresAt": "2027-04-01T11:30:00.000Z",
  "menu": { "apps": true },
  "update": { "enabled": true }
}
```

- `sequence` 只能递增；同序号内容必须一致。
- 配置仅对 `>= minAppVersion` 的客户端生效。
- 配置缺失、签名无效、读取失败或过期时**默认全部开启**（应用列表显示、更新入口显示），符合“默认全开”要求。
- 客户端每约 30 秒读取一次并缓存；配置变更后自动应用，不卸载应用、不删除数据。
