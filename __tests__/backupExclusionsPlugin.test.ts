const plugin = require('../plugins/withBackupExclusions');

describe('withBackupExclusions', () => {
  it('excludes every Keystore-bound store from backup and device transfer', () => {
    const full: string = plugin.backupRulesXml();
    const ext: string = plugin.dataExtractionRulesXml();
    for (const name of plugin.PREF_FILES) {
      for (const xml of [full, ext]) {
        expect(xml).toContain(`<exclude domain="sharedpref" path="${name}"/>`);
        expect(xml).toContain(`<exclude domain="sharedpref" path="${name}.xml"/>`);
      }
    }
    expect(plugin.PREF_FILES).toEqual(
      expect.arrayContaining(['SecureStore', 'secret_vault_autofill', 'secret_vault_autofill_plain', 'secret_vault_clipboard', 'secret_vault_gate', 'secret_vault_reminders']),
    );
    expect(ext).toMatch(/<cloud-backup>[\s\S]*RKStorage[\s\S]*<\/cloud-backup>/);
    expect(ext).toMatch(/<device-transfer>[\s\S]*SecureStore[\s\S]*<\/device-transfer>/);
    // Attached files are useless without their keys, which never leave the phone.
    for (const xml of [full, ...ext.split('<device-transfer>')]) {
      expect(xml).toContain('<exclude domain="file" path=".attachments"/>');
    }
    expect(full).not.toContain('<include');
  });

  it('replaces other rules on the application element', () => {
    const manifest = {
      manifest: {
        application: [
          {
            $: {
              'android:name': '.MainApplication',
              'android:fullBackupContent': '@xml/secure_store_backup_rules',
              'android:dataExtractionRules': '@xml/secure_store_data_extraction_rules',
            },
            activity: [{ $: { 'android:name': '.MainActivity', 'android:launchMode': 'singleTask' } }],
          },
        ],
      },
    };
    plugin.applyBackupAttributes(manifest);
    expect(manifest.manifest.application[0].$['android:fullBackupContent']).toBe('@xml/secret_vault_backup_rules');
    expect(manifest.manifest.application[0].$['android:dataExtractionRules']).toBe(
      '@xml/secret_vault_data_extraction_rules',
    );
  });

  it('is registered in app.config.js with secure-store backup config turned off', () => {
    const cfg = require('../app.config.js')({ config: require('../app.json').expo });
    expect(cfg.plugins).toContain('./plugins/withBackupExclusions');
    expect(cfg.plugins).toContainEqual(['expo-secure-store', { configureAndroidBackup: false }]);
  });
});
