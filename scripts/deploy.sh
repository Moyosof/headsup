#!/usr/bin/env bash
# Builds the contracts, deploys the alarm and the escrow to Stellar TESTNET, uploads the guard's code,
# and writes the contract IDs, wasm hashes and transaction hashes to deployments/testnet.json.
#
#   scripts/deploy.sh           reuse the saved deployment if it matches this code and is live
#   scripts/deploy.sh --fresh   always deploy new contracts
#
# Either way it then pays to keep both contracts, all the code and the escrow's XLM balance alive for
# about 60 more days. Contracts never do this themselves, because a buyer or a seller would be charged
# for it. Anyone may pay. Run it again before the date it prints.
#
# The deployer is a throwaway identity. The Stellar CLI keeps its key in your home folder
# (normally ~/.config/stellar), never in this repo.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

readonly NETWORK=testnet
readonly DEPLOYER=headsup-deployer
readonly STRIKE_TTL_SECS=604800 # 7 days
readonly KEEP_LEDGERS=1036800    # 60 days at 5 seconds a ledger
# The contract for native XLM on testnet. `stellar contract id asset --asset native` prints it.
readonly XLM=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC
readonly OUT=deployments/testnet.json
readonly WASM_DIR=target/wasm32v1-none/release

fresh=false
case "${1:-}" in
  '') ;;
  --fresh) fresh=true ;;
  *) echo "Usage: scripts/deploy.sh [--fresh]" >&2; exit 2 ;;
esac

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
log=$(mktemp)
trap 'rm -f "$log"' EXIT

die() { echo "deploy: $*" >&2; exit 1; }

# Runs a command, and shows what it wrote to stderr only if it failed.
quietly() { "$@" 2>"$log" || { cat "$log" >&2; die "failed: $1 $2 $3"; }; }

wasm_hash() { sha256sum "$WASM_DIR/headsup_$1.wasm" | cut -d' ' -f1; }
saved() { node -p "const d = JSON.parse(fs.readFileSync('$OUT')); d.$1" 2>/dev/null || true; }

# The hash of the code a contract is really running, read from the network.
live_hash() {
  local file
  file=$(mktemp)
  if stellar contract fetch --id "$1" --network "$NETWORK" --out-file "$file" 2>"$log"; then
    sha256sum "$file" | cut -d' ' -f1
  fi
  rm -f "$file"
}

# Sends one transaction. Sets RESULT to what the CLI returned and TX to the transaction hash.
send() {
  RESULT=$(quietly stellar "$@")
  TX=$(grep -oE '\b[0-9a-f]{64}\b' <<<"$(grep -iE 'transaction' "$log")" | tail -1 || true)
  [[ $TX =~ ^[0-9a-f]{64}$ ]] || { cat "$log" >&2; die "no transaction hash in the CLI output"; }
}

ensure_deployer() {
  if ! deployer=$(stellar keys address "$DEPLOYER" 2>/dev/null); then
    quietly stellar keys generate "$DEPLOYER" >/dev/null
    deployer=$(stellar keys address "$DEPLOYER" 2>/dev/null)
  fi
  # Friendbot refuses an account it has already funded, so ask it only when the account is missing.
  if ! curl -fsS --retry 3 -m 30 -o /dev/null "https://horizon-testnet.stellar.org/accounts/$deployer" 2>/dev/null; then
    echo "Funding $deployer from friendbot..."
    quietly stellar keys fund "$DEPLOYER" --network "$NETWORK" >/dev/null
  fi
}

# Runs a command that is safe to repeat, up to 3 times, because testnet connections do drop.
retry() {
  local attempt
  for attempt in 1 2; do
    "$@" 2>"$log" && return
    echo "  no luck, trying again ($attempt)" >&2
    sleep 3
  done
  quietly "$@"
}

# Extends one entry and prints the ledger it now lives until.
extend() {
  retry stellar contract extend "$@" --ledgers-to-extend "$KEEP_LEDGERS" --ttl-ledger-only \
    --source "$DEPLOYER" --network "$NETWORK"
}

# Puts the code on the network. The CLI sends nothing if this exact code is already there.
upload() {
  quietly stellar contract upload --wasm "$WASM_DIR/headsup_$1.wasm" --source "$DEPLOYER" --network "$NETWORK" >/dev/null
}

