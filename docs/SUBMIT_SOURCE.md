# 第三方应用源提交与上架说明

本仓库只接受**应用岛签名源格式**的第三方应用源推荐申请，不直接收录 FnDepot 的 `fnpack.json` 格式。

## 提交位置

通过 GitHub 或 Gitee 向 `main` 分支提交 Pull Request，只新增或修改：

```text
sources/submissions/<sourceId>/submission.json
```

其中 `<sourceId>` 建议使用 `gitee-owner-repo` 或 `github-owner-repo` 形式，避免与 `fn.toolbox.official` 冲突。

## 源仓库要求

- 地址必须是 HTTPS 的 GitHub 或 Gitee 仓库，或由维护者确认的 HTTPS JSON 直链；
- 源根目录或指定目录必须包含：
  - `source.json`：来源身份、名称、Ed25519 公钥；
  - `index.json` + `index.json.sig`：应用目录和签名；
  - `releases/<应用ID>/<版本>/release.json` + `.sig`；
  - 声明式 `app.zip` 或外部 FPK 制品；
- 目录 `sequence` 必须递增，签发/过期时间合理；
- 应用 ID 必须使用发布者自己的命名空间，禁止占用 `fn.toolbox` 官方命名空间；
- 禁止发布应用岛自身 `fn-port-relay`；
- 应用必须有基础说明、分类、许可证和对应平台安装包；
- 源维护者必须提供可用的联系方式及下架/撤销联系方式；
- 不接受冒用官方、盗用他人应用、无签名、长期失效或明显 Fork 搬运的源。

## 提交文件示例

```json
{
  "schemaVersion": 1,
  "sourceUrl": "https://gitee.com/example/fnos-toolbox",
  "name": "示例第三方源",
  "author": "example",
  "description": "源内应用说明",
  "homepage": "https://example.com",
  "contact": "维护者联系方式",
  "expectedFingerprint": "来源指纹",
  "keyIds": ["example-key-1"],
  "categories": ["系统工具"],
  "appCount": 3,
  "licensePolicy": "源内应用许可证说明",
  "updatePolicy": "更新频率说明",
  "requestedBy": "提交者"
}
```

## 审核

维护者会执行自动检查加人工审核。审核通过后，由维护者更新本仓库 `config/third-party-sources.json` 并签名发布。

推荐源不会自动静默信任：用户在应用岛添加时仍会看到来源指纹并要求管理员确认。

## 状态说明

| 状态 | 含义 |
|---|---|
| 正常 | 审核通过，可正常使用 |
| 待复核 | 源指纹/密钥变化或需要重新审核 |
| 已暂停 | 暂时停止刷新和更新 |
| 已撤销 | 强制下架，禁止新安装和更新 |
| 停止推荐 | 不再显示在推荐列表 |

审核通过即“正常”。审核通过后 30 天内在应用岛显示“新源”标签，不影响添加、安装和更新。

下架/撤销不公开具体原因，仅展示状态；详细审核记录由维护者内部保存。
