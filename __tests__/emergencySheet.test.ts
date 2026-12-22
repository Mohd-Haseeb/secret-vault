import { buildEmergencySheetHtml, emergencySheetContent, paperForLocale } from '../src/vault/emergencySheet';
import { generateTransferCode, normalizeTransferCode } from '../src/vault/transferCode';

jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));

describe('emergency sheet', () => {
  it('escapes every inserted value and loads nothing from outside', () => {
    const html = buildEmergencySheetHtml({ backupFolder: '<img src=x onerror="a">&\'', usesVaultPassword: false });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;');
    expect(html).not.toMatch(/https?:|<script|<link|@import|url\(/i);
  });

  it('asks for the vault password only when one is used, and names the folder when known', () => {
    const plain = emergencySheetContent({ backupFolder: null, usesVaultPassword: false });
    expect(plain.lines.join()).not.toContain('Vault password');
    expect(plain.backups).toContain('Write below');
    const full = emergencySheetContent({ backupFolder: 'Documents › Backups', usesVaultPassword: true });
    expect(full.lines.join()).toContain('Vault password');
    expect(full.backups).toContain('“Documents › Backups”');
    expect(full.warning).toContain('backup file can open everything');
  });

  it('picks the paper size from the locale', () => {
    expect(paperForLocale('en-US')).toBe('letter');
    expect(paperForLocale('de-DE')).toBe('a4');
    expect(paperForLocale(undefined)).toBe('a4');
  });
});

describe('transfer code', () => {
  it('is six plain words, and typing it loosely gives the same password', () => {
    for (let i = 0; i < 50; i += 1) {
      const words = generateTransferCode();
      expect(words).toHaveLength(6);
      for (const word of words) expect(word).toMatch(/^[a-z]+$/);
      const exact = words.join(' ');
      expect(normalizeTransferCode(`  ${exact.toUpperCase().replace(/ /g, '  ')} `)).toBe(exact);
      expect(normalizeTransferCode(words.join('-'))).toBe(exact);
      expect(normalizeTransferCode(words.join(' – '))).toBe(exact);
    }
    expect(normalizeTransferCode('correct horse battery')).toBeNull();
    expect(normalizeTransferCode('Tr0ub4dor & three more words here now')).toBeNull();
  });
});
