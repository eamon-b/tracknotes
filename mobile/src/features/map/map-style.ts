/**
 * Pure map-style selection logic.
 *
 * Kept React-free so the offline/online decision, the remount key, and the
 * label-font choice can be unit-tested without mounting MapLibre.
 *
 * Why a remount key: swapping a live MapLibre `mapStyle` object at runtime
 * forces the native renderer to reload its style graph mid-flight, which can
 * terminate the renderer on some devices (see the old app's TrailMap). Instead
 * we key the `<Map>` on the *source and theme* — when a download finishes and
 * the source flips from 'online' to 'offline', or the app theme flips light to
 * dark, React unmounts the old map and mounts a fresh one with the new style
 * already resolved.
 */

import { nzIsland, type NzTopo50SectionPack } from '@lib/nz-topo50';
import type { TileStatusState } from '../../services/tile-service';

/** Which base map the guide should render: bundled offline tiles or online. */
export type MapStyleSource = 'offline' | 'online';

/**
 * Which palette the base map and the overlays drawn on it are painted in.
 *
 * This tracks the app theme (see the guide map's `useTheme().isDark`) rather
 * than being its own setting: before it existed the map pane stayed a bright
 * rectangle in an otherwise dark app (issue #33). Dark is the basemap's *night*
 * theme (`@lib/basemap-style`, online and offline): the same layers as the
 * light canopy topo — forest, water, relief, paths — on a dark ground. Every
 * overlay colour below has a dark variant, because violet alternates and teal
 * side trips tuned for a cream basemap are dark-on-dark once the ground drops.
 */
export type MapTheme = 'light' | 'dark';

/**
 * The background map the hiker picked. `'relief'` (LiDAR relief),
 * `'vegetation'` (Australian guides only) and `'bush'` (guides with a LiDAR
 * bush map area, `@lib/bush-map`) are views of the online basemap
 * (`@lib/basemap-style` `BasemapView`) with nothing in an offline pack behind
 * them. `'default'` is OpenFreeMap online, or
 * the downloaded vector pack; `'nz-topo50'` draws NZ Topo50 over it
 * (`services/nz-topo50-style`), offered only on a New Zealand guide
 * (`@lib/nz-topo50` `isNewZealandTrail`), and kept per device in the settings
 * store's `nzBasemap` (`basemap` on every other guide).
 */
export type MapBasemap = 'default' | 'nz-topo50' | 'relief' | 'vegetation' | 'bush';

/** A pick that is a view of the online basemap: no pack holds its tiles. */
export function isOnlineView(basemap: MapBasemap): basemap is 'relief' | 'vegetation' | 'bush' {
  return basemap === 'relief' || basemap === 'vegetation' || basemap === 'bush';
}

/** The background maps a guide offers, in the order the layers sheet lists them. */
export function offeredBasemaps(where: {
  newZealand: boolean;
  australia: boolean;
  bush?: boolean;
}): MapBasemap[] {
  const offered: MapBasemap[] = ['default', 'relief'];
  if (where.australia) offered.push('vegetation');
  if (where.bush) offered.push('bush');
  if (where.newZealand) offered.push('nz-topo50');
  return offered;
}

/**
 * The background map to draw, from the hiker's pick, the style source and
 * whether the device has a network.
 *
 * Online NZ Topo50 drawn over a downloaded pack cannot fall back to the pack
 * tile by tile: without a signal MapLibre overzooms whatever lower-zoom Topo50
 * tiles sit in its cache, and that blur covers the pack completely.
 * So with a pack on the phone and no network the map is the pack's own style,
 * and it switches back to Topo50 when the network returns.
 * An unknown network state (`null`, before the first reading) counts as online.
 * Without a pack there is nothing better to show, so the pick stands.
 *
 * A downloaded NZ Topo50 section pack in use (`topo50PackDownloaded`,
 * `planBaseMap`'s `topo50PackIds` not empty) keeps Topo50 offline too: the
 * style then draws the section packs from the phone and leaves the online
 * layer out (tile-manager's `online` option), so nothing can blur.
 *
 * The online views (`isOnlineView`) need the network whatever is downloaded:
 * without it the map is the default one.
 */
export function effectiveBasemap(
  picked: MapBasemap,
  source: MapStyleSource,
  online: boolean | null,
  topo50PackDownloaded = false,
): MapBasemap {
  if (isOnlineView(picked) && online === false) return 'default';
  if (picked === 'nz-topo50' && source === 'offline' && online === false && !topo50PackDownloaded) {
    return 'default';
  }
  return picked;
}

