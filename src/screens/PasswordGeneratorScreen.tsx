import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as Clipboard from 'expo-clipboard';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { copySensitiveText } from '../../modules/vault-autofill';
import FadeIn from '../components/app/FadeIn';
import GeneratorPanel from '../components/app/GeneratorPanel';
import StrengthMeter from '../components/app/StrengthMeter';
import { Button, haptics, Section } from '../components/ui';
import { motion } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import {
  getCachedGeneratorOptions,
  loadGeneratorOptions,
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
  getClipboardTimeoutMs,
} from '../vault/vaultHelpers';
import { useVaultState } from '../vault/VaultProvider';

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
  const [password, setPassword] = useState(() => generatePassword(options));
  const clipboardTimeout = useVaultState((s) => s.settings.clipboardTimeout);
  const [copied, setCopied] = useState(false);
  const [copiedSensitive, setCopiedSensitive] = useState(false);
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
  useEffect(() => {
    let active = true;
    void loadGeneratorOptions().then((saved) => {
      if (!active || touchedRef.current || sameGeneratorOptions(saved, initialOptions.current)) return;
      setOptions(saved);
      setPassword(generatePassword(saved));
    });
    return () => {
      active = false;
    };
  }, []);

  const changeOptions = (next: PasswordOptions) => {
    touchedRef.current = true;
    void saveGeneratorOptions(next);
    setOptions(next);
    setPassword(generatePassword(next));
    setCopied(false);
  };
  const regenerate = useCallback(() => {
    haptics.light();
    setPassword(generatePassword(options));
    setCopied(false);
  }, [options]);

  const copy = async () => {
    // Same protection as copied secrets: hidden from the clipboard preview and
    // cleared after the user's clipboard timeout (native on Android/iOS).
    const clearMs = getClipboardTimeoutMs(clipboardTimeout);
    let didCopySensitive: boolean;
    try {
      didCopySensitive = await copySensitiveText(password, clearMs);
      if (!didCopySensitive) {
        await Clipboard.setStringAsync(password);
      }
    } catch {
      // Nothing was copied: no "Copied" state, just a warning buzz.
      haptics.warning();
      return;
    }
    haptics.success();
    setCopiedSensitive(didCopySensitive);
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
        <View style={styles.passwordBox}>
          <FadeIn key={password} duration={motion.duration.short}>
          <Text style={styles.password} selectable accessibilityLabel={`Generated password: ${password.split('').join(' ')}`}>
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
        <StrengthMeter password={password} />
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
            accessibilityLabel="Generate a new password"
            style={styles.flex}
          />
        </View>
        <Text style={styles.hint} accessibilityLiveRegion="polite">
          {copied
            ? copiedSensitive
              ? `Copied. The clipboard clears in ${getClipboardTimeoutLabel(clipboardTimeout)}.`
              : 'Copied to the clipboard. It is not cleared automatically; paste it, then copy something else.'
            : 'Generated on this device. Not saved anywhere until you save it as a login.'}
        </Text>
      </Section>

      <Section title="Options" plain>
        <GeneratorPanel options={options} onChange={changeOptions} />
      </Section>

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
}));
