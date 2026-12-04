import { SecretSummary } from '../types';
import { parseImportText } from './formats';
import { planImport, SKIP_REASON_TEXT, ImportPlan } from './plan';
import { ImportPreview, ImportSkipReason, ParsedImport } from './types';

export { detectDelimiter, parseCsv } from './csv';
export { detectCsvSource, detectImportSource, IMPORT_SOURCES, importSourceName, parseImportText } from './formats';
export { normalizeTotpInput, websitesFromUrls } from './normalize';
export { itemToDraft, planImport, SKIP_REASON_TEXT } from './plan';
export type { ImportPlan } from './plan';
export * from './types';

/** Builds the preview counts the UI shows (no secrets in it). */
export function buildPreview(parsed: ParsedImport, plan: ImportPlan): ImportPreview {
  const skipped = (Object.keys(parsed.skipped) as ImportSkipReason[])
    .filter((reason) => parsed.skipped[reason] > 0)
    .map((reason) => ({ reason: SKIP_REASON_TEXT[reason], count: parsed.skipped[reason] }));
  return {
    source: parsed.source,
    logins: plan.logins,
    notes: plan.notes,
    cards: plan.cards,
    sshKeys: plan.sshKeys,
    banks: plan.banks,
    duplicates: plan.duplicates,
    skipped,
    skippedTotal: skipped.reduce((sum, item) => sum + item.count, 0),
    droppedFields: parsed.droppedFields,
    invalidTotp: parsed.invalidTotp,
    importable: plan.toSave.length,
  };
}

/** Parse + plan in one step (pure). */
export function prepareImport(
  text: string,
  existing: readonly SecretSummary[],
  source?: ParsedImport['source'],
): { parsed: ParsedImport; plan: ImportPlan; preview: ImportPreview } {
  const parsed = parseImportText(text, source);
  const plan = planImport(parsed, existing);
  return { parsed, plan, preview: buildPreview(parsed, plan) };
}

/** Preview for a file whose format wasn't recognised: the user picks the source. */
export function emptyPreview(): ImportPreview {
  return {
    source: null,
    logins: 0,
    notes: 0,
    cards: 0,
    sshKeys: 0,
    banks: 0,
    duplicates: 0,
    skipped: [],
    skippedTotal: 0,
    droppedFields: 0,
    invalidTotp: 0,
    importable: 0,
  };
}
