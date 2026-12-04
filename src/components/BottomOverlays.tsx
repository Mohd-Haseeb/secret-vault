import type { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResponsiveLayout } from '../layout/responsive';
import type { RootStackParamList } from '../navigation/types';
import StatusToast from './StatusToast';
import UndoBanner from './UndoBanner';

/** Approximate native header heights (the toast sits just below the header). */
const HEADER_HEIGHT = Platform.OS === 'ios' ? 44 : 56;
/** iOS large title (vault list) adds a second row under the navigation bar. */
const IOS_LARGE_TITLE_HEIGHT = 52;
/** Android compact vault list: M3 search bar (8 + 56 + 4) instead of a header. */
const ANDROID_SEARCH_BAR_HEIGHT = 68;
const GAP = 8;

/** Name of the focused route, kept in sync with the navigation container. */
function useCurrentRouteName(
  navigationRef?: NavigationContainerRefWithCurrent<RootStackParamList>,
): string | undefined {
  const [name, setName] = useState<string | undefined>(() =>
    navigationRef?.isReady() ? navigationRef.getCurrentRoute()?.name : undefined,
  );
  useEffect(() => {
    if (!navigationRef) return undefined;
    const update = () => setName(navigationRef.getCurrentRoute()?.name);
    if (navigationRef.isReady()) update();
    const offReady = navigationRef.addListener('ready', update);
    const offState = navigationRef.addListener('state', update);
    return () => {
      offReady();
      offState();
    };
  }, [navigationRef]);
  return name;
}

type Props = {
  /** Lets the toast clear the vault list's taller top bar (iOS large title, Android search bar). */
  navigationRef?: NavigationContainerRefWithCurrent<RootStackParamList>;
};

/**
 * Status toasts sit at the TOP (Android 13+ shows its clipboard preview at the
 * bottom-left, which would cover them). The undo banner stays at the bottom.
 * They live in separate containers so they can never overlap.
 */
const BottomOverlays: React.FC<Props> = ({ navigationRef }) => {
  const insets = useSafeAreaInsets();
  const routeName = useCurrentRouteName(navigationRef);
  const { isExpanded } = useResponsiveLayout();
  let headerHeight = HEADER_HEIGHT;
  if (routeName === 'VaultList') {
    // Mirrors VaultListScreen: Android compact windows swap the header for a search bar.
    if (Platform.OS === 'ios') headerHeight += IOS_LARGE_TITLE_HEIGHT;
    else if (Platform.OS === 'android' && !isExpanded) headerHeight = ANDROID_SEARCH_BAR_HEIGHT;
  }
  const sides = { paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right };
  return (
    <>
      <View
        pointerEvents="box-none"
        style={[styles.container, sides, { top: insets.top + headerHeight + GAP }]}
      >
        <View style={styles.inner}>
          <StatusToast navigationRef={navigationRef} />
        </View>
      </View>
      <View
        pointerEvents="box-none"
        style={[
          styles.container,
          styles.bottom,
          sides,
          { paddingBottom: Math.max(insets.bottom, 12) + 4 },
        ]}
      >
        <View style={styles.inner}>
          <UndoBanner />
        </View>
      </View>
    </>
  );
};

export default BottomOverlays;

const styles = StyleSheet.create({
  // Full-width band with side padding; the inner view caps the width on
  // tablets and stays centred. (left/right plus width: '100%' overflowed.)
  container: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  inner: { width: '100%', maxWidth: 560 },
  bottom: { bottom: 0 },
});
