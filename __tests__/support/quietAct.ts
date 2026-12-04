/** VirtualizedList schedules its own timer updates; the act() warning for them is noise in screen tests. */
export function quietActWarnings() {
  const original = console.error;
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && (args[0].includes('not wrapped in act') || args[0].includes('was not handled by any navigator'))) return;
      original(...args);
    });
  });
  afterAll(() => jest.restoreAllMocks());
}
