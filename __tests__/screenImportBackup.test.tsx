import { act, fireEvent, screen } from '@testing-library/react-native';
import BackupScreen from '../src/screens/BackupScreen';
import ImportScreen from '../src/screens/ImportScreen';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: null })) }));

quietActWarnings();

const autoOn = {
  enabled: true, configured: true, hasFolder: true, hasPassword: true, folderLabel: 'Documents › Backups',
  lastSuccessAt: null, lastAttemptAt: null, lastError: null, dirty: false, running: false, ready: true,
};

describe('ImportScreen', () => {
  beforeEach(() => vaultMock.reset());

  it('starts with the file chooser and the list of supported apps', async () => {
    renderScreen(ImportScreen);
    expect(await screen.findByText('Choose file')).toBeTruthy();
    expect(screen.getByText('Supported apps')).toBeTruthy();
    expect(screen.queryByText('Ready to import')).toBeNull();
    expect(screen.queryByText('Import complete')).toBeNull();
  });

  it('a cancelled picker reads nothing', async () => {
    renderScreen(ImportScreen);
    const target = await screen.findByText('Choose file');
    await act(async () => {
      fireEvent.press(target);
    });
    expect(vaultMock.actions.noteLeavingApp).toHaveBeenCalled();
    expect(vaultMock.actions.previewImport).not.toHaveBeenCalled();
  });

  it('shows the preview counts and offers Cancel after a file is read', async () => {
    const picker = require('expo-document-picker');
    picker.getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cache/x.csv', name: 'x.csv' }] });
    vaultMock.actions.previewImport.mockResolvedValue({
      source: 'bitwarden', logins: 3, notes: 1, cards: 0, duplicates: 2, skipped: [], warnings: [],
    });
    renderScreen(ImportScreen);
    const target = await screen.findByText('Choose file');
    await act(async () => {
      fireEvent.press(target);
    });
    expect(await screen.findByText('Ready to import')).toBeTruthy();
    expect(vaultMock.actions.previewImport).toHaveBeenCalledWith('file:///cache/x.csv', undefined);
    expect(screen.getByText('Cancel')).toBeTruthy();
    expect(vaultMock.actions.commitImport).not.toHaveBeenCalled();
  });

  it('shows an error when the file cannot be read', async () => {
    const picker = require('expo-document-picker');
    picker.getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cache/x.csv', name: 'x.csv' }] });
    vaultMock.actions.previewImport.mockResolvedValue(null);
    renderScreen(ImportScreen);
    const target = await screen.findByText('Choose file');
    await act(async () => {
      fireEvent.press(target);
    });
    expect(await screen.findByText('Couldn’t read that file')).toBeTruthy();
  });
});

