import {
  clampEleWindow,
  defaultEleWindow,
  eleBounds,
  eleToY,
  panEleWindowByPixels,
  pinchAxes,
  scaleEleWindow,
  zoomEleWindowAtFocal,
  MAX_ELE_ZOOM_OUT,
  MIN_ELE_SPAN_M,
  buildProfileMarkers,
  clampWindow,
  mirrorWindow,
  hitTestMarkers,
  kmToX,
  pointAtKm,
  panWindowByPixels,
  xToKm,
  zoomWindowAtFocal,
  MIN_WINDOW_KM,
  type MarkerPlot,
} from '../geometry';

describe('clampWindow', () => {
  it('keeps a valid window untouched', () => {
    expect(clampWindow(10, 40, 100)).toEqual({ startKm: 10, endKm: 40 });
  });

  it('orders reversed inputs', () => {
    expect(clampWindow(40, 10, 100)).toEqual({ startKm: 10, endKm: 40 });
  });

  it('enforces the minimum window span', () => {
    const w = clampWindow(50, 50.5, 100);
    expect(w.endKm - w.startKm).toBeCloseTo(MIN_WINDOW_KM, 6);
    // re-centered on the original midpoint (50.25)
    expect((w.startKm + w.endKm) / 2).toBeCloseTo(50.25, 6);
  });

  it('shifts (not squashes) a window that runs off the start', () => {
    const w = clampWindow(-10, 20, 100);
    expect(w.startKm).toBe(0);
    expect(w.endKm).toBeCloseTo(30, 6);
  });

  it('shifts a window that runs off the end', () => {
    const w = clampWindow(90, 130, 100);
    expect(w.endKm).toBe(100);
    expect(w.startKm).toBeCloseTo(60, 6);
  });

  it('caps the span at the whole trail', () => {
    expect(clampWindow(-50, 200, 100)).toEqual({ startKm: 0, endKm: 100 });
  });

  it('handles a trail shorter than the minimum span', () => {
    const w = clampWindow(0, 1, 1);
    expect(w).toEqual({ startKm: 0, endKm: 1 });
  });

  it('returns an empty window for a zero-length trail', () => {
    expect(clampWindow(0, 10, 0)).toEqual({ startKm: 0, endKm: 0 });
  });
});

describe('hitTestMarkers', () => {
  const markers = [
    { id: 'a', x: 10, y: 10 },
    { id: 'b', x: 100, y: 50 },
    { id: 'c', x: 105, y: 52 },
  ];

  it('returns null when nothing is within radius', () => {
    expect(hitTestMarkers(markers, 300, 300, 20)).toBeNull();
  });

  it('hits a marker inside the radius', () => {
    expect(hitTestMarkers(markers, 12, 11, 20)).toBe('a');
  });

  it('picks the nearest when several are within radius', () => {
    // Closer to c (105,52) than b (100,50).
    expect(hitTestMarkers(markers, 104, 52, 20)).toBe('c');
  });
});

describe('pointAtKm', () => {
  const pts = [
    { dist: 0, ele: 0 },
    { dist: 5, ele: 10 },
    { dist: 10, ele: 20 },
    // A route break: the far bank is at the same km, 300 m higher.
    { dist: 10, ele: 320 },
    { dist: 12, ele: 300 },
  ];

  it('returns null for empty input and outside the track', () => {
    expect(pointAtKm([], 3)).toBeNull();
    expect(pointAtKm(pts, -1)).toBeNull();
    expect(pointAtKm(pts, 13)).toBeNull();
  });

  it('reads the line between track points', () => {
    expect(pointAtKm(pts, 0)).toEqual({ dist: 0, ele: 0 });
    expect(pointAtKm(pts, 4)).toEqual({ dist: 4, ele: 8 });
    expect(pointAtKm(pts, 12)).toEqual({ dist: 12, ele: 300 });
  });

  it('does not slope across a route break', () => {
    expect(pointAtKm(pts, 9)?.ele).toBe(18);
    expect(pointAtKm(pts, 11)?.ele).toBe(310);
  });
});

