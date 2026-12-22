/**
 * UTF-8 bytes -> string. Uses the global TextDecoder when the runtime has one; otherwise
 * decodes here, so restoring a backup never depends on that global existing in Hermes.
 * Invalid sequences become U+FFFD, like TextDecoder's default (non-fatal) mode.
 */
export function utf8Decode(bytes: Uint8Array): string {
  if (typeof TextDecoder === 'function') {
    return new TextDecoder().decode(bytes);
  }
  return utf8DecodeFallback(bytes);
}

/** Exported for tests. The WHATWG Encoding "UTF-8 decoder" algorithm (replacement mode). */
export function utf8DecodeFallback(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk: number[] = [];
  const emit = (code: number) => {
    if (code > 0xffff) {
      const c = code - 0x10000;
      chunk.push(0xd800 + (c >> 10), 0xdc00 + (c & 0x3ff));
    } else {
      chunk.push(code);
    }
    if (chunk.length >= 8192) {
      parts.push(String.fromCharCode(...chunk));
      chunk = [];
    }
  };

  let codePoint = 0;
  let needed = 0;
  let seen = 0;
  let lower = 0x80;
  let upper = 0xbf;
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (needed === 0) {
      i += 1;
      if (b <= 0x7f) emit(b);
      else if (b >= 0xc2 && b <= 0xdf) {
        needed = 1;
        codePoint = b & 0x1f;
      } else if (b >= 0xe0 && b <= 0xef) {
        if (b === 0xe0) lower = 0xa0;
        if (b === 0xed) upper = 0x9f;
        needed = 2;
        codePoint = b & 0x0f;
      } else if (b >= 0xf0 && b <= 0xf4) {
        if (b === 0xf0) lower = 0x90;
        if (b === 0xf4) upper = 0x8f;
        needed = 3;
        codePoint = b & 0x07;
      } else emit(0xfffd);
      continue;
    }
    if (b < lower || b > upper) {
      // Don't consume this byte: it is re-read as the start of the next sequence.
      codePoint = needed = seen = 0;
      lower = 0x80;
      upper = 0xbf;
      emit(0xfffd);
      continue;
    }
    i += 1;
    lower = 0x80;
    upper = 0xbf;
    codePoint = (codePoint << 6) | (b & 0x3f);
    seen += 1;
    if (seen === needed) {
      emit(codePoint);
      codePoint = needed = seen = 0;
    }
  }
  if (needed !== 0) emit(0xfffd); // truncated at the end
  if (chunk.length > 0) parts.push(String.fromCharCode(...chunk));
  return parts.join('');
}
