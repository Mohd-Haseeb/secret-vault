import React, { useState } from 'react';
import {
  editRecoveryCodes,
  parseRecoveryCodes,
  RECOVERY_CODES_LABEL,
} from '../../vault/recoveryCodes';
import { Button, ListRow, Section, TextField } from '../ui';
import { animateNextLayout } from '../ui/motion';
import { noAutofill } from './editorHelpers';

type Props = {
  /** The stored field value (used codes prefixed with "[x] "). */
  value: string;
  onChange: (value: string) => void;
};

/** What the field shows: the codes alone, without the used marks. */
function stateFor(value: string) {
  const codes = parseRecoveryCodes(value);
  return {
    value,
    text: codes.map((item) => item.code).join('\n'),
    used: new Set(codes.filter((item) => item.used).map((item) => item.code)),
  };
}

/**
 * Editor area for a login's one-time recovery codes. Collapsed until asked for, so saved codes
 * aren't on screen just because the entry is being edited.
 */
const EditorRecoveryCodes: React.FC<Props> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [field, setField] = useState(() => stateFor(value));
  // The draft was replaced (another entry, or blanked by a lock): start over from it.
  if (field.value !== value) {
    setField(stateFor(value));
    if (!value) setOpen(false);
  }
  const count = parseRecoveryCodes(value).length;
  const counted = `${count} ${count === 1 ? 'code' : 'codes'}`;

  const change = (text: string) => {
    const next = editRecoveryCodes(text, field.used);
    setField((current) => ({ ...current, text, value: next }));
    onChange(next);
  };
  const toggle = () => {
    animateNextLayout('expand');
    // Reopening shows the tidied list.
    setField((current) => ({ ...current, text: stateFor(value).text }));
    setOpen((current) => !current);
  };

  return (
    <Section
      title={RECOVERY_CODES_LABEL}
      plain={open}
      headerAccessory={
        open ? <Button title="Hide" variant="tertiary" onPress={toggle} /> : undefined
      }
      footer="One-time codes for when your 2FA isn’t available. They are stored encrypted."
    >
      {open ? (
        <TextField
          key="codes"
          label="Codes"
          placeholder="Paste your codes, one per line"
          helper={count > 0 ? counted : 'List numbers and bullets are removed.'}
          value={field.text}
          onChangeText={change}
          multiline
          mono
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          accessibilityLabel="Recovery codes"
          {...noAutofill}
        />
      ) : (
        <ListRow
          key="open"
          icon="ticket-outline"
          title={count > 0 ? 'Show and edit codes' : 'Add recovery codes'}
          subtitle={count > 0 ? `${counted} saved` : undefined}
          onPress={toggle}
          chevron={false}
        />
      )}
    </Section>
  );
};

export default EditorRecoveryCodes;
