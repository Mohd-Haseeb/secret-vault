import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Ids of Chrome-extension changes this vault has handled (applied or declined), so a changes
 * file seen again is not applied twice, and so backups can tell the extension which of its
 * changes are done (`handledChanges` in the backup payload). Ids only: nothing about entries.
 */
export const HANDLED_CHANGES_KEY = 'local-secret-vault.handledChanges';
/** Kept this long, which is far longer than a change waits in the extension. */
const KEEP_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_IDS = 2000;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

type Record = { id: string; at: number };

async function load(): Promise<Record[]> {
  try {
    const raw = await AsyncStorage.getItem(HANDLED_CHANGES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is Record =>
        !!r && typeof r === 'object' && typeof (r as Record).id === 'string' && ID_PATTERN.test((r as Record).id) &&
        typeof (r as Record).at === 'number',
    );
  } catch {
    return [];
  }
}

/** Handled ids, newest first (pruned by age and count). */
export async function loadHandledChangeIds(now: number = Date.now()): Promise<string[]> {
  return (await load())
    .filter((r) => now - r.at < KEEP_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_IDS)
    .map((r) => r.id);
}

export async function addHandledChangeIds(ids: readonly string[], now: number = Date.now()): Promise<void> {
  if (ids.length === 0) return;
  const records = (await load()).filter((r) => now - r.at < KEEP_MS);
  const known = new Set(records.map((r) => r.id));
  for (const id of ids) {
    if (ID_PATTERN.test(id) && !known.has(id)) records.push({ id, at: now });
  }
  records.sort((a, b) => b.at - a.at);
  await AsyncStorage.setItem(HANDLED_CHANGES_KEY, JSON.stringify(records.slice(0, MAX_IDS)));
}
