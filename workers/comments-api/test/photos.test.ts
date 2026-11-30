import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { authHeaders, banUser, createComment, registerDevice, uploadPhoto, url, wpId } from './helpers';
import { RATE_BUCKETS } from '../src/rate-limit';
import { clearTrailCache } from '../src/trails';
import { submitBody, submitRoute } from './community-fixtures';
import type { Device } from './helpers';
import type { CommunityRouteDetail } from '../../../src/lib/community-types';
import type { ProcessedTrail } from '../../../src/lib/trail-types';
import type { BulkSyncResponse, FeedResponse, UploadCommentPhotoResponse } from '../../../src/lib/comments-api-types';

/** A few bytes standing in for a real image — content is never inspected. */
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x0a, 0x0b, 0x0c]);

/**
 * Distinct jpeg-ish payloads. Uploads are deduped by content hash, so tests that
 * want N *separate* photos must send N different byte strings.
 */
function distinctJpeg(n: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n, n + 1, n + 2]);
}

/** A uuid, as each upload's object key carries one. */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Matches the public URL of a photo on `commentId` with extension `ext`. */
function photoUrlPattern(commentId: string, ext: 'jpg' | 'webp'): RegExp {
  return new RegExp(`^https://photos\\.test/comments/${commentId}/${UUID}\\.${ext}$`);
}

/** The R2 key behind a public photo URL. */
function keyOf(photoUrl: string): string {
  return photoUrl.replace('https://photos.test/', '');
}

/** Read a comment row's photo_urls_json + updated_at straight from D1. */
async function readRow(id: string): Promise<{ photo_urls_json: string | null; updated_at: string }> {
  const row = await env.DB.prepare(`SELECT photo_urls_json, updated_at FROM comments WHERE id = ?`)
    .bind(id)
    .first<{ photo_urls_json: string | null; updated_at: string }>();
  if (!row) throw new Error(`no row ${id}`);
  return row;
}

/** Read a comment row's photo hash array straight from D1. */
async function readHashes(id: string): Promise<string[]> {
  const row = await env.DB.prepare(`SELECT photo_hashes_json FROM comments WHERE id = ?`)
    .bind(id)
    .first<{ photo_hashes_json: string | null }>();
  return row?.photo_hashes_json === null || row?.photo_hashes_json === undefined
    ? []
    : (JSON.parse(row.photo_hashes_json) as string[]);
}

describe('POST /v1/comments/:id/photos — happy path', () => {
  it('uploads a jpeg then a webp, storing bytes in R2 and returning public URLs', async () => {
    const device = await registerDevice();
    const { id, res } = await createComment(device, { waypointId: wpId('photo-happy-wp') });
    const created = (await res.json()) as { createdAt: string; updatedAt?: string };

    // First photo — jpeg → .jpg under a per-upload uuid
    const up1 = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(up1.status).toBe(201);
    const body1 = (await up1.json()) as UploadCommentPhotoResponse;
    expect(body1.photoUrl).toMatch(photoUrlPattern(id, 'jpg'));
    expect(body1.photoUrls).toEqual([body1.photoUrl]);

    // Bytes actually landed in R2 with the right content type.
    const obj = await env.PHOTOS.get(keyOf(body1.photoUrl));
    expect(obj).not.toBeNull();
    const stored = new Uint8Array(await obj!.arrayBuffer());
    expect(Array.from(stored)).toEqual(Array.from(JPEG_BYTES));
    expect(obj!.httpMetadata?.contentType).toBe('image/jpeg');

    // updated_at bumped past createdAt so delta sync picks it up.
    const rowAfter1 = await readRow(id);
    expect(Date.parse(rowAfter1.updated_at)).toBeGreaterThan(Date.parse(created.createdAt));

    // Second photo — webp → .webp, appended after the first
    const up2 = await uploadPhoto(device, id, WEBP_BYTES, 'image/webp');
    expect(up2.status).toBe(201);
    const body2 = (await up2.json()) as UploadCommentPhotoResponse;
    expect(body2.photoUrl).toMatch(photoUrlPattern(id, 'webp'));
    expect(body2.photoUrls).toEqual([body1.photoUrl, body2.photoUrl]);

    // Appears in the per-waypoint feed with photoUrls populated.
    const feed = (await (
      await SELF.fetch(url(`/v1/trails/heysen/waypoints/${wpId('photo-happy-wp')}/comments`))
    ).json()) as FeedResponse;
    const feedRow = feed.comments.find((c) => c.id === id);
    expect(feedRow?.photoUrls).toEqual(body2.photoUrls);

    // Appears in the trail-wide delta since creation, also with photoUrls.
    // Use createdAt - 1ms as the watermark so the row is included even if the
    // upload's updated_at lands in the same millisecond as createdAt.
    const since = new Date(Date.parse(created.createdAt) - 1).toISOString();
    const delta = (await (
      await SELF.fetch(url(`/v1/trails/heysen/comments?since=${encodeURIComponent(since)}`))
    ).json()) as BulkSyncResponse;
    const deltaRow = delta.comments.find((c) => c.id === id);
    expect(deltaRow && 'photoUrls' in deltaRow ? deltaRow.photoUrls : undefined).toEqual(body2.photoUrls);
  });

  it('omits photoUrls for comments without photos', async () => {
    const device = await registerDevice();
    await createComment(device, { waypointId: wpId('photo-none-wp'), text: 'no pics' });
    const feed = (await (
      await SELF.fetch(url(`/v1/trails/heysen/waypoints/${wpId('photo-none-wp')}/comments`))
    ).json()) as FeedResponse;
    expect(feed.comments[0].photoUrls).toBeUndefined();
  });
});

