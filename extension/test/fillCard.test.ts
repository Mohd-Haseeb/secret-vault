// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { fillCard, type CardArgs } from '../src/fill/fillCard';

HTMLElement.prototype.getBoundingClientRect = function () {
  const hidden = this.hasAttribute('data-hidden');
  return { width: hidden ? 0 : 100, height: hidden ? 0 : 20, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {} };
};

const card = (extra: Partial<CardArgs> = {}): CardArgs => ({
  origin: location.origin,
  paymentHosts: ['js.stripe.com'],
  number: '4111 1111 1111 1111',
  holder: 'Octo Cat',
  month: '03',
  year: '2029',
  cvv: '123',
  ...extra,
});
const $ = (sel: string) => document.querySelector(sel) as HTMLInputElement & HTMLSelectElement;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('fillCard', () => {
  it('fills autocomplete-marked fields, including selects', () => {
    document.body.innerHTML = `
      <input id="n" autocomplete="cc-number">
      <input id="h" autocomplete="cc-name">
      <select id="m" autocomplete="cc-exp-month"><option value="">MM</option><option value="3">March</option></select>
      <select id="y" autocomplete="cc-exp-year"><option value="">YY</option><option>2028</option><option>2029</option></select>
      <input id="c" type="password" autocomplete="cc-csc">`;
    expect(fillCard(card())).toEqual({ fields: 5 });
    expect($('#n').value).toBe('4111111111111111');
    expect($('#h').value).toBe('Octo Cat');
    expect($('#m').value).toBe('3');
    expect($('#y').value).toBe('2029');
    expect($('#c').value).toBe('123');
  });

  it('finds fields by name and formats a combined expiry', () => {
    document.body.innerHTML = `
      <input id="n" name="cardNumber">
      <input id="e" name="expiry" placeholder="MM / YY" maxlength="7">
      <input id="c" name="cvc">
      <input id="other" name="coupon">`;
    expect(fillCard(card()).fields).toBe(3);
    expect($('#e').value).toBe('03 / 29');
    expect($('#other').value).toBe('');
  });

  it('refuses another origin and skips hidden fields', () => {
    document.body.innerHTML = `<input id="n" autocomplete="cc-number" data-hidden>`;
    expect(fillCard(card()).fields).toBe(0);
    expect(fillCard(card({ origin: 'https://evil.example' }))).toEqual({ fields: 0, wrongOrigin: true });
  });

  it('is self-contained (serialized by chrome.scripting)', () => {
    const src = fillCard.toString();
    expect(src).not.toMatch(/__\w+\(/);
    expect(src).not.toMatch(/\bimport\b|\brequire\(/);
  });
});