describe('xToKm', () => {
  it('maps the plot edges to the window edges', () => {
    const layout = { left: 44, chartWidth: 300 };
    const window = { startKm: 10, endKm: 40 };
    expect(xToKm(44, window, layout)).toBeCloseTo(10, 6);
    expect(xToKm(344, window, layout)).toBeCloseTo(40, 6);
    expect(xToKm(194, window, layout)).toBeCloseTo(25, 6);
  });
});

describe('kmToX', () => {
  const layout = { left: 44, chartWidth: 300 };

  it('maps the window edges to the plot edges', () => {
    const window = { startKm: 10, endKm: 40 };
    expect(kmToX(10, window, layout)).toBeCloseTo(44, 6);
    expect(kmToX(40, window, layout)).toBeCloseTo(344, 6);
    expect(kmToX(25, window, layout)).toBeCloseTo(194, 6);
  });

  it('round-trips with xToKm at any zoom', () => {
    for (const window of [
      { startKm: 0, endKm: 1300 },
      { startKm: 612.5, endKm: 613.5 },
    ]) {
      for (const x of [44, 120, 250, 344]) {
        expect(kmToX(xToKm(x, window, layout), window, layout)).toBeCloseTo(x, 6);
      }
    }
  });

  it('degrades to the left edge for a zero-span window', () => {
    expect(kmToX(5, { startKm: 5, endKm: 5 }, layout)).toBe(44);
  });
});

describe('panWindowByPixels', () => {
  const base = { startKm: 40, endKm: 60 };
  const chartWidth = 200; // 20 km over 200 px → 0.1 km / px

  it('drags the trail with the finger (right → earlier km)', () => {
    expect(panWindowByPixels(base, 50, chartWidth, 100)).toEqual({ startKm: 35, endKm: 55 });
  });

  it('drags left → later km', () => {
    expect(panWindowByPixels(base, -50, chartWidth, 100)).toEqual({ startKm: 45, endKm: 65 });
  });

  it('preserves the span while panning', () => {
    for (const dx of [-500, -37, 0, 12, 900]) {
      const w = panWindowByPixels(base, dx, chartWidth, 100);
      expect(w.endKm - w.startKm).toBeCloseTo(20, 6);
    }
  });

  it('parks against the trail start instead of running off it', () => {
    expect(panWindowByPixels(base, 1000, chartWidth, 100)).toEqual({ startKm: 0, endKm: 20 });
  });

  it('parks against the trail end instead of running off it', () => {
    expect(panWindowByPixels(base, -1000, chartWidth, 100)).toEqual({ startKm: 80, endKm: 100 });
  });

  it('is a no-op when fully zoomed out', () => {
    expect(panWindowByPixels({ startKm: 0, endKm: 100 }, -300, chartWidth, 100)).toEqual({
      startKm: 0,
      endKm: 100,
    });
  });

  it('returns the base window for degenerate layout/trail input', () => {
    expect(panWindowByPixels(base, 50, 0, 100)).toEqual(base);
    expect(panWindowByPixels(base, 50, chartWidth, 0)).toEqual(base);
    expect(panWindowByPixels({ startKm: 5, endKm: 5 }, 50, chartWidth, 100)).toEqual({
      startKm: 5,
      endKm: 5,
    });
  });
});