/**
 * Which NZ Topo50 the mounted map draws: none (`null`), the LINZ tiles online
 * over the base map (`'online'`), downloaded section packs over the vector
 * pack (`'pack'`), or section packs with no vector pack under them
 * (`'pack-only'`). The credits follow it.
 */
export type Topo50Drawn = 'online' | 'pack' | 'pack-only' | null;

/** A pack's download state, as the downloads store holds it. */
export interface PackDownloadState {
  state?: TileStatusState;
  downloading?: boolean;
}

/** What the map mounts: the base-map source and the Topo50 packs it uses. */
export interface BaseMapPlan {
  source: MapStyleSource;
  /** Whether the trail's vector pack is mounted (offline-ready and not being rewritten). */
  vectorPack: boolean;
  /**
   * The Topo50 section packs the style draws, by pack id: only when the hiker
   * picked NZ Topo50, and only complete packs not being rewritten.
   */
  topo50PackIds: string[];
}

/**
 * Decide what the guide map mounts from the packs on the phone.
 *
 * The vector pack decides as it always has ({@link resolveStyleSource}). With
 * NZ Topo50 picked, every complete section pack is used too, online or not,
 * and one is enough to mount offline, so a hiker who downloaded only Topo50
 * still has a map with no signal. Online, the style still draws the LINZ
 * tiles under the packs over all of New Zealand (tile-manager
 * `getOfflineStyle`): a pack holds only the corridor, and the map off it must
 * be no worse for having downloaded one. A pack being downloaded is left out
 * for the duration, as the vector pack is, so MapLibre holds none of its files
 * open.
 *
 * An online view (`isOnlineView`) mounts online over whatever is downloaded.
 * Pass the basemap that will be drawn, so that without a signal, when
 * `effectiveBasemap` has gone back to the default, the pack mounts.
 */
export function planBaseMap(
  vector: PackDownloadState | undefined,
  basemap: MapBasemap,
  topo50Packs: readonly ({ packId: string } & PackDownloadState)[],
): BaseMapPlan {
  const vectorPack =
    resolveStyleSource(vector?.state, { downloading: vector?.downloading }) === 'offline';
  const topo50PackIds =
    basemap === 'nz-topo50'
      ? topo50Packs.filter((p) => p.state === 'complete' && !p.downloading).map((p) => p.packId)
      : [];
  if (isOnlineView(basemap)) return { source: 'online', vectorPack: false, topo50PackIds: [] };
  return {
    source: vectorPack || topo50PackIds.length > 0 ? 'offline' : 'online',
    vectorPack,
    topo50PackIds,
  };
}

/**
 * Whether to tell the hiker NZ Topo50 is not on the phone for what they are
 * looking at: Topo50 picked on a trail that has section packs, no signal, and
 * no downloaded section on the island under the middle of the map (`view`;
 * before the map has settled, the island of their GPS fix; with neither, none
 * downloaded at all). The map then shows the vector pack, or nothing, which
 * would otherwise look like Topo50 failing.
 * The view comes first because the notice explains the map on screen: a hiker
 * in the North Island looking ahead at the South sees the standard map there.
 */
export function topo50NotDownloadedHere(input: {
  basemap: MapBasemap;
  online: boolean;
  sections: readonly NzTopo50SectionPack[];
  /** Pack ids the map draws (`BaseMapPlan.topo50PackIds`). */
  readyPackIds: readonly string[];
  position?: { lat: number; lon: number } | null;
  /** The centre of the map's last settled view. */
  view?: { lat: number; lon: number } | null;
}): boolean {
  const { basemap, online, sections, readyPackIds } = input;
  if (basemap !== 'nz-topo50' || online || sections.length === 0) return false;
  const ready = sections.filter((s) => readyPackIds.includes(s.packId));
  const point = input.view ?? input.position;
  if (!point) return ready.length === 0;
  const island = nzIsland(point.lat, point.lon);
  // Out of New Zealand there is no Topo50 to miss.
  if (island == null) return false;
  return !ready.some((s) => s.section === island);
}

