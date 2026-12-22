// Writes a Bitwarden-format JSON export of FICTIONAL demo entries for Play Store screenshots.
// Import it in the Dev app (Settings -> Import from another app), then delete the file.
// Usage: node scripts/store-assets/make-demo-import.mjs [out.json]
import { writeFileSync } from 'node:fs';
const folders = ['Work', 'Personal', 'Finance', 'Home'].map((name, i) => ({ id: 'f' + i, name }));
const fid = (n) => folders.find((f) => f.name === n).id;
const login = (name, folder, username, password, uris, totp, fav = false) => ({ id: name, type: 1, name, folderId: fid(folder), favorite: fav, notes: null, login: { username, password, totp: totp || null, uris: uris.map((uri) => ({ uri })) } });
const items = [
  login('GitHub', 'Work', 'alex.morgan', 'v7#Qm!r2Lx9@pTz4', ['https://github.com'], 'otpauth://totp/GitHub:alex.morgan?secret=JBSWY3DPEHPK3PXP&issuer=GitHub', true),
  login('Proton Mail', 'Personal', 'alex@example.com', 'Harbor-Velvet-Quiet-Ember-42', ['https://proton.me'], 'otpauth://totp/Proton:alex@example.com?secret=KRSXG5CTMVRXEZLU&issuer=Proton', true),
  login('Northwind Bank', 'Finance', 'amorgan', 'R8$kd2!Vq0zWm#4e', ['https://northwindbank.com'], 'otpauth://totp/Northwind:amorgan?secret=MFRGGZDFMZTWQ2LK&issuer=Northwind%20Bank'),
  login('Streamly', 'Personal', 'alex@example.com', 'sunshine123', ['https://streamly.tv']),
  login('Shopwell', 'Personal', 'alex@example.com', 'Tq9!xLm2#Rv7zKp3', ['https://shopwell.com']),
  login('Teamchat', 'Work', 'alex.morgan@acme.dev', 'Lantern-Copper-Driftwood-17', ['https://teamchat.app'], 'otpauth://totp/Teamchat:alex?secret=ONSWG4TFOQYTEMZU&issuer=Teamchat'),
  login('Router admin', 'Home', 'admin', 'sunshine123', ['http://192.168.1.1']),
  login('FitClub', 'Personal', 'alexm', 'Zp4!rT8w#Lm2qV6s', ['https://fitclub.io']),
  login('Cloud Console', 'Work', 'alex@acme.dev', 'Nz3!kQ7v#Wp1rT9x', ['https://console.acme.dev'], 'otpauth://totp/Acme:alex?secret=GEZDGNBVGY3TQOJQ&issuer=Acme%20Cloud'),
  { id: 'card', type: 3, name: 'Travel Visa card', folderId: fid('Finance'), favorite: false, notes: null, card: { cardholderName: 'Alex Morgan', brand: 'Visa', number: '4111 1111 1111 1111', expMonth: '8', expYear: '2029', code: '123' } },
  { id: 'note', type: 2, name: 'Passport & ID numbers', folderId: fid('Personal'), favorite: false, notes: 'Passport: X1234567 (expires 2031)\nDriving licence: D-55-0192', secureNote: { type: 0 } },
];
writeFileSync(process.argv[2] ?? "demo-bitwarden.json", JSON.stringify({ encrypted: false, folders, items }, null, 2));
