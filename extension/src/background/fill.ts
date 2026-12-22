/**
 * Filling logins and cards into a tab. The functions injected into the page re-check the
 * frame's origin; everything else (which login fits which site, secure connection, the
 * user's confirmation) is decided here, never by the page.
 */
import { fillCard, type CardResult } from '../fill/fillCard';
import { fillPage, type FillResult } from '../fill/fillPage';
import { browserName } from '../shared/browser';
import type { FillCheck, Responses } from '../shared/messages';
import { matchesWebHost, pageInfo, type PageInfo } from '../shared/sites';
import { generateTotp, parseTotp } from '../shared/totp';
import { matchingLogins, parseCardExpiry, type VaultEntry } from '../shared/vault';
import { copyFromWorker } from './clipboard';
import { Failure } from './failure';
import { useVault } from './session';
import { readSettings } from './store';

/**
 * Payment providers whose card-field iframes a checkout page embeds. Chrome only lets the
 * extension into these frames when site access is on (in-page suggestions); with the default
 * click-only access the card is filled into the page's own fields.
 */
export const PAYMENT_FRAME_HOSTS = [
  'js.stripe.com',
  'assets.braintreegateway.com',
  'checkoutshopper-live.adyen.com',
] as const;

const blocked = () => new Failure(`${browserName()} doesn't let extensions fill this page. Copy the value instead.`);

export async function tabPage(tabId: number): Promise<PageInfo | null> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return pageInfo(tab?.url);
}

export async function totpCode(entry: VaultEntry): Promise<string | undefined> {
  const params = entry.totp ? parseTotp(entry.totp) : null;
  return params ? (await generateTotp(params)).code : undefined;
}

export type FillTarget = { tabId: number; frameIds?: number[] };

function injectionTarget(t: FillTarget): chrome.scripting.InjectionTarget {
  return t.frameIds ? { tabId: t.tabId, frameIds: t.frameIds } : { tabId: t.tabId, allFrames: true };
}

export async function fillLogin(
  entry: VaultEntry,
  page: PageInfo,
  target: FillTarget,
  accepted: FillCheck[] = [],
): Promise<Responses['fill']> {
  if (entry.kind !== 'login') throw new Failure('Only logins can be filled here.');
  if (!matchesWebHost(entry.websites, page.host, entry.appCertKeys) && !accepted.includes('mismatch')) {
    return { result: 'confirm', check: 'mismatch', host: page.host };
  }
  if (!page.secure && !accepted.includes('insecure')) {
    return { result: 'confirm', check: 'insecure', host: page.host };
  }
  const code = await totpCode(entry);
  // activeTab gives access to this tab's own origin only, so cross-origin frames are skipped
  // by Chrome, and fillPage re-checks the origin in every frame it runs in.
  const results = await chrome.scripting
    .executeScript({
      target: injectionTarget(target),
      func: fillPage,
      args: [{ origin: page.origin, username: entry.username || undefined, password: entry.secret || undefined, totp: code }],
    })
    .catch(() => {
      throw blocked();
    });
  const outcome = { username: false, password: false, totp: false };
  for (const r of results) {
    const res = r.result as FillResult | undefined;
    if (!res) continue;
    outcome.username ||= res.username;
    outcome.password ||= res.password;
    outcome.totp ||= res.totp;
  }
  if (!outcome.username && !outcome.password && !outcome.totp) return { result: 'nothing-to-fill' };

  // The 2FA step usually comes on the next page: have the code ready on the clipboard.
  let totpCopied = false;
  let clearInSeconds = 0;
  if (code && !outcome.totp && (await readSettings()).copyTotpAfterFill) {
    const clear = await copyFromWorker(code).catch(() => null);
    if (clear !== null) {
      totpCopied = true;
      clearInSeconds = clear;
    }
  }
  return { result: 'filled', outcome, totpCopied, clearInSeconds };
}

export async function fillCardInto(
  entry: VaultEntry,
  page: PageInfo,
  target: FillTarget,
  accepted: FillCheck[] = [],
): Promise<Responses['fill']> {
  if (entry.kind !== 'card') throw new Failure('Only payment cards can be filled here.');
  if (!page.secure && !accepted.includes('insecure')) {
    return { result: 'confirm', check: 'insecure', host: page.host };
  }
  const field = (key: string) =>
    entry.fields.find((f) => f.key === key)?.value || entry.secretFields.find((f) => f.key === key)?.value || undefined;
  const expiry = parseCardExpiry(field('expiry'));
  const results = await chrome.scripting
    .executeScript({
      target: injectionTarget(target),
      func: fillCard,
      args: [
        {
          origin: page.origin,
          paymentHosts: [...PAYMENT_FRAME_HOSTS],
          number: entry.secret || undefined,
          holder: field('holder'),
          month: expiry?.month,
          year: expiry?.year,
          cvv: field('cvv'),
        },
      ],
    })
    .catch(() => {
      throw blocked();
    });
  let fields = 0;
  for (const r of results) fields += (r.result as CardResult | undefined)?.fields ?? 0;
  if (fields === 0) return { result: 'nothing-to-fill' };
  return { result: 'card-filled', outcome: { fields } };
}

/**
 * Keyboard shortcut and right-click "Fill": fills at once when the page has exactly one
 * saved login and a secure connection, otherwise opens the popup to choose (or unlock).
 */
export async function quickFill(tab: chrome.tabs.Tab | undefined): Promise<void> {
  const openPopup = () => chrome.action.openPopup().catch(() => undefined);
  if (tab?.id === undefined) return void openPopup();
  const open = await useVault();
  const page = pageInfo(tab.url);
  if (!open || !page) return void openPopup();
  const matches = matchingLogins(open.payload.entries, page.host);
  const only = matches.length === 1 ? matches[0] : undefined;
  if (!only || !page.secure) return void openPopup();
  const result = await fillLogin(only, page, { tabId: tab.id }).catch(() => null);
  if (!result || result.result !== 'filled') return void openPopup();
}
