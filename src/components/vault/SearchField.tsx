import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { MIN_TOUCH, radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';

type Props = {
  /** React 19: ref is a plain prop. */
  ref?: React.Ref<React.ComponentRef<typeof TextInput>>;
  value: string;
  onChangeText: (text: string) => void;
  /** "bar": Material 3 search bar (56 dp pill) used as the screen's top bar. */
  variant?: 'field' | 'bar';
  /** Icon buttons inside the bar, right side (e.g. generator, settings). */
  trailing?: React.ReactNode;
  /** Replaces the search glyph on the left (the vault's Passwords / 2FA codes switch). */
  leading?: React.ReactNode;
  placeholder?: string;
};

/** The vault search box: leading glyph, clear (x) button while there is text. */
function SearchField({
  ref,
  value,
  onChangeText,
  variant = 'field',
  trailing,
  leading,
  placeholder = 'Search vault',
}: Props) {
  const { colors } = useTheme();
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  const bar = variant === 'bar';
  return (
    <View style={[styles.box, bar && styles.bar, bar && !!leading && styles.barLeading, focused && styles.focused]}>
      {leading ?? <Ionicons name="search" size={20} color={focused ? colors.accent : colors.textFaint} />}
      <TextInput
        ref={ref}
        style={styles.input}
        placeholder={placeholder}
        placeholderTextColor={colors.placeholder}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        value={value}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        returnKeyType="search"
        clearButtonMode="never"
        accessibilityLabel="Search secrets"
      />
      {value.length > 0 ? (
        <Pressable
          onPress={() => onChangeText('')}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          style={styles.clear}
        >
          <Ionicons name="close-circle" size={20} color={colors.textMuted} />
        </Pressable>
      ) : null}
      {trailing && value.length === 0 ? <View style={styles.trailing}>{trailing}</View> : null}
    </View>
  );
}

export default SearchField;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 50,
    paddingLeft: 14,
    borderRadius: radii.sm,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  // The switch's pill sits 8 dp in from the bar's rounded end, like its top and bottom.
  barLeading: { paddingLeft: 8 },
  bar: {
    minHeight: 56,
    borderRadius: 28,
    paddingLeft: 18,
    paddingRight: 4,
    backgroundColor: colors.surfaceRaised,
    borderColor: 'transparent',
  },
  focused: { borderColor: colors.accent },
  trailing: { flexDirection: 'row', alignItems: 'center' },
  input: {
    // No lineHeight: it misaligns single-line TextInputs on Android.
    fontSize: textStyles.body.fontSize,
    color: textStyles.body.color,
    flex: 1,
    minWidth: 0,
    paddingVertical: 12,
  },
  clear: { width: MIN_TOUCH, height: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
}));
