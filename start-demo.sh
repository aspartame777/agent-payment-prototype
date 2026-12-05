#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found. Install a supported Node.js LTS release and ensure node is available in PATH."
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "npm not found. Install Node.js with npm and ensure both commands are available in PATH."
  exit 1
fi

HARDHAT="$PROJECT_DIR/node_modules/.bin/hardhat"
if [[ ! -x "$HARDHAT" ]]; then
  echo "Dependencies are missing. Run npm install in $PROJECT_DIR, then retry."
  exit 1
fi

if curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1; then
  echo "The demo API is already running. In another terminal run: $PROJECT_DIR/scripts/smoke-test.sh"
  echo "Stop the running API and chain with Control-C before starting a fresh demo."
  exit 0
fi

if curl -fsS -X POST http://127.0.0.1:8545 \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; then
  echo "Port 8545 is already in use. Stop the existing local chain and retry."
  exit 1
fi

if [[ ! -f zk-artifacts/payment.zkey || ! -f zk-artifacts/compliance.wasm ]]; then
  bash scripts/setup-zk.sh
fi

CHAIN_LOG="$PROJECT_DIR/.local-chain.log"
API_LOG="$PROJECT_DIR/.local-api.log"
CHAIN_PID=""
API_PID=""
cleanup() {
  [[ -z "$API_PID" ]] || kill "$API_PID" 2>/dev/null || true
  [[ -z "$CHAIN_PID" ]] || kill "$CHAIN_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

"$HARDHAT" node --hostname 127.0.0.1 >"$CHAIN_LOG" 2>&1 &
CHAIN_PID=$!
CHAIN_READY=0
for _ in $(seq 1 30); do
  if curl -fsS -X POST http://127.0.0.1:8545 \
    -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' >/dev/null 2>&1; then
    CHAIN_READY=1
    break
  fi
  sleep 1
done
if [[ "$CHAIN_READY" != "1" ]]; then
  echo "Local chain failed to start; see $CHAIN_LOG"
  exit 1
fi

"$HARDHAT" run "$PROJECT_DIR/scripts/deploy-v1.js" --network localhost
ENABLE_LOCAL_DEMO_CONTROLS=1 node "$PROJECT_DIR/src/server.js" >"$API_LOG" 2>&1 &
API_PID=$!
API_READY=0
for _ in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1; then
    API_READY=1
    break
  fi
  sleep 1
done
if [[ "$API_READY" != "1" ]]; then
  echo "Payment API failed to start; see $API_LOG"
  exit 1
fi

AUTHORIZE_ALL_PRINCIPALS=1 npm run authorize:v1

echo
echo "Local chain and payment API are ready. Keep this terminal open."
echo "Open http://127.0.0.1:3000 to try a payment."
echo "Press Control-C here to stop the demo."
wait "$API_PID"
