"""Assemble the low-privilege 5.9.5 standard full-feature package. It keeps
the full application shell, application list, third-party sources and fnOS
app center local FPK flow; drops the root scanner, root-only tool views and
root-only built-in descriptors; forces normal (non-review) mode so the
standard package does not depend on an expiring store feature policy.
"""
import json
import re
from pathlib import Path
import sys

stage = Path(sys.argv[1])
repo = Path(__file__).resolve().parent.parent
version = sys.argv[2]
platform = sys.argv[3] if len(sys.argv) > 3 else 'x86'
if platform not in ('x86', 'arm'):
    raise SystemExit(f'Invalid standard platform: {platform}')

priv = stage / 'config/privilege'
data = json.loads(priv.read_text())
data['defaults']['run-as'] = 'package'
priv.write_text(json.dumps(data, ensure_ascii=False, indent=4) + '\n')

main = stage / 'cmd/main'
main.write_text(main.read_text().replace('#!/bin/bash\nset -u\n',
    '#!/bin/bash\nset -u\nexport TOOLBOX_EDITION=standard\nexport TOOLBOX_STORE_MODE=off\nexport TOOLBOX_STORE_MODE_DEFAULT=off\nexport TOOLBOX_CHANNEL=independent\n', 1))

manifest = stage / 'manifest'
fields = {
    'version': version,
    'desc': '应用岛标准版（普通权限）：不需要 root，提供应用列表、第三方应用源、在线安装应用、端口映射、网络诊断与系统监控。',
    'changelog': f'{version}：提供普通权限完整版，支持应用列表、第三方应用源与自动安装应用。',
    'platform': platform,
}
lines = []
for line in manifest.read_text().splitlines():
    key = line.split('=', 1)[0].strip()
    lines.append(f'{key:22}= {fields[key]}' if key in fields else line)
manifest.write_text('\n'.join(lines) + '\n')

server = stage / 'app/scripts/server.mjs'
server_text = server.read_text()
assert server_text.count('const STORE_PACKAGE = false') == 1
if not re.search(r"const APP_VERSION = '", server_text):
    server_text = re.sub(r"const APP_VERSION = process\.env\.TRIM_APPVER \|\| '[^']*'",
                         f"const APP_VERSION = '{version}'", server_text, count=1)
assert re.search(rf"const APP_VERSION = '{re.escape(version)}'", server_text)
server.write_text(server_text)

# Standard edition must not advertise root-only built-in tools in the app list.
catalog = stage / 'app/scripts/lib/app-catalog.mjs'
catalog_text = catalog.read_text()
old_catalog = 'return BUILTIN_APP_DEFINITIONS.map(item => ({'
new_catalog = "return BUILTIN_APP_DEFINITIONS.filter(item => !['fn.toolbox.scan', 'fn.toolbox.storage'].includes(item.id)).map(item => ({"
assert old_catalog in catalog_text
catalog.write_text(catalog_text.replace(old_catalog, new_catalog, 1))

(stage / 'app/scripts/version.json').write_text(json.dumps({'version': version}) + '\n')
(stage / 'app/scripts/scanner-worker.mjs').unlink()

ui = stage / 'app/ui'
source = (ui / 'index.html').read_text()
original_views = source[source.index('<section id="view-netdiag"'):source.index('<section id="view-storage"')]
views = '\n'.join(line for line in original_views.splitlines()
                  if not any(x in line for x in ['data-netdiag-tab="tools"', 'id="monitor-smart-', 'id="monitor-disks"']))
views = views[:views.index('<div class="page-toolbar netdiag-lan-toolbar"')] + views[views.index('<section class="netdiag-card netdiag-wol"'):]
views = views[:views.index('<section id="netdiag-panel-tools"')] + '</section>\n' + views[views.index('<section id="view-monitor"'):]
views = views.replace('IPv4/IPv6 出口和端口映射', 'IPv4/IPv6 出口和关注域名').replace('硬件与磁盘', '存储容量')
views = views.replace('data-netdiag-tab="lan" role="tab" aria-selected="false" type="button">局域网',
                      'data-netdiag-tab="lan" role="tab" aria-selected="false" type="button">设备唤醒')
full = source.replace(original_views, views)
full = full.replace('飞牛商店按系统计划更新，应用岛每 6 小时检查已信任的应用源。',
                    '应用岛每 6 小时检查已信任的签名工具，不改变飞牛的更新计划。')
full = full.replace('独立版应用岛自身需手动升级。', '应用岛自身由飞牛应用中心管理。')
full = full.replace('高级版 / 本地开发构建', '标准版').replace('添加第三方应用源', '添加应用源')
full = full.replace('5.8.8', version)
(ui / 'index.html').write_text(full)

keys = json.loads((repo / 'toolbox/source.json').read_text())['signingKeys']
assert keys and all(key['algorithm'] == 'ed25519' and key['publicKey'].startswith('-----BEGIN PUBLIC KEY-----') for key in keys)
(stage / 'app/scripts/store-keys.json').write_text(json.dumps([
    {k: row[k] for k in ['keyId', 'algorithm', 'publicKey']} for row in keys
], ensure_ascii=False, indent=2) + '\n')

assert all((ui / file).is_file() for file in ['app.js', 'apps.js', 'fnos-install.js', 'update-policy.js'])
assert not (ui / 'store-home.html').exists() and not (ui / 'store-home.js').exists()
assert 'const STORE_PACKAGE = false' in server_text
assert 'TOOLBOX_EDITION=standard' in main.read_text()
assert 'TOOLBOX_STORE_MODE=off' in main.read_text()
assert 'TOOLBOX_EDITION=standard' in main.read_text()
