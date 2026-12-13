#!/usr/bin/env bash
# Cut the two demo windows out of the Hansen Global Forest Change tree-cover layer
# (treecover2000, % canopy, 30 m, CC BY 4.0) and warp them to web-mercator PNGs at 40 m.
# The bounds must match AREAS[*].corners in index.html. Needs GDAL; reads only the
# rows it needs over HTTP (about 10 MB each).
set -euo pipefail
cd "$(dirname "$0")/data"
U=/vsicurl/https://storage.googleapis.com/earthenginepartners-hansen/GFC-2023-v1.11/Hansen_GFC-2023-v1.11_treecover2000
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cut() { # name tile west north east south
  gdal_translate -q -projwin "$3" "$4" "$5" "$6" "${U}_$2.tif" "$tmp/$1.tif"
  gdalwarp -q -overwrite -t_srs EPSG:3857 -r average -tr 40 40 "$tmp/$1.tif" "$tmp/$1-3857.tif"
  gdal_translate -q -of PNG "$tmp/$1-3857.tif" "$1-canopy.png"
  rm -f "$1-canopy.png.aux.xml"
  echo "data/$1-canopy.png"
}
cut overland 40S_140E 145.45 -41.38 146.62 -42.27
cut tararua 40S_170E 174.85 -40.30 175.85 -41.20
