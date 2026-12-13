# Qumint

Sealed NFTs on Solana, with quantum-resistant ownership. Live at [qumint.fun](https://qumint.fun).

**Experimental. Not audited.**

| | Mainnet address |
|---|---|
| Program | `A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ` |
| QUMINT token | `6FZFK8MSmgfdrAjt7EhTVAZ5AKaeetbheQ6LyBHBHNSM` |

## How it works

Every Qumint NFT is a [Metaplex Core](https://developers.metaplex.com/core) asset
created with a `PermanentFreezeDelegate` and a `PermanentTransferDelegate`, both
held by the program. The asset stays frozen. The holder's wallet key cannot
transfer it, list it or burn it directly.

What moves an NFT is its **seal**: a one-time, hash-based signature key
(Winternitz, Keccak-256). Hash-based signatures don't rely on elliptic curves, so
they are expected to hold up against quantum computers that could break Ed25519.
Solana itself still uses Ed25519 for wallets and transactions, so this is
quantum-resistant *ownership* of the NFT, not a quantum-resistant chain.

- **One seed, many seals.** A 32-byte backup seed derives every seal key. The seal
  that guards an asset at nonce `n` is `seal_key(seed, asset, n)`. The seed is
  created in the browser and shown as 24 words. Lose the seed and you lose the NFT.
- **One seal, one message.** A seal signs exactly one message, ever. Signing is
  deterministic, so retrying the same message is safe. `SpendGuard` records
  "seal X signed message Y" before it releases a signature.
- **Every action rotates the seal.** A transfer is signed by the current seal and
  names the next one. The program verifies the signature on-chain, moves the
  asset and installs the new seal. The old seal is spent for good.
- **Listings.** The seller signs *List* with seal `n` and names a fallback seal
  `n+1`. To cancel, the seller transfers to themselves with the fallback. A buyer
  installs seal `n+2` from their own seed.
- **Signed bytes.** Every message binds a domain tag, the program id, the asset,
  the nonce, the action and all of its fields, so a signature can't be replayed on
  another program, asset or seal. The exact layout is in
  [`crates/wm-msg/src/lib.rs`](crates/wm-msg/src/lib.rs).

Sizes: 41-byte seal public keys, 849-byte signatures, about 35k compute units to
verify. A seal-signed action takes two transactions: `stage_intent` posts and
verifies the signature (1,213 of Solana's 1,232 bytes), then `execute_intent`
applies it.

Sealed NFTs trade on Qumint's own market. Other marketplaces can't move them.

### Mint price

A creator can lower a live mint's price with `set_price`. The price can never be
raised, so a buyer never pays more than the price they saw.

### Seal Vault

QUMINT can be held in a Seal Vault: a program-owned token account that only the
vault's seal can move. Like an NFT, every withdrawal is a seal-signed message that
rotates the seal. A vault can also be locked until a date.

QUMINT that has sat in vaults for 24 hours lowers the platform fee on mints for
the vault's owner (the minter pays less; the creator's share is unchanged). The
tiers live in the on-chain `TokenConfig`, which only the platform admin (the
Squads multisig) can change. The vault message format is in
[`crates/wm-msg/src/vault.rs`](crates/wm-msg/src/vault.rs).

## What's in here

| Folder | What it is |
|---|---|
| `programs/wintermint` | The on-chain program (Anchor 1.2.2). The crate keeps its early working name. |
| `crates/wm-msg` | The exact bytes a seal signs. Shared by the program and every client. |
| `crates/wm-seal` | Seal key derivation, signing, verification and `SpendGuard`. |
| `tools/seal-wasm` | `wm-seal` compiled to WebAssembly for the browser. |
| `tools/upgrade` | Builds the mainnet upgrade with the mainnet program id written in, and checks the id inside a built `.so`. |
| `tools/qumint-prove` | Devnet test suite (`qumint-prove`), attack tests (`qumint-hostile`) and an admin helper that prints multisig transactions (`qumint-admin`). |
| `site` | The web client: in-browser seeds and seals, launch, mint, market, transfer. |

Program instructions: `init_platform`, `update_platform`, `create_launch`,
`set_mint_rules`, `set_price`, `set_allowlist`, `mint_sealed`, `mint_allowlist`,
`stage_intent`, `execute_intent`, `buy`, `close_intent`, `commit_reveal`,
`reveal`, `finalize_reveal`, `reveal_asset`, `set_rewards_pool`,
`distribute_pool`, `claim_rewards`, and for the Seal Vault: `set_token_config`,
`vault_open`, `vault_deposit`, `vault_stage`, `vault_execute`,
`vault_close_intent`, `token_rewards_open`, `token_rewards_deposit`,
`token_rewards_claim`.

The program's upgrade authority is a 2-of-3 Squads multisig.

## Build and test

Needs Rust. For the Solana build, the Agave CLI 4.4.2 and Anchor 1.2.2
(on Windows, use WSL).

```bash
# host tests: seal library, message format, program rules, invariants
cargo test --workspace

# the on-chain program (sBPF v3)
cargo build-sbf --arch v3
```

Devnet tools (separate workspace, needs Rust 1.98 or newer):

```bash
cd tools/qumint-prove
cargo build --release
# QUMINT_RPC, QUMINT_WALLET and QUMINT_PROGRAM_KEYPAIR / QUMINT_PROGRAM pick the
# cluster, funding wallet and program. See the header of each file in src/.
```

Web client (Node 20+):

```bash
cd site
npm ci
sh build.sh devnet      # or: sh build.sh mainnet (set your own RPC in config/config.mainnet.js)
npx http-server dist    # any static server works
cd test && node node-check.mjs
```

To rebuild the seal WebAssembly in `site/seal/`:

```bash
cd tools/seal-wasm
wasm-pack build --target web --release --out-dir ../../site/seal --out-name qumint_seal_wasm
```

## Checking the deployed program

The current mainnet program was built from this source with
`sh tools/upgrade/build-upgrade.sh` (`cargo build-sbf --arch v3`, no cargo
features, Agave 4.4.2) and deployed through the Squads multisig. It is not yet a
Docker [verified build](https://solana.com/docs/programs/verified-builds); that is
planned for a later upgrade.

To compare the live program with your own build:

```bash
solana program dump -um A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ live.so
sha256sum live.so out/mainnet.so
```

Byte-for-byte matches need the same toolchain versions.

## Security

Found a bug? See [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE).
