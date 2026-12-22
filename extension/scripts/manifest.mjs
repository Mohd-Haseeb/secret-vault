// The manifest per browser, derived from static/manifest.json (the Chrome one).

export const FIREFOX_ID = 'secret-vault@gravityinfinite.com';
// 149: action.openPopup() without a user gesture (shortcut and right-click fill open the popup).
// Also covers storage.session (115), optional_host_permissions (128), openShortcutSettings (137)
// and data_collection_permissions (140).
export const FIREFOX_MIN_VERSION = '149.0';

/** Permissions Firefox doesn't have: it clears the clipboard from its background page. */
const CHROME_ONLY_PERMISSIONS = ['offscreen'];

export function manifestFor(base, { browser, version }) {
  const manifest = { ...structuredClone(base), version };
  if (browser !== 'firefox') return manifest;

  delete manifest.minimum_chrome_version;
  manifest.description = manifest.description.replace('Chrome', 'Firefox');
  manifest.background = { scripts: [manifest.background.service_worker], type: manifest.background.type };
  manifest.permissions = manifest.permissions.filter((p) => !CHROME_ONLY_PERMISSIONS.includes(p));
  manifest.browser_specific_settings = {
    gecko: {
      id: FIREFOX_ID,
      strict_min_version: FIREFOX_MIN_VERSION,
      data_collection_permissions: { required: ['none'] },
    },
  };
  return manifest;
}
