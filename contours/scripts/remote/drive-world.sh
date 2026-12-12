#!/usr/bin/env bash
#
# Drive every world shard through DEM fetch, cells, merge and conversion on
# one box, with no human in the loop (the 2026-10 rebuild, #135; the home box,
# #397). One scheduler, two budgets:
#
#   disk - the build streams shard by shard. A shard's DEM tiles are purged
#          as its cells finish; its tiers are deleted as soon as its merge
#          validates; its mbtiles once its .pmtiles conversion verifies. The
#          cell lane only starts a shard when the build disk has room for its
#          tiers (TIER_GB below) plus what the merges in flight will still
#          write. The whole world then fits a 2 TB build disk (runbook 6c);
#          on a big cloud disk the gate simply never waits.
#   RAM  - cell processes, tippecanoe jobs and shard conversions all reserve
#          from one budget (MEM_BUDGET_GB), and a job also waits for that much
#          MemAvailable, so the desktop or anything else on the box counts
#          too. The OOM killer is silent (runbook section 8).
#
# Lanes, all running at once:
#   fetch  - each shard's GLO-30 DEM, at most FETCH_AHEAD shards ahead of the
#            cell lane, retried: Node's bundled HTTP client dies with an
#            uncaught AssertionError (undici Parser.finish) every few hundred
#            tiles. Downloads land via .part files, so a crash costs nothing
#            but a restart.
#   cells  - one shard at a time with --cells-only and --purge-dem, largest
#            first, after a top-up fetch (a neighbour's purge may have taken
#            a border tile this shard shares).
#   jobs   - a pool of tippecanoe jobs and conversions. A shard whose merge
#            splits into several batches (asia-east has 8) is fanned out into
#            one `--batches-only --batch i` job per batch, then joined with
#            --join-batches (which keeps the batches until the join succeeds);
#            a one-batch shard is merged in one job. Every merge runs with
#            --clean-work. Each merged shard is converted to
#            public/data/tiles/pmtiles-shards/world_<shard>.pmtiles (what
#            --join joins) without deduplication, its temp on the build disk.
#
# Run it detached from the checkout:
#   setsid nohup bash contours/scripts/remote/drive-world.sh > logs/drive.log 2>&1 < /dev/null &
#
# Environment (defaults come from the box):
#   SHARDS           shard order (default: largest first, ice sheets left out)
#   CELL_PARALLEL    most cell processes (default: nproc - 6; fewer if RAM is short)
#   MEM_BUDGET_GB    RAM the build may reserve (default: MemTotal - 3 GiB)
#   MAX_JOBS         most tippecanoe jobs + conversions at once (default: nproc / 2)
#   JOB_GB           RAM reserved per tippecanoe job (default 3; peaks ~2.5 GB)
#   DISK_RESERVE_GB  free space the disk gate always keeps (default 100)
#   FETCH_AHEAD      shards fetched ahead of the cell lane (default 1)
#   FETCH_PARALLEL   DEM tiles downloaded at once (default 4; 8 doubled a home link)
#   SPLIT_BATCHES=0  merge each shard's batches in sequence in one job
#   KEEP_TIERS=1     keep each shard's tiers after its merge (re-tune without
#                    re-running cells; needs ~2.3 TB more disk)
#   KEEP_DEM=1       never purge DEM tiles (an offline-pack build reads them)
#
# One line per event in logs/drive-events.log:
#   FETCH-*, CELLS-*, CELLS-WAIT-DISK, BATCHES, BATCH-*, MERGE-*,
#   CONVERT-*, MERGES-DONE, ALL-DONE.
# Markers in logs/markers/ make a re-run resume where it stopped (re-run it
# after a reboot); contours/scripts/remote/finish-world.sh takes over once
# every shard has a convert-<shard>.ok marker.

set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../../.."
# The cloud bootstraps write /etc/profile.d/geo.sh, bootstrap-fedora.sh the
# per-user one (TMPDIR on a real disk).
# shellcheck disable=SC1090,SC1091
for geo in /etc/profile.d/geo.sh "$HOME/.config/tracknotes/geo.sh"; do [ -f "$geo" ] && . "$geo"; done

