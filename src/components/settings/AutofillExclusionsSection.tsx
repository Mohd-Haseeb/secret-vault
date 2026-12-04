import { useFocusEffect } from '@react-navigation/native';
import React, { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { getSaveExclusions, removeSaveExclusion } from '../../../modules/vault-autofill';
import IconButton from '../IconButton';
import { useVaultState } from '../../vault/VaultProvider';
import { haptics, ListRow, Section } from '../ui';

/** "web:example.com" / "app:com.example.app" -> row texts. */
function describe(value: string): { title: string; subtitle: string; icon: 'globe-outline' | 'phone-portrait-outline' } {
  if (value.startsWith('app:')) {
    return { title: value.slice(4), subtitle: 'App', icon: 'phone-portrait-outline' };
  }
  return { title: value.replace(/^web:/, ''), subtitle: 'Website', icon: 'globe-outline' };
}

/**
 * Settings → Autofill → "Never save for": sites and apps where the user chose "Never" in the
 * system save prompt. Android only, and only while autofill is on (the list lives in the
 * autofill store and is erased with it). Hidden while the list is empty.
 */
const AutofillExclusionsSection: React.FC = () => {
  const enabled = useVaultState((s) => s.settings.autofillEnabled);
  const [items, setItems] = useState<string[]>([]);
  const active = Platform.OS === 'android' && enabled;

  useFocusEffect(
    useCallback(() => {
      if (!active) {
        setItems([]);
        return;
      }
      let live = true;
      void getSaveExclusions().then((list) => {
        if (live) setItems(list);
      });
      return () => {
        live = false;
      };
    }, [active]),
  );

  const busy = useRef(false);
  const remove = useCallback(async (value: string) => {
    if (busy.current) return;
    busy.current = true;
    haptics.selection();
    let previous: string[] = [];
    // Optimistic: the row disappears at once and comes back if the removal fails.
    setItems((list) => {
      previous = list;
      return list.filter((v) => v !== value);
    });
    try {
      await removeSaveExclusion(value);
      setItems(await getSaveExclusions());
    } catch {
      haptics.warning();
      setItems(previous);
    } finally {
      busy.current = false;
    }
  }, []);

  if (!active || items.length === 0) return null;

  return (
    <Section
      title="Never save for"
      footer="Secret Vault won’t offer to save logins on these. Filling saved logins still works."
    >
      {items.map((value) => {
        const d = describe(value);
        return (
          <ListRow
            key={value}
            icon={d.icon}
            title={d.title}
            subtitle={d.subtitle}
            trailing={
              <IconButton
                name="close-circle-outline"
                label={`Allow saving for ${d.title} again`}
                onPress={() => void remove(value)}
                size={24}
              />
            }
          />
        );
      })}
    </Section>
  );
};

export default AutofillExclusionsSection;
