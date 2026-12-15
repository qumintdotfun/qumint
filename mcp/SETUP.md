# Qumint MCP: setup (Windows steps; macOS and Linux work the same way)

## Part 1: the hosted, read-only server (1 minute)

Add `https://qumint.fun/mcp/` to your AI app as a remote MCP server (Streamable HTTP).
In Claude: **Settings -> Connectors -> Add custom connector**. It reads collections, seals, wallets, vaults and
listings, and holds no keys.

Higher limits: vault QUMINT at qumint.fun, open `https://qumint.fun/mcp/key`, sign a free
message, and send the key as `Authorization: Bearer <key>` (README, "Builder tiers").

To run your own copy: deploy `hosted/worker.js` as a Cloudflare Worker with a KV binding `VERIFY`, a secret
`PROOF_KEY` (32+ random characters) and a secret `RPC_URL` (a private Solana RPC such as a free Helius key; the public RPC refuses the program-wide reads).

## Part 2: the local signer (10 minutes)

The signer runs on your computer. It keeps its 24 seal words and its own wallet there, encrypted.

1. **Node.js.** In PowerShell run `node -v`. If it says `v20` or higher, skip this. Otherwise install the
   **LTS** version from https://nodejs.org (click through the installer), then close and reopen PowerShell.
2. **Set it up.** In PowerShell (use the folder where `local` is):
   ```
   node "C:\path\to\qumint\mcp\local\server.mjs" setup
   ```
   A page opens in your browser.
   - Keep **Make new words** (a separate set of words for the agent is safer than your main ones).
   - **Write the 24 words on paper.** They are the only backup of every seal this signer makes.
   - Choose a passphrase (10+ characters), type `confirm`, click **Save**.
   - PowerShell prints the agent wallet address.
3. **Fund the agent wallet** with a small amount of SOL from Phantom (for example 0.05 to 0.2 SOL).
   Only send what the agent should be able to spend.
4. **Optional, recommended:** open `%USERPROFILE%\.qumint-mcp\config.json` in Notepad and set `"rpc"` to a
   **new** Helius mainnet URL (free plan). The public RPC works but rate-limits. You can also change the limits here:
   `maxSolPerAction` (default 1), `maxSolPerDay` (default 2), `autoApproveUnderSol` (default 0 = always ask).
5. **Add it to Claude Desktop:** **Settings -> Developer -> Edit Config**. In `claude_desktop_config.json` put
   (double backslashes are needed):
   ```json
   {
     "mcpServers": {
       "qumint": { "command": "node", "args": ["C:\\path\\to\\qumint\\mcp\\local\\server.mjs"] }
     }
   }
   ```
   Save, then quit Claude Desktop fully (system tray -> Quit) and open it again.
   For Claude Code: `claude mcp add qumint -- node "C:\path\to\qumint\mcp\local\server.mjs"`.
6. **Try it:** ask Claude "check my qumint signer status", then "list qumint collections".
   When it mints or sends, a page opens in your browser: read it, type `confirm`, approve.

## Day to day

- Every action that spends SOL or breaks a seal waits on the browser page. If the page didn't open, go to
  the address that `qumint_status` shows and type your passphrase.
- The passphrase unlocks the signer for 30 minutes (`unlockMinutes`). Never type it, or the words, into the chat.
- To move SOL out: ask Claude to "export the qumint agent wallet". The key shows only on the local page; import it in
  Phantom with **Add wallet -> Import private key**.
- Files: `%USERPROFILE%\.qumint-mcp\`. Back up `keystore.json` too (it is encrypted). `spent.json` is the
  SpendGuard record: don't delete it.
- NFTs the agent mints or buys are guarded by the agent's 24 words. To move one to your main wallet, open qumint.fun
  with your main wallet, get its **receive code** for that NFT, and ask Claude to send it with that code.
