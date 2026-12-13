import { createMigratedTestDb, expectDbRejection } from './test-helpers';
import { createTestDatabase } from './sqlite-test-adapter';
import { migrateDatabase, SCHEMA_VERSION } from '../schema';

describe('schema v1', () => {
  it('migrates a fresh database to the current version', async () => {
    const db = await createMigratedTestDb();
    const row = await db.getFirstAsync<{ version: number }>('SELECT version FROM schema_version');
    expect(row?.version).toBe(SCHEMA_VERSION);
  });

  it('creates all v1 tables', async () => {
    const db = await createMigratedTestDb();
    const rows = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const tables = rows.map((r) => r.name);
    for (const table of ['guides', 'favorites', 'comments', 'outbox', 'sync_state']) {
      expect(tables).toContain(table);
    }
  });

  it('is idempotent when already at the current version', async () => {
    const db = await createMigratedTestDb();
    await migrateDatabase(db as never);
    const row = await db.getFirstAsync<{ version: number }>('SELECT version FROM schema_version');
    expect(row?.version).toBe(SCHEMA_VERSION);
  });

  it('rejects comments with an invalid water_status', async () => {
    const db = await createMigratedTestDb();
    await expectDbRejection(() =>
      db.runAsync(
        `INSERT INTO comments (id, trail_id, waypoint_id, body, water_status, created_at)
         VALUES ('c1', 'larapinta', 'w_abcd1234', 'hi', 'gushing', '2026-07-29T00:00:00Z')`,
      ),
    );
  });

  it('rejects duplicate favorites for the same waypoint', async () => {
    const db = await createMigratedTestDb();
    await db.runAsync(
      "INSERT INTO favorites (trail_id, waypoint_id) VALUES ('larapinta', 'w_abcd1234')",
    );
    await expectDbRejection(() =>
      db.runAsync(
        "INSERT INTO favorites (trail_id, waypoint_id) VALUES ('larapinta', 'w_abcd1234')",
      ),
    );
  });
});

describe('schema v2 — routes', () => {
  async function seedRoute(db: Awaited<ReturnType<typeof createMigratedTestDb>>) {
    await db.runAsync(
      `INSERT INTO routes (id, trail_id, name, total_km, ascent_m, descent_m, created_at, updated_at)
       VALUES ('rt1', 'larapinta', 'Day 1', 12.3, 400, 200, '2026-07-29T00:00:00Z', '2026-07-29T00:00:00Z')`,
    );
  }

  it('creates the routes + route_points tables', async () => {
    const db = await createMigratedTestDb();
    const rows = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const tables = rows.map((r) => r.name);
    expect(tables).toContain('routes');
    expect(tables).toContain('route_points');
  });

  it('rejects a route_point with an invalid kind', async () => {
    const db = await createMigratedTestDb();
    await seedRoute(db);
    await expectDbRejection(() =>
      db.runAsync(
        "INSERT INTO route_points (route_id, seq, kind, lat, lon, km) VALUES ('rt1', 0, 'wander', -23, 133, 0)",
      ),
    );
  });

  it('accepts snap (with km) and sketch (km NULL) points', async () => {
    const db = await createMigratedTestDb();
    await seedRoute(db);
    await db.runAsync(
      "INSERT INTO route_points (route_id, seq, kind, lat, lon, km) VALUES ('rt1', 0, 'snap', -23.5, 133.2, 4.5)",
    );
    await db.runAsync(
      "INSERT INTO route_points (route_id, seq, kind, lat, lon, km) VALUES ('rt1', 1, 'sketch', -23.6, 133.3, NULL)",
    );
    const rows = await db.getAllAsync<{ seq: number }>(
      "SELECT seq FROM route_points WHERE route_id = 'rt1' ORDER BY seq",
    );
    expect(rows.map((r) => r.seq)).toEqual([0, 1]);
  });

  it('rejects duplicate (route_id, seq)', async () => {
    const db = await createMigratedTestDb();
    await seedRoute(db);
    await db.runAsync(
      "INSERT INTO route_points (route_id, seq, kind, lat, lon, km) VALUES ('rt1', 0, 'snap', -23.5, 133.2, 4.5)",
    );
    await expectDbRejection(() =>
      db.runAsync(
        "INSERT INTO route_points (route_id, seq, kind, lat, lon, km) VALUES ('rt1', 0, 'snap', -23.5, 133.2, 4.5)",
      ),
    );
  });

  it('cascades route_points when a route is deleted (FK on)', async () => {
    const db = await createMigratedTestDb();
    await seedRoute(db);
    await db.runAsync(
      "INSERT INTO route_points (route_id, seq, kind, lat, lon, km) VALUES ('rt1', 0, 'snap', -23.5, 133.2, 4.5)",
    );
    await db.runAsync("DELETE FROM routes WHERE id = 'rt1'");
    const rows = await db.getAllAsync<{ seq: number }>(
      "SELECT seq FROM route_points WHERE route_id = 'rt1'",
    );
    expect(rows).toHaveLength(0);
  });
});