/** Extra context beyond on-disk state that forces the map online. */
export interface StyleSourceOptions {
  /**
   * A download is in flight for this trail. During an *update* the on-disk
   * state stays 'complete' the whole time while `downloadTrailTiles` replaces
   * base.mbtiles / contours.mbtiles underneath it. A mounted offline map holds
   * those files open in MapLibre's native MBTilesFileSource — at best it goes
   * on serving the old, unlinked inode (so the update appears not to have
   * happened), at worst a mid-write read aborts the process. Going online for
   * the duration releases the handles; when the download finishes the source
   * flips back to offline and the map remounts on the fresh tiles.
   */
  downloading?: boolean;
}

/**
 * Decide the base-map source from a trail's download state. Offline tiles are
 * only trustworthy once the whole pack has verified on disk ('complete'); a
 * 'partial' or 'absent' download falls back to the online basemap, and so does
 * a trail whose tiles are actively being rewritten (see StyleSourceOptions).
 */
export function resolveStyleSource(
  state: TileStatusState | undefined,
  options?: StyleSourceOptions,
): MapStyleSource {
  if (options?.downloading) return 'online';
  return state === 'complete' ? 'offline' : 'online';
}

/**
 * The `<Map>` remount key — the one authority (and one test) for the
 * "remount, never hot-swap" contract.
 *
 * Pass the source that *actually* resolved, not the one that was requested: a
 * requested-offline map that fell back online must not reuse the offline map's
 * key, or React keeps the old native map instance alive across the swap.
 *
 * The theme is part of the key for the same reason the source is: light and dark
 * are two different style documents (a different online style URL, a different
 * offline palette), and handing a live map a new style object is exactly the
 * mid-flight style reload that can terminate the native renderer. Flipping the
 * phone to dark mode therefore mounts a fresh map on the already-resolved dark
 * style instead of repainting the live one.
 *
 * The background map (OpenFreeMap or NZ Topo50) is a different style document
 * too, so it is part of the key for the same reason, and so is `topo50Key`
 * (`topo50StyleKey`): which Topo50 section packs and online layers the style
 * holds, so a section download finishing, or the signal coming or going,
 * mounts a fresh map.
 */
export function mapRemountKey(
  source: MapStyleSource,
  theme: MapTheme,
  basemap: MapBasemap = 'default',
  topo50Key = '',
): string {
  const key = `guide-map-${source}-${theme}-${basemap}`;
  return topo50Key ? `${key}-${topo50Key}` : key;
}

/**
 * Font for overlay labels (waypoint names, cluster counts). The online map's
 * glyph server (`ONLINE_GLYPHS`) serves Noto Sans; the offline map has only the
 * bundled Open Sans (`OFFLINE_FONT` in tile-service). Using
 * the wrong stack renders empty glyph boxes, so the label font tracks the
 * active source.
 *
 * Callers must pass the *resolved* source. Deriving this from the requested
 * source is the bug this comment exists for: an offline request that falls back
 * to the online style would ask the glyph server for Open Sans it does not serve,
 * and every label on the map renders as an empty box.
 */
export function labelFontForSource(source: MapStyleSource): string[] {
  return source === 'offline' ? ['Open Sans Regular'] : ['Noto Sans Regular'];
}

// ---------------------------------------------------------------------------
// Degradation reporting
// ---------------------------------------------------------------------------

/** What the map actually mounted, versus what was asked for. */
export interface MapStyleResolution {
  /** The source the caller asked for (from resolveStyleSource). */
  requested: MapStyleSource;
  /** The source that actually mounted. */
  resolved: MapStyleSource;
  /** Offline style mounted, but contour layers were dropped. */
  contoursDropped: boolean;
  /** Neither base map could be loaded; fallbackMapStyle() is mounted. */
  fallback: boolean;
  /** Validation / error detail behind the degradation, when known. */
  reason?: string;
  /** The background map the style was built for (absent: `'default'`). */
  basemap?: MapBasemap;
  /** Which NZ Topo50 the mounted style draws (absent: none). */
  topo50?: Topo50Drawn;
}

/**
 * The one way the mounted map is worse than what the user asked for, or null
 * when it is exactly what was requested. Ordered worst-first: a bare fallback
 * beats "went online" beats "lost contours".
 */
export type MapDegradation = 'no-basemap' | 'offline-unavailable' | 'contours-missing';

export function mapDegradation(resolution: MapStyleResolution): MapDegradation | null {
  if (resolution.fallback) return 'no-basemap';
  if (resolution.requested === 'offline' && resolution.resolved === 'online') {
    return 'offline-unavailable';
  }
  if (resolution.contoursDropped) return 'contours-missing';
  return null;
}

