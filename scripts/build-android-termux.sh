#!/data/data/com.termux/files/usr/bin/bash
# Build locally on an authorized Android ARM64 device. Never uninstall.
set -euo pipefail
# Release hold — 2026-12-13. No APK compilation or installation is authorized
# until the visual baseline, full hardware acquisition and clinical validation
# are approved against one exact source revision.
printf '%s\n' 'COMPILACION E INSTALACION BLOQUEADAS: version de Bio Beat no calificada.' >&2
exit 1
cd "$(dirname "$0")/.."
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[ "$(uname -m)" = aarch64 ] || fail 'Este script requiere Termux ARM64.'
[ -n "${PREFIX:-}" ] || fail 'Ejecutar dentro de Termux.'
for tool in node npm java javac aapt2 apksigner git sha256sum; do
  command -v "$tool" >/dev/null || fail "Falta $tool"
done
[ -n "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ] || fail 'Configurar ANDROID_HOME con Android SDK 36.'
export ANDROID_HOME="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
[ -r "$ANDROID_HOME/platforms/android-36/android.jar" ] || fail 'Falta platforms/android-36/android.jar'
[ -d "$ANDROID_HOME/build-tools" ] || fail 'Faltan build-tools del SDK'
AAPT2="$(command -v aapt2)"
"$AAPT2" version || fail 'AAPT2 no funciona en ARM64'
node -e 'if(+process.versions.node.split(".")[0]<22)process.exit(1)' || fail 'Se requiere Node 22 o superior'
java -version
# Do not guess at toolchain compatibility or silently downgrade Gradle/AGP.
# The local AAPT2 override is an attempt; the Android build must actually succeed.
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$HOME/.gradle}"
if [ "${1:-}" != "" ] && [ "${1:-}" != "--install" ]; then fail 'Uso: bash scripts/build-android-termux.sh [--install]'; fi
if [ "${1:-}" = "--install" ]; then
  command -v adb >/dev/null || fail 'Falta ADB'
  [ "$(adb devices | awk '$2=="device"{n++}END{print n+0}')" = 1 ] || fail 'Se requiere exactamente un dispositivo autorizado'
  serial="$(adb devices | awk '$2=="device"{print $1}')"
  [ "$(adb -s "$serial" shell getprop ro.product.model | tr -d '\r')" = T803E ] || fail 'Dispositivo distinto del TCL T803E'
fi
# Do not build a dirty or silently mismatched source tree.
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail 'Hay cambios locales en archivos versionados'
commit="$(git rev-parse HEAD)"
printf 'Commit local: %s\n' "$commit"
npm ci --no-audit --no-fund
npm run check:all
npx --no-install cap sync android
(
  cd android
  bash ./gradlew assembleDebug --no-daemon --max-workers=2 \
    "-Pandroid.aapt2FromMavenOverride=$AAPT2" --stacktrace
)
apk=android/app/build/outputs/apk/debug/app-debug.apk
[ -s "$apk" ] || fail 'No se generó APK'
apksigner verify --print-certs "$apk"
sha256sum "$apk"
printf 'APK local verificado: %s (%s)\n' "$apk" "$commit"
if [ "${1:-}" = "--install" ]; then
  [ "$(adb -s "$serial" shell getprop ro.product.model | tr -d '\r')" = T803E ] || fail 'Cambió el dispositivo'
  # Android validates package and signing identity. On mismatch, stop; do not uninstall.
  adb -s "$serial" install -r "$apk"
  adb -s "$serial" shell dumpsys package com.biobeat.tracker | grep -E 'versionName=|versionCode=|lastUpdateTime='
fi
