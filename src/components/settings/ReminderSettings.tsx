import { useFocusEffect } from '@react-navigation/native';
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking } from 'react-native';
import {
  areRemindersSupported,
  getNotificationPermission,
  type NotificationPermission,
} from '../../../modules/vault-autofill';
import { useTheme } from '../../theming';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import { haptics, ListRow, Section, useConfirm } from '../ui';

/** Settings → Reminders: local notifications before cards and IDs expire. */
const ReminderSettings: React.FC = () => {
  const { colors } = useTheme();
  const { setExpiryReminders, noteLeavingApp } = useVaultActions();
  const enabled = useVaultState((s) => !!s.settings.expiryReminders);
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const supported = areRemindersSupported();

  // The permission can be taken away in system settings at any time.
  const refresh = useCallback(() => {
    if (!supported) return;
    void getNotificationPermission().then(setPermission);
  }, [supported]);
  useFocusEffect(refresh);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  const openSettings = useCallback(() => {
    noteLeavingApp();
    void Linking.openSettings().catch(() => undefined);
  }, [noteLeavingApp]);

  if (!supported) return null;

  const handleToggle = async (value: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const on = await setExpiryReminders(value);
      const next = await getNotificationPermission();
      setPermission(next);
      if (value && on) haptics.success();
      if (value && !on && next === 'denied') {
        confirm({
          title: 'Notifications are blocked',
          message: 'To get reminders, allow notifications for Secret Vault in system settings.',
          confirmText: 'Open settings',
          onConfirm: openSettings,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const blocked = enabled && permission === 'denied';

  return (
    <Section
      title="Reminders"
      footer="For cards (30 days before), ID documents (6 months and 30 days before) and API keys that turn a year old. The notification never says which."
    >
      <ListRow
        icon="notifications-outline"
        title="Remind me before things expire"
        subtitle={blocked ? 'Blocked: no reminder will show.' : 'A notification on this phone.'}
        switchValue={enabled}
        onSwitchChange={(value) => void handleToggle(value)}
        loading={busy}
      />
      {blocked ? (
        <ListRow
          icon="alert-circle-outline"
          iconColor={colors.warning}
          title="Allow notifications"
          subtitle="Open system settings and turn on notifications for Secret Vault."
          subtitleLines={3}
          onPress={openSettings}
        />
      ) : null}
    </Section>
  );
};

export default ReminderSettings;
