import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useState } from 'react';
import {
  Pressable,
  StyleProp,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { monoFont, radii, touchHitSlop } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { useVaultState } from '../../vault/VaultProvider';

type Props = Omit<TextInputProps, 'ref'> & {
  /** React 19: ref is a plain prop. */
  ref?: React.Ref<React.ComponentRef<typeof TextInput>>;
  label?: string;
  /** Shown in red under the field; also marks the field invalid. */
  error?: string | null;
  /** Grey help text under the field (hidden while an error shows). */
  helper?: string;
  /** Masks the value and shows an eye toggle. */
  secureToggle?: boolean;
  /** Monospace value (passwords, keys, codes). */
  mono?: boolean;
  /** Extra controls inside the field, right side (e.g. a generate button). */
  trailing?: React.ReactNode;
  containerStyle?: StyleProp<ViewStyle>;
};

/** Labelled text input with error/helper text and an optional reveal toggle. */
function TextField({
    ref,
    label,
    error,
    helper,
    secureToggle,
    mono,
    trailing,
    containerStyle,
    style,
    multiline,
    onFocus,
    onBlur,
    ...input
}: Props) {
  const { colors } = useTheme();
  const styles = useStyles();
  const [hidden, setHidden] = useState(true);
  const lockVersion = useVaultState((s) => s.lockVersion);
  // A revealed value must not survive a lock.
  useEffect(() => setHidden(true), [lockVersion]);
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.container, containerStyle]}>
      {label ? (
        <Text style={styles.label} nativeID={input.nativeID ? `${input.nativeID}-label` : undefined}>
          {label}
        </Text>
      ) : null}
      <View
        style={[
          styles.field,
          multiline && styles.fieldMultiline,
          focused && styles.focused,
          !!error && styles.invalid,
        ]}
      >
        <TextInput
          ref={ref}
          placeholderTextColor={colors.placeholder}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          accessibilityLabel={input.accessibilityLabel ?? label}
          multiline={multiline}
          secureTextEntry={secureToggle ? hidden : input.secureTextEntry}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          style={[
            styles.input,
            mono && styles.mono,
            multiline && styles.inputMultiline,
            style,
          ]}
          {...input}
        />
        {secureToggle ? (
          <Pressable
            onPress={() => setHidden((v) => !v)}
            hitSlop={touchHitSlop}
            accessibilityRole="button"
            accessibilityLabel={hidden ? `Show ${label ?? 'value'}` : `Hide ${label ?? 'value'}`}
            style={styles.adornment}
          >
            <Ionicons name={hidden ? 'eye-outline' : 'eye-off-outline'} size={22} color={colors.textMuted} />
          </Pressable>
        ) : null}
        {trailing}
      </View>
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : helper ? (
        <Text style={styles.helper}>{helper}</Text>
      ) : null}
    </View>
  );
}

export default TextField;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  container: { gap: 6 },
  label: { ...textStyles.footnote, fontWeight: '600', color: colors.textSoft, paddingHorizontal: 4 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    borderRadius: radii.sm,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.outline,
    paddingLeft: 14,
    paddingRight: 6,
  },
  fieldMultiline: { alignItems: 'flex-start', paddingTop: 4 },
  focused: { borderColor: colors.accent },
  invalid: { borderColor: colors.error },
  input: {
    flex: 1,
    minWidth: 0,
    color: colors.text,
    fontSize: textStyles.body.fontSize,
    paddingVertical: 12,
    paddingRight: 8,
  },
  mono: { fontFamily: monoFont, fontSize: textStyles.body.fontSize },
  inputMultiline: { minHeight: 110, textAlignVertical: 'top' },
  adornment: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  error: { ...textStyles.footnote, color: colors.error, paddingHorizontal: 4 },
  helper: { ...textStyles.footnote, paddingHorizontal: 4 },
}));
