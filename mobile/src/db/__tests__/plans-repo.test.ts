/**
 * Plans repo: the document round trip, the last-writer-wins rule that decides
 * whether a server copy lands, and the two cases the table itself cannot
 * express — a malformed `document_json` reads as an absent plan, and deleting
 * an imported trail takes its plan (tombstones included) with it.
 */

import { createMigratedTestDb } from './test-helpers';
import type { SqlDatabase } from '../sql-database';
import * as plansRepo from '../plans-repo';
import type { PlanDocument } from '@lib/plan-types';

async function db(): Promise<SqlDatabase> {
  return (await createMigratedTestDb()) as unknown as SqlDatabase;
}

const TRAIL = 'larapinta';

function doc(overrides: Partial<PlanDocument> = {}): PlanDocument {
  return {
    id: 'plan-1',
    trailId: TRAIL,
    name: 'Larapinta',
    direction: 'NOBO',
    startDate: '2026-10-01',
    stops: [{ waypointId: 'w_abcd1234', km: 12.5, name: 'Standley Chasm', nights: 1 }],
    updatedAt: '2026-09-20T10:00:00Z',
    version: 1,
    ...overrides,
  };
}

describe('plans-repo', () => {
  it('round-trips a document through upsertLocal', async () => {
    const d = await db();
    await plansRepo.upsertLocal(d, doc());

    const stored = await plansRepo.getByTrail(d, TRAIL);
    expect(stored).toEqual(doc());

    const row = await plansRepo.getById(d, 'plan-1');
    expect(row?.source).toBe('local');
    expect(row?.deletedAt).toBeNull();
    expect(row?.trailId).toBe(TRAIL);
  });

  it('round-trips the zero days per resupply stop', async () => {
    const d = await db();
    const withZeroDays = doc({
      resupplyStops: ['w_abcd1234'],
      resupplyZeroDays: { w_abcd1234: 1.5 },
    });
    await plansRepo.upsertLocal(d, withZeroDays);
    expect(await plansRepo.getByTrail(d, TRAIL)).toEqual(withZeroDays);
  });

  it('round-trips the zero days before day 1', async () => {
    const d = await db();
    const withStartZero = doc({ startZeroDays: 2.5 });
    await plansRepo.upsertLocal(d, withStartZero);
    expect(await plansRepo.getByTrail(d, TRAIL)).toEqual(withStartZero);
  });

  it('replaces the stored document on a second local edit', async () => {
    const d = await db();
    await plansRepo.upsertLocal(d, doc());
    await plansRepo.upsertLocal(d, doc({ name: 'Renamed', updatedAt: '2026-09-20T11:00:00Z' }));

    const stored = await plansRepo.getByTrail(d, TRAIL);
    expect(stored?.name).toBe('Renamed');
    const all = await d.getAllAsync<{ id: string }>('SELECT id FROM plans');
    expect(all).toHaveLength(1);
  });

  it('returns null for a trail with no plan', async () => {
    const d = await db();
    expect(await plansRepo.getByTrail(d, 'heysen')).toBeNull();
    expect(await plansRepo.getById(d, 'nope')).toBeNull();
  });

  describe('upsertServer (last-writer-wins)', () => {
    it('stores a copy when nothing is stored', async () => {
      const d = await db();
      expect(await plansRepo.upsertServer(d, doc())).toBe(true);
      const row = await plansRepo.getById(d, 'plan-1');
      expect(row?.source).toBe('server');
    });

    it('stores a strictly newer copy', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc());
      const applied = await plansRepo.upsertServer(
        d,
        doc({ name: 'From the server', updatedAt: '2026-09-20T12:00:00Z' }),
      );
      expect(applied).toBe(true);
      const stored = await plansRepo.getByTrail(d, TRAIL);
      expect(stored?.name).toBe('From the server');
    });

    it('leaves an equal or older copy alone', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc({ name: 'Mine' }));

      // `GET /v1/plans?since=` is inclusive, so the row whose stamp equals the
      // one already stored comes back on every delta — it must be a no-op.
      expect(await plansRepo.upsertServer(d, doc({ name: 'Same clock' }))).toBe(false);
      expect(
        await plansRepo.upsertServer(d, doc({ name: 'Older', updatedAt: '2026-09-19T00:00:00Z' })),
      ).toBe(false);

      const stored = await plansRepo.getByTrail(d, TRAIL);
      expect(stored?.name).toBe('Mine');
      expect((await plansRepo.getById(d, 'plan-1'))?.source).toBe('local');
    });

    it('keeps the trail’s other plans when the server sends a plan of another id (#400)', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc({ id: 'local-id', updatedAt: '2026-09-20T13:00:00Z' }));
      await plansRepo.setActive(d, TRAIL, 'local-id');
      await plansRepo.upsertServer(
        d,
        doc({ id: 'server-id', name: 'From the web', updatedAt: '2026-09-20T12:00:00Z' }),
      );

      const live = await plansRepo.listByTrail(d, TRAIL);
      expect(live.map((p) => p.id)).toEqual(['local-id', 'server-id']);
      // The plan this phone was working on stays the one it reads.
      expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('local-id');
    });
  });

  describe('several plans per trail (#400)', () => {
    it('reads the recorded active plan, else the most recently changed live one', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc({ id: 'old', updatedAt: '2026-09-01T00:00:00Z' }));
      await plansRepo.upsertLocal(d, doc({ id: 'new', updatedAt: '2026-09-02T00:00:00Z' }));

      // With no choice recorded the newest is read, and then kept.
      expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('new');
      await plansRepo.setActive(d, TRAIL, 'old');
      expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('old');

      // A choice that went away falls back rather than reading as no plan.
      await plansRepo.tombstone(d, 'old', '2026-09-03T00:00:00Z');
      expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('new');
    });

    it('keeps the plan it fell back to when a newer one of another id arrives', async () => {
      // A phone with no choice recorded reads plan A; plan B, made on the web,
      // is then pulled with a newer clock. The phone must stay on A.
      const d = await db();
      await plansRepo.upsertLocal(d, doc({ id: 'a', updatedAt: '2026-09-01T00:00:00Z' }));
      expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('a');

      await plansRepo.upsertServer(d, doc({ id: 'b', updatedAt: '2026-09-05T00:00:00Z' }));

      expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('a');
    });

    it('falls back past a recorded plan that cannot be read', async () => {
      const d = await db();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await plansRepo.upsertLocal(d, doc({ id: 'good' }));
        await d.runAsync(
          `INSERT INTO plans (id, trail_id, document_json, updated_at, source)
           VALUES ('bad', ?, '{nope', '2026-09-30T00:00:00Z', 'local')`,
          [TRAIL],
        );
        await plansRepo.setActive(d, TRAIL, 'bad');
        expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('good');
        expect((await plansRepo.listByTrail(d, TRAIL)).map((p) => p.id)).toEqual(['good']);
      } finally {
        warn.mockRestore();
      }
    });

    it('lists the live plans, most recently changed first, and not the tombstones', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc({ id: 'a', updatedAt: '2026-09-01T00:00:00Z' }));
      await plansRepo.upsertLocal(d, doc({ id: 'b', updatedAt: '2026-09-03T00:00:00Z' }));
      await plansRepo.upsertLocal(d, doc({ id: 'c', updatedAt: '2026-09-02T00:00:00Z' }));
      await plansRepo.tombstone(d, 'c');
      await plansRepo.upsertLocal(d, doc({ id: 'elsewhere', trailId: 'heysen' }));
      expect((await plansRepo.listByTrail(d, TRAIL)).map((p) => p.id)).toEqual(['b', 'a']);
    });

    it('re-keys a plan and its active choice together', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc({ id: 'minted' }));
      await plansRepo.setActive(d, TRAIL, 'minted');
      await plansRepo.rekey(d, 'minted', doc({ id: 'server-held' }));

      expect(await plansRepo.getById(d, 'minted')).toBeNull();
      expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('server-held');
      const active = await d.getFirstAsync<{ plan_id: string }>(
        'SELECT plan_id FROM plan_active WHERE trail_id = ?',
        [TRAIL],
      );
      expect(active?.plan_id).toBe('server-held');
    });

    it('forgets the active choice with the trail', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc());
      await plansRepo.setActive(d, TRAIL, 'plan-1');
      await plansRepo.deleteForTrail(d, TRAIL);
      const rows = await d.getAllAsync('SELECT * FROM plan_active');
      expect(rows).toEqual([]);
    });
  });

  it('treats a malformed row as an absent plan and logs it', async () => {
    const d = await db();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await d.runAsync(
        `INSERT INTO plans (id, trail_id, document_json, updated_at, source)
         VALUES ('bad-json', 'heysen', '{not json', '2026-09-20T00:00:00Z', 'local')`,
      );
      await d.runAsync(
        `INSERT INTO plans (id, trail_id, document_json, updated_at, source)
         VALUES ('bad-shape', 'bibbulmun', '{"id":"x","stops":"lots"}', '2026-09-20T00:00:00Z', 'local')`,
      );

      expect(await plansRepo.getByTrail(d, 'heysen')).toBeNull();
      expect(await plansRepo.getByTrail(d, 'bibbulmun')).toBeNull();
      expect(await plansRepo.getById(d, 'bad-shape')).toBeNull();
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
    }
  });

  it('tombstones a plan: it stops reading back, and frees the trail', async () => {
    const d = await db();
    await plansRepo.upsertLocal(d, doc());
    await plansRepo.tombstone(d, 'plan-1', '2026-09-21T00:00:00Z');

    expect(await plansRepo.getByTrail(d, TRAIL)).toBeNull();
    const row = await plansRepo.getById(d, 'plan-1');
    expect(row?.deletedAt).toBe('2026-09-21T00:00:00Z');
    expect(row?.updatedAt).toBe('2026-09-21T00:00:00Z');

    // A fresh plan for the same trail is allowed alongside the tombstone.
    await plansRepo.upsertLocal(d, doc({ id: 'plan-2', updatedAt: '2026-09-21T01:00:00Z' }));
    expect((await plansRepo.getByTrail(d, TRAIL))?.id).toBe('plan-2');
  });

  it('deleteForTrail removes every row for that trail only', async () => {
    const d = await db();
    await plansRepo.upsertLocal(d, doc({ id: 'gone', trailId: 'u_import' }));
    await plansRepo.tombstone(d, 'gone');
    await plansRepo.upsertLocal(d, doc({ id: 'also-gone', trailId: 'u_import' }));
    await plansRepo.upsertLocal(d, doc({ id: 'kept' }));

    await plansRepo.deleteForTrail(d, 'u_import');

    const rows = await d.getAllAsync<{ id: string }>('SELECT id FROM plans');
    expect(rows.map((r) => r.id)).toEqual(['kept']);
  });

  it('purgeSynced drops the account’s plans and keeps an imported trail’s', async () => {
    const d = await db();
    await plansRepo.upsertLocal(d, doc());
    await plansRepo.upsertLocal(d, doc({ id: 'other', trailId: 'heysen' }));
    await plansRepo.upsertLocal(d, doc({ id: 'mine', trailId: 'u_import' }));
    await plansRepo.upsertLocal(d, doc({ id: 'dead', trailId: 'bibbulmun' }));
    await plansRepo.tombstone(d, 'dead');

    // The real gate is `services/server-trails.isServerKnown`.
    const purged = await plansRepo.purgeSynced(d, (trailId) => !trailId.startsWith('u_'));

    expect(purged).toBe(3);
    const rows = await d.getAllAsync<{ id: string }>('SELECT id FROM plans');
    // The imported trail's plan was never on the server, so it is not the
    // deleted account's to take; the tombstone of a bundled one still goes.
    expect(rows.map((r) => r.id)).toEqual(['mine']);
  });

  describe('upsertServerAck (the answer to our own PUT)', () => {
    it('stores the server’s stamp even when the local one is ahead', async () => {
      const d = await db();
      // A device clock a day fast: `upsertServer` would refuse this forever.
      await plansRepo.upsertLocal(d, doc({ updatedAt: '2026-09-21T10:00:00Z' }));

      await plansRepo.upsertServerAck(d, doc({ updatedAt: '2026-09-20T10:00:05Z' }));

      const row = await plansRepo.getById(d, 'plan-1');
      expect(row?.updatedAt).toBe('2026-09-20T10:00:05Z');
      expect(row?.source).toBe('server');
    });
  });

  describe('tombstoneFromServer (last-writer-wins)', () => {
    it('applies a delete newer than what is stored', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc());

      expect(await plansRepo.tombstoneFromServer(d, 'plan-1', '2026-09-21T00:00:00Z')).toBe(true);
      expect(await plansRepo.getByTrail(d, TRAIL)).toBeNull();
    });

    it('leaves an unsent local edit alone when the delete is older', async () => {
      const d = await db();
      await plansRepo.upsertLocal(d, doc({ name: 'Edited', updatedAt: '2026-09-22T00:00:00Z' }));

      expect(await plansRepo.tombstoneFromServer(d, 'plan-1', '2026-09-21T00:00:00Z')).toBe(false);
      expect((await plansRepo.getByTrail(d, TRAIL))?.name).toBe('Edited');
    });

    it('ignores a delete for a plan this device never had', async () => {
      const d = await db();
      expect(await plansRepo.tombstoneFromServer(d, 'unknown', '2026-09-21T00:00:00Z')).toBe(false);
      expect(await d.getAllAsync('SELECT id FROM plans')).toHaveLength(0);
    });
  });
});
