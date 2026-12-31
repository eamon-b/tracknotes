/**
 * Cloudflare Worker for serving vector tiles from PMTiles on R2.
 *
 * URL pattern: /{source}/{z}/{x}/{y}.pbf
 * Example:     /world/12/3750/2520.pbf
 *
 * Each source name maps to one PMTiles archive in R2 (see sources.ts). Deployed
 * twice: the public contour dataset, and the app's own basemap (`[env.app]`).
 */

import { EtagMismatch, PMTiles, RangeResponse, ResolvedValueCache, Source } from 'pmtiles';
import { overlayFor, readOverlay } from './overlay';
import { healthSummary, isKnownSource, resolveSourceConfig, type SourceConfig, type SourceVars } from './sources';
import { matchesEtag, tileEtag } from './etag';
import { parseTilePath } from './tile-path';

interface Env extends SourceVars {
  TILES_BUCKET: R2Bucket;
  ALLOWED_ORIGIN?: string; // unset (`*`) in production: the tile endpoint is public (README)
}

/** How long a browser may reuse a CORS preflight result. */
const PREFLIGHT_MAX_AGE = 86400;

/** For a source's tile served because the overlay over it could not be read; never edge-cached. */
const STAND_IN_CACHE_CONTROL = 'public, max-age=300';

function corsHeaders(env: Env): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range',
  };
}

/** Append a field to Vary without duplicating one that is already listed. */
function addVary(headers: Headers, field: string): void {
  const existing = headers.get('Vary');
  if (!existing) {
    headers.set('Vary', field);
    return;
  }
  const alreadyListed = existing.split(',').some((value) => value.trim().toLowerCase() === field.toLowerCase());
  if (!alreadyListed) headers.set('Vary', `${existing}, ${field}`);
}

/**
 * Attach CORS headers to a response at the very last moment, immediately
 * before it leaves the Worker.
 *
 * This ordering is load-bearing now that tile responses are stored in
 * `caches.default`. That cache is keyed by URL alone, so an entry stored *with*
 * an Access-Control-Allow-Origin header would be replayed verbatim to every
 * later requester of the same URL. Keeping CORS out of the stored entry means:
 *   - the cached bytes are origin-agnostic, so no origin can ever be served
 *     another origin's ACAO out of the shared edge cache;
 *   - changing the ALLOWED_ORIGIN var takes effect immediately instead of
 *     after the cached entries expire.
 * `Vary: Origin` is still emitted (when ALLOWED_ORIGIN is configured) so that
 * downstream shared caches — browsers, proxies, any future CDN in front of
 * this Worker — know the response is origin-dependent and do not make the same
 * mistake.
 *
 * Also strips the body for HEAD, so upstream code can build one full-bodied
 * response and let this decide what actually goes on the wire. Likewise a tile
 * the client already holds (`If-None-Match`) goes out as a bodyless 304, whose
 * Cache-Control lets the client go on using its copy.
 */
function finalize(response: Response, env: Env, request: Request, edgeCacheStatus?: 'HIT' | 'MISS'): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(corsHeaders(env))) {
    headers.set(name, value);
  }
  if (env.ALLOWED_ORIGIN) addVary(headers, 'Origin');
  if (edgeCacheStatus) headers.set('X-Edge-Cache', edgeCacheStatus);

  if (response.status === 200 && matchesEtag(request.headers.get('If-None-Match'), headers.get('ETag'))) {
    return new Response(null, { status: 304, headers });
  }

  const bodyless = request.method === 'HEAD' || response.status === 204;
  return new Response(bodyless ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * R2-backed source for the pmtiles library.
 * Reads byte ranges from the R2 object.
 */
class R2Source implements Source {
  private bucket: R2Bucket;
  private key: string;

  constructor(bucket: R2Bucket, key: string) {
    this.bucket = bucket;
    this.key = key;
  }

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal, expectedEtag?: string): Promise<RangeResponse> {
    if (signal?.aborted) {
      throw new Error('Tile range request was aborted');
    }

    const obj = await this.bucket.get(this.key, {
      range: { offset, length },
    });

    if (!obj) {
      throw new Error(`R2 object not found: ${this.key}`);
    }

    if (expectedEtag && obj.etag !== expectedEtag) {
      throw new EtagMismatch(`R2 object changed while reading ${this.key}: expected ${expectedEtag}, got ${obj.etag}`);
    }

    const data = await obj.arrayBuffer();
    if (data.byteLength !== length) {
      throw new Error(
        `Incomplete R2 range for ${this.key}: requested ${length} bytes at ${offset}, received ${data.byteLength}`
      );
    }

    return {
      data: data,
      etag: obj.etag,
      cacheControl: obj.httpMetadata?.cacheControl,
      expires: obj.httpMetadata?.cacheExpiry?.toISOString(),
    };
  }
}

