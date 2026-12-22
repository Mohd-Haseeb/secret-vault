import type { AttachmentMeta } from '../types';

/** Attachment limits and metadata checks. Pure, so screens and storage share them. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** All entries together, Recently deleted included: every backup carries the active ones. */
export const MAX_VAULT_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_ENTRY = 20;

/** Ids become file names and secure-store map keys. */
const ATTACHMENT_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

export function isAttachmentId(value: unknown): value is string {
  return typeof value === 'string' && ATTACHMENT_ID.test(value);
}

function isAttachmentMeta(value: unknown): value is AttachmentMeta {
  const item = value as Partial<AttachmentMeta> | null;
  return (
    !!item &&
    typeof item === 'object' &&
    isAttachmentId(item.id) &&
    typeof item.name === 'string' &&
    typeof item.mime === 'string' &&
    typeof item.size === 'number' &&
    Number.isFinite(item.size) &&
    item.size >= 0 &&
    typeof item.addedAt === 'string'
  );
}

/** Valid metadata only, and never a `key` (keys live in secure storage); undefined when none. */
export function sanitizeAttachments(raw: unknown): AttachmentMeta[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.filter(isAttachmentMeta).map((item) => {
    const { key: _key, ...meta } = item as AttachmentMeta & { key?: unknown };
    return meta;
  });
  return list.length > 0 ? list : undefined;
}

export function attachmentBytes(entries: readonly { attachments?: AttachmentMeta[] }[]): number {
  let total = 0;
  for (const entry of entries) for (const file of entry.attachments ?? []) total += file.size;
  return total;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}
