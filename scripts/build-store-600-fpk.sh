#!/bin/bash
set -euo pipefail
# 6.0.0 standard full-feature package: package user, no root scanner,
# app list/third-party sources/app-center local FPK install, and in-app
# self-update using signed store-latest.json with standby helper rollback.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_BASE="${1:-${ROOT}/dist}"
SIGN_ARGS=(--nosign)
if [ "${2:-}" = "--signed" ]; then
  SIGN_ARGS=()
  if [ -n "${FNPACK_KEY:-}" ] || [ -n "${FNPACK_CERT:-}" ]; then
    [ -n "${FNPACK_KEY:-}" ] && [ -n "${FNPACK_CERT:-}" ] || { echo "Set both FNPACK_KEY and FNPACK_CERT" >&2; exit 1; }
    for signing_file in "$FNPACK_KEY" "$FNPACK_CERT"; do
      [ -r "$signing_file" ] || { echo "Signing file is not readable: $signing_file" >&2; exit 1; }
    done
    SIGN_ARGS+=(--key "$FNPACK_KEY" --cert "$FNPACK_CERT")
  fi
fi
FNPACK_BIN="${FNPACK:-fnpack}"
command -v "$FNPACK_BIN" >/dev/null 2>&1 || { echo "fnpack not found: $FNPACK_BIN" >&2; exit 1; }
VERSION="${TOOLBOX_STORE_600_VERSION:-6.0.0}"
[[ "$VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo "Invalid 6.0.0 version: $VERSION" >&2; exit 1; }
PLATFORM="${TOOLBOX_STANDARD_PLATFORM:-x86}"
case "$PLATFORM" in x86|arm) ;; *) echo "Invalid platform: $PLATFORM" >&2; exit 1 ;; esac
OUT_DIR="${OUT_BASE}/store-600/${PLATFORM}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
OUTPUT="${OUT_DIR}/fn-port-relay-${VERSION}-standard-${PLATFORM}.fpk"
if [ -e "$OUTPUT" ] || [ -e "${OUTPUT}.sha256" ]; then
  echo "Refusing to overwrite existing artifact: $OUTPUT" >&2
  exit 1
fi
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/fn-port-relay-store-600.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
cp "${ROOT}/manifest" "${ROOT}/ICON.PNG" "${ROOT}/ICON_256.PNG" "${ROOT}/LICENSE" "$STAGE/"
cp -R "${ROOT}/app" "${ROOT}/cmd" "${ROOT}/config" "${ROOT}/wizard" "$STAGE/"
if find "$STAGE" -type l | grep -q .; then echo "Refusing to package symbolic links" >&2; exit 1; fi
python3 "$ROOT/scripts/prepare-store-600.py" "$STAGE" "$VERSION" "$PLATFORM"
grep -q '"run-as": "package"' "$STAGE/config/privilege" || { echo "6.0.0 package must be run-as=package" >&2; exit 1; }
[ ! -e "$STAGE/app/scripts/scanner-worker.mjs" ] || { echo "6.0.0 package must not include scanner-worker" >&2; exit 1; }
find "$STAGE" -type d -exec chmod 755 {} +
find "$STAGE" -type f -exec chmod 644 {} +
find "$STAGE/cmd" -maxdepth 1 -type f -exec chmod 755 {} +
(cd "$STAGE" && "$FNPACK_BIN" build "${SIGN_ARGS[@]}" --directory "$STAGE")
[ -e "$STAGE/fn-port-relay.fpk" ] || { echo "fnpack did not produce expected package" >&2; exit 1; }
mv -f "${STAGE}/fn-port-relay.fpk" "$OUTPUT"
(cd "$OUT_DIR" && sha256sum "$(basename "$OUTPUT")" >"$(basename "$OUTPUT").sha256")
node "${ROOT}/scripts/verify-fpk.mjs" "$OUTPUT" --edition standard --version "$VERSION" --platform "$PLATFORM" >/dev/null
printf '%s\n' "$OUTPUT"
