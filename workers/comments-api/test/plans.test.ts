import { SELF, createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  authHeaders,
  banUser,
  createPlan,
  deleteMe,
  listPlans,
  planBody,
  putPlan,
  registerDevice,
  url,
} from './helpers';
import { isUniqueConstraintError, putPlan as putPlanHandler, unsharePlan as unsharePlanHandler } from '../src/plans';
import type { Env } from '../src/http';
import type { Device } from './helpers';
import type {
  PlanSyncEntry,
  PlansSyncResponse,
  SharePlanResponse,
  SharedPlanResponse,
} from '../../../src/lib/comments-api-types';
import { PLAN_LIMITS, PLAN_SCHEMA, type PlanDocument } from '../../../src/lib/plan-types';

async function planRow(id: string): Promise<{
  user_id: string;
  trail_id: string;
  share_id: string | null;
  updated_at: string;
  deleted_at: string | null;
} | null> {
  return env.DB.prepare(`SELECT user_id, trail_id, share_id, updated_at, deleted_at FROM plans WHERE id = ?`)
    .bind(id)
    .first();
}

async function share(device: Device, id: string): Promise<Response> {
  return SELF.fetch(url(`/v1/plans/${id}/share`), {
    method: 'POST',
    headers: authHeaders(device),
  });
}

async function unshare(device: Device, id: string): Promise<Response> {
  return SELF.fetch(url(`/v1/plans/${id}/share`), {
    method: 'DELETE',
    headers: authHeaders(device),
  });
}

async function deletePlan(device: Device, id: string): Promise<Response> {
  return SELF.fetch(url(`/v1/plans/${id}`), {
    method: 'DELETE',
    headers: authHeaders(device),
  });
}

