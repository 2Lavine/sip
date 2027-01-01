#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
WASM_DIR="$ROOT/ext/subcast-core/vendor/tinyasr-wasm"
OUT="$ROOT/extensions/sip-extension/public/tinyasr.wasm"

export CARGO_PROFILE_RELEASE_TRIM_PATHS=all
cd "$WASM_DIR"
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown
cp "$WASM_DIR/target/wasm32-unknown-unknown/release/tinyasr_web.wasm" "$OUT"
ls -lh "$OUT"
