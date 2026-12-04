import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import FadeIn from '../components/app/FadeIn';
import GeneratorPanel, { GENERATOR_MODE_OPTIONS, PassphrasePanel } from '../components/app/GeneratorPanel';
import StrengthMeter from '../components/app/StrengthMeter';
import { Button, haptics, SegmentedControl, Section } from '../components/ui';
import { motion } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import {
  GeneratorMode,
  getCachedGeneratorOptions,
  getCachedPassphrasePrefs,
  loadGeneratorOptions,
  loadPassphrasePrefs,
  savePassphrasePrefs,
  sameGeneratorOptions,
  saveGeneratorOptions,
} from '../storage/generatorPrefs';
import { layout, radii } from '../theme';
import { makeStyles } from '../theming';
import { PasswordOptions } from '../types';
import {
  createEmptyDraft,
  generatePassword,
  getClipboardTimeoutLabel,
} from '../vault/vaultHelpers';
import { generatePassphrase, passphraseEntropyBits, PassphraseOptions } from '../vault/passphrase';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'PasswordGenerator'>;

/** Splits a password into runs so digits and symbols can be tinted for legibility. */
function segments(password: string): { text: string; kind: 'letter' | 'digit' | 'symbol' }[] {
  const out: { text: string; kind: 'letter' | 'digit' | 'symbol' }[] = [];
  for (const ch of password) {
    const kind = /[0-9]/.test(ch) ? 'digit' : /[a-zA-Z]/.test(ch) ? 'letter' : 'symbol';
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += ch;
    else out.push({ text: ch, kind });
  }
  return out;
}


