/** Which TOTP time step `nowMs` falls in, and the whole seconds left in it (1..period). */
export function totpWindow(nowMs: number, period: number): { counter: number; secondsRemaining: number } {
  const safePeriod = period > 0 ? period : 30;
  const seconds = Math.floor(nowMs / 1000);
  return {
    counter: Math.floor(seconds / safePeriod),
    secondsRemaining: safePeriod - (seconds % safePeriod),
  };
}

/** What a screen reader says for a code: digits one by one, then the time left. */
export function totpSpokenLabel(code: string, secondsRemaining: number): string {
  return `${code.split('').join(' ')}, ${secondsRemaining} seconds left`;
}
