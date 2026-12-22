import { EntryKind, SecretSummary } from '../types';

export type TemplateFieldSpec = {
  key: string;
  label: string;
  placeholder?: string;
  keyboard?: 'default' | 'number-pad' | 'numbers-and-punctuation';
  /** Options for a segmented picker instead of free text (e.g. Wi-Fi security). */
  options?: { value: string; label: string }[];
};

export type EntryTemplate = {
  kind: EntryKind;
  title: string;
  /** Ionicons glyph name. */
  icon: string;
  /** Label for the primary secret value. */
  primaryLabel: string;
  primaryMultiline: boolean;
  /** The primary value is a password (generator, strength meter, health checks). */
  primaryIsPassword: boolean;
  showUsername: boolean;
  showWebsites: boolean;
  showTotp: boolean;
  /** Non-secret fields stored in metadata. */
  fields: TemplateFieldSpec[];
  /** Secret fields stored in secure storage. */
  secretFields: TemplateFieldSpec[];
};

export const ENTRY_TEMPLATES: Record<EntryKind, EntryTemplate> = {
  login: {
    kind: 'login',
    title: 'Login',
    icon: 'key-outline',
    primaryLabel: 'Password',
    primaryMultiline: false,
    primaryIsPassword: true,
    showUsername: true,
    showWebsites: true,
    showTotp: true,
    fields: [],
    secretFields: [],
  },
  card: {
    kind: 'card',
    title: 'Payment card',
    icon: 'card-outline',
    primaryLabel: 'Card number',
    primaryMultiline: false,
    primaryIsPassword: false,
    showUsername: false,
    showWebsites: false,
    showTotp: false,
    fields: [
      { key: 'holder', label: 'Name on card' },
      { key: 'expiry', label: 'Expiry', placeholder: 'MM/YY', keyboard: 'numbers-and-punctuation' },
    ],
    secretFields: [
      { key: 'cvv', label: 'Security code', keyboard: 'number-pad' },
      { key: 'pin', label: 'PIN', keyboard: 'number-pad' },
    ],
  },
  wifi: {
    kind: 'wifi',
    title: 'Wi-Fi',
    icon: 'wifi-outline',
    primaryLabel: 'Password',
    primaryMultiline: false,
    primaryIsPassword: true,
    showUsername: false,
    showWebsites: false,
    showTotp: false,
    fields: [
      { key: 'ssid', label: 'Network name' },
      {
        key: 'security',
        label: 'Security',
        options: [
          { value: 'WPA', label: 'WPA/WPA2/WPA3' },
          { value: 'WEP', label: 'WEP' },
          { value: 'nopass', label: 'None' },
        ],
      },
    ],
    secretFields: [],
  },
  apiKey: {
    kind: 'apiKey',
    title: 'API key',
    icon: 'code-slash-outline',
    primaryLabel: 'Key',
    primaryMultiline: false,
    primaryIsPassword: false,
    showUsername: false,
    showWebsites: true,
    showTotp: false,
    fields: [{ key: 'keyId', label: 'Key ID / client ID' }],
    secretFields: [],
  },
  sshKey: {
    kind: 'sshKey',
    title: 'SSH key',
    icon: 'terminal-outline',
    primaryLabel: 'Private key',
    primaryMultiline: true,
    primaryIsPassword: false,
    showUsername: true,
    showWebsites: true,
    showTotp: false,
    fields: [
      { key: 'publicKey', label: 'Public key' },
      { key: 'fingerprint', label: 'Fingerprint' },
    ],
    secretFields: [{ key: 'passphrase', label: 'Key passphrase' }],
  },
  bank: {
    kind: 'bank',
    title: 'Bank account',
    icon: 'business-outline',
    primaryLabel: 'Account number / IBAN',
    primaryMultiline: false,
    primaryIsPassword: false,
    showUsername: false,
    showWebsites: true,
    showTotp: false,
    fields: [
      { key: 'holder', label: 'Account holder' },
      { key: 'bankName', label: 'Bank name' },
      { key: 'routing', label: 'Routing / SWIFT / BIC' },
    ],
    secretFields: [{ key: 'pin', label: 'PIN', keyboard: 'number-pad' }],
  },
  // Passports, driving licences, ID cards. Scans go in as attachments.
  identity: {
    kind: 'identity',
    title: 'ID document',
    icon: 'id-card-outline',
    primaryLabel: 'Document number',
    primaryMultiline: false,
    primaryIsPassword: false,
    showUsername: false,
    showWebsites: false,
    showTotp: false,
    fields: [
      {
        key: 'docType',
        label: 'Type',
        options: [
          { value: 'passport', label: 'Passport' },
          { value: 'licence', label: 'Licence' },
          { value: 'idCard', label: 'ID card' },
          { value: 'other', label: 'Other' },
        ],
      },
      { key: 'holder', label: 'Full name' },
      { key: 'issuer', label: 'Issued by', placeholder: 'Country or authority' },
      { key: 'issued', label: 'Issue date', placeholder: 'YYYY-MM-DD', keyboard: 'numbers-and-punctuation' },
      { key: 'expiry', label: 'Expiry date', placeholder: 'YYYY-MM-DD', keyboard: 'numbers-and-punctuation' },
    ],
    secretFields: [],
  },
  note: {
    kind: 'note',
    title: 'Secure note',
    icon: 'document-text-outline',
    primaryLabel: 'Note',
    primaryMultiline: true,
    primaryIsPassword: false,
    showUsername: false,
    showWebsites: false,
    showTotp: false,
    fields: [],
    secretFields: [],
  },
  secret: {
    kind: 'secret',
    title: 'Other secret',
    icon: 'lock-closed-outline',
    primaryLabel: 'Secret value',
    primaryMultiline: false,
    primaryIsPassword: true,
    showUsername: false,
    showWebsites: false,
    showTotp: false,
    fields: [],
    secretFields: [],
  },
  // Created by Android's sign-in sheet, never by the editor. The primary value is the
  // PKCS#8 private key: it is never shown, copied, put in history or health checks.
  passkey: {
    kind: 'passkey',
    title: 'Passkey',
    icon: 'finger-print-outline',
    primaryLabel: 'Private key',
    primaryMultiline: false,
    primaryIsPassword: false,
    showUsername: false,
    showWebsites: false,
    showTotp: false,
    fields: [],
    secretFields: [],
  },
};

/** Kinds the user can create (editor type picker, "New" menu). Passkeys are not among them. */
export const ENTRY_KIND_ORDER: EntryKind[] = [
  'login',
  'card',
  'wifi',
  'apiKey',
  'sshKey',
  'bank',
  'identity',
  'note',
  'secret',
];

/** Kinds that appear in the vault list's type filter. */
export const ENTRY_KIND_FILTER_ORDER: EntryKind[] = [...ENTRY_KIND_ORDER, 'passkey'];

/** Entries saved before templates existed have no `kind`. */
export function resolveEntryKind(
  entry: Pick<SecretSummary, 'kind' | 'username' | 'websites'>,
): EntryKind {
  // Own keys only: "constructor" or "toString" from a crafted file are not kinds.
  if (entry.kind && Object.prototype.hasOwnProperty.call(ENTRY_TEMPLATES, entry.kind)) {
    return entry.kind;
  }
  const hasLoginData =
    (entry.username?.trim().length ?? 0) > 0 || (entry.websites?.length ?? 0) > 0;
  return hasLoginData ? 'login' : 'secret';
}
