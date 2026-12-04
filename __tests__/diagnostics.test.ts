import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearDiagnostics,
  DIAGNOSTICS_KEY,
  getDiagnostics,
  MAX_EVENTS,
  recordDiagnostic,
  resetDiagnosticsForTests,
  setDiagnosticRouteProvider,
} from '../src/diagnostics/log';
import { buildDiagnosticReport } from '../src/diagnostics/report';
import { describeValue, MAX_MESSAGE_LENGTH, scrubStack, scrubText } from '../src/diagnostics/scrub';

beforeEach(async () => {
  resetDiagnosticsForTests();
  await AsyncStorage.clear();
});

describe('scrubText', () => {
  it('removes quoted labels, urls, emails, domains, tokens and numbers', () => {
    const out = scrubText(
      'Save failed for "My Bank" “Work mail” ‘x’ at https://bank.example.com/login?u=1 ' +
        'otpauth://totp/Bank:me?secret=JBSWY3DPEHPK3PXP me@example.org github.com ' +
        'key AAAAB3NzaC1yc2EAAAADAQABAAABAQC 4111 1111 1111 1111 code 123456',
    );
    expect(out).toBe(
      'Save failed for "…" “…” ‘…’ at [url] [url] [email] [domain] key [redacted] [number] code [number]',
    );
  });

  it('keeps ordinary error text and collapses whitespace', () => {
    expect(scrubText('TypeError:  Cannot read property\n of undefined')).toBe(
      'TypeError: Cannot read property of undefined',
    );
  });

  it('caps the length', () => {
    const out = scrubText('word '.repeat(200));
    expect(out.length).toBe(MAX_MESSAGE_LENGTH);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('scrubStack', () => {
  it('keeps function names and bundle positions only', () => {
    const stack = [
      'Error: boom',
      '    at saveEntry (address at index.android.bundle:1:23456)',
      '    at index.android.bundle:1:999',
      'onPress@http://192.168.1.5:8081/index.bundle?platform=ios&dev=true:120:7',
      '    at Object.run (/Users/someone/project/src/vault/VaultProvider.tsx:10:5)',
      'not a frame',
    ].join('\n');
    expect(scrubStack(stack)).toEqual([
      'saveEntry (index.android.bundle:1:23456)',
      'anonymous (index.android.bundle:1:999)',
      'onPress (index.bundle:120:7)',
      'Object.run (VaultProvider.tsx:10:5)',
    ]);
  });

  it('drops odd function names and caps the frames', () => {
    expect(scrubStack('    at "my secret" fn (a.js:1:1)')).toEqual(['anonymous (a.js:1:1)']);
    const many = Array.from({ length: 40 }, (_, i) => `    at f${i} (a.js:${i}:1)`).join('\n');
    expect(scrubStack(many)).toHaveLength(15);
    expect(scrubStack(undefined)).toEqual([]);
  });
});

describe('describeValue', () => {
  it('describes errors, strings and objects', () => {
    expect(describeValue(new TypeError('bad'))).toBe('TypeError: bad');
    expect(describeValue('plain')).toBe('plain');
    expect(describeValue({ message: 'from object' })).toBe('from object');
    expect(describeValue({ a: 1 })).toBe('[object Object]');
    expect(describeValue(undefined)).toBe('undefined');
  });
});

describe('diagnostic log', () => {
  it('stores scrubbed events with the route and persists them', async () => {
    setDiagnosticRouteProvider(() => 'SecretEditor');
    await recordDiagnostic('error', 'js', new Error('No entry named "Bank"'));
    const [event] = await getDiagnostics();
    expect(event).toMatchObject({ level: 'error', source: 'js', message: 'Error: No entry named "…"', route: 'SecretEditor', count: 1 });
    expect(JSON.parse((await AsyncStorage.getItem(DIAGNOSTICS_KEY)) ?? '[]')).toHaveLength(1);

    resetDiagnosticsForTests();
    expect(await getDiagnostics()).toHaveLength(1);
  });

  it('counts repeats instead of adding rows, and keeps only the newest events', async () => {
    await recordDiagnostic('warning', 'console', 'Failed to clear clipboard');
    await recordDiagnostic('warning', 'console', 'Failed to clear clipboard');
    expect(await getDiagnostics()).toEqual([expect.objectContaining({ count: 2 })]);

    for (let i = 0; i < MAX_EVENTS + 5; i += 1) {
      await recordDiagnostic('error', 'js', `failure ${String.fromCharCode(65 + (i % 26))}${i % 2}`);
    }
    const events = await getDiagnostics();
    expect(events).toHaveLength(MAX_EVENTS);
    expect(events.some((e) => e.message === 'Failed to clear clipboard')).toBe(false);
  });

  it('ignores route names that are not plain identifiers', async () => {
    setDiagnosticRouteProvider(() => 'weird route/with stuff');
    await recordDiagnostic('error', 'js', 'x');
    expect((await getDiagnostics())[0].route).toBeUndefined();
  });

  it('clears', async () => {
    await recordDiagnostic('error', 'js', 'x');
    await clearDiagnostics();
    expect(await getDiagnostics()).toEqual([]);
    expect(await AsyncStorage.getItem(DIAGNOSTICS_KEY)).toBe('[]');
  });
});

describe('buildDiagnosticReport', () => {
  const ctx = {
    appName: 'Secret Vault',
    appId: 'com.example.vault',
    version: '1.1.0',
    build: '8',
    os: 'Android 16 (API 36)',
    device: 'Google Pixel 9',
    generatedAt: Date.UTC(2026, 11, 4, 10, 0, 0),
  };

  it('lists events newest first with context', () => {
    const report = buildDiagnosticReport(
      [
        { at: Date.UTC(2026, 11, 4, 9, 0, 0), level: 'warning', source: 'console', message: 'older', stack: [], count: 1 },
        {
          at: Date.UTC(2026, 11, 4, 9, 30, 0),
          level: 'fatal',
          source: 'js',
          message: 'TypeError: boom',
          stack: ['save (index.android.bundle:1:2)'],
          route: 'SecretEditor',
          count: 3,
        },
      ],
      ctx,
    );
    expect(report).toBe(
      [
        'Secret Vault diagnostic report',
        'Generated: 2026-12-04T10:00:00Z',
        'App: 1.1.0 (build 8) · com.example.vault',
        'OS: Android 16 (API 36) · Google Pixel 9',
        '',
        'Recent errors (2, newest first):',
        '',
        '[2026-12-04T09:30:00Z] FATAL js ×3 · screen SecretEditor',
        'TypeError: boom',
        '  at save (index.android.bundle:1:2)',
        '',
        '[2026-12-04T09:00:00Z] WARNING console',
        'older',
        '',
        'This report has no vault entries, usernames, passwords, codes or websites.',
      ].join('\n'),
    );
  });

  it('says when nothing was recorded', () => {
    expect(buildDiagnosticReport([], ctx)).toContain('No errors recorded.');
  });
});

describe('installDiagnostics', () => {
  type Handler = (error: unknown, isFatal?: boolean) => void;
  const g = globalThis as unknown as { ErrorUtils?: { getGlobalHandler(): Handler; setGlobalHandler(h: Handler): void } };
  const originalErrorUtils = g.ErrorUtils;
  const originalWarn = console.warn;
  const originalError = console.error;

  afterEach(() => {
    g.ErrorUtils = originalErrorUtils;
    console.warn = originalWarn;
    console.error = originalError;
  });

  function install() {
    let handler: Handler | undefined;
    const previous = jest.fn();
    g.ErrorUtils = { getGlobalHandler: () => previous, setGlobalHandler: (h) => (handler = h) };
    console.warn = jest.fn();
    console.error = jest.fn();
    let log!: typeof import('../src/diagnostics/log');
    jest.isolateModules(() => {
      log = require('../src/diagnostics/log');
      require('../src/diagnostics/install').installDiagnostics();
    });
    return { handler: handler!, previous, log };
  }

  it('records a fatal error before handing it on', async () => {
    const { handler, previous, log } = install();
    const error = new Error('crash');
    handler(error, true);
    expect(previous).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await log.getDiagnostics();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(previous).toHaveBeenCalledWith(error, true);
    expect((await log.getDiagnostics())[0]).toMatchObject({ level: 'fatal', message: 'Error: crash' });
  });

  it('passes non-fatal errors straight on and records console warnings', async () => {
    const { handler, previous, log } = install();
    handler(new Error('soft'), false);
    expect(previous).toHaveBeenCalledTimes(1);
    console.warn('Failed to clear clipboard', new Error('native'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const events = await log.getDiagnostics();
    expect(events.map((e) => e.message)).toEqual(['Error: soft', 'Failed to clear clipboard Error: native']);
    expect(events[1]).toMatchObject({ level: 'warning', source: 'console' });
  });
});
