/**
 * Guide map pane: the MapLibre map plus its chrome.
 *
 * Owns the online/offline decision (subscribed to the downloads store so a
 * finished download flips the base map), a status pill, a degraded-map banner,
 * a recenter button, and the route builder (`useRouteBuilder`: draw and measure
 * along the trail, mapped paths or straight lines). In builder mode the
 * pane switches the map into tap-to-add-point mode, overlays the in-progress
 * route, and swaps the FAB stack for a builder toolbar; otherwise it overlays
 * the trail's active saved route (if any). The map itself lives in GuideMap.
 *
 * Tapping an alternate or side trip opens VariantInfoCard over the map. The card
 * shares the bottom of the screen with the legend and the FAB stack, so those
 * hide while it is open — the same trade the route-builder bar makes.
 *
 * A trail that carries OpenStreetMap points of interest also gets a layers
 * button, opening PoiLayersSheet over the map; the markers themselves come from
 * `useVisiblePois`, the one filter every POI surface reads.
 *
 * A long-press on the map, or the ＋ button (at the GPS fix), opens the form
 * for a new hiker waypoint there (`app/guide/[trailId]/waypoint-edit`).
 *
 * Once the plan has a stop, a ⛺ button opens PlanGlanceSheet: the planned
 * days over the map, so ticking a campsite and checking the days around it
 * never needs the full planner.
 *
 * A record button (above the rest of the stack) opens RecordSheet, "Record a
 * breadcrumb from here"; while a breadcrumb records, its kept points are drawn
 * as a dotted line (GuideMap's breadcrumb layer) and the button is hidden, the
 * Recording banner over the panes carrying Stop.
 *
 * The navigation tools (`features/navigation`: back to the trail, go to a
 * place, measure, take a bearing, where am I, follow / heading-up) come in
 * through one hook, `useMapNavigation`, and draw through `NavigationChrome`,
 * `NavToolsSheet` and GuideMap's `navOverlay`; the ⦿ button cycles the map
 * between free (north up), follow and heading-up once there is a fix, and the
 * arrow button above it (`CentreOnMeButton`) centres on the fix once, zoomed
 * in, leaving the follow mode alone.
 *
 * The pane also translates its viewport to and from the guide's shared focus
 * window (see guide-focus): leaving the map reports the km range on screen, and
 * arriving fits the camera to whatever range the previous pane was showing.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { isNewZealandTrail, nzIsland, nzTopo50Packs } from '@lib/nz-topo50';
import { BUSH_ZOOM_HINT, bushAreaFor, bushShowsAt } from '@lib/bush-map';
import { isAustralianTrail } from '@lib/vegetation-cover';
import { routeBreakStarts } from '@lib/route-breaks';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import { readCorridorRecord } from '../../services/corridor-pack';
import {
  CORRIDOR_TILE_URLS,
  CORRIDOR_TILES_CONFIGURED,
  resolveOfflinePack,
} from '../../services/offline-pack-resolver';
import { useDownloadsStore, type TrailDownload } from '../../state/downloads-store';
import { useFavoritesStore } from '../../state/favorites-store';
import { usePlannedResupplyIds } from '../plan/use-planned-resupply';
import { usePlanRoute } from '../plan/use-plan-route';
import { selectPlan, usePlansStore } from '../../state/plans-store';
import { useSettingsStore } from '../../state/settings-store';
import { useGuide } from '../guide/GuideContext';
import { planDirectionOf } from '../plan/plan-stops';
import { usePlannedRouteMap } from '../plan/use-planned-route-map';
import { useResupplyLegLines } from '../plan/use-resupply-leg-lines';
import { useGuidePaneFocus, type MapPoint } from '../guide/GuideFocusContext';
import { useGuidePositionContext } from '../guide/GuidePositionContext';
import { useMapNavigation } from '../navigation/use-map-navigation';
import { NavigationChrome, legDistance } from '../navigation/NavigationChrome';
import { NavToolsSheet } from '../navigation/NavToolsSheet';
import {
  boundsForKmRange,
  boundsForPath,
  isSameFocus,
  kmRangeInBounds,
} from '../guide/guide-focus';
import { createPlaceView } from '../guide/place-view';
import { hasPois, useVisiblePois } from '../guide/use-visible-pois';
import { useWaterStatus } from '../guide/use-water-status';
import { useRoutesStore } from '../routes/routes-store';
import { RouteBuilderBar } from '../routes/RouteBuilderBar';
import { useRouteBuilder } from '../routes/use-route-builder';
import type { RouteDetails } from '../routes/route-category';
import {
  buildRouteOverlayGeoJSON,
  routePointsToActive,
  routePointsToNobo,
  type RouteTrackPoint,
} from '../routes/route-geometry';
import { GuideMap, type GuideMapHandle, type ViewportBounds } from './GuideMap';
import { MapErrorBoundary } from './MapErrorBoundary';
import { CentreOnMeButton } from './CentreOnMeButton';
import { PoiLayersSheet } from './PoiLayersSheet';
import { canSearchPois } from '../import/can-search-pois';
import { MapCreditsSheet } from './MapCreditsSheet';
import { mapCreditLabel, mapCredits, type CreditBasemap } from '../../credits/credits';
import { PlanGlanceSheet } from '../plan/PlanGlanceSheet';
import { usePlanGlance } from '../plan/use-plan-glance';
import { ScaleBar, type ScaleBarHandle } from './ScaleBar';
import {
  degradationMessage,
  effectiveBasemap,
  isOnlineView,
  offeredBasemaps,
  isRedownloadFixable,
  mapDegradation,
  planBaseMap,
  redownloadTargets,
  topo50NotDownloadedHere,
  type MapBasemap,
  type MapDegradation,
  type MapStyleResolution,
  type Topo50Drawn,
} from './map-style';
import { TrackLegend } from './TrackLegend';
import {
  hasDrawableVariant,
  variantFeatureId,
  waypointFeatureId,
  type MapVariant,
  type MapWaypoint,
  type VariantKind,
} from './map-geojson';
import { variantInfo, type VariantInfo } from './variant-info';
import { VariantInfoCard } from './VariantInfoCard';
import { useIsOnline } from '../../hooks/useIsOnline';

/** How long a network change must hold before the background map follows it. */
const NETWORK_SETTLE_MS = 5000;
import { useBreadcrumbStore } from '../breadcrumb/breadcrumb-recorder';
import { RecordSheet } from '../breadcrumb/RecordSheet';
import { readOffTrackSections } from '../breadcrumb/breadcrumb-logic';
import { fabSlots } from './fab-slots';