// Cache PMTiles instances per archive key, per isolate lifetime, so sources
// that alias one archive share its directory cache.
const pmtilesInstances = new Map<string, PMTiles>();

function getPMTiles(bucket: R2Bucket, key: string): PMTiles {
  let instance = pmtilesInstances.get(key);
  if (!instance) {
    const r2Source = new R2Source(bucket, key);
    // Cloudflare Workers cannot reuse pending I/O promises across requests.
    // ResolvedValueCache stores only completed values and is the cache PMTiles
    // provides specifically for runtimes with that restriction.
    //
    // Its default of 100 entries is deliberately not raised. An entry is the
    // header or one decoded directory, and the leaf directories are large:
    // world.pmtiles (2026-10) has 231.6 M tile entries in 2,917 leaves, about
    // 79,000 entries and 140 KB gzipped each, which decode to roughly 5-7 MB of
    // Entry objects per leaf. An isolate has 128 MB, so the count is not what
    // bounds this cache; memory is, after a dozen or so distinct leaves.
    instance = new PMTiles(r2Source, new ResolvedValueCache());
    pmtilesInstances.set(key, instance);
  }
  return instance;
}

interface SourceHealth {
  ok: boolean;
  error?: string;
  archive?: { key: string; size: number; etag: string };
  tiles?: {
    minZoom: number;
    maxZoom: number;
    minLon: number;
    minLat: number;
    maxLon: number;
    maxLat: number;
  };
}

/**
 * Probe one archive. Never throws. `sources` are the source names that serve
 * it, for the log line.
 *
 * The size and etag come from a fresh R2 head(); the zoom range and bounds from
 * the isolate's cached PMTiles header. When the archive has been re-uploaded
 * since that header was read, the two would describe different archives, so a
 * header whose etag differs from the object's is dropped and read again.
 */
async function archiveHealth(env: Env, key: string, sources: string[]): Promise<SourceHealth> {
  try {
    const object = await env.TILES_BUCKET.head(key);
    if (!object) {
      return { ok: false, error: 'Archive not found' };
    }

    let header = await getPMTiles(env.TILES_BUCKET, key).getHeader();
    if (header.etag && header.etag !== object.etag) {
      pmtilesInstances.delete(key);
      header = await getPMTiles(env.TILES_BUCKET, key).getHeader();
    }
    return {
      ok: true,
      archive: {
        key,
        size: object.size,
        etag: object.etag,
      },
      tiles: {
        minZoom: header.minZoom,
        maxZoom: header.maxZoom,
        minLon: header.minLon,
        minLat: header.minLat,
        maxLon: header.maxLon,
        maxLat: header.maxLat,
      },
    };
  } catch (error) {
    pmtilesInstances.delete(key);
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`Health check failed for ${sources.join(', ')}: ${message}`);
    return { ok: false, error: message };
  }
}

/**
 * Health check. Never edge-cached (Cache-Control: no-store) — it exists to
 * report the *current* state of the R2 archives.
 *
 * The top-level shape still describes the default source exactly as it always
 * did, so existing consumers keep working; `sources` adds the per-source
 * breakdown (`healthSummary`).
 *
 * Returns a CORS-free response; the caller runs it through finalize().
 */
async function healthResponse(env: Env, config: SourceConfig): Promise<Response> {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  };

  // Aliases share an archive (`contours` and `world`): probe each key once and
  // give every source that serves it the same answer.
  const namesByKey = new Map<string, string[]>();
  for (const [name, key] of Object.entries(config.sources)) {
    namesByKey.set(key, [...(namesByKey.get(key) ?? []), name]);
  }
  const healthByKey = new Map(
    await Promise.all([...namesByKey].map(async ([key, names]) => [key, await archiveHealth(env, key, names)] as const))
  );
  const sources: Record<string, SourceHealth> = {};
  for (const [name, key] of Object.entries(config.sources)) {
    sources[name] = healthByKey.get(key)!;
  }

  // An overlay never decides the status: without it the source still answers.
  const overlays: Record<string, SourceHealth> = {};
  for (const { key, sources: names } of config.overlays) {
    overlays[key] = await archiveHealth(env, key, [...names]);
  }

  const { status, body } = healthSummary(config, sources);
  return new Response(JSON.stringify(config.overlays.length > 0 ? { ...body, overlays } : body), { status, headers });
}

