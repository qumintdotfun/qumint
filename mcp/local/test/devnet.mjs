// Devnet run of the local signer against a real deployment of the Qumint program. The approval
// page is skipped here (it is covered offline by test/unit.mjs): each plan's run() is called directly.
// Everything is named "test". Usage (on a machine that can reach devnet):
//   RPC=https://api.devnet.solana.com PROGRAM=<devnet test program> KEYPAIR=~/path/devnet-wallet.json node test/devnet.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RPC = process.env.RPC || 'https://api.devnet.solana.com';
if (/mainnet/i.test(RPC)) { console.error('devnet only'); process.exit(2); }
const PROGRAM = process.env.PROGRAM;
const KP = (process.env.KEYPAIR || '').replace(/^~/, os.homedir());
const role = process.argv[2] || 'main';
if (!PROGRAM || (role === 'main' && !KP)) { console.error('set PROGRAM and KEYPAIR'); process.exit(2); }
const HOME = process.env.QUMINT_MCP_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'test-devnet-'));
process.env.QUMINT_MCP_HOME = HOME;

const SOL = await import('../lib/sol.mjs');
const S = await import('../lib/store.mjs');
const { Qumint, receiveCode, sol } = await import('../lib/qumint.mjs');
const { Actions } = await import('../lib/actions.mjs');
const { Handlers } = await import('../lib/tools.mjs');
const { addr, key, eq, newKeypair } = SOL;
const cfg = { ...S.DEFAULT_CONFIG, network: 'devnet', rpc: RPC, program: PROGRAM, limits: { maxSolPerAction: 1, maxSolPerDay: 5, maxMintsPerCall: 10 } };
const rpc = new SOL.Rpc(RPC);
const A = new Actions(cfg, rpc);
const q = A.q;
const PASS = 'test passphrase 123';

let pass = 0, fail = 0;
const ok = (c, m, d = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c || !d ? '' : '  -> ' + d)); };
const run = async (planP) => { const p = await planP; return p.run(); };

if (role === 'buyer') {
  // child process: its own words + wallet, buys one listed NFT
  const [, , , asset, secretB64] = process.argv;
  S.createKeystore(S.newSeedWords(), PASS, Buffer.from(secretB64, 'base64')); S.unlock(PASS, 10);
  try {
    const r = await run(A.planBuy({ asset, max_price_sol: '0.001' }));
    const s = await q.seal(asset), c = await q.core(asset);
    console.log(JSON.stringify({ ok: true, r, owner: addr(c.owner), mine: eq(S.sealKey(asset, s.nonce), s.currentSeal), nonce: Number(s.nonce), listed: s.listed }));
  } catch (e) { console.log(JSON.stringify({ ok: false, err: e.message })); }
  process.exit(0);
}

const secret = Uint8Array.from(JSON.parse(fs.readFileSync(KP, 'utf8')));
const words = S.newSeedWords();
S.createKeystore(words, PASS, secret); S.unlock(PASS, 30);
const me = A.walletAddr();
console.log('program', PROGRAM, 'wallet', me, 'balance', sol(await rpc.balance(me)), 'SOL', 'home', HOME);
const H = new Handlers(cfg, rpc, A, { port: 0, reqs: new Map() });

const platform = await q.platform();
ok(!!platform, 'platform account reads on this program');

// 1 launch (create_launch + set_mint_rules in one tx)
const L = await run(A.planLaunch({ name: 'test mcp', metadata_uri: 'https://example.com/test/', price_sol: '0.001', max_supply: 5, royalty_percent: Math.max(5, platform.minTradeFeeBps / 100), max_per_wallet: 3 }));
const launch = await q.launch(L.collection);
ok(launch && launch.name === 'test mcp' && launch.maxPerWallet === 3 && addr(launch.creator) === me, 'launch created with mint rules, agent wallet is creator', JSON.stringify(L));

