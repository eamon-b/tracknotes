#!/usr/bin/env bash
#
# The world build's last stage, unattended: wait for drive-world.sh to merge
# and convert every shard, free what is left, join the shards into
# world.pmtiles, validate it, and upload it (#135, #397).
#
#   setsid nohup bash contours/scripts/remote/finish-world.sh > logs/finish.log 2>&1 < /dev/null &
#
# Start it any time after drive-world.sh; it waits for a convert-<shard>.ok
# marker per shard (drive-world.sh converts each shard to
# public/data/tiles/pmtiles-shards/world_<shard>.pmtiles as it lands). Events
# in logs/drive-events.log: FINAL-WAIT, FINAL-ABORT, FINAL-CLEANUP, JOIN-DISK,
# JOIN-START|OK|FAILED, VALIDATE-OK|FAILED, UPLOAD-WORLD-START|OK|FAILED.
#
# Disk: the join runs with --lean-disk. tile-join writes world.mbtiles (~1.2x
# the shard pmtiles) beside the shards, the shards are then deleted, and
# `pmtiles convert` writes world.pmtiles (~1x) beside world.mbtiles with a
# temp file (~1.2x) in $TMPDIR. On a box with two disks point TMPDIR at the
# one that does not hold public/data/tiles (the home-box layout, runbook 6c);
# the DEM is deleted first so the internal disk has the room. The script
# refuses a RAM-backed TMPDIR at start (Fedora's /tmp is a small tmpfs) and
# checks both disks before the join (SKIP_DISK_CHECK=1 to override).
# KEEP_SHARDS=1 joins without --lean-disk (keeps the shards until the archive
# validates; needs ~1x the shards more disk). KEEP_DEM=1 keeps data/dem-glo30
# for an offline-pack build still reading it.
#
# Re-run it after a reboot: a validated world.pmtiles goes straight to the
# upload, and a world.mbtiles whose tile-join finished is converted again
# without the shards.

set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../../.."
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
P=$T/world.pmtiles
VALIDATED="$MARK/world-validated.ok"

if [ -L "$T" ] && [ ! -d "$T" ]; then
  ev "FINAL-ABORT $T -> $(readlink "$T") is missing (build disk not mounted?)"; exit 1
fi
TMP_ROOT="${TMPDIR:-/tmp}"
mkdir -p "$TMP_ROOT" "$PS"
case "$(df -PT "$TMP_ROOT" | awk 'NR==2 {print $2}')" in
  tmpfs|ramfs)
    ev "FINAL-ABORT TMPDIR=$TMP_ROOT is RAM-backed; the world convert spills ~the size of world.mbtiles there"
    echo "TMPDIR=$TMP_ROOT is RAM-backed: export TMPDIR=<a directory on a real disk> and re-run." >&2
    exit 1 ;;
esac

fs_of() { df -P "$1" | awk 'NR==2 {print $1}'; }
free_gb_of() { df -Pk "$1" | awk 'NR==2 {print int($4 / 1048576)}'; }
gb_of() { du -sk "$@" 2> /dev/null | awk '{s += $1} END {print int(s / 1048576)}'; }

if [ -f "$VALIDATED" ] && [ -f "$P" ]; then
  ev "FINAL-RESUME world.pmtiles validated earlier; uploading"
