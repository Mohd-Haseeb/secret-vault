const { withEntitlementsPlist, withInfoPlist } = require('expo/config-plugins');

// iOS "Join on this phone" for Wi-Fi entries (opt-in via IOS_WIFI_JOIN=1, see
// app.config.js). NEHotspotConfiguration needs the Hotspot Configuration
// capability on the App ID; the Info.plist flag tells modules/vault-autofill/ios
// it is there, so builds without it simply hide the button.
module.exports = function withIosWifiJoin(config) {
  config = withEntitlementsPlist(config, (cfg) => {
    cfg.modResults['com.apple.developer.networking.HotspotConfiguration'] = true;
    return cfg;
  });
  return withInfoPlist(config, (cfg) => {
    cfg.modResults.SecretVaultWifiJoinEnabled = true;
    return cfg;
  });
};
