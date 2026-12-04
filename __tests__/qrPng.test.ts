import QRCode from 'qrcode';
import { inflateSync } from 'zlib';
import { qrPngBase64, qrPngBytes } from '../src/utils/qrPng';
import { wifiQrFileName } from '../src/utils/wifiShare';
import { wifiDetails } from '../src/vault/vaultHelpers';

jest.mock('expo-file-system/legacy', () => ({}));

const PAYLOAD = 'WIFI:T:WPA;S:Home WiFi;P:correct horse;;';

function chunks(png: Buffer) {
  const out: { type: string; data: Buffer; crcOk: boolean }[] = [];
  let i = 8;
  while (i < png.length) {
    const len = png.readUInt32BE(i);
    const type = png.subarray(i + 4, i + 8).toString('latin1');
    const data = png.subarray(i + 8, i + 8 + len);
    const crc = png.readUInt32BE(i + 8 + len);
    out.push({ type, data, crcOk: crc32(png.subarray(i + 4, i + 8 + len)) === crc });
    i += 12 + len;
  }
  return out;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

describe('qrPng', () => {
  it('writes a valid 1-bit PNG whose pixels match the QR modules', () => {
    const png = Buffer.from(qrPngBytes(PAYLOAD));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const parts = chunks(png);
    expect(parts.map((p) => p.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(parts.every((p) => p.crcOk)).toBe(true);

    const width = parts[0].data.readUInt32BE(0);
    expect(parts[0].data.readUInt32BE(4)).toBe(width);
    expect(parts[0].data[8]).toBe(1); // bit depth
    expect(parts[0].data[9]).toBe(0); // greyscale

    const raw = inflateSync(parts[1].data); // also checks the zlib/adler framing
    const rowBytes = Math.ceil(width / 8);
    expect(raw.length).toBe((rowBytes + 1) * width);

    const qr = QRCode.create(PAYLOAD, { errorCorrectionLevel: 'M' });
    const n = qr.modules.size;
    const scale = width / (n + 8);
    expect(Number.isInteger(scale)).toBe(true);
    const black = (x: number, y: number) =>
      ((raw[y * (rowBytes + 1) + 1 + (x >> 3)] >> (7 - (x & 7))) & 1) === 0;
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        const x = (c + 4) * scale + Math.floor(scale / 2);
        const y = (r + 4) * scale + Math.floor(scale / 2);
        expect(black(x, y)).toBe(Boolean(qr.modules.get(r, c)));
      }
    }
    // Quiet zone is white.
    expect(black(0, 0)).toBe(false);
  });

  it('base64-encodes the same bytes', () => {
    expect(qrPngBase64(PAYLOAD)).toBe(Buffer.from(qrPngBytes(PAYLOAD)).toString('base64'));
  });
});

describe('wifi helpers', () => {
  it('reads network name and security, defaulting to WPA', () => {
    expect(wifiDetails({ kind: 'wifi', fields: [{ key: 'ssid', value: 'Home' }] })).toEqual({
      ssid: 'Home',
      security: 'WPA',
    });
    expect(
      wifiDetails({ kind: 'wifi', fields: [{ key: 'ssid', value: 'Cafe' }, { key: 'security', value: 'nopass' }] }),
    ).toEqual({ ssid: 'Cafe', security: 'nopass' });
    expect(wifiDetails({ kind: 'wifi', fields: [] })).toBeNull();
    expect(wifiDetails({ kind: 'login', fields: [{ key: 'ssid', value: 'x' }] })).toBeNull();
  });

  it('makes a safe file name that still names the network', () => {
    expect(wifiQrFileName('Home Net')).toBe('Wi-Fi Home Net.png');
    expect(wifiQrFileName('../../etc/passwd')).toBe('Wi-Fi ______etc_passwd.png');
    expect(wifiQrFileName('☕')).toBe('Wi-Fi _.png');
    expect(wifiQrFileName('   ')).toBe('Wi-Fi network.png');
  });
});
