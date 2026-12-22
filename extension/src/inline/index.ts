/**
 * In-page suggestions (content script). Registered only while the user has turned them on in
 * Settings and granted the browser's site access; runs on secure pages only.
 *
 * - When a sign-in field gets focus, asks the worker which logins are saved for THIS frame's
 *   site (the worker decides from the browser's record of the sender, not from anything the page
 *   says) and shows their names and usernames in a small menu under the field.
 * - The menu lives in a closed shadow root: the page's scripts can't read or style it.
 *   Only real (isTrusted) clicks and key presses act on it.
 * - Choosing a login asks the worker to fill it into this frame; the password never passes
 *   through this script.
 */
import type { InlineLogin, InlineRequest, InlineResponses } from '../shared/messages';

type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

async function ask<R extends InlineRequest>(request: R): Promise<InlineResponses[R['type']] | null> {
  try {
    const reply = (await chrome.runtime.sendMessage(request)) as Reply<InlineResponses[R['type']]> | undefined;
    return reply?.ok ? reply.data : null;
  } catch {
    return null; // extension reloaded or removed: stay quiet
  }
}

const CSS = `
:host { all: initial; }
.menu { position: fixed; z-index: 2147483647; min-width: 240px; max-width: 360px; box-sizing: border-box;
  font: 13px/1.4 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #f7fbff;
  background: #0d1b2f; border: 1px solid #243754; border-radius: 12px; padding: 6px;
  box-shadow: 0 8px 24px rgba(0,0,0,.35); }
.head { display: flex; align-items: center; gap: 6px; padding: 4px 8px 6px; font-size: 11px; color: #a7b7cf; }
.head b { color: #d5ff5f; font-weight: 700; }
.item { display: flex; flex-direction: column; width: 100%; text-align: left; border: 0; border-radius: 8px;
  background: transparent; color: inherit; padding: 6px 8px; cursor: pointer; font: inherit; }
.item:hover, .item.active { background: #19263b; }
.label { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sub { font-size: 12px; color: #a7b7cf; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note { padding: 6px 8px; color: #dde7f6; }
@media (prefers-color-scheme: light) {
  .menu { color: #0e1a2b; background: #fff; border-color: #d6dde7; box-shadow: 0 8px 24px rgba(10,20,35,.18); }
  .head { color: #4b5a70; } .head b { color: #426f00; }
  .item:hover, .item.active { background: #e8edf4; } .sub { color: #4b5a70; } .note { color: #24344b; }
}`;

let host: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let field: HTMLInputElement | null = null;
let items: HTMLButtonElement[] = [];
let active = -1;
let dismissed: WeakSet<HTMLInputElement> = new WeakSet();
let disabled = false;

function ac(el: HTMLInputElement) {
  return (el.getAttribute('autocomplete') ?? '').toLowerCase();
}

function isSignInField(el: HTMLInputElement): boolean {
  if (el.disabled || el.readOnly) return false;
  const type = el.type.toLowerCase();
  if (type === 'password') return !/new-password/.test(ac(el));
  if (!['text', 'email', ''].includes(type)) return false;
  if (/\b(username|email)\b/.test(ac(el)) && !/new-password/.test(ac(el))) return true;
  const hint = [el.name, el.id, el.getAttribute('placeholder') ?? '', el.getAttribute('aria-label') ?? '']
    .join(' ')
    .toLowerCase();
  if (!/user|login|e-?mail|account|identifier|signin/.test(hint)) return false;
  // A username next to a password field, or the first step of a two-step sign-in.
  const scope: ParentNode = el.form ?? el.getRootNode() as ParentNode;
  return !!scope.querySelector?.('input[type=password]') || /login|signin|identifier|username/.test(hint);
}

function close(dismiss = false) {
  if (dismiss && field) dismissed.add(field);
  host?.remove();
  host = null;
  shadow = null;
  items = [];
  active = -1;
  field?.removeEventListener('keydown', onKey, true);
  field = null;
}

