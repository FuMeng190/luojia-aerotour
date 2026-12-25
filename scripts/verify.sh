#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -x tests/node_modules/.bin/tsc ]]; then
  npm --prefix tests ci --ignore-scripts --no-fund --no-audit
fi
npm --prefix tests --silent test | tee docs/tests.tap
python3 scripts/score_samples.py
python3 experiments/run_benchmark.py
python3 scripts/verify.py
