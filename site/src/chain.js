// Qumint on-chain glue: program id, PDAs, instruction builders, account decoders.
// Mirrors programs/wintermint/src/lib.rs and the tested devnet prover (tools/qumint-prove).
import {
  Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction, Keypair,
  ComputeBudgetProgram, LAMPORTS_PER_SOL,
} from '@solana/web3.js';

// Network settings come from config.js (loaded before the app), so the same build
// serves devnet (testnet.qumint.fun) and mainnet (qumint.fun).
const CFG = globalThis.QUMINT_CONFIG || {};
export const CLUSTER = CFG.network === 'mainnet' ? 'mainnet-beta' : 'devnet';
export const IS_MAINNET = CLUSTER === 'mainnet-beta';
export const NET = IS_MAINNET ? 'mainnet' : 'devnet';
export const RPC_URL = CFG.rpc || (IS_MAINNET ? 'https://api.mainnet-beta.solana.com' : 'https://api.devnet.solana.com');
export const PROGRAM_ID = new PublicKey(CFG.program || 'GaTKGsTfTsjsQMUPiPUNbCXtYoKLR6rGRTrJSUWTaLoY');
export const SLOT_HASHES_ID = new PublicKey('SysvarS1otHashes111111111111111111111111111');
export const MPL_CORE_ID = new PublicKey('CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d');
export const SEAL_LEN = 41;
export const SIG_LEN = 849;
export { LAMPORTS_PER_SOL };

export const conn = new Connection(RPC_URL, 'confirmed');

const DISC = {
  init_platform: [29, 22, 210, 225, 219, 114, 193, 169],
  create_launch: [239, 223, 255, 134, 39, 121, 127, 62],
  mint_sealed: [206, 111, 1, 248, 5, 122, 55, 113],
  stage_intent: [204, 156, 103, 37, 233, 249, 58, 84],
  execute_intent: [53, 130, 47, 154, 227, 220, 122, 212],
  buy: [102, 6, 61, 18, 1, 218, 235, 234],
  close_intent: [112, 245, 154, 249, 57, 126, 54, 122],
  commit_reveal: [30, 139, 34, 56, 94, 246, 114, 243],
  reveal: [9, 35, 59, 190, 167, 249, 76, 115],
  reveal_asset: [157, 178, 205, 137, 183, 180, 216, 111],
  finalize_reveal: [50, 41, 16, 48, 114, 165, 131, 206],
  update_platform: [46, 78, 138, 189, 47, 163, 120, 85],
  set_mint_rules: [151, 143, 25, 78, 253, 52, 92, 193],
  set_price: [16, 19, 182, 8, 149, 83, 72, 181],
  claim_rewards: [4, 144, 132, 71, 116, 23, 151, 80],
  distribute_pool: [197, 192, 111, 171, 18, 223, 180, 86],
  set_allowlist: [141, 30, 41, 131, 132, 7, 216, 134],
  mint_allowlist: [10, 178, 86, 245, 94, 58, 54, 34],
};
const ACC = {
  Platform: [77, 92, 204, 58, 187, 98, 91, 12],
  Launch: [144, 51, 51, 163, 206, 85, 213, 38],
  RewardsPool: [107, 36, 119, 42, 181, 249, 18, 37],
  SealState: [144, 101, 95, 167, 77, 138, 43, 57],
  Intent: [247, 162, 35, 165, 254, 111, 129, 109],
  RevealConfig: [28, 51, 127, 162, 116, 179, 55, 2],
  Allowlist: [188, 77, 210, 114, 13, 206, 20, 47],
};

const enc = new TextEncoder();
const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
export const platformPda = () => pda(enc.encode('platform'));
export const authorityPda = () => pda(enc.encode('authority'));
export const launchPda = (collection) => pda(enc.encode('launch'), collection.toBytes());
export const sealPda = (asset) => pda(enc.encode('seal'), asset.toBytes());
export const revealPda = (launchAddr) => pda(enc.encode('reveal'), launchAddr.toBytes());
export const intentPda = (seal, payer) => pda(enc.encode('intent'), seal.toBytes(), payer.toBytes());

