import { act, fireEvent, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert } from 'react-native';
import PasswordHealthScreen from '../src/screens/PasswordHealthScreen';
import SecretDetailScreen from '../src/screens/SecretDetailScreen';
import SecretEditorScreen from '../src/screens/SecretEditorScreen';
import TrashScreen from '../src/screens/TrashScreen';
import VaultListScreen from '../src/screens/VaultListScreen';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

describe('TrashScreen', () => {
  it('renders empty state when trashedEntries is empty', async () => {
    vaultMock.reset({ trashedEntries: [] });
    renderScreen(TrashScreen, undefined, 'Trash');
    expect(await screen.findByText('No recently deleted items')).toBeTruthy();
  });

  it('restores an entry and confirms before permanently deleting or emptying trash', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    try {
      vaultMock.reset({
        trashedEntries: [
          makeEntry({ id: 't1', label: 'Old GitHub', kind: 'login', deletedAt: '2026-12-01T00:00:00.000Z' }),
          makeEntry({ id: 't2', label: 'Old Note', kind: 'note', deletedAt: '2026-12-02T00:00:00.000Z' }),
        ],
      });
      vaultMock.actions.restoreDeletedSecret.mockResolvedValue(true);
      vaultMock.actions.permanentlyDeleteSecret.mockResolvedValue(true);
      vaultMock.actions.emptyTrash.mockResolvedValue(true);

      renderScreen(TrashScreen, undefined, 'Trash');
      expect(await screen.findByText('Old GitHub')).toBeTruthy();
      expect(screen.getByText('Old Note')).toBeTruthy();

      // Restore first item (sorted newest deletedAt first -> Old Note is first, Old GitHub is second)
      const restoreButtons = screen.getAllByText('Restore');
      await act(async () => {
        fireEvent.press(restoreButtons[0]);
      });
      expect(vaultMock.actions.restoreDeletedSecret).toHaveBeenCalledWith('t2');

      // Permanently delete requires confirmation
      const deleteButtons = screen.getAllByText('Delete permanently');
      fireEvent.press(deleteButtons[1]);
      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(vaultMock.actions.permanentlyDeleteSecret).not.toHaveBeenCalled();
      const deleteDialogButtons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
      await act(async () => {
        deleteDialogButtons.find((b) => b.text === 'Delete permanently')?.onPress?.();
      });
      expect(vaultMock.actions.permanentlyDeleteSecret).toHaveBeenCalledWith('t1');

      // Empty trash requires confirmation
      alertSpy.mockClear();
      fireEvent.press(screen.getByText('Empty trash'));
      expect(alertSpy).toHaveBeenCalledTimes(1);
      expect(vaultMock.actions.emptyTrash).not.toHaveBeenCalled();
      const emptyDialogButtons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
      await act(async () => {
        emptyDialogButtons.find((b) => b.text === 'Empty trash')?.onPress?.();
      });
      expect(vaultMock.actions.emptyTrash).toHaveBeenCalledTimes(1);
    } finally {
      alertSpy.mockRestore();
    }
  });
});

describe('Custom Fields in SecretEditorScreen & SecretDetailScreen', () => {
  it('adds text and hidden custom fields in SecretEditorScreen and passes them to saveDraft', async () => {
    vaultMock.reset();
    vaultMock.actions.saveDraft.mockResolvedValue(true);

    renderScreen(SecretEditorScreen, { kind: 'login' }, 'SecretEditor');
    fireEvent.changeText(await screen.findByLabelText('Name'), 'My Bank');
    fireEvent.changeText(screen.getByLabelText('Password'), 'super-secret-password');

    fireEvent.press(screen.getByText('Add text field'));
    fireEvent.press(screen.getByText('Add hidden field'));

    const fieldNames = screen.getAllByLabelText('Field name');
    const fieldValues = screen.getAllByLabelText('Field value');
    expect(fieldNames).toHaveLength(2);
    expect(fieldValues).toHaveLength(2);

    fireEvent.changeText(fieldNames[0], 'Recovery email');
    fireEvent.changeText(fieldValues[0], 'backup@example.com');
    fireEvent.changeText(fieldNames[1], 'Security PIN');
    fireEvent.changeText(fieldValues[1], '9876');

    await act(async () => {
      fireEvent.press(screen.getByLabelText('Save', { exact: false }));
    });

    expect(vaultMock.actions.saveDraft).toHaveBeenCalledTimes(1);
    const [savedDraft] = vaultMock.actions.saveDraft.mock.calls[0];
    expect(savedDraft.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: expect.stringMatching(/^custom_/),
          label: 'Recovery email',
          value: 'backup@example.com',
        }),
      ]),
    );
    expect(savedDraft.secretFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: expect.stringMatching(/^custom_secret_/),
          label: 'Security PIN',
          value: '9876',
        }),
      ]),
    );
  });

  it('renders custom visible and hidden fields in SecretDetailScreen and copies/reveals them', async () => {
    const entry = makeEntry({
      id: 'bank1',
      label: 'My Bank',
      kind: 'login',
      fields: [{ key: 'custom_1', label: 'Recovery email', value: 'backup@example.com' }],
      secretFieldKeys: ['custom_secret_1'],
    });
    vaultMock.reset({ entries: [entry] });
    vaultMock.actions.copyField.mockResolvedValue(true);
    vaultMock.actions.copySecretField.mockResolvedValue(true);
    vaultMock.actions.revealSecretBundle.mockResolvedValue({
      secret: 'pw-123',
      secretFields: [{ key: 'custom_secret_1', label: 'Security PIN', value: '9876' }],
      totp: null,
    });

    renderScreen(SecretDetailScreen, { secretID: 'bank1' }, 'SecretDetail');
    expect(await screen.findByText('Custom fields')).toBeTruthy();
    expect(screen.getByText('Recovery email')).toBeTruthy();
    expect(screen.getByText('backup@example.com')).toBeTruthy();
    expect(screen.queryByText('9876')).toBeNull();

    // Copy visible custom field
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Copy recovery email'));
    });
    expect(vaultMock.actions.copyField).toHaveBeenCalledWith('bank1', 'custom_1');

    // Reveal hidden custom field
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Reveal Hidden field'));
    });
    expect(vaultMock.actions.revealSecretBundle).toHaveBeenCalledWith('bank1');
    expect(await screen.findByText('Security PIN')).toBeTruthy();
    expect(screen.getByText('9876')).toBeTruthy();

    // Copy hidden custom field
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Copy security pin'));
    });
    expect(vaultMock.actions.copySecretField).toHaveBeenCalledWith('bank1', 'custom_secret_1');
  });
});

