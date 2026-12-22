/**
 * Fills a payment card into a checkout form. Runs inside the page through
 * chrome.scripting.executeScript, serialized with Function.prototype.toString(): like
 * fillPage it must be self-contained (no imports, no module-level helpers).
 *
 * Safety rules:
 * - fills only in a frame whose origin is the page the worker checked, or (when Chrome lets
 *   the extension into it at all, i.e. with site access turned on) an HTTPS frame of a
 *   payment provider on the worker's list, where card fields usually live
 * - fills only visible, enabled, editable fields; never submits
 * - the card number and security code go only into fields that look like them
 */
export type CardArgs = {
  origin: string;
  paymentHosts: string[];
  number?: string;
  holder?: string;
  /** "01".."12" */
  month?: string;
  /** Four digits. */
  year?: string;
  cvv?: string;
};

export type CardResult = { fields: number; wrongOrigin?: boolean };

export function fillCard(args: CardArgs): CardResult {
  const host = location.hostname;
  const allowed =
    location.origin === args.origin ||
    (location.protocol === 'https:' &&
      args.paymentHosts.some((h) => host === h || host.endsWith(`.${h}`)));
  if (!allowed) return { fields: 0, wrongOrigin: true };

  type Field = HTMLInputElement | HTMLSelectElement;
  const all: Field[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) all.push(el);
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  collect(document);

  const usable = (el: Field): boolean => {
    if (el.disabled || (el instanceof HTMLInputElement && el.readOnly)) return false;
    if (el instanceof HTMLInputElement && !['text', 'tel', 'number', 'password', ''].includes(el.type.toLowerCase())) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  };
  const ac = (el: Field) => (el.getAttribute('autocomplete') ?? '').toLowerCase().trim();
  const hint = (el: Field) => {
    const labels = Array.from(el.labels ?? []).map((l) => l.textContent ?? '');
    return [
      el.name,
      el.id,
      el.getAttribute('placeholder') ?? '',
      el.getAttribute('aria-label') ?? '',
      el.getAttribute('data-elements-stable-field-name') ?? '',
      ...labels,
    ]
      .join(' ')
      .toLowerCase();
  };

  type Role = 'number' | 'holder' | 'exp' | 'month' | 'year' | 'cvv';
  const roleOf = (el: Field): Role | null => {
    const a = ac(el);
    if (/\bcc-csc\b/.test(a)) return 'cvv';
    if (/\bcc-number\b/.test(a)) return 'number';
    if (/\bcc-name\b/.test(a)) return 'holder';
    if (/\bcc-exp-month\b/.test(a)) return 'month';
    if (/\bcc-exp-year\b/.test(a)) return 'year';
    if (/\bcc-exp\b/.test(a)) return 'exp';
    const t = hint(el);
    if (/cvv|cvc|csc|cvn|security.?code|card.?code|verification|prüfnummer|cryptogram/.test(t)) return 'cvv';
    if (/name.?on.?card|card.?holder|holder.?name|cc.?name|karteninhaber|titular/.test(t)) return 'holder';
    if (/card.?num|cc.?num|cardnumber|kartennummer|numero.?(de.?)?(la.?)?tarjeta|numéro.?de.?carte|credit.?card.?number/.test(t)) {
      return 'number';
    }
    if (/exp|valid|gültig|ablauf/.test(t)) {
      if (/month|\bmm\b|monat|mois|mes\b/.test(t) && !/yy/.test(t)) return 'month';
      if (/year|\byy(yy)?\b|jahr|année|año/.test(t) && !/mm/.test(t)) return 'year';
      return 'exp';
    }
    return null;
  };

  const setInput = (el: HTMLInputElement, value: string) => {
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const setSelect = (el: HTMLSelectElement, matches: (text: string) => boolean): boolean => {
    const option = Array.from(el.options).find((o) => matches(o.value.trim()) || matches(o.text.trim()));
    if (!option) return false;
    el.value = option.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };

  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let filled = 0;
  const seen = new Set<Role>();
  for (const el of all.filter(usable)) {
    const role = roleOf(el);
    if (!role || seen.has(role)) continue;
    if (role === 'number' && args.number) {
      if (el instanceof HTMLInputElement) setInput(el, args.number.replace(/\s+/g, ''));
      else continue;
    } else if (role === 'holder' && args.holder) {
      if (el instanceof HTMLInputElement) setInput(el, args.holder);
      else continue;
    } else if (role === 'cvv' && args.cvv) {
      if (el instanceof HTMLInputElement) setInput(el, args.cvv);
      else continue;
    } else if (role === 'month' && args.month) {
      const m = Number(args.month);
      if (el instanceof HTMLSelectElement) {
        const ok = setSelect(el, (text) => {
          const lower = text.toLowerCase();
          return Number(text) === m || (lower.length >= 3 && lower.startsWith(months[m - 1] ?? '-'));
        });
        if (!ok) continue;
      } else {
        setInput(el, args.month);
      }
    } else if (role === 'year' && args.year) {
      const full = args.year;
      const short = full.slice(2);
      if (el instanceof HTMLSelectElement) {
        if (!setSelect(el, (text) => text === full || text === short)) continue;
      } else {
        const wantsShort = el.maxLength === 2 || /\byy\b/i.test(el.getAttribute('placeholder') ?? '');
        setInput(el, wantsShort ? short : full);
      }
    } else if (role === 'exp' && args.month && args.year) {
      if (!(el instanceof HTMLInputElement)) continue;
      const placeholder = (el.getAttribute('placeholder') ?? '').toLowerCase();
      const long = el.maxLength >= 7 || /yyyy|jjjj|aaaa/.test(placeholder);
      const spaced = / \/ /.test(placeholder) || (el.maxLength === 7 && !/yyyy/.test(placeholder));
      const year = long && !spaced ? args.year : args.year.slice(2);
      setInput(el, `${args.month}${spaced ? ' / ' : '/'}${year}`);
    } else {
      continue;
    }
    seen.add(role);
    filled += 1;
  }
  return { fields: filled };
}
