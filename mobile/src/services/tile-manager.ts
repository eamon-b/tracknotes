/**
 * High-level tile management service.
 *
 * Wraps the lower-level tile-service functions with convenience methods
 * for checking download status, downloading, updating and deleting packs, and
 * building the offline style.
 */

import {
  getTrailTileStatus,
  downloadTrailTiles,
  deleteTrailTiles,
  checkForTileUpdate,
  clearMbtilesValidationCache,
  provisionGlyphs,
  buildOfflineStyle,
  validateMbtilesCached,
  packHasContours,
  packHasCanopy,
  buildTopo50PackBase,
  rasterPackUrl,
  fetchRemoteManifest,
  freeSpaceBytes,
  keptDownloadBytes,
  type TrailTileStatus,
  type DownloadOptions,
} from './tile-service';
import type { NzTopo50SectionPack } from '@lib/nz-topo50';
import type { TileManifest } from '@lib/types';
import type { MapBasemap, MapTheme, Topo50Drawn } from '../features/map/map-style';
import { addTopo50Layer, addTopo50PackLayer } from './nz-topo50-style';

/**
 * What `getOfflineStyle` actually managed to resolve.
 *
 * The offline basemap can degrade in two ways and the user has to be told
 * about both, so the result is structured rather than "a style or null":
 * `null` means the offline basemap is unusable (absent, or base.mbtiles failed
 * validation) and the caller must fall back to the online style; a result with
 * `contoursDropped` means the map renders offline but without contour lines.
 */
export interface OfflineStyleResult {
  /** MapLibre style document referencing this trail's on-disk mbtiles. */
  style: object;
  /** True when contours.mbtiles failed validation and its layers were dropped. */
  contoursDropped: boolean;
  /** Validation failure detail, present only when the style is degraded. */
  reason?: string;
  /** Which NZ Topo50 the style draws (null: none). */
  topo50: Topo50Drawn;
  /**
   * What Topo50 layers the style holds, for the map's remount key: e.g.
   * `online+pack:north`; empty when none.
   */
  topo50Key: string;
}

/** What to draw over (or instead of) the vector pack. */
export interface OfflineStyleOptions {
  /** The background map the hiker picked (default `'default'`). */
  basemap?: MapBasemap;
  /**
   * Whether the phone has a connection. The LINZ tiles are only added when it
   * does: offline, MapLibre would fill their layer from cached lower-zoom tiles
   * scaled up, a blur over the whole map instead of the pack under it.
   */
  online?: boolean;
  /** The trail's Topo50 section packs (`@lib/nz-topo50` `nzTopo50Packs`). */
  topo50Sections?: readonly NzTopo50SectionPack[];
  /** Of those, the ones to draw (`map-style` `planBaseMap`). */
  topo50PackIds?: readonly string[];
}

export class TileManager {
  /** Check if a trail's tiles have been downloaded for offline use */
  isTrailDownloaded(trailId: string): boolean {
    return getTrailTileStatus(trailId).complete;
  }

  /** Get the tile status for a specific trail */
  getTrailStatus(trailId: string): TrailTileStatus {
    return getTrailTileStatus(trailId);
  }

  /** Download tiles for a trail */
  async downloadTrail(trailId: string, baseUrl: string, options?: DownloadOptions): Promise<void> {
    return downloadTrailTiles(trailId, baseUrl, options);
  }

  /** Check if newer tiles are available on the server */
  async checkForUpdate(trailId: string, baseUrl: string) {
    return checkForTileUpdate(trailId, baseUrl);
  }

  /** A pack's served manifest (for its size before a download), or null. */
  async getRemoteManifest(trailId: string, baseUrl: string): Promise<TileManifest | null> {
    return fetchRemoteManifest(trailId, baseUrl);
  }

  /** Bytes an interrupted download left for the next one to carry on from. */
  getKeptDownloadBytes(trailId: string): number {
    return keptDownloadBytes(trailId);
  }

  /** Free storage on the phone, or null when it cannot be told (iOS). */
  getFreeSpaceBytes(): number | null {
    return freeSpaceBytes();
  }

  /** Delete downloaded tiles for a trail */
  deleteTrail(trailId: string): void {
    deleteTrailTiles(trailId);
  }

  /**
   * Drop cached mbtiles validation results (all trails, or one trail's files).
   * Call at any transition that rewrites tiles on disk so the next style build
   * re-validates instead of trusting a stale verdict.
   */
  clearValidationCache(trailId?: string): void {
    clearMbtilesValidationCache(trailId);
  }