describe('schema v3 — synced waypoint descriptions', () => {
  it('creates the waypoint_meta table', async () => {
    const db = await createMigratedTestDb();
    const rows = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toContain('waypoint_meta');
  });

  it('rejects duplicate (trail_id, waypoint_id) rows', async () => {
    const db = await createMigratedTestDb();
    await db.runAsync(
      `INSERT INTO waypoint_meta (trail_id, waypoint_id, description, updated_at)
       VALUES ('larapinta', 'w_abcd1234', 'Tank.', '2026-08-01T00:00:00Z')`,
    );
    await expectDbRejection(() =>
      db.runAsync(
        `INSERT INTO waypoint_meta (trail_id, waypoint_id, description, updated_at)
         VALUES ('larapinta', 'w_abcd1234', 'Tank again.', '2026-08-02T00:00:00Z')`,
      ),
    );
  });

  it('adds sync_state.meta_synced_at alongside the comment cursor', async () => {
    const db = await createMigratedTestDb();
    const cols = await db.getAllAsync<{ name: string }>("PRAGMA table_info('sync_state')");
    const names = cols.map((c) => c.name);
    expect(names).toContain('meta_synced_at');
    expect(names).toContain('last_synced_at');
  });
});

describe('schema v4 — imported-trail registry', () => {
  it('creates the imported_trails table on a fresh install', async () => {
    const db = await createMigratedTestDb();
    const rows = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toContain('imported_trails');
  });

  it('has the expected columns, nullability and defaults', async () => {
    const db = await createMigratedTestDb();
    const cols = await db.getAllAsync<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>("PRAGMA table_info('imported_trails')");
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));

    expect(Object.keys(byName).sort()).toEqual([
      'created_at',
      'has_elevation',
      'id',
      'length_km',
      'name',
      'point_count',
      'short_name',
      'source',
      'waypoint_count',
    ]);
    expect(byName.id.pk).toBe(1);
    expect(byName.length_km.type).toBe('REAL');
    // Identity columns are NOT NULL; the optional counts are nullable.
    for (const col of ['name', 'short_name', 'length_km', 'source', 'has_elevation']) {
      expect(byName[col].notnull).toBe(1);
    }
    for (const col of ['point_count', 'waypoint_count']) {
      expect(byName[col].notnull).toBe(0);
    }
    expect(byName.source.dflt_value).toBe("'imported'");
    expect(byName.has_elevation.dflt_value).toBe('1');
  });

  it('applies the defaults on a bare insert', async () => {
    const db = await createMigratedTestDb();
    await db.runAsync(
      `INSERT INTO imported_trails (id, name, short_name, length_km)
       VALUES ('u_abc123', 'My Loop', 'Loop', 42.5)`,
    );
    const row = await db.getFirstAsync<{
      source: string;
      has_elevation: number;
      point_count: number | null;
      created_at: string;
    }>("SELECT * FROM imported_trails WHERE id = 'u_abc123'");
    expect(row?.source).toBe('imported');
    expect(row?.has_elevation).toBe(1);
    expect(row?.point_count).toBeNull();
    expect(row?.created_at).toEqual(expect.any(String));
  });

  it('rejects a duplicate trail id', async () => {
    const db = await createMigratedTestDb();
    await db.runAsync(
      `INSERT INTO imported_trails (id, name, short_name, length_km)
       VALUES ('u_abc123', 'My Loop', 'Loop', 42.5)`,
    );
    await expectDbRejection(() =>
      db.runAsync(
        `INSERT INTO imported_trails (id, name, short_name, length_km)
         VALUES ('u_abc123', 'Other', 'Other', 1)`,
      ),
    );
  });

  it('upgrades a v3 database in place, preserving its rows', async () => {
    // Migrate only as far as v3, seed a row in a pre-existing table, then let
    // the v4 migration run — the new table must appear without disturbing
    // anything already stored.
    const db = createTestDatabase();
    await migrateDatabase(db as never, 3);
    await db.runAsync(
      "INSERT INTO favorites (trail_id, waypoint_id) VALUES ('larapinta', 'w_abcd1234')",
    );

    let tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    expect(tables.map((t) => t.name)).not.toContain('imported_trails');

    await migrateDatabase(db as never);

    tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    expect(tables.map((t) => t.name)).toContain('imported_trails');

    const version = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version',
    );
    expect(version?.version).toBe(SCHEMA_VERSION);

    const favorites = await db.getAllAsync<{ waypoint_id: string }>(
      "SELECT waypoint_id FROM favorites WHERE trail_id = 'larapinta'",
    );
    expect(favorites.map((f) => f.waypoint_id)).toEqual(['w_abcd1234']);
  });

  it('leaves the dead v1 guides table untouched', async () => {
    // v4 deliberately adds a fresh table rather than repurposing `guides`
    // (see the migration comment) — assert its shape has not drifted.
    const db = await createMigratedTestDb();
    const cols = await db.getAllAsync<{ name: string }>("PRAGMA table_info('guides')");
    expect(cols.map((c) => c.name).sort()).toEqual([
      'comments_synced_at',
      'created_at',
      'data_version',
      'direction',
      'id',
      'tiles_downloaded',
      'updated_at',
    ]);
  });
});

