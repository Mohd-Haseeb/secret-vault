/** Builds Google Authenticator export URIs (protobuf by hand) for tests. */
export function varint(value: number): number[] {
  let v = BigInt.asUintN(64, BigInt(value));
  const out: number[] = [];
  do {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    out.push(v > 0n ? byte | 0x80 : byte);
  } while (v > 0n);
  return out;
}

export const intField = (field: number, value: number) => [...varint(field << 3), ...varint(value)];
export const bytesField = (field: number, bytes: ArrayLike<number>) => [
  ...varint((field << 3) | 2),
  ...varint(bytes.length),
  ...Array.from(bytes),
];
const text = (value: string) => Array.from(Buffer.from(value, 'utf8'));

export type TestAccount = {
  secret?: ArrayLike<number>;
  name?: string;
  issuer?: string;
  algorithm?: number;
  digits?: number;
  type?: number;
  counter?: number;
};

/** "Hello!\xDE\xAD\xBE\xEF" is JBSWY3DPEHPK3PXP in base32. */
export const HELLO = [72, 101, 108, 108, 111, 33, 0xde, 0xad, 0xbe, 0xef];

export function account(a: TestAccount): number[] {
  return [
    ...bytesField(1, a.secret ?? HELLO),
    ...(a.name !== undefined ? bytesField(2, text(a.name)) : []),
    ...(a.issuer !== undefined ? bytesField(3, text(a.issuer)) : []),
    ...(a.algorithm !== undefined ? intField(4, a.algorithm) : []),
    ...(a.digits !== undefined ? intField(5, a.digits) : []),
    ...(a.type !== undefined ? intField(6, a.type) : []),
    ...(a.counter !== undefined ? intField(7, a.counter) : []),
  ];
}

export type TestBatch = { size?: number; index?: number; id?: number };

export function payload(accounts: TestAccount[], batch: TestBatch = {}): number[] {
  return [
    ...accounts.flatMap((a) => bytesField(1, account(a))),
    ...intField(2, 1),
    ...(batch.size !== undefined ? intField(3, batch.size) : []),
    ...(batch.index !== undefined ? intField(4, batch.index) : []),
    ...(batch.id !== undefined ? intField(5, batch.id) : []),
  ];
}

export const toUri = (bytes: number[]) =>
  `otpauth-migration://offline?data=${encodeURIComponent(Buffer.from(bytes).toString('base64'))}`;

export const exportUri = (accounts: TestAccount[], batch?: TestBatch) => toUri(payload(accounts, batch));
