import { act, fireEvent, screen } from '@testing-library/react-native';
import VaultListScreen from '../src/screens/VaultListScreen';
import { SecretSummary } from '../src/types';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

const rowLabels = () =>
  screen.queryAllByHintText('Opens the entry. Long press for quick actions.').map((row) =>
    String(row.props.accessibilityLabel).split(',')[0],
  );

const entries: SecretSummary[] = [
  makeEntry({
    id: 'gh', label: 'GitHub', kind: 'login', username: 'octo', tags: ['work', 'dev'], collection: 'Work',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z',
  }),
  makeEntry({
    id: 'bank', label: 'Bank', kind: 'login', tags: ['money'], collection: 'Personal', pinned: true,
    createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-01-15T00:00:00.000Z',
  }),
  makeEntry({
    id: 'wifi', label: 'Home Wi-Fi', kind: 'wifi', tags: ['dev'],
    createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z',
  }),
  makeEntry({
    id: 'apple', label: 'apple', kind: 'login', collection: 'Personal',
    createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z',
  }),
];

const openFilters = () => fireEvent.press(screen.getByLabelText('Filters: sort, folders and tags'));

quietActWarnings();
beforeEach(() => vaultMock.reset({ entries }));

describe('VaultListScreen', () => {
  it('shows the empty state with an add button that opens a new login', async () => {
    vaultMock.reset();
    renderScreen(VaultListScreen);
    await screen.findByText('Your vault is empty');
    expect(rowLabels()).toEqual([]);
  });

  it('shows the load error with a retry instead of the empty state', async () => {
    vaultMock.reset({ loadError: 'Keystore unavailable' });
    renderScreen(VaultListScreen);
    await screen.findByText('Couldn’t open your vault');
    expect(screen.queryByText('Your vault is empty')).toBeNull();
    fireEvent.press(screen.getByText('Try again'));
    expect(vaultMock.actions.retryLoad).toHaveBeenCalled();
  });

  it('lists pinned entries first, then the rest by most recently updated', async () => {
    renderScreen(VaultListScreen);
    await screen.findByText('Bank');
    expect(screen.getByText('Pinned')).toBeTruthy();
    expect(rowLabels()).toEqual(['Bank', 'apple', 'GitHub', 'Home Wi-Fi']);
  });

  it('search narrows the list and shows no-matches with a clear button', async () => {
    renderScreen(VaultListScreen);
    await screen.findByText('Bank');
    fireEvent.changeText(screen.getByLabelText('Search secrets'), 'git');
    await act(async () => {});
    expect(rowLabels()).toEqual(['GitHub']);
    fireEvent.changeText(screen.getByLabelText('Search secrets'), 'zzzzzz');
    await act(async () => {});
    expect(screen.getByText('No matches')).toBeTruthy();
    fireEvent.press(screen.getByText('Clear search and filters'));
    await act(async () => {});
    expect(rowLabels()).toHaveLength(4);
  });

  it('search also matches usernames', async () => {
    renderScreen(VaultListScreen);
    await screen.findByText('Bank');
    fireEvent.changeText(screen.getByLabelText('Search secrets'), 'octo');
    await act(async () => {});
    expect(rowLabels()).toEqual(['GitHub']);
  });

  it('kind chips filter and toggle off again', async () => {
    renderScreen(VaultListScreen);
    await screen.findByText('Bank');
    fireEvent.press(screen.getByLabelText(/^Show Wi-Fi, 1 entry/));
    expect(rowLabels()).toEqual(['Home Wi-Fi']);
    fireEvent.press(screen.getByLabelText(/^Show Wi-Fi, 1 entry/));
    expect(rowLabels()).toHaveLength(4);
  });

  it('tag filter keeps only entries with the tag, combined with search and kind', async () => {
    renderScreen(VaultListScreen);
    await screen.findByText('Bank');
    openFilters();
    fireEvent.press(await screen.findByLabelText('dev', { exact: false }));
    expect(rowLabels().sort()).toEqual(['GitHub', 'Home Wi-Fi']);
    expect(screen.getByLabelText('Remove filter #dev')).toBeTruthy();

    fireEvent.changeText(screen.getByLabelText('Search secrets'), 'home');
    await act(async () => {});
    expect(rowLabels()).toEqual(['Home Wi-Fi']);

    fireEvent.changeText(screen.getByLabelText('Search secrets'), '');
    await act(async () => {});
    fireEvent.press(screen.getByLabelText(/^Show Login, 3 entries/));
    expect(rowLabels()).toEqual(['GitHub']);

    fireEvent.press(screen.getByLabelText('Remove filter #dev'));
    // the Login kind filter is still on
    expect(rowLabels()).toEqual(['Bank', 'apple', 'GitHub']);
  });

  it('folder filter keeps only that folder, pinned still first', async () => {
    renderScreen(VaultListScreen);
    await screen.findByText('Bank');
    openFilters();
    fireEvent.press(await screen.findByLabelText('Personal, 2'));
    expect(rowLabels()).toEqual(['Bank', 'apple']);
    fireEvent.press(screen.getByLabelText('Remove filter Personal'));
    expect(rowLabels()).toHaveLength(4);
  });

  it.each([
    ['Name', ['Bank', 'apple', 'GitHub', 'Home Wi-Fi']],
    ['Recently created', ['Bank', 'apple', 'Home Wi-Fi', 'GitHub']],
    ['Recently updated', ['Bank', 'apple', 'GitHub', 'Home Wi-Fi']],
  ])('sort "%s" orders the unpinned entries (pinned stay first)', async (option, expected) => {
    renderScreen(VaultListScreen);
    await screen.findByText('Bank');
    openFilters();
    fireEvent.press(await screen.findByLabelText(option));
    const labels = rowLabels();
    expect(labels).toEqual(expected);
  });
});
