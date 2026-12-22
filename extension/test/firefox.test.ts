import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIREFOX_ID, manifestFor } from '../scripts/manifest.mjs';
import { browserName, isFirefox, openShortcutSettings } from '../src/shared/browser';

const base = JSON.parse(readFileSync(join(__dirname, '..', 'static', 'manifest.json'), 'utf8')) as Record<string, unknown>;

const extensionAt = (url: string, extra: Record<string, unknown> = {}) =>
  vi.stubGlobal('chrome', { runtime: { getURL: () => url }, ...extra });

/** A chrome.storage area in memory. */
function area() {
  const data: Record<string, unknown> = {};
  return {
    get: async (key: string | string[]) =>
      Object.fromEntries([key].flat().filter((k) => k in data).map((k) => [k, data[k]])),
    set: async (values: Record<string, unknown>) => void Object.assign(data, values),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('manifest', () => {
  it('leaves the Chrome manifest as it is, apart from the version', () => {
    expect(manifestFor(base, { browser: 'chrome', version: '9.9.9' })).toEqual({ ...base, version: '9.9.9' });
  });

  it('turns it into a Firefox one', () => {
    const manifest = manifestFor(base, { browser: 'firefox', version: '9.9.9' });
    expect(manifest.background).toEqual({ scripts: ['background.js'], type: 'module' });
    expect(manifest.browser_specific_settings?.gecko).toEqual({
      id: FIREFOX_ID,
      strict_min_version: '149.0',
      data_collection_permissions: { required: ['none'] },
    });
    expect(manifest.permissions).not.toContain('offscreen');
    expect(manifest.permissions).toEqual(expect.arrayContaining(['storage', 'clipboardWrite', 'contextMenus']));
    expect(manifest.optional_host_permissions).toEqual(base.optional_host_permissions);
    expect(manifest.minimum_chrome_version).toBeUndefined();
    expect(manifest.description).not.toContain('Chrome');
    // The source object is not modified.
    expect(base.minimum_chrome_version).toBe('120');
  });
});

describe('browser differences', () => {
  it('names the browser it runs in', () => {
    extensionAt('moz-extension://1234/');
    expect(isFirefox()).toBe(true);
    expect(browserName()).toBe('Firefox');
    extensionAt('chrome-extension://abcd/');
    expect(isFirefox()).toBe(false);
    expect(browserName()).toBe('Chrome');
  });

  it('opens the shortcut settings the way each browser allows', async () => {
    const create = vi.fn(async () => undefined);
    const openSettings = vi.fn(async () => undefined);
    extensionAt('moz-extension://1234/', { commands: { openShortcutSettings: openSettings }, tabs: { create } });
    await openShortcutSettings();
    expect(openSettings).toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    extensionAt('chrome-extension://abcd/', { commands: {}, tabs: { create } });
    await openShortcutSettings();
    expect(create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
  });

  it('has no fingerprint unlock in Firefox', async () => {
    vi.stubGlobal('PublicKeyCredential', class {});
    vi.stubGlobal('navigator', { credentials: {} });
    const { deviceUnlockSupported } = await import('../src/shared/webauthn');
    extensionAt('moz-extension://1234/');
    expect(deviceUnlockSupported()).toBe(false);
    extensionAt('chrome-extension://abcd/');
    expect(deviceUnlockSupported()).toBe(true);
  });

  it('uses no folder where the browser has no folder picker', async () => {
    vi.stubGlobal('window', {});
    const { foldersSupported, loadFolder, syncChangesFile } = await import('../src/shared/folder');
    expect(foldersSupported()).toBe(false);
    // IndexedDB is not touched.
    await expect(loadFolder()).resolves.toBeNull();
    await expect(syncChangesFile()).resolves.toBe('no-folder');
  });

  it('writes to the clipboard from the background page when there are no offscreen documents', async () => {
    const writeText = vi.fn(async () => undefined);
    const create = vi.fn(async () => undefined);
    extensionAt('moz-extension://1234/', { storage: { local: area() }, alarms: { create } });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { clearClipboard, copyFromWorker } = await import('../src/background/clipboard');
    await expect(copyFromWorker('123456')).resolves.toBe(30);
    expect(writeText).toHaveBeenLastCalledWith('123456');
    expect(create).toHaveBeenCalled();
    await expect(clearClipboard()).resolves.toBe(true);
    expect(writeText).toHaveBeenLastCalledWith('');
  });

  it('falls back to a copy event when the clipboard API refuses', async () => {
    extensionAt('moz-extension://1234/');
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => Promise.reject(new Error('denied')) } });
    const set = vi.fn();
    let listener: ((e: unknown) => void) | undefined;
    vi.stubGlobal('document', {
      addEventListener: (_: string, fn: (e: unknown) => void) => (listener = fn),
      removeEventListener: () => undefined,
      execCommand: () => {
        listener?.({ clipboardData: { setData: set }, preventDefault: () => undefined });
        return true;
      },
    });
    const { clearClipboard } = await import('../src/background/clipboard');
    await expect(clearClipboard()).resolves.toBe(true);
    expect(set).toHaveBeenCalledWith('text/plain', '');
  });
});