function place() {
  if (!host || !field || !shadow) return;
  const menu = shadow.querySelector<HTMLElement>('.menu');
  if (!menu) return;
  const r = field.getBoundingClientRect();
  if (r.width === 0 || !field.isConnected) return close();
  const below = r.bottom + 4;
  const top = below + menu.offsetHeight > window.innerHeight && r.top > menu.offsetHeight + 8 ? r.top - menu.offsetHeight - 4 : below;
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(Math.min(Math.max(4, r.left), window.innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.width = `${Math.round(Math.max(240, Math.min(r.width, 360)))}px`;
}

function setActive(i: number) {
  items.forEach((b, j) => b.classList.toggle('active', j === i));
  active = i;
}

function onKey(event: KeyboardEvent) {
  if (!event.isTrusted || !host) return;
  if (event.key === 'Escape') {
    close(true);
  } else if (event.key === 'ArrowDown' && items.length) {
    event.preventDefault();
    setActive((active + 1) % items.length);
  } else if (event.key === 'ArrowUp' && items.length) {
    event.preventDefault();
    setActive((active - 1 + items.length) % items.length);
  } else if (event.key === 'Enter' && active >= 0) {
    event.preventDefault();
    event.stopPropagation();
    items[active]?.click();
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function open(target: HTMLInputElement, content: (menu: HTMLElement) => void) {
  close();
  field = target;
  host = document.createElement('div');
  shadow = host.attachShadow({ mode: 'closed' });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    shadow.adoptedStyleSheets = [sheet];
  } catch {
    // Firefox can refuse a sheet built by a content script.
    shadow.append(el('style', '', CSS));
  }
  const menu = el('div', 'menu');
  menu.setAttribute('role', 'listbox');
  // Keep focus in the page's field while the menu is clicked.
  menu.addEventListener('mousedown', (e) => e.preventDefault());
  const head = el('div', 'head');
  head.append(el('b', '', 'Secret Vault'));
  menu.append(head);
  content(menu);
  shadow.append(menu);
  (document.body ?? document.documentElement).append(host);
  target.addEventListener('keydown', onKey, true);
  place();
}

function showLogins(target: HTMLInputElement, logins: InlineLogin[]) {
  open(target, (menu) => {
    for (const login of logins) {
      const button = el('button', 'item');
      button.type = 'button';
      button.setAttribute('role', 'option');
      button.append(el('span', 'label', login.label), el('span', 'sub', login.username || 'No username'));
      button.addEventListener('click', (event) => {
        if (!event.isTrusted && !(event.detail === 0 && active >= 0)) return;
        void choose(login.id);
      });
      items.push(button);
      menu.append(button);
    }
  });
}

function showNote(target: HTMLInputElement, text: string, action?: { label: string; run: () => void }) {
  open(target, (menu) => {
    menu.append(el('div', 'note', text));
    if (action) {
      const button = el('button', 'item');
      button.type = 'button';
      button.append(el('span', 'label', action.label));
      button.addEventListener('click', (event) => {
        if (event.isTrusted || event.detail === 0) action.run();
      });
      items.push(button);
      menu.append(button);
    }
  });
}

async function choose(id: string) {
  const target = field;
  close(true);
  const res = await ask({ type: 'inline-fill', id });
  if (res?.totpCopied && target) {
    showNote(target, '2FA code copied to the clipboard.');
    setTimeout(() => close(), 2500);
  }
}

async function onFocus(event: FocusEvent) {
  if (!event.isTrusted || disabled) return;
  const target = event.composedPath()[0];
  if (!(target instanceof HTMLInputElement) || target === field || dismissed.has(target)) return;
  if (!isSignInField(target)) return;
  const res = await ask({ type: 'inline-query' });
  // The answer is async: only show it if the user is still in that field.
  if (!res || !target.matches(':focus')) return;
  if (res.state === 'off') {
    disabled = true;
    return;
  }
  if (res.state === 'none') return;
  if (res.state === 'locked') {
    showNote(target, 'Locked.', {
      label: 'Unlock Secret Vault',
      run: () => {
        close(true);
        void ask({ type: 'inline-unlock' });
      },
    });
    return;
  }
  if (res.state === 'ready') showLogins(target, res.logins);
}

document.addEventListener('focusin', (e) => void onFocus(e), true);
document.addEventListener(
  'focusout',
  (e) => {
    const left = e.composedPath()[0];
    if (left !== field) return;
    setTimeout(() => {
      if (field === left) close();
    }, 150);
  },
  true,
);
document.addEventListener(
  'mousedown',
  (e) => {
    if (host && !e.composedPath().includes(host) && e.composedPath()[0] !== field) close(true);
  },
  true,
);
window.addEventListener('scroll', place, true);
window.addEventListener('resize', place);
// A page that changes sign-in step (single-page apps) gets a fresh start.
window.addEventListener('popstate', () => {
  dismissed = new WeakSet();
});
