# AGENTS.md

Notes for AI coding agents working in this repository. People should start with README.md.

## What this is

Qumint: sealed NFTs on Solana. Every NFT is a frozen Metaplex Core asset; only its seal (a one-time
Winternitz / Keccak-256 signature key) can move it. Mainnet program `A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ`
(upgrade authority: a 2-of-3 Squads multisig).

## Map

| Path | What it is |
|---|---|
| `programs/wintermint` | the on-chain program (Anchor 1.2.2; the crate keeps its early name) |
| `crates/wm-msg` | the exact bytes a seal signs. Source of truth for every message layout |
| `crates/wm-seal` | seal key derivation, signing, verification, SpendGuard |
| `tools/seal-wasm` | wm-seal for the browser (output goes to `site/seal/`) |
| `tools/qumint-prove` | devnet tests, attack tests, multisig admin helper (separate workspace) |
| `tools/upgrade` | mainnet upgrade build + program-id check |
| `site` | the web client (qumint.fun); `site/src/chain.js` builds every instruction |
| `mcp` | MCP server: `mcp/hosted` (read-only Cloudflare Worker) and `mcp/local` (local signer, Node 20+, no npm deps) |

## Build and test

```sh
cargo test --workspace                 # host tests: seal library, messages, program rules
cargo build-sbf --arch v3              # on-chain program (Agave 4.4.2, Anchor 1.2.2)
cd site && npm ci && sh build.sh devnet && cd test && node node-check.mjs
node mcp/hosted/test/run.mjs           # hosted MCP + verify Worker, offline
node mcp/local/test/unit.mjs           # local signer, offline
```

`mcp/local/test/devnet.mjs` and `tools/qumint-prove` need a funded devnet wallet and RPC (see the file headers).

## Using Qumint from an agent

- Read-only MCP server: `https://qumint.fun/mcp/` (Streamable HTTP, keep the trailing slash). Tools: collections, one
  collection, check a seal, what a wallet holds, Seal Vaults, listings, your rate tier.
- To act (launch, mint, send, list, cancel, buy): run `mcp/local` on the person's own computer. See `mcp/SETUP.md`.

## Rules

- Never ask for, print, log or store a person's 24 seal words, wallet secret key or a seal signature.
- A seal signs exactly one message, ever. Never sign two different messages with the same seal; go through
  SpendGuard (`crates/wm-seal`, `mcp/local/lib/store.mjs`), which records a signature before releasing it.
- Every write in `mcp/local` needs a person to approve it on the local approval page. Don't add paths around that.
- Message layouts must match `crates/wm-msg` byte for byte. Change the Rust first, then the site and the MCP.
- Don't change the program id in source by hand or with `anchor keys sync`; mainnet builds use `tools/upgrade`.
- Use `test` for names in tests and fixtures. Keep amounts small: the program is not audited.
- License: Apache-2.0.