describe('POST /v1/comments/:id/photos — authorization & existence', () => {
  it('401 without a token', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-auth-wp') });
    const res = await SELF.fetch(url(`/v1/comments/${id}/photos`), {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: JPEG_BYTES,
    });
    expect(res.status).toBe(401);
  });

  it('403 when a non-owner tries to attach a photo', async () => {
    const owner = await registerDevice('Owner');
    const stranger = await registerDevice('Stranger');
    const { id } = await createComment(owner, { waypointId: wpId('photo-owner-wp') });
    const res = await uploadPhoto(stranger, id, JPEG_BYTES);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('forbidden');
  });

  it('404 for a missing comment', async () => {
    const device = await registerDevice();
    const res = await uploadPhoto(device, crypto.randomUUID(), JPEG_BYTES);
    expect(res.status).toBe(404);
  });

  it('410 for a soft-deleted comment', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-del-wp') });
    await SELF.fetch(url(`/v1/comments/${id}`), {
      method: 'DELETE',
      headers: authHeaders(device),
    });
    const res = await uploadPhoto(device, id, JPEG_BYTES);
    expect(res.status).toBe(410);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('comment_deleted');
  });
});

describe('POST /v1/comments/:id/photos — banned accounts', () => {
  it('403 banned for a new photo, and nothing lands in R2', async () => {
    const device = await registerDevice('Banned Photographer');
    const { id } = await createComment(device, { waypointId: wpId('photo-banned-wp') });
    await banUser(device.userId);

    const res = await uploadPhoto(device, id, JPEG_BYTES);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('banned');
    expect((await readRow(id)).photo_urls_json).toBeNull();
    const listed = await env.PHOTOS.list({ prefix: `comments/${id}/` });
    expect(listed.objects).toHaveLength(0);
  });

  it('still replays a photo stored before the ban (an outbox retry)', async () => {
    const device = await registerDevice('Banned Retrier');
    const { id } = await createComment(device, { waypointId: wpId('photo-banned-replay-wp') });
    const first = await uploadPhoto(device, id, JPEG_BYTES);
    expect(first.status).toBe(201);
    await banUser(device.userId);

    const replay = await uploadPhoto(device, id, JPEG_BYTES);
    expect(replay.status).toBe(200);
  });
});

/** Share a community route and post a comment on its first waypoint while it is live. */
async function commentOnSharedRoute(
  device: Device
): Promise<{ routeId: string; waypointIds: string[]; commentId: string }> {
  const body = submitBody();
  const shared = await submitRoute(device, body);
  if (shared.status !== 201) throw new Error(`submit ${shared.status}: ${await shared.text()}`);
  const routeId = ((await shared.json()) as CommunityRouteDetail).id;
  const waypointIds = (body.trail as ProcessedTrail).waypoints.map((w) => w.id as string);
  const { id: commentId, res } = await createComment(device, { trailId: routeId, waypointId: waypointIds[0] });
  expect(res.status).toBe(201);
  return { routeId, waypointIds, commentId };
}

