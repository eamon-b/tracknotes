/**
 * Local half of account deletion.
 *
 * `DELETE /v1/me` removes the account server-side, but this device is still
 * holding a cache of what that account said: its own comments (mirrored rows
 * plus optimistic `source='local'` ones) and an outbox of work queued under the
 * now-dead token. The server's tombstones would eventually clear the mirrored
 * rows, except the account is gone, so this device will never sync as that user
 * again — nothing is coming to clean up after us. Hence an explicit purge.
 *
 * Scope is deliberately narrow: only the user's OWN account data goes — the
 * comments they authored and the day plans they synced. Favorites, saved routes
 * and downloaded tiles are device-local content that was never on the server,
 * and the copy in Settings promises they stay.
 *
 * The last comment export and plan export go too: each is a cache file holding
 * a copy of the account's comments or of a plan, written for the share sheet
 * and otherwise left until the next export or until the OS clears the cache.
 *
 * Other users' cached comments are kept — they are public content, unrelated to
 * this identity, and re-fetching them offline is impossible.
 */

import { userWaypointId } from '@lib/user-waypoints';
import { uuidv4 } from '../../api/uuid';
import type { SqlDatabase } from '../../db/sql-database';
import * as plansRepo from '../../db/plans-repo';
import * as userWaypointsRepo from '../../db/user-waypoints-repo';
import { isServerKnown } from '../../services/server-trails';
import { PLANS_SYNC_KEY } from '../../sync/comment-sync';
import { useCommentDraftsStore } from '../comments/comment-drafts-store';
import { deleteKeptPhotos } from '../comments/photo-files';
import { deletePlanExportFile } from '../plan/plan-export-file';
import { deleteHandoffFiles } from '../watch-export/handoff-file';
import { deleteCommentExportFile } from './comment-export-file';

/**
 * Drop this device's authored comments, its day plans, and its entire outbox.
 *
 * Every outbox row is by definition the local user's pending work (a comment
 * post, a photo upload, a delete, a plan write), all of it authenticated with
 * the token the server just invalidated, so clearing the table wholesale is
 * correct — draining it afterwards could only produce 401s.
 *
 * Plans go with the account rather than staying as device-local content: they
 * are private, server-backed documents the server has just soft-deleted, and a
 * plan left behind would be re-uploaded under whatever identity this device
 * registers next. The `__plans__` high-water mark goes with them, so a fresh
 * account's first pull is a full snapshot rather than a delta since the deleted
 * account's last sync.
 *
 * An IMPORTED guide's plan is the exception, hence the `isServerKnown` gate: it
 * was never on the server and belongs to the import, not to the identity, so
 * deleting the account must not take it — the same boundary that keeps it out
 * of the outbox in the first place.
 *
 * The account's hiker waypoints stay on the phone, as private ones under new
 * ids (`rekeyOwnAsPrivate`): the server has tombstoned the shared ones and
 * holds their ids for the deleted account, but each may be the only record of
 * a place the hiker marked. Returns the trails whose hiker waypoints changed,
 * for the caller to announce.
 *
 * Unposted comment drafts go too: they are what the account was about to say.
 *
 * The export files and the unsent photos are removed first and best-effort: the server account is
 * already gone, so a file-system error must not stop the rest of the purge.
 */
export async function purgeLocalAccountData(db: SqlDatabase, userId: string): Promise<string[]> {
  removeExportFiles();
  useCommentDraftsStore.getState().clearAll();
  await db.runAsync('DELETE FROM comments WHERE author_id = ?', [userId]);
  await plansRepo.purgeSynced(db, isServerKnown);
  await db.runAsync('DELETE FROM sync_state WHERE trail_id = ?', [PLANS_SYNC_KEY]);
  await db.runAsync('DELETE FROM outbox');
  return userWaypointsRepo.rekeyOwnAsPrivate(db, () => userWaypointId(uuidv4()), isServerKnown);
}

/** Delete the cached export files and the photos waiting to upload, each independently. */
function removeExportFiles(): void {
  for (const remove of [
    deleteCommentExportFile,
    deletePlanExportFile,
    deleteHandoffFiles,
    deleteKeptPhotos,
  ]) {
    try {
      remove();
    } catch {
      // Best-effort: the OS may still clear the cache folder later.
    }
  }
}
