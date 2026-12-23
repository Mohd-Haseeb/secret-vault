import { useFocusEffect } from '@react-navigation/native';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Platform, Text } from 'react-native';
import {
  isCardAutofillSupported,
  isCredentialProviderEnabled,
  isCredentialProviderSupported,
  openCredentialProviderSettings,
} from '../../../modules/vault-autofill';
import { makeStyles, useTheme } from '../../theming';
import { BrowserAutofillStatus } from '../../types';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import { haptics, ListRow, Section, useConfirm } from '../ui';
import { animateNextLayout } from '../ui/motion';
import SetupStep, { StepIndicator, StepState, stepStateLabel } from './SetupStep';

function providerEnabledState(enabled: boolean): StepState {
  return enabled ? 'done' : 'todo';
}

function browserState(browser: BrowserAutofillStatus): StepState {
  return browser.mode === 'on' ? 'done' : browser.mode === 'off' ? 'todo' : 'unknown';
}

/** What a fill asks for: with a vault password the phone's screen lock doesn't count. */
const AUTH_METHODS = 'fingerprint, face or screen lock';
const AUTH_METHODS_PASSWORD = 'fingerprint, face or vault password';
const STORE_FOOTER =
  'Logins with a username or website are copied, encrypted, into a separate autofill store on this device. Turning autofill off erases that copy.';

/**
 * Settings → Autofill. On Android: a top-to-bottom setup checklist (in-app
 * switch, system service, Chrome's "another service" setting), the fill/save
 * options, and a way back to another autofill service.
 */
