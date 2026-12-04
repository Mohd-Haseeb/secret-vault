import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  completeOnboarding,
  decideOnboarding,
  isOnboardingCompleted,
  onboardingSteps,
  shouldShowOnboarding,
} from '../src/onboarding/logic';

describe('onboarding decision', () => {
  beforeEach(() => AsyncStorage.clear());

  it('waits until the vault has loaded', () => {
    expect(decideOnboarding({ loaded: false, entryCount: 0, completed: false })).toBe('wait');
  });
  it('shows for a new empty vault', () => {
    expect(shouldShowOnboarding({ loaded: true, entryCount: 0, completed: false })).toBe(true);
  });
  it('never shows for existing entries and marks them complete', () => {
    expect(decideOnboarding({ loaded: true, entryCount: 3, completed: false })).toBe('markComplete');
    expect(shouldShowOnboarding({ loaded: true, entryCount: 3, completed: false })).toBe(false);
  });
  it('never shows once completed', () => {
    expect(decideOnboarding({ loaded: true, entryCount: 0, completed: true })).toBe('skip');
  });
  it('persists completion', async () => {
    expect(await isOnboardingCompleted()).toBe(false);
    await completeOnboarding();
    expect(await isOnboardingCompleted()).toBe(true);
  });
  it('skips the autofill step when unsupported', () => {
    expect(onboardingSteps({ autofillSupported: false })).not.toContain('autofill');
    expect(onboardingSteps({ autofillSupported: true })).toContain('autofill');
  });
});
