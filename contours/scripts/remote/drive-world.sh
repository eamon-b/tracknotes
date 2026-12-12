#!/usr/bin/env bash
#
# Drive every world shard through DEM fetch, cells and merge on one box, with
# no human in the loop (the 2026-10 rebuild, #135). Three concurrent stages:
#
#   fetch  - every shard's GLO-30 DEM, one shard at a time, retried: Node's
#            bundled HTTP client dies with an uncaught AssertionError
#            (undici Parser.finish) every few hundred tiles, which the
#            fetcher's own retries cannot catch. Downloads land via .part
#            files, so a crash costs nothing but a restart. DEM is never
#            purged (~485 GB for the world).
#   cells  - one shard at a time with --cells-only at CELL_PARALLEL, largest
#            first so the longest merges start earliest.
#   merges - a pool of tippecanoe jobs, each started as soon as its shard's
#            cells are done. A shard the merge splits into several batches
#            (asia-east has 8) is fanned out: one `--batches-only --batch i`
#            job per batch, then its `--merge-only`, which reuses every batch
#            and joins them. Without that, a shard's batches tile one after
#            another and the biggest shard is a day-long tail on idle cores.
#            A job is mostly single-threaded tippecanoe (~1-6 cores, 1-2.5 GB
#            RSS), so jobs and the cell lane share the box rather than taking
#            turns; the pool is MAX_MERGES jobs while cells run and
#            MAX_MERGES_LATE once the cell lane is done.
#
# Concurrency defaults come from the box (cores and RAM), so the same script
# suits a 128-vCPU cloud box and a 24-thread, 32 GB mini PC. Override with
#   CELL_PARALLEL    cell processes (default: nproc - 6)
#   MAX_MERGES       tippecanoe jobs while cells run (default: from RAM, 1-6)
#   MAX_MERGES_LATE  tippecanoe jobs after the cell lane (default: from RAM, <= nproc/2)
#   SPLIT_BATCHES=0  merge each shard's batches in sequence, as before
#   FETCH_PARALLEL   DEM tiles downloaded at once (default 4; 8 doubled a home link)
#
# Run it detached from the checkout on the NVMe volume:
#   setsid nohup bash contours/scripts/remote/drive-world.sh > logs/drive.log 2>&1 < /dev/null &
#   SHARDS="oceania europe" CELL_PARALLEL=28 bash contours/scripts/remote/drive-world.sh ...
#
# One line per event in logs/drive-events.log:
#   FETCH-OK|FETCH-RETRY|FETCH-FAILED <shard>, CELLS-START|OK|RETRY|FAILED <shard>,
#   CELL-LANE-DONE, MERGE-START|OK|RETRY|FAILED <shard>, MERGES-DONE, ALL-DONE
# Markers in logs/markers/ make a re-run resume where it stopped.
# contours/scripts/remote/finish-world.sh takes over from MERGES-DONE.

set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/../../.."
# The cloud bootstraps write /etc/profile.d/geo.sh, bootstrap-fedora.sh the
# per-user one (TMPDIR on a real disk).
# shellcheck disable=SC1090,SC1091
for geo in /etc/profile.d/geo.sh "$HOME/.config/tracknotes/geo.sh"; do [ -f "$geo" ] && . "$geo"; done

# Largest first (cells, then the multi-batch merges that are the long pole).
# The ice sheets are left out: huge and near-useless (see the runbook).
read -r -a SHARDS <<< "${SHARDS:-oceania asia-east north-america asia-west africa europe south-america central-america rest iceland}"
NPROC="$(nproc)"
MEM_GIB="$(awk '/^MemTotal:/ {print int($2 / 1048576)}' /proc/meminfo)"
clamp() { local v="$1" lo="$2" hi="$3"; [ "$v" -lt "$lo" ] && v="$lo"; [ "$v" -gt "$hi" ] && v="$hi"; echo "$v"; }
CELL_PARALLEL="${CELL_PARALLEL:-$(nproc --ignore=6)}"
# A tippecanoe job peaks at ~2.5 GB RSS and a cell process at ~0.4 GB (the
# 2026-10 run: 26 cells + 6 merges stayed under 26 GB). Size the pool so
# both fit with ~4 GB to spare; the OOM killer is silent (runbook section 8).
MAX_MERGES="${MAX_MERGES:-$(clamp $(( (MEM_GIB - CELL_PARALLEL / 2 - 4) / 3 )) 1 6)}"
MAX_MERGES_LATE="${MAX_MERGES_LATE:-$(clamp $(( (MEM_GIB - 4) / 3 )) "$MAX_MERGES" $(( NPROC / 2 > 1 ? NPROC / 2 : 1 )))}"
SPLIT_BATCHES="${SPLIT_BATCHES:-1}"
FETCH_ATTEMPTS="${FETCH_ATTEMPTS:-25}"
FETCH_PARALLEL="${FETCH_PARALLEL:-4}"

