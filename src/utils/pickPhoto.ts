import { Platform } from 'react-native';
import type * as ImagePickerModule from 'expo-image-picker';

export type PickedPhoto = { uri: string; name: string; mime?: string };

/**
 * iOS: the document picker only sees Files, so photos and screenshots need the photo picker.
 * Android's document picker shows them already, and expo-image-picker isn't linked there
 * (`expo.autolinking.android.exclude` in package.json): importing it would throw.
 */
export const HAS_PHOTO_PICKER = Platform.OS === 'ios';

/**
 * Opens the system photo picker. It runs outside the app, which gets a copy (in the cache) of
 * the picked photo only and needs no permission. The caller deletes the copy. Null if cancelled.
 */
export async function pickPhoto(): Promise<PickedPhoto | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { launchImageLibraryAsync } = require('expo-image-picker') as typeof ImagePickerModule;
  // Full quality hands over the original file instead of a re-encoded one.
  const result = await launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  const fromUri = asset.uri.slice(asset.uri.lastIndexOf('/') + 1);
  return { uri: asset.uri, name: asset.fileName || fromUri || 'Photo', mime: asset.mimeType };
}
