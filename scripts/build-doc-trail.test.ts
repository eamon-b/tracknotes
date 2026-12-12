import { describe, expect, it } from 'vitest';
import { assembleRoute, chainParts, densify, smooth } from './build-doc-trail';
import { describeDocPlace, facilitiesPhrase, splitName, type DocFeature, type DocSnapshot } from './lib/doc-open-data';
import { toNztm } from './lib/nztm';

describe('toNztm', () => {
  it('puts the central meridian at the false easting, with the GRS80 meridian arc', () => {
    const p = toNztm(-45, 173);
    expect(p.x).toBeCloseTo(1600000, 3);
    // 10,000,000 − 0.9996 × 4,984,944.378 m (meridian arc to 45° S on GRS80).
    expect(p.y).toBeCloseTo(5017049.6, 0);
  });

  it('runs east of the meridian to larger eastings', () => {
    expect(toNztm(-41.28, 174.78).x).toBeGreaterThan(1700000);
    expect(toNztm(-45.4, 167.7).x).toBeLessThan(1200000);
  });
});

/** A DOC track snapshot from [lat, lon] lines. */
function snapshot(tracks: { flocId: string; lines: [number, number][][] }[]): DocSnapshot {
  return {
    layer: 'tracks',
    fetchedAt: '2026-12-12T00:00:00Z',
    features: tracks.map((t, i) => ({
      objectId: i + 1,
      name: t.flocId,
      rawName: t.flocId,
      flocId: t.flocId,
      subType: 'Walking Track',
      attrs: {},
      lines: t.lines.map(line => line.map(([lat, lon]) => [lon, lat] as [number, number])),
    })),
  };
}

describe('chainParts', () => {
  it('joins parts end to end, turning those drawn backwards', () => {
    const line = chainParts([
      [
        [0, 0],
        [0, 0.001],
      ],
      [
        [0, 0.003],
        [0, 0.002],
      ],
      [
        [0, 0.001],
        [0, 0.002],
      ],
    ]);
    expect(line.map(p => p[1])).toEqual([0, 0.001, 0.002, 0.003]);
  });

  it('starts at the end nearer a given point', () => {
    const line = chainParts(
      [
        [
          [0, 0],
          [0, 0.001],
        ],
      ],
      [0, 0.0011]
    );
    expect(line[0]).toEqual([0, 0.001]);
  });
});

describe('assembleRoute', () => {
  const tracks = snapshot([
    {
      flocId: 'A-TK01',
      lines: [
        [
          [0, 0],
          [0, 0.01],
        ],
      ],
    },
    // Drawn the other way round, starting 30 m from where A ends.
    {
      flocId: 'A-TK02',
      lines: [
        [
          [0, 0.02],
          [0, 0.01027],
        ],
      ],
    },
  ]);

  it('orients each segment onto the end of the route so far', () => {
    const { line, joins } = assembleRoute(tracks, { name: 'Main route', segments: ['A-TK01', 'A-TK02'] }, 80);
    expect(line[0]).toEqual([0, 0]);
    expect(line[line.length - 1]).toEqual([0, 0.02]);
    expect(joins[0].gapM).toBe(30);
  });

  it('refuses a join longer than the limit, naming the segment', () => {
    expect(() => assembleRoute(tracks, { name: 'Main route', segments: ['A-TK01', 'A-TK02'] }, 20)).toThrow(
      /30 m gap before "A-TK02/
    );
  });

  it('trims a segment to the vertices nearest from and to', () => {
    const long = snapshot([
      {
        flocId: 'B',
        lines: [
          [
            [0, 0],
            [0, 0.001],
            [0, 0.002],
            [0, 0.003],
          ],
        ],
      },
    ]);
    const { line } = assembleRoute(
      long,
      { name: 'Main route', segments: [{ flocId: 'B', from: [0, 0.0021], to: [0, 0.0009] }] },
      80
    );
    expect(line).toEqual([
      [0, 0.002],
      [0, 0.001],
    ]);
  });
});

describe('densify and smooth', () => {
  it('adds points so no step is over the limit, keeping the originals', () => {
    const line = densify(
      [
        [0, 0],
        [0, 0.001],
      ],
      30
    );
    // 0.001° of longitude at the equator is 111 m: four steps of under 30 m.
    expect(line).toHaveLength(5);
    expect(line[0]).toEqual([0, 0]);
    expect(line[4]).toEqual([0, 0.001]);
  });

  it('averages over a centred window that shrinks at the ends', () => {
    expect(smooth([0, 0, 10, 0, 0], 3)).toEqual([0, 10 / 3, 10 / 3, 10 / 3, 0]);
  });
});

describe('splitName', () => {
  it('takes a third-party code off a hut name', () => {
    expect(splitName('Lyell Saddle Hut 3PO')).toEqual({
      name: 'Lyell Saddle Hut',
      rawName: 'Lyell Saddle Hut 3PO',
      thirdParty: 'owned',
    });
    expect(splitName('Mokihinui Forks Hut 3PM').thirdParty).toBe('managed');
    expect(splitName('Luxmore Hut')).toEqual({ name: 'Luxmore Hut', rawName: 'Luxmore Hut' });
  });

  it("drops DOC's register tags but keeps brackets that are part of a name", () => {
    expect(splitName('T3: Arete Hut').name).toBe('Arete Hut');
    expect(splitName('{} Anchorage Hut').name).toBe('Anchorage Hut');
    expect(splitName('Camp Bay Campsite XX').name).toBe('Camp Bay Campsite');
    expect(splitName('Field Hut (H)').name).toBe('Field Hut');
    expect(splitName('Pouakai Hut (404823) 2025').name).toBe('Pouakai Hut');
    expect(splitName('Powell Hut 2019').name).toBe('Powell Hut');
    expect(splitName('Mintaro Hut (2021)').name).toBe('Mintaro Hut');
    expect(splitName('Christopher (Ada) Cullers Hut').name).toBe('Christopher (Ada) Cullers Hut');
  });
});

describe('DOC place descriptions', () => {
  const hut: DocFeature = {
    objectId: 1,
    name: 'Luxmore Hut',
    rawName: 'Luxmore Hut',
    flocId: 'KEPLERTK-HS01-HT01',
    subType: 'Great Walk Hut',
    attrs: {
      WEB_HUT_BUNKS: '54 each',
      WEB_FACILITIES_HUT:
        'Cooking, Heating, Mattresses, Lighting, Toilets - flush, Water from tap - not treated, Water boil before use',
    },
    lines: [[[167.6, -45.4]]],
  };

  it('reports bunks and facilities in words', () => {
    expect(describeDocPlace(hut, 'hut')).toBe(
      'DOC great walk hut, 54 bunks. Facilities: cooking, heating, mattresses, lighting, flush toilets, untreated tap water (DOC advises boiling the water).'
    );
  });

  it('reads a campsite count from both kinds of site', () => {
    const camp: DocFeature = {
      ...hut,
      name: 'Brod Bay Campsite',
      subType: 'Great Walk',
      attrs: { WEB_CATEGORY_CAMP: 'Great walk', WEB_NUM_SITES_NON_POWER: '15', WEB_NUM_SITES_POWER: '0' },
    };
    expect(describeDocPlace(camp, 'campsite')).toBe('DOC great walk campsite, 15 sites.');
  });

  it('has nothing to say about an empty facility list', () => {
    expect(facilitiesPhrase(undefined)).toBeNull();
    expect(facilitiesPhrase('')).toBeNull();
  });
});
