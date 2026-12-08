#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APK_PATH="${SCRIPT_DIR}/dist/tunlink-agent.apk"
HUB_URL="http://127.0.0.1:48788"
DEVICE_SERIAL=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -s|--serial)
      DEVICE_SERIAL="${2:-}"
      shift 2
      ;;
    -u|--hub)
      HUB_URL="${2:-}"
      shift 2
      ;;
    *)
      if [[ -z "$DEVICE_SERIAL" ]]; then
        DEVICE_SERIAL="$1"
      elif [[ "$HUB_URL" == "http://127.0.0.1:48788" ]]; then
        HUB_URL="$1"
      fi
      shift
      ;;
  esac
done

ADB_BIN="$(command -v adb || true)"
if [[ -z "$ADB_BIN" && -x "$HOME/.local/android-tools/platform-tools/adb" ]]; then
  ADB_BIN="$HOME/.local/android-tools/platform-tools/adb"
fi
if [[ -z "$ADB_BIN" ]]; then
  echo "❌ Không tìm thấy lệnh adb. Hãy cài platform-tools vào ~/.local/android-tools/platform-tools hoặc thêm vào PATH." >&2
  exit 1
fi

if [[ ! -f "$APK_PATH" ]]; then
  echo "❌ Không tìm thấy file APK: $APK_PATH — hãy chạy mobile/build-apk.sh trước!" >&2
  exit 1
fi

DEVICES_OUT="$("$ADB_BIN" devices)"
if [[ -z "$DEVICE_SERIAL" ]]; then
  DEVICE_SERIAL="$(echo "$DEVICES_OUT" | awk 'NR>1 && $2=="device"{print $1; exit}')"
  if [[ -z "$DEVICE_SERIAL" ]]; then
    UNAUTH_SERIAL="$(echo "$DEVICES_OUT" | awk 'NR>1 && $2=="unauthorized"{print $1; exit}')"
    if [[ -n "$UNAUTH_SERIAL" ]]; then
      echo "❌ Thiết bị ($UNAUTH_SERIAL) đang ở trạng thái unauthorized. Hãy mở khóa điện thoại và bấm 'Cho phép gỡ lỗi USB'." >&2
      exit 2
    fi
    echo "❌ Không phát hiện thiết bị Android nào qua ADB. Kiểm tra cáp USB truyền dữ liệu hoặc bật USB Debugging trên điện thoại." >&2
    exit 2
  fi
else
  DEV_STATE="$(echo "$DEVICES_OUT" | awk -v s="$DEVICE_SERIAL" 'NR>1 && $1==s{print $2; exit}')"
  if [[ "$DEV_STATE" == "unauthorized" ]]; then
    echo "❌ Thiết bị $DEVICE_SERIAL đang unauthorized. Hãy mở khóa điện thoại và bấm 'Cho phép gỡ lỗi USB'." >&2
    exit 2
  elif [[ "$DEV_STATE" != "device" ]]; then
    echo "❌ Không thấy thiết bị $DEVICE_SERIAL sẵn sàng (trạng thái: ${DEV_STATE:-không kết nối})." >&2
    exit 2
  fi
fi

ADB=("$ADB_BIN" -s "$DEVICE_SERIAL")
PKG="com.tunlink.agent"
ACC_SVC="${PKG}/${PKG}.TunLinkAccessibilityService"
NOTIF_SVC="${PKG}/${PKG}.NotificationBridgeService"

echo "=== 0/4 Kiểm tra thiết bị & phiên bản hiện tại ($DEVICE_SERIAL) ==="
MODEL="$("${ADB[@]}" shell getprop ro.product.model 2>/dev/null | tr -d '\r' || true)"
SDK_VER="$("${ADB[@]}" shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r' || true)"
echo "Thiết bị: ${MODEL:-Android} (Android SDK ${SDK_VER:-?})"
EXISTING_INFO="$("${ADB[@]}" shell dumpsys package "$PKG" 2>/dev/null | grep -E 'versionCode|versionName' || true)"
if [[ -n "$EXISTING_INFO" ]]; then
  echo "Phiên bản đang cài trên máy:"
  echo "$EXISTING_INFO"
