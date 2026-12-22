import { describe, expect, it } from 'vitest';
import { isAppPackage, matchesWebHost, normalizeHost, pageInfo } from '../src/shared/sites';

describe('sites (parity with CredentialMatcher.kt)', () => {
  it('classifies app ids', () => {
    expect(isAppPackage('com.whatsapp')).toBe(true);
    expect(isAppPackage('com.instagram.android')).toBe(true);
    expect(isAppPackage('github.com')).toBe(false);
    expect(isAppPackage('me.com')).toBe(false);
    expect(isAppPackage('in.gov')).toBe(false);
    expect(isAppPackage('io.github.app')).toBe(true);
  });

  it('normalizes hosts', () => {
    expect(normalizeHost('WWW.GitHub.com')).toBe('github.com');
    expect(normalizeHost('github.com:8443')).toBe('github.com');
    expect(normalizeHost('[::1]:8080')).toBe('[::1]');
    expect(normalizeHost('github.com.')).toBe('github.com');
  });

  it('matches domain and subdomains, never suffix look-alikes or app ids', () => {
    expect(matchesWebHost(['github.com'], 'api.github.com')).toBe(true);
    expect(matchesWebHost(['github.com'], 'notgithub.com')).toBe(false);
    expect(matchesWebHost(['com.github.android'], 'com.github.android')).toBe(false);
    expect(matchesWebHost(['mybank.app'], 'mybank.app', ['mybank.app'])).toBe(false);
    expect(matchesWebHost(['localhost'], 'localhost')).toBe(false);
  });

  it('only fills http(s) pages and flags plain http', () => {
    expect(pageInfo('https://github.com/login')).toEqual({ host: 'github.com', origin: 'https://github.com', secure: true });
    expect(pageInfo('http://example.org/')?.secure).toBe(false);
    expect(pageInfo('http://localhost:3000/')?.secure).toBe(true);
    expect(pageInfo('chrome://settings')).toBeNull();
    expect(pageInfo('file:///tmp/a.html')).toBeNull();
    expect(pageInfo(undefined)).toBeNull();
  });
});
