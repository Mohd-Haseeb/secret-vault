import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { Button } from '../ui';

type Props = {
  index: number;
  code: string;
  used: boolean;
  onCopy: (code: string) => void;
  onToggle: (index: number, used: boolean) => void;
  disabled?: boolean;
};

/**
 * One revealed recovery code: tap to copy, mark it once spent. "Used" is written out and the
 * code struck through, so it doesn't rest on colour.
 */
const RecoveryCodeRow: React.FC<Props> = ({ index, code, used, onCopy, onToggle, disabled }) => {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => onCopy(code)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={`Recovery code ${code}${used ? ', used' : ''}`}
        accessibilityHint="Copies to the clipboard"
        android_ripple={{ color: colors.ripple }}
        style={({ pressed }) => [styles.body, pressed && styles.pressed]}
      >
        <Text style={[styles.code, used && styles.usedCode]}>{code}</Text>
        {used ? <Text style={styles.usedLabel}>Used</Text> : null}
      </Pressable>
      <Button
        title={used ? 'Unmark' : 'Mark used'}
        variant="tertiary"
        onPress={() => onToggle(index, !used)}
        disabled={disabled}
        accessibilityLabel={`Mark recovery code ${index + 1} as ${used ? 'not used' : 'used'}`}
      />
    </View>
  );
};

export default React.memo(RecoveryCodeRow);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: layout.rowHeight, paddingRight: 4 },
  body: {
    flex: 1,
    minWidth: 0,
    minHeight: layout.rowHeight,
    justifyContent: 'center',
    paddingLeft: layout.gutter,
    paddingRight: 8,
    paddingVertical: 8,
    gap: 2,
  },
  pressed: { backgroundColor: colors.pressedOverlay },
  code: textStyles.mono,
  usedCode: { textDecorationLine: 'line-through', color: colors.textMuted },
  usedLabel: textStyles.footnote,
}));
