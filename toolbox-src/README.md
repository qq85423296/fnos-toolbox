# 应用岛官方应用目录提交目录

第三方开发者如需将单应用提交到应用岛官方应用列表，请只修改本目录下：

```text
toolbox-src/releases/<应用ID>/<版本号>/
```

- 声明式应用：`app.json`、`view.json`、`LICENSE`，可选 `icon.png`、`notes.json`
- 外部 FPK 应用：`external.json` + 对应平台 `.fpk`

不要修改仓库根目录 `toolbox/` 下由维护者签名生成的产物，不要提交私钥或凭据。完整提交规范、字段清单、审核与显示流程见 [docs/SUBMIT_APP.md](../docs/SUBMIT_APP.md)。
