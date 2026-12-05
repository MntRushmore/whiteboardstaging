#!/bin/bash
# The on-device reader (MyScript iink) on the simulator (docs/ONDEVICE-READER.md): its tests, a synthetic
# hand read with the licence, and — with the private real-ink corpus — MyScript against the hand labels
# and the cached Mathpix reads, per-stroke and pen-up latency, and the reads the real-ink replay serves
# (ONDEVICE=first scripts/ios-realink-bench.sh). Through the one-at-a-time sim-run.sh. Free: no server,
# no Mathpix, no model.
#
#   scripts/ios-myscript-bench.sh [build] [run]          (default: both)
#
#   OUT=<dir>      where results go (default ~/whiteboardstaging/agathon-corpus/runs/myscript; keep it in the corpus)
#   CASES=<file>   the corpus's bench cases (default ~/whiteboardstaging/agathon-corpus/bench/cases.json)
#   CACHE=<file>   cached Mathpix reads (default ~/whiteboardstaging/agathon-corpus/runs/combined/cache.json)
#   EXTRA='key=value;key=value'   engine configuration to try (e.g. a grammar)
#   REALINK=0      the tests and the synthetic hand only
#   LABEL=<name>  DD=<DerivedData>  SIM=<simulator name>
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
CORPUS=$HOME/whiteboardstaging/agathon-corpus
OUT=${OUT:-$CORPUS/runs/myscript}
DD=${DD:-$HOME/whiteboardstaging/dd-myscript}
SIM=${SIM:-"iPad Air 13-inch (M4)"}
STEPS=${*:-build run}
SECRETS="$ROOT/ios/Support/Secrets"
"$ROOT/scripts/ios-myscript-setup.sh" --check || { echo "run scripts/ios-myscript-setup.sh first (the licence and the assets)" >&2; exit 1; }
mkdir -p "$OUT"

export TEST_RUNNER_AGATHON_MYSCRIPT_CERT="$SECRETS/myscript.cert"
export TEST_RUNNER_AGATHON_MYSCRIPT_ASSETS="$SECRETS/recognition-assets"
export TEST_RUNNER_AGATHON_MYSCRIPT_EXTRA=${EXTRA:-}
export TEST_RUNNER_AGATHON_REALINK=${REALINK:-1}
export TEST_RUNNER_AGATHON_REALINK_CASES=${CASES:-$CORPUS/bench/cases.json}
export TEST_RUNNER_AGATHON_BENCH_CACHE=${CACHE:-$CORPUS/runs/combined/cache.json}
export TEST_RUNNER_AGATHON_BENCH_OUT=$OUT
export TEST_RUNNER_AGATHON_BENCH_LABEL=${LABEL:-myscript-$(date +%m%d-%H%M)}
export ROOT DD OUT

for step in $STEPS; do
  case $step in
  build)
    xcodebuild build-for-testing -project "$ROOT/ios/Agathon.xcodeproj" -scheme Agathon -destination "generic/platform=iOS Simulator" \
      -derivedDataPath "$DD" -parallel-testing-enabled NO -quiet 2>&1 | grep -E "error:|BUILD FAILED" | head -30
    [ "${PIPESTATUS[0]}" = 0 ] || exit 1 ;;
  run)
    echo "myscript bench → $OUT (label $TEST_RUNNER_AGATHON_BENCH_LABEL)"
    ~/whiteboardstaging/sim-run.sh "$SIM" -- bash -c '
      xcodebuild test-without-building -project "$ROOT/ios/Agathon.xcodeproj" -scheme Agathon -destination "id=$SIM_UDID" \
        -derivedDataPath "$DD" -parallel-testing-enabled NO -only-testing:AgathonMyScriptTests \
        > "$OUT/$TEST_RUNNER_AGATHON_BENCH_LABEL.log" 2>&1
      grep -E "MYSCRIPT|Test .*(passed|failed)|error|issue" "$OUT/$TEST_RUNNER_AGATHON_BENCH_LABEL.log" | grep -v "^ *$" | head -80' ;;
  esac
done
