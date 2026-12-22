import { browserName, isFirefox, openShortcutSettings } from '../shared/browser';
import {
  checkFolder,
  clearFolder,
  downloadChangesFile,
  foldersSupported,
  loadFolder,
  newestBackup,
  requestFolderAccess,
  saveFolder,
  syncChangesFile,
} from '../shared/folder';
import {
  AUTO_LOCK_CHOICES,
  CLIPBOARD_CHOICES,
  RequestError,
  send,
  type CandidateFile,
  type ChangeSummary,
  type HealthView,
  type Settings,
  type Status,
} from '../shared/messages';
import { createDeviceUnlock, describeDeviceError, deviceUnlockSupported, readDeviceUnlock } from '../shared/webauthn';
import { formatDate, h, icon, mount, plural } from '../ui/dom';

const root = document.getElementById('app') as HTMLElement;
const toastEl = document.getElementById('toast') as HTMLElement;

/** Must match SITE_ORIGINS in src/background/inline.ts and the manifest. */
const SITE_ORIGINS = ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'];

let status: Status;
let folderName: string | null = null;
let folderAccess: PermissionState | null = null;
let folderWrite: PermissionState | null = null;
/** A file waiting for its password (picked, or found in the folder). */
let pending: CandidateFile | null = null;
let pendingError = '';
let changes: ChangeSummary[] = [];
let health: HealthView | null = null;

const supportsFolders = foldersSupported();

function toast(text: string, tone: 'ok' | 'error' = 'ok') {
  toastEl.textContent = text;
  toastEl.className = `toast show ${tone}`;
  window.setTimeout(() => toastEl.classList.remove('show'), 3200);
}

async function run(work: () => Promise<void>) {
  try {
    await work();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return; // picker cancelled
    if (error instanceof RequestError && error.code === 'locked') {
      toast('Secret Vault locked.', 'error');
      await render();
      return;
    }
    toast(error instanceof Error ? error.message : 'Something went wrong.', 'error');
  }
}

async function refreshState() {
  status = await send({ type: 'status' });
  const dir = supportsFolders ? await loadFolder().catch(() => null) : null;
  folderName = dir?.name ?? null;
  folderAccess = dir ? await dir.queryPermission({ mode: 'read' }) : null;
  folderWrite = dir ? await dir.queryPermission({ mode: 'readwrite' }) : null;
  changes = [];
  health = null;
  if (status.unlocked) {
    changes = (await send({ type: 'changes' }).catch(() => null))?.changes ?? [];
    health = await send({ type: 'health' }).catch(() => null);
  }
}

