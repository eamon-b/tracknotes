#!/usr/bin/env bash
#
# Set up a local Fedora machine (the home mini PC, #397) for the world contour
# build, in an existing checkout. The cloud bootstraps (bootstrap.sh for
# Debian/Ubuntu, bootstrap-al2023.sh) assume a fresh rented box; this one
# assumes a desktop that is used for other things too.
#
#   sudo dnf ...           gdal (CLI tools), sqlite, compiler + headers for tippecanoe
#   tippecanoe             built from source at the pinned release
#   pmtiles CLI            protomaps/go-pmtiles, latest release
#   disk layout            BUILD_DISK: the tiers and tile outputs on the second NVMe
#   ~/.config/tracknotes/geo.sh   TMPDIR on a real disk (Fedora's /tmp is a small tmpfs)
#   power                  checks suspend is off, sets the performance power profile
#
# Usage, from the checkout:
#   BUILD_DISK=/mnt/build ./contours/scripts/remote/bootstrap-fedora.sh
#   ./contours/scripts/remote/bootstrap-fedora.sh            # tools only, no disk layout
#
# Environment:
#   BUILD_DISK      mount point of the build disk (>= 2 TB, ext4 or XFS). The
#                   script symlinks data/tiles/contours-world and public/data/tiles
#                   there. The checkout, the DEM (data/dem-glo30) and TMPDIR stay
#                   on the internal disk (>= ~750 GB free): drive-world.sh keeps
#                   only about two shards of DEM there, and the world convert's
#                   temp file (~750 GB) goes there once the DEM is gone.
#   BUILD_TMPDIR    TMPDIR for the build (default: $HOME/tracknotes-build-tmp)
#   TIPPECANOE_REF  tippecanoe tag (default: the pinned release, as bootstrap.sh)
#
# Idempotent: re-running checks each step and skips what is done.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
BUILD_DISK="${BUILD_DISK:-}"
BUILD_TMPDIR="${BUILD_TMPDIR:-$HOME/tracknotes-build-tmp}"
# Keep equal to TIPPECANOE_VERSION in scripts/tile-pipeline.ts (see bootstrap.sh).
TIPPECANOE_REF="${TIPPECANOE_REF:-2.79.0}"
TIPPECANOE_SRC_DIR="${TIPPECANOE_SRC_DIR:-$HOME/src/tippecanoe}"
GEO_ENV="$HOME/.config/tracknotes/geo.sh"

log() { printf '\n=== %s ===\n' "$*"; }
warn() { printf '  ⚠ %s\n' "$*"; }

if ! command -v dnf > /dev/null 2>&1; then
  echo "Error: this bootstrap targets Fedora (dnf not found); see bootstrap.sh for Debian/Ubuntu." >&2
  exit 1
fi

log "Machine"
echo "  CPU:  $(awk -F': ' '/^model name/ {print $2; exit}' /proc/cpuinfo), $(nproc) threads"
free -h | sed 's/^/  /'
vram_bytes="$(cat /sys/class/drm/card*/device/mem_info_vram_total 2>/dev/null | sort -n | tail -1 || true)"
if [ -n "$vram_bytes" ] && [ "$vram_bytes" -gt $((1024 * 1024 * 1024)) ]; then
  warn "The integrated GPU reserves $((vram_bytes / 1024 / 1024 / 1024)) GiB of RAM. Set the UMA frame buffer"
  warn "to its minimum in the BIOS: that RAM goes back to the build (more tippecanoe jobs fit)."
fi

# --- 1. Packages ---

log "dnf packages"
sudo dnf install -y gcc-c++ make git jq curl sqlite sqlite-devel zlib-devel gdal rclone
echo "  ✓ $(gdalinfo --version)"
node_major="$(node -v 2>/dev/null | sed -E 's/^v([0-9]+)\..*/\1/' || true)"
if [ -z "$node_major" ] || [ "$node_major" -lt 22 ]; then
  echo "Error: Node >= 22 is required (have: ${node_major:-none}); sudo dnf install nodejs" >&2
  exit 1
fi
echo "  ✓ Node $(node -v)"

# --- 2. tippecanoe (from source, pinned) ---

