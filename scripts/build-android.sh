#!/usr/bin/env bash
# Local Android build (no EAS).
#
#   scripts/build-android.sh dev      # APK for USB testing, installs next to the Play build
#   scripts/build-android.sh release  # signed APK of the real app id
#   scripts/build-android.sh bundle   # signed AAB for Google Play upload
#
# Regenerates android/ from app config every time (it is generated, gitignored
# output). Release signing comes from plugins/withReleaseSigning.js and the
# SECRETVAULT_RELEASE_* properties in ~/.gradle/gradle.properties; the keystore
# lives outside the project, so regenerating can't delete it.
set -euo pipefail

target="${1:-dev}"
cd "$(dirname "$0")/.."

export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
if [ ! -d "$ANDROID_HOME" ]; then
  echo "Android SDK not found at $ANDROID_HOME; set ANDROID_HOME." >&2
  exit 1
fi

if ! grep -q '^SECRETVAULT_RELEASE_STORE_FILE=' "$HOME/.gradle/gradle.properties" 2>/dev/null; then
  echo "warning: SECRETVAULT_RELEASE_* not set in ~/.gradle/gradle.properties; signing with the debug key." >&2
fi

case "$target" in
  dev)     export APP_VARIANT=dev; task=assembleRelease ;;
  release) unset APP_VARIANT || true; task=assembleRelease ;;
  bundle)  unset APP_VARIANT || true; task=bundleRelease ;;
  *) echo "usage: $0 [dev|release|bundle]" >&2; exit 2 ;;
esac

npx expo prebuild --platform android --clean --no-install
echo "sdk.dir=$ANDROID_HOME" > android/local.properties

(cd android && ./gradlew "$task" ${ANDROID_ARCHS:+-PreactNativeArchitectures=$ANDROID_ARCHS})

if [ "$task" = bundleRelease ]; then
  ls -1 android/app/build/outputs/bundle/release/*.aab
else
  ls -1 android/app/build/outputs/apk/release/*.apk
fi

# Keep this build's JS source map: Play Console can't use it, but it turns the
# minified JS stack in a shared diagnostic report (Settings → About) back into
# file:line. Decode with:
#   npx metro-symbolicate dist/sourcemaps/<name>.map < stack.txt
map=android/app/build/generated/sourcemaps/react/release/index.android.bundle.map
if [ -f "$map" ]; then
  version=$(node -p "require('./app.json').expo.version")
  code=$(node -p "require('./app.json').expo.android.versionCode")
  mkdir -p dist/sourcemaps
  dest="dist/sourcemaps/android-${target}-${version}-${code}.map"
  cp "$map" "$dest"
  echo "JS source map: $dest"
fi
if [ "$task" = assembleRelease ] && [ -f android/app/build/outputs/native-debug-symbols/release/native-debug-symbols.zip ]; then
  echo "Native debug symbols (upload to Play Console only for APKs you distribute): android/app/build/outputs/native-debug-symbols/release/native-debug-symbols.zip"
fi