  /**
   * Build a MapLibre style for offline rendering if tiles are available.
   *
   * Returns what actually resolved (see OfflineStyleResult), or `null` when the
   * offline basemap is unusable — not downloaded, or base.mbtiles failed
   * validation — in which case the caller must fall back to the online style.
   * Provisions glyph fonts as a side effect.
   *
   * Every mbtiles file is structurally validated before being referenced:
   * handing MapLibre a corrupt or empty mbtiles source aborts the process
   * natively (std::stoi in MBTilesFileSource), which no JS error boundary
   * can catch. An invalid basemap falls back to the online style (null);
   * invalid contours degrade to a style without contour layers, and invalid
   * canopy (optional, unreported) to a style without canopy. The first two are
   * degradations the user paid for and should be told about, so the reason is
   * returned as well as logged.
   *
   * `theme` picks the basemap palette (default light); the guide map passes the
   * app theme so the offline map is dark in a dark app.
   *
   * `packId` null skips the vector pack (not downloaded, or being rewritten).
   *
   * With `basemap` `'nz-topo50'` (services/nz-topo50-style):
   *  - every downloaded section pack in `topo50PackIds` that validates is drawn
   *    on top, online or not: it is the same map without the data;
   *  - online, the LINZ tiles are drawn under them over all of New Zealand,
   *    so the map off a pack's corridor, and on an island not downloaded, is
   *    Topo50 as it would be with no pack (or over the vector pack when no
   *    section is usable);
   *  - offline, no LINZ layer at all (see {@link OfflineStyleOptions.online});
   *  - section packs with no vector pack draw on the offline template's
   *    background (`'pack-only'`).
   * A section pack that fails validation is left out and logged, like
   * damaged contours; the rest of the map is unaffected.
   */
  async getOfflineStyle(
    packId: string | null,
    theme: MapTheme = 'light',
    options: OfflineStyleOptions = {},
  ): Promise<OfflineStyleResult | null> {
    const { basemap = 'default', online = false } = options;
    const vector = packId ? await this.getPackStyle(packId, theme) : null;
    if (basemap !== 'nz-topo50') return vector;

    const sections = options.topo50Sections ?? [];
    const wanted = new Set(options.topo50PackIds ?? []);
    const ready: NzTopo50SectionPack[] = [];
    for (const section of sections) {
      if (!wanted.has(section.packId) || !this.isTrailDownloaded(section.packId)) continue;
      const check = await validateMbtilesCached(section.packId, 'topo50.mbtiles');
      if (!check.ok) {
        console.warn(
          `[tile-manager] topo50.mbtiles for "${section.packId}" failed validation ` +
            `(${check.reason}); leaving NZ Topo50 ${section.name} off the map. Re-download it.`,
        );
        continue;
      }
      ready.push(section);
    }

    if (ready.length === 0) {
      if (!vector) return null;
      if (!online) return vector;
      addTopo50Layer(vector.style as Parameters<typeof addTopo50Layer>[0], theme);
      return { ...vector, topo50: 'online', topo50Key: 'online' };
    }

    const style = (vector?.style ??
      buildTopo50PackBase(await provisionGlyphs(), theme)) as Parameters<typeof addTopo50Layer>[0];
    // Online, the LINZ layer goes under the packs over all of New Zealand: a
    // pack holds only the corridor, so off it (or on an island not downloaded)
    // LINZ is what draws Topo50. Where a pack has the tile it is drawn on top.
    const key: string[] = [];
    if (online) {
      addTopo50Layer(style, theme);
      key.push('online');
    }
    for (const section of ready) {
      addTopo50PackLayer(style, theme, {
        section: section.section,
        url: rasterPackUrl(section.packId),
      });
      key.push(`pack:${section.section}`);
    }
    return {
      style,
      contoursDropped: vector?.contoursDropped ?? false,
      reason: vector?.reason,
      topo50: vector ? 'pack' : 'pack-only',
      topo50Key: key.join('+'),
    };
  }

  private async getPackStyle(trailId: string, theme: MapTheme): Promise<OfflineStyleResult | null> {
    if (!this.isTrailDownloaded(trailId)) return null;

    const base = await validateMbtilesCached(trailId, 'base.mbtiles');
    if (!base.ok) {
      console.warn(
        `[tile-manager] base.mbtiles for "${trailId}" failed validation (${base.reason}); ` +
          'falling back to online style. Re-download the offline maps for this trail.',
      );
      return null;
    }

    // A base-only corridor pack has no contours by design (none existed along
    // the route): render it without them, and report nothing dropped.
    const wantsContours = packHasContours(trailId);
    const contours: { ok: boolean; reason?: string } = wantsContours
      ? await validateMbtilesCached(trailId, 'contours.mbtiles')
      : { ok: false };
    if (wantsContours && !contours.ok) {
      console.warn(
        `[tile-manager] contours.mbtiles for "${trailId}" failed validation (${contours.reason}); ` +
          'rendering offline map without contours. Re-download the offline maps for this trail.',
      );
    }

    // Canopy is optional and never reported: a pack without it (older, or a
    // route with none) or with a bad one just draws OSM forest instead.
    let includeCanopy = false;
    if (packHasCanopy(trailId)) {
      const canopy = await validateMbtilesCached(trailId, 'canopy.mbtiles');
      includeCanopy = canopy.ok;
      if (!canopy.ok) {
        console.warn(
          `[tile-manager] canopy.mbtiles for "${trailId}" failed validation (${canopy.reason}); ` +
            'rendering offline map without tree canopy.',
        );
      }
    }

    const glyphsPath = await provisionGlyphs();
    const style = buildOfflineStyle(trailId, glyphsPath, {
      includeContours: contours.ok,
      includeCanopy,
      theme,
    });
    const contoursDropped = wantsContours && !contours.ok;
    return {
      style,
      contoursDropped,
      reason: contoursDropped ? contours.reason : undefined,
      topo50: null,
      topo50Key: '',
    };
  }
}

/** Singleton instance */
export const tileManager = new TileManager();
