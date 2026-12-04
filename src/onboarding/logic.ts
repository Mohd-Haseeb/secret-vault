import { getUiFlag, setUiFlag } from '../storage/uiPrefs';

export type OnboardingInputs = {
  /** The vault has finished loading (entries are known). */
  loaded: boolean;
  entryCount: number;
  completed: boolean;
};

export type OnboardingDecision = 'show' | 'markComplete' | 'skip' | 'wait';

/**
 * Onboarding is for new users only: not completed yet AND an empty vault.
 * Anyone who already has entries is marked complete silently; completed users
 * never see it. 'wait' until the vault has loaded.
 */
export function decideOnboarding({ loaded, entryCount, completed }: OnboardingInputs): OnboardingDecision {
  if (!loaded) return 'wait';
  if (completed) return 'skip';
  return entryCount > 0 ? 'markComplete' : 'show';
}

export function shouldShowOnboarding(input: OnboardingInputs): boolean {
  return decideOnboarding(input) === 'show';
}

export const isOnboardingCompleted = () => getUiFlag('onboardingCompleted');

/** Persists the flag (finishing, or silently for existing users). */
export const completeOnboarding = () => setUiFlag('onboardingCompleted', true);

/** Steps of the first-run flow, in order (see onboardingSteps). */
export type OnboardingStepId =
  | 'welcome'
  | 'protection'
  | 'screenLock'
  | 'import'
  | 'backup'
  | 'autofill'
  | 'done';

export function onboardingSteps(opts: { autofillSupported: boolean }): OnboardingStepId[] {
  const steps: OnboardingStepId[] = ['welcome', 'protection', 'screenLock', 'import', 'backup'];
  if (opts.autofillSupported) steps.push('autofill');
  steps.push('done');
  return steps;
}
