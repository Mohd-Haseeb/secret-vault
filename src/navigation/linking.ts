import { LinkingOptions } from '@react-navigation/native';
import { EntryKind } from '../types';
import { ENTRY_KIND_ORDER } from '../vault/templates';
import { DEEP_LINK_PREFIX, RootStackParamList } from './types';

type Route = { name: keyof RootStackParamList; params?: object };

/** Kinds the editor can create (not `passkey`: those only come from the sign-in sheet). */
function creatableKind(arg: string | undefined): EntryKind {
  return arg && (ENTRY_KIND_ORDER as string[]).includes(arg) ? (arg as EntryKind) : 'login';
}

/** Exported for tests. Unknown paths open the vault list. */
export function parsePath(path: string): Route[] {
  const clean = path.split(/[?#]/)[0].replace(/^\/+|\/+$/g, '');
  const [head, arg] = clean.split('/');
  switch (head) {
    case 'search':
      return [{ name: 'VaultList', params: { focusSearch: true } }];
    case 'new': {
      const kind = creatableKind(arg);
      return [{ name: 'VaultList' }, { name: 'SecretEditor', params: { kind } }];
    }
    case 'generate':
      return [{ name: 'VaultList' }, { name: 'PasswordGenerator' }];
    case 'pending-save':
    default:
      return [{ name: 'VaultList' }];
  }
}

/**
 * Deep links never trigger auth themselves: target screens are plain forms;
 * secrets are only read after the user acts, and the lock overlay covers
 * everything while the vault is locked.
 */
export const linking: LinkingOptions<RootStackParamList> = {
  prefixes: [DEEP_LINK_PREFIX],
  getStateFromPath: (path) => {
    const routes = parsePath(path);
    return { routes: routes as never, index: routes.length - 1 } as never;
  },
};