async function render() {
  await refreshState();
  const scrollY = window.scrollY;
  document.title = `Secret Vault for ${browserName()}`;
  mount(
    root,
    h(
      'header',
      { class: 'page-head' },
      h('img', { src: 'icons/icon-48.png', alt: '', class: 'page-icon' }),
      h(
        'div',
        null,
        h('h1', null, `Secret Vault for ${browserName()}`),
        h('p', { class: 'muted' }, 'Your phone vault in this browser. No network access, no account.'),
      ),
    ),
    vaultSection(),
    pending ? passwordSection(pending) : null,
    status.hasVault ? changesSection() : null,
    status.unlocked && health ? healthSection(health) : null,
    loadSection(),
    syncSection(),
    settingsSection(status.settings),
    status.hasVault && deviceUnlockSupported() ? deviceSection() : null,
    suggestionsSection(status.settings),
    aboutSection(),
    status.hasVault ? removeSection() : null,
  );
  window.scrollTo(0, scrollY);
  root.querySelector<HTMLInputElement>('input[data-autofocus]')?.focus();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

function section(title: string, ...body: (Node | string | null)[]) {
  return h('section', { class: 'card stack' }, h('h2', null, title), ...body);
}

function switchRow(label: string, description: string, checked: boolean, onChange: (on: boolean) => void) {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h(
    'label',
    { class: 'switch' },
    input,
    h('span', { class: 'switch-text' }, h('strong', null, label), h('span', { class: 'muted small' }, description)),
  );
}

function vaultSection() {
  const meta = status.meta;
  if (!status.hasVault || !meta) {
    return section(
      'Get started',
      h(
        'ol',
        { class: 'steps' },
        h('li', null, 'On your phone, open Secret Vault → Backup and export a backup (or turn on automatic backups).'),
        h('li', null, 'Move the .svbackup file to this computer, or sync the backup folder to it (see “Sync with your phone”).'),
        h('li', null, 'Load it below and enter your backup password.'),
      ),
    );
  }
  return section(
    'Your vault',
    h(
      'dl',
      { class: 'facts' },
      h('dt', null, 'Backup'),
      h('dd', null, `${formatDate(meta.exportedAt || meta.importedAt)} · ${plural(meta.entryCount, 'item')}`),
      h('dt', null, 'File'),
      h('dd', null, `${meta.source.name}${meta.source.kind === 'folder' ? ' (backup folder)' : ''}`),
      h('dt', null, 'Loaded'),
      h('dd', null, formatDate(meta.importedAt)),
      h('dt', null, 'State'),
      h('dd', null, status.unlocked ? 'Unlocked' : 'Locked'),
    ),
    status.unlocked
      ? h('button', { class: 'btn', on: { click: () => void run(async () => { await send({ type: 'lock' }); await render(); }) } }, 'Lock now')
      : unlockForm(),
  );
}

function unlockForm() {
  const input = h('input', {
    type: 'password',
    class: 'field',
    placeholder: 'Backup password',
    'aria-label': 'Backup password',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Unlock');
  const form = h('form', { class: 'stack' }, input, h('div', { class: 'row' }, submit, deviceUnlockButton()));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = input.value;
    if (!password) return;
    submit.disabled = true;
    void run(async () => {
      try {
        const folder = await checkFolder(status.meta).catch(() => ({ state: 'none' }) as const);
        const res = await send({ type: 'unlock', password, candidate: folder.state === 'newer' ? folder.candidate : undefined });
        if (res.candidate === 'loaded') {
          toast('Loaded the newest backup from your folder.');
          await syncChangesFile().catch(() => undefined);
        }
      } finally {
        input.value = '';
        await render();
      }
    });
  });
  return form;
}

function deviceUnlockButton() {
  const device = status.device;
  if (!device || device.stale) return null;
  return h(
    'button',
    {
      class: 'btn',
      type: 'button',
      on: {
        click: () =>
          void run(async () => {
            let prf: string;
            try {
              prf = await readDeviceUnlock(device);
            } catch (error) {
              toast(describeDeviceError(error), 'error');
              return;
            }
            const folder = await checkFolder(status.meta).catch(() => ({ state: 'none' }) as const);
            const res = await send({ type: 'device-unlock', prf, candidate: folder.state === 'newer' ? folder.candidate : undefined });
            if (res.candidate === 'loaded') await syncChangesFile().catch(() => undefined);
            await render();
          }),
      },
    },
    icon('finger'),
    ' Fingerprint or PIN',
  );
}

function passwordSection(candidate: CandidateFile) {
  const input = h('input', {
    type: 'password',
    class: 'field',
    placeholder: 'Backup password',
    'aria-label': 'Backup password',
    autocomplete: 'off',
    spellcheck: 'false',
    'data-autofocus': true,
  });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Open backup');
  const form = h(
    'form',
    { class: 'stack' },
    h('p', null, 'Enter the backup password for ', h('strong', null, candidate.source.name), '.'),
    input,
    pendingError ? h('p', { class: 'error', role: 'alert' }, pendingError) : null,
    h('div', { class: 'row' }, submit, h('button', { class: 'btn', type: 'button', on: { click: () => { pending = null; pendingError = ''; void render(); } } }, 'Cancel')),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = input.value;
    if (!password) return;
    input.disabled = true;
    submit.disabled = true;
    submit.textContent = 'Opening…';
    void (async () => {
      try {
        const next = await send({ type: 'import', text: candidate.text, password, source: candidate.source });
        pending = null;
        pendingError = '';
        await syncChangesFile().catch(() => undefined);
        toast(`Loaded ${plural(next.meta?.entryCount ?? 0, 'item')}. Secret Vault is unlocked.`);
      } catch (error) {
        pendingError = error instanceof Error ? error.message : 'Could not open the backup.';
      }
      input.value = '';
      await render();
    })();
  });
  return h('section', { class: 'card stack highlight' }, h('h2', null, 'Open backup'), form);
}

