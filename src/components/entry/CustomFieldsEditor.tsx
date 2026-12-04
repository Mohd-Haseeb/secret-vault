import Ionicons from '@expo/vector-icons/Ionicons';
import * as Crypto from 'expo-crypto';
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { makeStyles, useTheme } from '../../theming';
import { EntryField } from '../../types';
import IconButton from '../IconButton';
import { Button, haptics, Section, TextField } from '../ui';
import { animateNextLayout } from '../ui/motion';
import { ALL_TEMPLATE_FIELD_KEYS, ALL_TEMPLATE_SECRET_KEYS, noAutofill } from './editorHelpers';

type Props = {
  fields: EntryField[];
  secretFields: EntryField[];
  templateFieldKeys: ReadonlySet<string>;
  templateSecretKeys: ReadonlySet<string>;
  onChangeFields: (next: EntryField[]) => void;
  onChangeSecretFields: (next: EntryField[]) => void;
  lockVersion: number;
};

/**
 * Editor section for user-defined custom fields:
 * - Text fields (`custom_<id>`, stored in `draft.fields`)
 * - Hidden fields (`custom_secret_<id>`, encrypted in `SecureStore` via `draft.secretFields`)
 */
const CustomFieldsEditor: React.FC<Props> = ({
  fields,
  secretFields,
  templateFieldKeys,
  templateSecretKeys,
  onChangeFields,
  onChangeSecretFields,
  lockVersion,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  // Clear local visibility toggles whenever the vault locks.
  useEffect(() => {
    setRevealed({});
  }, [lockVersion]);

  const customFields = fields.filter(
    (f) => !templateFieldKeys.has(f.key) && (f.key.startsWith('custom_') || !ALL_TEMPLATE_FIELD_KEYS.has(f.key)),
  );
  const customSecretFields = secretFields.filter(
    (f) =>
      !templateSecretKeys.has(f.key) &&
      (f.key.startsWith('custom_secret_') || !ALL_TEMPLATE_SECRET_KEYS.has(f.key)),
  );

  const addField = (secret: boolean) => {
    haptics.selection();
    animateNextLayout('expand');
    const id = Crypto.randomUUID();
    const next: EntryField = {
      key: secret ? `custom_secret_${id}` : `custom_${id}`,
      label: '',
      value: '',
    };
    if (secret) {
      onChangeSecretFields([...secretFields, next]);
    } else {
      onChangeFields([...fields, next]);
    }
  };

  const updateField = (key: string, patch: Partial<EntryField>, secret: boolean) => {
    if (secret) {
      onChangeSecretFields(secretFields.map((f) => (f.key === key ? { ...f, ...patch } : f)));
    } else {
      onChangeFields(fields.map((f) => (f.key === key ? { ...f, ...patch } : f)));
    }
  };

  const removeField = (key: string, secret: boolean) => {
    haptics.selection();
    animateNextLayout('expand');
    if (secret) {
      setRevealed((prev) => {
        if (!prev[key]) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      onChangeSecretFields(secretFields.filter((f) => f.key !== key));
    } else {
      onChangeFields(fields.filter((f) => f.key !== key));
    }
  };

  const toggleReveal = (key: string) => {
    haptics.light();
    setRevealed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderFieldTile = (field: EntryField, secret: boolean) => {
    const shown = !!revealed[field.key];
    const kindLabel = secret ? 'Hidden field' : 'Text field';
    const removeName = field.label.trim() || kindLabel.toLowerCase();
    return (
      <View key={field.key} style={styles.fieldTile}>
        <View style={styles.tileHeader}>
          <View style={styles.typeBadge}>
            <Ionicons
              name={secret ? 'lock-closed-outline' : 'text-outline'}
              size={14}
              color={colors.textMuted}
            />
            <Text style={styles.typeLabel}>{kindLabel}</Text>
          </View>
          <IconButton
            name="trash-outline"
            label={`Remove ${removeName}`}
            color={colors.textMuted}
            onPress={() => removeField(field.key, secret)}
          />
        </View>
        <TextField
          label="Field name"
          placeholder={secret ? 'e.g. Security PIN' : 'e.g. Recovery email'}
          value={field.label}
          onChangeText={(label) => updateField(field.key, { label }, secret)}
          accessibilityLabel="Field name"
          {...noAutofill}
        />
        <TextField
          label="Field value"
          placeholder={secret ? 'Hidden value' : 'Value'}
          value={field.value}
          onChangeText={(value) => updateField(field.key, { value }, secret)}
          secureTextEntry={secret && !shown}
          mono={secret && shown}
          autoCapitalize={secret ? 'none' : 'sentences'}
          autoCorrect={false}
          spellCheck={false}
          accessibilityLabel="Field value"
          trailing={
            secret ? (
              <IconButton
                name={shown ? 'eye-off-outline' : 'eye-outline'}
                label={shown ? `Hide ${removeName}` : `Show ${removeName}`}
                color={colors.textMuted}
                onPress={() => toggleReveal(field.key)}
              />
            ) : undefined
          }
          {...noAutofill}
        />
      </View>
    );
  };

  return (
    <Section
      title="Custom fields"
      footer="Hidden fields are encrypted separately from item names and labels."
    >
      {customFields.map((field) => renderFieldTile(field, false))}
      {customSecretFields.map((field) => renderFieldTile(field, true))}
      <View key="add-actions" style={styles.addRow}>
        <Button
          title="Add text field"
          icon="text-outline"
          variant="secondary"
          onPress={() => addField(false)}
          style={styles.addBtn}
        />
        <Button
          title="Add hidden field"
          icon="eye-off-outline"
          variant="secondary"
          onPress={() => addField(true)}
          style={styles.addBtn}
        />
      </View>
    </Section>
  );
};

export default CustomFieldsEditor;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  fieldTile: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 16,
    gap: 12,
  },
  tileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
  },
  typeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  typeLabel: {
    ...textStyles.footnote,
    fontWeight: '600',
    color: colors.textMuted,
  },
  addRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    padding: 14,
  },
  addBtn: {
    flexGrow: 1,
    flexBasis: 140,
  },
}));
