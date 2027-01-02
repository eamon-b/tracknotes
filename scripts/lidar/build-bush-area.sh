#!/usr/bin/env bash
# Point clouds -> one bush map area under public/data/bush/<id>/.
#   scripts/lidar/build-bush-area.sh <id> <epsg> <file.laz>...
# Then add the area to public/data/bush/index.json. PYTHON picks the interpreter
# (it needs numpy, scipy and laspy[lazrs]). CLIP="W S E N" (metres, in the clouds'
# own CRS) uses only that box of them. BOULDERS=no leaves boulders out.
set -euo pipefail
boulders=${BOULDERS:-yes}
id=$1 epsg=$2
shift 2
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
"${PYTHON:-python3}" "$here/bush_map.py" --epsg "$epsg" --out "$work" ${CLIP:+--clip $CLIP} $([ "$boulders" = no ] && echo --no-boulders || true) "$@"
out="${BUSH_OUT:-$root/public/data/bush}/$id"
rm -rf "$out"
mkdir -p "$(dirname "$out")"
tippecanoe -q --no-tile-compression -Z12 -z16 -e "$out" \
  --no-feature-limit --no-tile-size-limit --detect-shared-borders --simplification=4 \
  -L vegetation:"$work/vegetation.geojson" -L cliffs:"$work/cliffs.geojson" \
  $([ "$boulders" = no ] || echo "-L boulders:$work/boulders.geojson") -L contours:"$work/contours.geojson"
python3 -c "import json,sys; m=json.load(open(sys.argv[1])); print('bounds', m['bounds'], 'zooms', m['minzoom'], m['maxzoom'])" "$out/metadata.json"
rm "$out/metadata.json"
du -sh "$out"
