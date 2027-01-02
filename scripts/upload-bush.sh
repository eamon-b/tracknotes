#!/usr/bin/env bash
#
# Upload bush map areas (scripts/lidar/build-bush-area.sh) to R2, where the site
# and the app read them: https://data.tracknotes.info/bush/<id>/<rev>/{z}/{x}/{y}.pbf
#
# Writes to production. Needs rclone with an R2 remote (RCLONE_REMOTE, default
# "r2"), set up as upload-tiles.sh describes.
#
#   npm run upload:bush -- <id>...             # upload, and print each area's rev
#   npm run upload:bush -- --dry-run <id>...   # only print the revs
#
# <rev> is a hash of the area's tiles: a rebuild goes to a new directory and
# never changes what a released app reads. Put it in BUSH_AREAS (@lib/bush-map).
set -euo pipefail

BUCKET="${R2_BUCKET:-tracknotes-data}"
PUBLIC_URL="${TILE_PUBLIC_URL:-https://data.tracknotes.info}"
REMOTE="${RCLONE_REMOTE:-r2}"
dir="${BUSH_OUT:-$(cd "$(dirname "$0")/.." && pwd)/data/bush}"

dry=0
if [ "${1:-}" = "--dry-run" ]; then dry=1; shift; fi
if [ $# -eq 0 ]; then echo "Usage: upload-bush.sh [--dry-run] <id>..."; exit 1; fi

for id in "$@"; do
  src="$dir/$id"
  if [ ! -d "$src" ]; then echo "Error: $src not found. Build it first."; exit 1; fi
  if [ -n "$(find "$src" -type f ! -name '*.pbf')" ]; then echo "Error: $src holds more than tiles."; exit 1; fi
  rev=$(cd "$src" && find . -type f | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c1-12)
  echo "$id rev: '$rev', $(find "$src" -type f | wc -l) tiles"
  if [ "$dry" = 1 ]; then continue; fi
  dest="$REMOTE:$BUCKET/bush/$id/$rev"
  rclone copy --s3-no-check-bucket --transfers 16 --checksum \
    --header-upload "Content-Type: application/x-protobuf" \
    --header-upload "Cache-Control: public, max-age=31536000, immutable" \
    "$src" "$dest"
  rclone check --one-way "$src" "$dest"
  sample=$(cd "$src" && find . -type f | LC_ALL=C sort | sed -n '1s|^\./||p')
  curl --silent --fail --output /dev/null "$PUBLIC_URL/bush/$id/$rev/$sample"
  echo "  Served at $PUBLIC_URL/bush/$id/$rev/"
done
