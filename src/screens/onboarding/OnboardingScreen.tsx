import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as LocalAuthentication from 'expo-local-authentication';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import FadeIn from '../../components/app/FadeIn';
import IconButton from '../../components/IconButton';
import StrengthMeter from '../../components/app/StrengthMeter';
import { useBackupPasswordForm } from '../../components/app/useBackupPasswordForm';
import { Button, Callout, haptics, ListRow, Section, TextField } from '../../components/ui';
import { animateNextLayout, dur, motion, useReducedMotion } from '../../components/ui/motion';
import { RootStackParamList } from '../../navigation/types';
import {
  completeOnboarding,
  isOnboardingCompleted,
  onboardingSteps,
  OnboardingStepId,
} from '../../onboarding/logic';
import { AUTO_BACKUP_ENABLED_FOR_NEW_USERS } from '../../storage/settingsStorage';
import { setUiNumber } from '../../storage/uiPrefs';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { autoBackupSummary } from '../../vault/autoBackupText';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import { MIN_BACKUP_PASSWORD_LENGTH } from '../../backup/constants';

type Props = NativeStackScreenProps<RootStackParamList, 'Onboarding'>;
type IconName = React.ComponentProps<typeof Ionicons>['name'];

/** "Not now" on the backup step hides the vault list's backup nudge this long (same as dismissing it). */
const BACKUP_NUDGE_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

/** Device has a screen lock or biometrics. Re-checks whenever the app returns to the foreground. */
function useScreenLock(): boolean | null {
  const [has, setHas] = useState<boolean | null>(null);
  const check = useCallback(async () => {
    try {
      const level = await LocalAuthentication.getEnrolledLevelAsync();
      setHas(level !== LocalAuthentication.SecurityLevel.NONE);
    } catch {
      setHas(false);
    }
  }, []);
  useEffect(() => {
    void check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => sub.remove();
  }, [check]);
  return has;
}

const Hero: React.FC<{ icon: IconName; title: string; body: string; tint?: string }> = ({
  icon,
  title,
  body,
  tint: tintProp,
}) => {
  const { colors, textStyles } = useTheme();
  const styles = useStyles();
  const tint = tintProp ?? colors.accent;
  // Each step mounts its own hero: say the new step's title so screen reader users know the page changed.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(title);
  }, [title]);
  return (
    <View style={styles.hero}>
      <View style={[styles.iconRing, { borderColor: tint }]}>
        <Ionicons name={icon} size={38} color={tint} />
      </View>
      <Text style={[textStyles.title, styles.center]} accessibilityRole="header">
        {title}
      </Text>
      <Text style={[textStyles.body, styles.center, styles.muted]}>{body}</Text>
    </View>
  );
};

/** state: 0 upcoming, 1 done, 2 active. The active dot widens into a pill. */
const Dot: React.FC<{ state: 0 | 1 | 2 }> = ({ state }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const reduced = useReducedMotion();
  const value = useRef(new Animated.Value(state)).current;
  useEffect(() => {
    Animated.timing(value, {
      toValue: state,
      duration: dur(motion.duration.medium, reduced),
      easing: motion.easing.standard,
      useNativeDriver: false, // width and colour cannot use the native driver
    }).start();
  }, [state, reduced, value]);
  return (
    <Animated.View
      style={[
        styles.dot,
        {
          width: value.interpolate({ inputRange: [0, 1, 2], outputRange: [8, 8, 22] }),
          backgroundColor: value.interpolate({
            inputRange: [0, 1, 2],
            outputRange: [colors.border, colors.textFaint, colors.accent],
          }),
        },
      ]}
    />
  );
};

/**
 * Slides and fades the incoming step in from the side it is coming from
 * (forward: from the right, back: from the left). Not on the first step.
 */
