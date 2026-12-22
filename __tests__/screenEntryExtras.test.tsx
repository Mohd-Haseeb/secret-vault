import { act, fireEvent, screen } from '@testing-library/react-native';
import * as DocumentPicker from 'expo-document-picker';
import SecretDetailScreen from '../src/screens/SecretDetailScreen';
import SecretEditorScreen from '../src/screens/SecretEditorScreen';
import { recoveryReveals } from '../src/vault/recoveryReveals';
import { quietActWarnings } from './support/quietAct';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));

quietActWarnings();

const login = makeEntry({
  id: 'gh',
  label: 'GitHub',
  kind: 'login',
  username: 'octocat',
  secretFieldKeys: ['recoveryCodes'],
  attachments: [
    { id: 'att_1', name: 'scan.pdf', mime: 'application/pdf', size: 2048, addedAt: '2026-01-01' },
  ],
});

const press = async (label: string) => {
  await act(async () => {
    fireEvent.press(screen.getByLabelText(label));
  });
};

beforeEach(() => vaultMock.reset({ entries: [login] }));

describe('recovery codes on the detail screen', () => {
  beforeEach(() => {
    vaultMock.actions.revealSecretBundle.mockResolvedValue({
      secret: 'pw',
      secretFields: [{ key: 'recoveryCodes', label: 'Recovery codes', value: 'aaa\n[x] bbb' }],
      totp: null,
    });
    vaultMock.actions.setRecoveryCodeUsed.mockResolvedValue(true);
  });

  it('shows codes only after the reveal, marks and copies them, and drops them again', async () => {
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    expect(screen.queryByText('aaa')).toBeNull();
    expect(recoveryReveals.has('gh')).toBe(false);

    await press('Show recovery codes');
    expect(screen.getByText('1 of 2 left')).toBeTruthy();
    expect(screen.getByText('Used')).toBeTruthy();
    expect(recoveryReveals.has('gh')).toBe(true);

    await press('Recovery code aaa');
    expect(vaultMock.actions.copyText).toHaveBeenCalledWith('aaa', 'Recovery code');

    await press('Mark recovery code 1 as used');
    expect(vaultMock.actions.setRecoveryCodeUsed).toHaveBeenCalledWith('gh', 0, true);
    expect(screen.getByText('0 of 2 left')).toBeTruthy();

    await press('Hide recovery codes, 0 of 2 left');
    expect(screen.queryByText('aaa')).toBeNull();
    expect(recoveryReveals.has('gh')).toBe(false);
  });

  it('drops the codes when the vault locks', async () => {
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    await press('Show recovery codes');
    await act(async () => {
      vaultMock.set({ lockVersion: 1 });
    });
    expect(screen.queryByText('aaa')).toBeNull();
    expect(recoveryReveals.has('gh')).toBe(false);
  });
});

describe('files on the detail screen', () => {
  it('lists files and hands a picked one to addAttachment', async () => {
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///cache/id.jpg', name: 'id.jpg', mimeType: 'image/jpeg' }],
    });
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('scan.pdf');
    expect(screen.getByText('2 KB')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Add file'));
    });
    expect(vaultMock.actions.noteLeavingApp).toHaveBeenCalled();
    expect(vaultMock.actions.addAttachment).toHaveBeenCalledWith('gh', {
      uri: 'file:///cache/id.jpg',
      name: 'id.jpg',
      mime: 'image/jpeg',
    });
  });

  it('has no files section on a passkey', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'pk', label: 'Key', kind: 'passkey' })] });
    renderScreen(SecretDetailScreen, { secretID: 'pk' });
    await screen.findAllByText('Key');
    expect(screen.queryByText('Add file')).toBeNull();
  });
});

describe('ID documents', () => {
  it('shows friendly dates and flags an expired one', async () => {
    vaultMock.reset({
      entries: [
        makeEntry({
          id: 'id',
          label: 'My passport',
          kind: 'identity',
          fields: [
            { key: 'docType', label: 'Document type', value: 'passport' },
            { key: 'expiry', label: 'Expiry date', value: '2020-03-04' },
          ],
        }),
      ],
    });
    renderScreen(SecretDetailScreen, { secretID: 'id' });
    expect(await screen.findByText('4 Mar 2020 · Expired')).toBeTruthy();
  });

  it('adds the dashes to a date typed as digits', async () => {
    vaultMock.actions.saveDraft.mockResolvedValue(true);
    renderScreen(SecretEditorScreen, { kind: 'identity' });
    fireEvent.changeText(await screen.findByLabelText('Expiry date'), '20310405');
    expect(screen.getByDisplayValue('2031-04-05')).toBeTruthy();
    expect(screen.getByText('5 Apr 2031')).toBeTruthy();
  });
});

describe('recovery codes in the editor', () => {
  it('is collapsed until opened and saves a pasted list as one secret field', async () => {
    vaultMock.actions.saveDraft.mockResolvedValue(true);
    renderScreen(SecretEditorScreen, { kind: 'login' });
    fireEvent.changeText(await screen.findByLabelText('Name'), 'Forge');
    fireEvent.changeText(screen.getByLabelText('Password'), 'correct-horse-battery');
    fireEvent.changeText(screen.getByLabelText('Username or email'), 'octocat');
    expect(screen.queryByLabelText('Recovery codes')).toBeNull();
    fireEvent.press(screen.getByText('Add recovery codes'));
    fireEvent.changeText(screen.getByLabelText('Recovery codes'), '1. aaa\n2. bbb');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Save', { exact: false }));
    });
    const [draft] = vaultMock.actions.saveDraft.mock.calls[0];
    expect(draft.secretFields).toEqual([
      { key: 'recoveryCodes', label: 'Recovery codes', value: 'aaa\nbbb' },
    ]);
  });

  it('isn’t offered for a note', async () => {
    renderScreen(SecretEditorScreen, { kind: 'note' });
    await screen.findByLabelText('Name');
    expect(screen.queryByText('Add recovery codes')).toBeNull();
  });
});
