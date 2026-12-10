#!/usr/bin/env bash
# Build APK Portal Pelanggan BillingNet tanpa Gradle:
#   aapt2 (kompilasi resource) → javac → d8 (dex) → aapt2 link → zipalign → apksigner
set -euo pipefail

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/var/lib/vibecoderco/shared-android-toolchain/android-sdk}}"
BT="$SDK/build-tools/35.0.0"
PLATFORM="$SDK/platforms/android-35/android.jar"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/build"
APK_NAMA="${1:-billingnet-portal.apk}"

rm -rf "$OUT"
mkdir -p "$OUT/res" "$OUT/classes" "$OUT/dex"

echo "[1/6] aapt2 compile resource"
"$BT/aapt2" compile --dir "$HERE/res" -o "$OUT/res/res.zip"

echo "[2/6] aapt2 link (manifest + resource)"
"$BT/aapt2" link -o "$OUT/app-unsigned.apk" \
  -I "$PLATFORM" \
  --manifest "$HERE/AndroidManifest.xml" \
  --java "$OUT/gen" \
  --min-sdk-version 23 --target-sdk-version 35 \
  -R "$OUT/res/res.zip" --auto-add-overlay

echo "[3/6] javac"
mkdir -p "$OUT/gen/id/vibecoder/billingnet"
find "$HERE/src" -name '*.java' > "$OUT/sources.txt"
javac --release 17 -encoding UTF-8 -nowarn \
  -classpath "$PLATFORM" \
  -d "$OUT/classes" @"$OUT/sources.txt"

echo "[4/6] d8 (dex)"
find "$OUT/classes" -name '*.class' > "$OUT/classes.txt"
"$BT/d8" --lib "$PLATFORM" --min-api 23 --output "$OUT/dex" @"$OUT/classes.txt"

echo "[5/6] masukkan classes.dex ke APK"
cd "$OUT/dex" && zip -q "$OUT/app-unsigned.apk" classes.dex && cd "$HERE"

echo "[6/6] zipalign + apksigner"
KS="$HERE/build/debug.keystore"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -v -keystore "$KS" -storepass android -keypass android \
    -alias billingnet -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=BillingNet Portal, O=BillingNet, C=ID" >/dev/null 2>&1
fi
"$BT/zipalign" -f 4 "$OUT/app-unsigned.apk" "$OUT/app-aligned.apk"
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias billingnet --out "$HERE/$APK_NAMA" "$OUT/app-aligned.apk"
"$BT/apksigner" verify --print-certs "$HERE/$APK_NAMA" | head -5
ls -la "$HERE/$APK_NAMA"