/** Short, non-technical banner copy for a degradation. */
export function degradationMessage(degradation: MapDegradation): string {
  switch (degradation) {
    case 'no-basemap':
      return 'No map tiles could be loaded. Check your connection, or download this guide for offline use.';
    case 'offline-unavailable':
      return "This guide's offline maps are damaged, so the map is using the online basemap.";
    case 'contours-missing':
      return 'Contour lines are missing from the offline maps for this guide.';
  }
}

/**
 * Whether re-downloading the tile pack can plausibly fix the degradation.
 * A missing basemap usually means "no tiles and no network", which a download
 * cannot repair; the other two are damaged local files.
 */
export function isRedownloadFixable(degradation: MapDegradation): boolean {
  return degradation !== 'no-basemap';
}

/** What a degraded-map banner's "Re-download" fetches again. */
export interface RedownloadTargets {
  /** The trail's vector pack (or the corridor pack it resolves to). */
  vector: boolean;
  /** NZ Topo50 section packs, by pack id. */
  topo50PackIds: string[];
}

/**
 * What to re-download for a degradation, given what the map tried to mount.
 *
 * Contours only ever come from the vector pack. An offline map that fell back
 * online (`getOfflineStyle` null) means nothing it was asked to draw passed
 * validation: with section packs in the plan that is each of them, and the
 * vector pack only if it was in the plan too. A hiker who downloaded only a
 * Topo50 section never gets the trail's whole vector pack started for them.
 */
export function redownloadTargets(
  degradation: MapDegradation,
  plan: Pick<BaseMapPlan, 'vectorPack' | 'topo50PackIds'>,
): RedownloadTargets {
  if (degradation !== 'offline-unavailable' || plan.topo50PackIds.length === 0) {
    return { vector: true, topo50PackIds: [] };
  }
  return { vector: plan.vectorPack, topo50PackIds: [...plan.topo50PackIds] };
}

/**
 * Track cartography — the three track classes the guide draws, per map theme.
 *
 * These are MapLibre paint values, not RN styles, so the design-token lint (which
 * targets RN styles) does not reach them; they are hand-tuned against the two
 * base maps rather than pulled from the app palette.
 *
 * Hue budget on the map — every overlay owns a hue so nothing is ambiguous:
 *   red     main track          (the trail itself)
 *   violet  alternate routes    (a real, walkable substitute for a main span)
 *   teal    side trips          (out-and-back spurs off the trail)
 *   amber   custom route overlay (GuideMap: the user's own drawn route)
 *   blue    GPS puck            (never used for a track, so blue always = you)
 *
 * The hues are the same in both themes — a violet line means "alternate" whether
 * or not the phone is in dark mode — but the *values* are not: #7B2CBF violet and
 * #0B7285 teal sit at roughly the luminance of the dark basemap itself, so on
 * dark they lift to tints that clear the ground while staying inside their hue.
 * Only the casing changes role: on the cream basemap it is opaque white (an
 * outline that separates the track from busy landcover), on dark it is a soft
 * white glow at 40%, because an opaque white outline on near-black out-shouts the
 * red line it is meant to support.
 */
const TRACK_PALETTES = {
  light: {
    /** Main track: strong red, the most prominent line on the map. */
    main: '#D92B2B',
    /** White outline under the main track so it reads over basemap clutter. */
    mainCasing: '#FFFFFF',
    /** Alternate routes: violet. */
    alternate: '#7B2CBF',
    /** Side trips: deep teal. */
    sideTrip: '#0B7285',
    /**
     * Off-track sections: white dashes inside the main track, so the route
     * reads as the same route, broken where there is no formed track, and
     * takes no hue from the budget.
     */
    offTrack: '#FFFFFF',
  },
  dark: {
    /** Main track: the same red lifted to clear a near-black ground. */
    main: '#FF5A4E',
    /** Soft white glow rather than a hard outline (see the note above). */
    mainCasing: 'rgba(255, 255, 255, 0.4)',
    /** Alternate routes: violet, tinted. */
    alternate: '#B18AFF',
    /** Side trips: teal, tinted. */
    sideTrip: '#2FD4C0',
    /** Off-track dashes: white on the lifted red reads on the dark ground too. */
    offTrack: '#FFFFFF',
  },
} as const;

export type TrackColors = (typeof TRACK_PALETTES)[MapTheme];

/**
 * Track colours for a map theme. Everything that paints a track class goes
 * through this — the map layers, the legend swatches, and the variant info
 * card — so a swatch can never disagree with the line it describes.
 */
