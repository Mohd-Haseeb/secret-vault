import QRCode from 'qrcode';
import { bytesToBase64 } from './base64';

/**
 * Encodes a QR code as a black-and-white PNG, in plain JS so sharing a Wi-Fi QR
 * needs no view-snapshot native module. 1-bit greyscale, uncompressed ("stored")
 * deflate blocks: a ~600 px QR is about 45 KB, small enough for any share target.
 */

const QUIET_ZONE = 4;
/** Target width; the module size is rounded so modules stay whole pixels. */
const TARGET_PX = 600;

let crcTable: Uint32Array | null = null;

function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** zlib stream made of stored (uncompressed) deflate blocks. */
function zlibStored(raw: Uint8Array): Uint8Array {
  const MAX = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / MAX));
  const out = new Uint8Array(2 + blocks * 5 + raw.length + 4);
  let o = 0;
  out[o++] = 0x78; // CMF: deflate, 32K window
  out[o++] = 0x01; // FLG: no dictionary, check bits
  for (let i = 0; i < blocks; i += 1) {
    const start = i * MAX;
    const len = Math.min(MAX, raw.length - start);
    out[o++] = i === blocks - 1 ? 1 : 0; // BFINAL, BTYPE=00
    out[o++] = len & 0xff;
    out[o++] = len >>> 8;
    out[o++] = ~len & 0xff;
    out[o++] = (~len >>> 8) & 0xff;
    out.set(raw.subarray(start, start + len), o);
    o += len;
  }
  const adler = adler32(raw);
  out[o++] = adler >>> 24;
  out[o++] = (adler >>> 16) & 0xff;
  out[o++] = (adler >>> 8) & 0xff;
  out[o++] = adler & 0xff;
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/** PNG bytes for `value` as a QR code (black on white, with a quiet zone). */
export function qrPngBytes(value: string): Uint8Array {
  const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const count = n + QUIET_ZONE * 2;
  const scale = Math.max(4, Math.round(TARGET_PX / count));
  const size = count * scale;
  const rowBytes = Math.ceil(size / 8);

  // Each scanline: filter byte 0, then 1 bit per pixel (1 = white).
  const raw = new Uint8Array((rowBytes + 1) * size).fill(0xff);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (rowBytes + 1);
    raw[rowStart] = 0;
    const r = Math.floor(y / scale) - QUIET_ZONE;
    if (r < 0 || r >= n) continue;
    for (let x = 0; x < size; x += 1) {
      const c = Math.floor(x / scale) - QUIET_ZONE;
      if (c >= 0 && c < n && qr.modules.get(r, c)) {
        raw[rowStart + 1 + (x >> 3)] &= ~(0x80 >> (x & 7));
      }
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, size);
  ihdrView.setUint32(4, size);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // greyscale
  // compression 0, filter 0, interlace 0

  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

export function qrPngBase64(value: string): string {
  return bytesToBase64(qrPngBytes(value));
}
