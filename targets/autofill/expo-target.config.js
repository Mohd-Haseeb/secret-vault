// AutoFill Credential Provider extension. Only linked when IOS_AUTOFILL=1
// (see plugins/withIosAutofill.js). The keychain group comes from the app's bundle
// id, so each variant (prod, APP_VARIANT=dev) gets its own; the extension's Swift
// derives the same name from its bundle id ("<app bundle id>.autofill") and the
// SecretVaultAppIdentifierPrefix key in Info.plist.
const { sharedKeychainGroup } = require('../../plugins/withIosAutofill');

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: 'credentials-provider',
  name: 'autofill',
  displayName: 'Secret Vault AutoFill',
  bundleIdentifier: '.autofill',
  deploymentTarget: '17.0',
  frameworks: ['AuthenticationServices', 'LocalAuthentication', 'CryptoKit'],
  entitlements: {
    'com.apple.developer.authentication-services.autofill-credential-provider': true,
    'keychain-access-groups': [sharedKeychainGroup(config.ios?.bundleIdentifier)],
  },
});