/** Same env var the Offline Maps screen uses; empty disables re-download. */
const TILE_BASE_URL = process.env.EXPO_PUBLIC_TILE_BASE_URL ?? '';

export function MapPane() {
  const { colors } = useTheme();
  const { trail, baseTrail, trailId, direction } = useGuide();
  // An imported guide has no server-built pack; it borrows a bundled one when
  // its track sits inside that trail's coverage, and otherwise has a corridor
  // pack of its own built on the phone, under its own id (see
  // `services/offline-pack-resolver`). Everything tile-shaped below — the
  // download state that decides offline vs online, the style the map mounts,
  // and the banner's re-download — keys on the resolved pack, not on trailId.
  const pack = useMemo(() => resolveOfflinePack(trailId, trail), [trailId, trail]);
  const packTrailId =
    pack.kind === 'own' || pack.kind === 'corridor'
      ? trailId
      : pack.kind === 'bundled'
        ? pack.packTrailId
        : null;

  const download = useDownloadsStore((s) => (packTrailId ? s.byTrail[packTrailId] : undefined));

  // The background map the hiker picked in the layers sheet: one per-device
  // choice for every New Zealand guide (which alone offer NZ Topo50) and one
  // for every other. A pick this guide does not offer (vegetation, outside
  // Australia) reads as the default map.
  const newZealand = useMemo(() => isNewZealandTrail(trail), [trail]);
  const nzBasemap = useSettingsStore((s) => s.nzBasemap);
  const setNzBasemap = useSettingsStore((s) => s.setNzBasemap);
  const otherBasemap = useSettingsStore((s) => s.basemap);
  const setOtherBasemap = useSettingsStore((s) => s.setBasemap);
  const basemapOptions = useMemo(
    () =>
      offeredBasemaps({
        newZealand,
        australia: isAustralianTrail(trail),
        bush: bushAreaFor(trailId) !== undefined,
      }),
    [newZealand, trail, trailId],
  );
  const stored = newZealand ? nzBasemap : otherBasemap;
  const picked: MapBasemap = basemapOptions.includes(stored) ? stored : 'default';
  // Each switch of what is drawn remounts the map (it keeps its camera), so a
  // signal coming and going is settled first. Null until the first reading.
  const online = useIsOnline(NETWORK_SETTLE_MS);

  // The guide's optional NZ Topo50 section packs (Te Araroa: one per island),
  // downloaded on the Offline maps screen. Keyed on the guide's own id: an
  // import borrowing a bundled vector pack does not borrow its Topo50 packs.
  const topo50Sections = useMemo(() => nzTopo50Packs(trailId), [trailId]);
  const hydrate = useDownloadsStore((s) => s.hydrate);
  useEffect(() => {
    if (topo50Sections.length > 0) hydrate(topo50Sections.map((s) => s.packId));
  }, [hydrate, topo50Sections]);
  // Only what decides the map (state, and whether a download is running) as
  // one string, so a download's progress ticks do not re-render the pane.
  const topo50DownloadsKey = useDownloadsStore((s) =>
    topo50Sections
      .map((section) => {
        const d: TrailDownload | undefined = s.byTrail[section.packId];
        return `${d?.state ?? 'absent'}:${d?.downloading ? 1 : 0}`;
      })
      .join(','),
  );
  const topo50Downloads = useMemo(() => {
    const entries = topo50DownloadsKey ? topo50DownloadsKey.split(',') : [];
    return topo50Sections.map((section, i) => {
      const [state, downloading] = (entries[i] ?? 'absent:0').split(':');
      return {
        packId: section.packId,
        state: state as TrailDownload['state'],
        downloading: downloading === '1',
      };
    });
  }, [topo50Sections, topo50DownloadsKey]);

  // What the map mounts. `downloading` forces a pack off the map for the
  // duration: an update replaces the mbtiles while on-disk state is still
  // 'complete', and MapLibre must not be holding those files open while that
  // happens. A downloaded Topo50 section is enough to mount offline.
  // An online view with no signal is the default map, pack and all.
  const planned = isOnlineView(picked) && online === false ? 'default' : picked;
  // The bush map has no tiles for a whole trail at once: say so, or it looks broken.
  const [belowBushZoom, setBelowBushZoom] = useState(false);
  const basePlan = useMemo(
    () => planBaseMap(download, planned, topo50Downloads),
    [download, planned, topo50Downloads],
  );
  // GuideMap keys its style on the pack ids, not on this object's identity.
  const topo50 = useMemo(
    () => ({ sections: topo50Sections, packIds: basePlan.topo50PackIds }),
    [topo50Sections, basePlan.topo50PackIds],
  );
  const source = basePlan.source;
  // Drawn: the pick, except that with the vector pack, no downloaded Topo50
  // section and no network the pack's own map shows (`effectiveBasemap`);
  // the sheet keeps showing the pick.
  const topo50PackInUse = basePlan.topo50PackIds.length > 0;
  const basemap = useMemo<MapBasemap>(
    () => effectiveBasemap(picked, source, online, topo50PackInUse),
    [picked, source, online, topo50PackInUse],
  );
  const offline = source === 'offline';
  const downloading = download?.downloading ?? false;

  const startDownload = useDownloadsStore((s) => s.startDownload);
  const startCorridorDownload = useDownloadsStore((s) => s.startCorridorDownload);

  // --- Degraded-basemap reporting ------------------------------------------
  // GuideMap tells us what actually mounted (which may be worse than what we
  // asked for: damaged tiles fall back online, bad contours drop their layers).
  const [resolution, setResolution] = useState<MapStyleResolution | null>(null);
  const onStyleResolved = useCallback((next: MapStyleResolution) => setResolution(next), []);

  const degradation = useMemo(() => (resolution ? mapDegradation(resolution) : null), [resolution]);

  // Dismissal is per-degradation, so a *different* problem still gets a banner,
  // and per-trail, so dismissing on one guide doesn't silence another — the
  // per-trail half is the `key={trailId}` GuideView mounts this pane with,
  // which resets every state below rather than clearing them from an effect.
  const [dismissed, setDismissed] = useState<MapDegradation | null>(null);

  // What the banner's re-download fetches: the vector pack, or the Topo50
  // sections that failed when the map mounted from those (`redownloadTargets`).
  const redownload = useMemo(
    () => (degradation ? redownloadTargets(degradation, basePlan) : null),
    [degradation, basePlan],
  );

  // No delete first: the download already re-fetches only the files that fail
  // their size/md5/structure checks, stages them as `.part` and promotes them
  // atomically (services/tile-service). Deleting up front would leave a hiker
  // who taps this with no signal without the base map that was still working.
  const onRedownload = useCallback(() => {
    if (!redownload) return;
    for (const packId of redownload.topo50PackIds) {
      void startDownload(packId, TILE_BASE_URL);
    }
    if (!redownload.vector || !packTrailId) {
      setDismissed(null);
      setResolution(null);
      return;
    }
    if (pack.kind === 'corridor') {
      // A corridor pack is rebuilt at the width the hiker chose for it; with
      // no pack on disk there is no choice to repeat — that is the Offline
      // maps screen's job.
      const record = readCorridorRecord(packTrailId);
      if (!record) return;
      setDismissed(null);
      setResolution(null);
      void startCorridorDownload(packTrailId, baseTrail, {
        bufferKm: record.bufferKm,
        ...CORRIDOR_TILE_URLS,
        name: typeof trail.name === 'string' ? trail.name : undefined,
      });
      return;
    }
    setDismissed(null);
    setResolution(null);
    void startDownload(packTrailId, TILE_BASE_URL);
  }, [redownload, startDownload, startCorridorDownload, packTrailId, pack.kind, trail, baseTrail]);

  // Whether the banner can offer a re-download that will actually run: a
  // corridor pack is rebuilt from the tile workers, and only at a width already
  // on disk; any other pack, Topo50 sections included, comes from the pack
  // bucket. Re-read with the degradation, which is what changes when the pack
  // on disk does.
  const canRedownload = useMemo(() => {
    if (!redownload) return false;
    if (redownload.topo50PackIds.length > 0 && TILE_BASE_URL.length === 0) return false;
    if (!redownload.vector) return true;
    if (!packTrailId) return false;
    if (pack.kind === 'corridor') {
      return CORRIDOR_TILES_CONFIGURED && readCorridorRecord(packTrailId) != null;
    }
    return TILE_BASE_URL.length > 0;
  }, [packTrailId, pack.kind, redownload]);

  const favoriteIds = useFavoritesStore((s) => s.byTrail[trailId]);
  const favoriteSet = useMemo(() => new Set(favoriteIds ?? []), [favoriteIds]);
  const units = useSettingsStore((s) => s.units);
  // Freshness-ranked water verdicts — tint the ring of water markers that have
  // recent reports (see GuideMap's waypointCircleStyle).
  const waterStatusById = useWaterStatus(trailId);
  // Null until the hiker has made a resupply plan; the ring draws nothing then.
  // Read off the route as planned, so a chosen town on an alternate the plan
  // takes is ringed (its marker is drawn by `usePlannedRouteMap`) and one on
  // the main stretch it bypasses is not.
  const { trail: plannedRouteTrail } = usePlanRoute(usePlansStore(selectPlan(trailId)));
  const plannedResupplyIds = usePlannedResupplyIds(trailId, plannedRouteTrail);

  const {
    position,
    accuracy,
    status,
    start,
    currentKm,
    isTracking,
    error: gpsError,
  } = useGuidePositionContext();
  // The navigation tools, and the compass (which runs only while there is a
  // puck to turn or a bearing to take).
  const nav = useMapNavigation();
  const heading = nav.heading;
  const [navOpen, setNavOpen] = useState(false);
  // "Show on map" from a list row: whether the map has been moved since, by a
  // finger or by one of the buttons that move the camera.
  const [placeView] = useState(createPlaceView);
  const onLocateButton = useCallback(() => {
    if (!position) {
      void start();
      return;
    }
    placeView.move();
    // Free → follow → heading-up → free, turned back to north up.
    if (nav.mapMode === 'heading-up') mapRef.current?.northUp();
    nav.cycleMapMode();
  }, [position, start, nav, placeView]);
  const onCentreOnMe = useCallback(() => {
    placeView.move();
    mapRef.current?.centerOnMe();
  }, [placeView]);
  const onRecenter = useCallback(() => {
    placeView.move();
    mapRef.current?.recenter();
  }, [placeView]);

  // The breadcrumb being recorded, if any: drawn dotted, and it hides the
  // record button (the banner over the panes has Stop).
  const recordingTrailId = useBreadcrumbStore((s) => s.recording?.trailId ?? null);
  const isRecording = useBreadcrumbStore((s) => s.recording != null);
  const livePath = useBreadcrumbStore((s) => s.livePath);
  const breadcrumb = recordingTrailId === trailId ? livePath : null;
  const offTrackSectionCount = useMemo(() => readOffTrackSections(baseTrail).length, [baseTrail]);
  const [recordOpen, setRecordOpen] = useState(false);
  const openRecord = useCallback(() => setRecordOpen(true), []);
  const closeRecord = useCallback(() => setRecordOpen(false), []);

  const mapRef = useRef<GuideMapHandle>(null);
  const router = useRouter();

  // NZ Topo50 picked, no signal, and no section of it downloaded for the
  // island the hiker is on: say so, or the standard map under it reads as
  // Topo50 failing. Dismissed per guide, like the degraded-map banner.
  const [topo50NoticeDismissed, setTopo50NoticeDismissed] = useState(false);
  // The centre of the map's settled view, kept only as far as the island it
  // falls on changes (`onVisibleBoundsChange` below), so panning re-renders
  // the pane only when it crosses Cook Strait or leaves New Zealand.
  const [viewCentre, setViewCentre] = useState<{ lat: number; lon: number } | null>(null);
  const showTopo50Notice =
    !topo50NoticeDismissed &&
    topo50NotDownloadedHere({
      // The pick: with nothing downloaded `basemap` has already gone default.
      basemap: picked,
      // Unknown (before the first reading) is not "no signal".
      online: online !== false,
      sections: topo50Sections,
      readyPackIds: basePlan.topo50PackIds,
      position,
      view: viewCentre,
    });
  const openOfflineMaps = useCallback(
    () => router.push({ pathname: '/guide/[trailId]/downloads', params: { trailId } }),
    [router, trailId],
  );

  // Alternates/side trips live on the trail JSON but sit behind the loose
  // index signature on TrailJson, so widen to the map's structural shapes.
  const alternates = trail.alternates as MapVariant[] | undefined;
  // Termini ride in the same array as the side trips (they leave the trail and
  // do not come back); `type` is what tells them apart, and an older asset that
  // predates the category simply has none.
  const allSideTrips = trail.sideTrips as MapVariant[] | undefined;
  const sideTrips = useMemo(
    () => (allSideTrips ?? []).filter((v) => v.type !== 'terminus'),
    [allSideTrips],
  );
  const termini = useMemo(
    () => (allSideTrips ?? []).filter((v) => v.type === 'terminus'),
    [allSideTrips],
  );
  // The plan's stops get a ring on their marker; an alternate it takes is
  // drawn as the route, with its places, and the main route it bypasses dashed.
  const {
    waypoints,
    plannedStopIds,
    lines: plannedLines,
  } = usePlannedRouteMap(
    trail.waypoints as (MapWaypoint & { offTrailPath?: MapPoint['accessPath'] })[],
    alternates,
  );
  const takenAlternateIds = useMemo(
    () =>
      plannedLines
        ? new Set(
            [...plannedLines.takenAlternateIndices].map((i) => variantFeatureId('alternate', i)),
          )
        : undefined,
    [plannedLines],
  );
  // Each marker's walk in, by the id its tap reports (`waypointFeatureId`).
  const accessPathById = useMemo(() => {
    const byId = new Map<string, MapPoint['accessPath']>();
    waypoints.forEach((wp, i) => {
      if (wp.offTrailPath) byId.set(waypointFeatureId(wp, i), wp.offTrailPath);
    });
    return byId;
  }, [waypoints]);
  // OSM points of interest, already filtered by the global settings-store
  // filter (duplicates of curated waypoints and switched-off categories gone).
  // `TrailPOI` satisfies the map's structural `MapPoi`, so it goes straight in.
  const pois = useVisiblePois(trail);
  // Whether this trail has POIs *at all* — an absent `pois` means "never
  // fetched", so the layers button stays away rather than offering an empty
  // sheet that implies the search ran and found nothing.
  const trailHasPois = hasPois(trail);
  // A guide imported on this phone can search OpenStreetMap for its own, so it
  // gets the layers button even before it has any: the sheet then offers the
  // search (`app/guide/[trailId]/find-pois`).
  const poiSearchable = canSearchPois(trailId);
  const showPoiLayers = trailHasPois || poiSearchable;
  // The resupply legs, when the hiker switches them on in the layers sheet:
  // the resupply screen's carries, each a coloured band along the route.
  const showResupplyLegs = useSettingsStore((s) => s.showResupplyLegs);
  const setShowResupplyLegs = useSettingsStore((s) => s.setShowResupplyLegs);
  const resupplyLegs = useResupplyLegLines(showResupplyLegs);
  const showLayers = showPoiLayers || resupplyLegs.available || basemapOptions.length > 1;
  const displayPoints = trail.track.displayPoints;
  const routeBreaks = trail.track.breaks;
  const routeTrack = displayPoints as RouteTrackPoint[];
  // Custom routes are drawn and measured over `displayPoints`, so their breaks
  // are the display-indexed ones.
  const routeBreakStartSet = useMemo(
    () => routeBreakStarts(routeBreaks, 'displayPoints'),
    [routeBreaks],
  );

  // --- Tappable alternates / side trips ------------------------------------
  // Ids are resolved back to the source objects here rather than read off the
  // tapped feature, so the read-out never depends on numeric properties
  // surviving a round trip through native feature properties.
  const variantsById = useMemo(() => {
    const map = new Map<string, VariantInfo>();
    const add = (list: MapVariant[] | undefined, kind: VariantKind) => {
      (list ?? []).forEach((variant, index) => {
        const id = variantFeatureId(kind, index);
        map.set(id, variantInfo(variant, kind, id));
      });
    };
    add(alternates, 'alternate');
    add(sideTrips, 'side-trip');
    add(termini, 'terminus');
    return map;
  }, [alternates, sideTrips, termini]);

  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const selectedVariant = selectedVariantId ? variantsById.get(selectedVariantId) : undefined;

  // The walk in to the place last shown or tapped — a "Show on map" or a
  // waypoint marker tap — drawn until the next tap on the map, a variant or a
  // POI, or the next place shown.
  const [accessPath, setAccessPath] = useState<MapPoint['accessPath'] | null>(null);
  const onVariantTap = useCallback((id: string) => {
    setSelectedVariantId(id);
    setAccessPath(null);
  }, []);
  const clearVariant = useCallback(() => setSelectedVariantId(null), []);
  const onBackgroundPress = useCallback(() => {
    setSelectedVariantId(null);
    setAccessPath(null);
  }, []);

  // Switching trails resets this along with every other state here: GuideView
  // mounts the pane with `key={trailId}`, so no effect has to clear it.
  const [layersOpen, setLayersOpen] = useState(false);
  const openLayers = useCallback(() => setLayersOpen(true), []);
  const closeLayers = useCallback(() => setLayersOpen(false), []);
  const openPoiSearch = useCallback(() => {
    setLayersOpen(false);
    router.push({ pathname: '/guide/[trailId]/find-pois', params: { trailId } });
  }, [router, trailId]);

  // Map and data credits: the base map that actually mounted (none for the
  // bare fallback), contours, and the trail's own source. `resolution` is the
  // last mount's; once `source` has moved on it names the old base map, so it
  // is only believed while it answers the source asked for now.
  const [creditsOpen, setCreditsOpen] = useState(false);
  const openCredits = useCallback(() => setCreditsOpen(true), []);
  const closeCredits = useCallback(() => setCreditsOpen(false), []);
  const creditBasemap: CreditBasemap =
    resolution && resolution.requested === source
      ? resolution.fallback
        ? null
        : resolution.resolved
      : source;
  // Which Topo50 is drawn: the last mount's word for it while that mount
  // answers the background map picked now (a switch remounts the map), else
  // what is being mounted (online over the base map, packs, or none).
  const topo50Drawn: Topo50Drawn =
    basemap !== 'nz-topo50' || creditBasemap === null
      ? null
      : resolution &&
          resolution.requested === source &&
          (resolution.basemap ?? 'default') === basemap
        ? (resolution.topo50 ?? null)
        : basePlan.topo50PackIds.length > 0
          ? basePlan.vectorPack
            ? 'pack'
            : 'pack-only'
          : 'online';
  const credits = useMemo(
    () =>
      mapCredits(
        creditBasemap,
        trail.config.dataSource,
        topo50Drawn,
        basemap,
        bushAreaFor(trailId),
      ),
    [creditBasemap, trail.config.dataSource, topo50Drawn, basemap],
  );

  const planGlance = usePlanGlance();
  const slots = fabSlots({
    showLayers,
    hasPlan: planGlance.hasStops,
    showRecord: !isRecording,
  });
  const [planOpen, setPlanOpen] = useState(false);
  const openPlan = useCallback(() => setPlanOpen(true), []);
  const closePlan = useCallback(() => setPlanOpen(false), []);
  const openPlanner = useCallback(
    () => router.push({ pathname: '/guide/[trailId]/plan', params: { trailId } }),
    [router, trailId],
  );

  // --- Route builder + active-route overlay --------------------------------
  const savedActivePoints = useRoutesStore((s) => s.activePointsByTrail[trailId]);
  const savedRoutes = useRoutesStore((s) => s.byTrail[trailId]);
  const hydrateRoutes = useRoutesStore((s) => s.hydrate);
  const saveRoute = useRoutesStore((s) => s.save);
  const activateRoute = useRoutesStore((s) => s.activate);
  // Saved routes are NOBO-absolute; the track drawn here is direction-applied.
  const planDirection = planDirectionOf(direction);
  const totalKm = trail.track.totalDistance || 0;
  const startGps = useCallback(() => void start(), [start]);
  const builder = useRouteBuilder({
    track: routeTrack,
    breakStarts: routeBreakStartSet,
    direction: planDirection,
    trackKm: totalKm,
    // The pack the map itself would mount: not one being rewritten.
    packId: basePlan.vectorPack ? packTrailId : null,
    position,
    startGps,
    gpsError,
  });
  const { active: building, points: builderPoints, close: closeBuilder } = builder;
  const activePoints = useMemo(
    () =>
      savedActivePoints
        ? routePointsToActive(savedActivePoints, planDirection, totalKm)
        : undefined,
    [savedActivePoints, planDirection, totalKm],
  );

  const routeOverlay = useMemo(() => {
    if (building) {
      return buildRouteOverlayGeoJSON(builderPoints, routeTrack, {
        includeVertices: true,
        distanceLabel: (km) => legDistance(km * 1000, units),
        breakStarts: routeBreakStartSet,
      });
    }
    if (activePoints && activePoints.length > 0) {
      return buildRouteOverlayGeoJSON(activePoints, routeTrack, {
        breakStarts: routeBreakStartSet,
      });
    }
    return undefined;
  }, [building, builderPoints, activePoints, routeTrack, routeBreakStartSet, units]);

  // Banner is suppressed while a re-download is already running (it is being
  // fixed) and while the route builder owns the screen.
  const showBanner = degradation != null && degradation !== dismissed && !downloading && !building;

  // The active route stays active while drawing: `routeOverlay` already shows
  // only the builder's points in builder mode, so a cancel brings the route
  // the hiker had on back without having to remember and re-activate it.
  const stopMeasuring = nav.stopMeasuring;
  const openBuilder = builder.open;
  const startBuilding = useCallback(() => {
    stopMeasuring(); // one tool owns map taps at a time
    setSelectedVariantId(null); // the builder owns the bottom of the screen
    // For the custom types already in use; without them the save still works.
    hydrateRoutes(trailId).catch(() => {});
    openBuilder();
  }, [stopMeasuring, openBuilder, hydrateRoutes, trailId]);

  const { totalKm: builderKm, ascentM: builderAscent, descentM: builderDescent } = builder;
  const onSaveRoute = useCallback(
    async (details: RouteDetails) => {
      let route;
      try {
        route = await saveRoute({
          trailId,
          ...details,
          totalKm: builderKm,
          ascentM: builderAscent,
          descentM: builderDescent,
          // Tapped km are in the active direction; stored ones are NOBO-absolute,
          // so the route still marks the same stretch after a direction flip.
          points: routePointsToNobo(builderPoints, planDirection, totalKm),
        });
      } catch {
        // The builder stays open with its points, so a retry loses nothing.
        Alert.alert('Couldn’t save route', 'The route wasn’t saved. Please try again.');
        return;
      }
      closeBuilder();
      // Saved; showing it is a convenience. A failure here must not read as
      // a failed save (a retry would save it twice) — the Routes screen can
      // still turn it on.
      activateRoute(trailId, route.id).catch(() => {});
    },
    [
      builderPoints,
      builderKm,
      builderAscent,
      builderDescent,
      planDirection,
      totalKm,
      saveRoute,
      activateRoute,
      closeBuilder,
      trailId,
    ],
  );

  const onWaypointTap = useCallback(
    (id: string) => {
      // Like the web marker popup: the place's walk in stays dotted on the map
      // behind its screen (and nothing stays from a place tapped before it).
      setAccessPath(accessPathById.get(id) ?? null);
      router.push({
        pathname: '/guide/[trailId]/waypoint/[waypointId]',
        params: { trailId, waypointId: id },
      });
    },
    [router, trailId, accessPathById],
  );

  // A new hiker waypoint: where the map was long-pressed, or at the GPS fix.
  const addWaypointAt = useCallback(
    (lat: number | null, lon: number | null) => {
      router.push({
        pathname: '/guide/[trailId]/waypoint-edit',
        params:
          lat !== null && lon !== null
            ? { trailId, lat: String(lat), lon: String(lon) }
            : { trailId },
      });
    },
    [router, trailId],
  );
  const onMapLongPress = useCallback(
    (lat: number, lon: number) => addWaypointAt(lat, lon),
    [addWaypointAt],
  );

  const onPoiTap = useCallback(
    (routeKey: string) => {
      setAccessPath(null);
      router.push({
        pathname: '/guide/[trailId]/poi/[poiKey]',
        params: { trailId, poiKey: routeKey },
      });
    },
    [router, trailId],
  );

  // --- Pane focus ----------------------------------------------------------
  // The last settled viewport, kept in a ref: the camera moves constantly and
  // none of this belongs in render. `onRegionDidChange` is MapLibre's idle
  // event, so this is already debounced to "the user stopped moving the map".
  const visibleBoundsRef = useRef<ViewportBounds | null>(null);

  // Which stretch of trail the viewport covers right now (null before the
  // camera has ever settled, or when the trail is off screen).
  const currentFocus = useCallback(
    () =>
      visibleBoundsRef.current
        ? kmRangeInBounds(displayPoints, visibleBoundsRef.current, totalKm)
        : null,
    [displayPoints, totalKm],
  );

  const { onUserPan: navOnUserPan } = nav;
  const onUserPan = useCallback(() => {
    placeView.move();
    navOnUserPan();
  }, [placeView, navOnUserPan]);

  const onVisibleBoundsChange = useCallback(
    (box: ViewportBounds) => {
      visibleBoundsRef.current = box;
      placeView.settle(currentFocus());
      const centre = { lat: (box.ne[1] + box.sw[1]) / 2, lon: (box.ne[0] + box.sw[0]) / 2 };
      setViewCentre((prev) =>
        prev && nzIsland(prev.lat, prev.lon) === nzIsland(centre.lat, centre.lon) ? prev : centre,
      );
    },
    [placeView, currentFocus],
  );

  // The scale bar re-renders itself from the camera; the pane only relays.
  const scaleBarRef = useRef<ScaleBarHandle>(null);
  const onCameraChange = useCallback((zoom: number, latitude: number) => {
    scaleBarRef.current?.update(zoom, latitude);
    setBelowBushZoom(!bushShowsAt(zoom));
  }, []);

  useGuidePaneFocus('map', {
    capture: currentFocus,
    holdsPlace: () => placeView.holds(currentFocus()),
    apply: (focus) => {
      // Already looking at that stretch (typically because this map is where
      // the focus came from) — leave the camera alone rather than re-animating.
      if (isSameFocus(currentFocus(), focus)) return;
      const box = boundsForKmRange(displayPoints, focus);
      if (box) mapRef.current?.fitBounds(box);
    },
    showPoint: ({ lat, lon, accessPath: path }) => {
      setAccessPath(path ?? null);
      placeView.show();
      // Frame the whole walk in, junction to place: centring on the place
      // alone can leave a few-km walk and its junction off screen.
      const box = path ? boundsForPath(path) : null;
      if (box) mapRef.current?.fitBounds(box);
      else mapRef.current?.showPoint(lat, lon);
    },
  });

  return (
    <View style={styles.root}>
      <MapErrorBoundary>
        <GuideMap
          ref={mapRef}
          trailId={trailId}
          tilePackId={packTrailId ?? undefined}
          styleSource={source}
          basemap={basemap}
          vectorPack={basePlan.vectorPack}
          topo50={basemap === 'nz-topo50' ? topo50 : undefined}
          online={online !== false}
          displayPoints={displayPoints}
          breaks={routeBreaks}
          offTrackSections={trail.offTrackSections}
          alternates={alternates}
          takenAlternateIds={takenAlternateIds}
          bypassedKm={plannedLines?.bypassedKm}
          resupplyLegs={resupplyLegs.lines}
          sideTrips={sideTrips}
          termini={termini}
          waypoints={waypoints}
          pois={pois}
          currentPosition={position}
          accuracy={accuracy}
          heading={heading}
          puckStale={nav.fixQuality.stale || nav.fixQuality.vague}
          followMode={nav.mapMode === 'free' ? null : nav.mapMode}
          onUserPan={onUserPan}
          navOverlay={nav.overlay}
          favoriteIds={favoriteSet}
          plannedResupplyIds={plannedResupplyIds ?? undefined}
          plannedStopIds={plannedStopIds}
          waterStatusById={waterStatusById}
          onWaypointTap={onWaypointTap}
          onPoiTap={onPoiTap}
          onVariantTap={onVariantTap}
          selectedVariantId={selectedVariantId}
          onBackgroundPress={onBackgroundPress}
          accessPath={accessPath}
          breadcrumb={breadcrumb}
          routeOverlay={routeOverlay}
          builderMode={building || nav.measuring}
          onMapPress={building ? builder.tap : nav.onMeasureTap}
          onMapLongPress={building || nav.measuring ? undefined : onMapLongPress}
          onStyleResolved={onStyleResolved}
          onVisibleBoundsChange={onVisibleBoundsChange}
          onCameraChange={onCameraChange}
        />
      </MapErrorBoundary>

      {/* Top chrome: degraded-map banner over the base-map status pill. */}
      <View style={styles.topStack} pointerEvents="box-none">
        {showBanner && (
          <DegradedMapBanner
            message={degradationMessage(degradation)}
            action={
              isRedownloadFixable(degradation) && canRedownload
                ? {
                    label: 'Re-download',
                    accessibilityLabel: 'Re-download offline maps',
                    onPress: onRedownload,
                  }
                : undefined
            }
            onDismiss={() => setDismissed(degradation)}
          />
        )}

        {showTopo50Notice && !showBanner && !building && (
          <DegradedMapBanner
            message={TOPO50_NOT_DOWNLOADED_MESSAGE}
            action={{ label: 'Offline maps', onPress: openOfflineMaps }}
            onDismiss={() => setTopo50NoticeDismissed(true)}
          />
        )}

        <View
          style={[
            styles.pill,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
          ]}
          pointerEvents="none"
        >
          {building ? (
            <Text style={[styles.pillText, { color: colors.textPrimary }]}>
              {builderPoints.length === 0
                ? 'Tap the map where the route starts'
                : 'Tap the map to add to the route'}
            </Text>
          ) : (
            <>
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor: downloading
                      ? colors.downloadActive
                      : offline
                        ? colors.downloadDone
                        : colors.info,
                  },
                ]}
              />
              <Text style={[styles.pillText, { color: colors.textPrimary }]}>
                {downloading
                  ? 'Updating offline maps…'
                  : offline
                    ? basePlan.vectorPack
                      ? 'Offline maps ready'
                      : 'Offline NZ Topo50 ready'
                    : planned === 'bush' && belowBushZoom
                      ? BUSH_ZOOM_HINT
                      : 'Online'}
              </Text>
            </>
          )}
        </View>

        {/* Scale: always on, below the status pill so nothing at the bottom
            of the screen (builder bar, variant card) can ever cover it. */}
        <ScaleBar ref={scaleBarRef} unit={units} />

        {!building && <NavigationChrome nav={nav} />}
      </View>

      {/* Map key for the track classes — suppressed while the builder toolbar or
          a variant's info card owns the bottom of the screen (the card names the
          class it describes anyway). */}
      {!building && !selectedVariant && (
        <TrackLegend
          hasAlternates={hasDrawableVariant(
            alternates?.filter((_, i) => !plannedLines?.takenAlternateIndices.has(i)),
          )}
          hasBypassed={plannedLines !== null}
          hasSideTrips={hasDrawableVariant(sideTrips)}
          hasTermini={hasDrawableVariant(termini)}
          hasPois={pois.length > 0}
        />
      )}

      {selectedVariant && !building && (
        <VariantInfoCard info={selectedVariant} unit={units} onDismiss={clearVariant} />
      )}

      {building && (
        <RouteBuilderBar
          builder={builder}
          unit={units}
          fixWarning={nav.fixQuality.text}
          savedRoutes={savedRoutes}
          onSave={onSaveRoute}
        />
      )}

      {/* FAB stack — hidden whenever something else owns the bottom-right.
          Every button's slot comes from `fabSlots`, so none can overlap. */}
      {!building && !selectedVariant && (
        <>
          {/* Map layers: which OSM points of interest to draw, the resupply
              legs and, in New Zealand, the background map. Only for trails
              that actually carry some POIs, an import that can search for its
              own, one with resupply to plan, or one in New Zealand. */}
          {showLayers && (
            <Pressable
              onPress={openLayers}
              accessibilityRole="button"
              accessibilityLabel="Map layers"
              style={({ pressed }) => [
                styles.fab,
                { bottom: fabBottom(slots.layers ?? 0) },
                { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.buttonIcon, { color: colors.accent }]}>◫</Text>
            </Pressable>
          )}

          {/* Navigation tools: where am I, go to, measure, bearing, settings.
              Tops the stack. */}
          <Pressable
            onPress={() => setNavOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Navigation tools"
            style={({ pressed }) => [
              styles.fab,
              { bottom: fabBottom(slots.navTools) },
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            <MaterialCommunityIcons
              name="compass-outline"
              size={glyphSizes.lg}
              color={colors.accent}
            />
          </Pressable>

          {/* The plan at a glance — only once there is one to glance at. Sits
              above the layers button when there is one. */}
          {planGlance.hasStops && (
            <Pressable
              onPress={openPlan}
              accessibilityRole="button"
              accessibilityLabel="View plan"
              style={({ pressed }) => [
                styles.fab,
                { bottom: fabBottom(slots.plan ?? 0) },
                { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.buttonIcon, { color: colors.waypointCamp }]}>⛺</Text>
            </Pressable>
          )}

          {/* Record a breadcrumb from here: under Navigation tools, above
              whichever of the layers and plan buttons are shown. */}
          {!isRecording && (
            <Pressable
              onPress={openRecord}
              accessibilityRole="button"
              accessibilityLabel="Record a breadcrumb from here"
              style={({ pressed }) => [
                styles.fab,
                { bottom: fabBottom(slots.record ?? 0) },
                { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
                pressed && styles.pressed,
              ]}
            >
              <MaterialCommunityIcons
                name="record-circle-outline"
                size={glyphSizes.lg}
                color={colors.danger}
              />
            </Pressable>
          )}

          {/* Add a waypoint at the GPS fix (a long-press adds one anywhere). */}
          <Pressable
            onPress={() => addWaypointAt(position?.lat ?? null, position?.lon ?? null)}
            accessibilityRole="button"
            accessibilityLabel="Add a waypoint"
            accessibilityHint="Adds one at your location. Long-press the map to add one anywhere."
            style={({ pressed }) => [
              styles.fab,
              { bottom: fabBottom(slots.addWaypoint) },
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            <MaterialCommunityIcons
              name="map-marker-plus"
              size={glyphSizes.lg}
              color={colors.accent}
            />
          </Pressable>

          {/* Draw route: enter the tap-to-add-point builder */}
          <Pressable
            onPress={startBuilding}
            accessibilityRole="button"
            accessibilityLabel="Draw or measure a route"
            style={({ pressed }) => [
              styles.drawRoute,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.drawIcon, { color: colors.warning }]}>✎</Text>
          </Pressable>

          {/* Centre on the location arrow, zoomed in: one-shot, the follow
              mode is left as it is. Always in its slot (so the stack never
              jumps), greyed and inert until there is a fix, like ⦿'s grey. */}
          <CentreOnMeButton
            hasFix={position !== null}
            onPress={onCentreOnMe}
            bottom={fabBottom(slots.centreOnMe)}
          />

          {/* Start GPS, then cycle the map: free → follow → heading-up. */}
          <Pressable
            onPress={onLocateButton}
            accessibilityRole="button"
            accessibilityLabel={
              !position
                ? 'Show my location'
                : nav.mapMode === 'free'
                  ? 'Follow my location'
                  : nav.mapMode === 'follow'
                    ? 'Turn the map to the way I face'
                    : 'Stop following, north up'
            }
            accessibilityState={{ selected: nav.mapMode !== 'free' }}
            style={({ pressed }) => [
              styles.centerOnMe,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            {position ? (
              <MaterialCommunityIcons
                name={
                  nav.mapMode === 'heading-up'
                    ? 'compass'
                    : nav.mapMode === 'follow'
                      ? 'crosshairs-gps'
                      : 'crosshairs'
                }
                size={glyphSizes.lg}
                color={colors.gps}
              />
            ) : (
              <Text style={[styles.buttonIcon, { color: colors.textSecondary }]}>
                {status === 'acquiring' ? '⋯' : '⦿'}
              </Text>
            )}
          </Pressable>

          {/* Recenter: re-fit the camera to the trail bounds */}
          <Pressable
            onPress={onRecenter}
            accessibilityRole="button"
            accessibilityLabel="Recenter map on the trail"
            style={({ pressed }) => [
              styles.recenter,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.recenterIcon, { color: colors.accent }]}>◎</Text>
          </Pressable>
        </>
      )}

      <NavToolsSheet
        visible={navOpen}
        onClose={() => setNavOpen(false)}
        position={position}
        units={units}
        waypoints={trail.waypoints}
        pois={pois}
        onGoTo={nav.setTarget}
        onMeasure={nav.startMeasuring}
        onLandmark={nav.landmark.openTool}
      />

      <PlanGlanceSheet
        visible={planOpen}
        onClose={closePlan}
        glance={planGlance}
        units={units}
        onOpenPlanner={openPlanner}
      />

      {/* The map's credit, visible on the map as the OSMF's
          attribution guidelines ask. It sits in the strip under the bottom controls (the
          legend, builder bar, variant card and FABs all stop at spacing.xl), so
          nothing covers it. Tapping it opens the full credits. */}
      <Pressable
        onPress={openCredits}
        accessibilityRole="button"
        accessibilityLabel="Map and data credits"
        hitSlop={{ top: spacing.sm, bottom: spacing.sm, left: spacing.sm, right: spacing.sm }}
        style={({ pressed }) => [
          styles.credits,
          { backgroundColor: colors.surfaceElevated },
          pressed && styles.pressed,
        ]}
      >
        <MaterialCommunityIcons
          name="information-outline"
          size={typography.caption.fontSize}
          color={colors.textSecondary}
        />
        <Text style={[styles.creditsText, { color: colors.textSecondary }]} numberOfLines={1}>
          {mapCreditLabel(creditBasemap, topo50Drawn)}
        </Text>
      </Pressable>

      <MapCreditsSheet visible={creditsOpen} onClose={closeCredits} lines={credits} />

      <RecordSheet
        visible={recordOpen}
        onClose={closeRecord}
        units={units}
        currentKm={currentKm}
        reversed={direction === 'reversed'}
        lengthKm={baseTrail.track.totalDistance}
        trailId={trailId}
        trailName={baseTrail.config.name}
        sectionCount={offTrackSectionCount}
        gpsOn={isTracking}
        startGps={start}
      />

      {showLayers && (
        <PoiLayersSheet
          visible={layersOpen}
          onClose={closeLayers}
          pois={trail.pois ?? []}
          onFindPois={poiSearchable ? openPoiSearch : undefined}
          showPoiControls={showPoiLayers}
          resupplyLegs={
            resupplyLegs.available
              ? { value: showResupplyLegs, onChange: setShowResupplyLegs }
              : undefined
          }
          background={{
            options: basemapOptions,
            value: picked,
            onChange: newZealand ? setNzBasemap : setOtherBasemap,
          }}
        />
      )}
    </View>
  );
}

/** What the map says when NZ Topo50 is picked, there is no signal, and no section is on the phone here. */
export const TOPO50_NOT_DOWNLOADED_MESSAGE =
  'NZ Topo50 isn’t downloaded for offline use here, so with no signal the map shows the standard map.';

/**
 * Dismissible notice over the map: the mounted basemap is worse than the one
 * the user downloaded, or NZ Topo50 is not on the phone where it was picked.
 * Lives here rather than in a shared component because the map is its only
 * caller; promote it if another screen needs one.
 */
function DegradedMapBanner({
  message,
  action,
  onDismiss,
}: {
  message: string;
  /** The one thing to do about it; omitted when nothing here can fix it. */
  action?: { label: string; accessibilityLabel?: string; onPress: () => void };
  onDismiss: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={[
        styles.banner,
        { backgroundColor: colors.surfaceElevated, borderColor: colors.warning },
      ]}
    >
      <Text style={[styles.bannerText, { color: colors.textPrimary }]}>{message}</Text>
      <View style={styles.bannerActions}>
        {action && (
          <Pressable
            onPress={action.onPress}
            accessibilityRole="button"
            accessibilityLabel={action.accessibilityLabel ?? action.label}
            style={({ pressed }) => [styles.bannerButton, pressed && styles.pressed]}
          >
            <Text style={[styles.bannerAction, { color: colors.accent }]}>{action.label}</Text>
          </Pressable>
        )}
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss map warning"
          style={({ pressed }) => [styles.bannerButton, pressed && styles.pressed]}
        >
          <Text style={[styles.bannerAction, { color: colors.textSecondary }]}>Dismiss</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** The `bottom` of the FAB in `slot` (0 = the recenter button at the foot of the stack). */
function fabBottom(slot: number): number {
  return spacing.xl + (touchTarget.min + spacing.sm) * slot;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topStack: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.md,
    right: spacing.md,
    alignItems: 'center',
    gap: spacing.sm,
  },
  banner: {
    alignSelf: 'stretch',
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
  },
  bannerText: {
    ...typography.bodySmall,
  },
  bannerActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.md,
  },
  bannerButton: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  bannerAction: {
    ...typography.bodySmall,
    fontWeight: '600',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: radii.full,
  },
  pillText: {
    ...typography.caption,
    fontWeight: '600',
  },
  credits: {
    position: 'absolute',
    bottom: 2,
    left: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.sm,
    opacity: 0.85,
  },
  creditsText: {
    ...typography.caption,
  },
  recenter: {
    position: 'absolute',
    bottom: spacing.xl,
    right: spacing.lg,
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerOnMe: {
    position: 'absolute',
    bottom: spacing.xl + touchTarget.min + spacing.sm,
    right: spacing.lg,
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fab: {
    position: 'absolute',
    right: spacing.lg,
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawRoute: {
    position: 'absolute',
    bottom: spacing.xl + (touchTarget.min + spacing.sm) * 3,
    right: spacing.lg,
    width: touchTarget.min,
    height: touchTarget.min,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recenterIcon: {
    ...typography.titleLarge,
  },
  drawIcon: {
    fontSize: glyphSizes.lg,
  },
  buttonIcon: {
    fontSize: glyphSizes.lg,
  },
  pressed: {
    opacity: 0.6,
  },
});
