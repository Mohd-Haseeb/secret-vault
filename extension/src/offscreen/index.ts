// Offscreen document (Chrome), opened by the worker for one clipboard job: it asks for the job
// as soon as it loads (no message to race with), does it and reports back; the worker then
// closes it.
import { writeWithCopyEvent as write } from '../shared/clipboardWrite';
import type { ClipboardJob, OffscreenMessage } from '../shared/messages';

async function main() {
  const ask: OffscreenMessage = { target: 'worker', type: 'clipboard-job' };
  const job = (await chrome.runtime.sendMessage(ask).catch(() => null)) as ClipboardJob | null;
  let ok = false;
  if (job?.action === 'copy') ok = write(job.text);
  else if (job?.action === 'clear') ok = write('');
  const done: OffscreenMessage = { target: 'worker', type: 'clipboard-done', ok };
  // The worker closes this document right after; a rejection then is expected.
  await chrome.runtime.sendMessage(done).catch(() => undefined);
}

void main();
