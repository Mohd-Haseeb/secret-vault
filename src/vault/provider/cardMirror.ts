import {
  isCardAutofillSupported,
  listAutofillCards,
  removeAutofillCard,
  upsertAutofillCard,
  type AutofillCard,
} from '../../../modules/vault-autofill';
import { loadProtectedSecretValue, loadSecretFields } from '../../storage/vaultStorage';
import type { SecretSummary } from '../../types';
import { resolveEntryKind } from '../templates';
import { warn } from './helpers';
import type { VaultCore } from './types';

/**
 * Keeps the native copy of payment cards (Settings → Autofill → Fill payment cards) equal to
 * the vault. Only number, expiry, name and security code are copied; never the PIN, custom
 * fields or notes.
 */

export type CardMirrorCore = Pick<VaultCore, 'entriesRef' | 'settingsRef' | 'loadErrorRef'>;

let queue: Promise<unknown> = Promise.resolve();

/**
 * Every change to the native card store goes through here, one at a time, so a copy still
 * being read can't land after the card was deleted or the switch turned off.
 */
export function inCardQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

export function isCardEntry(entry: SecretSummary): boolean {
  return !entry.deletedAt && resolveEntryKind(entry) === 'card';
}

export function cardsAreMirrored({ settingsRef }: CardMirrorCore): boolean {
  return !!settingsRef.current.autofillEnabled && !!settingsRef.current.autofillCards;
}

function field(entry: SecretSummary, key: string): string {
  return entry.fields?.find((item) => item.key === key)?.value ?? '';
}

/** Changes whenever something the native copy holds may have changed. Metadata only. */
export function cardRevision(entry: SecretSummary): string {
  return JSON.stringify([entry.updatedAt, entry.label, field(entry, 'holder'), field(entry, 'expiry')]);
}

/** Strict reads: throws rather than copying a card with a value silently missing. */
export async function readAutofillCard(
  entry: SecretSummary,
  knownNumber?: string,
): Promise<AutofillCard | null> {
  const [number, secretFields] = await Promise.all([
    knownNumber ?? loadProtectedSecretValue(entry.id, { strict: true }),
    loadSecretFields(entry.id, { strict: true }),
  ]);
  if (!number?.trim()) return null;
  return {
    id: entry.id,
    label: entry.label,
    number,
    holder: field(entry, 'holder'),
    expiry: field(entry, 'expiry'),
    cvv: secretFields.find((item) => item.key === 'cvv')?.value ?? '',
    revision: cardRevision(entry),
  };
}

async function mirrorOne(core: CardMirrorCore, entry: SecretSummary, knownNumber?: string) {
  try {
    const card = await readAutofillCard(entry, knownNumber);
    // Re-checked: the switch or the entry may have changed while reading.
    if (!cardsAreMirrored(core)) return;
    if (card && core.entriesRef.current.some((item) => item.id === entry.id)) {
      await upsertAutofillCard(card);
    } else {
      await removeAutofillCard(entry.id);
    }
  } catch (error) {
    warn('Failed to sync a card to autofill', error);
    // A stale copy must not keep filling.
    await removeAutofillCard(entry.id).catch((removeError: unknown) =>
      warn('Failed to remove a card from autofill', removeError),
    );
  }
}

/** One saved entry: copies it when it is a card, removes it when it stopped being one. */
export function mirrorCard(core: CardMirrorCore, summary: SecretSummary, secret: string) {
  return inCardQueue(async () => {
    if (!cardsAreMirrored(core)) return;
    if (isCardEntry(summary)) {
      await mirrorOne(core, summary, secret);
    } else {
      await removeAutofillCard(summary.id);
    }
  });
}

export function unmirrorCard(core: CardMirrorCore, id: string) {
  return inCardQueue(async () => {
    if (cardsAreMirrored(core)) await removeAutofillCard(id);
  });
}

/**
 * Brings the whole native card store in line with the vault: create, edit, delete, trash,
 * restore, undo, backup restore, import and repairs all end up here. Only cards whose
 * revision differs are read, so an unchanged vault costs one metadata listing.
 */
export function reconcileCards(core: CardMirrorCore) {
  return inCardQueue(async () => {
    // An unreadable index is not an empty vault.
    if (!cardsAreMirrored(core) || core.loadErrorRef.current !== null || !isCardAutofillSupported()) {
      return;
    }
    const stored = new Map((await listAutofillCards()).map((card) => [card.id, card.revision]));
    const cards = core.entriesRef.current.filter(isCardEntry);
    for (const entry of cards) {
      if (stored.get(entry.id) !== cardRevision(entry)) {
        await mirrorOne(core, entry);
      }
      stored.delete(entry.id);
    }
    for (const id of stored.keys()) {
      await removeAutofillCard(id);
    }
  });
}
