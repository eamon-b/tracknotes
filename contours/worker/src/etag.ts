/**
 * Tile validators: the `ETag` a tile is served with, and whether a request
 * already holds that tile. Free of runtime dependencies so the root suite
 * tests it (`src/lib/contour-worker-etag.test.ts`).
 */

/**
 * A tile's `ETag`: a hash of its bytes, so it survives a re-upload of the
 * archive for every tile the new build did not change. Weak, because
 * Cloudflare compresses the response on its way out and would weaken a strong
 * one anyway.
 */
export async function tileEtag(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (const byte of digest.subarray(0, 16)) hex += byte.toString(16).padStart(2, '0');
  return `W/"${hex}"`;
}

/** An entity tag without its weakness marker: `If-None-Match` compares weakly (RFC 9110 §13.1.2). */
function opaqueTag(tag: string): string {
  return tag.trim().replace(/^W\//, '');
}

/** Whether an `If-None-Match` header names `etag`, i.e. the client's copy is current. */
export function matchesEtag(ifNoneMatch: string | null, etag: string | null): boolean {
  if (!ifNoneMatch || !etag) return false;
  if (ifNoneMatch.trim() === '*') return true;
  return ifNoneMatch.split(',').some((tag) => opaqueTag(tag) === opaqueTag(etag));
}
