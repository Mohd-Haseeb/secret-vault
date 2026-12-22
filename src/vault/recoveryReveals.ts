/**
 * Which entries have their recovery codes on screen right now (after the reveal's auth), so
 * ticking one off doesn't prompt again. The detail screen grants this when it shows the codes and
 * revokes it the moment they are dropped (hide, lock, leaving the screen). Ids only.
 */
const revealed = new Set<string>();

export const recoveryReveals = {
  grant(entryId: string) {
    revealed.add(entryId);
  },
  revoke(entryId: string) {
    revealed.delete(entryId);
  },
  has(entryId: string) {
    return revealed.has(entryId);
  },
};