const StepTransition: React.FC<{ stepKey: string; direction: 1 | -1; animate: boolean; children: React.ReactNode }> = ({
  stepKey,
  direction,
  animate,
  children,
}) => {
  const styles = useStyles();
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(1)).current;
  const lastKey = useRef(stepKey);
  if (lastKey.current !== stepKey) {
    lastKey.current = stepKey;
    progress.setValue(reduced || !animate ? 1 : 0);
  }
  useEffect(() => {
    if (reduced || !animate) return;
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: motion.duration.long,
      easing: motion.easing.decelerate,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [stepKey, reduced, animate, progress]);
  return (
    <Animated.View
      style={[
        styles.flex,
        {
          opacity: progress,
          transform: [
            {
              translateX: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [direction * motion.offset * 2, 0],
              }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
};

const StepIndicator: React.FC<{ index: number; total: number }> = ({ index, total }) => {
  const styles = useStyles();
  return (
    <View
      style={styles.indicator}
      accessible
      accessibilityLabel={`Step ${index + 1} of ${total}`}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 1, max: total, now: index + 1 }}
    >
      {Array.from({ length: total }, (_, i) => (
        <Dot key={i} state={i === index ? 2 : i < index ? 1 : 0} />
      ))}
    </View>
  );
};

const OnboardingScreen: React.FC<Props> = ({ navigation }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const autofillSupported = useVaultState((s) => s.autofill.supported);
  const steps = useMemo(() => onboardingSteps({ autofillSupported }), [autofillSupported]);
  const [index, setIndex] = useState(0);
  const [backupDeclined, setBackupDeclined] = useState(false);
  const step: OnboardingStepId = steps[Math.min(index, steps.length - 1)];
  const prevIndex = useRef(index);
  const direction: 1 | -1 = index >= prevIndex.current ? 1 : -1;
  useEffect(() => {
    prevIndex.current = index;
  }, [index]);

  const next = useCallback(() => {
    haptics.selection();
    setIndex((i) => Math.min(i + 1, steps.length - 1));
  }, [steps.length]);

  /**
   * Rerun from Settings → "Show welcome again" (already completed): the top button
   * closes. First run: it skips (marks onboarding complete). null until read.
   */
  const [rerun, setRerun] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void isOnboardingCompleted().then((value) => {
      if (!cancelled) setRerun(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Android back goes to the previous step. Only while focused, so Back still closes
  // Import or Settings when they are opened on top. On the first step a rerun closes
  // the flow (default handling); a first run stays (the Skip button is the way out).
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (index === 0) return !(rerun && navigation.canGoBack());
        setIndex((i) => Math.max(0, i - 1));
        return true;
      });
      return () => sub.remove();
    }, [index, rerun, navigation]),
  );

  // Finish and Skip share one in-flight guard so a double tap resets navigation once.
  const leaving = useRef(false);
  const finish = useCallback(async () => {
    if (leaving.current) return;
    leaving.current = true;
    haptics.success();
    try {
      await completeOnboarding();
    } finally {
      navigation.reset({ index: 0, routes: [{ name: 'VaultList' }] });
    }
  }, [navigation]);

  const skip = useCallback(async () => {
    if (leaving.current) return;
    leaving.current = true;
    haptics.selection();
    try {
      await completeOnboarding();
    } finally {
      navigation.reset({ index: 0, routes: [{ name: 'VaultList' }] });
    }
  }, [navigation]);

  const close = useCallback(() => {
    haptics.selection();
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.reset({ index: 0, routes: [{ name: 'VaultList' }] });
  }, [navigation]);

  let content: React.ReactNode;
  switch (step) {
    case 'welcome':
      content = (
        <Layout
          footer={<Button title="Get started" onPress={next} size="lg" fullWidth />}
        >
          <Hero
            icon="shield-checkmark"
            title="Welcome to Secret Vault"
            body="Keep your passwords and private notes on your phone, and nowhere else. No account, no cloud, no tracking."
          />
        </Layout>
      );
      break;
    case 'protection':
      content = (
        <Layout footer={<Button title="Continue" onPress={next} size="lg" fullWidth />}>
          <Hero
            icon="lock-closed"
            title="How your data is protected"
            body="Everything is encrypted on this phone."
          />
          <Section>
            <ListRow icon="phone-portrait-outline" title="Stays on this device" subtitle="Nothing leaves it unless you export or back up yourself." subtitleLines={3} />
            <ListRow icon="finger-print-outline" title="Your phone’s lock protects it" subtitle="Your fingerprint, face or screen lock opens the vault." subtitleLines={3} />
            <ListRow icon="cloud-offline-outline" title="No internet needed" subtitle="Secret Vault never sends your secrets anywhere." subtitleLines={3} />
          </Section>
        </Layout>
      );
      break;
    case 'screenLock':
      content = <ScreenLockStep next={next} />;
      break;
    case 'import':
      content = (
        <ImportStep
          next={next}
          onStartFresh={next}
          navigate={() => navigation.navigate('Import')}
          onMove={() => navigation.navigate('MovePhone', { role: 'new' })}
        />
      );
      break;
    case 'backup':
      content = (
        <BackupStep
          next={next}
          onDecline={() => {
            setBackupDeclined(true);
            // "We'll remind you later": the vault list's backup nudge waits a while.
            void setUiNumber('backupNudgeSnoozedUntil', Date.now() + BACKUP_NUDGE_SNOOZE_MS);
            next();
          }}
        />
      );
      break;
    case 'autofill':
      content = <AutofillStep next={next} openSettings={() => navigation.navigate('Settings')} />;
      break;
    default:
      content = <DoneStep backupDeclined={backupDeclined} onFinish={() => void finish()} />;
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 8 }]}>
      <View style={styles.topRow}>
        <View style={styles.topSide} />
        <StepIndicator index={index} total={steps.length} />
        <View style={[styles.topSide, styles.topSideEnd]}>
          {step === 'done' || rerun === null ? null : rerun ? (
            <IconButton name="close" label="Close welcome" onPress={close} color={colors.textSoft} />
          ) : (
            <Button
              title="Skip"
              variant="tertiary"
              onPress={() => void skip()}
              accessibilityLabel="Skip setup"
              accessibilityHint="You can change these later in Settings"
            />
          )}
        </View>
      </View>
      <StepTransition stepKey={step} direction={direction} animate={index > 0 || prevIndex.current > 0}>
        {content}
      </StepTransition>
    </View>
  );
};

