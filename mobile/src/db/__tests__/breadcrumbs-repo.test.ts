import { createMigratedTestDb } from './test-helpers';
import type { TestDatabase } from './sqlite-test-adapter';
import * as repo from '../breadcrumbs-repo';

let db: TestDatabase;
const sql = () => db as unknown as Parameters<typeof repo.createTrack>[0];

beforeEach(async () => {
  db = await createMigratedTestDb();
});

const pt = (lat: number, timeMs: number) => ({ lat, lon: 149, ele: 600, accuracy: 5, timeMs });

async function newTrack(id = 'b_1', startedAt = '2026-12-13T01:00:00.000Z') {
  return repo.createTrack(sql(), {
    id,
    trailId: 'aawt',
    trailName: 'Australian Alps Walking Track',
    name: 'Off trail · AAWT',
    trigger: 'off-trail',
    startedAt,
  });
}

describe('breadcrumbs-repo', () => {
  it('creates an open track and appends points in order with running totals', async () => {
    await newTrack();
    await repo.appendPoints(sql(), 'b_1', [pt(-35, 1000), pt(-35.001, 2000)]);
    await repo.appendPoints(sql(), 'b_1', [pt(-35.002, 3000)]);

    const track = await repo.getTrack(sql(), 'b_1');
    expect(track).toMatchObject({ endedAt: null, pointCount: 3, trigger: 'off-trail' });
    // Two steps of 0.001° latitude, the second across the batch boundary.
    expect(track!.distanceM).toBeCloseTo(222.4, 0);

    const points = await repo.getTrackPoints(sql(), 'b_1');
    expect(points.map((p) => p.timeMs)).toEqual([1000, 2000, 3000]);
  });

  it('finishes a track, and closes one left open at its last point', async () => {
    await newTrack('b_1');
    await newTrack('b_2', '2026-12-13T02:00:00.000Z');
    await repo.appendPoints(sql(), 'b_2', [pt(-35, Date.parse('2026-12-13T02:30:00.000Z'))]);
    await repo.finishTrack(sql(), 'b_1', '2026-12-13T01:10:00.000Z');

    expect(await repo.closeOpenTracks(sql())).toBe(1);
    expect((await repo.getTrack(sql(), 'b_1'))!.endedAt).toBe('2026-12-13T01:10:00.000Z');
    expect((await repo.getTrack(sql(), 'b_2'))!.endedAt).toBe('2026-12-13T02:30:00.000Z');
    expect(await repo.closeOpenTracks(sql())).toBe(0);
  });

  it('lists newest first', async () => {
    await newTrack('b_1', '2026-12-12T01:00:00.000Z');
    await newTrack('b_2', '2026-12-13T01:00:00.000Z');
    expect((await repo.listTracks(sql())).map((t) => t.id)).toEqual(['b_2', 'b_1']);
  });

  it('deletes a track with its points, and appending to a deleted one writes nothing', async () => {
    await newTrack();
    await repo.appendPoints(sql(), 'b_1', [pt(-35, 1000)]);
    await repo.deleteTrack(sql(), 'b_1');
    expect(await repo.getTrack(sql(), 'b_1')).toBeNull();
    expect(await repo.getTrackPoints(sql(), 'b_1')).toEqual([]);

    await repo.appendPoints(sql(), 'b_1', [pt(-35, 2000)]);
    expect(await repo.getTrackPoints(sql(), 'b_1')).toEqual([]);
  });

  it('renames a track', async () => {
    await newTrack();
    await repo.renameTrack(sql(), 'b_1', 'Whiteout on the Bogong High Plains');
    expect((await repo.getTrack(sql(), 'b_1'))!.name).toBe('Whiteout on the Bogong High Plains');
  });
});
