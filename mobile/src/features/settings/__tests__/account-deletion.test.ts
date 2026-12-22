/**
 * Local purge after account deletion.
 *
 * The blast radius is the point of these tests: the user's own comments, the
 * plans they synced and the whole outbox go, and everything else — other
 * hikers' cached comments, favourites, saved routes, and an imported guide's
 * own plan — has to survive, because the Settings copy promises exactly that.
 */

import { createMigratedTestDb } from '../../../db/__tests__/test-helpers';
import type { TestDatabase } from '../../../db/__tests__/sqlite-test-adapter';
import type { SqlDatabase } from '../../../db/sql-database';
import { purgeLocalAccountData } from '../account-deletion';
import { deleteCommentExportFile } from '../comment-export-file';
import { useCommentDraftsStore } from '../../comments/comment-drafts-store';
import { deleteKeptPhotos } from '../../comments/photo-files';
import { deletePlanExportFile } from '../../plan/plan-export-file';
import { deleteHandoffFiles } from '../../watch-export/handoff-file';

jest.mock('../comment-export-file', () => ({ deleteCommentExportFile: jest.fn() }));
jest.mock('../../plan/plan-export-file', () => ({ deletePlanExportFile: jest.fn() }));
jest.mock('../../watch-export/handoff-file', () => ({ deleteHandoffFiles: jest.fn() }));
jest.mock('../../comments/photo-files', () => ({ deleteKeptPhotos: jest.fn() }));

const mockDeleteCommentExport = deleteCommentExportFile as jest.Mock;
const mockDeletePlanExport = deletePlanExportFile as jest.Mock;
const mockDeleteWatchExport = deleteHandoffFiles as jest.Mock;

const ME = 'user-me';
const OTHER = 'user-other';

let db: TestDatabase;

async function insertComment(id: string, authorId: string | null, source = 'server') {
  await db.runAsync(
    `INSERT INTO comments (id, trail_id, waypoint_id, author_id, author_name, body, created_at, source)
     VALUES (?, 'larapinta', 'wp-1', ?, 'Someone', 'hi', '2026-08-19T00:00:00Z', ?)`,
    [id, authorId, source],
  );
}

async function insertOutboxItem(id: string, kind = 'comment') {
  await db.runAsync(
    `INSERT INTO outbox (id, kind, trail_id, waypoint_id, payload_json)
     VALUES (?, ?, 'larapinta', 'wp-1', '{}')`,
    [id, kind],
  );
}

async function ids(table: string): Promise<string[]> {
  const rows = await db.getAllAsync<{ id: string }>(`SELECT id FROM ${table} ORDER BY id`);
  return rows.map((r) => r.id);
}

beforeEach(async () => {
  db = await createMigratedTestDb();
  mockDeleteCommentExport.mockReset();
  mockDeletePlanExport.mockReset();
  mockDeleteWatchExport.mockReset();
  (deleteKeptPhotos as jest.Mock).mockReset();
});

afterEach(async () => {
  await db.closeAsync();
});