// 2 mint 2
const M = await run(A.planMint({ collection: L.collection, count: 2 }));
ok(M.minted && M.minted.length === 2, 'minted 2 in one call', JSON.stringify(M));
const [a1, a2] = M.minted.map((m) => m.asset);
let s1 = await q.seal(a1), c1 = await q.core(a1);
ok(s1 && s1.nonce === 0n && eq(s1.currentSeal, S.sealKey(a1, 0)) && addr(c1.owner) === me, 'NFT 1: seal #0 is ours, owned by the agent wallet');
ok(await q.walletMints(launch.address, me) === 2, 'wallet mint counter = 2');
let tr = await A.planMint({ collection: L.collection, count: 2 }).then(() => 'planned', (e) => e.message);
ok(/may mint 1 more/.test(tr), 'per-wallet limit enforced before signing', tr);

// 3 reads through the tool handlers
let x = await H.call('qumint_check_seal', { asset: a1 });
ok(x.sealed && x.unbroken && x.thisSignerHoldsSeal === true, 'check_seal: Unbroken, held by this signer');
x = await H.call('qumint_nfts', { collection: L.collection });
ok(x.count === 2, 'nfts: 2 in the agent wallet');

// 4 list, then cancel (seal #0 then seal #1)
let r = await run(A.planSeal('list', { asset: a1, price_sol: '0.001' }));
s1 = await q.seal(a1);
ok(s1.listed && s1.nonce === 1n && s1.priceLamports === 1_000_000n && r.executeSignature, 'listed at 0.001 SOL: seal #0 broken, fallback seal #1 installed', JSON.stringify(r));
r = await run(A.planSeal('cancel', { asset: a1 }));
s1 = await q.seal(a1); c1 = await q.core(a1);
ok(!s1.listed && s1.nonce === 2n && eq(s1.currentSeal, S.sealKey(a1, 2)) && addr(c1.owner) === me, 'cancelled: back in the wallet with seal #2');
ok(!(await rpc.account(q.intentPda(q.sealPda(a1), key(me)))), 'no intent account left behind');

// 5 SpendGuard: seal #0 already signed the listing; a different message is refused locally
tr = (() => { try { S.signAction(PROGRAM, a1, 0, { kind: 'transfer', newOwner: key(me), nextSeal: S.sealKey(a1, 1) }); return 'signed'; } catch (e) { return e.message; } })();
ok(/already signed a different action/.test(tr), 'SpendGuard refuses a second message for a used seal');

// 6 send NFT 2 with a receive code from ANOTHER seed (a stranger's words)
const other = newKeypair(), otherWords = S.newSeedWords();
const otherSeal = S.seal.seal_key(otherWords, key(a2), 1n);
r = await run(A.planSeal('send', { asset: a2, to: receiveCode(other.publicKey, otherSeal) }));
const s2 = await q.seal(a2), c2 = await q.core(a2);
ok(addr(c2.owner) === addr(other.publicKey) && s2.nonce === 1n && eq(s2.currentSeal, otherSeal), 'sent with a receive code: new owner, their seal #1 installed');
tr = await A.planSeal('send', { asset: a2, to: me }).then(() => 'planned', (e) => e.message);
ok(/owned by/.test(tr), 'cannot act on an NFT that left the agent wallet');

// 7 buy: list NFT 1 again (seal #2), a second signer (own words + wallet) buys it
await run(A.planSeal('list', { asset: a1, price_sol: '0.001' }));
const buyer = newKeypair();
await SOL.sendIxs(rpc, S.need().wallet, [SOL.ixTransferSol(key(me), buyer.publicKey, 30_000_000n)]);
const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'buyer', a1, Buffer.from(buyer.secretKey).toString('base64')],
  { env: { ...process.env, QUMINT_MCP_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'test-buyer-')) }, encoding: 'utf8', timeout: 180_000 });
let b = null; try { b = JSON.parse(child.stdout.trim().split('\n').pop()); } catch { b = { ok: false, err: child.stderr || child.stdout }; }
ok(b.ok && b.owner === addr(buyer.publicKey) && b.mine && !b.listed && b.nonce === 4, 'second signer bought it: owner = buyer, seal #4 from the buyer\'s words', JSON.stringify(b));

// 8 the wallet that sold it can no longer act on it
tr = await A.planSeal('list', { asset: a1, price_sol: '1' }).then(() => 'planned', (e) => e.message);
ok(/owned by/.test(tr), 'seller cannot list it again');

console.log(`\n${pass} passed, ${fail} failed`);
console.log('collection', L.collection, 'assets', a1, a2);
fs.rmSync(HOME, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
