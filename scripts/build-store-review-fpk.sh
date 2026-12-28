#!/bin/bash
set -euo pipefail
# Build the store-submission review package: non-root standard variant with sanitized manifest
# description/changelog and fail-closed remote review mode default (Gitee switch still controls it).
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_BASE="${1:-${ROOT}/dist}"
SIGN_ARGS=(--nosign)
if [ "${2:-}" = "--signed" ]; then SIGN_ARGS=(); fi
FNPACK_BIN="${FNPACK:-fnpack}"
command -v "$FNPACK_BIN" >/dev/null 2>&1 || { echo "fnpack not found: $FNPACK_BIN" >&2; exit 1; }
VERSION="$(awk -F= '/^version[[:space:]]*=/{gsub(/[[:space:]]/,"",$2); print $2; exit}' "${ROOT}/manifest")"
[ -n "$VERSION" ] || { echo "Cannot read version from manifest" >&2; exit 1; }
OUT_DIR="${OUT_BASE}/store-review/x86"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/fn-port-relay-store-review.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
cp "${ROOT}/manifest" "${ROOT}/ICON.PNG" "${ROOT}/ICON_256.PNG" "${ROOT}/LICENSE" "$STAGE/"
cp -R "${ROOT}/app" "${ROOT}/cmd" "${ROOT}/config" "${ROOT}/wizard" "$STAGE/"
if find "$STAGE" -type l | grep -q .; then echo "Refusing to package symbolic links" >&2; exit 1; fi
# Standard edition: package privilege, edition marker, no root worker script.
python3 - "$STAGE" <<'PY'
import json, sys
from pathlib import Path
stage = Path(sys.argv[1])
priv = stage / 'config/privilege'
data = json.loads(priv.read_text())
data.setdefault('defaults', {})['run-as'] = 'package'
priv.write_text(json.dumps(data, ensure_ascii=False, indent=4) + '\n')
main = stage / 'cmd/main'
text = main.read_text()
if 'export TOOLBOX_EDITION=standard' not in text:
    text = text.replace('#!/bin/bash\nset -u\n', '#!/bin/bash\nset -u\nexport TOOLBOX_EDITION=standard\n', 1)
if 'export TOOLBOX_STORE_MODE_DEFAULT=on' not in text:
    text = text.replace('#!/bin/bash\nset -u\n', '#!/bin/bash\nset -u\nexport TOOLBOX_STORE_MODE_DEFAULT=on\n', 1)
main.write_text(text)
manifest = stage / 'manifest'
lines = manifest.read_text().splitlines()
for i, line in enumerate(lines):
    if line.startswith('desc'):
        lines[i] = 'desc                  = 飞牛工具箱：面向飞牛 NAS 的常用工具集合，提供网络诊断、系统监控、端口映射、端口扫描、存储空间分析等系统工具。'
    elif line.startswith('changelog'):
        lines[i] = 'changelog             = 当前版本改进系统工具稳定性与兼容性。'
manifest.write_text('\n'.join(lines) + '\n')
worker = stage / 'app/scripts/scanner-worker.mjs'
if worker.exists(): worker.unlink()
PY
# Refuse accidental root privilege left in the standard package.
grep -q '"run-as": "package"' "$STAGE/config/privilege" || { echo "standard package must be run-as=package" >&2; exit 1; }
[ ! -e "$STAGE/app/scripts/scanner-worker.mjs" ] || { echo "standard package must not include scanner-worker" >&2; exit 1; }
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +
find "$STAGE/cmd" -maxdepth 1 -type f -exec chmod 755 {} +
(cd "$STAGE" && "$FNPACK_BIN" build "${SIGN_ARGS[@]}" --directory "$STAGE")
OUTPUT="${OUT_DIR}/fn-port-relay-${VERSION}-store-review.fpk"
mv -f "${STAGE}/fn-port-relay.fpk" "$OUTPUT"
(cd "$OUT_DIR" && sha256sum "$(basename "$OUTPUT")" >"$(basename "$OUTPUT").sha256")
node "${ROOT}/scripts/verify-fpk.mjs" "$OUTPUT" --edition standard --version "$VERSION" --platform x86 >/dev/null
printf '%s\n' "$OUTPUT"
