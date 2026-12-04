import { act, fireEvent, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import SecretDetailScreen from '../src/screens/SecretDetailScreen';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const login = makeEntry({
  id: 'gh',
  label: 'GitHub',
  kind: 'login',
  username: 'octocat',
  websites: ['github.com'],
  notes: 'work account',
  tags: ['dev'],
});

beforeEach(() => vaultMock.reset({ entries: [login] }));

describe('SecretDetailScreen', () => {
  it('shows label, username, sites, notes and tags without any secret value', async () => {
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    expect(screen.getByText('octocat')).toBeTruthy();
    expect(screen.getByText('github.com')).toBeTruthy();
    expect(screen.getByText('work account')).toBeTruthy();
    expect(screen.getByText(/dev/)).toBeTruthy();
    expect(vaultMock.actions.revealSecretBundle).not.toHaveBeenCalled();
  });

  it('reveal calls revealSecretBundle and shows the value; hide removes it again', async () => {
    vaultMock.actions.revealSecretBundle.mockResolvedValue({ secret: 'hunter2-hunter2', secretFields: [], totp: null });
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    expect(screen.queryByText('hunter2-hunter2')).toBeNull();

    await act(async () => {
      fireEvent.press(screen.getByLabelText('Reveal Password'));
    });
    expect(vaultMock.actions.revealSecretBundle).toHaveBeenCalledWith('gh');
    expect(await screen.findByText('hunter2-hunter2')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByLabelText('Hide Password'));
    });
    expect(screen.queryByText('hunter2-hunter2')).toBeNull();
  });

  it('a cancelled reveal (null) shows nothing', async () => {
    vaultMock.actions.revealSecretBundle.mockResolvedValue(null);
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Reveal Password'));
    });
    expect(screen.queryByLabelText('Hide Password')).toBeNull();
  });

  it('revealed values are dropped when the vault locks (lockVersion changes)', async () => {
    vaultMock.actions.revealSecretBundle.mockResolvedValue({ secret: 'hunter2-hunter2', secretFields: [], totp: null });
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Reveal Password'));
    });
    await screen.findByText('hunter2-hunter2');
    act(() => vaultMock.set({ lockVersion: 1 }));
    expect(screen.queryByText('hunter2-hunter2')).toBeNull();
    expect(screen.getByLabelText('Reveal Password')).toBeTruthy();
  });

  it('copy password and copy username call the actions', async () => {
    vaultMock.actions.copySecret.mockResolvedValue(true);
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Copy password'));
    });
    expect(vaultMock.actions.copySecret).toHaveBeenCalledWith('gh');
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Copy username'));
    });
    expect(vaultMock.actions.copyUsername).toHaveBeenCalledWith('gh');
  });

  it('clears the "New" marker through markEntryReviewed when needsReview is set', async () => {
    vaultMock.reset({ entries: [{ ...login, needsReview: true }] });
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    expect(vaultMock.actions.markEntryReviewed).toHaveBeenCalledWith('gh');
  });

  it('does not call markEntryReviewed for an entry that is already reviewed', async () => {
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    expect(vaultMock.actions.markEntryReviewed).not.toHaveBeenCalled();
  });

  it('delete asks for confirmation with Alert.alert before calling deleteSecret', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    vaultMock.actions.deleteSecret.mockResolvedValue(true);
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    fireEvent.press(screen.getByLabelText('Delete login'));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(vaultMock.actions.deleteSecret).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    await act(async () => {
      buttons.find((b) => b.text === 'Delete')?.onPress?.();
    });
    expect(vaultMock.actions.deleteSecret).toHaveBeenCalledWith('gh');
    alert.mockRestore();
  });
});