// ---- little byte writer / reader ----
class W {
  constructor() { this.b = []; }
  bytes(a) { for (const x of a) this.b.push(x); return this; }
  u8(n) { this.b.push(n & 255); return this; }
  u16(n) { return this.bytes([n & 255, (n >> 8) & 255]); }
  u32(n) { const a = new Uint8Array(4); new DataView(a.buffer).setUint32(0, n, true); return this.bytes(a); }
  u64(n) { const a = new Uint8Array(8); new DataView(a.buffer).setBigUint64(0, BigInt(n), true); return this.bytes(a); }
  str(s) { const e = enc.encode(s); this.u32(e.length); return this.bytes(e); }
  vec(a) { this.u32(a.length); return this.bytes(a); }
  out() { return Uint8Array.from(this.b); }
}
class R {
  constructor(d) { this.d = d; this.p = 0; this.v = new DataView(d.buffer, d.byteOffset, d.byteLength); }
  bytes(n) { const s = this.d.slice(this.p, this.p + n); this.p += n; return s; }
  key() { return new PublicKey(this.bytes(32)); }
  u8() { return this.d[this.p++]; }
  u16() { const x = this.v.getUint16(this.p, true); this.p += 2; return x; }
  u32() { const x = this.v.getUint32(this.p, true); this.p += 4; return x; }
  u64() { const x = this.v.getBigUint64(this.p, true); this.p += 8; return x; }
  i64() { const x = this.v.getBigInt64(this.p, true); this.p += 8; return x; }
  u128() { const lo = this.u64(); const hi = this.u64(); return (hi << 64n) | lo; }
  str() { const n = this.u32(); return new TextDecoder().decode(this.bytes(n)); }
}

const m = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });
const ix = (name, keys, w = new W()) =>
  new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Uint8Array.from([...DISC[name], ...w.out()]) });

// ---- instructions ----
export function ixCreateLaunch(creator, collection, { name, uri, priceLamports, maxSupply, royaltyBps, holderShareBps = 0 }) {
  return ix('create_launch', [
    m(creator, true, true), m(platformPda(), false, false), m(collection, true, true),
    m(launchPda(collection), false, true), m(authorityPda(), false, false),
    m(MPL_CORE_ID, false, false), m(SystemProgram.programId, false, false),
  ], new W().str(name).str(uri).u64(priceLamports).u32(maxSupply).u16(royaltyBps).u16(holderShareBps));
}

export function ixMintSealed(minter, launch, asset, platform, initialSeal) {
  return ix('mint_sealed', [
    m(minter, true, true), m(platformPda(), false, false), m(launchPda(launch.collection), false, true),
    m(launch.collection, false, true), m(asset, true, true), m(sealPda(asset), false, true),
    m(authorityPda(), false, false), m(launch.creator, false, true), m(platform.buyback, false, true),
    m(platform.treasury, false, true), m(walletMintsPda(launchPda(launch.collection), minter), false, true),
    m(MPL_CORE_ID, false, false), m(SystemProgram.programId, false, false),
  ], new W().bytes(initialSeal));
}

// action: {kind:'transfer', newOwner: PublicKey, nextSeal} | {kind:'list', priceLamports, fallbackSeal}
export function ixStage(payer, asset, nonce, action, signature) {
  const w = new W().u64(nonce);
  if (action.kind === 'transfer') w.u8(0).bytes(action.newOwner.toBytes()).bytes(action.nextSeal);
  else w.u8(1).u64(action.priceLamports).bytes(action.fallbackSeal);
  w.vec(signature);
  const seal = sealPda(asset);
  return ix('stage_intent', [
    m(payer, true, true), m(seal, false, false), m(intentPda(seal, payer), false, true),
    m(SystemProgram.programId, false, false),
  ], w);
}

// owner = the asset's current owner: it collects the NFT's holder rewards on a transfer.
export function ixExecute(executor, intentPayer, sealState, newOwner, owner) {
  const seal = sealPda(sealState.asset);
  return ix('execute_intent', [
    m(executor, true, true), m(platformPda(), false, false), m(intentPda(seal, intentPayer), false, true),
    m(intentPayer, false, true), m(seal, false, true), m(sealState.asset, false, true),
    m(sealState.collection, false, true), m(newOwner, false, false),
    m(launchPda(sealState.collection), false, true), m(owner, false, true), m(authorityPda(), false, false),
    m(MPL_CORE_ID, false, false), m(SystemProgram.programId, false, false),
  ]);
}