describe('purgeLocalAccountData', () => {
  it('removes the cached comment, plan and watch export files', async () => {
    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(mockDeleteCommentExport).toHaveBeenCalledTimes(1);
    expect(mockDeletePlanExport).toHaveBeenCalledTimes(1);
    expect(mockDeleteWatchExport).toHaveBeenCalledTimes(1);
  });

  it('drops unposted comment drafts and the photos waiting to upload', async () => {
    useCommentDraftsStore.getState().update('larapinta/wp-1', { text: 'Not posted yet' });
    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);
    expect(useCommentDraftsStore.getState().drafts).toEqual({});
    expect(deleteKeptPhotos).toHaveBeenCalledTimes(1);
  });

  it('finishes the purge when removing an export file fails', async () => {
    mockDeleteCommentExport.mockImplementation(() => {
      throw new Error('EACCES');
    });
    await insertComment('c-mine', ME);
    await insertOutboxItem('o-1');

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(mockDeletePlanExport).toHaveBeenCalledTimes(1);
    expect(await ids('comments')).toEqual([]);
    expect(await ids('outbox')).toEqual([]);
  });

  it('finishes the purge when removing the plan export file fails', async () => {
    mockDeletePlanExport.mockImplementation(() => {
      throw new Error('EACCES');
    });
    await insertComment('c-mine', ME);
    await insertOutboxItem('o-1');

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(mockDeleteCommentExport).toHaveBeenCalledTimes(1);
    expect(await ids('comments')).toEqual([]);
    expect(await ids('outbox')).toEqual([]);
  });

  it('deletes the user’s own comments, server-mirrored and optimistic alike', async () => {
    await insertComment('c-mine-server', ME);
    await insertComment('c-mine-local', ME, 'local');

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(await ids('comments')).toEqual([]);
  });

  it('keeps other users’ cached comments — public content, unrelated identity', async () => {
    await insertComment('c-mine', ME);
    await insertComment('c-theirs', OTHER);
    // A synced row whose author is unknown to us (the public feed carries only a
    // display name) must not be swept up by a NULL author_id.
    await insertComment('c-anon', null);

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(await ids('comments')).toEqual(['c-anon', 'c-theirs']);
  });

  it('empties the outbox — every row was queued under the now-dead token', async () => {
    await insertOutboxItem('o-1');
    await insertOutboxItem('o-2', 'photo');
    await insertOutboxItem('o-3', 'comment-delete');

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(await ids('outbox')).toEqual([]);
  });

  it('takes the account’s day plans and their sync mark with it', async () => {
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source)
       VALUES ('p-1', 'larapinta', '{}', '2026-09-01T00:00:00Z', 'local')`,
    );
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source, deleted_at)
       VALUES ('p-2', 'aawt', '{}', '2026-09-01T00:00:00Z', 'server', '2026-09-02T00:00:00Z')`,
    );
    await db.runAsync(
      `INSERT INTO sync_state (trail_id, plans_synced_at) VALUES ('__plans__', 'T1')`,
    );

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    // Tombstones go too: there is no account left to sync them to.
    expect(await ids('plans')).toEqual([]);
    expect(
      await db.getAllAsync("SELECT * FROM sync_state WHERE trail_id = '__plans__'"),
    ).toHaveLength(0);
  });

  it('keeps an imported guide’s plan — it was never on the server', async () => {
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source)
       VALUES ('p-bundled', 'larapinta', '{}', '2026-09-01T00:00:00Z', 'local')`,
    );
    await db.runAsync(
      `INSERT INTO plans (id, trail_id, document_json, updated_at, source)
       VALUES ('p-imported', 'u_abc123', '{}', '2026-09-01T00:00:00Z', 'local')`,
    );

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    // The import is device-local content, like its favourites and its GPX —
    // the account being deleted has no claim on it.
    expect(await ids('plans')).toEqual(['p-imported']);
  });

  it('leaves another trail’s comment cursor alone while clearing the plans mark', async () => {
    await db.runAsync(
      `INSERT INTO sync_state (trail_id, last_synced_at) VALUES ('larapinta', 'T9')`,
    );
    await db.runAsync(
      `INSERT INTO sync_state (trail_id, plans_synced_at) VALUES ('__plans__', 'T1')`,
    );

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    const rows = await db.getAllAsync<{ trail_id: string }>('SELECT trail_id FROM sync_state');
    expect(rows.map((r) => r.trail_id)).toEqual(['larapinta']);
  });

  it('leaves device-local content that was never on the server', async () => {
    await db.runAsync(`INSERT INTO favorites (trail_id, waypoint_id) VALUES ('larapinta', 'wp-1')`);
    await db.runAsync(
      `INSERT INTO routes (id, trail_id, name) VALUES ('r-1', 'larapinta', 'Day 1 loop')`,
    );

    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(await db.getAllAsync('SELECT * FROM favorites')).toHaveLength(1);
    expect(await ids('routes')).toEqual(['r-1']);
  });

  it('re-keys the account’s waypoints as private, and leaves imports and other hikers’ alone', async () => {
    const insert = (id: string, trailId: string, visibility: string, mine: number) =>
      db.runAsync(
        `INSERT INTO user_waypoints (id, trail_id, name, type, lat, lon, visibility, mine, author_name, source, created_at, updated_at)
         VALUES (?, ?, 'Spring', 'water', -23.7, 133.8, ?, ?, 'Someone', 'server', 'T', 'T')`,
        [id, trailId, visibility, mine],
      );
    await insert('hw_mine_shared', 'larapinta', 'shared', 1);
    // Private now, but it may have been shared once: the server may hold its id.
    await insert('hw_mine_private', 'heysen', 'private', 1);
    await insert('hw_mine_import', 'u_abc123', 'private', 1);
    await insert('hw_theirs', 'heysen', 'shared', 0);
    await db.runAsync(
      `INSERT INTO favorites (trail_id, waypoint_id) VALUES ('larapinta', 'hw_mine_shared')`,
    );

    const trails = await purgeLocalAccountData(db as unknown as SqlDatabase, ME);

    expect(trails.sort()).toEqual(['heysen', 'larapinta']);
    const rows = await db.getAllAsync<{
      id: string;
      trail_id: string;
      visibility: string;
      author_name: string | null;
    }>('SELECT id, trail_id, visibility, author_name FROM user_waypoints ORDER BY trail_id, mine');
    const ids = rows.map((r) => r.id);
    expect(ids).toContain('hw_mine_import');
    expect(ids).toContain('hw_theirs');
    expect(ids).not.toContain('hw_mine_shared');
    expect(ids).not.toContain('hw_mine_private');
    const larapinta = rows.find((r) => r.trail_id === 'larapinta')!;
    expect(larapinta.id).toMatch(/^hw_[0-9a-f-]{36}$/);
    expect(larapinta).toMatchObject({ visibility: 'private', author_name: null });
    expect(rows.find((r) => r.id === 'hw_theirs')).toMatchObject({ visibility: 'shared' });
    const favs = await db.getAllAsync<{ waypoint_id: string }>('SELECT waypoint_id FROM favorites');
    expect(favs).toEqual([{ waypoint_id: larapinta.id }]);
  });

  it('is a no-op on a device with nothing cached', async () => {
    await purgeLocalAccountData(db as unknown as SqlDatabase, ME);
    expect(await ids('comments')).toEqual([]);
    expect(await ids('outbox')).toEqual([]);
  });
});
