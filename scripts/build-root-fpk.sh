#!/bin/bash
set -euo pipefail
# Build the advanced (root) variant with same app identity; isolated from standard output.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_BASE="${1:-${ROOT}/dist}"
SIGN_ARGS=(--nosign)
if [ "${2:-}" = "--signed" ]; then SIGN_ARGS=(); fi
FNPACK_BIN="${FNPACK:-fnpack}"
command -v "$FNPACK_BIN" >/dev/null 2>&1 || { echo "fnpack not found: $FNPACK_BIN" >&2; exit 1; }
VERSION="$(awk -F= '/^version[[:space:]]*=/{gsub(/[[:space:]]/,"",$2); print $2; exit}' "${ROOT}/manifest")"
[ -n "$VERSION" ] || { echo "Cannot read version from manifest" >&2; exit 1; }
OUT_DIR="${OUT_BASE}/advanced/x86"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/fn-port-relay-root.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
cp "${ROOT}/manifest" "${ROOT}/ICON.PNG" "${ROOT}/ICON_256.PNG" "${ROOT}/LICENSE" "$STAGE/"
cp -R "${ROOT}/app" "${ROOT}/cmd" "${ROOT}/config" "${ROOT}/wizard" "$STAGE/"
if find "$STAGE" -type l | grep -q .; then echo "Refusing to package symbolic links" >&2; exit 1; fi
python3 - "$STAGE" <<'PY'
import sys
from pathlib import Path
stage = Path(sys.argv[1])
main = stage / 'cmd/main'
text = main.read_text()
if 'export TOOLBOX_EDITION=advanced' not in text:
    text = text.replace('#!/bin/bash\nset -u\n', '#!/bin/bash\nset -u\nexport TOOLBOX_EDITION=advanced\n', 1)
main.write_text(text)
manifest = stage / 'manifest'
lines = manifest.read_text().splitlines()
for i, line in enumerate(lines):
    if line.startswith('desc'):
        lines[i] = 'desc                  = 飞牛工具箱高级版：含 root 受控采集进程（降权 Web 管理服务），支持完整网络诊断、端口扫描、存储空间分析、硬盘 SMART、应用壳与在线应用源。'
manifest.write_text('\n'.join(lines) + '\n')
PY
grep -q '"run-as": "root"' "$STAGE/config/privilege" || { echo "advanced package must remain run-as=root" >&2; exit 1; }
[ -e "$STAGE/app/scripts/scanner-worker.mjs" ] || { echo "advanced package must include scanner-worker" >&2; exit 1; }
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +
find "$STAGE/cmd" -maxdepth 1 -type f -exec chmod 755 {} +
(cd "$STAGE" && "$FNPACK_BIN" build "${SIGN_ARGS[@]}" --directory "$STAGE")
OUTPUT="${OUT_DIR}/fn-port-relay-${VERSION}-advanced.fpk"
mv -f "${STAGE}/fn-port-relay.fpk" "$OUTPUT"
(cd "$OUT_DIR" && sha256sum "$(basename "$OUTPUT")" >"$(basename "$OUTPUT").sha256")
node "${ROOT}/scripts/verify-fpk.mjs" "$OUTPUT" --edition advanced --version "$VERSION" --platform x86 >/dev/null
printf '%s\n' "$OUTPUT"