export function ixBuy(buyer, sealState, launch, platform, maxPrice, buyerSeal) {
  return ix('buy', [
    m(buyer, true, true), m(platformPda(), false, false), m(launchPda(sealState.collection), false, true),
    m(sealPda(sealState.asset), false, true), m(sealState.asset, false, true), m(sealState.collection, false, true),
    m(sealState.seller, false, true), m(launch.creator, false, true), m(platform.buyback, false, true),
    m(platform.treasury, false, true), m(authorityPda(), false, false), m(MPL_CORE_ID, false, false), m(SystemProgram.programId, false, false),
  ], new W().u64(sealState.nonce).u64(maxPrice).bytes(buyerSeal));
}

// holder rewards: anyone can send it; the SOL goes to the asset's current owner
export function ixClaimRewards(payer, sealState, owner) {
  return ix('claim_rewards', [m(payer, true, false), m(launchPda(sealState.collection), false, true),
    m(sealPda(sealState.asset), false, true), m(sealState.asset, false, false), m(owner, false, true)]);
}
// platform rewards pool: one collection's holders get the platform's rewards share.
export const poolPda = () => PublicKey.findProgramAddressSync([new TextEncoder().encode('pool')], PROGRAM_ID)[0];
// { launch, waiting } where waiting = lamports above the pool's rent, ready to move to holders; null if not set up.
export async function fetchPool() {
  const a = await conn.getAccountInfo(poolPda());
  if (!a || !a.owner.equals(PROGRAM_ID) || a.data.length < 41 || !ACC.RewardsPool.every((b, i) => a.data[i] === b)) return null;
  const keep = await conn.getMinimumBalanceForRentExemption(a.data.length);
  const dv = new DataView(a.data.buffer, a.data.byteOffset);
  return { launch: new PublicKey(a.data.slice(8, 40)), waiting: BigInt(Math.max(0, a.lamports - keep)), distributed: a.data.length >= 49 ? dv.getBigUint64(41, true) : 0n };
}
export function ixDistributePool(launchAddr) {
  return ix('distribute_pool', [m(poolPda(), false, true), m(launchAddr, false, true)]);
}
// anti-bot rules: minting opens at startTs (unix seconds, 0 = now); maxPerWallet 0 = no limit.
export function ixSetMintRules(creator, launchAddr, startTs, maxPerWallet) {
  return ix('set_mint_rules', [m(creator, true, false), m(launchAddr, false, true)], new W().u64(BigInt(startTs)).u16(maxPerWallet));
}
// creator lowers the public mint price (the program refuses a raise). Needs the program upgrade: config features.setPrice.
export const HAS_SET_PRICE = !!(CFG.features && CFG.features.setPrice);
// sealed gifting (site only, no program change): config features.gift turns on #/gift, #/claim and the gift button
export const HAS_GIFT = !!(CFG.features && CFG.features.gift);
export function ixSetPrice(creator, launchAddr, priceLamports) {
  return ix('set_price', [m(creator, true, false), m(launchAddr, false, true)], new W().u64(BigInt(priceLamports)));
}
export const walletMintsPda = (launchAddr, wallet) =>
  PublicKey.findProgramAddressSync([new TextEncoder().encode('wallet'), launchAddr.toBytes(), wallet.toBytes()], PROGRAM_ID)[0];
