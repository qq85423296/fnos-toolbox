#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-${ROOT}/dist}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
SIGN_ARGS=(--nosign)
if [ "${2:-}" = "--signed" ]; then
  SIGN_ARGS=()
fi
FNPACK_BIN="${FNPACK:-fnpack}"

if ! command -v "$FNPACK_BIN" >/dev/null 2>&1; then
  echo "fnpack not found: ${FNPACK_BIN}" >&2
  exit 1
fi

VERSION="$(awk -F= '/^version[[:space:]]*=/{gsub(/[[:space:]]/,"",$2); print $2; exit}' "${ROOT}/manifest")"
[ -n "$VERSION" ] || {
  echo "Cannot read version from manifest" >&2
  exit 1
}

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/fn-port-relay-build.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

cp "${ROOT}/manifest" "${ROOT}/ICON.PNG" "${ROOT}/ICON_256.PNG" "${ROOT}/LICENSE" "$STAGE/"
cp -R "${ROOT}/app" "${ROOT}/cmd" "${ROOT}/config" "${ROOT}/wizard" "$STAGE/"

if find "$STAGE" -type l | grep -q .; then
  echo "Refusing to package symbolic links" >&2
  exit 1
fi
if [ -e "${STAGE}/app/scripts/start-stop-status" ] || [ -e "${STAGE}/app/var/gateway/path-allowlist.json" ]; then
  echo "Unexpected legacy file in package stage" >&2
  exit 1
fi

find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +
find "$STAGE/cmd" -maxdepth 1 -type f -exec chmod 755 {} +

(
  cd "$STAGE"
  "$FNPACK_BIN" build "${SIGN_ARGS[@]}" --directory "$STAGE"
)

OUTPUT="${OUT_DIR}/fn-port-relay-${VERSION}.fpk"
mv -f "${STAGE}/fn-port-relay.fpk" "$OUTPUT"
(cd "$OUT_DIR" && sha256sum "$(basename "$OUTPUT")" >"$(basename "$OUTPUT").sha256")
printf '%s\n' "$OUTPUT"
