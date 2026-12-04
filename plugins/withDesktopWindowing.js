const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

// Android desktop windowing (e.g. Pixel desktop mode on an external display)
// changes display density and font scale at runtime. Without declaring these,
// Android recreates the activity while React Native keeps its previous display
// metrics, so text is measured at one density and drawn at another and ends up
// clipped/invisible. Declaring them lets React Native refresh metrics in place.
const REQUIRED_CONFIG_CHANGES = ['density', 'fontScale'];

module.exports = function withDesktopWindowing(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    const current = (activity.$['android:configChanges'] || '')
      .split('|')
      .filter(Boolean);
    for (const change of REQUIRED_CONFIG_CHANGES) {
      if (!current.includes(change)) current.push(change);
    }
    activity.$['android:configChanges'] = current.join('|');
    activity.$['android:resizeableActivity'] = 'true';
    return cfg;
  });
};
