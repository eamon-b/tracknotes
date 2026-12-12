// @vitest-environment node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_PARTS,
  MIN_PART_SIZE,
  RateLimiter,
  completeBody,
  objectUrl,
  parseBwSchedule,
  parseCliArgs,
  parseListParts,
  parseRate,
  parseSize,
  partRange,
  planParts,
  signV4,
  stateMatches,
  uploadResumable,
  type S3Target,
  type UploadState,
} from './upload-resumable.js';

const MiB = 1024 * 1024;

describe('signV4', () => {
  // AWS's worked example: "GET Object" in "Signature Calculations for the
  // Authorization Header" (S3 API reference, SigV4 examples).
  it('matches the published S3 example signature', () => {
    const headers = signV4({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      headers: { range: 'bytes=0-9' },
      payloadSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      date: new Date('2013-05-24T00:00:00Z'),
    });
    expect(headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    );
    expect(headers['x-amz-date']).toBe('20130524T000000Z');
  });
});

describe('sizes and rates', () => {
  it('parses rclone-style binary sizes', () => {
    expect(parseSize('128M')).toBe(128 * MiB);
    expect(parseSize('128Mi')).toBe(128 * MiB);
    expect(parseSize('128m')).toBe(128 * MiB);
    expect(parseSize('1.5G')).toBe(1.5 * 1024 * MiB);
    expect(parseSize('4096')).toBe(4096);
    expect(() => parseSize('fast')).toThrow(/not a size/);
  });

  it('treats "off" as no limit', () => {
    expect(parseRate('off')).toBeNull();
    expect(parseRate('1M')).toBe(MiB);
  });

  it('reads a single rate or a timetable that wraps at midnight', () => {
    expect(parseBwSchedule(undefined)(new Date())).toBeNull();
    expect(parseBwSchedule('2M')(new Date())).toBe(2 * MiB);
    const at = (h: number, m = 0): Date => new Date(2026, 11, 12, h, m);
    const table = parseBwSchedule('23:00,off 08:00,1M');
    expect(table(at(7, 59))).toBeNull(); // still the 23:00 entry from the night before
    expect(table(at(8))).toBe(MiB);
    expect(table(at(22, 59))).toBe(MiB);
    expect(table(at(23, 30))).toBeNull();
    expect(() => parseBwSchedule('8am,1M 23:00,off')).toThrow(/bad --bwlimit entry/);
  });
});

describe('RateLimiter', () => {
  it('lets a second of traffic through, then paces to the rate', async () => {
    const limiter = new RateLimiter(() => 1000);
    const start = Date.now();
    await limiter.take(1000); // within the burst
    expect(Date.now() - start).toBeLessThan(100);
    await limiter.take(400); // 1.4 s of traffic at 1000 B/s: ~0.4 s wait
    expect(Date.now() - start).toBeGreaterThanOrEqual(350);
  });

  it('does not wait when the limit is off', async () => {
    const limiter = new RateLimiter(() => null);
    const start = Date.now();
    await limiter.take(1e12);
    expect(Date.now() - start).toBeLessThan(50);
  });
});

describe('planParts / partRange', () => {
  it('keeps the requested size when it fits in 10,000 parts', () => {
    expect(planParts(613e9, 128 * MiB)).toEqual({ partSize: 128 * MiB, count: Math.ceil(613e9 / (128 * MiB)) });
  });

  it('raises the part size to a whole MiB when it would not fit', () => {
    const { partSize, count } = planParts(613e9, 32 * MiB);
    expect(count).toBeLessThanOrEqual(MAX_PARTS);
    expect(partSize % MiB).toBe(0);
    expect(partSize).toBeGreaterThan(32 * MiB);
  });

  it('never goes below S3 minimum part size', () => {
    expect(planParts(100, 1).partSize).toBe(MIN_PART_SIZE);
    expect(planParts(0, 128 * MiB).count).toBe(1);
  });

  it('gives each part its byte range, the last one short', () => {
    expect(partRange(1, 10, 25)).toEqual({ start: 0, end: 10 });
    expect(partRange(3, 10, 25)).toEqual({ start: 20, end: 25 });
  });
});

describe('S3 XML', () => {
  it('parses a ListParts page and its continuation', () => {
    const xml =
      '<ListPartsResult><IsTruncated>true</IsTruncated><NextPartNumberMarker>2</NextPartNumberMarker>' +
      '<Part><PartNumber>1</PartNumber><ETag>&quot;aa&quot;</ETag><Size>5</Size></Part>' +
      '<Part><PartNumber>2</PartNumber><ETag>"bb"</ETag><Size>5</Size></Part></ListPartsResult>';
    expect(parseListParts(xml)).toEqual({
      parts: [
        { part: 1, etag: '"aa"', size: 5 },
        { part: 2, etag: '"bb"', size: 5 },
      ],
      next: 2,
    });
    expect(parseListParts('<ListPartsResult><IsTruncated>false</IsTruncated></ListPartsResult>').next).toBeNull();
  });

  it('builds the completion body in part order', () => {
    expect(
      completeBody(
        new Map([
          [2, '"b"'],
          [1, '"a"'],
        ])
      )
    ).toBe(
      '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"a"</ETag></Part>' +
        '<Part><PartNumber>2</PartNumber><ETag>"b"</ETag></Part></CompleteMultipartUpload>'
    );
  });

  it('encodes keys path-style, keeping slashes', () => {
    expect(
      objectUrl('https://acct.r2.cloudflarestorage.com/', 'aus-map-data', 'contours/world ok.pmtiles', '?uploads=')
    ).toBe('https://acct.r2.cloudflarestorage.com/aus-map-data/contours/world%20ok.pmtiles?uploads=');
  });
});

