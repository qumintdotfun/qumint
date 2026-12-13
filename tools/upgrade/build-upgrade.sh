#!/bin/sh
# Build the mainnet UPGRADE .so with the mainnet program id written in explicitly.
# Never use `anchor keys sync` for an upgrade: it writes whatever key sits in target/deploy.
# Usage (from the code folder): sh tools/upgrade/build-upgrade.sh [extra forbidden test ids...]
set -e
ID=A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ
LIB=programs/wintermint/src/lib.rs
grep -q 'declare_id!("' "$LIB" || { echo "no declare_id in $LIB"; exit 1; }
sed -i -E "s/declare_id!\(\"[1-9A-HJ-NP-Za-km-z]{32,44}\"\)/declare_id!(\"$ID\")/" "$LIB"
[ "$(grep -c "declare_id!(\"$ID\")" "$LIB")" = 1 ] || { echo "declare_id not set to $ID"; exit 1; }
echo "declare_id = $ID"
# no cargo features: the devnet-short-delay build must never reach mainnet
cargo build-sbf --arch v3 --manifest-path programs/wintermint/Cargo.toml --sbf-out-dir out/mainnet-build 2>&1 | tail -n 3
mkdir -p out; cp out/mainnet-build/wintermint.so out/mainnet.so
python3 tools/upgrade/idcheck.py out/mainnet.so "$@"
# After `solana program write-buffer` + set-buffer-authority, check the BUFFER itself:
#   solana program dump <BUFFER> /tmp/buf.so && python3 tools/upgrade/idcheck.py /tmp/buf.so && cmp /tmp/buf.so out/mainnet.so
