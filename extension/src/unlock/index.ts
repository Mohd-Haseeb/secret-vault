// Small window that asks for the fingerprint / face / PIN (WebAuthn takes focus, which would
// close the popup). On success it reopens the popup and closes itself.
import { checkFolder, syncChangesFile } from '../shared/folder';
import { send, type Status } from '../shared/messages';
import { describeDeviceError, readDeviceUnlock } from '../shared/webauthn';
import { h, icon, mount } from '../ui/dom';

const root = document.getElementById('app') as HTMLElement;

async function attempt(status: Status, message: HTMLElement, button: HTMLButtonElement) {
  const device = status.device;
  if (!device) return;
  button.disabled = true;
  message.textContent = 'Waiting for your fingerprint, face or PIN…';
  message.className = 'muted';
  try {
    const prf = await readDeviceUnlock(device);
    const folder = await checkFolder(status.meta).catch(() => ({ state: 'none' }) as const);
    const res = await send({ type: 'device-unlock', prf, candidate: folder.state === 'newer' ? folder.candidate : undefined });
    // A newer backup may confirm changes made here: rewrite (or remove) the changes file.
    if (res.candidate === 'loaded') await syncChangesFile().catch(() => undefined);
    message.textContent = 'Unlocked.';
    await chrome.action.openPopup().catch(() => undefined);
    window.close();
  } catch (error) {
    message.textContent = describeDeviceError(error);
    message.className = 'error';
    button.disabled = false;
  }
}

async function main() {
  const status = await send({ type: 'status' });
  if (status.unlocked) {
    window.close();
    return;
  }
  const message = h('p', { class: 'muted' }, '');
  const button = h('button', { class: 'btn primary' }, icon('finger'), ' Try again');
  if (!status.device || status.device.stale) {
    mount(root, h('h1', null, 'Unlock'), h('p', null, 'Fingerprint unlock is not set up. Use your backup password.'));
    return;
  }
  button.addEventListener('click', () => void attempt(status, message, button));
  mount(root, h('img', { src: 'icons/icon-48.png', alt: '' }), h('h1', null, 'Unlock Secret Vault'), message, button);
  void attempt(status, message, button);
}

void main();
