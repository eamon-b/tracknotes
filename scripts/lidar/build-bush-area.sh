#!/usr/bin/env bash
# Point clouds -> one bush map area under data/bush/<id>/ (not committed).
#   scripts/lidar/build-bush-area.sh <id> <epsg> [bush_map.py options] <file.laz>...
# Then `npm run upload:bush -- <id>` and add the area to @lib/bush-map. PYTHON picks the interpreter
# (it needs numpy, scipy and laspy[lazrs]).
set -euo pipefail
id=$1 epsg=$2
shift 2
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
"${PYTHON:-python3}" "$here/bush_map.py" --epsg "$epsg" --out "$work" "$@"
out="${BUSH_OUT:-$root/data/bush}/$id"
rm -rf "$out"
mkdir -p "$(dirname "$out")"
layers=()
for layer in vegetation cliffs boulders contours; do
  # An area built without boulders has no such layer.
  if grep -q '"geometry"' "$work/$layer.geojson"; then layers+=(-L "$layer:$work/$layer.geojson"); fi
done
tippecanoe -q --no-tile-compression -Z12 -z16 -e "$out" \
  --no-feature-limit --no-tile-size-limit --detect-shared-borders --simplification=4 "${layers[@]}"
python3 -c "import json,sys; m=json.load(open(sys.argv[1])); print('bounds', m['bounds'], 'zooms', m['minzoom'], m['maxzoom'])" "$out/metadata.json"
rm "$out/metadata.json"
du -sh "$out"
