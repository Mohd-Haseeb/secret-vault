import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, StyleSheet, View } from 'react-native';
import { useTheme } from '../../theming';

/**
 * iOS, with Reduce Transparency on: an opaque cover while the app isn't active. VaultProvider's
 * native cover is a blur, and expo-screen-capture 58 can leave text readable through it with that
 * setting. (Android blocks the app switcher's picture itself.)
 */
const PrivacyCover: React.FC = () => {
  const { colors } = useTheme();
  const [reduceTransparency, setReduceTransparency] = useState(false);
  const [away, setAway] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    AccessibilityInfo.isReduceTransparencyEnabled?.()
      .then((value) => setReduceTransparency(!!value))
      .catch(() => undefined);
    const setting = AccessibilityInfo.addEventListener?.('reduceTransparencyChanged', setReduceTransparency);
    const state = AppState.addEventListener('change', (next) => setAway(next !== 'active'));
    return () => {
      setting?.remove();
      state?.remove();
    };
  }, []);

  if (!reduceTransparency || !away) return null;
  return (
    <View
      testID="privacy-cover"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}
    />
  );
};

export default PrivacyCover;
