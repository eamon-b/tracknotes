#!/usr/bin/env bash
# Join sections of a trail, each built by build-bush-area.sh, into one bush map area under data/bush/<id>/.
#   scripts/lidar/join-bush-areas.sh <id> <section>...      # each section a directory of tiles
# The sections may include the area itself as it stands. Sections must not overlap: both would be drawn.
set -euo pipefail
if [ $# -lt 3 ]; then echo "Usage: join-bush-areas.sh <id> <section> <section>..."; exit 1; fi
id=$1
shift
root=$(cd "$(dirname "$0")/../.." && pwd)
out="${BUSH_OUT:-$root/data/bush}/$id"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
parts=()
for dir in "$@"; do
  part="$work/${#parts[@]}"
  cp -r "$dir" "$part"
  # tile-join reads a directory only with its metadata, which an area does not keep.
  echo '{"name":"bush","format":"pbf","minzoom":"12","maxzoom":"16"}' > "$part/metadata.json"
  parts+=("$part")
done
tile-join -q --no-tile-compression --no-tile-size-limit -e "$work/joined" "${parts[@]}"
rm "$work/joined/metadata.json"
rm -rf "$out"
mkdir -p "$(dirname "$out")"
mv "$work/joined" "$out"
echo "$out: $(find "$out" -name '*.pbf' | wc -l) tiles"