/** Take a route down by the SQL, then drop the isolate's live cache, as a minute passing would. */
async function setRouteStatus(id: string, status: 'hidden' | 'removed'): Promise<void> {
  const removedAt = status === 'removed' ? new Date().toISOString() : null;
  await env.DB.prepare(`UPDATE community_routes SET status = ?, removed_at = ? WHERE id = ?`)
    .bind(status, removedAt, id)
    .run();
  clearTrailCache();
}

function errorCodeOf(body: unknown): string {
  return (body as { error: { code: string } }).error.code;
}

describe('POST /v1/comments/:id/photos — community routes', () => {
  it('takes a photo on a comment on a live route', async () => {
    const device = await registerDevice();
    const { commentId } = await commentOnSharedRoute(device);
    const res = await uploadPhoto(device, commentId, JPEG_BYTES);
    expect(res.status).toBe(201);
    expect(((await res.json()) as UploadCommentPhotoResponse).photoUrl).toMatch(photoUrlPattern(commentId, 'jpg'));
  });

  it('refuses a new photo on a hidden or removed route as a new comment is refused, spending nothing', async () => {
    for (const status of ['hidden', 'removed'] as const) {
      const device = await registerDevice();
      const { routeId, waypointIds, commentId } = await commentOnSharedRoute(device);
      await setRouteStatus(routeId, status);

      const comment = await createComment(device, { trailId: routeId, waypointId: waypointIds[1] });
      const photo = await uploadPhoto(device, commentId, JPEG_BYTES);
      expect(comment.res.status).toBe(403);
      expect(photo.status).toBe(comment.res.status);
      const code = errorCodeOf(await photo.json());
      expect(code).toBe('trail_not_live');
      expect(code).toBe(errorCodeOf(await comment.res.json()));

      expect((await readRow(commentId)).photo_urls_json).toBeNull();
      expect((await env.PHOTOS.list({ prefix: `comments/${commentId}/` })).objects).toHaveLength(0);
      expect(await countPhotoUploads(device.userId)).toBe(0);
    }
  });

  it('still replays a photo stored before the route was hidden (an outbox retry)', async () => {
    const device = await registerDevice();
    const { routeId, commentId } = await commentOnSharedRoute(device);
    expect((await uploadPhoto(device, commentId, JPEG_BYTES)).status).toBe(201);
    await setRouteStatus(routeId, 'hidden');
    expect((await uploadPhoto(device, commentId, JPEG_BYTES)).status).toBe(200);
  });

  it('leaves a curated trail untouched', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { trailId: 'heysen', waypointId: wpId('photo-curated-wp') });
    expect((await uploadPhoto(device, id, JPEG_BYTES)).status).toBe(201);
  });
});

describe('POST /v1/comments/:id/photos — parallel uploads', () => {
  it('keeps every photo when uploads to one comment race', async () => {
    const device = await registerDevice('Racer');
    const { id } = await createComment(device, { waypointId: wpId('photo-race-wp') });

    // Index-keyed objects and a blind UPDATE let the second racer overwrite
    // the first's bytes and drop its URL from the row.
    const results = await Promise.all([11, 22, 33].map((n) => uploadPhoto(device, id, distinctJpeg(n))));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const urls = await Promise.all(results.map(async (r) => ((await r.json()) as UploadCommentPhotoResponse).photoUrl));
    expect(new Set(urls).size).toBe(3);

    const stored = JSON.parse((await readRow(id)).photo_urls_json ?? '[]') as string[];
    expect([...stored].sort()).toEqual([...urls].sort());
    expect(await readHashes(id)).toHaveLength(3);

    // Each URL serves the bytes of the upload that returned it.
    for (const [i, n] of [11, 22, 33].entries()) {
      const obj = await env.PHOTOS.get(keyOf(urls[i]));
      expect(Array.from(new Uint8Array(await obj!.arrayBuffer()))).toEqual(Array.from(distinctJpeg(n)));
    }
  });

  it('refuses the racer that would make a fifth photo, and leaves no orphan object', async () => {
    const device = await registerDevice('Late Racer');
    const { id } = await createComment(device, { waypointId: wpId('photo-race-cap-wp') });
    for (let i = 0; i < 3; i++) {
      expect((await uploadPhoto(device, id, distinctJpeg(60 + i))).status).toBe(201);
    }

    const results = await Promise.all([
      uploadPhoto(device, id, distinctJpeg(70)),
      uploadPhoto(device, id, distinctJpeg(80)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(JSON.parse((await readRow(id)).photo_urls_json ?? '[]')).toHaveLength(4);

    // The loser's object (if it got as far as R2) is removed in waitUntil.
    let count = Infinity;
    for (let i = 0; i < 20 && count > 4; i++) {
      count = (await env.PHOTOS.list({ prefix: `comments/${id}/` })).objects.length;
      if (count > 4) await new Promise((r) => setTimeout(r, 25));
    }
    expect(count).toBe(4);
  });
});

describe('POST /v1/comments/:id/photos — payload limits', () => {
  it('415 for an unsupported content type', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-ct-wp') });
    const res = await uploadPhoto(device, id, JPEG_BYTES, 'image/png');
    expect(res.status).toBe(415);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unsupported_media_type');
  });

  it('413 when the body exceeds 5 MB', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-big-wp') });
    const tooBig = new Uint8Array(5 * 1024 * 1024 + 1);
    const res = await uploadPhoto(device, id, tooBig, 'image/jpeg');
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('photo_too_large');
  });

  it('409 when a 5th photo is attached', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-max-wp') });
    for (let i = 0; i < 4; i++) {
      const ok = await uploadPhoto(device, id, distinctJpeg(i), 'image/jpeg');
      expect(ok.status).toBe(201);
    }
    const fifth = await uploadPhoto(device, id, distinctJpeg(9), 'image/jpeg');
    expect(fifth.status).toBe(409);
    expect(((await fifth.json()) as { error: { code: string } }).error.code).toBe('too_many_photos');
  });
});