function changesSection() {
  if (status.changes.stale) {
    return h(
      'section',
      { class: 'card stack', id: 'changes' },
      h('h2', null, 'Changes waiting for your phone'),
      h(
        'p',
        { class: 'notice warn' },
        'Changes made earlier in this browser are locked with a different backup password than the backup loaded now. ' +
          'Load a backup with that password to send them, or discard them.',
      ),
      h(
        'button',
        {
          class: 'btn danger',
          on: {
            click: () =>
              void run(async () => {
                if (!window.confirm('Discard the changes made in this browser? They are not on your phone.')) return;
                await send({ type: 'discard-changes' });
                await render();
              }),
          },
        },
        'Discard them',
      ),
    );
  }
  if (!status.unlocked) return null;
  if (changes.length === 0) {
    return h(
      'section',
      { class: 'card stack', id: 'changes' },
      h('h2', null, 'Changes waiting for your phone'),
      h('p', { class: 'muted small' }, 'None. Logins you add or edit in this browser wait here until your phone has applied them.'),
    );
  }
  const writeBlock = folderName
    ? folderWrite === 'granted'
      ? h('p', { class: 'small' }, icon('sync'), ' Sent to ', h('strong', null, folderName), '. Your phone picks them up from there.')
      : h(
          'div',
          { class: 'row' },
          h('span', { class: 'small' }, `Allow Secret Vault to save them in “${folderName}”.`),
          h(
            'button',
            {
              class: 'btn small primary',
              on: {
                click: () =>
                  void run(async () => {
                    if (!(await requestFolderAccess('readwrite'))) return;
                    await syncChangesFile();
                    toast('Sent to your backup folder.');
                    await render();
                  }),
              },
            },
            'Allow',
          ),
        )
    : h(
        'p',
        { class: 'muted small' },
        'No backup folder: save the changes file and open it on your phone (Secret Vault → Backup → Apply changes from Chrome).',
      );
  return h(
    'section',
    { class: 'card stack', id: 'changes' },
    h('h2', null, `Changes waiting for your phone (${changes.length})`),
    h(
      'div',
      null,
      ...changes.map((c) =>
        h(
          'div',
          { class: 'change-row' },
          h(
            'div',
            { class: 'change-text' },
            h('strong', null, c.label),
            h(
              'span',
              { class: 'muted small' },
              `${c.op === 'create' ? 'New login' : `Changed ${c.fields.join(', ')}`} · ${formatDate(c.at)}`,
              c.orphaned ? ' · deleted on your phone, will be skipped' : '',
            ),
          ),
          h(
            'button',
            {
              class: 'btn small quiet',
              on: {
                click: () =>
                  void run(async () => {
                    if (!window.confirm(`Undo this change to “${c.label}”?`)) return;
                    await send({ type: 'discard-changes', ids: [c.id] });
                    await syncChangesFile().catch(() => undefined);
                    await render();
                  }),
              },
            },
            'Undo',
          ),
        ),
      ),
    ),
    writeBlock,
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'btn',
          on: {
            click: () =>
              void run(async () => {
                const n = await downloadChangesFile();
                if (n) toast(`Saved a file with ${plural(n, 'change')}.`);
              }),
          },
        },
        icon('file'),
        ' Save changes file',
      ),
      folderName && folderWrite === 'granted'
        ? h(
            'button',
            {
              class: 'btn quiet',
              on: {
                click: () =>
                  void run(async () => {
                    await syncChangesFile();
                    toast('Sent again.');
                  }),
              },
            },
            'Send again',
          )
        : null,
    ),
    h(
      'p',
      { class: 'muted small' },
      'The file is encrypted with your backup password. On your phone, Secret Vault shows what changed and applies it only when you confirm. ' +
        'Once a newer backup from your phone includes them, they disappear from this list.',
    ),
  );
}

