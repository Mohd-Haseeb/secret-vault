import { browserName } from '../shared/browser';
import { normalizeWebsites, type LoginFields } from '../shared/changes';
import { checkFolder, requestFolderAccess, syncChangesFile, type FolderCheck } from '../shared/folder';
import { generatePassphrase, generatePassword } from '../shared/generator';
import {
  RequestError,
  send,
  type FillCheck,
  type PageSummary,
  type RevealTarget,
  type Status,
} from '../shared/messages';
import { formatTotpCode } from '../shared/totp';
import { searchEntries, type EntrySummary } from '../shared/vault';
import { formatDate, h, icon, mount, plural } from '../ui/dom';

const root = document.getElementById('app') as HTMLElement;
const toastEl = document.getElementById('toast') as HTMLElement;

let status: Status;
let tabId: number | undefined;
let entries: EntrySummary[] = [];
let page: PageSummary | null = null;
let matchIds: string[] = [];
let query = '';
let banner: HTMLElement | null = null;
let stopTicker: (() => void) | null = null;

function toast(text: string, tone: 'ok' | 'error' = 'ok') {
  toastEl.textContent = text;
  toastEl.className = `toast show ${tone}`;
  window.setTimeout(() => toastEl.classList.remove('show'), 2600);
}

async function guard<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RequestError && error.code === 'locked') {
      status = await send({ type: 'status' });
      render();
      return undefined;
    }
    toast(error instanceof Error ? error.message : 'Something went wrong.', 'error');
    return undefined;
  }
}

function render() {
  stopTicker?.();
  stopTicker = null;
  if (!status.hasVault) renderSetup();
  else if (!status.unlocked) renderLocked();
  else void renderList();
}

function brand(...extra: (Node | null)[]) {
  return h(
    'header',
    { class: 'bar' },
    h('img', { src: 'icons/icon-32.png', alt: '', class: 'brand-icon' }),
    h('span', { class: 'brand' }, 'Secret Vault'),
    h('span', { class: 'spacer' }),
    ...extra,
  );
}

function iconButton(name: string, label: string, onClick: () => void) {
  return h('button', { class: 'icon-btn', title: label, 'aria-label': label, type: 'button', on: { click: onClick } }, icon(name));
}

const openManager = (hash = '') => {
  void chrome.tabs.create({ url: chrome.runtime.getURL(`manager.html${hash}`) });
  window.close();
};

function renderSetup() {
  mount(
    root,
    brand(),
    h(
      'main',
      { class: 'pad stack' },
      h('h1', null, `Your vault, in ${browserName()}`),
      h(
        'p',
        { class: 'muted' },
        'Open a backup from the Secret Vault app to use your passwords here. ' +
          'It stays on this computer, encrypted with your backup password.',
      ),
      h('button', { class: 'btn primary', on: { click: () => openManager() } }, 'Set up'),
    ),
  );
}