LOGS=logs
EV=$LOGS/drive-events.log
MARK=$LOGS/markers
mkdir -p "$MARK"
ev() { echo "$(date -u +%FT%TZ) $*" >> "$EV"; }

fetch_all() {
  for s in "${SHARDS[@]}"; do
    [ -f "$MARK/fetch-$s.ok" ] && continue
    local ok=0
    for i in $(seq 1 "$FETCH_ATTEMPTS"); do
      if npx tsx scripts/fetch-dem-copernicus.ts --shard "$s" --parallel "$FETCH_PARALLEL" >> "$LOGS/fetch-$s.log" 2>&1; then ok=1; break; fi
      ev "FETCH-RETRY $s attempt $i"; sleep 20
    done
    if [ $ok = 1 ]; then touch "$MARK/fetch-$s.ok"; ev "FETCH-OK $s"
    else touch "$MARK/fetch-$s.failed"; ev "FETCH-FAILED $s"; fi
  done
}

cell_lane() {
  for s in "${SHARDS[@]}"; do
    [ -f "$MARK/cells-$s.ok" ] && continue
    while [ ! -f "$MARK/fetch-$s.ok" ]; do
      if [ -f "$MARK/fetch-$s.failed" ]; then touch "$MARK/cells-$s.failed"; ev "CELLS-FAILED $s (no DEM)"; continue 2; fi
      sleep 60
    done
    local ok=0
    for i in 1 2 3; do
      ev "CELLS-START $s attempt $i"
      if BUILD_EXTRA_ARGS=--cells-only ./contours/scripts/remote/run-shard.sh "$s" "$CELL_PARALLEL" --fg --no-fetch --no-purge-dem \
          >> "$LOGS/cells-$s.log" 2>&1; then ok=1; break; fi
      ev "CELLS-RETRY $s (tail: $(tail -1 "$LOGS/cells-$s.log" | cut -c1-150))"; sleep 30
    done
    if [ $ok = 1 ]; then touch "$MARK/cells-$s.ok"; ev "CELLS-OK $s"
    else touch "$MARK/cells-$s.failed"; ev "CELLS-FAILED $s"; fi
  done
  touch "$MARK/cell-lane.done"; ev "CELL-LANE-DONE"
}

merge_one() {
  local s="$1" ok=0
  for i in 1 2 3; do
    ev "MERGE-START $s attempt $i"
    # --merge-only reuses any batch whose .done marker matches, so a retry
    # only re-tiles the batch that died.
    if ./contours/scripts/remote/run-shard.sh "$s" 8 --merge-only --no-purge-dem --fg >> "$LOGS/merge-$s.log" 2>&1; then ok=1; break; fi
    ev "MERGE-RETRY $s (tail: $(tail -1 "$LOGS/merge-$s.log" | cut -c1-150))"; sleep 30
  done
  if [ $ok = 1 ]; then touch "$MARK/merge-$s.ok"; ev "MERGE-OK $s $(du -h "public/data/tiles/world_$s.mbtiles" | cut -f1)"
  else touch "$MARK/merge-$s.failed"; ev "MERGE-FAILED $s"; fi
}

# One batch of a split shard, tiled alongside its siblings. Each process tiles
# under its own temp name and marks the batch only once it is renamed into
# place, so the shard's merge reuses it; a batch that fails here is simply
# re-tiled by that merge.
batch_one() {
  local s="$1" b="$2" ok=0
  for i in 1 2; do
    ev "BATCH-START $s $b attempt $i"
    if npx tsx contours/scripts/build-contours-world.ts --shard "$s" --merge-only --batches-only --batch "$b" \
        >> "$LOGS/batch-$s-$b.log" 2>&1; then ok=1; break; fi
    ev "BATCH-RETRY $s $b (tail: $(tail -1 "$LOGS/batch-$s-$b.log" | cut -c1-150))"; sleep 30
  done
  if [ $ok = 1 ]; then touch "$MARK/batch-$s-$b.ok"; ev "BATCH-OK $s $b"
  else touch "$MARK/batch-$s-$b.failed"; ev "BATCH-FAILED $s $b (the shard merge re-tiles it)"; fi
}

