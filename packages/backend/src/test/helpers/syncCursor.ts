// A `since` cursor for /api/sync a little before an event id, for tests that read their own events back from a shared log.
//
// Why "a little before": /api/sync reads `since` as a JS number, and a long-lived test database's event ids can be past 2^53,
// where Number() can round the cursor UP past the test's own events. Stepping back BACKOFF ids first covers that rounding;
// re-sending a few older rows is harmless. Never below 0: `since` is a strict cursor (routes/sync.ts sinceCursor), so a
// negative one is a 400. On a fresh database (fewer than BACKOFF events) the answer is 0.

const BACKOFF = 256n;

/** The cursor BACKOFF ids before `eventId` (an id or MAX(id) as text, bigint or number), never below 0. */
export function cursorBefore(eventId: string | bigint | number | null | undefined): number {
  const id = eventId === null || eventId === undefined || eventId === "" ? 0n : BigInt(eventId);
  const back = id - BACKOFF;
  return Number(back < 0n ? 0n : back);
}
