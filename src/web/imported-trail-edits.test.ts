import { afterEach, describe, it, expect, vi } from 'vitest';
import type { ProcessedTrail } from '@lib/trail-types';
import { keepStoredEdits } from './imported-trail-edits';
import { storageErrorText } from './imported-trails-db';

const make = (over: Record<string, unknown> = {}, type = 'waypoint'): ProcessedTrail =>
  ({
    config: { id: 'u_1', name: 'Fresh', shortName: 'Fresh', elevationSource: 'gpx' },
    track: { points: [], totalDistance: 1 },
    waypoints: [{ id: 'uw_1', name: 'a', type }],
    alternates: [{ waypoints: [{ id: 'uw_1', name: 'a', type }] }],
    ...over,
  }) as unknown as ProcessedTrail;

describe('keepStoredEdits', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('needs no structuredClone, which the oldest supported browsers lack', () => {
    vi.stubGlobal('structuredClone', undefined);
    const pois = [{ id: 'osm-1' }];
    const next = keepStoredEdits(make(), make({ pois }, 'water'));
    expect(next.waypoints[0].type).toBe('water');
    expect(next.pois).toEqual(pois);
    const flat = make({ config: { id: 'u_1', name: 'New', shortName: 'New', elevationSource: 'none' } });
    const stored = make({ config: { id: 'u_1', name: 'Old', shortName: 'Old', elevationSource: 'backfilled' } });
    expect(keepStoredEdits(flat, stored).config.name).toBe('New');
    expect(stored.config.name).toBe('Old');
  });

  it('keeps a stored category in every list, and changes neither argument', () => {
    const fresh = make();
    const next = keepStoredEdits(fresh, make({}, 'water'));
    expect(next.waypoints[0].type).toBe('water');
    expect(next.alternates![0].waypoints![0].type).toBe('water');
    expect(fresh.waypoints[0].type).toBe('waypoint');
  });

  it('takes a newer importer\'s category over a stored "not categorised"', () => {
    expect(keepStoredEdits(make({}, 'campsite'), make()).waypoints[0].type).toBe('campsite');
  });

  it('keeps the whole stored trail when only it has (fetched) elevation, under the new name', () => {
    const fresh = make({ config: { id: 'u_1', name: 'New', shortName: 'New', elevationSource: 'none' } });
    const stored = make({
      config: { id: 'u_1', name: 'Old', shortName: 'Old', elevationSource: 'backfilled' },
      track: { points: [], totalDistance: 1, totalAscent: 900 },
    });
    const next = keepStoredEdits(fresh, stored);
    expect(next.track.totalAscent).toBe(900);
    expect(next.config.name).toBe('New');
  });
});

describe('storageErrorText', () => {
  it('words a full quota, whose message Chromium leaves empty', () => {
    expect(storageErrorText(new DOMException('', 'QuotaExceededError'))).toMatch(/no storage space left/);
    expect(storageErrorText(new DOMException('', 'AbortError'))).toBe('AbortError');
    expect(storageErrorText(new Error('gone'))).toBe('gone');
  });
});