function renderLocked() {
  const meta = status.meta;
  const input = h('input', {
    type: 'password',
    class: 'field',
    placeholder: 'Backup password',
    'aria-label': 'Backup password',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const error = h('p', { class: 'error', role: 'alert' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Unlock');
  const form = h('form', { class: 'stack' }, input, error, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void unlock(input, submit, error);
  });
  const device = status.device && !status.device.stale ? status.device : null;
  mount(
    root,
    brand(iconButton('settings', 'Settings', () => openManager())),
    h(
      'main',
      { class: 'pad stack' },
      h('h1', null, 'Unlock'),
      meta
        ? h(
            'p',
            { class: 'muted small' },
            `Backup from ${formatDate(meta.exportedAt || meta.importedAt)} · ${plural(meta.entryCount, 'item')}`,
          )
        : null,
      device
        ? h(
            'button',
            { class: 'btn primary', type: 'button', on: { click: () => void openUnlockWindow() } },
            icon('finger'),
            ' Unlock with fingerprint or PIN',
          )
        : null,
      device ? h('p', { class: 'divider small' }, 'or use your backup password') : null,
      form,
      status.device?.stale
        ? h('p', { class: 'muted small' }, 'Fingerprint unlock needs setting up again: your backup password changed.')
        : null,
    ),
  );
  if (!device) input.focus();
}

/** WebAuthn prompts take focus, which closes a popup: they run in a small window instead. */
async function openUnlockWindow() {
  await chrome.windows.create({ url: chrome.runtime.getURL('unlock.html'), type: 'popup', width: 380, height: 300, focused: true });
  window.close();
}

async function unlock(input: HTMLInputElement, submit: HTMLButtonElement, error: HTMLElement) {
  const password = input.value;
  if (!password) return;
  input.disabled = true;
  submit.disabled = true;
  submit.textContent = 'Unlocking…';
  error.textContent = '';
  const folder: FolderCheck = await checkFolder(status.meta).catch(() => ({ state: 'none' }) as const);
  try {
    const result = await send({
      type: 'unlock',
      password,
      candidate: folder.state === 'newer' ? folder.candidate : undefined,
    });
    input.value = '';
    status = result.status;
    banner = null;
    if (result.candidate === 'loaded') {
      toast('Loaded the newest backup from your folder');
      // The new backup may confirm changes made here: rewrite (or remove) the changes file.
      await pushChanges();
    } else if (result.candidate === 'wrong-password') {
      banner = notice(
        'The newest backup in your folder uses a different password. Lock and unlock with that password to load it.',
      );
    } else if (result.candidate === 'invalid') {
      banner = notice("The newest file in your backup folder couldn't be read.");
    } else if (folder.state === 'needs-permission') {
      banner = folderAccessBanner(folder.name);
    }
    render();
  } catch (e) {
    input.disabled = false;
    submit.disabled = false;
    submit.textContent = 'Unlock';
    input.value = '';
    input.focus();
    error.textContent = e instanceof Error ? e.message : 'Could not unlock.';
  }
}

function notice(text: string, ...actions: Node[]) {
  return h('div', { class: 'notice' }, h('p', null, text), actions.length ? h('div', { class: 'row' }, ...actions) : null);
}

function folderAccessBanner(name: string) {
  const allow = h(
    'button',
    {
      class: 'btn small',
      on: {
        click: () =>
          void guard(async () => {
            if (!(await requestFolderAccess(status.changes.count > 0 ? 'readwrite' : 'read'))) return;
            banner = null;
            const check = await checkFolder(status.meta);
            if (check.state === 'newer') {
              const res = await send({ type: 'refresh', candidate: check.candidate });
              if (res.result === 'loaded') toast('Loaded the newest backup from your folder');
              if (res.result === 'needs-password') {
                banner = notice(
                  'The newest backup in your folder uses a different password. Lock and unlock with that password to load it.',
                );
              }
              status = res.status;
            } else if (check.state === 'same') {
              toast('Already up to date');
            }
            await pushChanges();
            render();
          }),
      },
    },
    'Allow',
  );
  return notice(`Allow Secret Vault to use “${name}” to load newer backups.`, allow);
}

function writeAccessBanner() {
  const allow = h(
    'button',
    {
      class: 'btn small',
      on: {
        click: () =>
          void guard(async () => {
            if (!(await requestFolderAccess('readwrite'))) return;
            banner = null;
            await pushChanges();
            render();
          }),
      },
    },
    'Allow',
  );
  return notice('Allow Secret Vault to save your changes in the backup folder, so your phone can apply them.', allow);
}

/** Writes the changes file to the backup folder; asks for write access when needed. */
async function pushChanges(): Promise<'folder' | 'no-folder' | 'needs-permission'> {
  const result = await syncChangesFile().catch(() => 'no-folder' as const);
  if (result === 'needs-permission') {
    if (status.changes.count > 0) banner = writeAccessBanner();
    return result;
  }
  return result === 'no-folder' ? 'no-folder' : 'folder';
}

async function load() {
  const data = await guard(() => send({ type: 'list', tabId }));
  if (!data) return false;
  entries = data.entries;
  page = data.page;
  matchIds = data.matchIds;
  return true;
}

async function renderList() {
  if (!(await load())) return;
  const search = h('input', {
    type: 'search',
    class: 'field search',
    placeholder: 'Search',
    'aria-label': 'Search the vault',
    value: query,
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const list = h('div', { class: 'list' });
  const draw = () => {
    query = search.value;
    mount(list, ...listSections());
  };
  search.addEventListener('input', draw);
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const first = visibleEntries()[0];
    if (!first) return;
    if (first.fillable && page && matchIds.includes(first.id)) void doFill(first.id);
    else renderDetail(first);
  });
  const meta = status.meta;
  const waiting = status.changes.count;
  mount(
    root,
    h(
      'header',
      { class: 'bar' },
      h('label', { class: 'search-wrap' }, icon('search'), search),
      iconButton('plus', 'New login', () => renderEditor(null)),
      iconButton('lock', 'Lock', () => void lockNow()),
      iconButton('settings', 'Settings', () => openManager()),
    ),
    banner,
    list,
    waiting > 0
      ? h(
          'footer',
          { class: 'foot' },
          h(
            'button',
            { class: 'link', on: { click: () => openManager('#changes') } },
            `${plural(waiting, 'change')} waiting for your phone`,
          ),
        )
      : meta
        ? h('footer', { class: 'foot' }, `Backup from ${formatDate(meta.exportedAt || meta.importedAt)}`)
        : null,
  );
  draw();
  search.focus();
}

function visibleEntries(): EntrySummary[] {
  if (query.trim()) return searchEntries(entries, query);
  const matches = matchIds.map((id) => entries.find((e) => e.id === id)).filter((e): e is EntrySummary => !!e);
  return [...matches, ...entries.filter((e) => !matchIds.includes(e.id))];
}

function listSections(): Node[] {
  if (entries.length === 0) {
    return [h('p', { class: 'empty' }, 'This backup has no items.')];
  }
  if (query.trim()) {
    const results = searchEntries(entries, query);
    return results.length
      ? [h('h2', { class: 'section' }, 'Results'), ...results.map((e) => row(e, matchIds.includes(e.id)))]
      : [h('p', { class: 'empty' }, `Nothing matches “${query.trim()}”.`)];
  }
  const nodes: Node[] = [];
  if (page) {
    const matches = entries.filter((e) => matchIds.includes(e.id));
    nodes.push(h('h2', { class: 'section' }, `For ${page.host.replace(/^www\./, '')}`));
    if (matches.length) nodes.push(...matches.map((e) => row(e, true)));
    else {
      nodes.push(
        h(
          'div',
          { class: 'empty small row' },
          h('span', null, 'No logins saved for this site.'),
          h('button', { class: 'link', on: { click: () => renderEditor(null) } }, 'Add one'),
        ),
      );
    }
  }
  nodes.push(h('h2', { class: 'section' }, 'All items'));
  nodes.push(...entries.filter((e) => !matchIds.includes(e.id)).map((e) => row(e, false)));
  return nodes;
}

function avatar(entry: EntrySummary) {
  return h('span', { class: 'avatar', 'aria-hidden': 'true' }, (entry.label.trim()[0] ?? '?').toUpperCase());
}

function pendingPill(entry: EntrySummary) {
  return entry.pending ? h('span', { class: 'pill', title: 'Changed in this browser; not on your phone yet' }, 'Not on phone') : null;
}

function row(entry: EntrySummary, matched: boolean) {
  const sub = entry.username || entry.domains[0] || entry.kindTitle;
  const actions: Node[] = [];
  if (entry.kind === 'login' && entry.hasPrimary) {
    actions.push(
      iconButton('copy', `Copy password for ${entry.label}`, () =>
        void copy(entry, { what: 'primary' }, 'Password'),
      ),
    );
  }
  if (matched && entry.fillable && page) {
    actions.push(
      h('button', { class: 'btn small primary', on: { click: () => void doFill(entry.id) } }, 'Fill'),
    );
  }
  const open = h(
    'button',
    { class: 'row-main', on: { click: () => renderDetail(entry) } },
    avatar(entry),
    h(
      'span',
      { class: 'row-text' },
      h('span', { class: 'row-title' }, entry.label, pendingPill(entry)),
      h('span', { class: 'row-sub' }, sub),
    ),
  );
  return h('div', { class: 'row-item' }, open, h('span', { class: 'row-actions' }, ...actions));
}

async function copy(entry: EntrySummary, target: RevealTarget, label: string) {
  await guard(async () => {
    const { value } = await send({ type: 'reveal', id: entry.id, target });
    await writeClipboard(value, label);
  });
}

async function writeClipboard(value: string, label: string) {
  await navigator.clipboard.writeText(value);
  const { clearInSeconds } = await send({ type: 'copied' });
  toast(clearInSeconds > 0 ? `${label} copied · clears in ${clearInSeconds} s` : `${label} copied`);
}

async function doFill(id: string, accepted: FillCheck[] = []) {
  if (tabId === undefined) return;
  const res = await guard(() => send({ type: 'fill', id, tabId: tabId as number, accepted }));
  if (!res) return;
  if (res.result === 'filled') {
    if (res.totpCopied) {
      toast(res.clearInSeconds > 0 ? `2FA code copied · clears in ${res.clearInSeconds} s` : '2FA code copied');
      window.setTimeout(() => window.close(), 1400);
    } else {
      window.close();
    }
    return;
  }
  if (res.result === 'card-filled') {
    toast(`Filled ${plural(res.outcome.fields, 'card field')}`);
    window.setTimeout(() => window.close(), 1200);
    return;
  }
  if (res.result === 'nothing-to-fill') {
    toast('No matching fields found on this page', 'error');
    return;
  }
  confirmFill(res.check, res.host, () => void doFill(id, [...accepted, res.check]));
}

function dialog(title: string, text: string, confirm: string, proceed: () => void, tone: 'danger' | 'primary' = 'danger') {
  const layer = h('div', { class: 'scrim' });
  const close = () => layer.remove();
  const cancel = h('button', { class: 'btn', on: { click: close } }, 'Cancel');
  layer.append(
    h(
      'div',
      { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true' },
      h('h2', null, title),
      h('p', null, text),
      h(
        'div',
        { class: 'row end' },
        cancel,
        h('button', { class: `btn ${tone}`, on: { click: () => (close(), proceed()) } }, confirm),
      ),
    ),
  );
  document.body.append(layer);
  cancel.focus();
}

function confirmFill(check: FillCheck, host: string, proceed: () => void) {
  const text =
    check === 'mismatch'
      ? `This login isn't saved for ${host}. Fill it only if you're sure this is the right site.`
      : `${host} doesn't use a secure connection (HTTPS). Others on the network could see what you send.`;
  dialog(check === 'mismatch' ? 'Different site' : 'Not secure', text, 'Fill anyway', proceed);
}

function detailRow(label: string, value: Node | string, ...actions: Node[]) {
  return h(
    'div',
    { class: 'detail-row' },
    h('div', { class: 'detail-text' }, h('span', { class: 'detail-label' }, label), h('span', { class: 'detail-value' }, value)),
    ...actions,
  );
}

function secretRow(entry: EntrySummary, label: string, target: RevealTarget) {
  const value = h('span', { class: 'mono' }, '••••••••');
  let shown = false;
  const toggle = h(
    'button',
    {
      class: 'btn small',
      on: {
        click: () =>
          void guard(async () => {
            if (shown) {
              value.textContent = '••••••••';
              toggle.textContent = 'Show';
            } else {
              value.textContent = (await send({ type: 'reveal', id: entry.id, target })).value;
              toggle.textContent = 'Hide';
            }
            shown = !shown;
          }),
      },
    },
    'Show',
  );
  return detailRow(label, value, toggle, iconButton('copy', `Copy ${label}`, () => void copy(entry, target, label)));
}

function renderDetail(entry: EntrySummary) {
  stopTicker?.();
  const rows: Node[] = [];
  if (entry.username) {
    rows.push(
      detailRow('Username', entry.username, iconButton('copy', 'Copy username', () =>
        void copy(entry, { what: 'username' }, 'Username'),
      )),
    );
  }
  if (entry.hasPrimary) rows.push(secretRow(entry, entry.primaryLabel, { what: 'primary' }));
  if (entry.hasTotp) rows.push(totpRow(entry));
  for (const f of entry.secretFields) rows.push(secretRow(entry, f.label, { what: 'field', key: f.key }));
  for (const f of entry.fields) {
    rows.push(
      detailRow(f.label, f.value, iconButton('copy', `Copy ${f.label}`, () => void copy(entry, { what: 'field', key: f.key }, f.label))),
    );
  }
  if (entry.domains.length) rows.push(detailRow(entry.domains.length > 1 ? 'Websites' : 'Website', entry.domains.join(', ')));
  if (entry.collection) rows.push(detailRow('Folder', entry.collection));
  if (entry.tags.length) rows.push(detailRow('Tags', entry.tags.join(', ')));
  if (entry.notes) rows.push(detailRow('Notes', h('span', { class: 'notes' }, entry.notes)));

  const host = page?.host.replace(/^www\./, '');
  const canFill = page && (entry.fillable || entry.kind === 'card');
  mount(
    root,
    h(
      'header',
      { class: 'bar' },
      iconButton('back', 'Back', () => render()),
      h('span', { class: 'title' }, entry.label),
      h('span', { class: 'spacer' }),
      entry.editable ? iconButton('edit', 'Edit', () => renderEditor(entry)) : null,
    ),
    h(
      'main',
      { class: 'pad stack' },
      h('p', { class: 'muted small row' }, entry.kindTitle, pendingPill(entry)),
      canFill
        ? h('button', { class: 'btn primary', on: { click: () => void doFill(entry.id) } }, `Fill on ${host}`)
        : null,
      entry.kind === 'passkey'
        ? notice('Passkeys stay on your phone. When a site asks, choose “Use a phone or tablet” and scan the code with your phone.')
        : null,
      h('div', { class: 'card' }, ...rows),
    ),
  );
}

function totpRow(entry: EntrySummary) {
  const code = h('span', { class: 'mono code' }, '··· ···');
  const timer = h('span', { class: 'timer' });
  let current = '';
  let alive = true;
  let busy = false;
  const tick = async () => {
    if (busy || !alive) return;
    busy = true;
    try {
      const t = await send({ type: 'totp', id: entry.id });
      current = t.code;
      code.textContent = formatTotpCode(t.code);
      timer.textContent = `${t.secondsRemaining}s`;
      timer.classList.toggle('soon', t.secondsRemaining <= 5);
    } catch (error) {
      alive = false;
      if (error instanceof RequestError && error.code === 'locked') void guard(() => Promise.reject(error));
      else code.textContent = 'Unavailable';
    } finally {
      busy = false;
    }
  };
  void tick();
  const id = window.setInterval(() => void tick(), 1000);
  stopTicker = () => {
    alive = false;
    window.clearInterval(id);
  };
  return detailRow(
    '2FA code',
    h('span', { class: 'totp' }, code, timer),
    iconButton('copy', 'Copy 2FA code', () => {
      if (current) void guard(() => writeClipboard(current, '2FA code'));
    }),
  );
}

function labelForHost(host: string): string {
  const parts = host.replace(/^www\./, '').split('.');
  const name = parts.length > 1 ? (parts[parts.length - 2] ?? host) : host;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** New login (entry null) or edit an existing one. */
async function renderEditor(entry: EntrySummary | null) {
  stopTicker?.();
  let password = '';
  if (entry?.hasPrimary) {
    const got = await guard(() => send({ type: 'reveal', id: entry.id, target: { what: 'primary' } }));
    if (got === undefined) return;
    password = got.value;
  }
  const host = page?.host.replace(/^www\./, '') ?? '';
  const field = (label: string, input: HTMLElement, ...extra: (Node | null)[]) =>
    h('label', { class: 'form-field' }, h('span', { class: 'detail-label' }, label), input, ...extra);
  const name = h('input', { class: 'field', value: entry?.label ?? (host ? labelForHost(host) : ''), autocomplete: 'off', spellcheck: 'false' });
  const user = h('input', { class: 'field', value: entry?.username ?? '', autocomplete: 'off', spellcheck: 'false' });
  const pass = h('input', { class: 'field mono', type: 'password', autocomplete: 'off', spellcheck: 'false' });
  pass.value = password;
  const sites = h('input', {
    class: 'field',
    value: entry ? entry.domains.join(', ') : host,
    placeholder: 'example.com',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const notes = h('textarea', { class: 'field', rows: 3 }, entry?.notes ?? '');
  const meter = h('span', { class: 'meter small' });
  let asked = 0;
  const updateMeter = () => {
    const value = pass.value;
    const ticket = ++asked;
    if (!value) {
      meter.textContent = '';
      meter.className = 'meter small';
      return;
    }
    void send({ type: 'strength', password: value }).then(
      (s) => {
        if (ticket !== asked) return; // typed on meanwhile
        meter.textContent = s.hint ? `${s.label} · ${s.hint}` : s.label;
        meter.className = `meter small s${s.score}`;
      },
      () => undefined,
    );
  };
  pass.addEventListener('input', updateMeter);
  updateMeter();
  const toggle = h('button', { class: 'btn small', type: 'button' }, 'Show');
  toggle.addEventListener('click', () => {
    const show = pass.type === 'password';
    pass.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show';
  });
  const generate = (kind: 'random' | 'words') => {
    pass.value = kind === 'random' ? generatePassword(20) : generatePassphrase(5);
    pass.type = 'text';
    toggle.textContent = 'Hide';
    updateMeter();
  };
  const error = h('p', { class: 'error', role: 'alert' });
  const save = h('button', { class: 'btn primary', type: 'submit' }, 'Save');
  const form = h(
    'form',
    { class: 'pad stack' },
    field('Name', name),
    field('Username or email', user),
    field(
      'Password',
      h('div', { class: 'row nowrap' }, pass, toggle),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn small', type: 'button', on: { click: () => generate('random') } }, 'Generate'),
        h('button', { class: 'btn small', type: 'button', on: { click: () => generate('words') } }, 'Passphrase'),
        meter,
      ),
    ),
    field('Websites', sites, h('span', { class: 'muted small' }, 'Separate several with commas.')),
    field('Notes', notes),
    error,
    h('div', { class: 'row' }, save, h('button', { class: 'btn', type: 'button', on: { click: () => (entry ? renderDetail(entry) : render()) } }, 'Cancel')),
    h(
      'p',
      { class: 'muted small' },
      'Saved here first, encrypted. Your phone applies it from the backup folder after you review it there.',
    ),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const fields: LoginFields = {
      label: name.value,
      username: user.value,
      password: pass.value,
      websites: normalizeWebsites(sites.value),
      notes: notes.value,
    };
    save.disabled = true;
    error.textContent = '';
    void (async () => {
      try {
        const res = await send({ type: 'save-login', id: entry?.id ?? null, fields });
        status = res.status;
        pass.value = '';
        const where = await pushChanges();
        toast(
          where === 'folder'
            ? 'Saved · sent to your backup folder'
            : where === 'needs-permission'
              ? 'Saved in this browser'
              : 'Saved in this browser · export it from Settings',
        );
        await load();
        const saved = entries.find((e) => e.id === res.id);
        if (saved) renderDetail(saved);
        else render();
      } catch (e) {
        save.disabled = false;
        if (e instanceof RequestError && e.code === 'locked') {
          status = await send({ type: 'status' });
          render();
          return;
        }
        error.textContent = e instanceof Error ? e.message : 'Could not save.';
      }
    })();
  });
  mount(
    root,
    h(
      'header',
      { class: 'bar' },
      iconButton('back', 'Back', () => (entry ? renderDetail(entry) : render())),
      h('span', { class: 'title' }, entry ? 'Edit login' : 'New login'),
    ),
    form,
  );
  (entry ? pass : name).focus();
}

async function lockNow() {
  status = await send({ type: 'lock' });
  banner = null;
  render();
}

async function start() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  try {
    status = await send({ type: 'status' });
  } catch (error) {
    mount(root, h('p', { class: 'pad error' }, error instanceof Error ? error.message : 'Could not start.'));
    return;
  }
  render();
}

void start();
