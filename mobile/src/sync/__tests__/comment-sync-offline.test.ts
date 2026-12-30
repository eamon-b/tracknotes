/**
 * What a hiker composed days before the phone found signal: the day a water
 * report was seen, a photo the OS may clear from the cache, a photo too big for
 * the connection, and a delete tapped while the comment was being sent.
 */

import { createMigratedTestDb } from '../../db/__tests__/test-helpers';
import type { SqlDatabase } from '../../db/sql-database';
import * as commentsRepo from '../../db/comments-repo';
import * as outboxRepo from '../../db/outbox-repo';
import type { Session } from '../../api/auth';
import {
  deleteOwnComment,
  drainOutbox,
  resetSyncStateForTests,
  submitComment,
} from '../comment-sync';
import { onSyncChange, type SyncChange } from '../sync-events';

const BASE = 'https://api.test';
const SESSION: Session = { userId: 'u1', token: 'tok', displayName: 'Me' };
const getSessionFn = async () => SESSION;
const SEEN = Date.parse('2026-10-01T05:00:00.000Z');
const SYNCED = Date.parse('2026-10-06T12:00:00.000Z');

afterEach(() => resetSyncStateForTests());

async function db(): Promise<SqlDatabase> {
  return (await createMigratedTestDb()) as unknown as SqlDatabase;
}

const offline = jest.fn(async () => {
  throw new Error('offline');
}) as unknown as typeof fetch;

function answer(status: number, body?: unknown) {
  const raw = status === 204 ? '' : JSON.stringify(body ?? {});
  return { ok: status < 300, status, statusText: '', text: async () => raw };
}

/** The API as it stores a comment: posted now, seen to the UTC day it was sent. */
function server(photo: () => unknown = () => answer(201, { photoUrls: ['https://cdn/a.jpg'] })) {
  const requests: string[] = [];
  const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
    const path = String(url).replace(BASE, '');
    requests.push(`${init.method} ${path}`);
    if (path.endsWith('/photos')) return photo();
    if (init.method === 'DELETE') return answer(204);
    const sent = JSON.parse(String(init.body));
    return answer(201, {
      id: path.split('/').pop(),
      waypointId: sent.waypointId,
      displayName: 'Me',
      text: sent.text ?? null,
      waterStatus: sent.waterStatus ?? null,
      observedAt: sent.observedAt ? `${sent.observedAt.slice(0, 10)}T00:00:00.000Z` : null,
      createdAt: new Date(SYNCED).toISOString(),
    });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, requests };
}

const COMMENT = { trailId: 'aawt', waypointId: 'w_1', session: SESSION };
const PHOTO = { uri: 'file:///cache/ImagePicker/pic.jpg', contentType: 'image/jpeg' as const };

describe('the day a water report was seen', () => {
  it('survives a sync days later', async () => {
    const d = await db();
    const { id } = await submitComment(
      { ...COMMENT, waterStatus: 'flowing' },
      { db: d, baseUrl: BASE, fetchImpl: offline, now: () => SEEN },
    );
    await drainOutbox({
      db: d,
      baseUrl: BASE,
      fetchImpl: server().fetchImpl,
      getSessionFn,
      now: () => SYNCED,
    });
    const row = await commentsRepo.getById(d, id);
    expect(row?.source).toBe('server');
    expect(row?.observedAt).toBe('2026-10-01T00:00:00.000Z');
  });

  it('is the moment the hiker chose the status, when that is given', async () => {
    const d = await db();
    const { id } = await submitComment(
      { ...COMMENT, waterStatus: 'dry', observedAt: new Date(SEEN).toISOString() },
      { db: d, baseUrl: BASE, fetchImpl: offline, now: () => SYNCED },
    );
    expect((await commentsRepo.getById(d, id))?.observedAt).toBe(new Date(SEEN).toISOString());
  });

  it('is not sent for a comment that reports no water', async () => {
    const d = await db();
    const { id } = await submitComment(
      { ...COMMENT, text: 'Nice hut' },
      { db: d, baseUrl: BASE, fetchImpl: offline, now: () => SEEN },
    );
    expect((await commentsRepo.getById(d, id))?.observedAt).toBeNull();
    const item = await outboxRepo.getById(d, id);
    expect(JSON.parse(item!.payloadJson).observedAt).toBeNull();
  });
});