/**
 * True when an error means the cached PMTiles directory/header no longer
 * matches the R2 object (i.e. the archive was re-uploaded).
 *
 * pmtiles v4 exports `EtagMismatch`, so `instanceof` is the primary signal.
 * The message fallback only guards against a duplicated pmtiles copy in the
 * bundle producing a structurally identical error that fails `instanceof`.
 */
function isEtagMismatch(error: unknown): boolean {
  if (error instanceof EtagMismatch) return true;
  return error instanceof Error && (error.constructor?.name === 'EtagMismatch' || /etag/i.test(error.message));
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Handle CORS preflight. Max-Age lets the browser skip the preflight for
    // subsequent tile requests in the same origin/method/header combination.
    if (request.method === 'OPTIONS') {
      return finalize(
        new Response(null, {
          status: 204,
          headers: { 'Access-Control-Max-Age': String(PREFLIGHT_MAX_AGE) },
        }),
        env,
        request
      );
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return finalize(new Response('Method not allowed', { status: 405 }), env, request);
    }

    // Throws on a bad `[env.*]` config, so the mistake shows on every request.
    const config = resolveSourceConfig(env);

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return finalize(await healthResponse(env, config), env, request);
    }

    const tile = parseTilePath(url.pathname);

    if (!tile) {
      return finalize(new Response('Not found. Use: /{source}/{z}/{x}/{y}.pbf', { status: 404 }), env, request);
    }

    if (!isKnownSource(config, tile.source)) {
      return finalize(new Response(`Unknown source: ${tile.source}`, { status: 404 }), env, request);
    }
    const archiveKey = config.sources[tile.source];

    // --- Edge cache -------------------------------------------------------
    //
    // NOTE: `caches.default` is a NO-OP on *.workers.dev — that cache lives at
    // the zone level and workers.dev is a shared zone, so put/match silently do
    // nothing there. Each deployment answers only on its custom domain
    // (`workers_dev = false`), where the code below is live.
    //
    // Staleness tradeoff: tiles are immutable for the lifetime of an archive
    // build, but an archive can be re-uploaded. The R2 side of that is
    // handled by the EtagMismatch retry below; the edge side is not. After a
    // re-upload, edge entries can serve pre-upload tiles for up to their
    // max-age (86400s / 24h). That is the accepted tradeoff — contour geometry
    // changes rarely and never urgently, so we deliberately do not build purge
    // machinery. To force a flush, bump the archive key/URL path or purge the
    // zone cache manually.
    const cache = caches.default;

    // Cache keyed by URL only — the full pathname, which already includes the
    // `{source}` segment, so serving multiple sources needs no cache changes.
    // Normalize away the query string: the response depends solely on the path,
    // so leaving the query in would let `?cachebust=N` mint unbounded distinct
    // entries for byte-identical bytes.
    // Always a GET key — cache.put() rejects non-GET requests, and this lets a
    // HEAD be served from (and populate) the same entry a GET uses.
    const cacheKey = new Request(`${url.origin}${url.pathname}`, { method: 'GET' });

    const cached = await cache.match(cacheKey);
    if (cached) {
      // finalize() attaches CORS and drops the body for HEAD.
      return finalize(cached, env, request, 'HIT');
    }

    // Empty results are stable for the lifetime of an archive build, so let
    // clients cache them like populated tiles instead of re-asking on every pan.
    const emptyTileHeaders = (): Record<string, string> => ({
      'Cache-Control': 'public, max-age=86400',
    });

    // Builds the full-bodied, CORS-free response. Full-bodied even for HEAD, so
    // a HEAD miss stores a usable entry rather than poisoning the cache with an
    // empty body; finalize() strips the body on the way out.
    const tileResponse = async (data: ArrayBuffer | null | undefined): Promise<Response> => {
      if (!data || data.byteLength === 0) {
        // Empty tile (ocean, no data for this area)
        return new Response(null, { status: 204, headers: emptyTileHeaders() });
      }
      return new Response(data, {
        status: 200,
        // PMTiles.getZxy() has already decompressed the tile payload, so do not
        // attach the archive's Content-Encoding to these response bytes.
        headers: {
          'Content-Type': 'application/x-protobuf',
          'Cache-Control': 'public, max-age=86400',
          // Lets a client whose copy has aged out revalidate it instead of
          // downloading the same bytes again.
          ETag: await tileEtag(data),
        },
      });
    };

    const serveSource = async (): Promise<Response> => {
      const pmtiles = getPMTiles(env.TILES_BUCKET, archiveKey);

      // Check metadata for zoom range
      const header = await pmtiles.getHeader();
      if (tile.z < header.minZoom || tile.z > header.maxZoom) {
        return new Response(null, { status: 204, headers: emptyTileHeaders() });
      }

      return tileResponse((await pmtiles.getZxy(tile.z, tile.x, tile.y))?.data);
    };

    const overlay = overlayFor(config.overlays, tile);

    const serveTile = async (): Promise<Response> => {
      if (!overlay) return serveSource();
      try {
        const pmtiles = getPMTiles(env.TILES_BUCKET, overlay.key);
        const answer = await readOverlay(
          overlay,
          tile,
          async (z, x, y) => (await pmtiles.getZxy(z, x, y))?.data ?? null
        );
        if (answer !== null) return tileResponse(answer === 'empty' ? null : answer);
      } catch (error) {
        // The retry below reads a re-uploaded archive afresh.
        if (isEtagMismatch(error)) throw error;
        // A missing or unreadable overlay must not take the source's tiles with
        // it. Its stand-in is kept briefly, so the overlay is back in minutes.
        console.error(`Overlay ${overlay.key} failed: ${error instanceof Error ? error.message : String(error)}`);
        const response = await serveSource();
        response.headers.set('Cache-Control', STAND_IN_CACHE_CONTROL);
        return response;
      }
      return serveSource();
    };

    /**
     * Store a tile response at the edge, then hand it back for the wire.
     *
     * Only 200s are stored. 204 is deliberately skipped: it is not one of
     * Cloudflare's cacheable status codes (200/206/301/302/303/404/410 — "all
     * other status codes are not cached by default"), so a put() of a 204 is
     * not reliably retrievable, and faking one as a 200-with-sentinel just to
     * reconstruct it on read is more machinery than the win justifies. Empty
     * tiles still carry `Cache-Control: public, max-age=86400`, so browsers and
     * any downstream cache absorb the repeat traffic; on the Worker side an
     * empty tile is a directory lookup that the in-isolate ResolvedValueCache
     * usually answers with no R2 read at all.
     */
    const cacheAndFinalize = (response: Response): Response => {
      const isStandIn = response.headers.get('Cache-Control') === STAND_IN_CACHE_CONTROL;
      if (response.status === 200 && !isStandIn) {
        ctx.waitUntil(
          cache
            .put(cacheKey, response.clone())
            .catch((error: unknown) =>
              console.error(
                `Edge cache put failed for ${url.pathname}: ` + (error instanceof Error ? error.message : String(error))
              )
            )
        );
      }
      return finalize(response, env, request, 'MISS');
    };

    try {
      try {
        return cacheAndFinalize(await serveTile());
      } catch (firstError) {
        // Re-uploading an archive changes the R2 etag, and a PMTiles instance
        // cached from before the upload fails etag validation on its next range
        // read. Drop that source's cached instance and retry once so warm
        // isolates recover immediately instead of 500ing until recycled.
        //
        // Only etag mismatches justify this. The cached instance holds the warm
        // directory cache shared by every concurrent request in the isolate, so
        // evicting it on transient R2 blips or programming errors would turn one
        // failure into a thundering herd of cold directory re-reads.
        if (!isEtagMismatch(firstError)) throw firstError;

        pmtilesInstances.delete(archiveKey);
        if (overlay) pmtilesInstances.delete(overlay.key);
        console.warn(
          `Tile ${tile.source}/${tile.z}/${tile.x}/${tile.y}: retrying with fresh PMTiles instance after etag mismatch: ` +
            (firstError instanceof Error ? firstError.message : String(firstError))
        );
        return cacheAndFinalize(await serveTile());
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`Tile error ${tile.source}/${tile.z}/${tile.x}/${tile.y}: ${message}`);
      // Errors are never edge-cached — a transient R2 failure must not pin a
      // 500 to this tile URL for the next 24 hours.
      return finalize(new Response('Internal server error', { status: 500 }), env, request);
    }
  },
};