describe('stateMatches', () => {
  const base: UploadState = {
    version: 1,
    bucket: 'b',
    key: 'k',
    size: 10,
    mtimeMs: 5,
    partSize: 6,
    uploadId: 'u',
    parts: {},
  };
  const target = { bucket: 'b', key: 'k', size: 10, mtimeMs: 5, partSize: 6 };
  it('resumes only the same file, part size and target', () => {
    expect(stateMatches(base, target)).toBe(true);
    expect(stateMatches(base, { ...target, mtimeMs: 6 })).toBe(false);
    expect(stateMatches(base, { ...target, size: 11 })).toBe(false);
    expect(stateMatches(base, { ...target, partSize: 7 })).toBe(false);
    expect(stateMatches(base, { ...target, key: 'other' })).toBe(false);
    expect(stateMatches({ ...base, uploadId: '' }, target)).toBe(false);
  });
});

describe('parseCliArgs', () => {
  it('needs file, bucket and key', () => {
    expect(parseCliArgs(['--file', 'f', '--bucket', 'b', '--key', 'k', '--abort'])).toEqual({
      file: 'f',
      bucket: 'b',
      key: 'k',
      abort: true,
    });
    expect(() => parseCliArgs(['--file', 'f'])).toThrow(/--bucket is required/);
    expect(() => parseCliArgs(['--file'])).toThrow(/needs a value/);
  });
});

// --- End to end against a fake S3 (the multipart subset R2 implements) ---

interface FakeS3 {
  url: string;
  uploads: Map<string, Map<number, Buffer>>;
  objects: Map<string, Buffer>;
  partPuts: number[];
  aborted: string[];
  /** Return true to drop the connection for this part upload. */
  failPart: (part: number) => boolean;
  close: () => Promise<void>;
}

