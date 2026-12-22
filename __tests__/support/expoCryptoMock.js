// Real AES-256-GCM through Node's crypto, shaped like expo-crypto's AES API.
/* eslint-disable */
module.exports = (() => {
  const nodeCrypto = require('crypto');
  const toBuf = (v) =>
    typeof v === 'string' ? Buffer.from(v, 'base64') : Buffer.from(v);
  class AESEncryptionKey {
    raw;
    constructor(raw) {
      this.raw = raw;
    }
    static async import(bytes) {
      return new AESEncryptionKey(Buffer.from(bytes));
    }
  }
  class AESSealedData {
    ct;
    tagB;
    constructor(ivB, ct, tagB) {
      this.ivB = ivB;
      this.ct = ct;
      this.tagB = tagB;
    }
    static fromParts(iv, ct, tag) {
      // Same contract as the native modules: iv and ciphertext may be base64 strings or
      // bytes, but the tag must be bytes or a tag length (Android Either<ByteArray, Int>,
      // iOS Either<Data, Int>). A string tag fails there, so it fails here too.
      if (typeof tag === 'string') {
        throw new TypeError('fromParts: tag must be a Uint8Array or a tag length, not a string');
      }
      if (tag === undefined || typeof tag === 'number') {
        const all = toBuf(ct);
        const len = tag ?? 16;
        return new AESSealedData(toBuf(iv), all.subarray(0, all.length - len), all.subarray(all.length - len));
      }
      return new AESSealedData(toBuf(iv), toBuf(ct), toBuf(tag));
    }
    static fromCombined(combined, config) {
      const all = toBuf(combined);
      const iv = config?.ivLength ?? 12;
      const tag = config?.tagLength ?? 16;
      return new AESSealedData(all.subarray(0, iv), all.subarray(iv, all.length - tag), all.subarray(all.length - tag));
    }
    async combined(enc) {
      const b = Buffer.concat([this.ivB, this.ct, this.tagB]);
      return enc === 'base64' ? b.toString('base64') : new Uint8Array(b);
    }
    async iv(enc) {
      return enc === 'base64' ? this.ivB.toString('base64') : new Uint8Array(this.ivB);
    }
    async tag(enc) {
      return enc === 'base64' ? this.tagB.toString('base64') : new Uint8Array(this.tagB);
    }
    async ciphertext(o) {
      const b = o.includeTag ? Buffer.concat([this.ct, this.tagB]) : this.ct;
      // Same contract as the native modules (Android and iOS, 58.0.9): the option is called
      // `outputFormat`; the documented `encoding` is ignored, so it returns bytes.
      return o.outputFormat === 'base64' ? b.toString('base64') : new Uint8Array(b);
    }
  }
  return {
    AESEncryptionKey,
    AESSealedData,
    getRandomBytes: (n) => new Uint8Array(nodeCrypto.randomBytes(n)),
    randomUUID: () => nodeCrypto.randomUUID(),
    aesEncryptAsync: async (pt, key, opts) => {
      const iv = nodeCrypto.randomBytes(opts.nonce.length);
      const c = nodeCrypto.createCipheriv('aes-256-gcm', key.raw, iv);
      c.setAAD(Buffer.from(opts.additionalData));
      const ct = Buffer.concat([c.update(toBuf(pt)), c.final()]);
      return new AESSealedData(iv, ct, c.getAuthTag());
    },
    aesDecryptAsync: async (sealed, key, opts) => {
      const d = nodeCrypto.createDecipheriv('aes-256-gcm', key.raw, sealed.ivB);
      d.setAAD(Buffer.from(opts.additionalData));
      d.setAuthTag(sealed.tagB);
      const out = Buffer.concat([d.update(sealed.ct), d.final()]);
      return opts.output === 'base64' ? out.toString('base64') : new Uint8Array(out);
    },
  };
})();
