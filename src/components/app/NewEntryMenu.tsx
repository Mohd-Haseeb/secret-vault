import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { EntryKind } from '../../types';
import { ENTRY_KIND_ORDER, ENTRY_TEMPLATES } from '../../vault/templates';
import { ListRow, Section, Sheet } from '../ui';

type Props = {
  visible: boolean;
  onClose: () => void;
  onPick: (kind: EntryKind) => void;
};

const DESCRIPTIONS: Record<EntryKind, string> = {
  passkey: 'Created by the Android sign-in sheet',
  login: 'Website or app sign-in, with 2FA',
  card: 'Payment card details',
  wifi: 'Network name and password',
  apiKey: 'Token or API credential',
  sshKey: 'SSH private key and public key',
  bank: 'IBAN, account and routing numbers, PIN',
  identity: 'Passport, driving licence or ID card',
  note: 'Private text',
  secret: 'Any single secret value',
};

/** Bottom sheet listing entry templates. */
const NewEntryMenu: React.FC<Props> = ({ visible, onClose, onPick }) => (
  <Sheet visible={visible} onClose={onClose} title="New entry">
    <Section style={{ marginBottom: 0 }}>
      {ENTRY_KIND_ORDER.map((kind) => {
        const t = ENTRY_TEMPLATES[kind];
        return (
          <ListRow
            key={kind}
            title={t.title}
            subtitle={DESCRIPTIONS[kind]}
            icon={t.icon as React.ComponentProps<typeof Ionicons>['name']}
            onPress={() => onPick(kind)}
            accessibilityLabel={`New ${t.title}`}
            accessibilityHint={DESCRIPTIONS[kind]}
          />
        );
      })}
    </Section>
  </Sheet>
);

export default NewEntryMenu;