describe('zoomWindowAtFocal', () => {
  const layout = { left: 40, chartWidth: 200 };
  const total = 100;

  it('halves the span when zooming in 2x', () => {
    const w = zoomWindowAtFocal({ startKm: 0, endKm: 100 }, 2, 140, layout, total);
    expect(w.endKm - w.startKm).toBeCloseTo(50, 6);
  });

  it('keeps the km under the focal point pinned', () => {
    const base = { startKm: 20, endKm: 60 };
    const focalX = 140; // halfway across the plot → 40 km
    const focalKm = xToKm(focalX, base, layout);
    for (const scale of [0.5, 1, 1.7, 4, 20]) {
      const w = zoomWindowAtFocal(base, scale, focalX, layout, total);
      // Only pinned while the window has not been shifted off an end.
      if (w.startKm > 0 && w.endKm < total) {
        expect(xToKm(focalX, w, layout)).toBeCloseTo(focalKm, 6);
      }
    }
  });

  it('anchors on the left edge focal point', () => {
    const w = zoomWindowAtFocal({ startKm: 0, endKm: 100 }, 2, layout.left, layout, total);
    expect(w).toEqual({ startKm: 0, endKm: 50 });
  });

  it('anchors on the right edge focal point', () => {
    const w = zoomWindowAtFocal(
      { startKm: 0, endKm: 100 },
      2,
      layout.left + layout.chartWidth,
      layout,
      total,
    );
    expect(w).toEqual({ startKm: 50, endKm: 100 });
  });

  it('clamps a focal point in the y-axis gutter to the left edge', () => {
    const w = zoomWindowAtFocal({ startKm: 0, endKm: 100 }, 2, 0, layout, total);
    expect(w).toEqual({ startKm: 0, endKm: 50 });
  });

  it('floors the span at the minimum window', () => {
    const w = zoomWindowAtFocal({ startKm: 0, endKm: 100 }, 1000, 140, layout, total);
    expect(w.endKm - w.startKm).toBeCloseTo(MIN_WINDOW_KM, 6);
  });

  it('honours an explicit minimum window', () => {
    const w = zoomWindowAtFocal({ startKm: 0, endKm: 100 }, 1000, 140, layout, total, 5);
    expect(w.endKm - w.startKm).toBeCloseTo(5, 6);
  });

  it('caps zoom-out at the whole trail', () => {
    expect(zoomWindowAtFocal({ startKm: 40, endKm: 60 }, 0.01, 140, layout, total)).toEqual({
      startKm: 0,
      endKm: 100,
    });
  });

  it('never escapes [0, totalKm]', () => {
    for (const base of [
      { startKm: 0, endKm: 4 },
      { startKm: 96, endKm: 100 },
      { startKm: 48, endKm: 52 },
    ]) {
      for (const scale of [0.2, 0.9, 1.4, 8]) {
        for (const focalX of [40, 100, 240]) {
          const w = zoomWindowAtFocal(base, scale, focalX, layout, total);
          expect(w.startKm).toBeGreaterThanOrEqual(0);
          expect(w.endKm).toBeLessThanOrEqual(total + 1e-9);
          expect(w.endKm).toBeGreaterThan(w.startKm);
        }
      }
    }
  });

  it('clamps the span to a trail shorter than the minimum window', () => {
    expect(zoomWindowAtFocal({ startKm: 0, endKm: 0.5 }, 4, 140, layout, 0.5)).toEqual({
      startKm: 0,
      endKm: 0.5,
    });
  });

  it('returns the base window for degenerate input', () => {
    const base = { startKm: 10, endKm: 20 };
    expect(zoomWindowAtFocal(base, 2, 140, { left: 40, chartWidth: 0 }, total)).toEqual(base);
    expect(zoomWindowAtFocal(base, 2, 140, layout, 0)).toEqual(base);
    expect(zoomWindowAtFocal(base, 0, 140, layout, total)).toEqual(base);
  });
});

