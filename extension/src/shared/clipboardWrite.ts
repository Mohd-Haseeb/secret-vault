/**
 * Writes to the clipboard from a document nobody is looking at. A copy event handler sets the
 * text (needs no selection or focus); writing without a user gesture works because the
 * extension has the clipboardWrite permission.
 */
export function writeWithCopyEvent(text: string): boolean {
  const onCopy = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
  };
  document.addEventListener('copy', onCopy);
  try {
    return document.execCommand('copy');
  } finally {
    document.removeEventListener('copy', onCopy);
  }
}