export async function fetchWalletMints(launchAddr, wallet) {
  const a = await conn.getAccountInfo(walletMintsPda(launchAddr, wallet));
  return a && a.data.length >= 4 ? new DataView(a.data.buffer, a.data.byteOffset).getUint32(0, true) : 0;
}
// ---- allowlist: PDA ["allowlist", launch]; allowlist mints counted at ["almints", launch, wallet] ----
export const allowlistPda = (launchAddr) => pda(enc.encode('allowlist'), launchAddr.toBytes());
export const alMintsPda = (launchAddr, wallet) => pda(enc.encode('almints'), launchAddr.toBytes(), wallet.toBytes());
export function decodeAllowlist(d, address) {
  if (!d || !hasDisc(d, 'Allowlist')) return null;
  const r = new R(d); r.p = 8;
  const o = { address, launch: r.key(), root: r.bytes(32), startTs: Number(r.i64()), priceLamports: r.u64(), bump: r.u8(), listUri: r.str() };
  o.on = o.root.some((x) => x !== 0);
  return o;
}
export async function fetchAllowlist(launchAddr) {
  const a = await conn.getAccountInfo(allowlistPda(launchAddr));
  return a ? decodeAllowlist(a.data, allowlistPda(launchAddr)) : null;
}
export async function fetchAlMints(launchAddr, wallet) {
  const a = await conn.getAccountInfo(alMintsPda(launchAddr, wallet));
  return a && a.data.length >= 4 ? new DataView(a.data.buffer, a.data.byteOffset).getUint32(0, true) : 0;
}
// root all zero = off. The window closes when public minting opens (launch.startTs).
export function ixSetAllowlist(creator, launchAddr, root, startTs, priceLamports, listUri) {
  return ix('set_allowlist', [m(creator, true, true), m(launchAddr, false, false), m(allowlistPda(launchAddr), false, true), m(SystemProgram.programId, false, false)],
    new W().bytes(root).u64(BigInt(startTs)).u64(priceLamports).str(listUri));
}
export function ixMintAllowlist(minter, launch, asset, platform, initialSeal, allowance, proof) {
  const base = ixMintSealed(minter, launch, asset, platform, initialSeal);
  const la = launchPda(launch.collection);
  const w = new W().bytes(initialSeal).u16(allowance).u32(proof.length);
  for (const p of proof) w.bytes(p);
  return ix('mint_allowlist', [...base.keys, m(allowlistPda(la), false, false), m(alMintsPda(la, minter), false, true)], w);
}
export const REWARD_SCALE = 1_000_000_000_000n;
export const pendingReward = (launch, seal) =>
  launch && seal && launch.rewardPerNft > seal.rewardDebt ? (launch.rewardPerNft - seal.rewardDebt) / REWARD_SCALE : 0n;

export function ixCloseIntent(closer, intentAddr, intentPayer, seal) {
  return ix('close_intent', [m(closer, true, false), m(intentAddr, false, true), m(intentPayer, false, true), m(seal, false, false)]);
}

// ---- hidden reveal ----
export function ixCommitReveal(creator, launchAddr, provenance) {
  return ix('commit_reveal', [m(creator, true, true), m(launchAddr, false, false), m(revealPda(launchAddr), false, true),
    m(SystemProgram.programId, false, false)], new W().bytes(provenance));
}
export function ixReveal(creator, launch, baseUri) {
  return ix('reveal', [m(creator, true, true), m(platformPda(), false, false), m(launch.address, false, true),
    m(revealPda(launch.address), false, true), m(launch.collection, false, true), m(authorityPda(), false, false),
    m(MPL_CORE_ID, false, false), m(SystemProgram.programId, false, false)], new W().str(baseUri));
}
// step 2 of the reveal: anyone can send it once the target slot has passed
export function ixFinalizeReveal(payer, launchAddr) {
  return ix('finalize_reveal', [m(payer, true, false), m(revealPda(launchAddr), false, true), m(SLOT_HASHES_ID, false, false)]);
}
export function ixRevealAsset(payer, launch, sealState) {
  return ix('reveal_asset', [m(payer, true, true), m(platformPda(), false, false), m(launch.address, false, false),
    m(revealPda(launch.address), false, false), m(sealPda(sealState.asset), false, false), m(sealState.asset, false, true),
    m(launch.collection, false, true), m(authorityPda(), false, false), m(MPL_CORE_ID, false, false),
    m(SystemProgram.programId, false, false)]);
}

