#!/usr/bin/env bash
#
# The world build's last stage, unattended: wait for every shard drive-world.sh
# is merging, free the intermediates, join the shards into world.pmtiles,
# validate it, and upload it (the 2026-10 rebuild, #135).
#
#   setsid nohup bash contours/scripts/remote/finish-world.sh > logs/finish.log 2>&1 < /dev/null &
#
# Start it any time after drive-world.sh; it waits. While it waits it converts
# each merged shard to .pmtiles (what --join joins; it reuses a conversion
# newer than its shard), so only the last shard's convert is on the critical
# path. Events in logs/drive-events.log: FINAL-WAIT, SHARD-CONVERT-START|OK|FAILED,
# FINAL-ABORT, FINAL-CLEANUP, JOIN-START|OK|FAILED, VALIDATE-OK|FAILED,
# UPLOAD-WORLD-START|OK|FAILED.
#
# Disk: --join first converts the shards to .pmtiles (~0.9x the shard total),
# then tile-join writes world.mbtiles (~ the shard total) and pmtiles convert
# a temp file of similar size plus world.pmtiles, all while the shard files
# exist. So the DEM and every merged shard's tiers and batches (2.3 TB of
# tiers on the 2026-10 run) are deleted first; set KEEP_DEM=1 while anything
# else (an offline-pack build) still reads data/dem-glo30.
#
# The world `pmtiles convert` writes a temp file about the size of
# world.mbtiles to $TMPDIR (default /tmp, a small tmpfs on Fedora). On a box
# with two disks point TMPDIR at the one that does not hold public/data/tiles
# (the home-box layout in the runbook). The script refuses a RAM-backed
# TMPDIR at start, and checks free space before the join rather than hours
# into it (SKIP_DISK_CHECK=1 to override).

set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../../.."
# The cloud bootstraps write /etc/profile.d/geo.sh, bootstrap-fedora.sh the
# per-user one (TMPDIR on a real disk).
# shellcheck disable=SC1090,SC1091
for geo in /etc/profile.d/geo.sh "$HOME/.config/tracknotes/geo.sh"; do [ -f "$geo" ] && . "$geo"; done

read -r -a SHARDS <<< "${SHARDS:-oceania asia-east north-america asia-west africa europe south-america central-america rest iceland}"
EV=logs/drive-events.log
MARK=logs/markers
mkdir -p "$MARK"
ev() { echo "$(date -u +%FT%TZ) $*" >> "$EV"; }
fail() { ev "VALIDATE-FAILED $*"; exit 1; }
T=public/data/tiles
PS=$T/pmtiles-shards
mkdir -p "$PS"

TMP_ROOT="${TMPDIR:-/tmp}"
mkdir -p "$TMP_ROOT"
case "$(df -PT "$TMP_ROOT" | awk 'NR==2 {print $2}')" in
  tmpfs|ramfs)
    ev "FINAL-ABORT TMPDIR=$TMP_ROOT is RAM-backed; the world convert spills ~the size of world.mbtiles there"
    echo "TMPDIR=$TMP_ROOT is RAM-backed: export TMPDIR=<a directory on a real disk> and re-run." >&2
    exit 1 ;;
esac

# After a reboot or a kill: a conversion that never finished left a marker
# (and maybe a .tmp); clear both so it is started again.
for s in "${SHARDS[@]}"; do
  if [ -f "$MARK/convert-$s.started" ] && [ ! -f "$PS/world_$s.pmtiles" ]; then
    rm -f "$MARK/convert-$s.started" "$PS/world_$s.pmtiles.tmp"
  fi
done

fs_of() { df -P "$1" | awk 'NR==2 {print $1}'; }
free_gb_of() { echo $(( $(df -Pk "$1" | awk 'NR==2 {print $4}') / 1024 / 1024 )); }

# Same paths and temp-name convention as build-contours-world.ts --join.
convert_shard() {
  local s="$1"
  ev "SHARD-CONVERT-START $s"
  if pmtiles convert "$T/world_$s.mbtiles" "$PS/world_$s.pmtiles.tmp" > "logs/convert-$s.log" 2>&1 \
      && mv "$PS/world_$s.pmtiles.tmp" "$PS/world_$s.pmtiles"; then
    ev "SHARD-CONVERT-OK $s $(du -h "$PS/world_$s.pmtiles" | cut -f1)"
  else
    ev "SHARD-CONVERT-FAILED $s (--join retries it)"
  fi
}

ev "FINAL-WAIT"
while true; do
  done_n=0
  for s in "${SHARDS[@]}"; do
    if [ -f "$MARK/merge-$s.failed" ]; then ev "FINAL-ABORT merge of $s failed"; exit 1; fi
    # drive-world never merges a shard whose cells failed, so no merge marker will ever appear for it.
    if [ -f "$MARK/cells-$s.failed" ] && [ ! -f "$MARK/cells-$s.ok" ]; then ev "FINAL-ABORT cells of $s failed"; exit 1; fi
    if [ -f "$MARK/merge-$s.ok" ]; then
      done_n=$((done_n + 1))
      if [ ! -f "$MARK/convert-$s.started" ]; then touch "$MARK/convert-$s.started"; convert_shard "$s" & fi
    fi
  done
  [ "$done_n" = "${#SHARDS[@]}" ] && break
  sleep 120
