/**
 * Runs inside the page (chrome.scripting.executeScript `func`). Chrome serializes it with
 * Function.prototype.toString(), so it must be self-contained: no imports, no module-level
 * helpers, only what is declared inside.
 *
 * Safety rules:
 * - fills only if the frame's origin is exactly the one the worker checked (a navigation
 *   between the check and the fill must not send the password to another site)
 * - fills only visible, enabled, editable fields; never "new-password" fields
 * - never submits the form
 */
export type FillArgs = {
  origin: string;
  username?: string;
  password?: string;
  totp?: string;
};

export type FillResult = { username: boolean; password: boolean; totp: boolean; wrongOrigin?: boolean };

export function fillPage(args: FillArgs): FillResult {
  const result: FillResult = { username: false, password: false, totp: false };
  if (location.origin !== args.origin) return { ...result, wrongOrigin: true };

  const inputs: HTMLInputElement[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (el instanceof HTMLInputElement) inputs.push(el);
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  collect(document);

  const usable = (el: HTMLInputElement): boolean => {
    if (el.disabled || el.readOnly) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  const ac = (el: HTMLInputElement) => (el.getAttribute('autocomplete') ?? '').toLowerCase();
  const hint = (el: HTMLInputElement) =>
    [el.name, el.id, el.getAttribute('placeholder') ?? '', el.getAttribute('aria-label') ?? '']
      .join(' ')
      .toLowerCase();
  const before = (a: Element, b: Element) =>
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

  const setValue = (el: HTMLInputElement, value: string) => {
    el.focus();
    // The prototype setter, so frameworks that track the value (React) see the change.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const visible = inputs.filter(usable);
  const textLike = (el: HTMLInputElement) =>
    ['text', 'email', 'tel', ''].includes(el.type.toLowerCase()) ||
    el.getAttribute('type') === null;

  const passwords = visible.filter((el) => el.type === 'password' && ac(el) !== 'new-password');
  const passwordField =
    passwords.find((el) => ac(el) === 'current-password') ?? passwords[0] ?? null;

  if (args.password && passwordField) {
    setValue(passwordField, args.password);
    result.password = true;
  }

  if (args.username) {
    const looksLikeUsername = (el: HTMLInputElement) =>
      /\b(username|email)\b/.test(ac(el)) ||
      el.type === 'email' ||
      /user|login|email|e-mail|account|identifier|signin/.test(hint(el));
    let userField: HTMLInputElement | null = null;
    if (passwordField) {
      // The closest text field before the password, in the same form when there is one.
      const scope = visible.filter(
        (el) =>
          textLike(el) &&
          before(el, passwordField) &&
          (!passwordField.form || el.form === passwordField.form),
      );
      userField = scope.reverse().find((el) => !/one-time-code/.test(ac(el))) ?? null;
    } else {
      // Username-only step of a two-step sign-in.
      userField = visible.find((el) => textLike(el) && looksLikeUsername(el)) ?? null;
    }
    if (userField && userField.value !== args.username) {
      setValue(userField, args.username);
      result.username = true;
    } else if (userField) {
      result.username = true;
    }
  }

  if (args.totp && !passwordField) {
    const code = args.totp;
    const otpLike = (el: HTMLInputElement) =>
      ac(el) === 'one-time-code' ||
      /otp|totp|2fa|mfa|one.?time|verification.?code|auth.?code|security.?code|passcode|^code$/.test(
        hint(el).trim(),
      );
    const candidates = visible.filter(
      (el) => ['text', 'tel', 'number', ''].includes(el.type.toLowerCase()) && otpLike(el),
    );
    const single = candidates.find((el) => el.maxLength <= 0 || el.maxLength >= code.length);
    const digitBoxes = visible.filter(
      (el) => ['text', 'tel', 'number'].includes(el.type.toLowerCase()) && el.maxLength === 1,
    );
    if (single) {
      setValue(single, code);
      result.totp = true;
    } else if (digitBoxes.length === code.length) {
      digitBoxes.forEach((el, i) => setValue(el, code[i] ?? ''));
      result.totp = true;
    }
  }

  return result;
}
