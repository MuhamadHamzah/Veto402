#!/usr/bin/env bash
# Shows that the contracts on Stellar Testnet were built from this repository: rebuilds them and
# compares the hashes of their code. Only the tools that built the originals give the same bytes:
#
#   rustup toolchain install 1.94.0 --target wasm32v1-none
#   stellar --version   # has to be 30.1.0
set -euo pipefail
cd "$(dirname "$0")/.."
export RUSTUP_TOOLCHAIN=1.94.0 STELLAR_NETWORK=testnet
out=target/wasm32v1-none/release

# Two contracts are older than the last changes to their source. For the verifier, these were only
# line breaks and the name of an error that it does not use.
first=$(mktemp -d)
trap 'rm -rf "$first"' EXIT
git archive fbd41a5 Cargo.toml Cargo.lock contracts | tar x -C "$first"
(cd "$first" && stellar contract build)
stellar contract build

# An id or hash that the SDK uses
sdk() { sed -nE "s/.*$1(:| =) '([A-Za-z0-9]+)'.*/\2/p" packages/sdk/src/ledger.ts; }
code_of() { stellar contract info hash --id "$1"; }
code_of_new_vaults() {
  stellar contract invoke --id "$(sdk TESTNET_FACTORY_ID)" --send no \
    --source-account GBTUYIKZIZUJBEVT2HBRQ46CNKGWVAD5L7E5GMAENLE7B425EUM6U7US \
    -- get_wasm_hash --tag veto-vault | tr -d '"'
}

result=0
compare() { # <contract> <built file> <hash on Testnet>
  local built
  built=$(stellar contract info hash --wasm "$2")
  if [ "$built" = "$3" ]; then
    echo "same       $1  $built"
  else
    echo "DIFFERENT  $1  built $built, on Testnet ${3:-unknown}"
    result=1
  fi
}

echo
compare "veto-policy          " $out/veto_policy.wasm "$(code_of "$(sdk TESTNET_POLICY_ID)")"
compare "veto-fleet-factory   " $out/veto_fleet_factory.wasm "$(code_of "$(sdk TESTNET_FACTORY_ID)")"
compare "veto-vault           " $out/veto_vault.wasm "$(code_of_new_vaults)"
compare "veto-vault-v2        " $out/veto_vault_v2.wasm "$(sdk VAULT_V2)"
compare "veto-mldsa-verifier  " "$first/$out/veto_mldsa_verifier.wasm" \
  "$(code_of "$(sdk TESTNET_VERIFIER_ID)")"
compare "vault of older proofs" "$first/$out/veto_vault_v2.wasm" \
  "$(code_of CB3BY3GI2UBHTZDBMJSYK3LUZHX5BU6Q4QVKTCMSDDUHUNGA6PVSBZDL)"
exit $result
