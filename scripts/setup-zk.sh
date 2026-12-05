#!/usr/bin/env bash
# Local classroom ceremony. Each deployment must use verifier and proving key from the same run.
set -eu
cd "$(dirname "$0")/.."
out=data/zk
mkdir -p "$out"
bin=node_modules/.bin
"$bin/circom2" circuits/compliance.circom -l node_modules/circomlib/circuits --O2 --r1cs --wasm -o "$out"
"$bin/snarkjs" powersoftau new bn128 13 "$out/start.ptau"
"$bin/snarkjs" powersoftau contribute "$out/start.ptau" "$out/contributed.ptau" -e="$(openssl rand -hex 48)"
"$bin/snarkjs" powersoftau prepare phase2 "$out/contributed.ptau" "$out/phase2.ptau"
"$bin/snarkjs" groth16 setup "$out/compliance.r1cs" "$out/phase2.ptau" "$out/start.zkey"
"$bin/snarkjs" zkey contribute "$out/start.zkey" "$out/payment.zkey" -e="$(openssl rand -hex 48)"
"$bin/snarkjs" zkey export verificationkey "$out/payment.zkey" "$out/verification-key.json"
"$bin/snarkjs" zkey export solidityverifier "$out/payment.zkey" contracts/Groth16Verifier.sol

mkdir -p zk-artifacts
cp "$out/compliance_js/compliance.wasm" "$out/payment.zkey" "$out/verification-key.json" zk-artifacts/
# Refresh the published synthetic interoperability vector for the new key.
EXPORT_ZK_VECTOR=test/vectors/zk-proof-v1.json "$bin/hardhat" test test/zk-proof-v1.test.js