export default OnboardingScreen;

/** Scrolling body plus a footer pinned at the bottom (thumb zone). */
const Layout: React.FC<{ children: React.ReactNode; footer: React.ReactNode }> = ({
  children,
  footer,
}) => {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  // Android is edge-to-edge, so the window no longer resizes for the keyboard: pad
  // instead, keeping the backup form's confirm field and the pinned button visible.
  // No header on this route, so no offset.
  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      >
        {children}
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
        {footer}
      </View>
    </KeyboardAvoidingView>
  );
};

const ScreenLockStep: React.FC<{ next: () => void }> = ({ next }) => {
  const { colors } = useTheme();
  const has = useScreenLock();
  const { noteLeavingApp } = useVaultActions();
  const openSecurity = () => {
    noteLeavingApp();
    if (Platform.OS === 'android') {
      Linking.sendIntent('android.settings.SECURITY_SETTINGS').catch(() => Linking.openSettings());
    } else {
      void Linking.openSettings();
    }
  };
  return (
    <Layout
      footer={
        has === false ? (
          <>
            <Button
              title={Platform.OS === 'ios' ? 'Open Settings' : 'Open security settings'}
              icon="settings-outline"
              onPress={openSecurity}
              size="lg"
              fullWidth
            />
            <Button title="Continue without a lock" variant="tertiary" onPress={next} fullWidth />
          </>
        ) : (
          <Button title="Continue" onPress={next} size="lg" fullWidth disabled={has === null} />
        )
      }
    >
      <Hero
        icon={has === false ? 'warning' : 'phone-portrait'}
        tint={has === false ? colors.warning : colors.accent}
        title="Check your screen lock"
        body="Secret Vault uses your phone’s screen lock or biometrics to keep the vault closed."
      />
      {has === false ? (
        <Callout
          tone="warning"
          title="No screen lock found"
          body={
            Platform.OS === 'ios'
              ? 'Without one, the vault can’t be locked. Set a passcode and Face ID or Touch ID in your phone’s settings, then come back.'
              : 'Without one, the vault can’t be locked, and autofill and passkeys won’t work. Set a PIN, pattern, fingerprint or face unlock in your phone’s settings, then come back.'
          }
        />
      ) : has ? (
        <Callout
          tone="success"
          title="Screen lock is on"
          body="Your vault will lock when you leave the app."
        />
      ) : null}
    </Layout>
  );
};