log "tippecanoe $TIPPECANOE_REF"
if tippecanoe --version 2>&1 | grep -q "v${TIPPECANOE_REF#v}"; then
  echo "  ✓ already installed"
else
  mkdir -p "$(dirname "$TIPPECANOE_SRC_DIR")"
  [ -d "$TIPPECANOE_SRC_DIR/.git" ] || git clone -q https://github.com/felt/tippecanoe.git "$TIPPECANOE_SRC_DIR"
  git -C "$TIPPECANOE_SRC_DIR" fetch -q --tags
  git -C "$TIPPECANOE_SRC_DIR" checkout -q "$TIPPECANOE_REF"
  make -C "$TIPPECANOE_SRC_DIR" -j"$(nproc)" > /dev/null
  sudo make -C "$TIPPECANOE_SRC_DIR" install > /dev/null
  hash -r
  echo "  ✓ $(tippecanoe --version 2>&1 | head -n1)"
fi

# --- 3. pmtiles CLI ---

log "pmtiles CLI"
pmtiles_tag="$(curl -fsSL https://api.github.com/repos/protomaps/go-pmtiles/releases/latest | jq -r '.tag_name')"
if [ -z "$pmtiles_tag" ] || [ "$pmtiles_tag" = "null" ]; then
  echo "Error: could not resolve the latest protomaps/go-pmtiles release." >&2
  exit 1
fi
pmtiles_version="${pmtiles_tag#v}"
if pmtiles version 2>&1 | grep -q "$pmtiles_version"; then
  echo "  ✓ pmtiles $pmtiles_version already installed"
else
  pmtiles_tmp="$(mktemp -d)"
  trap 'rm -rf "$pmtiles_tmp"' EXIT
  asset="go-pmtiles_${pmtiles_version}_Linux_x86_64.tar.gz"
  curl -fsSL -o "$pmtiles_tmp/$asset" "https://github.com/protomaps/go-pmtiles/releases/download/${pmtiles_tag}/${asset}"
  tar -xzf "$pmtiles_tmp/$asset" -C "$pmtiles_tmp" pmtiles
  sudo install -m 0755 "$pmtiles_tmp/pmtiles" /usr/local/bin/pmtiles
  rm -rf "$pmtiles_tmp"
  trap - EXIT
  hash -r
  echo "  ✓ $(pmtiles version 2>&1 | head -n1)"
fi

# --- 4. TMPDIR on a real disk ---

log "TMPDIR"
mkdir -p "$BUILD_TMPDIR"
# On btrfs, turn copy-on-write (and with it compression) off for the temp dir:
# the world convert's temp is ~700 GB of already-gzipped tiles, written once.
# Only takes effect on an empty directory, so do it before anything lands.
if [ "$(df -PT "$BUILD_TMPDIR" | awk 'NR==2 {print $2}')" = btrfs ] && [ -z "$(ls -A "$BUILD_TMPDIR")" ]; then
  chattr +C "$BUILD_TMPDIR" 2> /dev/null && echo "  copy-on-write off for $BUILD_TMPDIR (btrfs)"
fi
mkdir -p "$(dirname "$GEO_ENV")"
cat > "$GEO_ENV" << EOF
# Written by contours/scripts/remote/bootstrap-fedora.sh; drive-world.sh and
# finish-world.sh source it. Not for your login shell.
export TMPDIR=$BUILD_TMPDIR
EOF
echo "  ✓ $GEO_ENV (TMPDIR=$BUILD_TMPDIR, $(df -h --output=avail "$BUILD_TMPDIR" | tail -1 | tr -d ' ') free)"

# --- 5. Disk layout ---

log "Disk layout"
link_dir() {
  local link="$1" target="$2"
  mkdir -p "$target" "$(dirname "$link")"
  if [ -L "$link" ]; then
    if [ "$(readlink -f "$link")" = "$(readlink -f "$target")" ]; then
      echo "  ✓ ${link#"$PROJECT_ROOT"/} -> $target"
      return
    fi
    echo "Error: ${link#"$PROJECT_ROOT"/} already points at $(readlink -f "$link")." >&2
    exit 1
  fi
  if [ -d "$link" ]; then
    if [ -n "$(ls -A "$link")" ]; then
      echo "Error: ${link#"$PROJECT_ROOT"/} is not empty; move its contents to $target first." >&2
      exit 1
    fi
    rmdir "$link"
  fi
  ln -s "$target" "$link"
  echo "  ✓ ${link#"$PROJECT_ROOT"/} -> $target"
}
if [ -z "$BUILD_DISK" ]; then
  warn "BUILD_DISK not set: everything stays on $(df -P "$PROJECT_ROOT" | awk 'NR==2 {print $6}')."
  warn "The world needs a ~2 TB build disk; see the runbook's home-box section."
