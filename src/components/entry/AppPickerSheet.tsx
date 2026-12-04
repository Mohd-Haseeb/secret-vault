import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { listLaunchableApps, type LaunchableApp } from '../../../modules/vault-autofill';
import { makeStyles, useTheme } from '../../theming';
import { ListRow, Sheet, TextField } from '../ui';

type Props = {
  visible: boolean;
  onClose: () => void;
  onPick: (app: LaunchableApp) => void;
};

const MAX_ROWS = 80;

/** Searchable list of installed launcher apps (Android). Picking one reports its package. */
const AppPickerSheet: React.FC<Props> = ({ visible, onClose, onPick }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const [apps, setApps] = useState<LaunchableApp[] | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible) {
      setQuery('');
      return;
    }
    let cancelled = false;
    void listLaunchableApps().then((list) => {
      if (!cancelled) setApps(list);
    });
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (apps ?? []).filter(
      (app) => !q || app.label.toLowerCase().includes(q) || app.packageName.toLowerCase().includes(q),
    );
    return list.slice(0, MAX_ROWS);
  }, [apps, query]);

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Choose an app"
      subtitle="Autofill will only fill this login into the exact app you pick."
    >
      <View style={styles.search}>
        <TextField
          placeholder="Search apps"
          value={query}
          onChangeText={setQuery}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel="Search apps"
          autoComplete="off"
          importantForAutofill="no"
        />
      </View>
      {apps === null ? (
        <Text style={styles.empty}>Loading apps…</Text>
      ) : shown.length === 0 ? (
        <Text style={styles.empty}>
          {apps.length === 0
            ? 'App list not available here. Type the app ID instead.'
            : 'No apps match your search.'}
        </Text>
      ) : (
        shown.map((app) => (
          <ListRow
            key={app.packageName}
            icon="phone-portrait-outline"
            iconColor={colors.info}
            title={app.label}
            subtitle={app.packageName}
            chevron={false}
            onPress={() => onPick(app)}
            accessibilityLabel={`${app.label}, ${app.packageName}`}
          />
        ))
      )}
    </Sheet>
  );
};

const useStyles = makeStyles(({ colors, textStyles }) => ({
  search: { marginBottom: 8 },
  empty: { ...textStyles.subhead, color: colors.textMuted, paddingVertical: 16 },
}));

export default AppPickerSheet;
