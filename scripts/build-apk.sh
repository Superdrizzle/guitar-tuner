#!/usr/bin/env bash
# Manual APK build (aapt2 + javac + d8 + apksigner) for environments where
# Gradle can't run. Normal builds: gradle assembleDebug
# Env: JAVA_HOME, ANDROID_HOME (sdk with platforms/android-35, build-tools/35.0.0)
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${1:-$(grep -o 'versionName "[^"]*"' app/build.gradle | cut -d'"' -f2)}"
VERSION_CODE="$(grep -o 'versionCode [0-9]*' app/build.gradle | grep -o '[0-9]*')"
BT="$ANDROID_HOME/build-tools/35.0.0"
AJ="$ANDROID_HOME/platforms/android-35/android.jar"
WORK="$(mktemp -d)"
mkdir -p "$WORK/compiled" "$WORK/classes" "$WORK/dex"
sed 's|<manifest xmlns:android="http://schemas.android.com/apk/res/android">|<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.superdrizzle.guitartuner">|' \
  app/src/main/AndroidManifest.xml > "$WORK/AndroidManifest.xml"
"$BT/aapt2" compile --dir app/src/main/res -o "$WORK/compiled/res.zip"
"$BT/aapt2" link -o "$WORK/base.apk" -I "$AJ" --manifest "$WORK/AndroidManifest.xml" \
  -A app/src/main/assets "$WORK/compiled/res.zip" \
  --min-sdk-version 26 --target-sdk-version 35 --version-code "$VERSION_CODE" --version-name "$VERSION"
javac -encoding UTF-8 -source 17 -target 17 -cp "$AJ" -d "$WORK/classes" $(find app/src/main/java -name "*.java")
"$BT/d8" --lib "$AJ" --min-api 26 --output "$WORK/dex" $(find "$WORK/classes" -name "*.class")
cp "$WORK/dex/classes.dex" "$WORK/classes.dex"
(cd "$WORK" && zip -q base.apk classes.dex)
"$BT/zipalign" -f 4 "$WORK/base.apk" "$WORK/aligned.apk"
if [ ! -f "$WORK/debug.keystore" ]; then
  keytool -genkeypair -keystore "$WORK/debug.keystore" -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
fi
"$BT/apksigner" sign --ks "$WORK/debug.keystore" --ks-pass pass:android --key-pass pass:android \
  --out "GuitarTuner-$VERSION-debug.apk" "$WORK/aligned.apk"
"$BT/apksigner" verify "GuitarTuner-$VERSION-debug.apk"
echo "Built GuitarTuner-$VERSION-debug.apk"
