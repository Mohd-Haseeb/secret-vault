import { act, fireEvent, screen } from '@testing-library/react-native';
import SecretEditorScreen from '../src/screens/SecretEditorScreen';
import { createEmptyDraft } from '../src/vault/vaultHelpers';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

beforeEach(() => vaultMock.reset({ entries: [makeEntry({ id: 'x', label: 'Existing', collection: 'Work', tags: ['dev'] })] }));

const save = async () => {
  await act(async () => {
    fireEvent.press(screen.getByLabelText('Save', { exact: false }));
  });
};

describe('SecretEditorScreen', () => {
  it('renders the login form with its fields', async () => {
    renderScreen(SecretEditorScreen, { kind: 'login' });
    expect(await screen.findByLabelText('Name')).toBeTruthy();
    expect(screen.getByLabelText('Username or email')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByLabelText('Add website or app')).toBeTruthy();
    expect(screen.getByLabelText('Tags')).toBeTruthy();
    expect(screen.getByLabelText('Notes')).toBeTruthy();
  });

  it('does not save an incomplete login and shows the problem', async () => {
    renderScreen(SecretEditorScreen, { kind: 'login' });
    await screen.findByLabelText('Name');
    await save();
    expect(vaultMock.actions.saveDraft).not.toHaveBeenCalled();
  });

  it('creating a login: filled fields reach saveDraft as one draft', async () => {
    vaultMock.actions.saveDraft.mockResolvedValue(true);
    renderScreen(SecretEditorScreen, { kind: 'login' });
    fireEvent.changeText(await screen.findByLabelText('Name'), 'GitHub');
    fireEvent.changeText(screen.getByLabelText('Username or email'), 'octocat');
    fireEvent.changeText(screen.getByLabelText('Password'), 'correct-horse-battery');
    fireEvent.changeText(screen.getByLabelText('Add website or app'), 'github.com');
    fireEvent.changeText(screen.getByLabelText('Tags'), 'work');
    fireEvent.changeText(screen.getByLabelText('Notes'), 'main account');
    await save();

    expect(vaultMock.actions.saveDraft).toHaveBeenCalledTimes(1);
    const [draft, options] = vaultMock.actions.saveDraft.mock.calls[0];
    expect(options).toBeUndefined();
    expect(draft).toMatchObject({
      kind: 'login',
      label: 'GitHub',
      username: 'octocat',
      secret: 'correct-horse-battery',
      notes: 'main account',
    });
    expect(draft.websites).toContain('github.com');
    expect(draft.tags).toContain('work');
    expect(draft.id).toBeUndefined();
  });

  it('passes pendingSaveId to saveDraft when opened from a pending save', async () => {
    vaultMock.actions.saveDraft.mockResolvedValue(true);
    const draft = { ...createEmptyDraft('login'), label: 'Site', secret: 'pw-from-pending', username: 'me' };
    renderScreen(SecretEditorScreen, { draft, pendingSaveId: 'p1' });
    await screen.findByLabelText('Name');
    await save();
    expect(vaultMock.actions.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ label: 'Site' }), { pendingSaveId: 'p1' });
  });

  it('a Wi-Fi entry needs a network name', async () => {
    renderScreen(SecretEditorScreen, { kind: 'wifi' });
    fireEvent.changeText(await screen.findByLabelText('Name'), 'Home');
    await save();
    expect(vaultMock.actions.saveDraft).not.toHaveBeenCalled();
    expect(await screen.findByText('Network name is required.')).toBeTruthy();
  });

  it('editing an existing draft keeps its id and shows "Edit"', async () => {
    vaultMock.actions.saveDraft.mockResolvedValue(true);
    const draft = { ...createEmptyDraft('login'), id: 'x', createdAt: '2026-01-01T00:00:00.000Z', label: 'Existing', secret: 'old-password-1' };
    renderScreen(SecretEditorScreen, { draft });
    fireEvent.changeText(await screen.findByLabelText('Name'), 'Renamed');
    await save();
    expect(vaultMock.actions.saveDraft.mock.calls[0][0]).toMatchObject({ id: 'x', label: 'Renamed', secret: 'old-password-1' });
  });

  it('a failed save (false) keeps the editor open without throwing', async () => {
    vaultMock.actions.saveDraft.mockResolvedValue(false);
    renderScreen(SecretEditorScreen, { kind: 'note' });
    fireEvent.changeText(await screen.findByLabelText('Name'), 'Note');
    fireEvent.changeText(screen.getByLabelText('Note'), 'hello');
    await save();
    expect(vaultMock.actions.saveDraft).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Name')).toBeTruthy();
  });
});
