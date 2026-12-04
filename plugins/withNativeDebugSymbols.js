const { withAppBuildGradle } = require('expo/config-plugins');

// Puts native (.so) debug symbols into release builds, so Play Console can show
// readable stack traces for native crashes (Android vitals → Crashes and ANRs).
// For a bundle, AGP adds them to the AAB's BUNDLE-METADATA and Play picks them up
// on upload; for an APK they land in
// app/build/outputs/native-debug-symbols/release/native-debug-symbols.zip.
// SYMBOL_TABLE = function names only (small); FULL would add line numbers but can
// exceed Play's upload size limit.
const MARKER = '// @generated withNativeDebugSymbols';

const NDK_BLOCK = `
            ndk { debugSymbolLevel 'SYMBOL_TABLE' } ${MARKER}`;

function applyNativeDebugSymbols(contents) {
  if (contents.includes(MARKER)) {
    return contents;
  }
  const releaseBuildType = /(buildTypes\s*\{[\s\S]*?\n\s*release\s*\{)/;
  if (!releaseBuildType.test(contents)) {
    throw new Error('withNativeDebugSymbols: could not find buildTypes.release in app/build.gradle');
  }
  return contents.replace(releaseBuildType, `$1${NDK_BLOCK}`);
}

module.exports = function withNativeDebugSymbols(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('withNativeDebugSymbols: only Groovy build.gradle is supported');
    }
    cfg.modResults.contents = applyNativeDebugSymbols(cfg.modResults.contents);
    return cfg;
  });
};

module.exports.applyNativeDebugSymbols = applyNativeDebugSymbols;