const ImportStep: React.FC<{
  next: () => void;
  onStartFresh: () => void;
  navigate: () => void;
  onMove: () => void;
}> = ({ next, onStartFresh, navigate, onMove }) => {
  const count = useVaultState((s) => s.entries.length);
  const imported = count > 0;
  return (
    <Layout
      footer={
        imported ? (
          <Button title="Continue" onPress={next} size="lg" fullWidth />
        ) : (
          <>
            <Button title="Import from another app" icon="download-outline" onPress={navigate} size="lg" fullWidth />
            <Button
              title="I’m moving from another phone"
              icon="phone-portrait-outline"
              variant="secondary"
              onPress={onMove}
              fullWidth
            />
            <Button title="Start fresh" variant="tertiary" onPress={onStartFresh} fullWidth />
          </>
        )
      }
    >
      <Hero
        icon="swap-horizontal"
        title="Bring your passwords"
        body="Already use Chrome, Apple Passwords, Bitwarden, 1Password or another app? Import an export file. You can also do this later in Settings."
      />
      {imported ? (
        <FadeIn rise>
          <Callout tone="success" title={`${count} ${count === 1 ? 'entry' : 'entries'} in your vault`} />
        </FadeIn>
      ) : null}
    </Layout>
  );
};

const BackupStep: React.FC<{ next: () => void; onDecline: () => void }> = ({ next, onDecline }) => {
  const { textStyles } = useTheme();
  const styles = useStyles();
  const status = useVaultState((s) => s.autoBackup);
  const { chooseAutoBackupFolder, setAutoBackupPassword, runAutoBackupNow } = useVaultActions();
  const confirmRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [show, setShow] = useState(AUTO_BACKUP_ENABLED_FOR_NEW_USERS);
  // Typed backup passwords don't survive a lock; the hook clears them.
  const { pw, confirm, setPw, setConfirm, clear, onPwBlur, pwError, confirmError, valid } =
    useBackupPasswordForm();
  const [busy, setBusy] = useState(false);

  const done = status.enabled && status.configured;
  const canSubmit = valid && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      if (!status.hasFolder && !(await chooseAutoBackupFolder())) return;
      if (!(await setAutoBackupPassword(pw))) {
        haptics.warning();
        return;
      }
      clear();
      if (await runAutoBackupNow()) haptics.success();
      else haptics.warning();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Layout
      footer={
        done ? (
          <Button title="Continue" onPress={next} size="lg" fullWidth />
        ) : show ? (
          <>
            <Button
              title={busy ? 'Setting up…' : status.hasFolder ? 'Turn on backups' : 'Choose folder and turn on'}
              icon="lock-closed-outline"
              onPress={() => void submit()}
              disabled={!canSubmit}
              loading={busy}
              size="lg"
              fullWidth
            />
            <Button title="Not now" variant="tertiary" onPress={onDecline} disabled={busy} fullWidth />
          </>
        ) : (
          <>
            <Button
              title="Set up backups"
              onPress={() => {
                animateNextLayout('expand');
                setShow(true);
              }}
              size="lg"
              fullWidth
            />
            <Button title="Not now" variant="tertiary" onPress={onDecline} fullWidth />
          </>
        )
      }
    >
      <Hero
        icon="save"
        title="Automatic backups"
        body="If you lose or reset this phone, a backup is the only way to get your secrets back."
      />
      {done ? (
        <FadeIn rise>
          <Callout tone="success" title="Backups are on" body={autoBackupSummary(status)} />
        </FadeIn>
      ) : (
        <>
          <Section footer="Secret Vault itself never uses the internet. If you pick a cloud folder, that app does the syncing.">
            <ListRow icon="folder-open-outline" title="A folder you pick" subtitle="On this phone or in a cloud storage app you choose." subtitleLines={3} />
            <ListRow icon="documents-outline" title="Newest 5 are kept" subtitle="Older backups are replaced automatically." subtitleLines={3} />
            <ListRow icon="lock-closed-outline" title="Encrypted with your backup password" subtitle="Anyone with a backup file and this password can read it." subtitleLines={3} />
          </Section>
          {show ? (
            <View style={styles.form}>
              <Callout
                tone="warning"
                title="Secret Vault can’t recover this password"
                body="If you forget it, your backups can’t be opened. Write it down somewhere safe."
              />
              <TextField
                label="Backup password"
                value={pw}
                onChangeText={setPw}
                onBlur={onPwBlur}
                secureToggle
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                textContentType="none"
                importantForAutofill="no"
                editable={!busy}
                returnKeyType="next"
                onSubmitEditing={() => confirmRef.current?.focus()}
                error={pwError}
                helper={`At least ${MIN_BACKUP_PASSWORD_LENGTH} characters. A long passphrase is easiest to remember.`}
              />
              <StrengthMeter password={pw} />
              <TextField
                ref={confirmRef}
                label="Confirm password"
                value={confirm}
                onChangeText={setConfirm}
                secureToggle
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                textContentType="none"
                importantForAutofill="no"
                editable={!busy}
                returnKeyType="done"
                onSubmitEditing={() => void submit()}
                error={confirmError}
              />
              <Text style={[textStyles.footnote, styles.center]}>
                You’ll confirm with your fingerprint, face or screen lock once.
              </Text>
            </View>
          ) : null}
        </>
      )}
    </Layout>
  );
};