async function startFakeS3(): Promise<FakeS3> {
  const fake = {
    uploads: new Map<string, Map<number, Buffer>>(),
    objects: new Map<string, Buffer>(),
    partPuts: [] as number[],
    aborted: [] as string[],
    failPart: (_part: number) => false,
  } as FakeS3;
  let nextId = 1;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? '/', 'http://x');
      const key = decodeURIComponent(url.pathname);
      const uploadId = url.searchParams.get('uploadId');
      const send = (status: number, text = '', headers: Record<string, string> = {}): void => {
        res.writeHead(status, headers);
        res.end(text);
      };
      if (!String(req.headers.authorization ?? '').startsWith('AWS4-HMAC-SHA256 Credential=key/')) return send(403);
      if (req.method === 'POST' && url.searchParams.has('uploads')) {
        const id = `upload-${nextId++}`;
        fake.uploads.set(id, new Map());
        return send(200, `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
      }
      const upload = uploadId ? fake.uploads.get(uploadId) : undefined;
      if (uploadId && !upload) return send(404, '<Error><Code>NoSuchUpload</Code></Error>');
      if (req.method === 'PUT' && upload) {
        const part = Number(url.searchParams.get('partNumber'));
        fake.partPuts.push(part);
        if (fake.failPart(part)) return req.socket.destroy();
        const sha = crypto.createHash('sha256').update(body).digest('hex');
        if (sha !== req.headers['x-amz-content-sha256'])
          return send(400, '<Error><Code>XAmzContentSHA256Mismatch</Code></Error>');
        upload.set(part, body);
        return send(200, '', { etag: `"${crypto.createHash('md5').update(body).digest('hex')}"` });
      }
      if (req.method === 'GET' && upload) {
        const marker = Number(url.searchParams.get('part-number-marker') ?? 0);
        const max = Number(url.searchParams.get('max-parts') ?? 1000);
        const all = [...upload.entries()].sort(([a], [b]) => a - b).filter(([n]) => n > marker);
        const page = all.slice(0, Math.min(max, 2)); // tiny pages, to exercise paging
        const truncated = all.length > page.length;
        const parts = page
          .map(
            ([n, b]) =>
              `<Part><PartNumber>${n}</PartNumber><ETag>&quot;${crypto.createHash('md5').update(b).digest('hex')}&quot;</ETag><Size>${b.length}</Size></Part>`
          )
          .join('');
        return send(
          200,
          `<ListPartsResult><IsTruncated>${truncated}</IsTruncated>` +
            (truncated ? `<NextPartNumberMarker>${page[page.length - 1][0]}</NextPartNumberMarker>` : '') +
            `${parts}</ListPartsResult>`
        );
      }
      if (req.method === 'POST' && upload) {
        const order = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map(m => Number(m[1]));
        if (order.some(n => !upload.has(n))) return send(400, '<Error><Code>InvalidPart</Code></Error>');
        fake.objects.set(key, Buffer.concat(order.map(n => upload.get(n)!)));
        fake.uploads.delete(uploadId!);
        return send(200, '<CompleteMultipartUploadResult><ETag>"x"</ETag></CompleteMultipartUploadResult>');
      }
      if (req.method === 'DELETE' && upload) {
        fake.uploads.delete(uploadId!);
        fake.aborted.push(uploadId!);
        return send(204);
      }
      if (req.method === 'HEAD') {
        const object = fake.objects.get(key);
        return object ? send(200, '', { 'content-length': String(object.length) }) : send(404);
      }
      send(400);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise(resolve => server.close(() => resolve()));
  return fake;
}

describe('uploadResumable (fake S3)', () => {
  let dir: string;
  let fake: FakeS3;
  let file: string;
  let statePath: string;
  let target: S3Target;
  const quiet = (): void => {};

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-resumable-'));
    file = path.join(dir, 'world.pmtiles');
    statePath = `${file}.upload-state.json`;
    fs.writeFileSync(file, crypto.randomBytes(5 * MIN_PART_SIZE + 12345)); // 6 parts, the last short
    fake = await startFakeS3();
    target = {
      endpoint: fake.url,
      region: 'auto',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      bucket: 'bucket',
      key: 'contours/world.pmtiles',
    };
  });

  afterEach(async () => {
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const opts = () => ({ file, target, statePath, partSize: MIN_PART_SIZE, concurrency: 3, backoffMs: 1, log: quiet });

  it('uploads every part, completes, checks the size and drops its state', async () => {
    await uploadResumable(opts());
    expect(fake.objects.get('/bucket/contours/world.pmtiles')!.equals(fs.readFileSync(file))).toBe(true);
    expect([...fake.partPuts].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it('retries a dropped part', async () => {
    let dropped = false;
    fake.failPart = part => part === 4 && !dropped && (dropped = true);
    await uploadResumable(opts());
    expect(fake.partPuts.filter(p => p === 4)).toHaveLength(2);
    expect(fake.objects.get('/bucket/contours/world.pmtiles')!.equals(fs.readFileSync(file))).toBe(true);
  });

  it('resumes after a run that died: only the missing parts are sent again', async () => {
    fake.failPart = part => part >= 4;
    await expect(uploadResumable({ ...opts(), concurrency: 1, retries: 2 })).rejects.toThrow();
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8')) as UploadState;
    expect(Object.keys(saved.parts).sort()).toEqual(['1', '2', '3']);

    fake.failPart = () => false;
    fake.partPuts.length = 0;
    await uploadResumable(opts());
    expect([...fake.partPuts].sort()).toEqual([4, 5, 6]);
    expect(fake.uploads.size).toBe(0);
    expect(fake.objects.get('/bucket/contours/world.pmtiles')!.equals(fs.readFileSync(file))).toBe(true);
  });

  it('trusts the bucket over the state file', async () => {
    fake.failPart = part => part >= 3;
    await expect(uploadResumable({ ...opts(), concurrency: 1, retries: 1 })).rejects.toThrow();
    // The state claims a part the bucket never stored: it must be sent again.
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8')) as UploadState;
    saved.parts['5'] = '"bogus"';
    fs.writeFileSync(statePath, JSON.stringify(saved));

    fake.failPart = () => false;
    fake.partPuts.length = 0;
    await uploadResumable(opts());
    expect([...fake.partPuts].sort()).toEqual([3, 4, 5, 6]);
  });

  it('starts again when the recorded upload is gone from the bucket', async () => {
    fake.failPart = part => part >= 2;
    await expect(uploadResumable({ ...opts(), concurrency: 1, retries: 1 })).rejects.toThrow();
    fake.uploads.clear(); // expired

    fake.failPart = () => false;
    fake.partPuts.length = 0;
    await uploadResumable(opts());
    expect([...fake.partPuts].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('aborts the old upload and starts again when the file changed', async () => {
    fake.failPart = part => part >= 2;
    await expect(uploadResumable({ ...opts(), concurrency: 1, retries: 1 })).rejects.toThrow();
    const oldId = (JSON.parse(fs.readFileSync(statePath, 'utf8')) as UploadState).uploadId;
    fs.writeFileSync(file, crypto.randomBytes(3 * MIN_PART_SIZE));

    fake.failPart = () => false;
    await uploadResumable(opts());
    expect(fake.aborted).toEqual([oldId]);
    expect(fake.objects.get('/bucket/contours/world.pmtiles')!.equals(fs.readFileSync(file))).toBe(true);
  });
});
