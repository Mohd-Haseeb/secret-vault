import { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import React, { useEffect, useRef } from 'react';
import { RootStackParamList } from '../navigation/types';
import { useVaultState } from '../vault/VaultProvider';
import { completeOnboarding, decideOnboarding, isOnboardingCompleted } from './logic';

/**
 * Renders nothing. Once the vault is loaded and unlocked, opens the Onboarding
 * route for new users (empty vault, not completed) and silently marks existing
 * users complete. Decides once per app session, and never while the vault
 * index couldn't be read (that would look like an empty vault).
 */
const OnboardingGate: React.FC<{
  navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
}> = ({ navigationRef }) => {
  const isLoading = useVaultState((s) => s.isLoading);
  const locked = useVaultState((s) => s.sessionLocked);
  const entryCount = useVaultState((s) => s.entries.length);
  // An unreadable index looks like an empty vault: wait for a successful (re)load.
  const loadFailed = useVaultState((s) => s.loadError !== null);
  const decided = useRef(false);

  useEffect(() => {
    if (decided.current || isLoading || locked || loadFailed) return;
    decided.current = true;
    void (async () => {
      const completed = await isOnboardingCompleted();
      const decision = decideOnboarding({ loaded: true, entryCount, completed });
      if (decision === 'markComplete') {
        await completeOnboarding();
      } else if (decision === 'show') {
        const open = (triesLeft: number) => {
          if (navigationRef.isReady()) navigationRef.navigate('Onboarding');
          else if (triesLeft > 0) setTimeout(() => open(triesLeft - 1), 100);
        };
        open(20);
      }
    })();
  }, [isLoading, locked, loadFailed, entryCount, navigationRef]);

  return null;
};

export default OnboardingGate;