describe('schema v5 — plan documents', () => {
  async function seedPlan(
    db: Awaited<ReturnType<typeof createMigratedTestDb>>,
    overrides: { id?: string; trailId?: string; deletedAt?: string | null } = {},
  ) {
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source, deleted_at)
       VALUES (?, ?, '{}', '2026-09-20T00:00:00Z', 'local', ?)`,
      [overrides.id ?? 'p1', overrides.trailId ?? 'larapinta', overrides.deletedAt ?? null],
    );
  }

  it('creates the plans table with the expected columns', async () => {
    const db = await createMigratedTestDb();
    const cols = await db.getAllAsync<{ name: string; notnull: number; pk: number }>(
      "PRAGMA table_info('plans')",
    );
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(Object.keys(byName).sort()).toEqual([
      'deleted_at',
      'document_json',
      'id',
      'source',
      'trail_id',
      'updated_at',
    ]);
    expect(byName.id.pk).toBe(1);
    for (const col of ['trail_id', 'document_json', 'updated_at', 'source']) {
      expect(byName[col].notnull).toBe(1);
    }
    expect(byName.deleted_at.notnull).toBe(0);
  });

  it('rejects an unknown source', async () => {
    const db = await createMigratedTestDb();
    await expectDbRejection(() =>
      db.runAsync(
        `INSERT INTO plans (id, trail_id, document_json, updated_at, source)
         VALUES ('p9', 'larapinta', '{}', '2026-09-20T00:00:00Z', 'guessed')`,
      ),
    );
  });

  it('allowed only one LIVE plan per trail, until v10', async () => {
    const db = createTestDatabase();
    await migrateDatabase(db as never, 9);
    await seedPlan(db as never, { id: 'p1' });
    await expectDbRejection(() => seedPlan(db as never, { id: 'p2' }));
  });

  it('lets a tombstoned plan coexist with a live one for the same trail', async () => {
    const db = await createMigratedTestDb();
    await seedPlan(db, { id: 'old', deletedAt: '2026-09-19T00:00:00Z' });
    await seedPlan(db, { id: 'new' });
    const rows = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM plans WHERE trail_id = 'larapinta' ORDER BY id",
    );
    expect(rows.map((r) => r.id)).toEqual(['new', 'old']);
  });

  it('adds sync_state.plans_synced_at beside the other channel high-water marks', async () => {
    const db = await createMigratedTestDb();
    const cols = await db.getAllAsync<{ name: string }>("PRAGMA table_info('sync_state')");
    const names = cols.map((c) => c.name);
    expect(names).toContain('plans_synced_at');
    expect(names).toContain('meta_synced_at');
    expect(names).toContain('last_synced_at');
  });

  it('upgrades a v4 database in place, preserving its rows', async () => {
    const db = createTestDatabase();
    await migrateDatabase(db as never, 4);
    await db.runAsync(
      "INSERT INTO favorites (trail_id, waypoint_id) VALUES ('larapinta', 'w_abcd1234')",
    );

    let tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    expect(tables.map((t) => t.name)).not.toContain('plans');

    await migrateDatabase(db as never, 5);

    tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    expect(tables.map((t) => t.name)).toContain('plans');

    const version = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version',
    );
    expect(version?.version).toBe(5);

    const favorites = await db.getAllAsync<{ waypoint_id: string }>(
      "SELECT waypoint_id FROM favorites WHERE trail_id = 'larapinta'",
    );
    expect(favorites.map((f) => f.waypoint_id)).toEqual(['w_abcd1234']);
  });
});

describe('schema v6 — ISO outbox timestamps', () => {
  it('rewrites zone-less outbox stamps as ISO UTC and keeps every row', async () => {
    const db = createTestDatabase();
    await migrateDatabase(db as never, 5);
    // A row written with the v1 default, and one already stamped explicitly.
    await db.runAsync(
      `INSERT INTO outbox (id, kind, payload_json, created_at, attempts, last_error, status)
       VALUES ('legacy', 'delete', '{"id":"legacy"}', '2026-10-06 03:04:05', 2, 'x: y', 'failed')`,
    );
    await db.runAsync(
      `INSERT INTO outbox (id, kind, trail_id, waypoint_id, payload_json, created_at)
       VALUES ('iso', 'comment', 'heysen', 'w_1', '{}', '2026-10-06T01:00:00.000Z')`,
    );

    await migrateDatabase(db as never, 6);

    const rows = await db.getAllAsync<Record<string, unknown>>(
      'SELECT * FROM outbox ORDER BY created_at, id',
    );
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'iso',
        created_at: '2026-10-06T01:00:00.000Z',
        trail_id: 'heysen',
      }),
      expect.objectContaining({
        id: 'legacy',
        created_at: '2026-10-06T03:04:05Z',
        attempts: 2,
        last_error: 'x: y',
        status: 'failed',
      }),
    ]);
    // Read as UTC wherever the phone is.
    expect(Date.parse(rows[1].created_at as string)).toBe(Date.UTC(2026, 9, 6, 3, 4, 5));
    const version = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version',
    );
    expect(version?.version).toBe(6);
  });

  it('defaults a new row to an ISO UTC instant', async () => {
    const db = await createMigratedTestDb();
    await db.runAsync("INSERT INTO outbox (id, kind, payload_json) VALUES ('d', 'comment', '{}')");
    const row = await db.getFirstAsync<{ created_at: string }>(
      "SELECT created_at FROM outbox WHERE id = 'd'",
    );
    expect(row?.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(Math.abs(Date.parse(row!.created_at) - Date.now())).toBeLessThan(60_000);
  });

  it('keeps the outbox status index', async () => {
    const db = await createMigratedTestDb();
    const rows = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'outbox'",
    );
    expect(rows.map((r) => r.name)).toContain('idx_outbox_status');
  });
});

describe('schema v10 — several named plans per trail (#400)', () => {
  it('keeps a v9 phone’s plan, and then takes a second live plan for the trail', async () => {
    const db = createTestDatabase();
    await migrateDatabase(db as never, 9);
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source, deleted_at)
       VALUES ('only', 'larapinta', '{"kept":true}', '2026-09-20T00:00:00Z', 'server', NULL)`,
    );

    await migrateDatabase(db as never, 10);

    const kept = await db.getFirstAsync<{ document_json: string; source: string }>(
      "SELECT document_json, source FROM plans WHERE id = 'only'",
    );
    expect(kept).toEqual({ document_json: '{"kept":true}', source: 'server' });
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source, deleted_at)
       VALUES ('second', 'larapinta', '{}', '2026-09-21T00:00:00Z', 'local', NULL)`,
    );
    const live = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM plans WHERE trail_id = 'larapinta' AND deleted_at IS NULL ORDER BY id",
    );
    expect(live.map((r) => r.id)).toEqual(['only', 'second']);
  });

  it('records each trail’s live plan as the one it opens on', async () => {
    // Without the row, a plan of another id pulled later (newer, made on the
    // web) would be read as the active one and the phone would switch to it.
    const db = createTestDatabase();
    await migrateDatabase(db as never, 9);
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source, deleted_at)
       VALUES ('mine', 'larapinta', '{}', '2026-09-20T00:00:00Z', 'server', NULL),
              ('gone', 'heysen', '{}', '2026-09-20T00:00:00Z', 'server', '2026-09-21T00:00:00Z')`,
    );

    await migrateDatabase(db as never, 10);

    const rows = await db.getAllAsync<{ trail_id: string; plan_id: string }>(
      'SELECT trail_id, plan_id FROM plan_active ORDER BY trail_id',
    );
    expect(rows).toEqual([{ trail_id: 'larapinta', plan_id: 'mine' }]);
  });

  it('creates plan_active, one row per trail', async () => {
    const db = await createMigratedTestDb();
    await db.runAsync("INSERT INTO plan_active (trail_id, plan_id) VALUES ('larapinta', 'a')");
    await expectDbRejection(() =>
      db.runAsync("INSERT INTO plan_active (trail_id, plan_id) VALUES ('larapinta', 'b')"),
    );
  });
});
