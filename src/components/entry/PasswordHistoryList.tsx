import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { layout } from '../../theme';
import { makeStyles } from '../../theming';
import { PasswordHistoryItem } from '../../types';
import { formatAbsoluteDate, formatRelativeTime } from '../../vault/vaultHelpers';
import IconButton from '../IconButton';

type RowProps = {
  item: PasswordHistoryItem;
  index: number;
  onCopy: (index: number) => void;
};

/**
 * One previous password. Masked until its own eye is tapped; the revealed state
 * lives only in this row and is lost on unmount. Render each row as a direct
 * child of a `Section` so it becomes its own tile (no separators, DESIGN.md).
 */
export const PasswordHistoryRow: React.FC<RowProps> = React.memo(({ item, index, onCopy }) => {
  const styles = useStyles();
  const [visible, setVisible] = useState(false);
  const when = formatRelativeTime(item.replacedAt);
  const absolute = formatAbsoluteDate(item.replacedAt);
  return (
    <View style={styles.row}>
      <View
        style={styles.body}
        accessible
        accessibilityLabel={`Old password ${visible ? item.value : 'hidden'}, replaced ${when}`}
      >
        <Text
          style={visible ? styles.revealed : styles.masked}
          selectable={visible}
          numberOfLines={visible ? 3 : 1}
        >
          {visible ? item.value : '••••••••••••'}
        </Text>
        <Text style={styles.meta}>
          Replaced {when}
          {absolute ? ` · ${absolute}` : ''}
        </Text>
      </View>
      <IconButton
        name={visible ? 'eye-off-outline' : 'eye-outline'}
        label={visible ? 'Hide old value' : 'Reveal old value'}
        onPress={() => setVisible((v) => !v)}
      />
      <IconButton name="copy-outline" label="Copy old value" onPress={() => onCopy(index)} />
    </View>
  );
});
PasswordHistoryRow.displayName = 'PasswordHistoryRow';

/** Shown in place of the rows when the history is empty. */
export const PasswordHistoryEmpty: React.FC = () => {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.empty}>No previous passwords.</Text>
    </View>
  );
};

const useStyles = makeStyles(({ colors, textStyles }) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.rowHeight,
    paddingLeft: layout.gutter,
    paddingRight: 4,
    paddingVertical: 8,
  },
  body: { flex: 1, minWidth: 0, gap: 2 },
  masked: { ...textStyles.body, letterSpacing: 2, color: colors.textMuted },
  revealed: textStyles.mono,
  meta: textStyles.footnote,
  empty: textStyles.subhead,
}));