describe('buildProfileMarkers', () => {
  // A 100 px wide plot over a 0–100 km window, elevation domain 0–1000 m.
  const plot: MarkerPlot = {
    startKm: 0,
    endKm: 100,
    left: 0,
    chartWidth: 100,
    top: 0,
    chartHeight: 200,
    eleMin: 0,
    eleRange: 1000,
  };
  const resolve = (wp: { id: string }) =>
    wp.id === 'fav' ? { color: 'FAV', radius: 6 } : { color: 'STD', radius: 4 };

  it('places markers at their km/elevation pixel positions', () => {
    const markers = buildProfileMarkers(
      [{ id: 'a', type: 'water', totalDistance: 50, elevation: 500 }],
      plot,
      resolve,
    );
    expect(markers).toHaveLength(1);
    // 50 km → x=50; 500 m → y = top + height - (500/1000)*height = 100.
    expect(markers[0].x).toBeCloseTo(50, 6);
    expect(markers[0].y).toBeCloseTo(100, 6);
  });

  it('drops markers outside the window or without a distance', () => {
    const markers = buildProfileMarkers(
      [
        { id: 'before', type: 'water', totalDistance: -5, elevation: 100 },
        { id: 'after', type: 'water', totalDistance: 150, elevation: 100 },
        { id: 'nodist', type: 'water', elevation: 100 },
        { id: 'in', type: 'water', totalDistance: 25, elevation: 100 },
      ],
      plot,
      resolve,
    );
    expect(markers.map((m) => m.id)).toEqual(['in']);
  });

  it('applies resolved color + radius (favorite emphasis)', () => {
    const markers = buildProfileMarkers(
      [
        { id: 'fav', type: 'camp', totalDistance: 10, elevation: 0 },
        { id: 'std', type: 'camp', totalDistance: 20, elevation: 0 },
      ],
      plot,
      resolve,
    );
    expect(markers[0]).toMatchObject({ id: 'fav', color: 'FAV', radius: 6 });
    expect(markers[1]).toMatchObject({ id: 'std', color: 'STD', radius: 4 });
  });

  it('defaults fill to true and passes an explicit fill through', () => {
    const markers = buildProfileMarkers(
      [
        { id: 'wp', type: 'camp', totalDistance: 10, elevation: 0 },
        { id: 'ring', type: 'water', kind: 'poi', totalDistance: 20, elevation: 0 },
      ],
      plot,
      (wp) =>
        wp.kind === 'poi' ? { color: 'POI', radius: 3, fill: false } : { color: 'STD', radius: 4 },
    );
    expect(markers[0]).toMatchObject({ id: 'wp', kind: 'waypoint', fill: true, radius: 4 });
    expect(markers[1]).toMatchObject({
      id: 'ring',
      kind: 'poi',
      fill: false,
      radius: 3,
      color: 'POI',
    });
  });

  it('falls back to the floor when elevation is missing', () => {
    const markers = buildProfileMarkers(
      [{ id: 'a', type: 'water', totalDistance: 50 }],
      plot,
      resolve,
    );
    // ele = eleMin (0) → y at the plot floor (top + height = 200).
    expect(markers[0].y).toBeCloseTo(200, 6);
  });
});

describe('mirrorWindow', () => {
  it('renumbers the window from the other end of the trail', () => {
    expect(mirrorWindow({ startKm: 10, endKm: 30 }, 100)).toEqual({ startKm: 70, endKm: 90 });
  });

  it('is its own inverse, so flipping back lands where the hiker was', () => {
    const w = { startKm: 12.5, endKm: 47 };
    expect(mirrorWindow(mirrorWindow(w, 100), 100)).toEqual(w);
  });

  it('maps the whole trail to the whole trail', () => {
    expect(mirrorWindow({ startKm: 0, endKm: 100 }, 100)).toEqual({ startKm: 0, endKm: 100 });
  });
});

describe('eleBounds', () => {
  it('floors at 0 m and rounds the high point up', () => {
    expect(eleBounds([{ ele: 812 }, { ele: 1234 }])).toEqual({ floorM: 0, ceilingM: 1300 });
    expect(eleBounds([{ ele: 3000 }, { ele: 4401 }])).toEqual({ floorM: 0, ceilingM: 4500 });
  });

  it('drops the floor below sea level only for a track that goes there', () => {
    const b = eleBounds([{ ele: -12 }, { ele: 40 }]);
    expect(b.floorM).toBeLessThanOrEqual(-12);
    expect(b.ceilingM).toBeGreaterThanOrEqual(40);
  });

  it('keeps a minimum span for a flat or empty track', () => {
    expect(eleBounds([{ ele: 0 }, { ele: 0 }])).toEqual({ floorM: 0, ceilingM: MIN_ELE_SPAN_M });
    expect(eleBounds([])).toEqual({ floorM: 0, ceilingM: MIN_ELE_SPAN_M });
  });
});

