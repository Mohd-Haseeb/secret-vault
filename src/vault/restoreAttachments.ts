/**
 * Writes the attached files of restored entries back to the phone. Each file is opened with its
 * key before it is trusted; a missing or damaged one is left out and counted, and its entry is
 * restored without it. Failing to write is different: it throws, so nothing is half imported.
 */
import {
  base64ByteLength,
  openSealedAttachment,
  sealAttachment,
  sealedLength,
} from '../backup/attachmentCrypto';
import { type BackupFile, sealedAttachment } from '../backup/backupCrypto';
import type { BackupAttachment, BackupEntry } from '../backup/backupData';
import {
  newAttachmentId,
  readSealedFile,
  safeFileName,
  writeSealedFile,
} from '../storage/attachmentFiles';
import { loadAttachmentKeys, saveAttachmentKeys } from '../storage/vaultStorage';
import type { AttachmentMeta, SecretSummary } from '../types';
import {
  attachmentBytes,
  isAttachmentId,
  MAX_ATTACHMENT_BYTES,
  MAX_VAULT_ATTACHMENT_BYTES,
} from './attachmentLimits';

export type RestoredAttachments = {
  /** Attachment metadata by entry id, only for entries that end up with files. */
  byEntry: Map<string, AttachmentMeta[]>;
  /** Missing or damaged in the backup. */
  failed: number;
  /** Intact, but over the limit for all files together. */
  overLimit: number;
};

type Opened = { sealed: string; plain: string };

async function openFromBackup(file: BackupFile, item: BackupAttachment): Promise<Opened | null> {
  if (
    !isAttachmentId(item.id) ||
    !Number.isInteger(item.size) ||
    item.size < 0 ||
    item.size > MAX_ATTACHMENT_BYTES
  ) {
    return null;
  }
  const sealed = sealedAttachment(file, item.id);
  if (sealed === undefined || sealed.length !== sealedLength(item.size)) return null;
  try {
    const plain = await openSealedAttachment(item.id, item.key, sealed);
    return base64ByteLength(plain) === item.size ? { sealed, plain } : null;
  } catch {
    return null;
  }
}

/**
 * `incoming` are the entries about to be written; `active` and `trashed` what the vault holds.
 * An incoming entry may replace one in Recently deleted, whose files are kept.
 */
export async function restoreAttachments(
  incoming: readonly BackupEntry[],
  file: BackupFile,
  active: readonly SecretSummary[],
  trashed: readonly SecretSummary[],
): Promise<RestoredAttachments> {
  const vault = [...active, ...trashed];
  const owner = new Map<string, string>();
  for (const entry of vault) {
    for (const item of entry.attachments ?? []) owner.set(item.id, entry.id);
  }
  let total = attachmentBytes(vault);
  const byEntry = new Map<string, AttachmentMeta[]>();
  const written = new Set<string>();
  let failed = 0;
  let overLimit = 0;

  for (const entry of incoming) {
    const entryId = entry.summary.id;
    const previous = trashed.find((item) => item.id === entryId)?.attachments ?? [];
    const list = [...previous];
    const keys: Record<string, string> = {};
    for (const item of entry.attachments ?? []) {
      const own = previous.some((meta) => meta.id === item.id);
      const opened = await openFromBackup(file, item);
      if (!opened) {
        // A copy already on the phone stays listed; it just isn't replaced.
        if (!own) failed += 1;
        continue;
      }
      if (!own && total + item.size > MAX_VAULT_ATTACHMENT_BYTES) {
        overLimit += 1;
        continue;
      }
      let { id, key } = item;
      let { sealed } = opened;
      // The id belongs to another entry's file: seal it again under a new one.
      if (written.has(id) || (owner.has(id) && owner.get(id) !== entryId)) {
        id = newAttachmentId();
        ({ key, sealed } = await sealAttachment(id, opened.plain));
      }
      // The phone's own good copy is left alone: writing over it could fail halfway.
      if (!own || (await readSealedFile(id).catch(() => null)) !== sealed) {
        await writeSealedFile(id, sealed);
      }
      written.add(id);
      keys[id] = key;
      const meta: AttachmentMeta = {
        id,
        name: safeFileName(item.name),
        mime: item.mime,
        size: item.size,
        addedAt: item.addedAt,
      };
      const at = list.findIndex((existing) => existing.id === id);
      if (at >= 0) list[at] = meta;
      else {
        list.push(meta);
        total += item.size;
      }
    }
    if (Object.keys(keys).length > 0) {
      // Also for an entry the vault doesn't list: after an index repair its keys may still be here,
      // for files newer than this backup.
      const stored = await loadAttachmentKeys(entryId, { strict: true });
      await saveAttachmentKeys(entryId, { ...stored, ...keys });
    }
    if (list.length > 0) byEntry.set(entryId, list);
  }
  return { byEntry, failed, overLimit };
}