# keep_alive <alarm id> <escrow id>. Also puts the guard's code on the network, which every agent's
# own guard is created from. Adds the results to the saved deployment.
keep_alive() {
  local until=() ledger soonest balance_key
  upload guard
  echo "Paying to keep the contracts alive..."
  # The escrow's XLM balance is one entry shared by all orders. Sending 0 creates it, so that the
  # first buyer is not charged for it.
  retry stellar contract invoke --id "$XLM" --source "$DEPLOYER" --network "$NETWORK" --send yes \
    -- transfer --from "$deployer" --to "$2" --amount 0 >/dev/null
  balance_key=$(quietly stellar xdr encode --type ScVal \
    <<<"{\"vec\":[{\"symbol\":\"Balance\"},{\"address\":\"$2\"}]}") || exit 1
  until+=("$(extend --id "$XLM" --key-xdr "$balance_key")") || exit 1
  until+=("$(extend --id "$1")") || exit 1
  until+=("$(extend --wasm-hash "$alarm_hash")") || exit 1
  until+=("$(extend --id "$2")") || exit 1
  until+=("$(extend --wasm-hash "$escrow_hash")") || exit 1
  until+=("$(extend --wasm-hash "$guard_hash")") || exit 1
  for ledger in "${until[@]}"; do
    [[ $ledger =~ ^[0-9]+$ ]] || die "unexpected output from extend: $ledger"
  done
  soonest=$(printf '%s\n' "${until[@]}" | sort -n | head -1)
  LIVE_UNTIL=$soonest GUARD_HASH=$guard_hash FILE=$OUT node <<'JS'
const { readFileSync, writeFileSync } = require('node:fs');
const { FILE, GUARD_HASH, LIVE_UNTIL } = process.env;
const saved = JSON.parse(readFileSync(FILE, 'utf8'));
const result = { ...saved, guard: { wasmHash: GUARD_HASH }, liveUntilLedger: Number(LIVE_UNTIL) };
writeFileSync(FILE, JSON.stringify(result, null, 2) + '\n');
JS
  echo "  alive until ledger $soonest, about $(date -u -d "+$((KEEP_LEDGERS * 5)) seconds" +%F)"
}

echo "Building..."
quietly stellar contract build --locked >/dev/null
alarm_hash=$(wasm_hash alarm)
escrow_hash=$(wasm_hash escrow)
guard_hash=$(wasm_hash guard)

if ! $fresh && [[ -f $OUT ]]; then
  alarm_id=$(saved alarm.id)
  escrow_id=$(saved escrow.id)
  if [[ $(live_hash "$alarm_id") == "$alarm_hash" && $(live_hash "$escrow_id") == "$escrow_hash" ]]; then
    echo "Already deployed. The code on testnet matches this build."
    echo "  alarm   $alarm_id"
    echo "  escrow  $escrow_id"
    ensure_deployer
    keep_alive "$alarm_id" "$escrow_id"
    exit 0
  fi
  echo "The saved deployment is not live or runs different code. Deploying again."
fi

ensure_deployer

create() {
  local hash=$1
  shift
  send contract deploy --wasm-hash "$hash" --source "$DEPLOYER" --network "$NETWORK" -- "$@"
}

echo "Deploying the alarm..."
upload alarm
create "$alarm_hash" --strike_ttl_secs "$STRIKE_TTL_SECS"
alarm_id=$RESULT alarm_tx=$TX

echo "Deploying the escrow..."
upload escrow
create "$escrow_hash" --alarm "$alarm_id"
escrow_id=$RESULT escrow_tx=$TX

[[ $(live_hash "$alarm_id") == "$alarm_hash" ]] || die "the alarm on testnet does not match this build"
[[ $(live_hash "$escrow_id") == "$escrow_hash" ]] || die "the escrow on testnet does not match this build"

mkdir -p "$(dirname "$OUT")"
ALARM_ID=$alarm_id ALARM_HASH=$alarm_hash ALARM_TX=$alarm_tx \
ESCROW_ID=$escrow_id ESCROW_HASH=$escrow_hash ESCROW_TX=$escrow_tx \
DEPLOYER_ADDRESS=$deployer TTL=$STRIKE_TTL_SECS node > "$OUT" <<'JS'
const e = process.env;
console.log(JSON.stringify({
  network: 'testnet',
  deployedAt: new Date().toISOString(),
  deployer: e.DEPLOYER_ADDRESS,
  alarm: { id: e.ALARM_ID, wasmHash: e.ALARM_HASH, deployTx: e.ALARM_TX, strikeTtlSecs: Number(e.TTL) },
  escrow: { id: e.ESCROW_ID, wasmHash: e.ESCROW_HASH, deployTx: e.ESCROW_TX },
}, null, 2));
JS

keep_alive "$alarm_id" "$escrow_id"

echo "Deployed to testnet. Saved to $OUT"
echo "  alarm   https://stellar.expert/explorer/testnet/contract/$alarm_id"
echo "  escrow  https://stellar.expert/explorer/testnet/contract/$escrow_id"
