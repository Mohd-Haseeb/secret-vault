import * as Sharing from 'expo-sharing';
import { useCallback, useEffect, useRef } from 'react';
import { addWifiNetwork } from '../../../modules/vault-autofill';
import { wifiDetails } from '../vaultHelpers';
import { warn } from './helpers';
import { loadWifiShareCleanupModule, loadWifiShareModule } from './lazyModules';
import type { VaultCore } from './types';
import type { useRevealActions } from './useRevealActions';

/** Shared Wi-Fi QR images are removed this long after the share sheet returns. */
const WIFI_SHARE_CLEANUP_MS = 10 * 60 * 1000;

/** Wi-Fi entries: join on this phone, share the QR as an image (and its temp-file cleanup). */
export function useWifiActions(
  {
    entriesRef,
    settingsExcursionStartedAtRef,
    setStatusMessage,
  }: Pick<VaultCore, 'entriesRef' | 'settingsExcursionStartedAtRef' | 'setStatusMessage'>,
  { revealSecret }: Pick<ReturnType<typeof useRevealActions>, 'revealSecret'>,
) {
  const wifiShareCleanupRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Leftovers from a share before the app was killed (cleanup only: no QR encoder at startup).
  useEffect(() => {
    void loadWifiShareCleanupModule().clearWifiQrImages();
  }, []);

  useEffect(() => {
    return () => {
      if (wifiShareCleanupRef.current) {
        clearTimeout(wifiShareCleanupRef.current);
      }
    };
  }, []);


  const joinWifiNetwork = useCallback(
    async (id: string) => {
      const entry = entriesRef.current.find((item) => item.id === id);
      const wifi = entry ? wifiDetails(entry) : null;
      if (!wifi) {
        setStatusMessage({ tone: 'error', text: 'Add the network name first.' });
        return false;
      }
      const password = await revealSecret(id, false);
      if (password === null) {
        return false;
      }
      // The system's "Save this network?" dialog sends the app to the background.
      settingsExcursionStartedAtRef.current = Date.now();
      const result = await addWifiNetwork({ ...wifi, password });
      settingsExcursionStartedAtRef.current = 0;
      switch (result) {
        case 'saved':
          setStatusMessage({
            tone: 'success',
            text: `Saved ${wifi.ssid}. Your phone joins it when it’s in range.`,
          });
          return true;
        case 'exists':
          setStatusMessage({ tone: 'info', text: `${wifi.ssid} is already saved on this phone.` });
          return true;
        case 'cancelled':
          setStatusMessage(null);
          return false;
        case 'unsupported':
          setStatusMessage({
            tone: 'info',
            text: "This phone can’t add this network for you. Copy the password and join from Wi-Fi settings.",
          });
          return false;
        default:
          setStatusMessage({
            tone: 'error',
            text: 'Could not save the network. Try again or join from Wi-Fi settings.',
          });
          return false;
      }
    },
    [revealSecret],
  );


  const shareWifiQrImage = useCallback(async (ssid: string, payload: string) => {
    const wifiShare = loadWifiShareModule();
    try {
      if (!(await Sharing.isAvailableAsync())) {
        setStatusMessage({ tone: 'info', text: "Sharing isn’t available on this device." });
        return false;
      }
      const uri = await wifiShare.writeWifiQrImage(ssid, payload);
      // The share sheet and Quick Share/AirDrop count as staying in the app.
      settingsExcursionStartedAtRef.current = Date.now();
      try {
        await Sharing.shareAsync(uri, {
          mimeType: 'image/png',
          UTI: 'public.png',
          dialogTitle: `Share ${ssid}`,
        });
      } finally {
        settingsExcursionStartedAtRef.current = 0;
        // Not right away: the receiving app may still be reading the file.
        if (wifiShareCleanupRef.current) clearTimeout(wifiShareCleanupRef.current);
        wifiShareCleanupRef.current = setTimeout(() => {
          wifiShareCleanupRef.current = null;
          void wifiShare.clearWifiQrImages();
        }, WIFI_SHARE_CLEANUP_MS);
      }
      return true;
    } catch (error) {
      warn('Failed to share Wi-Fi QR image', error);
      setStatusMessage({ tone: 'error', text: 'Could not share the QR code. Please try again.' });
      return false;
    }
  }, []);


  return { joinWifiNetwork, shareWifiQrImage };
}