else
  if [ ! -d "$BUILD_DISK" ] || [ ! -w "$BUILD_DISK" ]; then
    echo "Error: $BUILD_DISK is not a writable directory (mount the disk, chown it to $USER)." >&2
    exit 1
  fi
  fstype="$(df -PT "$BUILD_DISK" | awk 'NR==2 {print $2}')"
  free_gb=$(( $(df -Pk "$BUILD_DISK" | awk 'NR==2 {print $4}') / 1024 / 1024 ))
  [ "$fstype" = btrfs ] && warn "$BUILD_DISK is btrfs: copy-on-write fragments tippecanoe's temp and the mbtiles; ext4 or XFS is better."
  [ "$free_gb" -lt 1700 ] && warn "$BUILD_DISK has ${free_gb} GB free; drive-world.sh's disk gate keeps the world near ~1.5 TB, and below that it waits more."
  [ "$fstype" = ext4 ] && echo "  (ext4 reserves 5 % for root by default; on a data-only disk that reservation can be set to 0 with tune2fs)"
  link_dir "$PROJECT_ROOT/data/tiles/contours-world" "$BUILD_DISK/contours-world"
  link_dir "$PROJECT_ROOT/public/data/tiles" "$BUILD_DISK/tiles"
  echo "  $BUILD_DISK: $fstype, ${free_gb} GB free"
fi
echo "  DEM: $PROJECT_ROOT/data/dem-glo30 ($(df -h --output=avail "$PROJECT_ROOT" | tail -1 | tr -d ' ') free)"
internal_free_gb=$(( $(df -Pk "$PROJECT_ROOT" | awk 'NR==2 {print $4}') / 1024 / 1024 ))
[ "$internal_free_gb" -lt 750 ] && warn "Only ${internal_free_gb} GB free beside the checkout: the DEM and the world convert's temp (~750 GB) go there."


# --- 6. Power ---

log "Power"
for t in sleep.target suspend.target hibernate.target; do
  state="$(systemctl is-enabled "$t" 2> /dev/null || true)"
  if [ "$state" = masked ]; then echo "  ✓ $t masked"
  else warn "$t is $state: a multi-day build must not suspend (sudo systemctl mask sleep.target suspend.target hibernate.target)"; fi
done
if command -v powerprofilesctl > /dev/null 2>&1; then
  powerprofilesctl set performance && echo "  ✓ power profile: $(powerprofilesctl get) (set it back with: powerprofilesctl set balanced)"
fi
echo "  Also check the BIOS power/fan mode is at its highest sustained setting."

log "Installed"
printf '  %-11s %s\n' gdal "$(gdalinfo --version)" tippecanoe "$(tippecanoe --version 2>&1 | head -n1)" \
  pmtiles "$(pmtiles version 2>&1 | head -n1)" rclone "$(rclone version | head -n1)" \
  sqlite3 "$(sqlite3 --version | awk '{print $1}')" node "$(node -v)"

cat << EOF

Next (contours/docs/world-contours-remote-build.md, "Home box"):
  cd $PROJECT_ROOT && npm ci
  contours/scripts/remote/rclone-from-token.sh       # R2 credentials
  mkdir -p logs
  FETCH_PARALLEL=8 nice -n 10 setsid nohup bash contours/scripts/remote/drive-world.sh > logs/drive.log 2>&1 < /dev/null &
  UPLOADER=resumable UPLOAD_BWLIMIT="08:00,1M 23:00,off" \\
    nice -n 10 setsid nohup bash contours/scripts/remote/finish-world.sh > logs/finish.log 2>&1 < /dev/null &
EOF