describe('a queued photo', () => {
  it('is kept outside the cache until it uploads, then removed', async () => {
    const d = await db();
    const kept = 'file:///documents/outbox-photos/1.jpg';
    const keepPhoto = jest.fn(async () => kept);
    const discardPhoto = jest.fn();
    const readBytes = jest.fn(async (_uri: string) => new Uint8Array([1]));
    const photoFiles = { keepPhoto, discardPhoto };
    const { id } = await submitComment(
      { ...COMMENT, text: 'Bridge out', photo: PHOTO },
      { db: d, baseUrl: BASE, fetchImpl: offline, now: () => SEEN, ...photoFiles },
    );
    expect(keepPhoto).toHaveBeenCalledWith(PHOTO.uri);
    expect((await commentsRepo.getById(d, id))?.photoUrls).toEqual([kept]);
    expect(discardPhoto).not.toHaveBeenCalled();

    await drainOutbox({
      db: d,
      baseUrl: BASE,
      fetchImpl: server().fetchImpl,
      getSessionFn,
      now: () => SYNCED,
      readBytes,
      ...photoFiles,
    });
    expect(readBytes).toHaveBeenCalledWith(kept);
    expect(discardPhoto).toHaveBeenCalledWith(kept);
  });

  it('is removed with the comment it was for', async () => {
    const d = await db();
    const kept = 'file:///documents/outbox-photos/2.jpg';
    const discardPhoto = jest.fn();
    const { id } = await submitComment(
      { ...COMMENT, text: 'Bridge out', photo: PHOTO },
      { db: d, baseUrl: BASE, fetchImpl: offline, keepPhoto: async () => kept, discardPhoto },
    );
    await deleteOwnComment({ id, source: 'local' }, { db: d, discardPhoto });
    expect(discardPhoto).toHaveBeenCalledWith(kept);
  });

  it.each([
    ['the connection drops', () => Promise.reject(new Error('timed out'))],
    ['the server refuses it', () => answer(404, { error: { code: 'not_found', message: 'Gone' } })],
  ])('goes with a comment deleted during its upload, when %s', async (_how, outcome) => {
    const d = await db();
    const kept = 'file:///documents/outbox-photos/3.jpg';
    const discardPhoto = jest.fn();
    const { id } = await submitComment(
      { ...COMMENT, text: 'Bridge out', photo: PHOTO },
      { db: d, baseUrl: BASE, fetchImpl: offline, now: () => SEEN, keepPhoto: async () => kept },
    );
    const deps = {
      db: d,
      baseUrl: BASE,
      getSessionFn,
      now: () => SYNCED,
      readBytes: async () => new Uint8Array([1]),
      discardPhoto,
    };
    let deleting: Promise<unknown> = Promise.resolve();
    const net = server(async () => {
      deleting = deleteOwnComment({ id, source: 'server' }, { ...deps, fetchImpl: offline });
      while (await commentsRepo.getById(d, id)) await Promise.resolve();
      return outcome();
    });
    await drainOutbox({ ...deps, fetchImpl: net.fetchImpl });
    await deleting;
    await drainOutbox({ ...deps, fetchImpl: server().fetchImpl });
    expect(await outboxRepo.count(d)).toBe(0);
    expect(discardPhoto).toHaveBeenCalledWith(kept);
  });

  it('that cannot get through does not hold back the comments queued after it', async () => {
    const d = await db();
    const seenBy = { db: d, baseUrl: BASE, fetchImpl: offline };
    const readBytes = async () => new Uint8Array([1]);
    const first = await submitComment(
      { ...COMMENT, text: 'Big photo', photo: PHOTO },
      { ...seenBy, now: () => SEEN },
    );
    const second = await submitComment(
      { ...COMMENT, text: 'Tank is dry', waterStatus: 'dry' },
      { ...seenBy, now: () => SEEN + 60_000 },
    );
    // Every upload dies on the connection, as one that outlasts its timeout does.
    const net = server(() => {
      throw new Error('timed out');
    });
    // A first drain in which the photo's own comment lands.
    await drainOutbox({
      db: d,
      baseUrl: BASE,
      fetchImpl: net.fetchImpl,
      getSessionFn,
      now: () => SYNCED,
      readBytes,
    });
    expect((await commentsRepo.getById(d, first.id))?.source).toBe('server');
    // From here the oldest row in the queue is a photo that never gets through.
    const third = await submitComment(
      { ...COMMENT, text: 'Third' },
      { ...seenBy, now: () => SYNCED },
    );
    await drainOutbox({
      db: d,
      baseUrl: BASE,
      fetchImpl: net.fetchImpl,
      getSessionFn,
      now: () => SYNCED + 60_000,
      readBytes,
    });
    expect((await commentsRepo.getById(d, second.id))?.source).toBe('server');
    expect((await commentsRepo.getById(d, third.id))?.source).toBe('server');
  });
});

describe('deleting a comment the screen still shows as unsent', () => {
  it('deletes the server copy when it was sent while the hiker was confirming', async () => {
    const d = await db();
    const { id } = await submitComment(
      { ...COMMENT, text: 'Oops' },
      { db: d, baseUrl: BASE, fetchImpl: offline, now: () => SEEN },
    );
    const net = server();
    const deps = {
      db: d,
      baseUrl: BASE,
      fetchImpl: net.fetchImpl,
      getSessionFn,
      now: () => SYNCED,
    };
    await drainOutbox(deps);
    // The "Delete?" dialog was opened on the unsent row.
    await deleteOwnComment({ id, source: 'local' }, deps);
    expect(net.requests).toEqual([`PUT /v1/comments/${id}`, `DELETE /v1/comments/${id}`]);
    expect(await outboxRepo.count(d)).toBe(0);
  });
});

describe('a comment written or deleted offline', () => {
  it('announces itself, so the list’s water status follows at once', async () => {
    const d = await db();
    const changes: SyncChange[] = [];
    const stop = onSyncChange((c) => changes.push(c));
    const { id } = await submitComment(
      { ...COMMENT, waterStatus: 'dry' },
      { db: d, baseUrl: BASE, fetchImpl: offline },
    );
    expect(changes).toEqual([{ trailId: 'aawt', waypointIds: ['w_1'] }]);
    await deleteOwnComment({ id, source: 'local' }, { db: d });
    stop();
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual({ trailId: 'aawt', waypointIds: ['w_1'] });
  });
});
