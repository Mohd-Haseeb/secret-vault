/** An error whose message is shown to the user as is. */
export class Failure extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export const LOCKED = new Failure('Secret Vault is locked.', 'locked');