function healthSection(view: HealthView) {
  const r = view.report;
  const name = (id: string) => view.items[id];
  const list = (ids: string[], extra?: (id: string) => string) =>
    h(
      'ul',
      null,
      ...ids.slice(0, 50).map((id) => {
        const item = name(id);
        return h('li', null, item ? `${item.label} · ${item.sub}` : id, extra ? extra(id) : '');
      }),
    );
  const group = (title: string, why: string, body: Node) =>
    h('div', { class: 'health-group' }, h('strong', null, title), h('span', { class: 'muted small' }, why), body);
  const groups: Node[] = [];
  if (r.common.length) groups.push(group(`Common (${r.common.length})`, 'In lists of leaked passwords. Change these first.', list(r.common)));
  if (r.reused.length) {
    groups.push(
      group(
        `Reused (${r.reused.reduce((n, g) => n + g.length, 0)})`,
        'The same password on several items: one leak opens all of them.',
        h('ul', null, ...r.reused.map((g) => h('li', null, g.map((id) => name(id)?.label ?? id).join(', ')))),
      ),
    );
  }
  if (r.weak.length) groups.push(group(`Weak (${r.weak.length})`, 'Short or simple.', list(r.weak.map((w) => w.id))));
  if (r.old.length) {
    const old = new Map(r.old.map((o) => [o.id, o.changedAt]));
    groups.push(
      group(
        `Old (${r.old.length})`,
        'Not changed for over a year. Fine if it’s strong and only used here.',
        list([...old.keys()], (id) => ` · since ${formatDate(old.get(id) ?? '')}`),
      ),
    );
  }
  if (r.expiringCards.length) {
    groups.push(
      group(
        `Cards and IDs expiring (${r.expiringCards.length})`,
        'Expired, or expiring soon: cards within 60 days, ID documents within 180 days.',
        list(
          r.expiringCards.map((c) => c.id),
          (id) => {
            const c = r.expiringCards.find((x) => x.id === id);
            return c ? ` · ${c.expired ? 'expired' : 'expires'} ${c.expiry}` : '';
          },
        ),
      ),
    );
  }
  if (r.oldApiKeys.length) groups.push(group(`Old API keys (${r.oldApiKeys.length})`, 'Not rotated for over a year.', list(r.oldApiKeys.map((k) => k.id))));
  if (r.withoutTotp.length) {
    groups.push(group(`Without 2FA (${r.withoutTotp.length})`, 'Sites where adding a 2FA code would help, if the site offers it.', list(r.withoutTotp)));
  }
  return h(
    'section',
    { class: 'card stack', id: 'health' },
    h('h2', null, 'Password health'),
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'score' }, `${r.score}`),
      h('span', { class: 'muted' }, `out of 100 · ${plural(r.checkedCount, 'password')} checked, offline`),
    ),
    ...(groups.length ? groups : [h('p', null, 'No problems found.')]),
    h(
      'p',
      { class: 'muted small' },
      'Checked on this computer against a built-in list of 100,000 common passwords; nothing is sent anywhere. Fix logins here (popup → item → Edit) or on your phone.',
    ),
  );
}

async function offer(candidate: CandidateFile) {
  // While unlocked, a newer automatic backup with the same password opens without asking.
  if (status.unlocked) {
    const res = await send({ type: 'refresh', candidate });
    if (res.result === 'loaded') {
      toast('Loaded the newest backup.');
      await syncChangesFile().catch(() => undefined);
      pending = null;
      return;
    }
    if (res.result === 'same') {
      toast('Already up to date.');
      return;
    }
  }
  pending = candidate;
  pendingError = '';
}