describe('clampEleWindow', () => {
  const bounds = { floorM: 0, ceilingM: 1000 };

  it('keeps a valid window untouched', () => {
    expect(clampEleWindow(200, 600, bounds)).toEqual({ minM: 200, maxM: 600 });
  });

  it('shifts a zoomed-in window back inside floor and ceiling', () => {
    expect(clampEleWindow(-100, 300, bounds)).toEqual({ minM: 0, maxM: 400 });
    expect(clampEleWindow(800, 1200, bounds)).toEqual({ minM: 600, maxM: 1000 });
  });

  it('enforces the minimum span', () => {
    const w = clampEleWindow(500, 510, bounds);
    expect(w.maxM - w.minM).toBeCloseTo(MIN_ELE_SPAN_M, 6);
  });

  it('sits a zoomed-out window on the floor, up to the zoom-out limit', () => {
    expect(clampEleWindow(-500, 1500, bounds)).toEqual({ minM: 0, maxM: 2000 });
    expect(clampEleWindow(0, 100000, bounds)).toEqual({ minM: 0, maxM: 1000 * MAX_ELE_ZOOM_OUT });
  });
});

describe('zoomEleWindowAtFocal', () => {
  const bounds = { floorM: 0, ceilingM: 1000 };
  const layout = { top: 10, chartHeight: 200 };

  it('keeps the elevation under the focal point fixed', () => {
    const base = defaultEleWindow(bounds);
    const focalY = eleToY(750, base, layout);
    const next = zoomEleWindowAtFocal(base, 2, focalY, layout, bounds);
    expect(next.maxM - next.minM).toBeCloseTo(500, 6);
    expect(eleToY(750, next, layout)).toBeCloseTo(focalY, 6);
  });

  it('zooming out from the default keeps the axis on 0 m', () => {
    const next = zoomEleWindowAtFocal(defaultEleWindow(bounds), 0.5, 100, layout, bounds);
    expect(next).toEqual({ minM: 0, maxM: 2000 });
  });
});

describe('panEleWindowByPixels', () => {
  const bounds = { floorM: 0, ceilingM: 1000 };

  it('cannot move the default window', () => {
    expect(panEleWindowByPixels(defaultEleWindow(bounds), 80, 200, bounds)).toEqual({
      minM: 0,
      maxM: 1000,
    });
  });

  it('dragging down shows higher ground', () => {
    expect(panEleWindowByPixels({ minM: 0, maxM: 200 }, 100, 200, bounds)).toEqual({
      minM: 100,
      maxM: 300,
    });
  });
});

describe('scaleEleWindow', () => {
  const bounds = { floorM: 0, ceilingM: 1000 };

  it('keeps the floor and moves the top', () => {
    expect(scaleEleWindow({ minM: 0, maxM: 1000 }, 2, bounds)).toEqual({ minM: 0, maxM: 500 });
    expect(scaleEleWindow({ minM: 0, maxM: 1000 }, 0.5, bounds)).toEqual({ minM: 0, maxM: 2000 });
  });

  it('stops at the minimum span without lifting the floor', () => {
    expect(scaleEleWindow({ minM: 0, maxM: 60 }, 4, bounds)).toEqual({
      minM: 0,
      maxM: MIN_ELE_SPAN_M,
    });
  });
});

describe('pinchAxes', () => {
  it('zooms distance for fingers side by side', () => {
    expect(pinchAxes(200, 30)).toEqual({ x: true, y: false });
  });

  it('zooms elevation for fingers one above the other', () => {
    expect(pinchAxes(-20, 180)).toEqual({ x: false, y: true });
  });

  it('zooms both for a diagonal', () => {
    expect(pinchAxes(100, -100)).toEqual({ x: true, y: true });
  });
});