export function trackColors(theme: MapTheme): TrackColors {
  return TRACK_PALETTES[theme];
}

/**
 * Ink for the overlays drawn on top of the basemap: waypoint badges, their
 * labels, and the GPS puck's stroke.
 *
 * The badge itself stays a white disc in both themes — the glyph PNGs are dark
 * ink on transparency, and the category colour lives in the ring — so a marker
 * reads as the same object on either basemap. Labels do flip: dark text in a
 * white halo is a row of bright chips on a dark map, so dark mode inverts it to
 * light text in a near-black halo.
 */
const MAP_INK = {
  light: {
    /** Marker/puck outline against the basemap. */
    stroke: '#FFFFFF',
    /** Waypoint badge fill (the disc the glyph sits on). */
    badge: '#FFFFFF',
    labelText: '#1A1A1A',
    labelHalo: '#FFFFFF',
  },
  dark: {
    stroke: '#FFFFFF',
    badge: '#FFFFFF',
    labelText: '#F1F3F5',
    labelHalo: 'rgba(0, 0, 0, 0.85)',
  },
} as const;

export type MapInk = (typeof MAP_INK)[MapTheme];

/** Overlay ink for a map theme (see MAP_INK). */
export function mapInk(theme: MapTheme): MapInk {
  return MAP_INK[theme];
}

/**
 * Ring drawn around a waypoint marker that is a stop of the hiker's plan.
 *
 * A hue of its own, kept clear of the track budget (red main, violet
 * alternates, teal side trips, amber custom route, blue GPS) and of the
 * favorite ring: a night booked at a hut is not the same statement as a starred
 * waypoint, and on a map showing both the two must not be mistaken for each
 * other. Green reads as "chosen" and appears nowhere else in the overlay.
 *
 * Same hue in both themes, lifted on dark exactly as the track palette is.
 */
const PLAN_STOP_RING = {
  light: '#1B7F3B',
  dark: '#4ADE80',
} as const;

/** Colour of the plan-stop ring for a map theme. */
export function planStopRing(theme: MapTheme): string {
  return PLAN_STOP_RING[theme];
}

/**
 * The resupply legs, when the hiker turns them on in the layers sheet: each
 * carry between planned stops is a wide band under the main track, in these
 * colours in turn, so where one leg ends and the next begins reads at a glance.
 *
 * A view the hiker asks for, so it may borrow hues the overlay budget gives
 * elsewhere; it stays clear of the red track it sits under, the violet
 * alternates and the GPS blue. Four, so a short leg between two long ones is
 * never the colour of either neighbour. Lifted on dark as the tracks are.
 */
const RESUPPLY_LEG_COLORS = {
  light: ['#EA580C', '#16A34A', '#DB2777', '#CA8A04'],
  dark: ['#FB923C', '#4ADE80', '#F472B6', '#FACC15'],
} as const;

/** The resupply legs' colours for a map theme, taken in turn. */
export function resupplyLegColors(theme: MapTheme): readonly string[] {
  return RESUPPLY_LEG_COLORS[theme];
}

/**
 * Dash patterns, in multiples of each layer's own line width (MapLibre's unit).
 * Colour alone should never be the only signal, so the classes also differ in
 * stroke: the main track is solid, alternates are long-dashed, side trips are
 * finely dotted (the shortest spurs still read as spurs).
 */
export const TRACK_DASH = {
  alternate: [3, 1.5],
  sideTrip: [1, 1.5],
  /**
   * An alternative trail end. It shares the alternate's violet - it is a way of
   * walking the trail, not a detour off it - and is told apart by a dash-dot
   * stroke, the line that reads as "this one runs out" rather than "this one
   * comes back".
   */
  terminus: [3, 1.5, 0.5, 1.5],
  /**
   * The walk in to an off-route place, shown after "Show on map": round dots of
   * the main track's red — the way off the trail, not a track of its own.
   */
  access: [0, 2],
  /** Off-track sections: short white dashes over the main track's red. */
  offTrack: [1, 1.5],
  /**
   * A breadcrumb being recorded: round dots in the GPS puck's blue, spaced a
   * little wider than the access dots — where you have been, by the dot that
   * says where you are.
   */
  breadcrumb: [0, 2.5],
} as const;