function loadSection() {
  const fileInput = h('input', { type: 'file', accept: '.svbackup,application/json', class: 'hidden' });
  fileInput.addEventListener('change', () =>
    void run(async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      pending = { text: await file.text(), source: { kind: 'file', name: file.name, modified: file.lastModified } };
      pendingError = '';
      await render();
    }),
  );

  const chooseFolder = () =>
    run(async () => {
      // Read and write: the extension writes its changes file there (and nothing else).
      const dir = await window.showDirectoryPicker({ id: 'secret-vault-backups', mode: 'readwrite' });
      await saveFolder(dir);
      const file = await newestBackup(dir);
      if (!file) {
        toast(`No Secret Vault backups in “${dir.name}” yet.`, 'error');
      } else {
        await offer({ text: await file.text(), source: { kind: 'folder', name: file.name, modified: file.lastModified } });
      }
      if (status.unlocked) await syncChangesFile().catch(() => undefined);
      await render();
    });

  const checkNow = () =>
    run(async () => {
      if (folderAccess !== 'granted' && !(await requestFolderAccess('readwrite'))) {
        toast('Secret Vault needs permission to use the folder.', 'error');
        await render();
        return;
      }
      const check = await checkFolder(status.meta);
      if (check.state === 'newer') await offer(check.candidate);
      else if (check.state === 'same') toast('Already up to date.');
      else if (check.state === 'empty') toast('No Secret Vault backups in that folder yet.', 'error');
      await render();
    });

  const stopFolder = () =>
    run(async () => {
      await clearFolder();
      toast('Stopped using the backup folder. The loaded copy stays.');
      await render();
    });

  const fileBlock = [
    h('button', { class: 'btn', on: { click: () => fileInput.click() } }, icon('file'), ' Choose backup file'),
    fileInput,
  ];
  const title = status.hasVault ? 'Update from your phone' : 'Load your vault';

  if (!supportsFolders) {
    return section(
      title,
      h(
        'p',
        { class: 'muted small' },
        `Choose a .svbackup file from Secret Vault → Backup. ${browserName()} can’t keep watching a folder, ` +
          'so pick the file again after each new backup. Loading one replaces the copy in this browser.',
      ),
      ...fileBlock,
    );
  }

  const folderBlock = folderName
    ? h(
        'div',
        { class: 'stack' },
        h('p', null, icon('folder'), ' ', h('strong', null, folderName), folderAccess === 'granted' ? '' : ' · needs permission this session'),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn', on: { click: () => void checkNow() } }, folderAccess === 'granted' ? 'Check for a newer backup' : 'Allow and check'),
          h('button', { class: 'btn', on: { click: () => void chooseFolder() } }, 'Choose another folder'),
          h('button', { class: 'btn quiet', on: { click: () => void stopFolder() } }, 'Stop using folder'),
        ),
      )
    : h('button', { class: 'btn', on: { click: () => void chooseFolder() } }, icon('folder'), ' Choose backup folder');

  return section(
    title,
    h('h3', null, 'Your automatic backup folder (recommended)'),
    h(
      'p',
      { class: 'muted small' },
      'Choose the folder your phone saves automatic backups to, once it is synced to this computer. ' +
        'When you unlock, the newest backup loads by itself, and changes you make here go back through the same folder. ' +
        `${browserName()} asks to let Secret Vault edit files there: it only ever writes its own changes file.`,
    ),
    folderBlock,
    h('h3', null, 'Or a backup file'),
    h('p', { class: 'muted small' }, 'Any .svbackup file from Secret Vault → Backup. Loading one replaces the copy in this browser.'),
    ...fileBlock,
  );
}

function syncSection() {
  return h(
    'section',
    { class: 'card stack', id: 'sync' },
    h('h2', null, 'Sync with your phone over Wi-Fi'),
    h(
      'p',
      { class: 'small' },
      'Neither the app nor this extension uses the network. To keep them in step without the cloud, let a file-sync app move the backup folder between them over your own Wi-Fi:',
    ),
    h(
      'ol',
      { class: 'steps small' },
      h('li', null, 'Install Syncthing on this computer and on your phone (on Android: “Syncthing-Fork”). It is free and open source.'),
      h('li', null, 'Pair the two devices (scan the QR code it shows) and share one folder between them, for example “SecretVault”.'),
      h('li', null, 'On your phone: Secret Vault → Backup → Automatic backups → choose that folder.'),
      h(
        'li',
        null,
        supportsFolders
          ? 'Here: “Choose backup folder” above → the same folder on this computer.'
          : 'Here: “Choose backup file” above → the newest file in that folder, again after each new backup. ' +
              'Save the changes file into the same folder to send your edits back.',
      ),
    ),
    h(
      'p',
      { class: 'muted small' },
      'Every file in that folder is encrypted with your backup password. For Wi-Fi only, turn off Syncthing’s “Global discovery” and “Relaying” (and on the phone, “Sync on Wi-Fi only”). ' +
        'Google Drive or Dropbox for desktop work too, but then the encrypted files pass through their servers.',
    ),
  );
}