describe('Multi-select Batch Mode in VaultListScreen + Expanded PasswordHealthScreen', () => {
  it('enters multi-select mode, selects entries, and calls batchUpdateEntries and batchDeleteEntries', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    try {
      const entries = [
        makeEntry({ id: 'e1', label: 'Alpha', kind: 'login', username: 'u1' }),
        makeEntry({ id: 'e2', label: 'Beta', kind: 'login', username: 'u2' }),
      ];
      vaultMock.reset({ entries });
      vaultMock.actions.batchUpdateEntries.mockResolvedValue(true);
      vaultMock.actions.batchDeleteEntries.mockResolvedValue(2);

      renderScreen(VaultListScreen, undefined, 'VaultList');
      const alphaRow = await screen.findByLabelText(/^Alpha,/);

      // Long press to open QuickActionsSheet, then choose "Select multiple"
      fireEvent(alphaRow, 'onLongPress');
      fireEvent.press(await screen.findByText('Select multiple'));

      expect(await screen.findByText('1 selected')).toBeTruthy();

      // Select second entry
      fireEvent.press(screen.getByLabelText(/^Beta,/));
      expect(screen.getByText('2 selected')).toBeTruthy();

      // Open Organize/Move sheet and apply a folder
      fireEvent.press(screen.getByText('Move'));
      fireEvent.changeText(await screen.findByLabelText('Move to folder'), 'Finance');
      await act(async () => {
        fireEvent.press(screen.getByText('Apply'));
      });

      expect(vaultMock.actions.batchUpdateEntries).toHaveBeenCalledWith(
        expect.arrayContaining(['e1', 'e2']),
        { collection: 'Finance' },
      );

      // Re-enter multi-select mode and test batch Delete
      fireEvent(screen.getByLabelText(/^Alpha,/), 'onLongPress');
      fireEvent.press(await screen.findByText('Select multiple'));
      fireEvent.press(screen.getByLabelText(/^Beta,/));
      // BatchSelectionBar renders before QuickActionsSheet's hidden Delete row
      fireEvent.press(screen.getAllByRole('button', { name: 'Delete' })[0]);

      expect(alertSpy).toHaveBeenCalledTimes(1);
      const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
      await act(async () => {
        buttons.find((b) => b.text === 'Delete')?.onPress?.();
      });
      expect(vaultMock.actions.batchDeleteEntries).toHaveBeenCalledWith(
        expect.arrayContaining(['e1', 'e2']),
      );
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('PasswordHealthScreen renders Payment cards and Old API keys sections when present in report', async () => {
    const cardEntry = makeEntry({
      id: 'c1',
      label: 'Visa Gold',
      kind: 'card',
      fields: [{ key: 'expiry', label: 'Expiry', value: '01/27' }],
    });
    const apiEntry = makeEntry({
      id: 'k1',
      label: 'Stripe Prod',
      kind: 'apiKey',
      passwordChangedAt: '2024-01-01T00:00:00.000Z',
    });
    vaultMock.reset({ entries: [cardEntry, apiEntry] });
    vaultMock.actions.analyzePasswordHealth.mockResolvedValue({
      score: 85,
      checkedCount: 0,
      weak: [],
      reused: [],
      old: [],
      common: [],
      withoutTotp: [],
      expiringCards: [{ id: 'c1', expiry: '01/27', expired: false }],
      oldApiKeys: [{ id: 'k1', changedAt: '2024-01-01T00:00:00.000Z' }],
      generatedAt: '2026-12-01T00:00:00.000Z',
      unreadableCount: 0,
    });

    renderScreen(PasswordHealthScreen, undefined, 'PasswordHealth');
    const checkBtn = await screen.findByLabelText('Check passwords');
    await act(async () => {
      fireEvent.press(checkBtn);
    });
    expect(vaultMock.actions.analyzePasswordHealth).toHaveBeenCalledTimes(1);

    expect(await screen.findByText('Payment cards · 1')).toBeTruthy();
    expect(screen.getByText('Visa Gold')).toBeTruthy();
    expect(screen.getByText('Expires 01/27')).toBeTruthy();

    expect(screen.getByText('Old API keys · 1')).toBeTruthy();
    expect(screen.getByText('Stripe Prod')).toBeTruthy();
  });
});