# How many batches the shard's merge splits into (seconds: it only stats the
# staged tiers). A failure counts as one, i.e. the plain sequential merge.
count_batches() {
  local s="$1" n
  n="$(npx tsx contours/scripts/build-contours-world.ts --shard "$s" --count-batches 2>> "$LOGS/count-$s.log" \
    | tee -a "$LOGS/count-$s.log" | sed -n 's/^batch-count: \([0-9][0-9]*\)$/\1/p')"
  echo "${n:-1}" > "$MARK/batches-$s.count"
  ev "BATCHES $s ${n:-1}"
}

running_jobs() {
  local n=0 f
  for f in "$MARK"/merge-*.started "$MARK"/batch-*.started; do
    [ -e "$f" ] || continue
    [ -f "${f%.started}.ok" ] || [ -f "${f%.started}.failed" ] || n=$((n + 1))
  done
  echo "$n"
}

merge_pool() {
  while true; do
    local running pending=0 limit="$MAX_MERGES"
    [ -f "$MARK/cell-lane.done" ] && limit="$MAX_MERGES_LATE"
    running="$(running_jobs)"
    for s in "${SHARDS[@]}"; do
      { [ -f "$MARK/merge-$s.ok" ] || [ -f "$MARK/merge-$s.failed" ] || [ -f "$MARK/merge-$s.started" ]; } && continue
      [ -f "$MARK/cells-$s.failed" ] && continue
      pending=$((pending + 1))
      [ -f "$MARK/cells-$s.ok" ] || continue
      [ "$running" -lt "$limit" ] || continue

      if [ "$SPLIT_BATCHES" = 1 ] && [ ! -f "$MARK/batches-$s.count" ]; then count_batches "$s"; fi
      local n=1 b batches_open=0
      [ "$SPLIT_BATCHES" = 1 ] && n="$(cat "$MARK/batches-$s.count")"
      if [ "$n" -gt 1 ]; then
        for b in $(seq 0 $((n - 1))); do
          { [ -f "$MARK/batch-$s-$b.ok" ] || [ -f "$MARK/batch-$s-$b.failed" ]; } && continue
          batches_open=$((batches_open + 1))
          [ -f "$MARK/batch-$s-$b.started" ] && continue
          [ "$running" -lt "$limit" ] || continue
          touch "$MARK/batch-$s-$b.started"; running=$((running + 1))
          batch_one "$s" "$b" &
        done
      fi
      # Every batch tiled (or given up on): the merge reuses them and joins.
      if [ "$batches_open" = 0 ] && [ "$running" -lt "$limit" ]; then
        touch "$MARK/merge-$s.started"; running=$((running + 1))
        merge_one "$s" &
      fi
    done
    [ "$pending" = 0 ] && [ "$(running_jobs)" = 0 ] && break
    sleep 60
  done
  ev "MERGES-DONE"
}

# A job that was running when a previous driver died (a reboot, a kill) has a
# .started marker but no result; let the pool start it again. --merge-only and
# --batches-only reuse every batch whose .done marker matches.
for f in "$MARK"/merge-*.started "$MARK"/batch-*.started; do
  [ -e "$f" ] || continue
  if [ ! -f "${f%.started}.ok" ] && [ ! -f "${f%.started}.failed" ]; then rm -f "$f"; fi
done

ev "DRIVER-START shards: ${SHARDS[*]} (cells x$CELL_PARALLEL, tippecanoe jobs <= $MAX_MERGES, <= $MAX_MERGES_LATE after cells, ${MEM_GIB} GiB, $NPROC threads)"
fetch_all &
cell_lane &
merge_pool &
wait
# A failed batch is not a failure: its shard's merge re-tiled it.
ev "ALL-DONE $(cd "$MARK" && ls ./fetch-*.failed ./cells-*.failed ./merge-*.failed 2>/dev/null | tr '\n' ' ')"