else
  echo "Chưa cài $PKG trên máy — sẽ cài mới."
fi

echo "=== 1/4 Cài đặt / cập nhật TunLink Mobile Agent APK ==="
set +e
INSTALL_OUT="$("${ADB[@]}" install -r -g "$APK_PATH" 2>&1)"
INSTALL_RC=$?
set -e
echo "$INSTALL_OUT"
if [[ $INSTALL_RC -ne 0 ]]; then
  if echo "$INSTALL_OUT" | grep -qE 'INSTALL_FAILED_UPDATE_INCOMPATIBLE|INSTALL_FAILED_VERSION_DOWNGRADE|INSTALL_FAILED_SHARED_USER_INCOMPATIBLE'; then
    echo "⚠️ Xung đột chữ ký hoặc versionCode với bản cũ — gỡ bản cũ và cài lại..."
    "${ADB[@]}" uninstall "$PKG" || true
    "${ADB[@]}" install -g "$APK_PATH"
  else
    echo "❌ Cài APK thất bại (exit $INSTALL_RC)." >&2
    exit $INSTALL_RC
  fi
fi

echo "=== 2/4 Cấp full quyền Android qua ADB ==="
EXISTING_ACC="$("${ADB[@]}" shell settings get secure enabled_accessibility_services 2>/dev/null | tr -d '\r' || true)"
if [[ -z "$EXISTING_ACC" || "$EXISTING_ACC" == "null" ]]; then
  NEW_ACC="$ACC_SVC"
elif [[ "$EXISTING_ACC" != *"$ACC_SVC"* ]]; then
  NEW_ACC="${EXISTING_ACC}:${ACC_SVC}"
else
  NEW_ACC="$EXISTING_ACC"
fi
"${ADB[@]}" shell settings put secure enabled_accessibility_services "$NEW_ACC" || true
"${ADB[@]}" shell settings put secure accessibility_enabled 1 || true
"${ADB[@]}" shell cmd notification allow_listener "$NOTIF_SVC" || true
"${ADB[@]}" shell appops set "$PKG" PROJECT_MEDIA allow || true
"${ADB[@]}" shell appops set "$PKG" SYSTEM_ALERT_WINDOW allow || true
"${ADB[@]}" shell appops set "$PKG" MANAGE_EXTERNAL_STORAGE allow 2>/dev/null || true
"${ADB[@]}" shell appops set "$PKG" REQUEST_INSTALL_PACKAGES allow || true
"${ADB[@]}" shell dumpsys deviceidle whitelist "+$PKG" || true

echo "=== 3/4 Tạo link mời 1-chạm từ TunLink Hub ($HUB_URL) ==="
INVITE_JSON="$(curl -fsSL -X POST "${HUB_URL}/api/pair/invite-create" \
  -H "Content-Type: application/json" \
  -d '{"ttlMinutes":30,"multiUse":false,"label":"Samsung M30 ADB Auto-Pair"}')"

if command -v jq >/dev/null 2>&1; then
  JOIN_URI="$(echo "$INVITE_JSON" | jq -r '.joinUri // empty')"
else
  JOIN_URI="$(echo "$INVITE_JSON" | node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.joinUri||"");')"
fi

if [[ -z "$JOIN_URI" ]]; then
  echo "❌ Không lấy được joinUri từ Hub: $INVITE_JSON" >&2
  exit 1
fi
echo "Join URI: $JOIN_URI"

echo "=== 4/4 Mở app TunLink Mobile & tự động ghép vào Swarm ==="
ESCAPED_URI="${JOIN_URI//\'/\'\\\'\'}"
"${ADB[@]}" shell "am start -a android.intent.action.VIEW -d '${ESCAPED_URI}' ${PKG}"

echo "✅ Đã cài đặt, cấp quyền và gửi lệnh gia nhập Swarm cho $DEVICE_SERIAL!"
