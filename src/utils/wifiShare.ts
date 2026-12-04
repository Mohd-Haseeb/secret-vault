import * as FileSystem from 'expo-file-system/legacy';
import { qrPngBase64 } from './qrPng';
import { clearWifiQrImages, wifiShareDir } from './wifiShareCleanup';

/**
 * Temporary PNGs of Wi-Fi QR codes for the share sheet. They hold the network
 * password, so they live in one app-private cache folder that is emptied before
 * each new share, a while after sharing, and on every launch. (They can't be
 * deleted the moment the share sheet closes: Android returns from the chooser
 * before Quick Share or the chosen app has finished reading the file.)
 * Cleanup lives in wifiShareCleanup.ts (no QR encoder at startup).
 */
export { clearWifiQrImages };

/** "Wi-Fi Home_Net.png": the receiver sees which network it is. */
export function wifiQrFileName(ssid: string): string {
  const safe = ssid.replace(/[^A-Za-z0-9 _-]/g, '_').trim().slice(0, 40) || 'network';
  return `Wi-Fi ${safe}.png`;
}

/** Writes the QR for `payload` as a PNG and returns its file:// URI. */
export async function writeWifiQrImage(ssid: string, payload: string): Promise<string> {
  const dir = wifiShareDir();
  if (!dir) throw new Error('No cache directory available');
  await clearWifiQrImages();
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const uri = `${dir}${encodeURIComponent(wifiQrFileName(ssid))}`;
  await FileSystem.writeAsStringAsync(uri, qrPngBase64(payload), {
    encoding: FileSystem.EncodingType.Base64,
  });
  return uri;
}