function select<T extends number>(label: string, value: T, choices: readonly T[], text: (v: T) => string, onChange: (v: T) => void) {
  const el = h(
    'select',
    { class: 'field', 'aria-label': label },
    ...choices.map((c) => h('option', { value: String(c), selected: c === value }, text(c))),
  );
  el.addEventListener('change', () => onChange(Number(el.value) as T));
  return h('label', { class: 'setting' }, h('span', null, label), el);
}

function saveSettings(patch: Partial<Settings>) {
  return run(async () => {
    status = await send({ type: 'settings', settings: patch });
    toast('Saved.');
  });
}

function settingsSection(settings: Settings) {
  return section(
    'Security',
    select(
      'Lock after',
      settings.autoLockMinutes,
      AUTO_LOCK_CHOICES,
      (m) => (m === 0 ? `Only when ${browserName()} closes` : m >= 60 ? `${m / 60} hour${m === 60 ? '' : 's'} without use` : `${m} minutes without use`),
      (v) => void saveSettings({ autoLockMinutes: v }),
    ),
    select(
      'Clear copied items',
      settings.clipboardClearSeconds,
      CLIPBOARD_CHOICES,
      (s) => (s === 0 ? 'Never' : s >= 60 ? `After ${s / 60} minute${s === 60 ? '' : 's'}` : `After ${s} seconds`),
      (v) => void saveSettings({ clipboardClearSeconds: v }),
    ),
    switchRow(
      'Copy the 2FA code after filling',
      'When a login has a 2FA key and the page asks for the code later, it is ready to paste. Cleared like any copy.',
      settings.copyTotpAfterFill,
      (on) => void saveSettings({ copyTotpAfterFill: on }),
    ),
    h(
      'p',
      { class: 'muted small' },
      // Firefox doesn't tell extensions that the computer's screen locked.
      isFirefox()
        ? 'Secret Vault also locks when Firefox closes. Firefox can’t tell it when your computer locks, so keep a lock time set.'
        : 'Secret Vault also locks when your computer locks and when Chrome closes.',
    ),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        { class: 'btn quiet', on: { click: () => void run(openShortcutSettings) } },
        'Keyboard shortcuts',
      ),
      h('span', { class: 'muted small' }, 'Right-click a field → “Fill from Secret Vault” works too.'),
    ),
  );
}

function deviceSection() {
  const device = status.device;
  const setup = h(
    'button',
    {
      class: 'btn primary',
      on: {
        click: () =>
          void run(async () => {
            let made: Awaited<ReturnType<typeof createDeviceUnlock>>;
            try {
              made = await createDeviceUnlock();
            } catch (error) {
              toast(describeDeviceError(error), 'error');
              return;
            }
            await send({ type: 'device-setup', ...made });
            toast('Set up. Next time, unlock with your fingerprint, face or PIN.');
            await render();
          }),
      },
    },
    icon('finger'),
    device ? ' Set up again' : ' Set up',
  );
  return h(
    'section',
    { class: 'card stack', id: 'device' },
    h('h2', null, 'Unlock with fingerprint, face or PIN'),
    h(
      'p',
      { class: 'small' },
      'Use Windows Hello, Touch ID, your computer’s PIN or a security key instead of typing the backup password each time. ' +
        'Your backup password still works, and is needed after it changes on your phone.',
    ),
    device
      ? h(
          'p',
          { class: device.stale ? 'notice warn' : 'small' },
          device.stale
            ? 'Your backup password changed: unlock with it once, then set this up again.'
            : `On since ${formatDate(device.createdAt)}.`,
        )
      : null,
    status.unlocked
      ? h(
          'div',
          { class: 'row' },
          setup,
          device
            ? h(
                'button',
                {
                  class: 'btn quiet',
                  on: {
                    click: () =>
                      void run(async () => {
                        await send({ type: 'device-remove' });
                        toast('Turned off.');
                        await render();
                      }),
                  },
                },
                'Turn off',
              )
            : null,
        )
      : h('p', { class: 'muted small' }, 'Unlock first to set this up.'),
    h(
      'p',
      { class: 'notice warn' },
      'Anyone who can pass this computer’s check (or has the security key) can then open the vault in this Chrome profile without the backup password. ' +
        'If Chrome offers to save the passkey in Google Password Manager, that copy syncs to your Google account; choose this device or a security key instead.',
    ),
  );
}

