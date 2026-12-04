/** Runs `task` over `items` with at most `limit` in flight; results keep input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker),
  );
  return results;
}

/** Secure-store reads in flight at once for bulk work (health check, backup, autofill sync). */
export const BULK_READ_CONCURRENCY = 6;

/** Secure-store writes in flight at once for bulk saves (import, restore). */
export const BULK_WRITE_CONCURRENCY = 6;
