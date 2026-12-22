/**
 * Tests for the tile worker's validators (contours/worker/src/etag.ts),
 * imported for real rather than copied.
 */

import { describe, it, expect } from 'vitest';
import { matchesEtag, tileEtag } from '../../contours/worker/src/etag';

const bytes = (...values: number[]) => new Uint8Array(values);

describe('tileEtag', () => {
  it('is a weak tag that depends on the bytes alone', async () => {
    const tag = await tileEtag(bytes(1, 2, 3));
    expect(tag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    expect(await tileEtag(bytes(1, 2, 3))).toBe(tag);
    expect(await tileEtag(bytes(1, 2, 4))).not.toBe(tag);
  });
});

describe('matchesEtag', () => {
  const tag = 'W/"abc"';

  it('matches the tag weakly, alone or in a list', () => {
    expect(matchesEtag('W/"abc"', tag)).toBe(true);
    expect(matchesEtag('"abc"', tag)).toBe(true);
    expect(matchesEtag('"other", W/"abc"', tag)).toBe(true);
    expect(matchesEtag('*', tag)).toBe(true);
  });

  it('does not match another tag, a missing header, or a tile stored without one', () => {
    expect(matchesEtag('W/"abd"', tag)).toBe(false);
    expect(matchesEtag(null, tag)).toBe(false);
    expect(matchesEtag('', tag)).toBe(false);
    // Edge entries from before the worker sent ETags.
    expect(matchesEtag('W/"abc"', null)).toBe(false);
  });
});
