/**
 * Delta-sync paging: keyset cursors — `base64("sortValue|id")` — and the
 * `since` high-water-mark boundary.
 *
 * Shared by every delta-sync endpoint (comments, descriptions, plans) so one
 * cursor format and one boundary rule exist rather than one per resource.
 */

import { HttpError } from './http';

/** Encode a keyset cursor from the last row's sort value and id. */
export function encodeCursor(sortValue: string, id: string): string {
  return btoa(`${sortValue}|${id}`);
}

/** Decode a cursor, throwing 400 on anything malformed. Null passes through. */
export function decodeCursor(raw: string | null): { sortValue: string; id: string } | null {
  if (!raw) return null;
  let decoded: string;
  try {
    decoded = atob(raw);
  } catch {
    throw new HttpError(400, 'invalid_cursor', 'cursor is not valid base64');
  }
  const sep = decoded.indexOf('|');
  if (sep === -1) {
    throw new HttpError(400, 'invalid_cursor', 'malformed cursor');
  }
  return { sortValue: decoded.slice(0, sep), id: decoded.slice(sep + 1) };
}

/**
 * The `updated_at` for a write a delta feed serves, taken immediately before
 * the statement that commits it. A stamp taken earlier (before the reads, the
 * rate-limit round trip or a photo's upload) can predate a concurrent reader's
 * `syncedAt`, and the feed would then never return the write to that reader.
 */
export function writeStamp(): string {
  return new Date().toISOString();
}

/** An ISO date, optionally with a time and a zone (none is UTC). */
const SINCE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * A feed's `since` query value as the canonical form `updated_at` is stored in
 * (`2026-01-02T03:04:05.678Z`), or null when absent or empty (a snapshot).
 *
 * The filter compares strings, so another spelling of a time has to be
 * rewritten first: `…05Z` sorts after `…05.678Z` and an offset sorts by its
 * local hour, and both would silently leave changes out. Anything that is not a
 * time is 400 `invalid_since`, not an empty delta carrying a fresh `syncedAt`
 * the caller would go on from. A `+` left unescaped in the query string arrives
 * as a space, so that is read as the `+` it was.
 */
export function readSince(url: URL): string | null {
  const raw = url.searchParams.get('since');
  if (!raw) return null;
  const value = raw.replace(/ (?=\d{2}:\d{2}$)/, '+');
  const ms = SINCE_RE.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) {
    throw new HttpError(400, 'invalid_since', 'since must be an ISO 8601 time, such as 2026-01-02T03:04:05.678Z');
  }
  return new Date(ms).toISOString();
}

/**
 * Add a delta feed's `since` filter on `column` (an ISO `updated_at`).
 *
 * `>=`, not `>`. Every feed stamps `syncedAt` *before* its SELECT runs and the
 * client sends that stamp back as the next `since`, so a write committed in
 * the same millisecond just after the stamp has `updated_at == since`; with
 * `>` it falls between two pulls and is never delivered. Re-delivering the
 * boundary row is free: every client applies a feed row as an idempotent
 * upsert / tombstone (and plans are last-writer-wins with an equal `updatedAt`
 * a no-op), so a row seen twice changes nothing.
 */
export function appendSinceFilter(conditions: string[], binds: unknown[], column: string, since: string): void {
  conditions.push(`${column} >= ?`);
  binds.push(since);
}