describe('BackupScreen', () => {
  it('renders the automatic backup, export and restore sections', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })] });
    renderScreen(BackupScreen);
    expect(await screen.findByText('Manual export')).toBeTruthy();
    expect(screen.getByText('Restore')).toBeTruthy();
    expect(screen.getAllByText('Automatic backups').length).toBeGreaterThan(0);
    expect(screen.getByText('Choose backup file')).toBeTruthy();
    expect(screen.queryByText('Check backup password')).toBeNull();
  });

  it('with automatic backups on, shows Check backup password and its form', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })], autoBackup: autoOn, settings: { ...vaultMock.state.settings, autoBackupEnabled: true } });
    vaultMock.actions.checkAutoBackupPassword.mockResolvedValue(true);
    renderScreen(BackupScreen);
    fireEvent.press(await screen.findByText('Check backup password'));
    const input = await screen.findByLabelText('Backup password to check');
    fireEvent.changeText(input, 'my-backup-password');
    await act(async () => {
      fireEvent.press(screen.getByText('Check password'));
    });
    expect(vaultMock.actions.checkAutoBackupPassword).toHaveBeenCalledWith('my-backup-password');
  });

  it('opens the check form directly for section "check"', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })], autoBackup: autoOn });
    renderScreen(BackupScreen, { section: 'check' });
    expect(await screen.findByLabelText('Backup password to check')).toBeTruthy();
  });

  it('shows Restore first for section "restore"', async () => {
    vaultMock.reset();
    renderScreen(BackupScreen, { section: 'restore' });
    expect(await screen.findByText('Choose backup file')).toBeTruthy();
  });

  it('export form: a short or mismatched password keeps export disabled; a good one calls exportBackup', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })] });
    vaultMock.actions.exportBackup.mockResolvedValue(null);
    renderScreen(BackupScreen);
    fireEvent.press(await screen.findByText('Export a backup file'));
    expect(await screen.findByText('A backup holds every secret')).toBeTruthy();

    const exportButton = () => screen.getByLabelText('Export encrypted backup', { exact: false });
    fireEvent.changeText(screen.getByLabelText('Backup password'), 'short');
    fireEvent.changeText(screen.getByLabelText('Confirm password'), 'short');
    fireEvent.press(exportButton());
    expect(vaultMock.actions.exportBackup).not.toHaveBeenCalled();

    fireEvent.changeText(screen.getByLabelText('Backup password'), 'a-long-passphrase-1');
    fireEvent.changeText(screen.getByLabelText('Confirm password'), 'a-different-one-22');
    fireEvent.press(exportButton());
    expect(vaultMock.actions.exportBackup).not.toHaveBeenCalled();

    fireEvent.changeText(screen.getByLabelText('Confirm password'), 'a-long-passphrase-1');
    await act(async () => {
      fireEvent.press(exportButton());
    });
    expect(vaultMock.actions.exportBackup).toHaveBeenCalledWith('a-long-passphrase-1');
  });

  it('offers Argon2id export only when the build has a native Argon2id', async () => {
    const autofill = require('../modules/vault-autofill');
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })] });
    const first = renderScreen(BackupScreen);
    fireEvent.press(await screen.findByText('Export a backup file'));
    expect(await screen.findByText('A backup holds every secret')).toBeTruthy();
    expect(screen.queryByText('Stronger (Argon2id)')).toBeNull();
    first.unmount();

    const spy = jest.spyOn(autofill, 'hasNativeArgon2id').mockReturnValue(true);
    try {
      renderScreen(BackupScreen);
      fireEvent.press(await screen.findByText('Export a backup file'));
      expect(await screen.findByText('Stronger (Argon2id)')).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the typed passwords when the export produces no file, clears them when it does', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })] });
    vaultMock.actions.exportBackup.mockResolvedValueOnce(null);
    renderScreen(BackupScreen);
    fireEvent.press(await screen.findByText('Export a backup file'));
    fireEvent.changeText(await screen.findByLabelText('Backup password'), 'a-long-passphrase-1');
    fireEvent.changeText(screen.getByLabelText('Confirm password'), 'a-long-passphrase-1');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Export encrypted backup', { exact: false }));
    });
    expect(vaultMock.actions.exportBackup).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Backup password').props.value).toBe('a-long-passphrase-1');
    expect(screen.getByLabelText('Confirm password').props.value).toBe('a-long-passphrase-1');

    vaultMock.actions.exportBackup.mockResolvedValueOnce('file:///cache/b.svbackup');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Export encrypted backup', { exact: false }));
    });
    // Kept for a while: the app that was picked may still be reading the file.
    expect(vaultMock.actions.discardExportedBackup.mock.calls).toEqual([
      ['file:///cache/b.svbackup', { afterSharing: true }],
    ]);
    // The form closes after a successful export; reopening shows empty fields.
    fireEvent.press(screen.getByText('Export a backup file'));
    expect(screen.getByLabelText('Backup password').props.value).toBe('');
  });

  describe('with a save dialog (Android)', () => {
    const autofill = require('../modules/vault-autofill');
    const uri = 'file:///cache/exports/1/secret-vault-2026-12-22.svbackup';
    let saveCopy: jest.SpyInstance;
    beforeEach(() => {
      jest.spyOn(autofill, 'canSaveCopy').mockReturnValue(true);
      saveCopy = jest.spyOn(autofill, 'saveCopy');
      require('expo-sharing').shareAsync.mockClear();
      vaultMock.reset({ entries: [makeEntry({ id: 'a' })] });
      vaultMock.actions.exportBackup.mockResolvedValue(uri);
    });
    afterEach(() => jest.restoreAllMocks());

    const fillForm = async () => {
      renderScreen(BackupScreen);
      fireEvent.press(await screen.findByText('Export a backup file'));
      fireEvent.changeText(await screen.findByLabelText('Backup password'), 'a-long-passphrase-1');
      fireEvent.changeText(screen.getByLabelText('Confirm password'), 'a-long-passphrase-1');
    };
    const press = (text: string) =>
      act(async () => {
        fireEvent.press(screen.getByText(text));
      });
    const messages = () => vaultMock.actions.showStatusMessage.mock.calls.map(([m]: any) => m.tone);

    it('saves the file where the user picks, without the share sheet', async () => {
      saveCopy.mockResolvedValue('saved');
      await fillForm();
      await press('Save to phone');
      expect(saveCopy).toHaveBeenCalledWith(uri, 'secret-vault-2026-12-22.svbackup', 'application/octet-stream');
      expect(vaultMock.actions.noteLeavingApp).toHaveBeenCalled();
      expect(require('expo-sharing').shareAsync).not.toHaveBeenCalled();
      expect(vaultMock.actions.discardExportedBackup.mock.calls).toEqual([[uri]]);
      expect(messages()).toEqual(['success']);
      expect(screen.queryByText('Save to phone')).toBeNull();
    });

    it.each([
      ['cancelled', 'info'],
      ['failed', 'error'],
    ])('a save that was %s keeps the form and never says it was saved', async (result, tone) => {
      saveCopy.mockResolvedValue(result);
      await fillForm();
      await press('Save to phone');
      expect(messages()).toEqual([tone]);
      expect(vaultMock.actions.discardExportedBackup.mock.calls).toEqual([[uri]]);
      expect(screen.getByLabelText('Backup password').props.value).toBe('a-long-passphrase-1');
      expect(screen.queryByText('Emergency sheet')).toBeNull();
    });

    it('can still send it to another app', async () => {
      await fillForm();
      await press('Send to another app');
      expect(saveCopy).not.toHaveBeenCalled();
      expect(require('expo-sharing').shareAsync).toHaveBeenCalledWith(uri, expect.anything());
      expect(vaultMock.actions.discardExportedBackup.mock.calls).toEqual([[uri, { afterSharing: true }]]);
    });

    it('says when sharing failed, and removes the file', async () => {
      require('expo-sharing').shareAsync.mockRejectedValueOnce(new Error('no app'));
      await fillForm();
      await press('Send to another app');
      expect(messages()).toEqual(['error']);
      expect(vaultMock.actions.discardExportedBackup.mock.calls).toEqual([[uri, undefined]]);
      expect(screen.getByLabelText('Backup password').props.value).toBe('a-long-passphrase-1');
    });
  });

  it('checking a cut-off file says the password isn’t the problem', async () => {
    const picker = require('expo-document-picker');
    picker.getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cache/x.svbackup', name: 'x.svbackup' }] });
    vaultMock.reset();
    vaultMock.actions.verifyBackupFile.mockResolvedValue({ ok: false, reason: 'incomplete-file' });
    renderScreen(BackupScreen);
    const choose = await screen.findByText('Choose backup file');
    await act(async () => {
      fireEvent.press(choose);
    });
    fireEvent.changeText(await screen.findByLabelText('Password for the backup file'), 'my-backup-password');
    await act(async () => {
      fireEvent.press(screen.getByText('Check file without restoring'));
    });
    expect(screen.getByText('Part of this file is missing, so it never finished copying')).toBeTruthy();
    expect(screen.getByText(/Your password isn’t the problem/)).toBeTruthy();
  });

  it('keeps the restore password after a successful check', async () => {
    const picker = require('expo-document-picker');
    picker.getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///cache/x.svbackup', name: 'x.svbackup' }] });
    vaultMock.reset();
    vaultMock.actions.verifyBackupFile.mockResolvedValue({ ok: true, entryCount: 2, exportedAt: '2026-12-01T00:00:00.000Z' });
    renderScreen(BackupScreen);
    const choose = await screen.findByText('Choose backup file');
    await act(async () => {
      fireEvent.press(choose);
    });
    fireEvent.changeText(await screen.findByLabelText('Password for the backup file'), 'my-backup-password');
    await act(async () => {
      fireEvent.press(screen.getByText('Check file without restoring'));
    });
    expect(vaultMock.actions.verifyBackupFile).toHaveBeenCalledWith('file:///cache/x.svbackup', 'my-backup-password');
    expect(screen.getByLabelText('Password for the backup file').props.value).toBe('my-backup-password');
  });

  it('an empty vault cannot be exported', async () => {
    vaultMock.reset();
    renderScreen(BackupScreen);
    expect(await screen.findByText('Your vault is empty, so there’s nothing to export yet.')).toBeTruthy();
    fireEvent.press(screen.getByText('Export a backup file'));
    expect(screen.queryByText('A backup holds every secret')).toBeNull();
  });
});
