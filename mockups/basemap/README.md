# Basemap mockups

Four candidate basemap styles (Canopy topo, Alpine relief, Field sheet, Night) drawn with MapLibre over the app's own tiles:
the Protomaps basemap at `tiles.tracknotes.info`, the world contours at `tiles.contour-map-tiles.net`, Mapzen terrarium terrain for relief, and a Hansen tree-cover window for canopy density.
Two demo areas: the Overland Track and the Tararua leg of Te Araroa.
A design exploration, not app code: nothing here is built, tested or shipped.

```bash
./make-canopy.sh              # once: fetch the canopy windows (needs GDAL)
python3 -m http.server 8765   # then open http://localhost:8765
```

URL parameters, for screenshots: `style` (`canopy|relief|sun|night`), `area` (`overland|tararua`), `z`, `lat`, `lon`, `canopy=0`, `shade=0`, `contour=0`, `shot=1` (hides the controls).
`extract.py` regenerates `data/<area>.json` (route, waypoints, km marks) from `public/data/generated/`.
