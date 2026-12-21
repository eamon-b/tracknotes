import type { SQLiteDatabase } from 'expo-sqlite';
import { withTransaction } from './transaction';

const SCHEMA_VERSION = 11;

// Fresh v1 schema for Tracknotes. Waypoints and track geometry stay OUT of
// SQLite — bundled trails ship as JSON assets, and user-imported trails are
// written as JSON files on disk (`{documentDir}/trails/{id}.json`) with only a
// lightweight registry row in `imported_trails` (v4). SQLite therefore holds
// per-guide state, the imported-trail registry, the comment cache, plan
// documents (v5), and the offline outbox — never track geometry.
const MIGRATIONS: Record<number, string> = {
  1: `
    CREATE TABLE IF NOT EXISTS guides (
      id TEXT PRIMARY KEY NOT NULL,
      data_version TEXT,
      direction TEXT NOT NULL DEFAULT 'default',
      tiles_downloaded INTEGER NOT NULL DEFAULT 0,
      comments_synced_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS favorites (
      trail_id TEXT NOT NULL,
      waypoint_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (trail_id, waypoint_id)
    );

    -- Local mirror of server comments plus optimistic local rows.
    -- id is the server/client-minted UUID; rows composed offline carry
    -- source='local' until the outbox drain replaces them with the
    -- server-confirmed row.
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY NOT NULL,
      trail_id TEXT NOT NULL,
      waypoint_id TEXT NOT NULL,
      author_id TEXT,
      author_name TEXT,
      body TEXT,
      water_status TEXT CHECK (water_status IN ('flowing', 'low', 'dry')),
      observed_at TEXT,
      created_at TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'server' CHECK (source IN ('server', 'local')),
      photo_urls_json TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_comments_wp
      ON comments(waypoint_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_trail ON comments(trail_id);

    CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL DEFAULT 'comment',
      trail_id TEXT,
      waypoint_id TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'failed'))
    );

    CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status, created_at);

    CREATE TABLE IF NOT EXISTS sync_state (
      trail_id TEXT PRIMARY KEY NOT NULL,
      comments_cursor TEXT,
      last_synced_at TEXT
    );

    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER NOT NULL
    );

    INSERT INTO schema_version (version) VALUES (1);
  `,

  // Migration 2: custom routes (Phase 7). A route is a name plus
  // an ordered list of tapped points over the bundled trail. Route stats
  // (total_km / ascent_m / descent_m) are DENORMALIZED onto the route row at
  // save time so listing a route never re-resolves geometry against the trail
  // JSON. `route_points` stores the ordered vertices: a 'snap' point sits on
  // the trail (carrying its trail `km`, the active-direction cumulative
  // distance at save time); a 'sketch' point is an off-trail tap (km NULL).
  // Legs derive from consecutive points — snap→snap follows the track, any leg
  // touching a sketch point is a straight line.
  //
  // Waypoints are referenced only implicitly (a snap point is just a trail
  // position), so there is no waypoint FK to break on data-version bumps. The
  // trail geometry is not stable, though: a data update that redraws the track
  // moves the km under a snap point, so its km is re-derived from its lat/lon
  // when the track changes (migration 8, `routes-store`). Trail *content*
  // never lives in SQLite (bundled trails are a Metro require() map; imported
  // ones are JSON files on disk, registered in `imported_trails` at v4), so
  // `trail_id` is a plain scoping column with no FK to point at, exactly like
  // `favorites`.
  2: `
    CREATE TABLE IF NOT EXISTS routes (
      id TEXT PRIMARY KEY NOT NULL,
      trail_id TEXT NOT NULL,
      name TEXT NOT NULL,
      total_km REAL NOT NULL DEFAULT 0,
      ascent_m REAL NOT NULL DEFAULT 0,
      descent_m REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_routes_trail
      ON routes(trail_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS route_points (
      route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('snap', 'sketch')),
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      km REAL,
      PRIMARY KEY (route_id, seq)
    );

    UPDATE schema_version SET version = 2;
  `,

  // Migration 3: curated waypoint descriptions, synced from the comments API
  // (`GET /v1/trails/:trailId/descriptions?since=`). The bundled trail JSON
  // carries almost no descriptions, so the server is the authority for this
  // copy — but it must survive offline, hence a local mirror rather than a
  // fetch-on-open. An empty `description` is the server's "cleared" tombstone;
  // rows are stored verbatim and filtered on read (see `waypoint-meta-repo`).
  //
  // `sync_state.meta_synced_at` is the description high-water mark, kept
  // separate from `last_synced_at` (comments) so one channel failing never
  // rewinds or skips the other.
  3: `
    CREATE TABLE IF NOT EXISTS waypoint_meta (
      trail_id TEXT NOT NULL,
      waypoint_id TEXT NOT NULL,
      description TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (trail_id, waypoint_id)
    );

    ALTER TABLE sync_state ADD COLUMN meta_synced_at TEXT;

    UPDATE schema_version SET version = 3;
  `,

  // Migration 4: registry for user-imported GPX trails.
  //
  // Why a FRESH table rather than extending `guides`: `guides` has been dead
  // code since v1 (created, written by nothing) but it still exists in every
  // shipped database, and its columns describe per-guide *state* for a trail
  // that already exists (direction, tiles_downloaded, comments_synced_at) —
  // orthogonal to "this trail exists at all". Bolting identity columns onto it
  // would mean either NULLable name/length columns that are meaningless for
  // the bundled trails it was designed for, or a `source` discriminator that
  // makes every future read of either concern filter on it. A dedicated table
  // keeps `guides` free for its original purpose (or for eventual deletion)
  // and lets the registry carry NOT NULL identity columns.
  //
  // The table is a VIEW over the real artifact: the trail JSON on disk at
  // `{documentDir}/trails/{id}.json` (see `services/imported-trail-store.ts`).
  // Disk is truth — exactly the tiles pattern. A row without its file is a
  // torn import, not a usable trail.
  //
  // No foreign keys anywhere: production never enables `PRAGMA foreign_keys`,
  // and `favorites` / `routes` / `sync_state` / `comments` / `outbox` all treat
  // `trail_id` as a plain scoping column (bundled trail ids have no row here at
  // all). Deleting an imported trail therefore cascades MANUALLY — see
  // `imported-trails-repo.deleteImportedTrail`.
  4: `
    CREATE TABLE IF NOT EXISTS imported_trails (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      short_name TEXT NOT NULL,
      length_km REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'imported',
      has_elevation INTEGER NOT NULL DEFAULT 1,
      point_count INTEGER,
      waypoint_count INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    UPDATE schema_version SET version = 4;
  `,

  // Migration 5: the day planner's plan documents (plans/day-planner.md).
  //
  // One plan per trail per user, stored as the WHOLE `PlanDocument` JSON rather
  // than a stops table. The document is the wire shape (`PUT /v1/plans/:id`),
  // the web `localStorage` value and the share payload all at once, so shredding
  // it into columns here would mean a lossy re-assembly on every sync and a
  // migration on every future document field. It is size-capped at 64 KB by the
  // shared editor, which is what makes a JSON column safe.
  //
  // `source` mirrors `comments`: 'local' is an edit this device made that the
  // outbox has not yet confirmed, 'server' a copy that came back from the API.
  // `deleted_at` is the tombstone a delete syncs as; the unique index is
  // therefore PARTIAL — one LIVE plan per trail, while any number of tombstoned
  // rows may linger for the same trail until they drain. (v10 drops it: a
  // trail may hold several named plans.)
  //
  // `sync_state.plans_synced_at` is the plans high-water mark, kept as another
  // per-channel column beside `last_synced_at` (comments) and `meta_synced_at`
  // (descriptions). Plans are user-scoped rather than trail-scoped, so the row
  // that carries it is the `trail_id = '__plans__'` sentinel (written by the
  // sync phase) — the precedent of one column per channel is worth more than a
  // table of its own for a single timestamp.
  5: `
    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY NOT NULL,
      trail_id TEXT NOT NULL,
      document_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('local', 'server')),
      deleted_at TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_plans_trail_live
      ON plans(trail_id) WHERE deleted_at IS NULL;

    ALTER TABLE sync_state ADD COLUMN plans_synced_at TEXT;

    UPDATE schema_version SET version = 5;
  `,

  // Migration 6: outbox timestamps are ISO-8601 UTC, always.
  //
  // `outbox.created_at` is the base of the retry backoff (`isDrainable` in
  // `sync/comment-sync`), which reads it with `Date.parse`. The v1 default,
  // `datetime('now')`, writes `YYYY-MM-DD HH:MM:SS` — UTC, but with no zone and
  // a space, which JS engines parse as LOCAL time. West of UTC a row written
  // with the default sat hours in the "future" and was not drainable (a
  // comment delete held back 6-7 h in the Americas); east of UTC its backoff
  // was skipped; and the two formats mixed in one `ORDER BY created_at` broke
  // FIFO, since ' ' sorts before 'T'. Every enqueue now passes an explicit
  // stamp; this changes the default to the same shape anyway and rewrites the
  // rows already queued.
  //
  // SQLite cannot change a column default in place, so the table is rebuilt.
  // Only the zone-less shape is rewritten — rows that are already ISO are copied
  // verbatim.
  6: `
    CREATE TABLE outbox_v6 (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL DEFAULT 'comment',
      trail_id TEXT,
      waypoint_id TEXT,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'failed'))
    );

    INSERT INTO outbox_v6
      (id, kind, trail_id, waypoint_id, payload_json, created_at, attempts, last_error, status)
    SELECT
      id, kind, trail_id, waypoint_id, payload_json,
      CASE
        WHEN created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]*'
          THEN replace(created_at, ' ', 'T') || 'Z'
        ELSE created_at
      END,
      attempts, last_error, status
    FROM outbox;

    DROP TABLE outbox;
    ALTER TABLE outbox_v6 RENAME TO outbox;
    CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status, created_at);

    UPDATE schema_version SET version = 6;
  `,

  // Migration 7: hiker-added waypoints (`@lib/user-waypoints`).
  //
  // One table for both kinds. A `private` row is the only copy there is and
  // never leaves the phone. A `shared` row is also on the server: `source` says
  // whether it is this device's write still queued in the outbox ('local') or
  // the server's copy ('server'), exactly as for comments, so a pull never
  // overwrites an edit that has not been sent. `mine` marks the rows this
  // account made (the only ones it may edit or delete); `author_name` is the
  // sharer's display name. A server tombstone deletes the row outright: unlike
  // a plan, nothing local has to outlive it.
  //
  // `sync_state.waypoints_synced_at` is the shared-waypoint high-water mark, one
  // more per-channel column beside comments, descriptions and plans.
  7: `
    CREATE TABLE IF NOT EXISTS user_waypoints (
      id TEXT PRIMARY KEY NOT NULL,
      trail_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL CHECK (visibility IN ('private', 'shared')),
      mine INTEGER NOT NULL DEFAULT 1,
      author_name TEXT,
      source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local', 'server')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_user_waypoints_trail ON user_waypoints(trail_id);

    ALTER TABLE sync_state ADD COLUMN waypoints_synced_at TEXT;

    UPDATE schema_version SET version = 7;
  `,

  // Migration 8: what track a custom route's snap km were taken from.
  //
  // `track_key` is `routeTrackKey` of the track the route was last snapped to;
  // when the guide opens on a different track the route's points are snapped
  // again from their lat/lon and its stats recomputed. NULL (every route saved
  // before this) is "unknown", so each is snapped once. `off_trail_points`
  // counts the snap points a re-snap found the trail no longer passes (they
  // became sketch points), so the Routes screen can tell the hiker.
  8: `
    ALTER TABLE routes ADD COLUMN track_key TEXT;
    ALTER TABLE routes ADD COLUMN off_trail_points INTEGER NOT NULL DEFAULT 0;

    UPDATE schema_version SET version = 8;
  `,

  // Migration 9: breadcrumb tracks (`features/breadcrumb/`).
  //
  // Where the hiker has walked, recorded on this phone only: nothing here is
  // ever synced, and no outbox row is written for it. A track is a header row
  // plus its ordered points (thinned by distance before they are written).
  // `trail_id` is the guide it was recorded on, a plain scoping column as
  // everywhere else (no FKs in production). `ended_at` NULL is a recording
  // still in progress, or one the app was closed during: the next launch
  // closes it at its last point. `point_count` and `distance_m` are kept on
  // the header so the list never reads the points.
  9: `
    CREATE TABLE IF NOT EXISTS breadcrumb_tracks (
      id TEXT PRIMARY KEY NOT NULL,
      trail_id TEXT,
      trail_name TEXT,
      name TEXT NOT NULL,
      trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'off-trail', 'off-track-section')),
      started_at TEXT NOT NULL,
      ended_at TEXT,
      point_count INTEGER NOT NULL DEFAULT 0,
      distance_m REAL NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_breadcrumb_tracks_started
      ON breadcrumb_tracks(started_at DESC);

    CREATE TABLE IF NOT EXISTS breadcrumb_points (
      track_id TEXT NOT NULL REFERENCES breadcrumb_tracks(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      ele REAL,
      accuracy REAL,
      time_ms INTEGER NOT NULL,
      PRIMARY KEY (track_id, seq)
    );

    UPDATE schema_version SET version = 9;
  `,

  // Migration 10: several named plans per trail (#400).
  //
  // The partial unique index from v5 allowed one live plan per trail; it goes,
  // and a plain index on the same column keeps the per-trail reads quick. Every
  // plan already has its own id and its own row, so nothing is rewritten: the
  // one plan a phone held for a trail is simply the first of its plans.
  //
  // `plan_active` is which of a trail's plans this phone is working on — a
  // per-device choice, never synced (the browser keeps its own). It is filled
  // here with each trail's one live plan, so a plan of another id that a pull
  // brings in later (newer, made on the web) is stored beside it and never
  // read as the active one. A trail with no row, or a row naming a plan that
  // is gone, reads as its most recently changed live plan, which is then
  // recorded (`plans-repo` `getByTrail`).
  10: `
    DROP INDEX IF EXISTS idx_plans_trail_live;
    CREATE INDEX IF NOT EXISTS idx_plans_trail ON plans(trail_id, deleted_at);

    CREATE TABLE IF NOT EXISTS plan_active (
      trail_id TEXT PRIMARY KEY NOT NULL,
      plan_id TEXT NOT NULL
    );

    INSERT OR IGNORE INTO plan_active (trail_id, plan_id)
      SELECT trail_id, id FROM plans WHERE deleted_at IS NULL;

    UPDATE schema_version SET version = 10;
  `,

  // Migration 11: what a custom route is, and how it gets from point to point.
  //
  // `category` is the hiker's label ('custom' with their own word in
  // `custom_category`); NULL is a route saved before there was one. No CHECK, so
  // another category later needs no table rebuild.
  //
  // Until now a leg was derived from its two points: both on the trail meant
  // along it, anything else a straight line. The builder's modes make that a
  // choice, so each point records how the route arrives: `leg_mode` 'trail',
  // 'path' or 'straight' (NULL on a route's first point, and on every point
  // saved before this, which keeps the old rule). A 'path' leg follows
  // OpenStreetMap paths found from the map tiles when it was drawn, and those
  // tiles may be gone or changed later, so its length (`leg_km`) and line
  // (`leg_path`, a JSON array of [lon, lat]) are stored.
  11: `
    ALTER TABLE routes ADD COLUMN category TEXT;
    ALTER TABLE routes ADD COLUMN custom_category TEXT;

    ALTER TABLE route_points ADD COLUMN leg_mode TEXT;
    ALTER TABLE route_points ADD COLUMN leg_km REAL;
    ALTER TABLE route_points ADD COLUMN leg_path TEXT;

    UPDATE schema_version SET version = 11;
  `,
};

export async function migrateDatabase(
  db: SQLiteDatabase,
  targetVersion: number = SCHEMA_VERSION,
): Promise<void> {
  const versionRow = await db
    .getFirstAsync<{ version: number }>('SELECT version FROM schema_version')
    .catch(() => null);

  const currentVersion = versionRow?.version ?? 0;

  if (currentVersion >= targetVersion) {
    return;
  }

  for (let v = currentVersion + 1; v <= targetVersion; v++) {
    const migration = MIGRATIONS[v];
    if (!migration) {
      throw new Error(`Missing migration for version ${v}`);
    }
    // Through the shared write path like every other transaction: the
    // connection is opened and migrated before anything else holds it today,
    // but a bare BEGIN here is one refactor away from nesting.
    await withTransaction(db, (tx) => tx.execAsync(migration));
  }
}

export { SCHEMA_VERSION };
