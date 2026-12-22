/**
 * Clipboard from the worker. Copies started in the popup are written by the popup itself (it
 * has the user's click); the worker writes only when nobody is looking at a page: the 2FA
 * code after a fill, and the auto-clear. Chrome's service worker can't touch the clipboard, so
 * each job opens an offscreen document, which asks for its job on load, does it and reports
 * back. Firefox runs the background as a page with a DOM, so it writes there itself.
 *
 * Like the app on Android, the clear is blind: checking that the value is still ours would
 * need the "read clipboard" permission, which we don't ask for.
 */
import { writeWithCopyEvent } from '../shared/clipboardWrite';
import type { ClipboardJob } from '../shared/messages';
import { readSettings } from './store';

export const CLIPBOARD_ALARM = 'clipboard-clear';
const DOC = 'offscreen.html';

let current: { job: ClipboardJob; done: (ok: boolean) => void } | null = null;
let chain: Promise<unknown> = Promise.resolve();

export async function scheduleClipboardClear(): Promise<number> {
  const { clipboardClearSeconds } = await readSettings();
  if (clipboardClearSeconds > 0) {
    await chrome.alarms.create(CLIPBOARD_ALARM, { when: Date.now() + clipboardClearSeconds * 1000 });
  }
  return clipboardClearSeconds;
}

/** The job for the offscreen document that just loaded (null when none is waiting). */
export function takeClipboardJob(): ClipboardJob | null {
  return current?.job ?? null;
}

/** The offscreen document's report. */
export function onClipboardDone(ok: boolean): void {
  current?.done(ok);
}

/** In the background page: the async API (it can write an empty string), else a copy event. */
async function writeHere(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return writeWithCopyEvent(text);
  }
}

async function runOne(job: ClipboardJob): Promise<boolean> {
  if (!chrome.offscreen) return writeHere(job.action === 'copy' ? job.text : '');
  const existing = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(DOC)],
  });
  if (existing.length > 0) await chrome.offscreen.closeDocument().catch(() => undefined);
  const result = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000);
    current = {
      job,
      done: (ok) => {
        clearTimeout(timer);
        resolve(ok);
      },
    };
  });
  try {
    await chrome.offscreen.createDocument({
      url: DOC,
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification:
        job.action === 'copy' ? 'Copy a 2FA code after filling a login' : 'Clear a copied password from the clipboard',
    });
    return await result;
  } finally {
    current = null;
    await chrome.offscreen.closeDocument().catch(() => undefined);
  }
}

/** One job at a time: there can be only one offscreen document. */
function run(job: ClipboardJob): Promise<boolean> {
  const next = chain.then(() => runOne(job));
  chain = next.catch(() => undefined);
  return next;
}

export function clearClipboard(): Promise<boolean> {
  return run({ action: 'clear' });
}

/** Writes `text` and schedules the auto-clear. Returns the clear delay, or null if the copy failed. */
export async function copyFromWorker(text: string): Promise<number | null> {
  if (!(await run({ action: 'copy', text }))) return null;
  return scheduleClipboardClear();
}
