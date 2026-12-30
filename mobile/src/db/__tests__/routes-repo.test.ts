import { createMigratedTestDb } from './test-helpers';
import type { SqlDatabase } from '../sql-database';
import * as routesRepo from '../routes-repo';
import type { NewRoute } from '../routes-repo';

/** One stored route, read back through the listing the app uses. */
async function storedRoute(d: SqlDatabase, id: string): Promise<routesRepo.Route | null> {
  for (const trailId of [TRAIL, 'heysen']) {
    const found = (await routesRepo.listRoutes(d, trailId)).find((r) => r.id === id);
    if (found) return found;
  }
  return null;
}

async function db(): Promise<SqlDatabase> {
  return (await createMigratedTestDb()) as unknown as SqlDatabase;
}

const TRAIL = 'larapinta';

function sampleRoute(overrides: Partial<NewRoute> = {}): NewRoute {
  return {
    trailId: TRAIL,
    name: 'Day 1',
    totalKm: 12.5,
    ascentM: 480,
    descentM: 260,
    points: [
      { kind: 'snap', lat: -23.5, lon: 133.2, km: 0 },
      { kind: 'snap', lat: -23.6, lon: 133.3, km: 12.5 },
      { kind: 'sketch', lat: -23.7, lon: 133.4, km: null },
    ],
    ...overrides,
  };
}