// ---- decoders ----
const hasDisc = (d, name) => ACC[name].every((x, i) => d[i] === x);
export function decodePlatform(d) {
  if (!d || !hasDisc(d, 'Platform')) return null;
  const r = new R(d); r.p = 8;
  const admin = r.key(), buyback = r.key(), feeBps = r.u16(); r.u8(); r.u8();
  return { admin, buyback, feeBps, treasury: r.key(), treasuryShareBps: r.u16(), saleFeeBps: r.u16(), minTradeFeeBps: r.u16() };
}
export function decodeLaunch(d, address) {
  if (!d || !hasDisc(d, 'Launch')) return null;
  const r = new R(d); r.p = 8;
  return {
    address, creator: r.key(), collection: r.key(), priceLamports: r.u64(), maxSupply: r.u32(), minted: r.u32(),
    royaltyBps: r.u16(), name: r.str(), uri: r.str(), bump: r.u8(), holderShareBps: r.u16(), rewardPerNft: r.u128(),
    startTs: Number(r.i64()), maxPerWallet: r.u16(),
  };
}
export function decodeSeal(d, address) {
  if (!d || !hasDisc(d, 'SealState')) return null;
  const r = new R(d); r.p = 8;
  return {
    address, asset: r.key(), collection: r.key(), currentSeal: r.bytes(SEAL_LEN), nonce: r.u64(),
    listed: r.u8() === 1, priceLamports: r.u64(), seller: r.key(), bump: r.u8(), rewardDebt: r.u128(),
  };
}
export function decodeReveal(d, address) {
  if (!d || !hasDisc(d, 'RevealConfig')) return null;
  const r = new R(d); r.p = 8;
  const o = { address, launch: r.key(), provenance: r.bytes(32), revealed: r.u8() === 1, files: r.u32(), offset: r.u32() };
  r.u8(); o.targetSlot = r.u64();
  o.armed = !o.revealed && o.targetSlot > 0n; // creator revealed; shuffle not final yet
  return o;
}
export async function fetchReveal(launchAddr) {
  const a = await conn.getAccountInfo(revealPda(launchAddr));
  return a ? decodeReveal(a.data, revealPda(launchAddr)) : null;
}
export async function fetchSealsOf(collection) {
  const res = await conn.getProgramAccounts(PROGRAM_ID, { filters: [discFilter('SealState'), { memcmp: { offset: 8 + 32, bytes: collection.toBase58() } }] });
  return res.map((x) => decodeSeal(x.account.data, x.pubkey)).filter(Boolean);
}
export function decodeIntent(d, address) {
  if (!d || !hasDisc(d, 'Intent')) return null;
  const r = new R(d); r.p = 8;
  const o = { address, payer: r.key(), seal: r.key(), nonce: r.u64() };
  // the signed action (borsh enum: 0 = Transfer, 1 = List), so an unfinished one can be finished as signed
  try {
    const tag = r.u8();
    if (tag === 0) o.action = { kind: 'transfer', newOwner: r.key(), nextSeal: r.bytes(SEAL_LEN) };
    else if (tag === 1) o.action = { kind: 'list', priceLamports: r.u64(), fallbackSeal: r.bytes(SEAL_LEN) };
  } catch { /* short account: leave action undefined */ }
  return o;
}
// Every posted action for one NFT's seal, whoever paid to post it (another wallet or another browser).
export async function fetchIntentsOfSeal(sealAddr) {
  const res = await conn.getProgramAccounts(PROGRAM_ID, {
    filters: [discFilter('Intent'), { memcmp: { offset: 8 + 32, bytes: sealAddr.toBase58() } }],
  });
  return res.map((x) => decodeIntent(x.account.data, x.pubkey)).filter(Boolean);
}
// The posted action the CURRENT seal already signed, if any. A seal signs once, so this is
// the only thing that seal may still do: finish it, never sign something else.
// Posting needs the seal's signature, so ANY intent at the current nonce was signed by this seal,
// whoever paid for it. If one can't be read (unknown action type, short account), refuse to sign:
// signing a different message with the same one-time seal would leak it.
export async function liveIntent(sealAddr, nonce) {
  const at = (await fetchIntentsOfSeal(sealAddr)).filter((it) => it.nonce === nonce);
  const ok = at.find((it) => it.action);
  if (ok) return ok;
  if (at.length) throw new Error('this NFT\'s seal already signed an action that this site can\'t read. do not sign again; report it on the bug page.');
  return null;
}
// Metaplex Core asset: key byte, then owner at bytes 1..33, update authority, then name + uri strings.
export function decodeCoreAsset(d) {
  if (!d || d.length < 34) return null;
  const r = new R(d); r.p = 1;
  const owner = r.key();
  const uaKind = r.u8();
  if (uaKind !== 0) r.key();
  let name = '', uri = '';
  try { name = r.str(); uri = r.str(); } catch { /* plugins etc. */ }
  return { owner, name, uri };
}

