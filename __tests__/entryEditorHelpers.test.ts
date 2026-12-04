import QRCode from 'qrcode';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  findEditorIssues,
  rankUsernames,
  usernameSuggestions,
  TOTP_ERROR,
  WEBSITE_ERROR,
} from '../src/components/entry/editorHelpers';
import { QR_QUIET_ZONE, qrModulesToPath } from '../src/components/entry/qrPath';
import { totpSpokenLabel, totpWindow } from '../src/components/entry/totpWindow';
import {
  getCachedGeneratorOptions,
  loadGeneratorOptions,
  resetGeneratorOptionsCacheForTests,
  sameGeneratorOptions,
  sanitizeGeneratorOptions,
  saveGeneratorOptions,
} from '../src/storage/generatorPrefs';
import { generateTotp } from '../src/vault/totp';
import { defaultPasswordOptions } from '../src/vault/vaultHelpers';

const base = {
  kind: 'login' as const,
  label: 'GitHub',
  duplicateLabel: false,
  needsPrimary: true,
  primaryLabel: 'Password',
  secret: 'hunter2',
  ssid: '',
  typedWebsiteInvalid: false,
  totpInvalid: false,
};

describe('findEditorIssues', () => {
  it('is empty for a valid draft', () => {
    expect(findEditorIssues(base)).toEqual([]);
  });

  it('lists issues in on-screen order, name first', () => {
    const issues = findEditorIssues({
      ...base,
      label: ' ',
      secret: '',
      typedWebsiteInvalid: true,
      totpInvalid: true,
    });
    expect(issues).toEqual([
      { field: 'label', message: 'Name is required.' },
      { field: 'secret', message: 'Password is required.' },
      { field: 'website', message: WEBSITE_ERROR },
      { field: 'totp', message: TOTP_ERROR },
    ]);
  });

  it('reports a duplicate name over a missing one', () => {
    expect(findEditorIssues({ ...base, duplicateLabel: true })[0]).toEqual({
      field: 'label',
      message: 'An entry with this name already exists.',
    });
  });

  it('puts the Wi-Fi network name before the password, and the card number first', () => {
    const wifi = findEditorIssues({ ...base, kind: 'wifi', label: 'Home', secret: '' });
    expect(wifi.map((i) => i.field)).toEqual(['ssid', 'secret']);
    const card = findEditorIssues({ ...base, kind: 'card', primaryLabel: 'Card number', secret: '' });
    expect(card).toEqual([{ field: 'secret', message: 'Card number is required.' }]);
  });

  it('does not require the primary value when not needed (open Wi-Fi, passkey)', () => {
    expect(findEditorIssues({ ...base, kind: 'wifi', ssid: 'Home', secret: '', needsPrimary: false })).toEqual([]);
  });
});

describe('username suggestions', () => {
  it('ranks by use, then alphabetically, ignoring blanks', () => {
    expect(rankUsernames(['b@x.com', 'a@x.com', 'b@x.com', '', undefined, '  ', ' c '])).toEqual([
      'b@x.com',
      'a@x.com',
      'c',
    ]);
  });

  it('filters by what is typed and never offers the exact value', () => {
    const ranked = ['me@work.com', 'me@home.org', 'other'];
    expect(usernameSuggestions(ranked, '', 2)).toEqual(['me@work.com', 'me@home.org']);
    expect(usernameSuggestions(ranked, 'HOME', 4)).toEqual(['me@home.org']);
    expect(usernameSuggestions(ranked, 'other', 4)).toEqual([]);
  });
});

describe('qrModulesToPath', () => {
  const matrix = (rows: string[]) => ({
    size: rows.length,
    get: (r: number, c: number) => rows[r][c] === '#',
  });

  it('merges horizontal runs into one rectangle each', () => {
    expect(qrModulesToPath(matrix(['##.', '.#.', '###']), 0)).toBe(
      'M0 0h2v1h-2zM1 1h1v1h-1zM0 2h3v1h-3z',
    );
  });

  it('covers exactly the dark modules of a real code', () => {
    const qr = QRCode.create('WIFI:T:WPA;S:Home;P:secret;;', { errorCorrectionLevel: 'M' });
    const path = qrModulesToPath(qr.modules);
    const n = qr.modules.size;
    const dark = new Set<string>();
    for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)/g)) {
      const [x, y, run] = [Number(m[1]), Number(m[2]), Number(m[3])];
      for (let i = 0; i < run; i += 1) dark.add(`${y - QR_QUIET_ZONE},${x - QR_QUIET_ZONE + i}`);
    }
    let expected = 0;
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (qr.modules.get(r, c)) {
          expected += 1;
          expect(dark.has(`${r},${c}`)).toBe(true);
        }
      }
    }
    expect(dark.size).toBe(expected);
    // Far fewer segments than modules.
    expect((path.match(/M/g) ?? []).length).toBeLessThan(expected / 1.5);
  });
});

describe('totpWindow', () => {
  it('matches generateTotp for the step and seconds left', () => {
    const params = { secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1' as const, digits: 6 as const, period: 30 };
    for (const now of [0, 999, 29_999, 30_000, 1_700_000_012_345]) {
      const window = totpWindow(now, 30);
      const full = generateTotp(params, now);
      expect(window.secondsRemaining).toBe(full.secondsRemaining);
      // The code depends only on the step, so any time inside it gives the same code.
      expect(generateTotp(params, window.counter * 30 * 1000).code).toBe(full.code);
    }
  });

  it('spells the code out for screen readers', () => {
    expect(totpSpokenLabel('123456', 7)).toBe('1 2 3 4 5 6, 7 seconds left');
  });
});

describe('generator prefs', () => {
  beforeEach(async () => {
    resetGeneratorOptionsCacheForTests();
    await AsyncStorage.clear();
  });

  it('sanitizes stored values', () => {
    expect(sanitizeGeneratorOptions(null)).toEqual(defaultPasswordOptions);
    expect(sanitizeGeneratorOptions({ length: 3.4, symbols: false })).toEqual({
      ...defaultPasswordOptions,
      length: 8,
      symbols: false,
    });
    expect(sanitizeGeneratorOptions({ length: 999 }).length).toBe(128);
    expect(sanitizeGeneratorOptions({ length: '20' }).length).toBe(defaultPasswordOptions.length);
    // All classes off is not allowed: back to the defaults for the classes.
    const allOff = sanitizeGeneratorOptions({
      length: 16,
      uppercase: false,
      lowercase: false,
      numbers: false,
      symbols: false,
    });
    expect(allOff).toEqual({ ...defaultPasswordOptions, length: 16 });
  });

  it('remembers the last options across loads', async () => {
    expect(await loadGeneratorOptions()).toEqual(defaultPasswordOptions);
    const next = { ...defaultPasswordOptions, length: 13, symbols: false };
    await saveGeneratorOptions(next);
    expect(getCachedGeneratorOptions()).toEqual(next);
    resetGeneratorOptionsCacheForTests();
    expect(getCachedGeneratorOptions()).toEqual(defaultPasswordOptions);
    const loaded = await loadGeneratorOptions();
    expect(sameGeneratorOptions(loaded, next)).toBe(true);
  });

  it('falls back to defaults on corrupt storage', async () => {
    await AsyncStorage.setItem('local-secret-vault.generatorOptions', '{not json');
    expect(await loadGeneratorOptions()).toEqual(defaultPasswordOptions);
  });
});
