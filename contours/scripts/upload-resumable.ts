/**
 * Resumable multipart upload of one large file to an S3-compatible bucket
 * (Cloudflare R2), for the world contour archive on a home uplink (#397).
 *
 * rclone cannot resume an S3 multipart upload: an upload that dies on day two
 * of a ~45 h home upload starts the 613 GB file again. This one keeps the
 * multipart upload id and every finished part's ETag in a state file next to
 * the archive (written after each part, atomically). A re-run with the same
 * file reconciles that state with the bucket's own ListParts and uploads only
 * what is missing; a changed file (size or mtime) aborts the old upload and
 * starts a new one. R2 keeps an unfinished multipart upload for about a week.
 *
 * Each part is sent with its SHA-256 as `x-amz-content-sha256`, so the bucket
 * rejects a part that arrived damaged. When every part is in, the upload is
 * completed and the object's size is checked with a HEAD.
 *
 * Credentials come from the rclone remote the other upload scripts use
 * (`rclone config dump`, read in memory, never printed), or from
 * R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_ENDPOINT. No dependency: the
 * AWS Signature Version 4 signing is below, checked against AWS's published
 * example in the tests.
 *
 * Usage:
 *   npx tsx contours/scripts/upload-resumable.ts --file public/data/tiles/world.pmtiles \
 *     --bucket aus-map-data --key contours/world.pmtiles \
 *     [--remote r2] [--part-size 128M] [--concurrency 8] [--bwlimit "08:00,1M 23:00,off"] \
 *     [--content-type T] [--cache-control C] [--state PATH] [--abort]
 *
 * `--bwlimit` takes rclone's syntax: a rate ("1M" is 1 MiB/s, "off" is no
 * limit) or a timetable of `HH:MM,RATE` entries, each applying from its time
 * until the next. `--abort` aborts the upload recorded in the state file.
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// --- Pure helpers (exported for tests) ---

/** S3's multipart limits: at most 10,000 parts, each at least 5 MiB (bar the last). */
export const MAX_PARTS = 10_000;
export const MIN_PART_SIZE = 5 * 1024 * 1024;

/** "128M", "1.5G", "512K", "1048576": rclone-style binary units, in bytes. */
export function parseSize(text: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*([KMGT]?)i?B?$/i.exec(text.trim());
  if (!m) throw new Error(`not a size: "${text}" (expected e.g. 128M)`);
  const power = ' KMGT'.indexOf(m[2].toUpperCase() || ' ');
  return Math.round(parseFloat(m[1]) * 1024 ** power);
}

/** A rate in bytes per second, or null for "off" (no limit). */
export function parseRate(text: string): number | null {
  if (text.trim().toLowerCase() === 'off') return null;
  const bytes = parseSize(text);
  if (bytes <= 0) throw new Error(`a rate must be positive or "off": "${text}"`);
  return bytes;
}

/**
 * rclone's --bwlimit: one rate, or a timetable "HH:MM,RATE HH:MM,RATE ...".
 * Returns the rate in force at a given time (local clock); a timetable's last
 * entry carries over midnight until its first.
 */
export function parseBwSchedule(text: string | undefined): (at: Date) => number | null {
  if (!text || text.trim() === '') return () => null;
  const entries = text.trim().split(/\s+/);
  if (entries.length === 1 && !entries[0].includes(',')) {
    const rate = parseRate(entries[0]);
    return () => rate;
  }
  const table = entries
    .map(entry => {
      const m = /^(\d{1,2}):(\d{2}),(.+)$/.exec(entry);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`bad --bwlimit entry "${entry}" (HH:MM,RATE)`);
      return { minute: Number(m[1]) * 60 + Number(m[2]), rate: parseRate(m[3]) };
    })
    .sort((a, b) => a.minute - b.minute);
  return (at: Date) => {
    const now = at.getHours() * 60 + at.getMinutes();
    let current = table[table.length - 1];
    for (const entry of table) if (entry.minute <= now) current = entry;
    return current.rate;
  };
}

/** Part size and count, raising the size (to a whole MiB) to stay within MAX_PARTS. */
export function planParts(fileSize: number, requestedPartSize: number): { partSize: number; count: number } {
  let partSize = Math.max(requestedPartSize, MIN_PART_SIZE);
  if (Math.ceil(fileSize / partSize) > MAX_PARTS) {
    partSize = Math.ceil(fileSize / MAX_PARTS / (1024 * 1024)) * 1024 * 1024;
  }
  return { partSize, count: Math.max(1, Math.ceil(fileSize / partSize)) };
}

