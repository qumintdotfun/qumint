# Qumint MCP v1

Lets any AI agent (Claude, Cursor, other MCP clients) read Qumint and act on it: launch a collection,
mint, check a seal, send, list, cancel, buy, and read Seal Vaults.

There are two parts:

| Part | Where it runs | What it can do | Keys |
|---|---|---|---|
| **Hosted** (`hosted/`) | the `qumint-verify` Cloudflare Worker, at `/mcp` | read only: collections, seals, wallets, vaults, listings | none |
| **Local signer** (`local/`) | the person's own computer (Node.js, no npm install) | everything above, plus launch / mint / send / list / cancel / buy | 24 seal words + an agent wallet, encrypted on that computer |

No program change. The local signer builds the same instructions as qumint.fun (`src/chain.js`), and the
same 24 words work in both.

## Safety model (local signer)

- **The AI never sees the 24 words, the wallet key or a seal signature.** It calls tools; the signer does the signing.
- **Every write needs a person.** The signer opens a page on `127.0.0.1` that shows exactly what will happen.
  The person types `confirm` (and the passphrase when the signer is locked). The page link has a one-time secret
  that the AI is never shown. The page refuses other hosts and cross-site posts.
- **Allowance (optional, off by default):** `autoApproveUnderSol` in `config.json` lets small mints and buys go
  through without the page, inside the daily limit. Seal-signed actions (send, list, cancel) and launches always
  need the page.
- **Limits:** `maxSolPerAction` (default 1 SOL) and `maxSolPerDay` (default 2 SOL) are checked when the request is
  planned and again just before it is sent.
- **SpendGuard:** before a seal signs, the signer writes `<asset>:<nonce> -> message digest` to `spent.json` and
  flushes it to disk. A seal that already signed something else is refused for good. If the chain shows the seal
  already signed a posted action, the signer finishes that action and never signs a new one.
- **Separate agent wallet:** the signer makes its own Solana wallet. Fund it with only what the agent should spend.
  `qumint_export_wallet` shows its key on the local page so the person can move SOL out with Phantom.
- **Encryption:** scrypt (N=2^17) + AES-256-GCM, passphrase of 10+ characters.

## Tools

Local signer (18): `qumint_status`, `qumint_collections`, `qumint_collection`, `qumint_check_seal`, `qumint_nfts`,
`qumint_vaults`, `qumint_listings`, `qumint_receive_code`, `qumint_request`, `qumint_setup`, `qumint_unlock`,
`qumint_launch_collection`, `qumint_mint`, `qumint_send_nft`, `qumint_list_nft`, `qumint_cancel_listing`,
`qumint_buy_nft`, `qumint_export_wallet`.

Hosted (8, read only): `qumint_tier`, `qumint_about`, `qumint_collections`, `qumint_collection`, `qumint_check_seal`,
`qumint_wallet`, `qumint_vaults`, `qumint_listings`.

## Builder tiers on the hosted server (QUMINT role)

Limits follow the QUMINT a builder keeps in Seal Vaults (same thresholds as the vault fee tiers):

| Tier | QUMINT vaulted | Tool calls / minute | Listings per call |
|---|---|---|---|
| free (no key) | 0 | 30 per IP | 50 |
| builder | 250,000+ | 300 per key | 200 |
| pro | 1,000,000+ | 1,200 per key | 200 |

A builder opens `/mcp/key`, connects a wallet, signs a free message and gets a key (90 days). They send it as
`Authorization: Bearer <key>`. The tier is re-read from the vaults on every call (snapshot up to 5 minutes old), so
withdrawing drops it. A key only raises limits; it can't move anything. Counts are kept per Worker instance, so the limits are soft.

## Not in v1 (room is left for them)

- Vault deposits and withdrawals stay on qumint.fun (typed `confirm` + seed-backup warning there). The signer can read vaults.
- The vault fee discount on mints and buys made through the signer (the site adds the vault accounts; the signer pays the normal fee).
- One-approval (tx v1) sends: the signer uses the proven two-step stage + execute.

## Tests

- `local/test/unit.mjs`: offline, mocked chain in the program's real layouts (62 checks).
- `local/test/vectors.mjs` + `local/test/rust-vectors`: transaction bytes and program addresses must be identical to the Rust Solana SDK's.
- `local/test/devnet.mjs`: the full flow against a devnet deployment (launch, mint, list, cancel, send with a receive code, a second signer buys).
- `hosted/test/run.mjs`: the verify Worker's 61 checks plus 33 for `/mcp` and the tiers.
