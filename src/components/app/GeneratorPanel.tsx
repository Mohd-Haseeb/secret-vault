import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { MIN_TOUCH, radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { PASSWORD_LENGTH_MAX as MAX, PASSWORD_LENGTH_MIN as MIN } from '../../storage/generatorPrefs';
import { PasswordOptions } from '../../types';
import { haptics, ListRow, SegmentedControl } from '../ui';

const LENGTHS = [12, 16, 20, 24, 32];
const LENGTH_OPTIONS = LENGTHS.map((n) => ({ value: n, label: String(n), accessibilityLabel: `${n} characters` }));

const toggles: { key: 'uppercase' | 'lowercase' | 'numbers' | 'symbols'; label: string; sample: string }[] = [
  { key: 'uppercase', label: 'Uppercase', sample: 'A–Z' },
  { key: 'lowercase', label: 'Lowercase', sample: 'a–z' },
  { key: 'numbers', label: 'Numbers', sample: '0–9' },
  { key: 'symbols', label: 'Symbols', sample: '!@#…' },
];

type Props = { options: PasswordOptions; onChange: (next: PasswordOptions) => void };

const Stepper: React.FC<{ icon: 'remove' | 'add'; label: string; onPress: () => void; disabled: boolean }> = ({
  icon,
  label,
  onPress,
  disabled,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
  <Pressable
    onPress={() => {
      haptics.selection();
      onPress();
    }}
    disabled={disabled}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{ disabled }}
    style={({ pressed }) => [styles.stepper, pressed && styles.pressed, disabled && styles.disabled]}
  >
    <Ionicons name={icon} size={20} color={colors.text} />
  </Pressable>
  );
};

/**
 * Password generator options (length + character classes). Card-free, so it
 * fits inside any padded container (generator screen, editor).
 */
const GeneratorPanel: React.FC<Props> = ({ options, onChange }) => {
  const styles = useStyles();
  const setLength = (length: number) =>
    onChange({ ...options, length: Math.min(MAX, Math.max(MIN, length)) });
  const enabledCount = toggles.filter((t) => options[t.key]).length;

  return (
    <View style={styles.wrap}>
      <View style={styles.lengthHeader}>
        <Text style={styles.label}>Length</Text>
        <View style={styles.steppers}>
          <Stepper
            icon="remove"
            label="Decrease length"
            onPress={() => setLength(options.length - 1)}
            disabled={options.length <= MIN}
          />
          <Text
            style={styles.lengthValue}
            accessibilityLabel={`Length ${options.length} characters`}
            accessibilityLiveRegion="polite"
          >
            {options.length}
          </Text>
          <Stepper
            icon="add"
            label="Increase length"
            onPress={() => setLength(options.length + 1)}
            disabled={options.length >= MAX}
          />
        </View>
      </View>
      <SegmentedControl
        accessibilityLabel="Password length"
        options={LENGTH_OPTIONS}
        // A length set with the steppers (e.g. 13) matches no preset, so no
        // segment is selected (SegmentedControl hides its indicator then).
        value={options.length}
        onChange={setLength}
      />
      <View style={styles.toggles}>
        {toggles.map((t) => {
          // Keep at least one character class on.
          const locked = options[t.key] && enabledCount === 1;
          return (
            <ListRow
              key={t.key}
              title={t.label}
              value={t.sample}
              switchValue={options[t.key]}
              onSwitchChange={(v) => {
                if (locked && !v) return;
                onChange({ ...options, [t.key]: v });
              }}
              disabled={locked}
              accessibilityLabel={`${t.label}, ${t.sample}`}
              accessibilityHint={locked ? 'At least one kind of character is needed' : undefined}
              style={styles.toggleRow}
            />
          );
        })}
      </View>
    </View>
  );
};

export default GeneratorPanel;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  wrap: { gap: 12 },
  lengthHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { ...textStyles.body, fontWeight: '600' },
  steppers: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepper: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.outline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.4 },
  lengthValue: { ...textStyles.title, minWidth: 44, textAlign: 'center' },
  toggles: { marginTop: 4 },
  toggleRow: { paddingHorizontal: 0, minHeight: 52 },
}));
