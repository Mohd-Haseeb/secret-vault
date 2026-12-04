import { labelForCapture } from '../src/vault/labels';

describe('labelForCapture', () => {
  it('names a site from its domain', () => {
    expect(labelForCapture({ displayName: 'github.com', webDomain: 'github.com' })).toBe('GitHub');
    expect(labelForCapture({ displayName: 'example.com', webDomain: 'example.com' })).toBe('Example');
  });
  it('drops noise prefixes', () => {
    expect(labelForCapture({ displayName: 'x', webDomain: 'accounts.google.com' })).toBe('Google');
    expect(labelForCapture({ displayName: 'x', webDomain: 'www.m.login.reddit.com' })).toBe('Reddit');
  });
  it('handles multi-part suffixes', () => {
    expect(labelForCapture({ displayName: 'x', webDomain: 'amazon.co.uk' })).toBe('Amazon');
    expect(labelForCapture({ displayName: 'x', webDomain: 'www.example.com.au' })).toBe('Example');
    expect(labelForCapture({ displayName: 'x', webDomain: 'shop.flipkart.co.in' })).toBe('Flipkart');
  });
  it('title-cases hyphenated names', () => {
    expect(labelForCapture({ displayName: 'x', webDomain: 'my-bank.com' })).toBe('My Bank');
  });
  it('keeps an app label', () => {
    expect(
      labelForCapture({ displayName: 'Instagram', packageName: 'com.instagram.android' }),
    ).toBe('Instagram');
  });
  it('falls back to the capitalised display name', () => {
    expect(labelForCapture({ displayName: 'my bank' })).toBe('My bank');
    expect(labelForCapture({ displayName: '192.168.1.1', webDomain: '192.168.1.1' })).toBe('192.168.1.1');
    expect(labelForCapture({ displayName: '' })).toBe('');
  });
});