const AutofillSettings: React.FC = () => {
  const { colors } = useTheme();
  const styles = useStyles();
  const { updateSettings, setAutofillEnabled, setCardAutofillEnabled, getPendingSaveCount, requestPendingSaveReview, openAutofillSettings, chooseOtherAutofillService, releaseAutofillService, openBrowserAutofillSettings, noteLeavingApp } = useVaultActions();
  const settings = useVaultState((s) => s.settings);
  const autofill = useVaultState((s) => s.autofill);
  const passwordOn = useVaultState((s) => !!s.vaultGate && s.vaultGate.password !== 'off');
  const authMethods = passwordOn ? AUTH_METHODS_PASSWORD : AUTH_METHODS;
  const confirm = useConfirm();
  const [toggling, setToggling] = useState(false);
  const [togglingCards, setTogglingCards] = useState(false);
  const isAndroid = Platform.OS === 'android';

  // Android 14+: is Secret Vault turned on in "Passwords, passkeys & autofill"?
  const providerSupported = isAndroid && isCredentialProviderSupported();
  const [providerEnabled, setProviderEnabled] = useState(false);
  const refreshProvider = useCallback(() => {
    if (!providerSupported) return;
    void isCredentialProviderEnabled().then(setProviderEnabled);
  }, [providerSupported]);
  useFocusEffect(refreshProvider);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') refreshProvider();
    });
    return () => subscription.remove();
  }, [refreshProvider]);

  // Sections appear/disappear as the service gets selected or the switch flips.
  const layoutKey = `${autofill.serviceSelected}|${settings.autofillEnabled}|${providerEnabled}`;
  const lastLayoutKey = useRef(layoutKey);
  if (lastLayoutKey.current !== layoutKey) {
    lastLayoutKey.current = layoutKey;
    animateNextLayout('expand');
  }

  if (!autofill.supported) {
    return (
      <Section title="Autofill">
        <ListRow
          icon="information-circle-outline"
          iconColor={colors.info}
          title="Not available in this build"
          subtitle={
            isAndroid
              ? 'Autofill works in the installed Android app, not in Expo Go.'
              : 'Autofill and passkeys need iOS 17 and a version signed with a paid Apple Developer account. Until then, copy a password and paste it where you need it.'
          }
          subtitleLines={4}
        />
      </Section>
    );
  }

  const handleCardsToggle = async (value: boolean) => {
    if (togglingCards) return;
    setTogglingCards(true);
    try {
      if ((await setCardAutofillEnabled(value)) && value) haptics.success();
    } finally {
      setTogglingCards(false);
    }
  };

  const handleToggle = async (value: boolean) => {
    if (toggling) return;
    setToggling(true);
    const wasServiceSelected = autofill.serviceSelected;
    try {
      const enabled = await setAutofillEnabled(value);
      if (value && enabled) haptics.success();
      const waiting = !value && enabled ? getPendingSaveCount() : 0;
      if (waiting > 0) {
        askAboutPendingSaves(waiting);
        return;
      }
      if (!value && !enabled && wasServiceSelected) {
        offerOtherService();
      }
    } finally {
      setToggling(false);
    }
  };

  /** After turning off: Android may still have Secret Vault selected as its service. */
  const offerOtherService = () => {
    if (!isAndroid) return;
    Alert.alert(
      'Autofill turned off',
      'Android still uses Secret Vault as its autofill service. Switch to Google Password Manager or another service?',
      [
        { text: 'Not now', style: 'cancel' },
        { text: 'Choose service', onPress: () => void chooseOtherAutofillService() },
      ],
    );
  };

  /**
   * Turning off was refused because captured logins aren't in the vault yet: they exist only
   * in the native store, which turning off wipes. Review shows them, "Turn off anyway"
   * deletes them. The buttons do nothing once the vault locked (useConfirm).
   */
  const askAboutPendingSaves = (count: number) => {
    const wasServiceSelected = autofill.serviceSelected;
    confirm({
      // Short title (Android draws it on one line); the count goes in the message.
      title: 'Logins not saved yet',
      message:
        (count === 1
          ? '1 login you saved from autofill isn’t in your vault yet.'
          : `${count} logins you saved from autofill aren’t in your vault yet.`) +
        ' Turning Autofill off erases them. Review them first to keep them.',
      actions: [
        { text: 'Review', onPress: () => requestPendingSaveReview() },
        {
          text: 'Turn off anyway',
          destructive: true,
          onPress: () =>
            void (async () => {
              setToggling(true);
              try {
                const enabled = await setAutofillEnabled(false, { discardPending: true });
                if (!enabled && wasServiceSelected) offerOtherService();
              } finally {
                setToggling(false);
              }
            })(),
        },
      ],
    });
  };

  const handleServiceToggle = (value: boolean) => {
    if (value) {
      void openAutofillSettings();
      return;
    }
    confirm({
      title: 'Stop autofill?',
      message:
        'Android will stop asking Secret Vault to fill passwords. Your logins stay in the vault, and you can switch back here any time.',
      actions: [
        {
          text: 'Stop',
          destructive: true,
          onPress: () =>
            void (async () => {
              const released = await releaseAutofillService();
              if (!released) return;
              Alert.alert(
                'Choose another service?',
                'Android has no autofill service now. Pick Google Password Manager or another app, or do it later from this screen.',
                [
                  { text: 'Later', style: 'cancel' },
                  { text: 'Choose service', onPress: () => void chooseOtherAutofillService() },
                ],
              );
            })(),
        },
      ],
    });
  };

  const enabledState: StepState = settings.autofillEnabled ? 'done' : 'todo';
  const serviceState: StepState = autofill.serviceSelected ? 'done' : 'todo';
  const browsers = isAndroid ? autofill.browsers : [];
  const providerState: StepState = providerEnabledState(providerEnabled);
  const total = 2 + browsers.length + (providerSupported ? 1 : 0);
  const states = [
    enabledState,
    serviceState,
    ...browsers.map(browserState),
    ...(providerSupported ? [providerState] : []),
  ];
  const doneCount = states.filter((s) => s === 'done').length;
  const nextIndex = states.findIndex((s) => s !== 'done');
  // Unknown (older Chrome / unreadable) does not block "ready", but is called out.
  const ready = states.every((s) => s !== 'todo');
  const hasUnknown = states.includes('unknown');

  const step1 = (
    <ListRow
      key="step-enable"
      leading={<StepIndicator step={1} state={enabledState} />}
      title="Turn on autofill in Secret Vault"
      subtitle={
        settings.autofillEnabled
          ? 'Your logins are ready to fill.'
          : `Confirm with your ${authMethods} to copy your logins to autofill.`
      }
      subtitleLines={3}
      switchValue={settings.autofillEnabled}
      onSwitchChange={(value) => void handleToggle(value)}
      loading={toggling}
      accessibilityLabel={`Step 1 of ${total}, ${stepStateLabel(enabledState)}: Turn on autofill in Secret Vault`}
    />
  );

  // The iOS extension only knows the phone's own prompt, which would get around the password.
  if (!isAndroid && passwordOn) {
    return (
      <Section title="AutoFill">
        <ListRow
          icon="information-circle-outline"
          iconColor={colors.info}
          title="Not available with a vault password"
          subtitle="iPhone AutoFill can’t ask for your vault password. Remove the password to use AutoFill."
          subtitleLines={3}
        />
      </Section>
    );
  }

  if (!isAndroid) {
    // iOS (IOS_AUTOFILL builds): the system setting can't be deep-linked or
    // changed for the user, so explain the path.
    return (
      <Section title="AutoFill" footer="Every fill asks for Face ID, Touch ID or your passcode.">
        {ready ? (
          <ListRow
            icon="shield-checkmark"
            iconColor={colors.success}
            title="AutoFill is ready"
            subtitle="Secret Vault will offer your logins in apps and Safari."
          />
        ) : null}
        {step1}
        <SetupStep
          step={2}
          total={total}
          state={serviceState}
          title="Turn on Secret Vault in AutoFill & Passwords"
          subtitle={
            autofill.serviceSelected
              ? 'Secret Vault is turned on in iOS Settings.'
              : 'Settings → General → AutoFill & Passwords → turn on Secret Vault.'
          }
          actionLabel="Open Settings"
          actionIcon="open-outline"
          onAction={() => void openAutofillSettings()}
          primary={nextIndex === 1}
        />
      </Section>
    );
  }

  const showOptions = settings.autofillEnabled;
  // Always offered, so the user can move to (or between) other services from here.
  const showSwitchAway = true;

  return (
    <>
      <Section
        title="Autofill"
        headerAccessory={
          ready ? null : (
            <Text style={styles.progress} accessibilityLabel={`${doneCount} of ${total} steps done`}>
              {doneCount} of {total} done
            </Text>
          )
        }
        footer={`Every fill asks for your ${authMethods}. ${STORE_FOOTER}`}
      >
        {ready ? (
          <ListRow
            key="ready"
            icon="shield-checkmark"
            iconColor={colors.success}
            title="Autofill is ready"
            subtitle={
              hasUnknown
                ? 'Secret Vault will offer your logins in apps. For Chrome, check the step below.'
                : 'Secret Vault will offer your logins in apps and Chrome.'
            }
            subtitleLines={3}
          />
        ) : null}
        {step1}
        <ListRow
          key="step-service"
          leading={<StepIndicator step={2} state={serviceState} />}
          title={
            autofill.serviceSelected
              ? 'Secret Vault is your autofill service'
              : 'Set Secret Vault as your autofill service'
          }
          subtitle={
            autofill.serviceSelected
              ? 'Android uses Secret Vault to fill passwords. Turn off to switch to another service.'
              : 'Turn on, pick Secret Vault in the list Android shows, then come back here.'
          }
          subtitleLines={3}
          switchValue={autofill.serviceSelected}
          onSwitchChange={handleServiceToggle}
          accessibilityLabel={`Step 2 of ${total}, ${stepStateLabel(serviceState)}: Use Secret Vault as the Android autofill service`}
        />
        {browsers.map((browser, index) => {
          const state = browserState(browser);
          const subtitle =
            state === 'done'
              ? `${browser.name} lets Secret Vault fill passwords.`
              : state === 'todo'
                ? `In ${browser.name}, choose “Autofill using another service”.`
                : `${browser.name} → Settings → Autofill services → Autofill using another service.`;
          return (
            <SetupStep
              key={`browser-${browser.packageName}`}
              step={3 + index}
              total={total}
              state={state}
              title={`${browser.name}: use another service`}
              subtitle={subtitle}
              actionLabel={`Open ${browser.name} settings`}
              actionIcon="open-outline"
              onAction={() => void openBrowserAutofillSettings(browser.packageName)}
              primary={nextIndex === 2 + index && state === 'todo'}
            />
          );
        })}
        {providerSupported ? (
          <SetupStep
            key="step-passkeys"
            step={3 + browsers.length}
            total={total}
            state={providerState}
            title="Passkeys and sign-in sheet"
            subtitle={
              providerEnabled
                ? 'Secret Vault can save and use passkeys in Android’s sign-in sheet.'
                : 'Turn on Secret Vault under “Passwords, passkeys & autofill” to save and use passkeys.'
            }
            actionLabel="Open Android settings"
            actionIcon="open-outline"
            onAction={() => {
              noteLeavingApp();
              void openCredentialProviderSettings();
            }}
            primary={nextIndex === 2 + browsers.length && providerState === 'todo'}
          />
        ) : null}
      </Section>

      {showOptions || showSwitchAway ? (
        <Section>
          {showOptions ? (
            <ListRow
              key="offer-save"
              icon="download-outline"
              title="Offer to save new logins"
              subtitle="After you sign in somewhere new, ask whether to keep the login here."
              switchValue={settings.autofillOfferSave}
              onSwitchChange={(value) => void updateSettings({ autofillOfferSave: value })}
            />
          ) : null}
          {showOptions && isCardAutofillSupported() ? (
            <ListRow
              key="fill-cards"
              icon="card-outline"
              title="Fill payment cards"
              subtitle="Copies card numbers, expiry dates, names and security codes to autofill. Never PINs, notes or custom fields."
              subtitleLines={4}
              switchValue={!!settings.autofillCards}
              onSwitchChange={(value) => void handleCardsToggle(value)}
              loading={togglingCards}
            />
          ) : null}
          {showOptions ? (
            <ListRow
              key="copy-totp"
              icon="time-outline"
              title="Copy 2FA code after filling"
              subtitle="For logins with 2FA, copies the current code. It’s cleared automatically."
              switchValue={settings.autofillCopyTotp}
              onSwitchChange={(value) => void updateSettings({ autofillCopyTotp: value })}
            />
          ) : null}
          {showSwitchAway ? (
            <ListRow
              key="switch-away"
              icon="swap-horizontal-outline"
              iconColor={colors.textSoft}
              title={autofill.serviceSelected ? 'Use a different autofill service' : 'Choose autofill service'}
              subtitle={
                autofill.serviceSelected
                  ? 'Switch to Google Password Manager or another app'
                  : 'Pick Google Password Manager, Secret Vault or another app'
              }
              onPress={() => void chooseOtherAutofillService()}
            />
          ) : null}
        </Section>
      ) : null}
    </>
  );
};

export default AutofillSettings;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  progress: { ...textStyles.caption, color: colors.textMuted },
}));
