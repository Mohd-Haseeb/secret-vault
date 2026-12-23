// Extends app.json.
//
// APP_VARIANT=dev  builds "Secret Vault Dev" (com.gravityinfinite.secretvault.dev),
//                  which installs alongside the Play Store build instead of
//                  replacing it, so testing never touches the real vault.
// IOS_AUTOFILL=1   adds the iOS AutoFill Credential Provider extension. Off by
//                  default: it needs its own provisioning profile and the AutoFill
//                  capability on both App IDs before signed iOS builds work.
// IOS_WIFI_JOIN=1  adds the Hotspot Configuration entitlement so Wi-Fi entries can
//                  offer "Join on this phone" on iOS. Needs that capability on the
//                  App ID (and in the provisioning profile) first.
//
// IOS_BUILD_NUMBER=n  the iOS build number (Settings -> About). The iOS workflow passes its
//                  run number, so an installed build can be matched to its code.
//
// Always: Keystore-bound stores are excluded from Android backup / device transfer
// (plugins/withBackupExclusions.js); release Android builds drop INTERNET and SYSTEM_ALERT_WINDOW
// (plugins/withReleaseNoNetwork.js; debug builds keep them for Metro), and all
// builds block the legacy storage permissions. Backups use the Storage Access
// Framework, sharing uses a FileProvider and the screenshot listener that wants
// READ_MEDIA_IMAGES is not used, so none of them is needed.
const BLOCKED_ANDROID_PERMISSIONS = [
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_IMAGES',
];

module.exports = ({ config }) => {
  let next = {
    ...config,
    android: {
      ...config.android,
      blockedPermissions: [
        ...new Set([...(config.android?.blockedPermissions ?? []), ...BLOCKED_ANDROID_PERMISSIONS]),
      ],
    },
    plugins: [
      // expo-secure-store's own backup rules are replaced by withBackupExclusions (see there).
      ...(config.plugins ?? []).map((p) =>
        (Array.isArray(p) ? p[0] : p) === 'expo-secure-store'
          ? ['expo-secure-store', { ...(Array.isArray(p) ? p[1] : {}), configureAndroidBackup: false }]
          : p,
      ),
      './plugins/withReleaseNoNetwork',
      './plugins/withBackupExclusions',
    ],
  };

  if (process.env.IOS_BUILD_NUMBER) {
    next = { ...next, ios: { ...next.ios, buildNumber: process.env.IOS_BUILD_NUMBER } };
  }

  if (process.env.IOS_AUTOFILL === '1') {
    next = { ...next, plugins: [...(next.plugins ?? []), './plugins/withIosAutofill'] };
  }

  if (process.env.IOS_WIFI_JOIN === '1') {
    next = { ...next, plugins: [...(next.plugins ?? []), './plugins/withIosWifiJoin'] };
  }

  if (process.env.APP_VARIANT === 'dev') {
    next = {
      ...next,
      name: 'Secret Vault Dev',
      ios: {
        ...next.ios,
        bundleIdentifier: `${next.ios.bundleIdentifier}.dev`,
      },
      android: {
        ...next.android,
        package: `${next.android.package}.dev`,
      },
    };
  }

  return next;
};
