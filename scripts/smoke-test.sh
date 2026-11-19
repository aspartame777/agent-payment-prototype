#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found; install a supported Node.js LTS release and ensure node is available in PATH."
  exit 1
fi

request() {
  local method="$1" url="$2" data="${3:-}" idempotency_key="${4:-smoke-${RANDOM}-$(date +%s)}"
  if [[ -n "$data" ]]; then
    curl -sS -X "$method" "$BASE_URL$url" -H 'content-type: application/json' -H "Idempotency-Key: $idempotency_key" -d "$data" -w $'\n%{http_code}'
  else
    curl -sS -X "$method" "$BASE_URL$url" -w $'\n%{http_code}'
  fi
}

extract_body() { printf '%s' "${1%$'\n'*}"; }
extract_status() { printf '%s' "${1##*$'\n'}"; }
expect_status() {
  local label="$1" expected="$2" response="$3" actual
  actual="$(extract_status "$response")"
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL | $label | expected HTTP $expected, got $actual"
    extract_body "$response"
    exit 1
  fi
  echo "PASS | $label | HTTP $actual"
}
show_json_field() {
  local field="$1" input="$2"
  printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const x=JSON.parse(s);const v=x[process.argv[1]];console.log(v);if(!v)process.exit(1)})' "$field"
}

echo "Checking local API..."
health="$(curl -fsS "$BASE_URL/health")" || { echo "API not reachable at $BASE_URL. Start it with ./start-demo.sh"; exit 1; }
printf '%s' "$health" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const h=JSON.parse(s);console.log(`Chain ${h.chainId} | token ${h.token} | registry ${h.paymentRegistry}`)})'

reset_response="$(request POST /authorizations/reset)"
expect_status "fresh test authorization" 200 "$reset_response"

echo
echo "Scenario 1/3 | Allowed payment completes, and audit trail reaches CONFIRMED"
idempotency_key="smoke-payment-$(date +%s)-${RANDOM}"
payment_response="$(request POST /payments '{"amount":2}' "$idempotency_key")"
expect_status "allowed payment" 201 "$payment_response"
payment_body="$(extract_body "$payment_response")"
payment_id="$(show_json_field paymentId "$payment_body")"
printf '%s' "$payment_body" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);console.log(`  status: ${p.status}\n  transaction: ${p.transactionHash}\n  Travel Rule hash: ${p.travelRuleHash}`);if(p.status!=="CONFIRMED")process.exit(1)})'
audit="$(curl -fsS "$BASE_URL/audit/$payment_id")"
printf '%s' "$audit" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s);const t=a.events.map(e=>e.type);console.log(`  audit: ${t.join(" -> ")}`);if(t.join(",")!=="POLICY_PASSED,TRAVEL_RULE_VERIFIED,SETTLEMENT_COMMITTED,CONFIRMED")process.exit(1)})'

echo "Scenario 1b | Retried payment returns the same result without a second transfer"
retry_response="$(request POST /payments '{"amount":2}' "$idempotency_key")"
expect_status "idempotent retry" 200 "$retry_response"
retry_body="$(extract_body "$retry_response")"
printf '%s' "$retry_body" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);console.log(`  payment: ${p.paymentId}\n  idempotent replay: ${p.idempotentReplay}`);if(!p.idempotentReplay)process.exit(1)})'
printf '%s\n%s' "$payment_body" "$retry_body" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const [a,b]=s.trim().split("\n").map(JSON.parse);if(a.paymentId!==b.paymentId)process.exit(1)})'
request_status="$(request GET "/payment-requests/$idempotency_key")"
expect_status "payment request status lookup" 200 "$request_status"
changed_response="$(request POST /payments '{"amount":3}' "$idempotency_key")"
expect_status "idempotency key payload mismatch" 409 "$changed_response"

echo
echo "Scenario 2/3 | Over-limit payment is rejected before chain submission"
limit_response="$(request POST /payments '{"amount":30}')"
expect_status "over-limit payment" 403 "$limit_response"
limit_body="$(extract_body "$limit_response")"
printf '%s' "$limit_body" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const e=JSON.parse(s);console.log(`  reason: ${e.error} | ${e.message}`);if(e.error!=="TX_LIMIT_EXCEEDED")process.exit(1)})'

echo
echo "Scenario 3/3 | Revoked authorization blocks subsequent payment"
request POST /authorizations/revoke >/dev/null
revoked_response="$(request POST /payments '{"amount":1}')"
expect_status "payment after revocation" 403 "$revoked_response"
revoked_body="$(extract_body "$revoked_response")"
printf '%s' "$revoked_body" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const e=JSON.parse(s);console.log(`  reason: ${e.error} | ${e.message}`);if(e.error!=="AUTH_REVOKED")process.exit(1)})'

echo
echo "All API scenarios passed. A fresh authorization will be created automatically on the next run."

echo
echo "Additional module-level demo | whitelist, encryption, signature, replay, token transfer, and hash linkage"
"$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/node_modules/.bin/hardhat" run "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/scripts/demo.js"
