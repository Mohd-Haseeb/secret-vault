const { withAndroidStyles, AndroidConfig } = require('expo/config-plugins');

// React Native's Alert.alert on Android is an AppCompat AlertDialog themed by
// the activity's alertDialogTheme. Without this it is the old AppCompat dialog
// (square corners, ALL-CAPS buttons). Point it at the Material 3 style that the
// vault-autofill module ships (modules/vault-autofill/.../values/secret_vault_dialog.xml),
// so in-app alerts and the autofill dialogs look the same.
const DIALOG_STYLE = '@style/SecretVault.AlertDialog';

module.exports = function withModernDialogs(config) {
  return withAndroidStyles(config, (cfg) => {
    const parent = AndroidConfig.Styles.getAppThemeGroup();
    for (const name of ['alertDialogTheme', 'android:alertDialogTheme']) {
      cfg.modResults = AndroidConfig.Styles.assignStylesValue(cfg.modResults, {
        add: true,
        parent,
        name,
        value: DIALOG_STYLE,
      });
    }
    return cfg;
  });
};
