/** Where exported backups wait to be read by the app they were shared with. */
const mockFs = new Map<string, string>();
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  documentDirectory: 'file:///doc/',
  getInfoAsync: async (uri: string) => ({
    exists: [...mockFs.keys()].some((key) => key.startsWith(uri)),
    size: mockFs.get(uri)?.length,
  }),
  makeDirectoryAsync: async () => undefined,
  readDirectoryAsync: async (dir: string) => [
    ...new Set([...mockFs.keys()].filter((key) => key.startsWith(dir)).map((key) => key.slice(dir.length).split('/')[0])),
  ],
  writeAsStringAsync: async (uri: string, text: string) => void mockFs.set(uri, text),
  readAsStringAsync: async (uri: string) => mockFs.get(uri),
  deleteAsync: async (uri: string) => {
    for (const key of [...mockFs.keys()]) if (key === uri || key.startsWith(uri.endsWith('/') ? uri : `${uri}/`)) mockFs.delete(key);
  },
}));

import { deleteBackupFile, readBackupFile, writeBackupFile } from '../src/backup/backupFile';
import { clearOldExports, EXPORT_KEEP_MS } from '../src/storage/attachmentCleanup';

describe('exported backup files', () => {
  const start = Date.parse('2026-12-22T12:00:00Z');
  let now = start;
  beforeEach(() => {
    mockFs.clear();
    now = start;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a second backup on the same day doesn’t touch the first while it may still be read', async () => {
    const first = await writeBackupFile('vault.svbackup', 'one');
    now += 5000;
    const second = await writeBackupFile('vault.svbackup', 'two');
    expect(first).not.toBe(second);
    expect(first).toMatch(/\/vault\.svbackup$/);
    expect(await readBackupFile(first)).toBe('one');
    expect(await readBackupFile(second)).toBe('two');
    await deleteBackupFile(second);
    expect([...mockFs.keys()]).toEqual([first]);
  });

  it('clears old ones, keeps recent ones, and leaves other files alone', async () => {
    mockFs.set('file:///cache/other.txt', 'x');
    await writeBackupFile('old.svbackup', 'old');
    now += EXPORT_KEEP_MS - 1;
    const recent = await writeBackupFile('new.svbackup', 'new');
    expect(mockFs.size).toBe(3);
    now += 1;
    await clearOldExports();
    expect([...mockFs.keys()].sort()).toEqual(['file:///cache/other.txt', recent].sort());
    // The clock was moved back: the age is unknown.
    now = start - 60_000;
    await clearOldExports();
    expect([...mockFs.keys()]).toEqual(['file:///cache/other.txt']);
  });

  it('deleting the picker’s copy removes only that file', async () => {
    mockFs.set('file:///cache/DocumentPicker/a.svbackup', 'a');
    mockFs.set('file:///cache/DocumentPicker/b.svbackup', 'b');
    await deleteBackupFile('file:///cache/DocumentPicker/a.svbackup');
    expect([...mockFs.keys()]).toEqual(['file:///cache/DocumentPicker/b.svbackup']);
  });
});
