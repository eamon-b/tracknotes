#!/usr/bin/env bash
#
# Upload the canopy archive (scripts/build-canopy.ts) to R2, where the app tile
# Worker serves it as the `canopy` source: tiles.tracknotes.info/canopy/{z}/{x}/{y}.pbf
# (contours/worker/wrangler.toml, [env.app.vars.SOURCES]).
#
# Writes to production. Prerequisites as for upload-tiles.sh:
#   - wrangler (a root devDependency: start this with `npm run upload:canopy`),
#     authenticated (wrangler login or CLOUDFLARE_API_TOKEN);
#   - for an archive over ~300 MiB (wrangler's limit), an rclone S3 remote for
#     R2 (RCLONE_REMOTE, default "r2"), set up as upload-tiles.sh describes.
#
# Usage:
#   npm run upload:canopy                       # data/canopy/canopy.pmtiles
#   npm run upload:canopy -- path/to/canopy.pmtiles
#
# The Worker keeps tiles in the edge cache for up to 24 h, so a re-upload
# reaches everyone within a day (contours/worker/README.md, "Staleness").
# Afterwards: `curl -s https://tiles.tracknotes.info/health` shows
# sources.canopy.ok true with maxZoom 12; then set CANOPY_UPLOADED in
# scripts/e2e-tile-check.mjs.

set -euo pipefail

BUCKET="${R2_BUCKET:-tracknotes-data}"
KEY="${CANOPY_KEY:-basemap/canopy.pmtiles}"
SRC="${1:-data/canopy/canopy.pmtiles}"
RCLONE_REMOTE="${RCLONE_REMOTE:-r2}"
WRANGLER_MAX_BYTES="${WRANGLER_MAX_BYTES:-$((300 * 1024 * 1024))}"
CACHE_CONTROL="public, max-age=86400"

if [ ! -f "$SRC" ]; then
  echo "Error: $SRC not found. Build it first: npm run build:canopy"
  exit 1
fi
if ! command -v pmtiles &> /dev/null; then
  echo "Error: pmtiles CLI not found (needed to verify the archive before upload)"
  exit 1
fi
pmtiles verify "$SRC"
pmtiles show "$SRC" | grep -E "^(min|max) zoom|^bounds|addressed tiles"

size=$(wc -c < "$SRC")
echo "Uploading $SRC ($((size / 1024 / 1024)) MB) to $BUCKET/$KEY"

if [ "$size" -le "$WRANGLER_MAX_BYTES" ]; then
  if ! command -v wrangler &> /dev/null; then
    echo "Error: wrangler not found. Run npm install, then start this with: npm run upload:canopy"
    exit 1
  fi
  wrangler r2 object put "$BUCKET/$KEY" \
    --remote \
    --file "$SRC" \
    --content-type "application/octet-stream" \
    --cache-control "$CACHE_CONTROL"
else
  if ! command -v rclone &> /dev/null || ! rclone listremotes | grep -q "^${RCLONE_REMOTE}:"; then
    echo "Error: the archive is over wrangler's upload limit and there is no rclone remote \"${RCLONE_REMOTE}\"."
    echo "Set one up as scripts/upload-tiles.sh describes (print_rclone_setup), then re-run with RCLONE_REMOTE=<name>."
    exit 1
  fi
  rclone copyto --progress --s3-no-check-bucket \
    --s3-upload-cutoff 64M --s3-chunk-size 64M \
    --header-upload "Cache-Control: $CACHE_CONTROL" \
    --header-upload "Content-Type: application/octet-stream" \
    "$SRC" "${RCLONE_REMOTE}:$BUCKET/$KEY"
fi

echo "Uploaded. Check: curl -s https://tiles.tracknotes.info/health (sources.canopy)"