/** Byte range [start, end) of a 1-based part. */
export function partRange(part: number, partSize: number, fileSize: number): { start: number; end: number } {
  const start = (part - 1) * partSize;
  return { start, end: Math.min(start + partSize, fileSize) };
}

/** RFC 3986 encoding, as SigV4 wants it; '/' kept in object keys. */
export function uriEncode(text: string, keepSlash: boolean): string {
  return [...Buffer.from(text, 'utf8')]
    .map(byte => {
      const c = String.fromCharCode(byte);
      if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === '/')) return c;
      return `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    })
    .join('');
}

export interface SignInput {
  method: string;
  /** Absolute URL; its path must already be URI-encoded (see objectUrl). */
  url: string;
  /** Headers to send and sign; host and x-amz-date are added. */
  headers: Record<string, string>;
  payloadSha256: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  date: Date;
}

const sha256Hex = (data: string | Buffer): string => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key: crypto.BinaryLike, data: string): Buffer => crypto.createHmac('sha256', key).update(data).digest();

/** AWS Signature Version 4 for S3: returns every header to send, Authorization included. */
export function signV4(input: SignInput): Record<string, string> {
  const url = new URL(input.url);
  const amzDate = input.date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: url.host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': input.payloadSha256,
  };
  const names = Object.keys(headers).sort();
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k, false), uriEncode(v, false)])
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [
    input.method,
    url.pathname,
    query,
    names.map(n => `${n}:${headers[n]}\n`).join(''),
    names.join(';'),
    input.payloadSha256,
  ].join('\n');
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, ` +
    `SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return headers;
}

/** Path-style object URL (R2 serves the bucket under the account endpoint). */
export function objectUrl(endpoint: string, bucket: string, key: string, query = ''): string {
  return `${endpoint.replace(/\/+$/, '')}/${uriEncode(bucket, false)}/${uriEncode(key, true)}${query}`;
}

const xmlUnescape = (text: string): string =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#34;/g, '"')
    .replace(/&amp;/g, '&');

/** First <tag>…</tag> text in an S3 XML response, unescaped. */
export function xmlValue(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? xmlUnescape(m[1]) : null;
}

export interface ListedPart {
  part: number;
  etag: string;
  size: number;
}

/** One page of ListParts. */
export function parseListParts(xml: string): { parts: ListedPart[]; next: number | null } {
  const parts = [...xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map(m => ({
    part: Number(xmlValue(m[1], 'PartNumber')),
    etag: xmlValue(m[1], 'ETag') ?? '',
    size: Number(xmlValue(m[1], 'Size')),
  }));
  const truncated = xmlValue(xml, 'IsTruncated') === 'true';
  const next = truncated ? Number(xmlValue(xml, 'NextPartNumberMarker')) : null;
  return { parts, next };
}

export function completeBody(etags: Map<number, string>): string {
  const parts = [...etags.entries()]
    .sort(([a], [b]) => a - b)
    .map(([n, etag]) => `<Part><PartNumber>${n}</PartNumber><ETag>${etag.replace(/&/g, '&amp;')}</ETag></Part>`)
    .join('');
  return `<CompleteMultipartUpload>${parts}</CompleteMultipartUpload>`;
}

export interface UploadState {
  version: 1;
  bucket: string;
  key: string;
  size: number;
  mtimeMs: number;
  partSize: number;
  uploadId: string;
  /** Part number → ETag, for every part the bucket acknowledged. */
  parts: Record<string, string>;
}

/** Whether a saved state belongs to this file and target (else the old upload is aborted). */
export function stateMatches(
  state: UploadState,
  target: { bucket: string; key: string; size: number; mtimeMs: number; partSize: number }
): boolean {
  return (
    state.version === 1 &&
    state.bucket === target.bucket &&
    state.key === target.key &&
    state.size === target.size &&
    state.mtimeMs === target.mtimeMs &&
    state.partSize === target.partSize &&
    typeof state.uploadId === 'string' &&
    state.uploadId.length > 0
  );
}

// --- Transport ---

export interface S3Target {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  key: string;
}

interface Response {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** Shared token bucket for every part in flight; the rate is re-read on each chunk. */
export class RateLimiter {
  private next = 0;
  constructor(private readonly rateAt: (at: Date) => number | null) {}
  async take(bytes: number): Promise<void> {
    const rate = this.rateAt(new Date());
    if (!rate) return;
    const now = Date.now();
    this.next = Math.max(this.next, now) + (bytes / rate) * 1000;
    const wait = this.next - now - 1000; // a second of burst
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  }
}

const CHUNK = 256 * 1024;

async function request(
  target: S3Target,
  method: string,
  url: string,
  headers: Record<string, string>,
  body: Buffer | null,
  limiter?: RateLimiter
): Promise<Response> {
  const payload = body ?? Buffer.alloc(0);
  const signed = signV4({
    method,
    url,
    headers: { ...headers, 'content-length': String(payload.length) },
    payloadSha256: sha256Hex(payload),
    accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey,
    region: target.region,
    date: new Date(),
  });
  const lib = url.startsWith('https:') ? https : http;
  return new Promise<Response>((resolve, reject) => {
    const req = lib.request(url, { method, headers: signed, timeout: 120_000 }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
      );
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out (no data for 120 s)')));
    req.on('error', reject);
    void (async () => {
      try {
        for (let offset = 0; offset < payload.length; offset += CHUNK) {
          const chunk = payload.subarray(offset, offset + CHUNK);
          if (limiter) await limiter.take(chunk.length);
          if (!req.write(chunk)) await new Promise(r => req.once('drain', r));
        }
        req.end();
      } catch (error) {
        req.destroy(error as Error);
      }
    })();
  });
}

function s3Error(what: string, res: Response): Error {
  const code = xmlValue(res.body, 'Code');
  const message = xmlValue(res.body, 'Message');
  return Object.assign(
    new Error(`${what}: HTTP ${res.status}${code ? ` ${code}` : ''}${message ? ` (${message})` : ''}`),
    {
      status: res.status,
      code,
    }
  );
}

// --- Upload ---

export interface UploadOptions {
  file: string;
  target: S3Target;
  partSize: number;
  concurrency: number;
  statePath: string;
  bwlimit?: string;
  contentType?: string;
  cacheControl?: string;
  /** Attempts per part before giving up (the state is kept; re-run to resume). */
  retries?: number;
  /** Base backoff in ms (tests shorten it). */
  backoffMs?: number;
  log?: (line: string) => void;
}

function saveState(statePath: string, state: UploadState): void {
  const tmp = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, statePath);
}

function loadState(statePath: string): UploadState | null {
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8')) as UploadState;
  } catch {
    return null;
  }
}

async function listAllParts(target: S3Target, uploadId: string): Promise<ListedPart[] | null> {
  const all: ListedPart[] = [];
  let marker = 0;
  for (;;) {
    const q = `?max-parts=1000&part-number-marker=${marker}&uploadId=${uriEncode(uploadId, false)}`;
    const res = await request(target, 'GET', objectUrl(target.endpoint, target.bucket, target.key, q), {}, null);
    if (res.status === 404) return null; // NoSuchUpload: expired or aborted
    if (res.status !== 200) throw s3Error('ListParts', res);
    const page = parseListParts(res.body);
    all.push(...page.parts);
    if (page.next === null) return all;
    marker = page.next;
  }
}

async function abortUpload(target: S3Target, uploadId: string): Promise<void> {
  const res = await request(
    target,
    'DELETE',
    objectUrl(target.endpoint, target.bucket, target.key, `?uploadId=${uriEncode(uploadId, false)}`),
    {},
    null
  );
  if (res.status !== 204 && res.status !== 200 && res.status !== 404) throw s3Error('AbortMultipartUpload', res);
}

export async function abortRecordedUpload(statePath: string, target: S3Target): Promise<boolean> {
  const state = loadState(statePath);
  if (!state) return false;
  await abortUpload({ ...target, bucket: state.bucket, key: state.key }, state.uploadId);
  fs.rmSync(statePath, { force: true });
  return true;
}

/** Upload (or resume uploading) `file`; resolves once the object is complete and its size checked. */
export async function uploadResumable(opts: UploadOptions): Promise<void> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const { target } = opts;
  const stat = fs.statSync(opts.file);
  const { partSize, count } = planParts(stat.size, opts.partSize);
  const want = { bucket: target.bucket, key: target.key, size: stat.size, mtimeMs: stat.mtimeMs, partSize };
  const retries = opts.retries ?? 20;
  const backoffMs = opts.backoffMs ?? 5000;

  let state = loadState(opts.statePath);
  const done = new Map<number, string>();
  if (state && stateMatches(state, want)) {
    const listed = await listAllParts(target, state.uploadId);
    if (listed === null) {
      log(`  the recorded upload is gone from the bucket (expired or aborted); starting again`);
      state = null;
    } else {
      // The bucket is the authority: a part counts if it is listed at its full size.
      for (const p of listed) {
        const { start, end } = partRange(p.part, partSize, stat.size);
        if (p.part >= 1 && p.part <= count && p.size === end - start) done.set(p.part, p.etag);
      }
      log(`  resuming upload ${state.uploadId.slice(0, 12)}…: ${done.size} of ${count} parts already in the bucket`);
    }
  } else if (state) {
    log('  the file or the target changed since the recorded upload; aborting it and starting again');
    await abortUpload({ ...target, bucket: state.bucket, key: state.key }, state.uploadId).catch(e =>
      log(`  (abort failed, R2 expires it anyway: ${(e as Error).message})`)
    );
    state = null;
  }

  if (!state) {
    const headers: Record<string, string> = {};
    if (opts.contentType) headers['content-type'] = opts.contentType;
    if (opts.cacheControl) headers['cache-control'] = opts.cacheControl;
    const res = await request(
      target,
      'POST',
      objectUrl(target.endpoint, target.bucket, target.key, '?uploads='),
      headers,
      null
    );
    const uploadId = res.status === 200 ? xmlValue(res.body, 'UploadId') : null;
    if (!uploadId) throw s3Error('CreateMultipartUpload', res);
    state = { version: 1, ...want, uploadId, parts: {} };
    log(`  started upload ${uploadId.slice(0, 12)}…: ${count} parts of ${(partSize / 1048576).toFixed(0)} MiB`);
  }
  state.parts = Object.fromEntries([...done.entries()].map(([n, e]) => [String(n), e]));
  saveState(opts.statePath, state);

  const pending = Array.from({ length: count }, (_, i) => i + 1).filter(n => !done.has(n));
  const limiter = new RateLimiter(parseBwSchedule(opts.bwlimit));
  const fd = fs.openSync(opts.file, 'r');
  const started = Date.now();
  let sent = 0;
  let lastLog = 0;
  const remainingBytes = pending.reduce((sum, n) => {
    const { start, end } = partRange(n, partSize, stat.size);
    return sum + end - start;
  }, 0);

  const uploadPart = async (n: number): Promise<void> => {
    const { start, end } = partRange(n, partSize, stat.size);
    const buffer = Buffer.alloc(end - start);
    let read = 0;
    while (read < buffer.length) read += fs.readSync(fd, buffer, read, buffer.length - read, start + read);
    const url = objectUrl(
      target.endpoint,
      target.bucket,
      target.key,
      `?partNumber=${n}&uploadId=${uriEncode(state!.uploadId, false)}`
    );
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await request(target, 'PUT', url, {}, buffer, limiter);
        const etag = res.headers.etag;
        if (res.status !== 200 || typeof etag !== 'string') throw s3Error(`UploadPart ${n}`, res);
        done.set(n, etag);
        state!.parts[String(n)] = etag;
        saveState(opts.statePath, state!);
        sent += buffer.length;
        if (Date.now() - lastLog > 30_000 || done.size === count) {
          lastLog = Date.now();
          const rate = sent / Math.max(1, (Date.now() - started) / 1000);
          const eta = (remainingBytes - sent) / Math.max(1, rate);
          log(
            `  ${done.size}/${count} parts, ${(rate / 1048576).toFixed(2)} MiB/s, ` +
              `~${(eta / 3600).toFixed(1)} h to go`
          );
        }
        return;
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 404) throw error; // the upload itself is gone: re-run starts again
        if (attempt >= retries) throw error;
        const wait = Math.min(backoffMs * 2 ** (attempt - 1), 300_000);
        log(
          `  part ${n} attempt ${attempt} failed (${(error as Error).message}); retrying in ${Math.round(wait / 1000)} s`
        );
        await new Promise(resolve => setTimeout(resolve, wait));
      }
    }
  };

  try {
    let next = 0;
    let failed = false;
    // allSettled: the file stays open until every worker has stopped, and the
    // first part to give up stops the others taking new parts.
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(opts.concurrency, pending.length) }, async () => {
        while (!failed && next < pending.length) {
          try {
            await uploadPart(pending[next++]);
          } catch (error) {
            failed = true;
            throw error;
          }
        }
      })
    );
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (rejected) throw rejected.reason;
  } finally {
    fs.closeSync(fd);
  }

  const res = await request(
    target,
    'POST',
    objectUrl(target.endpoint, target.bucket, target.key, `?uploadId=${uriEncode(state.uploadId, false)}`),
    { 'content-type': 'application/xml' },
    Buffer.from(completeBody(done))
  );
  // S3 can answer 200 with an <Error> body.
  if (res.status !== 200 || xmlValue(res.body, 'Code') !== null) throw s3Error('CompleteMultipartUpload', res);

  const head = await request(target, 'HEAD', objectUrl(target.endpoint, target.bucket, target.key), {}, null);
  const remoteSize = Number(head.headers['content-length']);
  if (head.status !== 200 || remoteSize !== stat.size) {
    throw new Error(`after completing, the object is ${remoteSize} bytes (HTTP ${head.status}), expected ${stat.size}`);
  }
  fs.rmSync(opts.statePath, { force: true });
  log(`  ✓ ${target.bucket}/${target.key}: ${stat.size} bytes, ${count} parts`);
}

// --- Credentials and CLI ---

/** S3 credentials from the environment, else from an rclone remote (never printed). */
export function resolveTarget(remote: string, bucket: string, key: string): S3Target {
  const env = process.env;
  if (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_ENDPOINT) {
    return {
      endpoint: env.R2_ENDPOINT,
      region: env.R2_REGION ?? 'auto',
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      bucket,
      key,
    };
  }
  let dump: Record<string, Record<string, string>>;
  try {
    dump = JSON.parse(
      execFileSync('rclone', ['config', 'dump'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    );
  } catch {
    throw new Error(
      'could not read the rclone config (rclone config dump); set R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_ENDPOINT instead'
    );
  }
  const conf = dump[remote];
  if (!conf || conf.type !== 's3' || !conf.access_key_id || !conf.secret_access_key || !conf.endpoint) {
    throw new Error(`rclone remote "${remote}" is not an s3 remote with access_key_id, secret_access_key and endpoint`);
  }
  return {
    endpoint: conf.endpoint.startsWith('http') ? conf.endpoint : `https://${conf.endpoint}`,
    region: conf.region || 'auto',
    accessKeyId: conf.access_key_id,
    secretAccessKey: conf.secret_access_key,
    bucket,
    key,
  };
}

