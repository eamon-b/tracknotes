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
  buildTopoStyle,
  validateMbtilesCached,
  packHasContours,
  type TrailTileStatus,
  type DownloadOptions,
} from './tile-service';
import type { MapBasemap, MapTheme } from '../features/map/map-style';
import { addTopo50Layer } from './nz-topo50-style';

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
   * Both mbtiles files are structurally validated before being referenced:
   * handing MapLibre a corrupt or empty mbtiles source aborts the process
   * natively (std::stoi in MBTilesFileSource), which no JS error boundary
   * can catch. An invalid basemap falls back to the online style (null);
   * invalid contours degrade to a style without contour layers. Both cases are
   * degradations the user paid for and should be told about, so the reason is
   * returned as well as logged.
   *
   * `theme` picks the basemap palette (default light); the guide map passes the
   * app theme so the offline map is dark in a dark app.
   *
   * `basemap` `'nz-topo50'` draws the online NZ Topo50 layer over the pack
   * (services/nz-topo50-style), covering it, contours included.
   * It is asked for only while the device is online: without a signal MapLibre
   * overzooms cached Topo50 tiles over the whole pack rather than letting it
   * show through, so the map pane passes `'default'` then
   * (`effectiveBasemap` in features/map/map-style).
   */
  async getOfflineStyle(
    trailId: string,
    theme: MapTheme = 'light',
    basemap: MapBasemap = 'default',
  ): Promise<OfflineStyleResult | null> {
    const result = await this.getPackStyle(trailId, theme);
    if (result && basemap === 'nz-topo50') {
      addTopo50Layer(result.style as Parameters<typeof addTopo50Layer>[0], theme);
    }
    return result;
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
    if (!packHasContours(trailId)) {
      const glyphsPath = await provisionGlyphs();
      return {
        style: buildTopoStyle(trailId, glyphsPath, { includeContours: false, theme }),
        contoursDropped: false,
      };
    }

    const contours = await validateMbtilesCached(trailId, 'contours.mbtiles');
    if (!contours.ok) {
      console.warn(
        `[tile-manager] contours.mbtiles for "${trailId}" failed validation (${contours.reason}); ` +
          'rendering offline map without contours. Re-download the offline maps for this trail.',
      );
    }

    const glyphsPath = await provisionGlyphs();
    const style = buildTopoStyle(trailId, glyphsPath, { includeContours: contours.ok, theme });
    return {
      style,
      contoursDropped: !contours.ok,
      reason: contours.ok ? undefined : contours.reason,
    };
  }
}

/** Singleton instance */
export const tileManager = new TileManager();