read -r -a SHARDS <<< "${SHARDS:-oceania asia-east north-america asia-west africa europe south-america central-america rest iceland}"
NPROC="$(nproc)"
MEM_GIB="$(awk '/^MemTotal:/ {print int($2 / 1048576)}' /proc/meminfo)"
CELL_PARALLEL="${CELL_PARALLEL:-$(nproc --ignore=6)}"
MEM_BUDGET_GB="${MEM_BUDGET_GB:-$(( MEM_GIB > 5 ? MEM_GIB - 3 : 2 ))}"
MAX_JOBS="${MAX_JOBS:-$(( NPROC / 2 > 1 ? NPROC / 2 : 1 ))}"
JOB_GB="${JOB_GB:-3}"
DISK_RESERVE_GB="${DISK_RESERVE_GB:-100}"
FETCH_AHEAD="${FETCH_AHEAD:-1}"
FETCH_PARALLEL="${FETCH_PARALLEL:-4}"
FETCH_ATTEMPTS="${FETCH_ATTEMPTS:-25}"
SPLIT_BATCHES="${SPLIT_BATCHES:-1}"
KEEP_TIERS="${KEEP_TIERS:-0}"
KEEP_DEM="${KEEP_DEM:-0}"

LOGS=logs
EV=$LOGS/drive-events.log
MARK=$LOGS/markers
W=data/tiles/contours-world
T=public/data/tiles
PS=$T/pmtiles-shards
CONV_TMP=$T/convert-tmp
ev() { echo "$(date -u +%FT%TZ) $*" >> "$EV"; }

# A build disk that is not mounted after a reboot leaves the symlinks
# dangling; every lane would fail and poison its markers. Stop instead.
for d in "$W" "$T"; do
  if [ -L "$d" ] && [ ! -d "$d" ]; then
    mkdir -p "$LOGS"; ev "DRIVER-ABORT $d -> $(readlink "$d") is missing (build disk not mounted?)"
    echo "$d -> $(readlink "$d") is missing: mount the build disk and re-run." >&2
    exit 1
  fi
done
mkdir -p "$MARK" "$W" "$PS" "$CONV_TMP"

# --- Sizes ---

# Staged tiers per shard, GB, measured 2026-10 (runbook section 1); the small
# ones are estimates from their merged size. Only the disk gate reads these,
# before a shard's cells exist; afterwards the real size is used.
TIER_GB() {
  case "$1" in
    asia-east) echo 680 ;; north-america) echo 406 ;; asia-west) echo 403 ;;
    south-america) echo 280 ;; africa) echo 247 ;; europe) echo 136 ;;
    oceania) echo 107 ;; central-america) echo 60 ;; rest) echo 20 ;; iceland) echo 5 ;;
    *) echo 700 ;;
  esac
}
gb_of() { du -sk "$@" 2> /dev/null | awk '{s += $1} END {print int(s / 1048576)}'; }
free_gb() { df -Pk "$1" | awk 'NR==2 {print int($4 / 1048576)}'; }
mem_available_gb() { awk '/^MemAvailable:/ {print int($2 / 1048576)}' /proc/meminfo; }
is_running() { [ -f "$MARK/$1.started" ] && [ ! -f "$MARK/$1.ok" ] && [ ! -f "$MARK/$1.failed" ]; }

# Disk the shards in flight will still write: a merge writes batches, their
# join-time .pmtiles copies and the shard mbtiles (~0.9x its tiers at the
# join's peak, before --clean-work frees the tiers); a
# conversion writes about its mbtiles again (pmtiles + temp) before the
# mbtiles goes.
disk_pending_gb() {
  local s total=0 tiers grown
  for s in "${SHARDS[@]}"; do
    [ -f "$MARK/cells-$s.ok" ] || continue
    [ -f "$MARK/convert-$s.ok" ] && continue
    if [ ! -f "$MARK/merge-$s.ok" ]; then
      tiers="$(cat "$MARK/tiers-$s.gb" 2> /dev/null || TIER_GB "$s")"
      grown=$(( $(gb_of "$W/$s" "$T/world_$s.mbtiles") - tiers ))
      [ "$grown" -lt 0 ] && grown=0
      [ $(( tiers * 9 / 10 - grown )) -gt 0 ] && total=$(( total + tiers * 9 / 10 - grown ))
    else
      total=$(( total + $(gb_of "$T/world_$s.mbtiles") ))
    fi
  done
  echo "$total"
}