// getProgramAccounts with a discriminator filter (bs58 of the 8 bytes).
import bs58lib from 'bs58';
const discFilter = (name) => ({ memcmp: { offset: 0, bytes: bs58lib.encode(Uint8Array.from(ACC[name])) } });

export async function fetchPlatform() {
  const a = await conn.getAccountInfo(platformPda());
  return a ? decodePlatform(a.data) : null;
}
// Test launches (e.g. the post-deploy smoke test) are kept off the public lists:
// config.js hide = { creators: [..], collections: [..] }. The chain still has them; the site just doesn't list them.
const HIDE_CREATORS = new Set((CFG.hide && CFG.hide.creators) || []);
const HIDE_COLS = new Set((CFG.hide && CFG.hide.collections) || []);
// config.js launchers = [..]: while set, only these creators can launch from the site and only their launches are listed.
export const LAUNCHERS = new Set(CFG.launchers || []);
const addrOf = (w) => (typeof w === 'string' ? w : w.toBase58 ? w.toBase58() : w.address ? String(w.address) : String(w));
export const canLaunch = (w) => !LAUNCHERS.size || (!!w && LAUNCHERS.has(addrOf(w)));
const shownLaunch = (L) => L && !HIDE_CREATORS.has(L.creator.toBase58()) && !HIDE_COLS.has(L.collection.toBase58()) && (!LAUNCHERS.size || LAUNCHERS.has(L.creator.toBase58()));
export async function fetchLaunches() {
  const res = await conn.getProgramAccounts(PROGRAM_ID, { filters: [discFilter('Launch')] });
  const all = res.map((x) => decodeLaunch(x.account.data, x.pubkey)).filter(Boolean);
  for (const L of all) if (!shownLaunch(L)) HIDE_COLS.add(L.collection.toBase58());
  return all.filter(shownLaunch);
}
export async function fetchLaunch(collection) {
  const a = await conn.getAccountInfo(launchPda(collection));
  return a ? decodeLaunch(a.data, launchPda(collection)) : null;
}
let hideReady = null; // creator-hidden collections are only known after one launch scan
export async function fetchSeals(extraFilters = []) {
  if (HIDE_CREATORS.size || LAUNCHERS.size) await (hideReady ||= fetchLaunches().catch(() => { hideReady = null; }));
  const res = await conn.getProgramAccounts(PROGRAM_ID, { filters: [discFilter('SealState'), ...extraFilters] });
  return res.map((x) => decodeSeal(x.account.data, x.pubkey)).filter((s) => s && !HIDE_COLS.has(s.collection.toBase58()));
}
export const listedFilter = () => ({ memcmp: { offset: 8 + 32 + 32 + SEAL_LEN + 8, bytes: bs58lib.encode(Uint8Array.from([1])) } });
export async function fetchSeal(asset) {
  const a = await conn.getAccountInfo(sealPda(asset));
  return a ? decodeSeal(a.data, sealPda(asset)) : null;
}
export async function fetchIntents(payer) {
  const res = await conn.getProgramAccounts(PROGRAM_ID, {
    filters: [discFilter('Intent'), { memcmp: { offset: 8, bytes: payer.toBase58() } }],
  });
  return res.map((x) => decodeIntent(x.account.data, x.pubkey)).filter(Boolean);
}
export async function fetchAssets(keys) {
  const out = new Map();
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk);
    infos.forEach((a, j) => out.set(chunk[j].toBase58(), a ? decodeCoreAsset(a.data) : null));
  }
  return out;
}