/** Log `count` spent photo uploads for a user, as `consumeRateLimit` would. */
async function seedPhotoUploads(userId: string, count: number): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch(
    Array.from({ length: count }, () =>
      env.DB.prepare(`INSERT INTO rate_events (bucket, key, created_at) VALUES ('photo_upload', ?, ?)`).bind(
        userId,
        now
      )
    )
  );
}

async function countPhotoUploads(userId: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM rate_events WHERE bucket = 'photo_upload' AND key = ?`)
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Poll for a waitUntil refund to land. */
async function waitForPhotoUploads(userId: string, want: number): Promise<number> {
  let n = await countPhotoUploads(userId);
  for (let i = 0; i < 20 && n !== want; i++) {
    await new Promise((r) => setTimeout(r, 25));
    n = await countPhotoUploads(userId);
  }
  return n;
}

describe('POST /v1/comments/:id/photos — rate limit', () => {
  it('429 once 40 photos have been uploaded in the window', async () => {
    const device = await registerDevice();
    await seedPhotoUploads(device.userId, RATE_BUCKETS.photoUpload.limit);
    const { id: fresh } = await createComment(device, { waypointId: wpId('photo-rate-fresh') });
    const res = await uploadPhoto(device, fresh, JPEG_BYTES, 'image/jpeg');
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('rate_limited');
    // The refused upload stored nothing, in R2 or in the log.
    expect((await env.PHOTOS.list({ prefix: `comments/${fresh}/` })).objects).toHaveLength(0);
    expect(await countPhotoUploads(device.userId)).toBe(RATE_BUCKETS.photoUpload.limit);
  });

  it('still counts photos whose comment was deleted (no delete-and-repost)', async () => {
    const device = await registerDevice();
    await seedPhotoUploads(device.userId, RATE_BUCKETS.photoUpload.limit - 1);
    const { id: first } = await createComment(device, { waypointId: wpId('photo-rate-repost-a') });
    expect((await uploadPhoto(device, first, distinctJpeg(1))).status).toBe(201);
    const del = await SELF.fetch(url(`/v1/comments/${first}`), { method: 'DELETE', headers: authHeaders(device) });
    expect(del.status).toBe(204);

    const { id: second } = await createComment(device, { waypointId: wpId('photo-rate-repost-b') });
    expect((await uploadPhoto(device, second, distinctJpeg(2))).status).toBe(429);
  });

  it('lets no more than the allowance through a parallel burst', async () => {
    const device = await registerDevice();
    await seedPhotoUploads(device.userId, RATE_BUCKETS.photoUpload.limit - 2);
    const ids = await Promise.all(
      [0, 1, 2, 3].map(async (i) => (await createComment(device, { waypointId: wpId(`photo-rate-burst-${i}`) })).id)
    );
    const results = await Promise.all(ids.map((id, i) => uploadPhoto(device, id, distinctJpeg(100 + i))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 429, 429]);
  });

  it('hands the allowance back for a replay, a full comment and a refused round', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-rate-refund') });
    for (let i = 0; i < 4; i++) {
      expect((await uploadPhoto(device, id, distinctJpeg(40 + i))).status).toBe(201);
    }
    expect(await countPhotoUploads(device.userId)).toBe(4);
    // A replay and a fifth photo are both refused before the charge…
    expect((await uploadPhoto(device, id, distinctJpeg(43))).status).toBe(200);
    expect((await uploadPhoto(device, id, distinctJpeg(49))).status).toBe(409);
    expect(await waitForPhotoUploads(device.userId, 4)).toBe(4);

    // …and a racer that is charged and then finds the comment full on its
    // retry round gets its unit back.
    const { id: racy } = await createComment(device, { waypointId: wpId('photo-rate-refund-race') });
    for (let i = 0; i < 3; i++) {
      expect((await uploadPhoto(device, racy, distinctJpeg(60 + i))).status).toBe(201);
    }
    const raced = await Promise.all([
      uploadPhoto(device, racy, distinctJpeg(70)),
      uploadPhoto(device, racy, distinctJpeg(71)),
    ]);
    expect(raced.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await waitForPhotoUploads(device.userId, 8)).toBe(8);
  });
});

describe('POST /v1/comments/:id/photos — idempotent replay', () => {
  it('re-uploading identical bytes returns 200 with the original URL and stores one object', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-replay-wp') });

    const first = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as UploadCommentPhotoResponse;
    const rowAfterFirst = await readRow(id);

    const replay = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as UploadCommentPhotoResponse;
    expect(replayBody.photoUrl).toBe(firstBody.photoUrl);
    expect(replayBody.photoUrls).toEqual(firstBody.photoUrls);

    // The row is untouched — no second URL, no updated_at bump (so delta sync
    // doesn't churn), and only one object under the comment's R2 prefix.
    const rowAfterReplay = await readRow(id);
    expect(rowAfterReplay.photo_urls_json).toBe(rowAfterFirst.photo_urls_json);
    expect(rowAfterReplay.updated_at).toBe(rowAfterFirst.updated_at);
    const listed = await env.PHOTOS.list({ prefix: `comments/${id}/` });
    expect(listed.objects.map((o) => o.key)).toEqual([keyOf(firstBody.photoUrl)]);
  });

  it('records one hash per stored photo, index-aligned with the URLs', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-hashes-wp') });

    const first = (await (
      await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg')
    ).json()) as UploadCommentPhotoResponse;
    const second = (await (
      await uploadPhoto(device, id, WEBP_BYTES, 'image/webp')
    ).json()) as UploadCommentPhotoResponse;

    const hashes = await readHashes(id);
    expect(hashes).toHaveLength(2);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(hashes[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(hashes[0]).not.toBe(hashes[1]);

    // A replay of the *second* photo returns that photo's URL, not the last one.
    const replay = await uploadPhoto(device, id, WEBP_BYTES, 'image/webp');
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as UploadCommentPhotoResponse).photoUrl).toBe(second.photoUrl);

    const replayFirst = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(replayFirst.status).toBe(200);
    expect(((await replayFirst.json()) as UploadCommentPhotoResponse).photoUrl).toBe(first.photoUrl);
  });

  it('different bytes still create a new photo', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-distinct-wp') });

    expect((await uploadPhoto(device, id, distinctJpeg(1), 'image/jpeg')).status).toBe(201);
    const second = await uploadPhoto(device, id, distinctJpeg(2), 'image/jpeg');
    expect(second.status).toBe(201);
    expect(((await second.json()) as UploadCommentPhotoResponse).photoUrls).toHaveLength(2);
  });

  it('replays a stored photo even at the 4-photo cap', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-replay-cap-wp') });

    const urls: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await uploadPhoto(device, id, distinctJpeg(i), 'image/jpeg');
      expect(res.status).toBe(201);
      urls.push(((await res.json()) as UploadCommentPhotoResponse).photoUrl);
    }

    // A genuinely new 5th photo is still refused…
    const fifth = await uploadPhoto(device, id, distinctJpeg(50), 'image/jpeg');
    expect(fifth.status).toBe(409);

    // …but retrying the 4th (the case a flaky network actually produces) succeeds.
    const replay = await uploadPhoto(device, id, distinctJpeg(3), 'image/jpeg');
    expect(replay.status).toBe(200);
    const body = (await replay.json()) as UploadCommentPhotoResponse;
    expect(body.photoUrl).toBe(urls[3]);
    expect(body.photoUrls).toEqual(urls);
  });

  it('replays a stored photo even at the daily upload cap', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-replay-rate-wp') });
    const first = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(first.status).toBe(201);
    const photoUrl = ((await first.json()) as UploadCommentPhotoResponse).photoUrl;

    // Put the user's 24h photo allowance at the cap.
    await seedPhotoUploads(device.userId, RATE_BUCKETS.photoUpload.limit);

    // A new photo is rate-limited…
    const blocked = await uploadPhoto(device, id, distinctJpeg(7), 'image/jpeg');
    expect(blocked.status).toBe(429);

    // …while the replay short-circuits ahead of the cap.
    const replay = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as UploadCommentPhotoResponse).photoUrl).toBe(photoUrl);
  });

  it('does not dedupe across comments', async () => {
    const device = await registerDevice();
    const { id: a } = await createComment(device, { waypointId: wpId('photo-cross-a-wp') });
    const { id: b } = await createComment(device, { waypointId: wpId('photo-cross-b-wp') });

    expect((await uploadPhoto(device, a, JPEG_BYTES, 'image/jpeg')).status).toBe(201);
    const onB = await uploadPhoto(device, b, JPEG_BYTES, 'image/jpeg');
    expect(onB.status).toBe(201);
    expect(((await onB.json()) as UploadCommentPhotoResponse).photoUrl).toMatch(photoUrlPattern(b, 'jpg'));
  });

  it('treats a legacy row with NULL photo_hashes_json as undeduped', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-legacy-wp') });

    // Simulate a row written before the hash column existed.
    const legacyUrl = `https://photos.test/comments/${id}/0.jpg`;
    await env.DB.prepare(`UPDATE comments SET photo_urls_json = ?, photo_hashes_json = NULL WHERE id = ?`)
      .bind(JSON.stringify([legacyUrl]), id)
      .run();

    // The same bytes upload again (no hash to match), landing as a second photo…
    const res = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(res.status).toBe(201);
    const body = (await res.json()) as UploadCommentPhotoResponse;
    expect(body.photoUrl).toMatch(photoUrlPattern(id, 'jpg'));
    expect(body.photoUrls).toEqual([legacyUrl, body.photoUrl]);

    // …and the hash array is padded so index 1 describes index 1.
    const hashes = await readHashes(id);
    expect(hashes).toHaveLength(2);
    expect(hashes[0]).toBe('');
    expect(hashes[1]).toMatch(/^[0-9a-f]{64}$/);

    // From here on the new photo is dedupe-protected.
    const replay = await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg');
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as UploadCommentPhotoResponse).photoUrl).toBe(body.photoUrl);
  });
});

