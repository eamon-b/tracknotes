/**
 * A write must be visible to every sync that did not already return it.
 *
 * A feed stamps `syncedAt` before it reads, and the phone sends that stamp back
 * as its next `since`. So a row whose `updated_at` was taken before a slow step
 * (the rate-limit round trip, a photo going to R2) and committed after another
 * phone synced sits below that phone's mark for good. Each test lands another
 * device's sync in the middle of the write, then asks for the delta.
 */
import { SELF, createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { putComment } from '../src/comments';
import type { Env } from '../src/http';
import { uploadCommentPhoto } from '../src/photos';
import { putPlan } from '../src/plans';
import { envWithHook } from './community-fixtures';
import { authHeaders, createComment, createPlan, listPlans, planBody, registerDevice, url, wpId } from './helpers';
import type { BulkSyncResponse, PlansSyncResponse } from '../../../src/lib/comments-api-types';

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The test env with `hook` run once, before its first `DB.batch`: the rate-limit round trip. */
function envWithBatchHook(hook: () => Promise<void>): Env {
  let fired = false;
  const DB = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (!fired) {
            fired = true;
            await hook();
          }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { ...(env as unknown as Env), DB };
}

async function syncComments(since?: string): Promise<BulkSyncResponse> {
  const query = since === undefined ? '' : `?since=${encodeURIComponent(since)}`;
  return (await SELF.fetch(url(`/v1/trails/heysen/comments${query}`))).json();
}

describe('writes another device syncs in the middle of', () => {
  it('delivers a comment whose rate-limit round trip straddled the sync', async () => {
    const author = await registerDevice();
    const id = crypto.randomUUID();
    let mark = '';
    const slow = envWithBatchHook(async () => {
      await pause();
      mark = (await syncComments()).syncedAt;
      await pause();
    });
    const ctx = createExecutionContext();
    const res = await putComment(
      new Request(url(`/v1/comments/${id}`), {
        method: 'PUT',
        headers: authHeaders(author),
        body: JSON.stringify({ trailId: 'heysen', waypointId: wpId('stamp-comment'), waterStatus: 'dry' }),
      }),
      slow,
      ctx,
      id
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(201);
    expect(mark).not.toBe('');
    expect((await syncComments(mark)).comments.map((c) => c.id)).toContain(id);
  });

  it('delivers a photo whose upload straddled the sync', async () => {
    const author = await registerDevice();
    const { id } = await createComment(author, { waypointId: wpId('stamp-photo') });
    let mark = '';
    const slow = envWithHook('put', async () => {
      await pause();
      mark = (await syncComments()).syncedAt;
      await pause();
    });
    const ctx = createExecutionContext();
    const res = await uploadCommentPhoto(
      new Request(url(`/v1/comments/${id}/photos`), {
        method: 'POST',
        headers: { ...authHeaders(author), 'Content-Type': 'image/jpeg' },
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]),
      }),
      slow,
      ctx,
      id
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(201);
    expect(mark).not.toBe('');
    const row = (await syncComments(mark)).comments.find((c) => c.id === id);
    expect(row && 'photoUrls' in row ? row.photoUrls : undefined).toHaveLength(1);
  });

  it.each(['a new plan', 'an edit'])(
    'delivers %s saved across the sync, row and document stamped alike',
    async (kind) => {
      const phone = await registerDevice();
      const id = kind === 'an edit' ? (await createPlan(phone)).id : crypto.randomUUID();
      let mark = '';
      const slow = envWithBatchHook(async () => {
        await pause();
        mark = ((await (await listPlans(phone)).json()) as PlansSyncResponse).syncedAt;
        await pause();
      });
      const ctx = createExecutionContext();
      const res = await putPlan(
        new Request(url(`/v1/plans/${id}`), {
          method: 'PUT',
          headers: authHeaders(phone),
          body: JSON.stringify(planBody(id, { name: 'Edited on the phone' })),
        }),
        slow,
        ctx,
        id
      );
      await waitOnExecutionContext(ctx);
      expect(res.ok).toBe(true);
      expect(mark).not.toBe('');
      const delta = (await (await listPlans(phone, `?since=${encodeURIComponent(mark)}`)).json()) as PlansSyncResponse;
      const entry = delta.plans.find((p) => p.id === id);
      expect(entry).toMatchObject({ document: { name: 'Edited on the phone' } });
      if (entry && 'document' in entry) expect(entry.document.updatedAt).toBe(entry.updatedAt);
    }
  );
});
