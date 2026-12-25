#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
volume=/media/px4/314fb881-e365-4fe9-8a89-1602c27701ab/fumeng
if [[ -d "$volume/luojia-aerotour-cache" ]]; then
  export LUOJIA_CACHE="${LUOJIA_CACHE:-$volume/luojia-aerotour-cache}"
fi
export LUOJIA_CACHE="${LUOJIA_CACHE:-$HOME/.cache/luojia}"
export PYTHONPATH="$LUOJIA_CACHE/packages${PYTHONPATH:+:$PYTHONPATH}"
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
python3 scripts/assets.py
python3 scripts/prepare_scene.py
python3 scripts/build_pois.py
python3 scripts/check_views.py