describe('routes-repo', () => {
  it('creates a route with its ordered points and reads them back', async () => {
    const d = await db();
    const route = await routesRepo.createRoute(d, sampleRoute());

    expect(route.id).toMatch(/^r_/);
    expect(route.totalKm).toBe(12.5);
    expect(route.ascentM).toBe(480);

    const stored = await storedRoute(d, route.id);
    expect(stored?.name).toBe('Day 1');
    expect(stored?.descentM).toBe(260);

    const points = await routesRepo.getRoutePoints(d, route.id);
    expect(points.map((p) => p.kind)).toEqual(['snap', 'snap', 'sketch']);
    expect(points[0].km).toBe(0);
    expect(points[2].km).toBeNull();
    expect(points.map((p) => p.seq)).toEqual([0, 1, 2]);
  });

  it('keeps how each point is reached, and the line of a path leg', async () => {
    const d = await db();
    const { id } = await routesRepo.createRoute(
      d,
      sampleRoute({
        points: [
          { kind: 'snap', lat: -23.5, lon: 133.2, km: 0 },
          { kind: 'snap', lat: -23.6, lon: 133.3, km: 12.5, leg: { mode: 'trail' } },
          {
            kind: 'sketch',
            lat: -23.7,
            lon: 133.4,
            km: null,
            leg: { mode: 'path', km: 1.25, path: [[133.35000012, -23.65]] },
          },
        ],
      }),
    );
    const points = await routesRepo.getRoutePoints(d, id);
    expect(points.map((p) => p.leg)).toEqual([
      undefined,
      { mode: 'trail' },
      { mode: 'path', km: 1.25, path: [[133.35, -23.65]] },
    ]);
  });

  it('stores the type, with the hiker’s own word only for a custom one', async () => {
    const d = await db();
    const day = await routesRepo.createRoute(
      d,
      sampleRoute({ category: 'day', customCategory: 'ignored' }),
    );
    const own = await routesRepo.createRoute(
      d,
      sampleRoute({ category: 'custom', customCategory: 'Bail-out' }),
    );
    const untyped = await routesRepo.createRoute(d, sampleRoute());
    expect(await storedRoute(d, day.id)).toMatchObject({ category: 'day', customCategory: null });
    expect(await storedRoute(d, own.id)).toMatchObject({
      category: 'custom',
      customCategory: 'Bail-out',
    });
    expect((await storedRoute(d, untyped.id))?.category).toBeNull();
  });

  it('says when some of a route is off the trail, so its climb is partial', async () => {
    const d = await db();
    const a = { kind: 'snap' as const, lat: -23.5, lon: 133.2, km: 0 };
    const b = { kind: 'snap' as const, lat: -23.6, lon: 133.3, km: 12.5 };
    const cases: [NewRoute['points'], boolean][] = [
      [[a, b], false], // saved before legs were recorded
      [[a, { ...b, leg: { mode: 'trail' } }], false],
      [[a, { ...b, leg: { mode: 'straight' } }], true],
      [[a, { kind: 'sketch', lat: 0, lon: 0, km: null }], true],
    ];
    for (const [points, partial] of cases) {
      const route = await routesRepo.createRoute(d, sampleRoute({ points }));
      expect(route.climbPartial).toBe(partial);
      expect((await storedRoute(d, route.id))?.climbPartial).toBe(partial);
    }
  });

  it('says the climb is partial once a re-snap leaves a trail leg off the trail', async () => {
    const d = await db();
    const a = { kind: 'snap' as const, lat: -23.5, lon: 133.2, km: 0 };
    const b = { lat: -23.6, lon: 133.3, leg: { mode: 'trail' as const } };
    const route = await routesRepo.createRoute(
      d,
      sampleRoute({ points: [a, { ...b, kind: 'snap', km: 12.5 }] }),
    );
    expect((await storedRoute(d, route.id))?.climbPartial).toBe(false);
    await routesRepo.replaceRouteGeometry(d, route.id, {
      totalKm: 12,
      ascentM: 0,
      descentM: 0,
      trackKey: '9:def',
      offTrailPoints: 1,
      points: [a, { ...b, kind: 'sketch', km: null }],
    });
    expect((await storedRoute(d, route.id))?.climbPartial).toBe(true);
  });

  it('records the track a route was snapped to, unknown by default', async () => {
    const d = await db();
    const unknown = await routesRepo.createRoute(d, sampleRoute());
    const keyed = await routesRepo.createRoute(d, sampleRoute({ trackKey: '7:abc' }));
    expect((await storedRoute(d, unknown.id))?.trackKey).toBeNull();
    expect((await storedRoute(d, keyed.id))?.trackKey).toBe('7:abc');
    expect((await storedRoute(d, keyed.id))?.offTrailPoints).toBe(0);
  });

  it('replaces a route’s points and stats after a re-snap, keeping the rest', async () => {
    const d = await db();
    const route = await routesRepo.createRoute(d, sampleRoute());
    await routesRepo.replaceRouteGeometry(d, route.id, {
      totalKm: 7.5,
      ascentM: 300,
      descentM: 100,
      trackKey: '9:def',
      offTrailPoints: 1,
      points: [
        { kind: 'snap', lat: -23.5, lon: 133.2, km: 0 },
        { kind: 'sketch', lat: -23.6, lon: 133.3, km: null },
      ],
    });

    const stored = await storedRoute(d, route.id);
    expect(stored).toMatchObject({
      name: 'Day 1',
      totalKm: 7.5,
      ascentM: 300,
      trackKey: '9:def',
      offTrailPoints: 1,
      updatedAt: route.updatedAt,
    });
    const points = await routesRepo.getRoutePoints(d, route.id);
    expect(points.map((p) => [p.seq, p.kind, p.km])).toEqual([
      [0, 'snap', 0],
      [1, 'sketch', null],
    ]);
  });

  it('writes no points for a route deleted before its re-snap is saved', async () => {
    const d = await db();
    const route = await routesRepo.createRoute(d, sampleRoute());
    await routesRepo.deleteRoute(d, route.id);
    await routesRepo.replaceRouteGeometry(d, route.id, {
      totalKm: 1,
      ascentM: 0,
      descentM: 0,
      trackKey: '9:def',
      offTrailPoints: 0,
      points: [{ kind: 'snap', lat: -23.5, lon: 133.2, km: 0 }],
    });
    expect(await routesRepo.getRoutePoints(d, route.id)).toEqual([]);
  });

  it('lists routes newest-first, scoped by trail', async () => {
    const d = await db();
    const a = await routesRepo.createRoute(d, sampleRoute({ name: 'A' }));
    const b = await routesRepo.createRoute(d, sampleRoute({ name: 'B' }));
    await routesRepo.createRoute(d, sampleRoute({ trailId: 'heysen', name: 'Other' }));

    const list = await routesRepo.listRoutes(d, TRAIL);
    expect(list.map((r) => r.name)).toEqual(['B', 'A']);
    expect(list.map((r) => r.id)).toEqual([b.id, a.id]);

    const other = await routesRepo.listRoutes(d, 'heysen');
    expect(other.map((r) => r.name)).toEqual(['Other']);
  });

  it('deletes a route and cascades its points', async () => {
    const d = await db();
    const route = await routesRepo.createRoute(d, sampleRoute());

    await routesRepo.deleteRoute(d, route.id);

    expect(await storedRoute(d, route.id)).toBeNull();
    expect(await routesRepo.getRoutePoints(d, route.id)).toEqual([]);
    expect(await routesRepo.listRoutes(d, TRAIL)).toEqual([]);
  });

  it('generates distinct ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => routesRepo.generateRouteId()));
    expect(ids.size).toBe(50);
  });
});