done
wait

before=$(df -B1G --output=avail . | tail -1)
[ "${KEEP_DEM:-0}" = 1 ] || rm -rf data/dem-glo30
for s in "${SHARDS[@]}"; do rm -rf "data/tiles/contours-world/$s"; done
after=$(df -B1G --output=avail . | tail -1)
ev "FINAL-CLEANUP freed $((after - before)) GB, $after GB free"

# What the join still has to write, from the shard total S (2026-10: S ~700 GB):
# the shard conversions not yet made (~0.9 S), world.mbtiles (~S) and
# world.pmtiles (~0.9 S) beside the tiles, and the convert's temp (~0.9 S)
# in TMPDIR — the same disk, unless TMPDIR is elsewhere.
shards_gb=0; pending_conv_gb=0
for s in "${SHARDS[@]}"; do
  g=$(( $(stat -c %s "$T/world_$s.mbtiles") / 1024 / 1024 / 1024 ))
  shards_gb=$(( shards_gb + g ))
  [ -f "$PS/world_$s.pmtiles" ] || pending_conv_gb=$(( pending_conv_gb + g * 9 / 10 ))
done
need_tiles_gb=$(( pending_conv_gb + shards_gb + shards_gb * 9 / 10 ))
need_tmp_gb=$(( shards_gb * 9 / 10 ))
if [ "$(fs_of "$TMP_ROOT")" = "$(fs_of "$T")" ]; then
  need_tiles_gb=$(( need_tiles_gb + need_tmp_gb )); need_tmp_gb=0
fi
tiles_free_gb="$(free_gb_of "$T")"; tmp_free_gb="$(free_gb_of "$TMP_ROOT")"
ev "JOIN-DISK shards ${shards_gb} GB; tiles disk needs ~${need_tiles_gb} GB (${tiles_free_gb} free), TMPDIR needs ~${need_tmp_gb} GB (${tmp_free_gb} free)"
if [ "${SKIP_DISK_CHECK:-0}" != 1 ] && { [ "$tiles_free_gb" -lt "$need_tiles_gb" ] || [ "$tmp_free_gb" -lt "$need_tmp_gb" ]; }; then
  ev "FINAL-ABORT not enough disk for the join (free space, or set TMPDIR to the other disk; SKIP_DISK_CHECK=1 to try anyway)"
  exit 1
fi

ev "JOIN-START"
if ! npx tsx contours/scripts/build-contours-world.ts --join > logs/world-join.log 2>&1; then
  ev "JOIN-FAILED (tail: $(tail -1 logs/world-join.log | cut -c1-150))"; exit 1
fi
P=public/data/tiles/world.pmtiles
ev "JOIN-OK $(du -h "$P" | cut -f1)"

# Structure, zoom range, real tiles in three places, and the tier check: the
# Mt Sonder z9 tile must hold only 100 m contours (1,488 features on 2026-10).
pmtiles verify "$P" > logs/world-verify.log 2>&1 || fail "pmtiles verify"
pmtiles show "$P" > logs/world-show.txt 2>&1
{ grep -q "min zoom: 9" logs/world-show.txt && grep -q "max zoom: 15" logs/world-show.txt; } || fail "zoom range"
for zxy in "15 28450 18593" "12 2126 1459" "9 265 182"; do
  # shellcheck disable=SC2086  # z x y as three arguments
  [ "$(pmtiles tile "$P" $zxy | wc -c)" -gt 100 ] || fail "empty tile $zxy"
done
read -r nfeat bad < <(tippecanoe-decode -c "$P" 9 444 290 2>/dev/null | grep -o '"elevation": *[0-9.-]*' \
  | awk -F: '{e=$2+0; n++; if (e%100!=0) bad++} END {print n+0, bad+0}')
{ [ "$nfeat" -gt 500 ] && [ "$bad" = 0 ]; } || fail "Mt Sonder z9: $nfeat features, $bad not on 100 m"
ev "VALIDATE-OK Mt Sonder z9 $nfeat features"

# The shard files and world.mbtiles only matter for a re-join; the archive
# validated (and --join already removed the converted shards).
rm -f "$T"/world_*.mbtiles "$T/world.mbtiles"

ev "UPLOAD-WORLD-START"
if ./contours/scripts/remote/upload-world.sh > logs/upload-world.log 2>&1; then
  ev "UPLOAD-WORLD-OK"
else
  ev "UPLOAD-WORLD-FAILED (tail: $(tail -1 logs/upload-world.log | cut -c1-150))"
  exit 1
fi
