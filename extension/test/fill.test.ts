// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { fillPage, type FillArgs } from '../src/fill/fillPage';

// jsdom has no layout: give every element a size unless it is marked hidden.
HTMLElement.prototype.getBoundingClientRect = function () {
  const hidden = this.hasAttribute('data-hidden');
  return { width: hidden ? 0 : 100, height: hidden ? 0 : 20, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {} };
};

const args = (extra: Partial<FillArgs> = {}): FillArgs => ({
  origin: location.origin,
  username: 'octo@example.com',
  password: 's3cret',
  ...extra,
});
const $ = (sel: string) => document.querySelector(sel) as HTMLInputElement;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('fillPage', () => {
  it('fills the username before the password and fires input events', () => {
    document.body.innerHTML = `
      <input id="search" type="search">
      <form><input id="u" type="email" name="email"><input id="p" type="password"></form>`;
    let inputs = 0;
    document.addEventListener('input', () => (inputs += 1));
    expect(fillPage(args())).toEqual({ username: true, password: true, totp: false });
    expect($('#u').value).toBe('octo@example.com');
    expect($('#p').value).toBe('s3cret');
    expect($('#search').value).toBe('');
    expect(inputs).toBe(2);
  });

  it('fills nothing when the frame is on another origin', () => {
    document.body.innerHTML = `<input id="u" type="text"><input id="p" type="password">`;
    expect(fillPage(args({ origin: 'https://evil.example' }))).toMatchObject({ password: false, wrongOrigin: true });
    expect($('#p').value).toBe('');
  });

  it('never fills new-password fields', () => {
    document.body.innerHTML = `<input id="u" type="text"><input id="p1" type="password" autocomplete="new-password"><input id="p2" type="password" autocomplete="new-password">`;
    expect(fillPage(args()).password).toBe(false);
    expect($('#p1').value).toBe('');
  });

  it('prefers current-password and skips hidden or disabled fields', () => {
    document.body.innerHTML = `
      <input id="decoy" type="password" data-hidden>
      <input id="u" type="text" name="login">
      <input id="dis" type="password" disabled>
      <input id="cur" type="password" autocomplete="current-password">`;
    fillPage(args());
    expect($('#decoy').value).toBe('');
    expect($('#dis').value).toBe('');
    expect($('#cur').value).toBe('s3cret');
    expect($('#u').value).toBe('octo@example.com');
  });

  it('fills the username step of a two-step sign-in', () => {
    document.body.innerHTML = `<input id="q" type="text" name="q"><input id="id" type="text" name="identifier">`;
    expect(fillPage(args())).toMatchObject({ username: true, password: false });
    expect($('#id').value).toBe('octo@example.com');
    expect($('#q').value).toBe('');
  });

  it('fills a 2FA code field, but not on a password page', () => {
    document.body.innerHTML = `<input id="otp" type="text" autocomplete="one-time-code">`;
    expect(fillPage(args({ username: undefined, password: undefined, totp: '123456' })).totp).toBe(true);
    expect($('#otp').value).toBe('123456');

    document.body.innerHTML = `<input id="p" type="password"><input id="otp" type="text" autocomplete="one-time-code">`;
    expect(fillPage(args({ totp: '123456' })).totp).toBe(false);
    expect($('#otp').value).toBe('');
  });

  it('fills one-digit-per-box code inputs', () => {
    document.body.innerHTML = Array.from({ length: 6 }, (_, i) => `<input id="d${i}" type="tel" maxlength="1">`).join('');
    expect(fillPage(args({ username: undefined, password: undefined, totp: '654321' })).totp).toBe(true);
    expect([0, 1, 2, 3, 4, 5].map((i) => $(`#d${i}`).value).join('')).toBe('654321');
  });

  it('finds fields inside open shadow roots', () => {
    const host = document.createElement('div');
    document.body.append(host);
    host.attachShadow({ mode: 'open' }).innerHTML = `<input type="text" name="username"><input type="password">`;
    expect(fillPage(args())).toMatchObject({ username: true, password: true });
  });

  it('is self-contained, as chrome.scripting serializes it', () => {
    document.body.innerHTML = `<input id="u" type="text"><input id="p" type="password">`;
    const rebuilt = new Function(`return (${fillPage.toString()})`)() as typeof fillPage;
    expect(rebuilt(args())).toMatchObject({ username: true, password: true });
  });
});
