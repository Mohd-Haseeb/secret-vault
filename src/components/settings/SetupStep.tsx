import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useRef } from 'react';
import { Text, View } from 'react-native';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { Button } from '../ui';
import { animateNextLayout } from '../ui/motion';
import FadeIn from '../app/FadeIn';

export type StepState = 'done' | 'todo' | 'unknown';

const INDICATOR = 28;

/**
 * Status glyph for a setup step: a filled check when done, a numbered ring
 * when not, a question mark when the app can't tell. Shape differs per state,
 * so it never relies on colour alone.
 */
const StepGlyph: React.FC<{ step: number; state: StepState }> = ({ step, state }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  if (state === 'done') {
    return (
      <View style={styles.indicatorBox} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Ionicons name="checkmark-circle" size={INDICATOR} color={colors.success} />
      </View>
    );
  }
  if (state === 'unknown') {
    return (
      <View style={styles.indicatorBox} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Ionicons name="help-circle" size={INDICATOR} color={colors.warning} />
      </View>
    );
  }
  return (
    <View style={styles.indicatorBox} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={styles.ring}>
        <Text style={styles.number} allowFontScaling={false}>
          {step}
        </Text>
      </View>
    </View>
  );
};

/** The glyph pops in when a step changes state (e.g. todo to done); not on first render. */
export const StepIndicator: React.FC<{ step: number; state: StepState }> = ({ step, state }) => {
  const prev = useRef(state);
  const changed = useRef(false);
  if (prev.current !== state) {
    changed.current = true;
    prev.current = state;
  }
  return (
    <FadeIn key={state} pop immediate={!changed.current}>
      <StepGlyph step={step} state={state} />
    </FadeIn>
  );
};

export function stepStateLabel(state: StepState): string {
  return state === 'done' ? 'done' : state === 'unknown' ? 'cannot be checked' : 'not done';
}

type Props = {
  step: number;
  total: number;
  state: StepState;
  title: string;
  subtitle?: string;
  /** Button under the text, shown while the step is not done. */
  actionLabel?: string;
  actionIcon?: React.ComponentProps<typeof Ionicons>['name'];
  onAction?: () => void;
  /** Lime button: the next thing the user should do. */
  primary?: boolean;
};

/** One row of a setup checklist: status, explanation and the action that completes it. */
const SetupStep: React.FC<Props> = ({
  step,
  total,
  state,
  title,
  subtitle,
  actionLabel,
  actionIcon,
  onAction,
  primary,
}) => {
  const styles = useStyles();
  // The action button leaves when a step completes: let the row resize smoothly.
  const prevState = useRef(state);
  if (prevState.current !== state) {
    prevState.current = state;
    animateNextLayout('expand');
  }
  return (
  <View style={styles.row}>
    <StepIndicator step={step} state={state} />
    <View style={styles.body}>
      <Text
        style={styles.title}
        accessibilityLabel={`Step ${step} of ${total}, ${stepStateLabel(state)}: ${title}`}
      >
        {title}
      </Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      {state !== 'done' && actionLabel && onAction ? (
        <Button
          title={actionLabel}
          icon={actionIcon}
          variant={primary ? 'primary' : 'secondary'}
          onPress={onAction}
          style={styles.action}
        />
      ) : null}
    </View>
  </View>
  );
};

export default SetupStep;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    minHeight: layout.rowHeight,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  indicatorBox: { width: 32, alignItems: 'center', justifyContent: 'center' },
  ring: {
    width: INDICATOR - 4,
    height: INDICATOR - 4,
    marginVertical: 2,
    borderRadius: INDICATOR / 2,
    borderWidth: 2,
    borderColor: colors.textFaint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  number: { ...textStyles.caption, color: colors.textSoft, fontWeight: '800' },
  body: { flex: 1, minWidth: 0, gap: 2, paddingTop: 3 },
  title: { ...textStyles.body, fontWeight: '600' },
  subtitle: textStyles.footnote,
  action: { alignSelf: 'flex-start', marginTop: 10 },
}));
