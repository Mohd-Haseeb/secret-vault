import React, { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import IconButton from '../IconButton';
import FadeIn from '../app/FadeIn';
import { motion, useReducedMotion } from '../ui/motion';

const MASK = '••••••••••••';

type Props = {
  label: string;
  value?: string;
  /** Show bullets instead of the value. */
  masked?: boolean;
  /** Value is a revealed secret (shown in mono). */
  revealed?: boolean;
  /** Monospace value even when not a revealed secret (keys, codes). */
  mono?: boolean;
  multiline?: boolean;
  /** Tapping the row (or the copy button) copies the field. */
  onCopy?: () => void | Promise<boolean | void>;
  copyLabel?: string;
  /** Overrides the row tap (e.g. "Show code" before a 2FA code is revealed). */
  onPress?: () => void;
  /** Spoken label for the row body (defaults to "<label>, <value>"). */
  pressLabel?: string;
  /** Spoken hint when `onPress` is set (the copy hint is used otherwise). */
  pressHint?: string;
  onToggleReveal?: () => void;
  disabled?: boolean;
  /** Replaces the value text (e.g. a TOTP view). */
  children?: React.ReactNode;
  /** Extra controls after the reveal/copy buttons. */
  trailing?: React.ReactNode;
};

/**
 * One field of an entry inside a `Section`: small label above the value; the
 * row body copies on tap; reveal and copy icon buttons on the right. The body
 * and the buttons are siblings so screen readers can reach each of them.
 */
const FieldRow: React.FC<Props> = ({
  label,
  value,
  masked,
  revealed,
  mono,
  multiline,
  onCopy,
  copyLabel,
  onPress,
  pressLabel,
  pressHint,
  onToggleReveal,
  disabled,
  children,
  trailing,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const reduced = useReducedMotion();
  // Reveal/hide cross-fades: the revealed text is only ever mounted while shown
  // (the mask replaces it, never an invisible copy), and it fades in on reveal.
  const prevMasked = useRef(masked);
  const swapped = useRef(false);
  if (prevMasked.current !== masked) {
    swapped.current = true;
    prevMasked.current = masked;
  }

  // Copy icon turns into a check for a moment once the copy succeeded.
  const [didCopy, setDidCopy] = useState(false);
  const pop = useRef(new Animated.Value(1)).current;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const flashCopied = () => {
    setDidCopy(true);
    if (!reduced) {
      pop.setValue(0.6);
      Animated.spring(pop, { toValue: 1, useNativeDriver: true, ...motion.spring }).start();
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setDidCopy(false), 1300);
  };
  const handleCopy = onCopy
    ? () => {
        const result: unknown = onCopy();
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          void (result as Promise<unknown>).then((ok) => {
            if (ok === true) flashCopied();
          });
        }
      }
    : undefined;

  const action = onPress ?? handleCopy;
  const spokenValue = masked ? 'hidden' : value ?? '';
  const body = (
    <>
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      {children ?? (
        <FadeIn key={masked ? 'masked' : 'shown'} immediate={!swapped.current} duration={motion.duration.short}>
        <Text
          style={[
            styles.value,
            masked && styles.masked,
            ((revealed && !multiline) || mono) && !masked && styles.mono,
          ]}
          selectable={!masked && !action}
          numberOfLines={masked ? 1 : multiline ? undefined : 3}
        >
          {masked ? MASK : value}
        </Text>
        </FadeIn>
      )}
    </>
  );

  return (
    <View style={styles.row}>
      {action ? (
        <Pressable
          onPress={action}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={pressLabel ?? (onPress ? label : `${label}, ${spokenValue}`)}
          accessibilityHint={onPress ? pressHint : 'Copies to the clipboard'}
          accessibilityState={{ disabled: !!disabled }}
          android_ripple={{ color: colors.ripple }}
          style={({ pressed }) => [styles.body, pressed && styles.pressed]}
        >
          {body}
        </Pressable>
      ) : (
        <View style={styles.body} accessible={!children} accessibilityLabel={`${label}, ${spokenValue}`}>
          {body}
        </View>
      )}
      {onToggleReveal || onCopy || trailing ? (
        <View style={styles.actions}>
          {onToggleReveal ? (
            <IconButton
              name={revealed ? 'eye-off-outline' : 'eye-outline'}
              label={revealed ? `Hide ${label}` : `Reveal ${label}`}
              onPress={onToggleReveal}
              disabled={disabled}
            />
          ) : null}
          {onCopy ? (
            <Animated.View style={{ transform: [{ scale: pop }] }}>
              <IconButton
                name={didCopy ? 'checkmark' : 'copy-outline'}
                label={copyLabel ?? `Copy ${label.toLowerCase()}`}
                onPress={handleCopy ?? onCopy}
                disabled={disabled}
                color={didCopy ? colors.success : undefined}
              />
            </Animated.View>
          ) : null}
          {trailing}
        </View>
      ) : null}
    </View>
  );
};

export default React.memo(FieldRow);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  row: { flexDirection: 'row', alignItems: 'stretch', minHeight: layout.rowHeight + 8 },
  body: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
    gap: 2,
    paddingLeft: layout.gutter,
    paddingRight: 8,
    paddingVertical: 10,
  },
  pressed: { backgroundColor: colors.pressedOverlay },
  actions: { flexDirection: 'row', alignItems: 'center', paddingRight: 4 },
  label: { ...textStyles.footnote, fontWeight: '600' },
  value: textStyles.body,
  masked: { ...textStyles.body, letterSpacing: 2, color: colors.textMuted },
  mono: { ...textStyles.mono },
}));
