#!/data/data/com.termux/files/usr/bin/bash
# Local Android development candidate; does not assert medical qualification.
# No automated install, uninstall, or data removal.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[ "$#" = 1 ] && [ "$1" = "--candidate" ] || fail 'Uso: bash scripts/build-android-termux.sh --candidate'
[ "$(uname -m)" = aarch64 ] && [ -n "${PREFIX:-}" ] || fail 'Se requiere Termux ARM64.'
export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export JAVA_HOME="${JAVA_HOME:-$PREFIX/lib/jvm/java-21-openjdk}"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/build-tools/36.0.0:$PATH"
for tool in node npm java git sha256sum python apksigner; do
  command -v "$tool" >/dev/null || fail "Falta $tool"
done
[ -r "$ANDROID_HOME/platforms/android-36/android.jar" ] || fail 'Falta Android SDK 36'
AAPT2="${BIOBEAT_AAPT2:-$HOME/build/aapt2-modern/wrapper/aapt2}"
if [ ! -x "$AAPT2" ]; then AAPT2="$(command -v aapt2 || true)"; fi
[ -n "$AAPT2" ] && [ -x "$AAPT2" ] || fail 'Falta AAPT2 ARM64'
"$AAPT2" version || fail 'AAPT2 no funciona'
[ -z "$(git status --porcelain --untracked-files=normal)" ] || fail 'El código fuente no está limpio.'
commit="$(git rev-parse HEAD)"
git fetch origin main
[ "$commit" = "$(git rev-parse origin/main)" ] || fail 'El código local no coincide con GitHub main.'
printf 'Compilando candidato de desarrollo: %s\n' "$commit"
npm ci --no-audit --no-fund
npm run check:all
[ "$(git rev-parse HEAD)" = "$commit" ] || fail 'Cambió la revisión durante la compilación.'
npx --no-install cap sync android
(
  cd android
  bash ./gradlew assembleDebug --no-daemon --max-workers=1 "-Pandroid.aapt2FromMavenOverride=$AAPT2"
)
apk=android/app/build/outputs/apk/debug/app-debug.apk
[ -s "$apk" ] || fail 'No se generó APK'
apksigner verify --print-certs "$apk"
python - "$apk" <<'PYTHON'
import pathlib,sys,zipfile,hashlib,json,subprocess
dist=pathlib.Path('dist')
with zipfile.ZipFile(sys.argv[1]) as z:
    expected={'assets/public/'+str(p.relative_to(dist)):p for p in dist.rglob('*') if p.is_file()}
    actual={n for n in z.namelist() if n.startswith('assets/public/') and not n.endswith('/')}
    # Capacitor generates these two empty compatibility shims during sync.
    stubs={'assets/public/cordova.js','assets/public/cordova_plugins.js'}
    for name in actual & stubs - set(expected):
        if z.read(name): raise SystemExit('Shim inesperado: '+name)
    if (actual-stubs)!=(set(expected)-stubs) or not set(expected)<=actual:
        raise SystemExit('APK contiene recursos omitidos o antiguos: '+str(actual^set(expected)))
    for name,p in expected.items():
        if z.read(name)!=p.read_bytes(): raise SystemExit('APK/dist no coinciden: '+name)
    meta=json.loads(z.read('assets/public/biobeat-build.json'))
    if meta['commit']!=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip():
        raise SystemExit('Identidad incorrecta')
    print('APK y dist coinciden byte por byte:',len(expected),'archivos')
PYTHON
sha256sum "$apk"
printf 'Candidato firmado: %s (%s)\n' "$apk" "$commit"
printf 'No instalado automáticamente. Validación física y clínica pendiente.\n'