export function parseCliArgs(argv: string[]): Record<string, string | true> {
  const args: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument: ${a}`);
    const name = a.slice(2);
    if (name === 'abort') args.abort = true;
    else {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${a} needs a value`);
      args[name] = value;
    }
  }
  for (const required of ['file', 'bucket', 'key']) {
    if (typeof args[required] !== 'string') throw new Error(`--${required} is required`);
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const file = args.file as string;
  const target = resolveTarget(
    typeof args.remote === 'string' ? args.remote : 'r2',
    args.bucket as string,
    args.key as string
  );
  const statePath = typeof args.state === 'string' ? args.state : `${file}.upload-state.json`;
  if (args.abort) {
    console.log(
      (await abortRecordedUpload(statePath, target)) ? 'Aborted the recorded upload.' : 'No recorded upload.'
    );
    return;
  }
  await uploadResumable({
    file,
    target,
    statePath,
    partSize: parseSize(typeof args['part-size'] === 'string' ? args['part-size'] : '128M'),
    concurrency: Number(typeof args.concurrency === 'string' ? args.concurrency : 8),
    bwlimit: typeof args.bwlimit === 'string' ? args.bwlimit : undefined,
    contentType: typeof args['content-type'] === 'string' ? args['content-type'] : undefined,
    cacheControl: typeof args['cache-control'] === 'string' ? args['cache-control'] : undefined,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    console.error(`Error: ${(error as Error).message}`);
    process.exit(1);
  });
}
