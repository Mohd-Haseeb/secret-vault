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
      return new AESSealedData(toBuf(iv), toBuf(ct), toBuf(tag));
    }
    async iv(enc) {
      return enc === 'base64' ? this.ivB.toString('base64') : new Uint8Array(this.ivB);
    }
    async tag(enc) {
      return enc === 'base64' ? this.tagB.toString('base64') : new Uint8Array(this.tagB);
    }
    async ciphertext(o) {
      const b = o.includeTag ? Buffer.concat([this.ct, this.tagB]) : this.ct;
      return o.encoding === 'base64' ? b.toString('base64') : new Uint8Array(b);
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
      const ct = Buffer.concat([c.update(Buffer.from(pt)), c.final()]);
      return new AESSealedData(iv, ct, c.getAuthTag());
    },
    aesDecryptAsync: async (sealed, key, opts) => {
      const d = nodeCrypto.createDecipheriv('aes-256-gcm', key.raw, sealed.ivB);
      d.setAAD(Buffer.from(opts.additionalData));
      d.setAuthTag(sealed.tagB);
      return new Uint8Array(Buffer.concat([d.update(sealed.ct), d.final()]));
    },
  };
})();