/**
 * Zoom-interpolated line width for a track class, expressed around a width at
 * hiking zoom (z11). Overview zooms thin the lines so a 1200 km trail is not a
 * solid slab; walking zooms fatten them slightly for glove-and-sunlight
 * legibility. Zoom functions (unlike data-driven ones) are safe to combine with
 * `lineDasharray` in MapLibre native.
 *
 * The ordering main > alternate/side-trip holds at every zoom, so the main
 * track stays the dominant line even where all three run together.
 */
export function trackWidthExpression(baseWidth: number): unknown[] {
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    6,
    round1(baseWidth * 0.6),
    11,
    baseWidth,
    15,
    round1(baseWidth * 1.2),
  ];
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Line width at hiking zoom for each track class (see trackWidthExpression). */
export const TRACK_WIDTHS = {
  main: 4,
  /** Casing is drawn under the main track, wide enough to read as an outline. */
  mainCasing: 7,
  alternate: 3,
  sideTrip: 3,
  terminus: 3,
  access: 4,
  /** Solid casing under the access dots, so they read over basemap clutter. */
  accessCasing: 6,
  breadcrumb: 4,
  /** White casing under the breadcrumb dots, as under the access dots. */
  breadcrumbCasing: 6,
  /** A resupply leg's band, wide enough to show either side of the main casing. */
  resupplyLeg: 12,
  /** Off-track dashes, inside the main track's width so its red edges show. */
  offTrack: 2,
} as const;

interface MapLogEvent {
  level: string;
  message: string;
  tag?: string;
}

/** The basemap's optional sources (`@lib/basemap-style`): contours, tree canopy, relief, vegetation, bush map. */
const OPTIONAL_SOURCES = ['contour', 'canopy', 'dem', 'vegetation', 'bush'];

/**
 * A missing tile of an optional overlay must not surface as a red-box error.
 * Contours, canopy and relief are best-effort enhancements; a failed tile fetch
 * is expected when a worker is unreachable or a zoom has no data there.
 */
export function isOptionalTileLoadFailure(log: MapLogEvent): boolean {
  return (
    log.message.includes('Failed to load tile') &&
    OPTIONAL_SOURCES.some((source) => log.message.includes(`source ${source}`))
  );
}

/**
 * A NZ Topo50 tile that did not load (no signal, or the LINZ service down).
 * Expected whenever the hiker has picked Topo50 and is out of coverage: the
 * offline pack under it carries on, so this is not an error worth a red box.
 * The source id is `services/nz-topo50-style`'s `TOPO50_SOURCE_ID`.
 */
export function isTopo50TileLoadFailure(log: MapLogEvent): boolean {
  return log.message.includes('Failed to load tile') && log.message.includes('source nz-topo50');
}

/**
 * Known-noise MapLibre worker warnings that don't indicate a bug in our
 * overlays. "Invalid geometry in line layer" fires once while parsing some
 * basemap vector tiles; our own line sources are guarded (buildTrailLine /
 * buildVariantCollection drop degenerate lines, and the bundled data was
 * verified coordinate-complete) so this is basemap tile noise, not ours.
 *
 * Both spellings of the warn level are accepted on purpose: MapLibre RN 10
 * emitted `'warning'`, v11's LogManager emits `'warn'`. Matching only one makes
 * this filter silently stop working on an upgrade — the failure mode is noise
 * returning, not a crash, so nothing else would catch it.
 */
export function isBasemapGeometryNoise(log: MapLogEvent): boolean {
  return (
    (log.level === 'warn' || log.level === 'warning') &&
    log.message.includes('Invalid geometry in line layer')
  );
}

/**
 * Valid style used when neither the offline nor the online style can be
 * resolved. Keeping the native renderer on a real (if empty) style object lets
 * the trail overlays stay usable instead of crashing on a null/unreachable
 * style. This is a MapLibre style document, not an RN stylesheet.
 *
 * It is themed for the same reason the real base maps are: a neutral pale card
 * behind the trail line is the wrong backdrop in a dark app, and the overlays
 * drawn over it are already picking their colours from the same theme.
 */
export function fallbackMapStyle(theme: MapTheme) {
  return {
    version: 8 as const,
    sources: {},
    layers: [
      {
        id: 'fallback-background',
        type: 'background' as const,
        // MapLibre paint value (neutral map backdrop), not an RN style color.
        // The grounds of the basemap's night and canopy-topo themes.
        paint: { 'background-color': theme === 'dark' ? '#171B19' : '#F5F2E9' },
      },
    ],
  };
}
