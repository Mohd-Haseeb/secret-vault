/**
 * The few places Firefox and Chrome differ that can't be detected from the API itself, and
 * the browser's name for user-facing text. Everything else is feature-detected where used.
 */
export function isFirefox(): boolean {
  return chrome.runtime.getURL('').startsWith('moz-extension:');
}

export function browserName(): 'Firefox' | 'Chrome' {
  return isFirefox() ? 'Firefox' : 'Chrome';
}

/** Opens the browser's page for changing extension shortcuts. */
export async function openShortcutSettings(): Promise<void> {
  // Firefox has an API for it; Chrome only has the page.
  const commands = chrome.commands as { openShortcutSettings?: () => Promise<void> } | undefined;
  if (commands?.openShortcutSettings) await commands.openShortcutSettings();
  else await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
}