function suggestionsSection(settings: Settings) {
  const on = settings.inlineSuggestions && status.siteAccess;
  return h(
    'section',
    { class: 'card stack', id: 'suggestions' },
    h('h2', null, 'Suggestions in sign-in fields'),
    switchRow(
      'Show saved logins under sign-in fields',
      'Click a username or password field and pick a login, without opening the popup. Secure (HTTPS) pages only.',
      on,
      (wanted) =>
        void run(async () => {
          if (wanted) {
            // The browser shows its own prompt for access to all websites.
            const granted = await chrome.permissions.request({ origins: SITE_ORIGINS });
            if (!granted) {
              toast(`${browserName()} did not grant site access, so suggestions stay off.`, 'error');
              await render();
              return;
            }
            status = await send({ type: 'settings', settings: { inlineSuggestions: true } });
            toast('On. Reload open tabs to see suggestions there.');
          } else {
            status = await send({ type: 'settings', settings: { inlineSuggestions: false } });
            await chrome.permissions.remove({ origins: SITE_ORIGINS }).catch(() => false);
            await send({ type: 'site-access-changed' });
            toast('Off. Secret Vault is back to acting only when you click it.');
          }
          await render();
        }),
    ),
    h(
      'p',
      { class: 'notice warn' },
      (isFirefox()
        ? 'This needs Firefox’s “access your data for all websites” permission: '
        : 'This needs Chrome’s “read and change data on all websites” access: ') +
        'a small script then runs on every secure page to spot sign-in fields. ' +
        'Pages only ever see the login you pick, filled in; the list of names is shown in a box the page cannot read. ' +
        'Off, the extension touches a page only when you click it. With this on, cards can also be filled into payment providers’ card boxes (Stripe, Braintree, Adyen).',
    ),
  );
}

function aboutSection() {
  return section(
    'How it works',
    h(
      'ul',
      { class: 'bullets' },
      h('li', null, 'Your phone stays the main copy. This browser keeps the backup file exactly as the app wrote it: encrypted.'),
      h('li', null, 'Unlocking decrypts it in memory. Nothing decrypted is written to disk; logins you add or edit here are stored encrypted until your phone has them.'),
      h('li', null, "The extension can't use the network. It touches a page only when you fill it (or, if you turned suggestions on, to spot sign-in fields)."),
      h('li', null, 'Edits made here reach the phone as an encrypted changes file that you review and apply in the app.'),
    ),
    h(
      'p',
      { class: 'notice warn' },
      'On this computer your vault is protected by your backup password, not by your phone’s secure hardware. Use a long password you don’t use anywhere else.',
    ),
  );
}

function removeSection() {
  return section(
    'Remove from this browser',
    h(
      'p',
      { class: 'muted small' },
      `Deletes the backup copy, any changes not yet on your phone${deviceUnlockSupported() ? ' and fingerprint unlock' : ''} from ${browserName()}. Your phone and your backup files are not affected.`,
    ),
    h(
      'button',
      {
        class: 'btn danger',
        on: {
          click: () =>
            void run(async () => {
              const extra = status.changes.count > 0 ? ` ${plural(status.changes.count, 'change')} not yet on your phone will be lost.` : '';
              if (!window.confirm(`Remove the vault from this browser?${extra}`)) return;
              await send({ type: 'forget' });
              pending = null;
              toast('Removed.');
              await render();
            }),
        },
      },
      'Remove vault',
    ),
  );
}

void render();