const AutofillStep: React.FC<{ next: () => void; openSettings: () => void }> = ({
  next,
  openSettings,
}) => {
  const selected = useVaultState((s) => s.autofill.serviceSelected);
  return (
    <Layout
      footer={
        selected ? (
          <Button title="Continue" onPress={next} size="lg" fullWidth />
        ) : (
          <>
            <Button title="Set up autofill" icon="key-outline" onPress={openSettings} size="lg" fullWidth />
            <Button title="Later" variant="tertiary" onPress={next} fullWidth />
          </>
        )
      }
    >
      <Hero
        icon="flash"
        title="Autofill and passkeys"
        body="Sign in to apps and websites without typing. Each fill asks for your fingerprint, face or screen lock first. It’s optional and you can change it any time in Settings."
      />
      {selected ? (
        <FadeIn rise>
          <Callout tone="success" title="Autofill is selected" />
        </FadeIn>
      ) : null}
    </Layout>
  );
};

const DoneStep: React.FC<{ backupDeclined: boolean; onFinish: () => void }> = ({
  backupDeclined,
  onFinish,
}) => {
  const { colors } = useTheme();
  const backup = useVaultState((s) => s.autoBackup);
  const autofill = useVaultState((s) => s.autofill);
  const count = useVaultState((s) => s.entries.length);
  const backupOn = backup.enabled && backup.configured;
  return (
    <Layout footer={<Button title="Open my vault" onPress={onFinish} size="lg" fullWidth />}>
      <Hero icon="checkmark-circle" title="You’re all set" body="Here’s how your vault is set up." />
      <Section>
        <ListRow
          icon={backupOn ? 'shield-checkmark-outline' : 'cloud-offline-outline'}
          iconColor={backupOn ? colors.success : colors.warning}
          title="Automatic backups"
          subtitle={
            backupOn
              ? autoBackupSummary(backup)
              : backupDeclined
                ? 'Off. We’ll remind you later; you can turn them on in Backup & restore.'
                : 'Off'
          }
          subtitleLines={3}
        />
        {autofill.supported ? (
          <ListRow
            icon="flash-outline"
            iconColor={autofill.serviceSelected ? colors.success : colors.textMuted}
            title="Autofill"
            subtitle={autofill.serviceSelected ? 'On' : 'Off. Turn it on in Settings.'}
          />
        ) : null}
        <ListRow
          icon="albums-outline"
          title="Vault"
          subtitle={count === 0 ? 'Empty. Add your first entry.' : `${count} ${count === 1 ? 'entry' : 'entries'}`}
        />
      </Section>
    </Layout>
  );
};

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: 16,
    paddingBottom: 24,
    gap: layout.sectionGap,
  },
  footer: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: 8,
    gap: 4,
  },
  hero: { alignItems: 'center', gap: 12, paddingTop: 16 },
  iconRing: {
    width: 84,
    height: 84,
    borderRadius: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    backgroundColor: colors.accentTintSubtle,
  },
  center: { textAlign: 'center' },
  muted: { color: colors.textMuted },
  form: { gap: 14 },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter - 8,
    minHeight: 48,
  },
  topSide: { flex: 1, flexDirection: 'row' },
  topSideEnd: { justifyContent: 'flex-end' },
  indicator: { flexDirection: 'row', justifyContent: 'center', gap: 6, paddingVertical: 8 },
  dot: { height: 8, borderRadius: 4 },
}));