describe('DELETE /v1/comments/:id — R2 cleanup', () => {
  it('removes the comment photos from R2 on soft delete', async () => {
    const device = await registerDevice();
    const { id } = await createComment(device, { waypointId: wpId('photo-cleanup-wp') });
    const keyA = keyOf(
      ((await (await uploadPhoto(device, id, JPEG_BYTES, 'image/jpeg')).json()) as UploadCommentPhotoResponse).photoUrl
    );
    const keyB = keyOf(
      ((await (await uploadPhoto(device, id, WEBP_BYTES, 'image/webp')).json()) as UploadCommentPhotoResponse).photoUrl
    );

    expect(await env.PHOTOS.get(keyA)).not.toBeNull();
    expect(await env.PHOTOS.get(keyB)).not.toBeNull();

    const del = await SELF.fetch(url(`/v1/comments/${id}`), {
      method: 'DELETE',
      headers: authHeaders(device),
    });
    expect(del.status).toBe(204);

    // Cleanup runs in ctx.waitUntil — poll briefly for the objects to disappear.
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) {
      const a = await env.PHOTOS.get(keyA);
      const b = await env.PHOTOS.get(keyB);
      gone = a === null && b === null;
      if (!gone) await new Promise((r) => setTimeout(r, 25));
    }
    expect(gone).toBe(true);
  });
});
