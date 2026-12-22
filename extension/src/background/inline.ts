/**
 * In-page suggestions: a content script registered only while the user has turned the
 * setting on AND granted the optional site access (Chrome asks). Without both, the extension
 * keeps its click-only access (activeTab) and no code runs in pages until the user clicks.
 */
import { readSettings } from './store';

const SCRIPT_ID = 'secret-vault-inline';
/** Secure pages only, like every fill without a confirmation. Must match the manifest. */
export const SITE_ORIGINS = ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'];

export async function hasSiteAccess(): Promise<boolean> {
  return chrome.permissions.contains({ origins: SITE_ORIGINS }).catch(() => false);
}

/** Registers or removes the content script to match the setting and the permission. */
export async function syncInlineScript(): Promise<void> {
  const want = (await readSettings()).inlineSuggestions && (await hasSiteAccess());
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (want && existing.length === 0) {
    await chrome.scripting.registerContentScripts([
      {
        id: SCRIPT_ID,
        js: ['inline.js'],
        matches: SITE_ORIGINS,
        allFrames: true,
        runAt: 'document_idle',
        persistAcrossSessions: true,
      },
    ]);
  } else if (!want && existing.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  }
}