describe('PUT /v1/plans/:id', () => {
  it('creates a plan (201) and replaces it (200)', async () => {
    const device = await registerDevice('Planner');
    const { id, res } = await createPlan(device);
    expect(res.status).toBe(201);

    const created = (await res.json()) as PlanSyncEntry;
    expect(created.id).toBe(id);
    expect(created.trailId).toBe('heysen');
    expect(created.shareId).toBeNull();
    expect(created.document.stops).toHaveLength(2);
    expect(created.document.updatedAt).toBe(created.updatedAt);
    expect(created.document.version).toBe(1);

    const replaced = await putPlan(
      device,
      id,
      planBody(id, { name: 'Renamed', stops: [{ km: 5, name: 'Creek', nights: 1 }] })
    );
    expect(replaced.status).toBe(200);
    const body = (await replaced.json()) as PlanSyncEntry;
    expect(body.document.name).toBe('Renamed');
    expect(body.document.stops).toHaveLength(1);
  });

  it('normalises the stored document: trimmed name, dropped empty note', async () => {
    const device = await registerDevice('Tidy');
    const id = crypto.randomUUID();
    const res = await putPlan(
      device,
      id,
      planBody(id, {
        name: '  Spaced  ',
        stops: [{ km: 1, name: ' Camp ', nights: 1, note: '   ', booked: false }],
      })
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as PlanSyncEntry;
    expect(body.document.name).toBe('Spaced');
    expect(body.document.stops[0]).toEqual({ km: 1, name: 'Camp', nights: 1 });
  });

  it('401s without a token', async () => {
    const id = crypto.randomUUID();
    const res = await SELF.fetch(url(`/v1/plans/${id}`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(planBody(id)),
    });
    expect(res.status).toBe(401);
  });

  it('409 id_conflict when the id belongs to another user', async () => {
    const owner = await registerDevice('Owner');
    const other = await registerDevice('Other');
    const { id } = await createPlan(owner);

    const res = await putPlan(other, id, planBody(id, { name: 'Hijack' }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('id_conflict');

    // The stored row is untouched.
    expect((await planRow(id))?.user_id).toBe(owner.userId);
  });

  it('keeps a second named plan for one trail beside the first (#400)', async () => {
    const device = await registerDevice('Double');
    const { id: first } = await createPlan(device, { name: 'Fast' });
    const second = crypto.randomUUID();

    const res = await putPlan(device, second, planBody(second, { name: 'Slow' }));
    expect(res.status).toBe(201);

    const live = await env.DB.prepare(
      `SELECT id FROM plans WHERE user_id = ? AND trail_id = 'heysen' AND deleted_at IS NULL ORDER BY id`
    )
      .bind(device.userId)
      .all<{ id: string }>();
    expect(live.results.map((r) => r.id)).toEqual([first, second].sort());

    // Writing either one leaves the other exactly as it was.
    expect((await putPlan(device, first, planBody(first, { name: 'Faster' }))).status).toBe(200);
    const listed = (await (await listPlans(device)).json()) as PlansSyncResponse;
    const names = Object.fromEntries(
      listed.plans.map((p) => [p.id, 'document' in p ? p.document.name : null])
    );
    expect(names).toEqual({ [first]: 'Faster', [second]: 'Slow' });
  });

  it(`refuses a plan past ${PLAN_LIMITS.plansPerTrailMax} for one trail, but not an edit of one`, async () => {
    const device = await registerDevice('Hoarder');
    const ids: string[] = [];
    for (let i = 0; i < PLAN_LIMITS.plansPerTrailMax; i++) {
      const { id, res } = await createPlan(device, { name: `Plan ${i + 1}` });
      expect(res.status).toBe(201);
      ids.push(id);
    }

    const extra = crypto.randomUUID();
    const refused = await putPlan(device, extra, planBody(extra));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('plan_limit');
    expect(await planRow(extra)).toBeNull();

    // Every one already there can still be saved.
    expect((await putPlan(device, ids[0], planBody(ids[0], { name: 'Edited' }))).status).toBe(200);
    // Another trail has its own count.
    const elsewhere = crypto.randomUUID();
    expect((await putPlan(device, elsewhere, planBody(elsewhere, { trailId: 'larapinta' }))).status).toBe(201);
    // Deleting one makes room, and so does an undelete count against it.
    expect((await deletePlan(device, ids[1])).status).toBe(204);
    expect((await putPlan(device, extra, planBody(extra))).status).toBe(201);
    expect((await putPlan(device, ids[1], planBody(ids[1]))).status).toBe(409);
  });

  describe('a client from before several plans per trail', () => {
    // Installed app builds from before #400 hold one plan per trail and know
    // nothing of the others. Whatever they send must touch only the plan they
    // name: they never learn of the rest, so they must never overwrite them.

    it('saves its own plan without touching the trail’s other plans', async () => {
      const phone = await registerDevice('Old phone');
      const { id: phonePlan } = await createPlan(phone, { name: 'Phone plan' });
      const { id: webPlan } = await createPlan(phone, { name: 'Web plan' });

      // No planSchema: the oldest builds.
      const res = await putPlan(phone, phonePlan, planBody(phonePlan, { name: 'Phone plan, edited' }));
      expect(res.status).toBe(200);

      const listed = (await (await listPlans(phone)).json()) as PlansSyncResponse;
      const web = listed.plans.find((p) => p.id === webPlan);
      expect(web && 'document' in web ? web.document.name : null).toBe('Web plan');
    });

    it('gets a new plan stored as another plan, never 409 plan_exists onto someone else’s', async () => {
      // Before #400 a second id for the trail came back 409 `plan_exists` with
      // the existing id, and the client re-sent its document under that id —
      // over the other plan. Now there is nothing to adopt, so nothing is
      // overwritten: the old client's document becomes a plan of its own.
      const phone = await registerDevice('Lazy minter');
      const { id: existing } = await createPlan(phone, { name: 'Made on the web' });
      const minted = crypto.randomUUID();

      const res = await putPlan(phone, minted, planBody(minted, { name: '' }));
      expect(res.status).toBe(201);

      const row = await env.DB.prepare(`SELECT document_json FROM plans WHERE id = ?`)
        .bind(existing)
        .first<{ document_json: string }>();
      expect((JSON.parse(row?.document_json ?? '{}') as PlanDocument).name).toBe('Made on the web');
    });

    it('deletes only the plan it names', async () => {
      const phone = await registerDevice('Old deleter');
      const { id: a } = await createPlan(phone);
      const { id: b } = await createPlan(phone);
      expect((await deletePlan(phone, a)).status).toBe(204);
      expect((await planRow(a))?.deleted_at).not.toBeNull();
      expect((await planRow(b))?.deleted_at).toBeNull();
    });
  });

  it('allows a new plan for a trail whose previous plan was deleted', async () => {
    const device = await registerDevice('Recycler');
    const { id } = await createPlan(device);
    expect((await deletePlan(device, id)).status).toBe(204);

    const next = crypto.randomUUID();
    expect((await putPlan(device, next, planBody(next))).status).toBe(201);
  });

  it('rejects a body id that does not match the path', async () => {
    const device = await registerDevice('Mismatch');
    const id = crypto.randomUUID();
    const res = await putPlan(device, id, planBody(crypto.randomUUID()));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('id_mismatch');
  });

  it('rejects a non-uuid path id', async () => {
    const device = await registerDevice('Not a uuid');
    const res = await putPlan(device, 'plan-1', planBody('plan-1'));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_plan_id');
  });

  it('rejects an imported (u_) trail with trail_not_allowed', async () => {
    const device = await registerDevice('Importer');
    const id = crypto.randomUUID();
    const res = await putPlan(device, id, planBody(id, { trailId: 'u_1a2b3c' }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('trail_not_allowed');
    expect(await planRow(id)).toBeNull();
  });

  it('rejects more than 500 stops', async () => {
    const device = await registerDevice('Too many stops');
    const id = crypto.randomUUID();
    const stops = Array.from({ length: 501 }, (_, i) => ({ km: i, name: `S${i}`, nights: 1 }));
    const res = await putPlan(device, id, planBody(id, { stops }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('too_many_stops');
  });

  it('rejects a document over 64 KB', async () => {
    const device = await registerDevice('Fat plan');
    const id = crypto.randomUUID();
    // 200 stops x a 500-char note comfortably clears 64 KB while staying under
    // every per-field limit, so the size guard is what rejects it.
    const stops = Array.from({ length: 200 }, (_, i) => ({
      km: i,
      name: `Stop ${i}`,
      nights: 1,
      note: 'x'.repeat(500),
    }));
    const res = await putPlan(device, id, planBody(id, { stops }));
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('plan_too_large');
    expect(await planRow(id)).toBeNull();
  });

  it('rejects unsorted stops, bad nights, bad direction and bad start dates', async () => {
    const device = await registerDevice('Invalid');
    const cases: Array<[Partial<Omit<PlanDocument, 'updatedAt'>>, string]> = [
      [
        {
          stops: [
            { km: 20, name: 'Later', nights: 1 },
            { km: 10, name: 'Earlier', nights: 1 },
          ],
        },
        'stops_unsorted',
      ],
      [{ stops: [{ km: 1, name: 'Camp', nights: 0 }] }, 'invalid_stop'],
      [{ stops: [{ km: 1, name: 'Camp', nights: 15 }] }, 'invalid_stop'],
      [{ stops: [{ km: 1, name: 'Camp', nights: 1, note: 'x'.repeat(501) }] }, 'invalid_stop'],
      [{ direction: 'EAST' as never }, 'invalid_direction'],
      [{ startDate: '01/04/2026' as never }, 'invalid_start_date'],
      [{ startDate: '2026-02-31' as never }, 'invalid_start_date'],
      [{ name: 'x'.repeat(81) }, 'invalid_plan_name'],
      [{ version: 2 as never }, 'invalid_plan_version'],
    ];

    for (const [overrides, code] of cases) {
      const id = crypto.randomUUID();
      const res = await putPlan(device, id, planBody(id, overrides));
      expect(res.status, code).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
  });

  /**
   * Put back the one-plan-per-trail index migration 0016 drops — the state of
   * a database the new worker meets if it is deployed before that hand-applied
   * migration — for the length of `run`. Scoped to one account: storage is
   * shared across this file, where other accounts already hold several plans
   * for a trail and the index as it was would refuse to build.
   */
  async function withOnePlanIndex(userId: string, run: () => Promise<void>): Promise<void> {
    expect(userId).toMatch(/^[0-9a-f-]+$/);
    await env.DB.prepare(
      `CREATE UNIQUE INDEX idx_plans_user_trail_live ON plans(user_id, trail_id)
        WHERE deleted_at IS NULL AND user_id = '${userId}'`
    ).run();
    try {
      await run();
    } finally {
      await env.DB.prepare(`DROP INDEX IF EXISTS idx_plans_user_trail_live`).run();
    }
  }

  it('answers the old index’s refusal with plan_exists, never a 500', async () => {
    const device = await registerDevice('Unmigrated');
    const { id: first } = await createPlan(device);
    await withOnePlanIndex(device.userId, async () => {
      const second = crypto.randomUUID();
      const res = await putPlan(device, second, planBody(second));
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { code: string }; existingId: string };
      expect(body.error.code).toBe('plan_exists');
      expect(body.existingId).toBe(first);
      expect(await planRow(second)).toBeNull();
    });
  });

  /**
   * A DB that runs `inject` just before the first statement matching `pattern`
   * executes: the race the pre-check cannot close, placed exactly between the
   * check and the write, since two real requests are served one after the
   * other here.
   */
  function racingDb(pattern: RegExp, inject: () => Promise<unknown>) {
    const state = { injected: false };
    const db = {
      prepare(query: string) {
        const statement = env.DB.prepare(query);
        if (state.injected || !pattern.test(query)) return statement;
        state.injected = true;
        const bind = statement.bind.bind(statement);
        return {
          bind: (...args: unknown[]) => {
            const bound = bind(...args);
            return {
              first: async () => {
                await inject();
                return bound.first();
              },
            };
          },
        };
      },
      batch: (statements: unknown[]) => env.DB.batch(statements as never),
    };
    return { db, state };
  }

  async function sneakInPlan(userId: string, id: string): Promise<void> {
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO plans (id, user_id, trail_id, document_json, share_id, created_at, updated_at, deleted_at)
       VALUES (?, ?, 'heysen', '{}', NULL, ?, ?, NULL)`
    )
      .bind(id, userId, now, now)
      .run();
  }

  async function putThrough(db: unknown, device: Device, id: string): Promise<Response> {
    const request = new Request(url(`/v1/plans/${id}`), {
      method: 'PUT',
      headers: authHeaders(device),
      body: JSON.stringify(planBody(id)),
    });
    const ctx = createExecutionContext();
    const res = await putPlanHandler(request, { ...env, DB: db } as unknown as Env, ctx, id);
    await waitOnExecutionContext(ctx);
    return res;
  }

  it('maps the old index refusing an INSERT to plan_exists rather than a 500', async () => {
    // Another device's plan for this trail lands just before the INSERT, on a
    // database that still has the one-plan index.
    const device = await registerDevice('Interleaved');
    const sneaked = crypto.randomUUID();
    const mine = crypto.randomUUID();
    await withOnePlanIndex(device.userId, async () => {
      const { db, state } = racingDb(/INSERT INTO plans/, () => sneakInPlan(device.userId, sneaked));

      const res = await putThrough(db, device, mine);

      expect(state.injected).toBe(true);
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { code: string }; existingId: string };
      expect(body.error.code).toBe('plan_exists');
      expect(body.existingId).toBe(sneaked);
      expect(await planRow(mine)).toBeNull();
    });
  });

  it('maps the old index refusing an undelete (the UPDATE) to plan_exists too', async () => {
    const device = await registerDevice('Revived');
    const mine = crypto.randomUUID();
    const sneaked = crypto.randomUUID();
    expect((await putPlan(device, mine, planBody(mine))).status).toBe(201);
    expect((await deletePlan(device, mine)).status).toBe(204);
    const deletedAt = (await planRow(mine))?.deleted_at;
    expect(deletedAt).not.toBeNull();

    await withOnePlanIndex(device.userId, async () => {
      const { db, state } = racingDb(/UPDATE plans\s+SET trail_id/, () => sneakInPlan(device.userId, sneaked));
      const res = await putThrough(db, device, mine);

      expect(state.injected).toBe(true);
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { code: string }; existingId: string };
      expect(body.error.code).toBe('plan_exists');
      expect(body.existingId).toBe(sneaked);
      // The refused revival left the plan as it was: still deleted.
      expect((await planRow(mine))?.deleted_at).toBe(deletedAt);
    });
  });

  it('still revives and creates plans racing in alongside, once the index is gone', async () => {
    const device = await registerDevice('Unraced');
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const [a, b] = await Promise.all([
      putPlan(device, first, planBody(first)),
      putPlan(device, second, planBody(second)),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
  });

  it('rejects two stops at the same place', async () => {
    const device = await registerDevice('Doubled up');
    const cases: Array<[Partial<Omit<PlanDocument, 'updatedAt'>>, string]> = [
      [
        {
          stops: [
            { km: 10, name: 'Creek', nights: 1 },
            { km: 10.005, name: 'Creek again', nights: 1 },
          ],
        },
        'duplicate_stop_km',
      ],
      [
        {
          stops: [
            { km: 10, name: 'Hut', nights: 1, waypointId: 'heysen-camp-01' },
            { km: 20, name: 'Same hut', nights: 1, waypointId: 'heysen-camp-01' },
          ],
        },
        'duplicate_stop_waypoint',
      ],
    ];

    for (const [overrides, code] of cases) {
      const id = crypto.randomUUID();
      const res = await putPlan(device, id, planBody(id, overrides));
      expect(res.status, code).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
      expect(await planRow(id)).toBeNull();
    }

    // A pair 20 m apart on different waypoints is two real stops.
    const ok = crypto.randomUUID();
    expect(
      (
        await putPlan(
          device,
          ok,
          planBody(ok, {
            stops: [
              { km: 10, name: 'Creek', nights: 1 },
              { km: 10.02, name: 'Camp', nights: 1 },
            ],
          })
        )
      ).status
    ).toBe(201);
  });

  it('stores the alternates a plan takes and the stops on them', async () => {
    const device = await registerDevice('Alternates');
    const id = crypto.randomUUID();
    const stops = [
      { km: 35, name: 'Camp 35', nights: 1 },
      // Same km on the alternate's own scale: a different place.
      { km: 35, name: 'Ridge Camp', nights: 1, alternate: 'Alt: Ridge' },
      { km: 50, name: 'Hut', nights: 1 },
    ];
    const res = await putPlan(device, id, planBody(id, { alternates: ['Alt: Ridge'], stops }));
    expect(res.status).toBe(201);
    const { document } = (await res.json()) as PlanSyncEntry;
    expect(document.alternates).toEqual(['Alt: Ridge']);
    expect(document.stops).toEqual(stops);
  });

  it('rejects a stop on an alternate the plan does not take, and bad alternates', async () => {
    const device = await registerDevice('Bad alternates');
    const cases: Array<[Partial<Omit<PlanDocument, 'updatedAt'>>, string]> = [
      [{ stops: [{ km: 35, name: 'Ridge Camp', nights: 1, alternate: 'Alt: Ridge' }] }, 'invalid_stop'],
      [{ alternates: ['Alt: Ridge', 'Alt: Ridge'] }, 'invalid_alternates'],
      [{ alternates: [''] }, 'invalid_alternate'],
      [
        {
          alternates: ['Alt: Ridge'],
          stops: [
            { km: 35, name: 'A', nights: 1, alternate: 'Alt: Ridge' },
            { km: 35.001, name: 'B', nights: 1, alternate: 'Alt: Ridge' },
          ],
        },
        'duplicate_stop_km',
      ],
    ];
    for (const [overrides, code] of cases) {
      const planId = crypto.randomUUID();
      const res = await putPlan(device, planId, planBody(planId, overrides));
      expect(res.status, code).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
  });

  it('keeps the trail data time a plan was saved against, and refuses a bad one', async () => {
    const device = await registerDevice('Data time');
    const id = crypto.randomUUID();
    const res = await putPlan(device, id, planBody(id, { dataUpdatedAt: '2026-10-17T00:01:47.265Z' }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as PlanSyncEntry).document.dataUpdatedAt).toBe('2026-10-17T00:01:47.265Z');

    // Not a strict ISO time, or one in the future: a far-future stamp would
    // stop every device ever moving this plan's stops.
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    for (const bad of ['yesterday', '2026', '1', '2026-10-17', '9999-01-01T00:00:00.000Z', future]) {
      const badId = crypto.randomUUID();
      const refused = await putPlan(device, badId, planBody(badId, { dataUpdatedAt: bad }));
      expect(refused.status, bad).toBe(400);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('invalid_data_updated_at');
    }
  });

  it('keeps the zero days per resupply stop, and stores an empty map as none', async () => {
    const device = await registerDevice('Zero days');
    const id = crypto.randomUUID();
    const zeroDays = { w_salida: 1.5, w_lake_city: 14 };
    const res = await putPlan(device, id, planBody(id, { resupplyZeroDays: zeroDays }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as PlanSyncEntry).document.resupplyZeroDays).toEqual(zeroDays);

    // One live plan per trail per account, so the empty map goes on another account.
    const other = await registerDevice('No zero days');
    const emptyId = crypto.randomUUID();
    const empty = await putPlan(other, emptyId, planBody(emptyId, { resupplyZeroDays: {} }));
    expect(empty.status).toBe(201);
    expect(((await empty.json()) as PlanSyncEntry).document).not.toHaveProperty('resupplyZeroDays');
  });

  it('refuses malformed zero days', async () => {
    const device = await registerDevice('Bad zero days');
    const tooMany = Object.fromEntries(
      Array.from({ length: PLAN_LIMITS.resupplyZeroDaysMax + 1 }, (_, i) => [`w_${String(i).padStart(4, '0')}`, 1])
    );
    const cases: unknown[] = [
      [1, 2],
      'two',
      { w_salida: 0 },
      { w_salida: 0.3 },
      { w_salida: -1 },
      { w_salida: 14.5 },
      { w_salida: '1' },
      { 'Not An Id': 1 },
      { ['w_' + 'x'.repeat(70)]: 1 },
      tooMany,
    ];
    for (const bad of cases) {
      const planId = crypto.randomUUID();
      const res = await putPlan(device, planId, planBody(planId, { resupplyZeroDays: bad as never }));
      expect(res.status, JSON.stringify(bad).slice(0, 60)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_resupply_zero_days');
    }
  });

  it('keeps the zero days before day 1, and stores null as none', async () => {
    const device = await registerDevice('Start zero days');
    const id = crypto.randomUUID();
    const res = await putPlan(device, id, planBody(id, { startZeroDays: 1.5 }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as PlanSyncEntry).document.startZeroDays).toBe(1.5);

    const other = await registerDevice('No start zero days');
    const noneId = crypto.randomUUID();
    const none = await putPlan(other, noneId, planBody(noneId, { startZeroDays: null as never }));
    expect(none.status).toBe(201);
    expect(((await none.json()) as PlanSyncEntry).document).not.toHaveProperty('startZeroDays');
  });

  describe('a client older than a field (#283)', () => {
    const newer = { startZeroDays: 2, resupplyZeroDays: { w_abcd1234: 1 }, dataUpdatedAt: '2026-10-10T00:00:00.000Z' };

    async function seeded(label: string): Promise<{ device: Device; id: string }> {
      const device = await registerDevice(label);
      const id = crypto.randomUUID();
      const res = await putPlan(device, id, { ...planBody(id, newer), planSchema: PLAN_SCHEMA });
      expect(res.status).toBe(201);
      return { device, id };
    }

    it('keeps the fields a client without planSchema leaves out', async () => {
      const { device, id } = await seeded('Old build');
      const res = await putPlan(device, id, planBody(id, { name: 'Renamed on an old phone' }));
      expect(res.status).toBe(200);
      const { document } = (await res.json()) as PlanSyncEntry;
      expect(document.name).toBe('Renamed on an old phone');
      expect(document).toMatchObject(newer);

      // And the sync feed carries the kept values to every other device.
      const listed = (await (await listPlans(device)).json()) as PlansSyncResponse;
      expect((listed.plans[0] as PlanSyncEntry).document).toMatchObject(newer);
    });

    it('takes what an old client does send over the stored value', async () => {
      const { device, id } = await seeded('Old build editing');
      const res = await putPlan(device, id, planBody(id, { resupplyZeroDays: { w_abcd1234: 3 } }));
      const { document } = (await res.json()) as PlanSyncEntry;
      expect(document.resupplyZeroDays).toEqual({ w_abcd1234: 3 });
      expect(document.startZeroDays).toBe(2);
    });

    describe('kept zero days follow the old client’s resupply selection', () => {
      async function seededWithSelection(label: string): Promise<{ device: Device; id: string }> {
        const device = await registerDevice(label);
        const id = crypto.randomUUID();
        const res = await putPlan(device, id, {
          ...planBody(id, {
            resupplyStops: ['w_town0001', 'w_town0002'],
            resupplyZeroDays: { w_town0001: 2, w_town0002: 1 },
          }),
          planSchema: PLAN_SCHEMA,
        });
        expect(res.status).toBe(201);
        return { device, id };
      }

      it('drops the days of a stop the old client deselected', async () => {
        const { device, id } = await seededWithSelection('Old build deselects');
        const res = await putPlan(device, id, planBody(id, { resupplyStops: ['w_town0002'] }));
        expect(((await res.json()) as PlanSyncEntry).document.resupplyZeroDays).toEqual({ w_town0002: 1 });

        const none = await putPlan(device, id, planBody(id, { resupplyStops: [] }));
        expect(((await none.json()) as PlanSyncEntry).document).not.toHaveProperty('resupplyZeroDays');
      });

      it('drops them all when the old client reset the selection', async () => {
        const { device, id } = await seededWithSelection('Old build resets');
        const res = await putPlan(device, id, planBody(id));
        const { document } = (await res.json()) as PlanSyncEntry;
        expect(document).not.toHaveProperty('resupplyStops');
        expect(document).not.toHaveProperty('resupplyZeroDays');
      });

      it('keeps them when neither copy had a selection', async () => {
        const device = await registerDevice('All options');
        const id = crypto.randomUUID();
        await putPlan(device, id, {
          ...planBody(id, { resupplyZeroDays: { w_town0001: 2 } }),
          planSchema: PLAN_SCHEMA,
        });
        const res = await putPlan(device, id, planBody(id, { name: 'Renamed' }));
        expect(((await res.json()) as PlanSyncEntry).document.resupplyZeroDays).toEqual({ w_town0001: 2 });
      });
    });

    it('lets a current client clear a field by leaving it out', async () => {
      const { device, id } = await seeded('Current build');
      const res = await putPlan(device, id, { ...planBody(id), planSchema: PLAN_SCHEMA });
      const { document } = (await res.json()) as PlanSyncEntry;
      expect(document).not.toHaveProperty('startZeroDays');
      expect(document).not.toHaveProperty('resupplyZeroDays');
      expect(document).not.toHaveProperty('dataUpdatedAt');

      // Explicit null clears it too.
      const again = await seeded('Current build, null');
      const cleared = await putPlan(again.device, again.id, {
        ...planBody(again.id, newer),
        startZeroDays: null,
        planSchema: PLAN_SCHEMA,
      });
      expect(((await cleared.json()) as PlanSyncEntry).document).not.toHaveProperty('startZeroDays');
    });

    it('keeps nothing across an undelete', async () => {
      const { device, id } = await seeded('Rebuilt');
      expect((await deletePlan(device, id)).status).toBe(204);
      const res = await putPlan(device, id, planBody(id));
      expect(res.status).toBe(200);
      expect(((await res.json()) as PlanSyncEntry).document).not.toHaveProperty('startZeroDays');
    });

    it('refuses a malformed planSchema', async () => {
      const device = await registerDevice('Bad schema');
      for (const bad of [-1, 1.5, '1', [1]]) {
        const planId = crypto.randomUUID();
        const res = await putPlan(device, planId, { ...planBody(planId), planSchema: bad });
        expect(res.status, JSON.stringify(bad)).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_plan_schema');
      }
    });

    it('never stores planSchema itself', async () => {
      const device = await registerDevice('Schema not stored');
      const id = crypto.randomUUID();
      const res = await putPlan(device, id, { ...planBody(id), planSchema: PLAN_SCHEMA });
      expect(((await res.json()) as PlanSyncEntry).document).not.toHaveProperty('planSchema');
    });
  });

  it('refuses malformed zero days before day 1', async () => {
    const device = await registerDevice('Bad start zero days');
    for (const bad of [0, 0.3, -1, 14.5, '1', [1], { days: 1 }]) {
      const planId = crypto.randomUUID();
      const res = await putPlan(device, planId, planBody(planId, { startZeroDays: bad as never }));
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_start_zero_days');
    }
  });

  it('accepts an empty plan name — the mobile client mints plans unnamed', async () => {
    const device = await registerDevice('Unnamed');
    const id = crypto.randomUUID();
    const res = await putPlan(device, id, planBody(id, { name: '' }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as PlanSyncEntry).document.name).toBe('');
  });

  it('rate limits plan writes at 240 a day', async () => {
    const device = await registerDevice('Busy');
    const { id } = await createPlan(device);
    const now = new Date().toISOString();

    // Backfill the log to one below the ceiling rather than issuing 240 PUTs
    // (the create above already logged one).
    const statements = Array.from({ length: 238 }, () =>
      env.DB.prepare(`INSERT INTO rate_events (bucket, key, created_at) VALUES (?, ?, ?)`).bind(
        'plan_put',
        device.userId,
        now
      )
    );
    await env.DB.batch(statements);

    expect((await putPlan(device, id, planBody(id, { name: 'At the limit' }))).status).toBe(200);

    const blocked = await putPlan(device, id, planBody(id, { name: 'Over' }));
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('rate_limited');

    // Events outside the window do not count.
    await env.DB.prepare(`UPDATE rate_events SET created_at = ? WHERE key = ?`)
      .bind(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), device.userId)
      .run();
    expect((await putPlan(device, id, planBody(id, { name: 'Next day' }))).status).toBe(200);
  });
});

describe('plan write limit under load', () => {
  it('cannot be raced past with parallel PUTs', async () => {
    const device = await registerDevice('Parallel');
    const { id } = await createPlan(device);
    // One below the ceiling, so exactly one more PUT may land.
    const now = new Date().toISOString();
    await env.DB.batch(
      Array.from({ length: 238 }, () =>
        env.DB.prepare(`INSERT INTO rate_events (bucket, key, created_at) VALUES (?, ?, ?)`).bind(
          'plan_put',
          device.userId,
          now
        )
      )
    );

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => putPlan(device, id, planBody(id, { name: `Race ${i}` })))
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 429)).toHaveLength(4);

    // Refused requests hand their unit back: the log holds exactly the limit.
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM rate_events WHERE bucket = 'plan_put' AND key = ?`)
      .bind(device.userId)
      .first<{ n: number }>();
    expect(row?.n).toBe(240);
  });
});

describe('GET /v1/plans', () => {
  it('lists only the caller’s plans', async () => {
    const mine = await registerDevice('Mine');
    const theirs = await registerDevice('Theirs');
    const { id: a } = await createPlan(mine);
    const { id: b } = await createPlan(theirs);

    const res = await listPlans(mine);
    expect(res.status).toBe(200);
    const body = (await res.json()) as PlansSyncResponse;
    expect(body.plans.map((p) => p.id)).toEqual([a]);
    expect(body.plans.some((p) => p.id === b)).toBe(false);
    expect(body.syncedAt).toMatch(/^\d{4}-/);
    expect(body.nextCursor).toBeNull();
  });

  it('401s without a token', async () => {
    expect((await SELF.fetch(url('/v1/plans'))).status).toBe(401);
  });

  it('omits deleted plans from the snapshot and emits a tombstone in the delta', async () => {
    const device = await registerDevice('Tombstone');
    const { id, res } = await createPlan(device);
    const created = (await res.json()) as PlanSyncEntry;
    const since = new Date(Date.parse(created.updatedAt) - 1).toISOString();

    expect((await deletePlan(device, id)).status).toBe(204);

    const snapshot = (await (await listPlans(device)).json()) as PlansSyncResponse;
    expect(snapshot.plans.some((p) => p.id === id)).toBe(false);

    const delta = (await (await listPlans(device, `?since=${encodeURIComponent(since)}`)).json()) as PlansSyncResponse;
    const entry = delta.plans.find((p) => p.id === id);
    expect(entry).toBeDefined();
    expect(entry && 'deleted' in entry ? entry.deleted : false).toBe(true);
    expect(entry && 'document' in entry).toBe(false);
    expect(entry?.updatedAt).not.toBe(created.updatedAt);
  });

  it('delivers a row stamped exactly at `since`', async () => {
    // `syncedAt` is taken before the SELECT, so a write that commits in the
    // same millisecond just after it would fall through a strict `>`.
    const device = await registerDevice('Boundary');
    const { id, res } = await createPlan(device);
    const created = (await res.json()) as PlanSyncEntry;

    const delta = (await (
      await listPlans(device, `?since=${encodeURIComponent(created.updatedAt)}`)
    ).json()) as PlansSyncResponse;
    expect(delta.plans.map((p) => p.id)).toContain(id);
  });

  it('pages with a keyset cursor', async () => {
    const device = await registerDevice('Pager');
    const trails = ['heysen', 'larapinta', 'aawt'];
    for (const trailId of trails) {
      const id = crypto.randomUUID();
      expect((await putPlan(device, id, planBody(id, { trailId }))).status).toBe(201);
    }

    const first = (await (await listPlans(device, '?limit=2')).json()) as PlansSyncResponse;
    expect(first.plans).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();

    const second = (await (
      await listPlans(device, `?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
    ).json()) as PlansSyncResponse;
    expect(second.plans).toHaveLength(1);
    expect(second.nextCursor).toBeNull();

    const ids = [...first.plans, ...second.plans].map((p) => p.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('rejects a malformed cursor', async () => {
    const device = await registerDevice('Bad cursor');
    const res = await listPlans(device, '?cursor=' + encodeURIComponent(btoa('no-separator')));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_cursor');
  });
});

describe('DELETE /v1/plans/:id', () => {
  it('soft deletes, bumps updated_at and is idempotent', async () => {
    const device = await registerDevice('Deleter');
    const { id, res } = await createPlan(device);
    const created = (await res.json()) as PlanSyncEntry;

    expect((await deletePlan(device, id)).status).toBe(204);
    const row = await planRow(id);
    expect(row?.deleted_at).not.toBeNull();
    expect(row?.updated_at).toBe(row?.deleted_at);
    expect(row?.updated_at).not.toBe(created.updatedAt);

    expect((await deletePlan(device, id)).status).toBe(204);
    expect((await planRow(id))?.updated_at).toBe(row?.updated_at);
  });

  it('404s for another user’s plan and leaves it alone', async () => {
    const owner = await registerDevice('Keeper');
    const other = await registerDevice('Snoop');
    const { id } = await createPlan(owner);

    expect((await deletePlan(other, id)).status).toBe(404);
    expect((await planRow(id))?.deleted_at).toBeNull();
  });
});

describe('plan sharing', () => {
  it('mints a share id idempotently and serves it without auth', async () => {
    const device = await registerDevice('Sharer');
    const { id } = await createPlan(device);

    const res = await share(device, id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as SharePlanResponse;
    expect(body.shareId).toHaveLength(22);
    expect(body.url).toBe(`https://site.test/shared-plan.html?s=${body.shareId}`);

    const again = (await (await share(device, id)).json()) as SharePlanResponse;
    expect(again.shareId).toBe(body.shareId);

    const publicRes = await SELF.fetch(url(`/v1/shared/plans/${body.shareId}`));
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get('Cache-Control')).toBe('no-store');
    const shared = (await publicRes.json()) as SharedPlanResponse;
    expect(shared.trailId).toBe('heysen');
    expect(shared.ownerDisplayName).toBe('Sharer');
    expect(shared.document.stops).toHaveLength(2);
  });

  it('hands parallel share requests one id, so no returned link is dead', async () => {
    const device = await registerDevice('Double tap');
    const { id } = await createPlan(device);

    const results = await Promise.all([share(device, id), share(device, id), share(device, id)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const ids = await Promise.all(results.map(async (r) => ((await r.json()) as SharePlanResponse).shareId));
    expect(new Set(ids).size).toBe(1);
    expect((await SELF.fetch(url(`/v1/shared/plans/${ids[0]}`))).status).toBe(200);
  });

  it('surfaces the share id on the sync entry', async () => {
    const device = await registerDevice('Sync share');
    const { id } = await createPlan(device);
    const { shareId } = (await (await share(device, id)).json()) as SharePlanResponse;

    const body = (await (await listPlans(device)).json()) as PlansSyncResponse;
    const entry = body.plans.find((p) => p.id === id) as PlanSyncEntry;
    expect(entry.shareId).toBe(shareId);
    // Row and document agree on the clock after a share.
    expect(entry.document.updatedAt).toBe(entry.updatedAt);
  });

  it('does not overwrite an edit that lands while a share is being revoked', async () => {
    // The race: another device's PUT commits between the unshare's read and
    // its write. Drive the handler with a DB that slips that edit in just
    // before the first revoking UPDATE, as the index-race test above does.
    const device = await registerDevice('Edits while revoking');
    const { id } = await createPlan(device);
    await share(device, id);

    let injected = false;
    const racingDb = {
      prepare(query: string) {
        const statement = env.DB.prepare(query);
        if (injected || !/UPDATE plans SET share_id = NULL/.test(query)) return statement;
        injected = true;
        const bind = statement.bind.bind(statement);
        return {
          bind: (...args: unknown[]) => {
            const bound = bind(...args);
            return {
              run: async () => {
                await env.DB.prepare(
                  `UPDATE plans SET document_json = json_set(document_json, '$.name', 'Edited elsewhere'),
                          updated_at = '2999-01-01T00:00:00.000Z'
                    WHERE id = ?`
                )
                  .bind(id)
                  .run();
                return bound.run();
              },
            };
          },
        };
      },
      batch: (statements: unknown[]) => env.DB.batch(statements as never),
    };

    const request = new Request(url(`/v1/plans/${id}/share`), {
      method: 'DELETE',
      headers: authHeaders(device),
    });
    const ctx = createExecutionContext();
    const racingEnv = { ...env, DB: racingDb } as unknown as Env;
    const res = await unsharePlanHandler(request, racingEnv, ctx, id);
    await waitOnExecutionContext(ctx);

    expect(injected).toBe(true);
    expect(res.status).toBe(204);
    const row = await env.DB.prepare(`SELECT share_id, document_json FROM plans WHERE id = ?`)
      .bind(id)
      .first<{ share_id: string | null; document_json: string }>();
    expect(row?.share_id).toBeNull();
    expect((JSON.parse(row!.document_json) as { name: string }).name).toBe('Edited elsewhere');
  });

  it('404s after the share is revoked', async () => {
    const device = await registerDevice('Revoker');
    const { id } = await createPlan(device);
    const { shareId } = (await (await share(device, id)).json()) as SharePlanResponse;

    expect((await unshare(device, id)).status).toBe(204);
    expect((await SELF.fetch(url(`/v1/shared/plans/${shareId}`))).status).toBe(404);
    // Idempotent revoke.
    expect((await unshare(device, id)).status).toBe(204);

    // Re-sharing mints a fresh id, so an old link stays dead.
    const next = (await (await share(device, id)).json()) as SharePlanResponse;
    expect(next.shareId).not.toBe(shareId);
  });

  it('404s once the plan itself is deleted', async () => {
    const device = await registerDevice('Deleted share');
    const { id } = await createPlan(device);
    const { shareId } = (await (await share(device, id)).json()) as SharePlanResponse;

    expect((await deletePlan(device, id)).status).toBe(204);
    expect((await SELF.fetch(url(`/v1/shared/plans/${shareId}`))).status).toBe(404);
    expect((await share(device, id)).status).toBe(404);
  });

  it('does not revive the old link when a deleted plan is put back', async () => {
    const device = await registerDevice('Undeleter');
    const { id } = await createPlan(device);
    const { shareId } = (await (await share(device, id)).json()) as SharePlanResponse;

    expect((await deletePlan(device, id)).status).toBe(204);
    expect((await planRow(id))?.share_id).toBeNull();

    // A PUT undeletes the same id (a plan rebuilt on another device).
    expect((await putPlan(device, id, planBody(id))).status).toBe(200);
    expect((await planRow(id))?.deleted_at).toBeNull();

    // The link the owner threw away stays dead; sharing again mints a new one.
    expect((await SELF.fetch(url(`/v1/shared/plans/${shareId}`))).status).toBe(404);
    const next = (await (await share(device, id)).json()) as SharePlanResponse;
    expect(next.shareId).not.toBe(shareId);
  });

  it('404s for an unknown share id and refuses another user’s plan', async () => {
    const owner = await registerDevice('Owner share');
    const other = await registerDevice('Other share');
    const { id } = await createPlan(owner);

    expect((await SELF.fetch(url('/v1/shared/plans/nope'))).status).toBe(404);
    expect((await share(other, id)).status).toBe(404);
    expect((await unshare(other, id)).status).toBe(404);
  });
});

describe('DELETE /v1/me — plan cascade', () => {
  it('soft deletes the account’s plans and kills its share links', async () => {
    const device = await registerDevice('Doomed planner');
    const { id } = await createPlan(device);
    const { shareId } = (await (await share(device, id)).json()) as SharePlanResponse;

    expect((await deleteMe(device)).status).toBe(204);

    const row = await planRow(id);
    expect(row?.deleted_at).not.toBeNull();
    expect((await SELF.fetch(url(`/v1/shared/plans/${shareId}`))).status).toBe(404);
    expect((await listPlans(device)).status).toBe(401);
  });
});

describe('plan route methods', () => {
  it('405s on unsupported methods', async () => {
    const device = await registerDevice('Methods');
    const { id } = await createPlan(device);
    expect((await SELF.fetch(url('/v1/plans'), { method: 'POST', headers: authHeaders(device) })).status).toBe(405);
    expect((await SELF.fetch(url(`/v1/plans/${id}`), { method: 'GET', headers: authHeaders(device) })).status).toBe(
      405
    );
    expect(
      (
        await SELF.fetch(url(`/v1/plans/${id}/share`), {
          method: 'GET',
          headers: authHeaders(device),
        })
      ).status
    ).toBe(405);
  });
});

describe('a banned account is read-only', () => {
  it('refuses plan writes, deletes and shares but still serves reads', async () => {
    const device = await registerDevice('Naughty');
    const { id } = await createPlan(device);
    const { shareId } = (await (await share(device, id)).json()) as SharePlanResponse;
    await banUser(device.userId);

    for (const res of [
      await putPlan(device, id, planBody(id, { name: 'Still editing' })),
      await deletePlan(device, id),
      await share(device, crypto.randomUUID()),
    ]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('banned');
    }

    // A fresh plan is refused before it is even validated.
    const fresh = crypto.randomUUID();
    expect((await putPlan(device, fresh, planBody(fresh, { trailId: 'larapinta' }))).status).toBe(403);
    expect(await planRow(fresh)).toBeNull();

    // Reading still works, and the plan is untouched.
    expect((await listPlans(device)).status).toBe(200);
    expect((await planRow(id))?.deleted_at).toBeNull();

    // Taking the share down is always allowed — that is not the abuse.
    expect((await unshare(device, id)).status).toBe(204);
    expect((await SELF.fetch(url(`/v1/shared/plans/${shareId}`))).status).toBe(404);
  });
});

describe('isUniqueConstraintError', () => {
  it('recognises only the index refusing a duplicate', () => {
    expect(
      isUniqueConstraintError(
        new Error('D1_ERROR: UNIQUE constraint failed: plans.user_id, plans.trail_id: SQLITE_CONSTRAINT')
      )
    ).toBe(true);
    expect(isUniqueConstraintError(new Error('D1_ERROR: no such table: plans'))).toBe(false);
    expect(isUniqueConstraintError(new Error('NOT NULL constraint failed: plans.id'))).toBe(false);
    expect(isUniqueConstraintError('network blip')).toBe(false);
  });
});

describe('rate event housekeeping', () => {
  it("prunes the subject's own expired events per request and leaves other subjects to the cron", async () => {
    const device = await registerDevice('Housekeeper');
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const stale = `stale-${crypto.randomUUID()}`;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO rate_events (bucket, key, created_at) VALUES (?, ?, ?)`).bind(
        'device_link',
        stale,
        twoDaysAgo
      ),
      env.DB.prepare(`INSERT INTO rate_events (bucket, key, created_at) VALUES (?, ?, ?)`).bind(
        'plan_put',
        device.userId,
        twoDaysAgo
      ),
    ]);

    // Any recorded event triggers the per-subject prune; a plan PUT is the cheapest one.
    const { res } = await createPlan(device);
    expect(res.status).toBe(201);

    // The prune runs in ctx.waitUntil — poll briefly for it to land.
    const countFor = async (key: string) =>
      (await env.DB.prepare(`SELECT COUNT(*) AS n FROM rate_events WHERE key = ?`).bind(key).first<{ n: number }>())
        ?.n ?? 0;
    let mine = await countFor(device.userId);
    for (let i = 0; i < 20 && mine > 1; i++) {
      await new Promise((r) => setTimeout(r, 25));
      mine = await countFor(device.userId);
    }
    // Only the event this request logged, inside its window, is left.
    expect(mine).toBe(1);
    // No full-table sweep on the request path: another subject's stale row
    // waits for the cron's pruneStaleRateEvents (see devices.test.ts).
    expect(await countFor(stale)).toBe(1);
  });
});
