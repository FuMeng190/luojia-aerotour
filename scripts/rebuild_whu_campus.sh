#!/usr/bin/env bash
# Nonpersistent Blender deps on a writable work volume. No network access by default.
set -euo pipefail
cd "$(dirname "$0")/.."
export PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=3
work=${WHU_WORK:-/media/px4/314fb881-e365-4fe9-8a89-1602c27701ab/fumeng/whu-blender-work}
if [[ -z "${WHU_DEPS:-}" ]]; then
    WHU_DEPS=$(mktemp -d "$work/python-XXXXXX")
    export WHU_DEPS
    trap 'rm -r -- "$WHU_DEPS"' EXIT
    /usr/bin/python3 -m pip install --no-index --no-deps --no-cache-dir --no-compile \
        --disable-pip-version-check --target "$WHU_DEPS" --find-links "$work/wheels" \
        shapely==2.0.7 mapbox-earcut==1.0.3
fi
/usr/bin/blender --background --factory-startup -t 20 --python-exit-code 5 \
    --python scripts/build_whu_blender_scene.py -- "$@"

