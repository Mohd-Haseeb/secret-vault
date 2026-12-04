import * as FileSystem from 'expo-file-system/legacy';

/**
 * Where shared Wi-Fi QR PNGs live, and how to remove them. Kept apart from
 * wifiShare.ts so the cleanup that runs at launch and on lock doesn't load the
 * QR/PNG encoder (qrcode) at startup.
 */
const DIR_NAME = 'wifi-share/';

export function wifiShareDir(): string | null {
  const cache = FileSystem.cacheDirectory;
  return cache ? `${cache}${DIR_NAME}` : null;
}

export async function clearWifiQrImages(): Promise<void> {
  const dir = wifiShareDir();
  if (!dir) return;
  try {
    await FileSystem.deleteAsync(dir, { idempotent: true });
  } catch (error) {
    console.warn('Failed to clear shared Wi-Fi QR images', error);
  }
}