else
  rm -f "$VALIDATED"

  ev "FINAL-WAIT"
  while true; do
    done_n=0
    for s in "${SHARDS[@]}"; do
      for stage in cells merge convert; do
        if [ -f "$MARK/$stage-$s.failed" ] && [ ! -f "$MARK/$stage-$s.ok" ]; then ev "FINAL-ABORT $stage of $s failed"; exit 1; fi
      done
      [ -f "$MARK/convert-$s.ok" ] && done_n=$((done_n + 1))
    done
    [ "$done_n" = "${#SHARDS[@]}" ] && break
    # A re-run after the join already removed the shards: nothing to wait for.
    [ -f "$T/world.mbtiles.done" ] && break
    sleep 120
  done

  before=$(( $(free_gb_of .) + $(free_gb_of "$T") ))
  [ "${KEEP_DEM:-0}" = 1 ] || rm -rf data/dem-glo30
  for s in "${SHARDS[@]}"; do rm -rf "data/tiles/contours-world/$s"; done
  rm -rf "$T/convert-tmp"
  after=$(( $(free_gb_of .) + $(free_gb_of "$T") ))
  ev "FINAL-CLEANUP freed $((after - before)) GB; $(free_gb_of "$T") GB free for the tiles, $(free_gb_of "$TMP_ROOT") GB in TMPDIR"

  # What the join still writes, from the shard pmtiles total S (2026-10:
  # ~630 GB): world.mbtiles ~1.2 S beside the shards (Sept 2026: 806 GB from
  # 763 GB of shard mbtiles, and the pmtiles shards are ~0.9 of those); then,
  # the shards gone, world.pmtiles ~S beside it and the convert's temp ~1.2 S in TMPDIR (on the
  # tiles disk too, if TMPDIR shares it). With KEEP_SHARDS=1 the shards stay.
  if [ -f "$T/world.mbtiles.done" ] && [ -f "$T/world.mbtiles" ]; then
    # Resuming a convert: world.mbtiles is already on disk, the shards gone.
    S=$(( $(gb_of "$T/world.mbtiles") * 10 / 12 )); join_gb=0; shards_freed=0
  else
    S="$(gb_of "$PS" "$T"/world_*.mbtiles)"; join_gb=$(( S * 12 / 10 )); shards_freed=$S
    [ "${KEEP_SHARDS:-0}" = 1 ] && shards_freed=0
  fi
  need_tmp_gb=$(( S * 12 / 10 ))
  # Peak 1, the join: world.mbtiles. Peak 2, the convert: world.mbtiles plus
  # world.pmtiles (plus the temp if TMPDIR shares the disk), less the shards
  # --lean-disk deleted after the join.
  convert_gb=$(( join_gb + S - shards_freed ))
  if [ "$(fs_of "$TMP_ROOT")" = "$(fs_of "$T")" ]; then
    convert_gb=$(( convert_gb + need_tmp_gb )); need_tmp_gb=0
  fi
  need_tiles_gb=$(( convert_gb > join_gb ? convert_gb : join_gb ))
  tiles_free_gb="$(free_gb_of "$T")"; tmp_free_gb="$(free_gb_of "$TMP_ROOT")"
  ev "JOIN-DISK shards ~${S} GB; tiles disk needs ~${need_tiles_gb} GB (${tiles_free_gb} free), TMPDIR needs ~${need_tmp_gb} GB (${tmp_free_gb} free)"
  if [ "${SKIP_DISK_CHECK:-0}" != 1 ] && { [ "$tiles_free_gb" -lt "$need_tiles_gb" ] || [ "$tmp_free_gb" -lt "$need_tmp_gb" ]; }; then
    ev "FINAL-ABORT not enough disk for the join (free space, or set TMPDIR to the other disk; SKIP_DISK_CHECK=1 to try anyway)"
    exit 1
  fi

  ev "JOIN-START"
  lean=(--lean-disk); [ "${KEEP_SHARDS:-0}" = 1 ] && lean=()
  if ! npx tsx contours/scripts/build-contours-world.ts --join "${lean[@]}" > logs/world-join.log 2>&1; then
    ev "JOIN-FAILED (tail: $(tail -1 logs/world-join.log | cut -c1-150))"; exit 1
  fi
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
  touch "$VALIDATED"

  # Only a re-join reads these; the archive validated.
  rm -f "$T"/world_*.mbtiles "$T/world.mbtiles" "$T/world.mbtiles.done"
fi

# With UPLOADER=resumable (the home box) a re-run sends only the parts R2
# lacks; rclone, the default, starts the file again.
ev "UPLOAD-WORLD-START"
if ./contours/scripts/remote/upload-world.sh > logs/upload-world.log 2>&1; then
  ev "UPLOAD-WORLD-OK"
else
  ev "UPLOAD-WORLD-FAILED (tail: $(tail -1 logs/upload-world.log | cut -c1-150))"
  exit 1
fi
