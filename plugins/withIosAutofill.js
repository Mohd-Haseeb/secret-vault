const { withEntitlementsPlist, withInfoPlist } = require('expo/config-plugins');
const withTargetsDir = require('@bacons/apple-targets/app.plugin');

// iOS AutoFill (opt-in via IOS_AUTOFILL=1, see app.config.js):
//  - app entitlements: credential-provider + keychain groups
//  - Info.plist flags read by modules/vault-autofill/ios
//  - the extension target in targets/autofill (via @bacons/apple-targets)
//
// Keychain groups. When a keychain write names no group, iOS uses the FIRST
// keychain-access-groups entry, and expo-secure-store names none. So the app's
// own group ($(AppIdentifierPrefix)<bundle id>, the default without this plugin)
// comes first and every vault secret stays there. The group shared with the
// extension comes second and is used only by the module's explicit queries (the
// login mirror). It is derived from the bundle id, so the dev variant
// (com.gravityinfinite.secretvault.dev) never shares a group with the Play build.

function requireBundleId(bundleId) {
  if (!bundleId) {
    throw new Error('[withIosAutofill] ios.bundleIdentifier is required to name the keychain groups.');
  }
  return bundleId;
}

/** The keychain group shared by the app and the AutoFill extension. */
function sharedKeychainGroup(bundleId) {
  return `$(AppIdentifierPrefix)${requireBundleId(bundleId)}.shared`;
}

function withIosAutofill(config) {
  const bundleId = requireBundleId(config.ios?.bundleIdentifier);
  const appleTeamId = process.env.APPLE_TEAM_ID || config.ios?.appleTeamId;
  if (!appleTeamId) {
    // Fine for an unsigned (compile-check) build. A signed build gets the team from the
    // workflow's DEVELOPMENT_TEAM (read from the provisioning profile when the secret is unset).
    console.warn(
      '[withIosAutofill] No Apple team id (APPLE_TEAM_ID or ios.appleTeamId): the AutoFill ' +
        'extension target is generated without one. Unsigned builds work; for a signed build set ' +
        'the APPLE_TEAM_ID secret or provide the signing secrets.',
    );
  }
  const ownGroup = `$(AppIdentifierPrefix)${bundleId}`;
  const sharedGroup = sharedKeychainGroup(bundleId);

  config = withEntitlementsPlist(config, (cfg) => {
    cfg.modResults['com.apple.developer.authentication-services.autofill-credential-provider'] = true;
    const others = (cfg.modResults['keychain-access-groups'] ?? []).filter(
      (group) => group !== ownGroup && group !== sharedGroup,
    );
    cfg.modResults['keychain-access-groups'] = [ownGroup, sharedGroup, ...others];
    return cfg;
  });

  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.SecretVaultAutofillEnabled = true;
    cfg.modResults.SecretVaultKeychainGroup = sharedGroup;
    return cfg;
  });

  return withTargetsDir(config, { appleTeamId });
}

module.exports = withIosAutofill;
module.exports.sharedKeychainGroup = sharedKeychainGroup;