const PasswordGeneratorScreen: React.FC<Props> = ({ navigation }) => {
  const styles = useStyles();
  // Last-used options (remembered between uses; no password is ever stored).
  const [options, setOptions] = useState<PasswordOptions>(getCachedGeneratorOptions);
  const [mode, setMode] = useState<GeneratorMode>(() => getCachedPassphrasePrefs().mode);
  const [phraseOptions, setPhraseOptions] = useState<PassphraseOptions>(() => getCachedPassphrasePrefs().passphrase);
  const make = useCallback(
    (m: GeneratorMode, pw: PasswordOptions, ph: PassphraseOptions) =>
      m === 'passphrase' ? generatePassphrase(ph) : generatePassword(pw),
    [],
  );
  const [password, setPassword] = useState(() => make(mode, options, phraseOptions));
  const clipboardTimeout = useVaultState((s) => s.settings.clipboardTimeout);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const { copyText } = useVaultActions();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // First use this session: the saved options arrive after the first render.
  const touchedRef = useRef(false);
  const initialOptions = useRef(options);
  const modeRef = useRef(mode);
  const phraseRef = useRef(phraseOptions);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  modeRef.current = mode;
  phraseRef.current = phraseOptions;
  useEffect(() => {
    let active = true;
    void loadGeneratorOptions().then((saved) => {
      if (!active || touchedRef.current || sameGeneratorOptions(saved, initialOptions.current)) return;
      setOptions(saved);
      setPassword(make(modeRef.current, saved, phraseRef.current));
    });
    void loadPassphrasePrefs().then((saved) => {
      if (!active || touchedRef.current) return;
      if (saved.mode === modeRef.current && JSON.stringify(saved.passphrase) === JSON.stringify(phraseRef.current)) return;
      setMode(saved.mode);
      setPhraseOptions(saved.passphrase);
      setPassword(make(saved.mode, initialOptions.current, saved.passphrase));
    });
    return () => {
      active = false;
    };
  }, [make]);

  // A generated value must not survive a lock: make a fresh one on unlock.
  const lastLockVersion = useRef(lockVersion);
  useEffect(() => {
    if (lastLockVersion.current === lockVersion) return;
    lastLockVersion.current = lockVersion;
    setPassword(make(modeRef.current, optionsRef.current, phraseRef.current));
    setCopied(false);
  }, [lockVersion, make]);

  const changeOptions = (next: PasswordOptions) => {
    touchedRef.current = true;
    void saveGeneratorOptions(next);
    setOptions(next);
    setPassword(make(mode, next, phraseOptions));
    setCopied(false);
  };
  const changePhraseOptions = (next: PassphraseOptions) => {
    touchedRef.current = true;
    void savePassphrasePrefs({ mode, passphrase: next });
    setPhraseOptions(next);
    setPassword(make(mode, options, next));
    setCopied(false);
  };
  const changeMode = (next: GeneratorMode) => {
    if (next === mode) return;
    touchedRef.current = true;
    void savePassphrasePrefs({ mode: next, passphrase: phraseOptions });
    setMode(next);
    setPassword(make(next, options, phraseOptions));
    setCopied(false);
  };
  const regenerate = useCallback(() => {
    haptics.light();
    setPassword(make(mode, options, phraseOptions));
    setCopied(false);
  }, [make, mode, options, phraseOptions]);

  const copy = async () => {
    // Same path as every copied secret (hidden preview, auto-clear on the
    // user's timeout); never a plain clipboard write.
    let ok = false;
    try {
      ok = await copyText(password, 'Password');
    } catch {
      ok = false;
    }
    if (!ok) {
      haptics.warning();
      return;
    }
    haptics.success();
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2500);
  };

  const saveAsLogin = () => {
    navigation.navigate('SecretEditor', { draft: { ...createEmptyDraft('login'), secret: password } });
  };

  const parts = useMemo(() => segments(password), [password]);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Section plain>
        <View style={styles.modeSwitch}>
          <SegmentedControl
            accessibilityLabel="Generator type"
            options={GENERATOR_MODE_OPTIONS}
            value={mode}
            onChange={changeMode}
          />
        </View>
        <View style={styles.passwordBox}>
          <FadeIn key={password} duration={motion.duration.short}>
          <Text style={styles.password} selectable accessibilityLabel={
              mode === 'passphrase' ? `Generated passphrase: ${password}` : `Generated password: ${password.split('').join(' ')}`
            }>
            {parts.map((part, index) => (
              <Text
                key={index}
                style={part.kind === 'digit' ? styles.digit : part.kind === 'symbol' ? styles.symbol : null}
              >
                {part.text}
              </Text>
            ))}
          </Text>
          </FadeIn>
        </View>
        {mode === 'passphrase' ? (
          <Text style={styles.entropy} accessibilityLiveRegion="polite">
            About {Math.round(passphraseEntropyBits(phraseOptions))} bits of entropy
          </Text>
        ) : (
          <StrengthMeter password={password} />
        )}
        <View style={styles.actions}>
          <Button
            title={copied ? 'Copied' : 'Copy'}
            icon={copied ? 'checkmark' : 'copy-outline'}
            onPress={() => void copy()}
            size="lg"
            style={styles.flex}
          />
          <Button
            title="Regenerate"
            icon="refresh"
            variant="secondary"
            onPress={regenerate}
            size="lg"
            accessibilityLabel={mode === 'passphrase' ? 'Generate a new passphrase' : 'Generate a new password'}
            style={styles.flex}
          />
        </View>
        <Text style={styles.hint} accessibilityLiveRegion="polite">
          {copied
            ? `Copied. The clipboard clears in ${getClipboardTimeoutLabel(clipboardTimeout)}.`
            : 'Generated on this device. Not saved anywhere until you save it as a login.'}
        </Text>
      </Section>

      <Section title="Options" plain>
        {mode === 'passphrase' ? (
          <PassphrasePanel options={phraseOptions} onChange={changePhraseOptions} />
        ) : (
          <GeneratorPanel options={options} onChange={changeOptions} />
        )}
      </Section>
      {mode === 'passphrase' ? (
        <Text style={styles.credit}>Words from the EFF large wordlist (CC BY 3.0 US, Electronic Frontier Foundation).</Text>
      ) : null}

      <Button title="Save as new login" icon="key-outline" variant="tertiary" onPress={saveAsLogin} />
    </ScrollView>
  );
};

export default PasswordGeneratorScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 48,
  },
  passwordBox: {
    backgroundColor: colors.codeBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.codeBorder,
    borderRadius: radii.sm,
    paddingHorizontal: 16,
    paddingVertical: 18,
    marginBottom: 16,
    minHeight: 96,
    justifyContent: 'center',
  },
  password: {
    ...textStyles.mono,
    fontSize: textStyles.title.fontSize,
    lineHeight: textStyles.title.lineHeight,
    textAlign: 'center',
  },
  digit: { color: colors.info },
  symbol: { color: colors.warning },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  flex: { flex: 1 },
  hint: { ...textStyles.footnote, marginTop: 12 },
  modeSwitch: { marginBottom: 16 },
  entropy: { ...textStyles.caption, color: colors.textMuted, textAlign: 'center' },
  credit: { ...textStyles.footnote, marginBottom: 16 },
}));