export const sol = (lamports) => {
  const n = Number(lamports) / LAMPORTS_PER_SOL;
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
};
export const toLamports = (s) => {
  const t = String(s).trim();
  if (!/^\d+(\.\d{1,9})?$/.test(t)) throw new Error('enter a number like 0.5');
  const [a, b = ''] = t.split('.');
  return BigInt(a) * 1_000_000_000n + BigInt((b + '000000000').slice(0, 9));
};
export const short = (k) => { const s = k.toBase58 ? k.toBase58() : String(k); return s.slice(0, 4) + '…' + s.slice(-4); };
const CQ = IS_MAINNET ? '' : `?cluster=${CLUSTER}`;
export const explorerTx = (sig) => `https://explorer.solana.com/tx/${sig}${CQ}`;
export const TOKEN_MINT = CFG.token || '';
// flywheel page: { quackers: collection, split, treasury, buyback, marketing } (addresses; any may be missing)
export const FLY = CFG.flywheel || {};
// QUMINT token supply now (whole tokens, number) or null if unreadable; supply at launch is 1,000,000,000.
export const TOKEN_START_SUPPLY = 1_000_000_000;
export async function fetchTokenSupply() {
  if (!TOKEN_MINT) return null;
  try { const r = await conn.getTokenSupply(new PublicKey(TOKEN_MINT)); return Number(r.value.uiAmountString); } catch { return null; }
}
// SOL balances (lamports, as numbers) for a list of base58 addresses; missing accounts read as 0.
export async function fetchBalances(addrs) {
  const keys = addrs.map((x) => new PublicKey(x));
  const infos = keys.length ? await conn.getMultipleAccountsInfo(keys) : [];
  return infos.map((i) => (i ? i.lamports : 0));
}
// The program's upgrade authority (who can change the program), read from its programdata account.
export async function fetchUpgradeAuthority() {
  const pd = PublicKey.findProgramAddressSync([PROGRAM_ID.toBytes()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
  const a = await conn.getAccountInfo(pd, { dataSlice: { offset: 0, length: 45 } });
  if (!a || a.data.length < 45) return undefined;
  return a.data[12] === 1 ? new PublicKey(a.data.slice(13, 45)) : null; // null = immutable
}
export const explorerAddr = (a) => `https://explorer.solana.com/address/${a}${CQ}`;

export { Transaction, TransactionInstruction, Keypair, PublicKey, ComputeBudgetProgram, SystemProgram };

// A plain SOL payment below the rent minimum into a wallet with 0 lamports fails the whole
// transaction ("insufficient funds for rent"). Check before sending. The minimum comes from the
// chain (rent changes over time), never a hardcoded number.
// payees: [[PublicKey, lamports, label], ...]. Returns null if fine, else a message.
export async function emptyPayeeProblem(payees) {
  const list = payees.filter(([k, amt]) => k && amt > 0);
  if (!list.length) return null;
  // a failed lookup only skips this friendly check: the chain still refuses such a payment safely
  let min, accs;
  try { min = await conn.getMinimumBalanceForRentExemption(0); accs = await conn.getMultipleAccountsInfo(list.map(([k]) => k)); } catch { return null; }
  if (!Number.isFinite(min) || !accs) return null;
  // the same wallet can appear twice (creator == seller): add up what it receives
  const got = new Map();
  list.forEach(([k, amt], i) => { const id = k.toBase58(); const e = got.get(id) || { amt: 0, label: list[i][2], acc: accs[i] }; e.amt += Number(amt); got.set(id, e); });
  for (const [id, e] of got) {
    const empty = !e.acc || e.acc.lamports === 0;
    if (empty && e.amt < min) return `this can't go through right now: the ${e.label} wallet (${id.slice(0, 4)}…${id.slice(-4)}) is empty, and solana won't pay ${(e.amt / 1e9).toFixed(6).replace(/0+$/, '')} SOL into an empty wallet (the minimum is ${(min / 1e9).toFixed(6).replace(/0+$/, '')} SOL). that wallet needs to hold a little SOL first. nothing was charged.`;
  }
  return null;
}
