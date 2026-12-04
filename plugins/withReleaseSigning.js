const { withAppBuildGradle } = require('expo/config-plugins');

// Adds a `release` signing config to android/app/build.gradle on every prebuild,
// so regenerating the native folder can never drop it. Credentials are read from
// Gradle properties (e.g. ~/.gradle/gradle.properties), never from the repo:
//
//   SECRETVAULT_RELEASE_STORE_FILE=/home/<you>/.android-signing/secret-vault-upload.jks
//   SECRETVAULT_RELEASE_STORE_PASSWORD=...
//   SECRETVAULT_RELEASE_KEY_ALIAS=...
//   SECRETVAULT_RELEASE_KEY_PASSWORD=...
//
// Keep the keystore outside android/ — that folder is generated and can be wiped.
// Without the properties, release builds fall back to the debug key (Expo default).
const MARKER = '// @generated withReleaseSigning';

const SIGNING_CONFIG = `
        release { ${MARKER}
            if (project.hasProperty('SECRETVAULT_RELEASE_STORE_FILE')) {
                storeFile file(SECRETVAULT_RELEASE_STORE_FILE)
                storePassword SECRETVAULT_RELEASE_STORE_PASSWORD
                keyAlias SECRETVAULT_RELEASE_KEY_ALIAS
                keyPassword SECRETVAULT_RELEASE_KEY_PASSWORD
            }
        }`;

const RELEASE_SIGNING_LINE =
  "signingConfig project.hasProperty('SECRETVAULT_RELEASE_STORE_FILE') ? signingConfigs.release : signingConfigs.debug";

function applyReleaseSigning(contents) {
  if (contents.includes(MARKER)) {
    return contents;
  }

  // 1. Add the release signing config right after the debug one.
  const debugSigning = /(signingConfigs\s*\{\s*debug\s*\{[^}]*\})/;
  if (!debugSigning.test(contents)) {
    throw new Error('withReleaseSigning: could not find signingConfigs.debug in app/build.gradle');
  }
  let next = contents.replace(debugSigning, `$1${SIGNING_CONFIG}`);

  // 2. Point the release build type at it (the template uses the debug key).
  const releaseBuildType = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/;
  if (!releaseBuildType.test(next)) {
    throw new Error('withReleaseSigning: could not find the release build type signingConfig');
  }
  next = next.replace(releaseBuildType, `$1${RELEASE_SIGNING_LINE}`);
  return next;
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('withReleaseSigning: only Groovy build.gradle is supported');
    }
    cfg.modResults.contents = applyReleaseSigning(cfg.modResults.contents);
    return cfg;
  });
};

module.exports.applyReleaseSigning = applyReleaseSigning;