# RAM reserved by what is running: each .started marker holds its GB.
reserved_gb() {
  local f n=0
  for f in "$MARK"/*.started; do
    [ -e "$f" ] || continue
    [ -f "${f%.started}.ok" ] || [ -f "${f%.started}.failed" ] || n=$(( n + $(cat "$f" 2> /dev/null || echo 0) ))
  done
  echo "$n"
}
running_jobs() {
  local f n=0
  for f in "$MARK"/merge-*.started "$MARK"/batch-*.started "$MARK"/convert-*.started; do
    [ -e "$f" ] || continue
    [ -f "${f%.started}.ok" ] || [ -f "${f%.started}.failed" ] || n=$((n + 1))
  done
  echo "$n"
}
can_admit() { # GB
  [ "$(running_jobs)" -lt "$MAX_JOBS" ] \
    && [ $(( $(reserved_gb) + $1 )) -le "$MEM_BUDGET_GB" ] \
    && [ "$(mem_available_gb)" -ge "$1" ]
}

# --- Fetch ---

fetch_shard() {
  local s="$1" i
  for i in $(seq 1 "$FETCH_ATTEMPTS"); do
    if npx tsx scripts/fetch-dem-copernicus.ts --shard "$s" --parallel "$FETCH_PARALLEL" >> "$LOGS/fetch-$s.log" 2>&1; then return 0; fi
    ev "FETCH-RETRY $s attempt $i"; sleep 20
  done
  return 1
}

fetch_lane() {
  local i s prev
  for i in "${!SHARDS[@]}"; do
    s="${SHARDS[$i]}"
    [ -f "$MARK/fetch-$s.ok" ] && continue
    # Stay FETCH_AHEAD shards ahead of the cells, so the DEM on disk is the
    # shard being built plus the next.
    if [ $(( i - 1 - FETCH_AHEAD )) -ge 0 ]; then
      prev="${SHARDS[$(( i - 1 - FETCH_AHEAD ))]}"
      while [ ! -f "$MARK/cells-$prev.ok" ] && [ ! -f "$MARK/cells-$prev.failed" ]; do sleep 60; done
    fi
    if fetch_shard "$s"; then touch "$MARK/fetch-$s.ok"; ev "FETCH-OK $s"
    else touch "$MARK/fetch-$s.failed"; ev "FETCH-FAILED $s"; fi
  done
}

# --- Cells ---

cell_lane() {
  local s need have pending waited par gb ok i purge
  for s in "${SHARDS[@]}"; do
    [ -f "$MARK/cells-$s.ok" ] && continue
    while [ ! -f "$MARK/fetch-$s.ok" ]; do
      if [ -f "$MARK/fetch-$s.failed" ]; then touch "$MARK/cells-$s.failed"; ev "CELLS-FAILED $s (no DEM)"; continue 2; fi
      sleep 60
    done

    # Disk gate: room for this shard's tiers on top of what is in flight. If
    # nothing in flight will free space, waiting cannot help: go anyway.
    waited=0
    while true; do
      pending="$(disk_pending_gb)"; have="$(free_gb "$W")"
      need=$(( $(TIER_GB "$s") + pending + DISK_RESERVE_GB ))
      [ "$have" -ge "$need" ] && break
      if [ "$pending" = 0 ] && [ "$(running_jobs)" = 0 ]; then
        ev "CELLS-DISK-OVERRIDE $s (${have} GB free, ~${need} GB wanted, nothing in flight to free)"; break
      fi
      [ "$waited" = 0 ] && ev "CELLS-WAIT-DISK $s (${have} GB free, ~${need} GB wanted)"
      waited=1; sleep 60
    done

    # A neighbour's --purge-dem may have deleted a border tile this shard
    # shares; the fetcher skips what is on disk, so this is a quick top-up.
    if ! fetch_shard "$s"; then touch "$MARK/cells-$s.failed"; ev "CELLS-FAILED $s (DEM top-up)"; continue; fi

    # RAM: ~0.4 GB per cell process, from what the jobs have not reserved.
    par=$(( (MEM_BUDGET_GB - $(reserved_gb)) * 10 / 4 ))
    [ "$par" -gt "$CELL_PARALLEL" ] && par="$CELL_PARALLEL"
    [ "$par" -lt 2 ] && par=2
    gb=$(( (par * 4 + 9) / 10 ))
    purge=(); [ "$KEEP_DEM" = 1 ] && purge=(--no-purge-dem)
    ok=0
    for i in 1 2 3; do
      echo "$gb" > "$MARK/cells-$s.started"
      ev "CELLS-START $s attempt $i (x$par)"
      if BUILD_EXTRA_ARGS=--cells-only MIN_FREE_DISK_GB=0 ./contours/scripts/remote/run-shard.sh "$s" "$par" --fg --no-fetch "${purge[@]}" \
          >> "$LOGS/cells-$s.log" 2>&1; then ok=1; break; fi
      ev "CELLS-RETRY $s (tail: $(tail -1 "$LOGS/cells-$s.log" | cut -c1-150))"; sleep 30
    done
    if [ $ok = 1 ]; then
      gb_of "$W/$s" > "$MARK/tiers-$s.gb"
      touch "$MARK/cells-$s.ok"; ev "CELLS-OK $s ($(cat "$MARK/tiers-$s.gb") GB of tiers)"
    else touch "$MARK/cells-$s.failed"; ev "CELLS-FAILED $s"; fi
  done
  touch "$MARK/cell-lane.done"; ev "CELL-LANE-DONE"
}

# --- Jobs ---

# One batch of a split shard, tiled alongside its siblings. Each process tiles
# under its own temp name and marks the batch only once it is renamed into
# place; the last one to finish writes batches.json for --join-batches. A
# batch that fails here is re-tiled by the shard's merge.
batch_one() {
  local s="$1" b="$2" ok=0 i
  for i in 1 2; do
    ev "BATCH-START $s $b attempt $i"
    if npx tsx contours/scripts/build-contours-world.ts --shard "$s" --merge-only --batches-only --batch "$b" \
        >> "$LOGS/batch-$s-$b.log" 2>&1; then ok=1; break; fi
    ev "BATCH-RETRY $s $b (tail: $(tail -1 "$LOGS/batch-$s-$b.log" | cut -c1-150))"; sleep 30
  done
  if [ $ok = 1 ]; then touch "$MARK/batch-$s-$b.ok"; ev "BATCH-OK $s $b"
  else touch "$MARK/batch-$s-$b.failed"; ev "BATCH-FAILED $s $b (the shard merge re-tiles it)"; fi
}

# The merge, then --clean-work. A fully batched shard is joined with
# --join-batches, which deletes its batches only once the join succeeded; a
# retry after that fails (or a shard with a failed batch) does the full
# --merge-only, reusing every batch still on disk.
merge_one() {
  local s="$1" ok=0 i extra
  for i in 1 2 3; do
    extra="--clean-work"; [ "$KEEP_TIERS" = 1 ] && extra=""
    if [ "$i" = 1 ] && [ -f "$W/$s/batches.json" ]; then extra="--join-batches $extra"; fi
    ev "MERGE-START $s attempt $i${extra:+ ($extra)}"
    if BUILD_EXTRA_ARGS="$extra" MIN_FREE_DISK_GB=0 ./contours/scripts/remote/run-shard.sh "$s" 8 --merge-only --no-purge-dem --fg \
        >> "$LOGS/merge-$s.log" 2>&1; then ok=1; break; fi
    ev "MERGE-RETRY $s (tail: $(tail -1 "$LOGS/merge-$s.log" | cut -c1-150))"; sleep 30
  done
  if [ $ok = 1 ]; then touch "$MARK/merge-$s.ok"; ev "MERGE-OK $s $(du -h "$T/world_$s.mbtiles" | cut -f1)"
  else touch "$MARK/merge-$s.failed"; ev "MERGE-FAILED $s"; fi
}

# Shard mbtiles -> verified .pmtiles, then the mbtiles goes. No dedup (the
# shards are intermediates, and the hash map is the convert's RAM cost); the
# temp file on the build disk, not in $TMPDIR next to the DEM.
convert_one() {
  local s="$1" ok=0 i out="$PS/world_$s.pmtiles"
  for i in 1 2; do
    ev "CONVERT-START $s attempt $i"
    rm -f "$out.tmp"
    if pmtiles convert --no-deduplication --tmpdir "$CONV_TMP" "$T/world_$s.mbtiles" "$out.tmp" > "$LOGS/convert-$s.log" 2>&1 \
        && pmtiles verify "$out.tmp" >> "$LOGS/convert-$s.log" 2>&1 \
        && mv "$out.tmp" "$out"; then ok=1; break; fi
    ev "CONVERT-RETRY $s (tail: $(tail -1 "$LOGS/convert-$s.log" | cut -c1-150))"; sleep 30
  done
  if [ $ok = 1 ]; then
    rm -f "$T/world_$s.mbtiles"
    touch "$MARK/convert-$s.ok"; ev "CONVERT-OK $s $(du -h "$out" | cut -f1)"
  else rm -f "$out.tmp"; touch "$MARK/convert-$s.failed"; ev "CONVERT-FAILED $s"; fi
}

# How many batches the shard's merge splits into (seconds: it only stats the
# staged tiers). A failure is not cached: it is logged and retried next pass.
count_batches() {
  local s="$1" n
  n="$(npx tsx contours/scripts/build-contours-world.ts --shard "$s" --count-batches 2>> "$LOGS/count-$s.log" \
    | tee -a "$LOGS/count-$s.log" | sed -n 's/^batch-count: \([0-9][0-9]*\)$/\1/p')"
  if [ -z "$n" ]; then ev "COUNT-FAILED $s (retrying; see $LOGS/count-$s.log)"; return 1; fi
  echo "$n" > "$MARK/batches-$s.count"
  ev "BATCHES $s $n"
}

start_job() { # marker GB command...
  local marker="$1" gb="$2"; shift 2
  echo "$gb" > "$MARK/$marker.started"
  "$@" &
}

job_pool() {
  local s n b open conv_gb pending
  while true; do
    pending=0
    for s in "${SHARDS[@]}"; do
      [ -f "$MARK/cells-$s.failed" ] && continue
      { [ -f "$MARK/convert-$s.ok" ] || [ -f "$MARK/convert-$s.failed" ] || [ -f "$MARK/merge-$s.failed" ]; } && continue
      pending=$((pending + 1))
      [ -f "$MARK/cells-$s.ok" ] || continue

      # Conversion first: it frees the most disk soonest.
      if [ -f "$MARK/merge-$s.ok" ]; then
        if ! is_running "convert-$s"; then
          conv_gb=$(( $(gb_of "$T/world_$s.mbtiles") / 50 + 1 ))
          can_admit "$conv_gb" && start_job "convert-$s" "$conv_gb" convert_one "$s"
        fi
        continue
      fi
      is_running "merge-$s" && continue

      n=1
      if [ "$SPLIT_BATCHES" = 1 ]; then
        [ -f "$MARK/batches-$s.count" ] || count_batches "$s" || continue
        n="$(cat "$MARK/batches-$s.count")"
      fi
      open=0
      if [ "$n" -gt 1 ]; then
        for b in $(seq 0 $((n - 1))); do
          { [ -f "$MARK/batch-$s-$b.ok" ] || [ -f "$MARK/batch-$s-$b.failed" ]; } && continue
          open=$((open + 1))
          is_running "batch-$s-$b" && continue
          can_admit "$JOB_GB" && start_job "batch-$s-$b" "$JOB_GB" batch_one "$s" "$b"
        done
      fi
      if [ "$open" = 0 ] && can_admit "$JOB_GB"; then start_job "merge-$s" "$JOB_GB" merge_one "$s"; fi
    done
    [ "$pending" = 0 ] && [ "$(running_jobs)" = 0 ] && break
    sleep 60
  done
  ev "MERGES-DONE"
}

# --- Resume ---

# Whatever was running when a previous driver died (a reboot, a kill) has a
# .started marker but no result: start it again. A shard not yet merged also
# loses its batch markers, so its batch jobs re-run; each reuses its batch
# (seconds) if the file and its .done marker survived, and re-tiles it if not.
for f in "$MARK"/*.started; do
  [ -e "$f" ] || continue
  if [ ! -f "${f%.started}.ok" ] && [ ! -f "${f%.started}.failed" ]; then rm -f "$f"; fi
done
for s in "${SHARDS[@]}"; do
  if [ ! -f "$MARK/merge-$s.ok" ]; then rm -f "$MARK/batch-$s-"*.ok "$MARK/batch-$s-"*.failed "$MARK/batch-$s-"*.started; fi
  [ -f "$MARK/convert-$s.ok" ] || rm -f "$PS/world_$s.pmtiles.tmp"
done
rm -rf "${CONV_TMP:?}"/*

ev "DRIVER-START shards: ${SHARDS[*]} (cells <= x$CELL_PARALLEL, jobs <= $MAX_JOBS, RAM budget ${MEM_BUDGET_GB} of ${MEM_GIB} GiB, $NPROC threads, build disk $(free_gb "$W") GB free)"
fetch_lane &
cell_lane &
job_pool &
wait
# A failed batch is not a failure: its shard's merge re-tiled it.
ev "ALL-DONE $(cd "$MARK" && ls ./fetch-*.failed ./cells-*.failed ./merge-*.failed ./convert-*.failed 2>/dev/null | tr '\n' ' ')"
