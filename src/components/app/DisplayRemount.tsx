import type { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import React, { Fragment, ReactNode, useEffect, useState } from 'react';
import { useWindowDimensions } from 'react-native';
import { RootStackParamList } from '../../navigation/types';
import { useVaultState } from '../../vault/VaultProvider';

/**
 * React Native keeps the old text measurements after a density or font-size change made while
 * the app is open (Display size, desktop windowing), which clips labels until a cold start.
 * Remounting measures them again.
 */

/** Changes with the density or font size only: rotating or resizing the window leaves it alone. */
function useDisplayKey(): string {
  const { scale, fontScale } = useWindowDimensions();
  return `${scale}x${fontScale}`;
}

/** Remounts at once. For things with nothing to lose, like the lock screen. */
export function RemountOnDisplayChange({ children }: { children: ReactNode }) {
  return <Fragment key={useDisplayKey()}>{children}</Fragment>;
}

/** Screens that keep what was typed (or scanned) in their own state. */
export const TYPED_INPUT_ROUTES: readonly string[] = [
  'SecretEditor',
  'VaultPassword',
  'Backup',
  'Import',
  'BrowserChanges',
  'MovePhone',
  'TotpImport',
  'Onboarding',
];

/**
 * Remounts the navigator. The navigation state lives in the container above it, so the same
 * screens come back. Waits while the vault is locked (mounting a screen runs its effects, and
 * some read from the vault) and while a screen with typed input is open.
 */
export function RemountScreensOnDisplayChange({
  navigationRef,
  children,
}: {
  navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
  children: ReactNode;
}) {
  const current = useDisplayKey();
  const covered = useVaultState((s) => s.isLoading || s.sessionLocked);
  const [applied, setApplied] = useState(current);

  useEffect(() => {
    if (applied === current || covered) return undefined;
    const apply = () => {
      const routes = (navigationRef.isReady() ? navigationRef.getRootState()?.routes : null) ?? [];
      if (!routes.some((route) => TYPED_INPUT_ROUTES.includes(route.name))) setApplied(current);
    };
    apply();
    return navigationRef.addListener('state', apply);
  }, [applied, current, covered, navigationRef]);

  return <Fragment key={applied}>{children}</Fragment>;
}
