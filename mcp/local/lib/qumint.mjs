// Qumint program glue for the local signer: PDAs, instruction builders, account decoders, reads.
// Mirrors the site's src/chain.js (the tested mainnet client) byte for byte.
import { key, addr, b58enc, meta, findProgramAddress, SYSTEM, eq } from './sol.mjs';

export const MPL_CORE = key('CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d');
export const MAINNET_PROGRAM = 'A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ';
export const QUMINT_MINT = '6FZFK8MSmgfdrAjt7EhTVAZ5AKaeetbheQ6LyBHBHNSM';
export const QUMINT_DECIMALS = 6;
export const ALIASES = { quackers: 'A6WrUf3uBVtE2pPL6nVtxGZMDCLYrUctFed6D9WZqnYz' };
export const HIDE_CREATORS = new Set(['2pB3srkHC7nXSuGR63geu8a3wBw65d8p9QygL4jbATnp']); // the smoke-test key
export const SEAL_LEN = 41;
export const SIG_LEN = 849;
const enc = new TextEncoder();

const DISC = {
  create_launch: [239, 223, 255, 134, 39, 121, 127, 62],
  mint_sealed: [206, 111, 1, 248, 5, 122, 55, 113],
  stage_intent: [204, 156, 103, 37, 233, 249, 58, 84],
  execute_intent: [53, 130, 47, 154, 227, 220, 122, 212],
  buy: [102, 6, 61, 18, 1, 218, 235, 234],
  close_intent: [112, 245, 154, 249, 57, 126, 54, 122],
  set_mint_rules: [151, 143, 25, 78, 253, 52, 92, 193],
};
const ACC = {
  Platform: [77, 92, 204, 58, 187, 98, 91, 12],
  Launch: [144, 51, 51, 163, 206, 85, 213, 38],
  SealState: [144, 101, 95, 167, 77, 138, 43, 57],
  Intent: [247, 162, 35, 165, 254, 111, 129, 109],
  Vault: null, // matched by size + the verify Worker's discriminator below
};
const VAULT_DISC_B58 = 'cJJWPqNMczr';
const VAULT_SIZE = 226;

// ---- byte writer / reader ----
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
  constructor(d, p = 0) { this.d = d; this.p = p; this.v = new DataView(d.buffer, d.byteOffset, d.byteLength); }
  bytes(n) { if (this.p + n > this.d.length) throw new Error('short'); const s = this.d.slice(this.p, this.p + n); this.p += n; return s; }
  key() { return this.bytes(32); }
  u8() { if (this.p >= this.d.length) throw new Error('short'); return this.d[this.p++]; }
  u16() { const x = this.v.getUint16(this.p, true); this.p += 2; return x; }
  u32() { const x = this.v.getUint32(this.p, true); this.p += 4; return x; }
  u64() { const x = this.v.getBigUint64(this.p, true); this.p += 8; return x; }
  i64() { const x = this.v.getBigInt64(this.p, true); this.p += 8; return x; }
  u128() { const lo = this.u64(); const hi = this.u64(); return (hi << 64n) | lo; }
  str() { const n = this.u32(); if (n > 1000) throw new Error('short'); return new TextDecoder().decode(this.bytes(n)); }
}
const hasDisc = (d, name) => d && d.length >= 8 && ACC[name].every((x, i) => d[i] === x);
const discB58 = (name) => b58enc(Uint8Array.from(ACC[name]));

// The program id is set once (mainnet by default; devnet tests pass their own).
export class Qumint {
  constructor(rpc, programId = MAINNET_PROGRAM) { this.rpc = rpc; this.pid = key(programId); }
  pda(...seeds) { return findProgramAddress(seeds, this.pid)[0]; }
  platformPda() { return this.pda(enc.encode('platform')); }
  authorityPda() { return this.pda(enc.encode('authority')); }
  launchPda(collection) { return this.pda(enc.encode('launch'), key(collection)); }
  sealPda(asset) { return this.pda(enc.encode('seal'), key(asset)); }
  intentPda(seal, payer) { return this.pda(enc.encode('intent'), key(seal), key(payer)); }
  walletMintsPda(launchAddr, wallet) { return this.pda(enc.encode('wallet'), key(launchAddr), key(wallet)); }

  ix(name, keys, w = new W()) { return { programId: this.pid, keys, data: Uint8Array.from([...DISC[name], ...w.out()]) }; }

  // ---- instructions (same accounts and data as the site) ----
  ixCreateLaunch(creator, collection, { name, uri, priceLamports, maxSupply, royaltyBps, holderShareBps = 0 }) {
    return this.ix('create_launch', [
      meta(creator, true, true), meta(this.platformPda(), false, false), meta(collection, true, true),
      meta(this.launchPda(collection), false, true), meta(this.authorityPda(), false, false),
      meta(MPL_CORE, false, false), meta(SYSTEM, false, false),
    ], new W().str(name).str(uri).u64(priceLamports).u32(maxSupply).u16(royaltyBps).u16(holderShareBps));
  }
  ixSetMintRules(creator, launchAddr, startTs, maxPerWallet) {
    return this.ix('set_mint_rules', [meta(creator, true, false), meta(launchAddr, false, true)], new W().u64(BigInt(startTs)).u16(maxPerWallet));
  }
  ixMintSealed(minter, launch, asset, platform, initialSeal) {
    const la = this.launchPda(launch.collection);
    return this.ix('mint_sealed', [
      meta(minter, true, true), meta(this.platformPda(), false, false), meta(la, false, true),
      meta(launch.collection, false, true), meta(asset, true, true), meta(this.sealPda(asset), false, true),
      meta(this.authorityPda(), false, false), meta(launch.creator, false, true), meta(platform.buyback, false, true),
      meta(platform.treasury, false, true), meta(this.walletMintsPda(la, minter), false, true),
      meta(MPL_CORE, false, false), meta(SYSTEM, false, false),
    ], new W().bytes(initialSeal));
  }
  // action: {kind:'transfer', newOwner, nextSeal} | {kind:'list', priceLamports, fallbackSeal}
  ixStage(payer, asset, nonce, action, signature) {
    const w = new W().u64(nonce);
    if (action.kind === 'transfer') w.u8(0).bytes(key(action.newOwner)).bytes(action.nextSeal);
    else w.u8(1).u64(action.priceLamports).bytes(action.fallbackSeal);
    w.vec(signature);
    const seal = this.sealPda(asset);
    return this.ix('stage_intent', [
      meta(payer, true, true), meta(seal, false, false), meta(this.intentPda(seal, payer), false, true), meta(SYSTEM, false, false),
    ], w);
  }
  // owner = the asset's current owner (collects the NFT's holder rewards on a transfer)
  ixExecute(executor, intentPayer, sealState, newOwner, owner) {
    const seal = this.sealPda(sealState.asset);
    return this.ix('execute_intent', [
      meta(executor, true, true), meta(this.platformPda(), false, false), meta(this.intentPda(seal, intentPayer), false, true),
      meta(intentPayer, false, true), meta(seal, false, true), meta(sealState.asset, false, true),
      meta(sealState.collection, false, true), meta(newOwner, false, false),
      meta(this.launchPda(sealState.collection), false, true), meta(owner, false, true), meta(this.authorityPda(), false, false),
      meta(MPL_CORE, false, false), meta(SYSTEM, false, false),
    ]);
  }
  ixBuy(buyer, sealState, launch, platform, maxPrice, buyerSeal) {
    return this.ix('buy', [
      meta(buyer, true, true), meta(this.platformPda(), false, false), meta(this.launchPda(sealState.collection), false, true),
      meta(this.sealPda(sealState.asset), false, true), meta(sealState.asset, false, true), meta(sealState.collection, false, true),
      meta(sealState.seller, false, true), meta(launch.creator, false, true), meta(platform.buyback, false, true),
      meta(platform.treasury, false, true), meta(this.authorityPda(), false, false), meta(MPL_CORE, false, false), meta(SYSTEM, false, false),
    ], new W().u64(sealState.nonce).u64(maxPrice).bytes(buyerSeal));
  }
  ixCloseIntent(closer, intentAddr, intentPayer, seal) {
    return this.ix('close_intent', [meta(closer, true, false), meta(intentAddr, false, true), meta(intentPayer, false, true), meta(seal, false, false)]);
  }

  // ---- decoders ----
  static decodePlatform(d) {
    if (!hasDisc(d, 'Platform')) return null;
    const r = new R(d, 8);
    const admin = r.key(), buyback = r.key(), feeBps = r.u16(); r.u8(); r.u8();
    return { admin, buyback, feeBps, treasury: r.key(), treasuryShareBps: r.u16(), saleFeeBps: r.u16(), minTradeFeeBps: r.u16() };
  }
  static decodeLaunch(d, address) {
    if (!hasDisc(d, 'Launch')) return null;
    const r = new R(d, 8);
    const o = { address, creator: r.key(), collection: r.key(), priceLamports: r.u64(), maxSupply: r.u32(), minted: r.u32(), royaltyBps: r.u16(), name: r.str(), uri: r.str() };
    try { o.bump = r.u8(); o.holderShareBps = r.u16(); o.rewardPerNft = r.u128(); o.startTs = Number(r.i64()); o.maxPerWallet = r.u16(); } catch { /* older layout */ }
    return o;
  }
  static decodeSeal(d, address) {
    if (!hasDisc(d, 'SealState')) return null;
    const r = new R(d, 8);
    return { address, asset: r.key(), collection: r.key(), currentSeal: r.bytes(SEAL_LEN), nonce: r.u64(), listed: r.u8() === 1, priceLamports: r.u64(), seller: r.key() };
  }
  static decodeIntent(d, address) {
    if (!hasDisc(d, 'Intent')) return null;
    const r = new R(d, 8);
    const o = { address, payer: r.key(), seal: r.key(), nonce: r.u64() };
    try {
      const tag = r.u8();
      if (tag === 0) o.action = { kind: 'transfer', newOwner: r.key(), nextSeal: r.bytes(SEAL_LEN) };
      else if (tag === 1) o.action = { kind: 'list', priceLamports: r.u64(), fallbackSeal: r.bytes(SEAL_LEN) };
    } catch { /* unreadable action: callers must refuse to sign again */ }
    return o;
  }
  // Metaplex Core AssetV1: key u8 | owner 32 | update authority (u8 tag [+32]) | name | uri
  static decodeCore(d) {
    if (!d || d.length < 34 || d[0] !== 1) return null;
    const r = new R(d, 1);
    const owner = r.key(); if (r.u8() !== 0) r.key();
    let name = '', uri = ''; try { name = r.str(); uri = r.str(); } catch { /* plugins */ }
    return { owner, name, uri };
  }
  // Vault (226 B): disc 8 | id 32 | opener 32 | owner 32 | mint 32 | seal 41 | nonce u64 | settled u64 | pending u64 | pending_since i64 | lock_until i64 | opened i64 | bump
  static decodeVault(d, address) {
    if (!d || d.length < VAULT_SIZE) return null;
    const r = new R(d, 8); const id = r.key(); const opener = r.key(); const owner = r.key(); const mint = r.key(); r.bytes(SEAL_LEN);
    const nonce = Number(r.u64()); const settled = r.u64(); const pending = r.u64(); const pendingSince = Number(r.i64()); const lockUntil = Number(r.i64());
    return { address, id, opener, owner, mint, nonce, settled, pending, pendingSince, lockUntil };
  }

  // ---- reads ----
  async platform() { const a = await this.rpc.account(this.platformPda()); return a && eq(a.owner, this.pid) ? Qumint.decodePlatform(a.data) : null; }
  async launch(collection) {
    const la = this.launchPda(collection);
    const a = await this.rpc.account(la);
    return a && eq(a.owner, this.pid) ? Qumint.decodeLaunch(a.data, la) : null;
  }
  async launches({ includeHidden = false } = {}) {
    const res = await this.rpc.programAccounts(this.pid, [{ memcmp: { offset: 0, bytes: discB58('Launch') } }]);
    return res.map((x) => Qumint.decodeLaunch(x.data, x.pubkey)).filter((L) => L && (includeHidden || !HIDE_CREATORS.has(addr(L.creator))));
  }
  async seal(asset) {
    const sp = this.sealPda(asset);
    const a = await this.rpc.account(sp);
    return a && eq(a.owner, this.pid) ? Qumint.decodeSeal(a.data, sp) : null;
  }
  async seals(filters = []) {
    const res = await this.rpc.programAccounts(this.pid, [{ memcmp: { offset: 0, bytes: discB58('SealState') } }, ...filters]);
    return res.map((x) => Qumint.decodeSeal(x.data, x.pubkey)).filter(Boolean);
  }
  sealsOf(collection) { return this.seals([{ memcmp: { offset: 40, bytes: addr(collection) } }]); }
  listed() { return this.seals([{ memcmp: { offset: 8 + 32 + 32 + SEAL_LEN + 8, bytes: b58enc(Uint8Array.of(1)) } }]); }
  async core(asset) { const a = await this.rpc.account(asset); return a && eq(a.owner, MPL_CORE) ? Qumint.decodeCore(a.data) : null; }
  async cores(assets) { return (await this.rpc.accounts(assets)).map((a) => (a && eq(a.owner, MPL_CORE) ? Qumint.decodeCore(a.data) : null)); }
  async walletMints(launchAddr, wallet) {
    const a = await this.rpc.account(this.walletMintsPda(launchAddr, wallet));
    return a && a.data.length >= 4 ? new DataView(a.data.buffer, a.data.byteOffset).getUint32(0, true) : 0;
  }
  async intentsOfSeal(sealAddr) {
    const res = await this.rpc.programAccounts(this.pid, [{ memcmp: { offset: 0, bytes: discB58('Intent') } }, { memcmp: { offset: 40, bytes: addr(sealAddr) } }]);
    return res.map((x) => Qumint.decodeIntent(x.data, x.pubkey)).filter(Boolean);
  }
  // The action the CURRENT seal already signed and posted, if any (whoever paid). A seal signs once,
  // so this is the only thing it may still do. An unreadable one blocks signing anything else.
  async liveIntent(sealAddr, nonce) {
    const at = (await this.intentsOfSeal(sealAddr)).filter((it) => it.nonce === BigInt(nonce));
    const ok = at.find((it) => it.action);
    if (ok) return ok;
    if (at.length) throw new Error('this NFT\'s seal already signed an action that cannot be read here. do not sign again; ask for help.');
    return null;
  }
  async vaultsOf(owner) {
    const res = await this.rpc.programAccounts(this.pid, [{ dataSize: VAULT_SIZE }, { memcmp: { offset: 0, bytes: VAULT_DISC_B58 } }, { memcmp: { offset: 72, bytes: addr(owner) } }]);
    return res.map((x) => Qumint.decodeVault(x.data, x.pubkey)).filter((v) => v && addr(v.mint) === QUMINT_MINT);
  }
  // Sealed NFTs a wallet owns: SealState accounts whose Core asset names the wallet.
  // (One scan of all seals; fine at today's size. Use the hosted MCP or an indexer at scale.)
  async nftsOf(wallet, collection = null) {
    const seals = collection ? await this.sealsOf(collection) : await this.seals();
    const cores = await this.cores(seals.map((s) => s.asset));
    const w = addr(wallet);
    return seals.map((s, i) => ({ s, c: cores[i] })).filter((x) => x.c && addr(x.c.owner) === w);
  }
  // Every account a payment goes to must hold rent or receive at least the rent minimum.
  async emptyPayeeProblem(payees) {
    const list = payees.filter(([k, amt]) => k && amt > 0n);
    if (!list.length) return null;
    let min, accs;
    try { min = await this.rpc.rentMin(0); accs = await this.rpc.accounts(list.map(([k]) => k)); } catch { return null; }
    const got = new Map();
    list.forEach(([k, amt, label], i) => { const id = addr(k); const e = got.get(id) || { amt: 0n, label, acc: accs[i] }; e.amt += amt; got.set(id, e); });
    for (const [id, e] of got) {
      if ((!e.acc || e.acc.lamports === 0n) && e.amt < min) return `the ${e.label} wallet (${id}) is empty and Solana won't pay ${sol(e.amt)} SOL into an empty wallet (minimum ${sol(min)} SOL). nothing was sent.`;
    }
    return null;
  }
}

export const sol = (lamports) => {
  const n = BigInt(lamports); const s = (n < 0n ? -n : n).toString().padStart(10, '0');
  const whole = s.slice(0, -9), frac = s.slice(-9).replace(/0+$/, '');
  return (n < 0n ? '-' : '') + whole + (frac ? '.' + frac : '');
};
export function toLamports(x) {
  const t = String(x).trim();
  if (!/^\d+(\.\d{1,9})?$/.test(t)) throw new Error(`not a SOL amount: ${t} (use a number like 0.05)`);
  const [a, b = ''] = t.split('.');
  return BigInt(a) * 1_000_000_000n + BigInt((b + '000000000').slice(0, 9));
}
export const qumintUi = (raw) => {
  const s = BigInt(raw).toString().padStart(QUMINT_DECIMALS + 1, '0');
  const whole = s.slice(0, -QUMINT_DECIMALS), frac = s.slice(-QUMINT_DECIMALS).replace(/0+$/, '');
  return frac ? whole + '.' + frac : whole;
};
export function resolveCollection(c) {
  const k = String(c || '').trim();
  if (ALIASES[k.toLowerCase()]) return ALIASES[k.toLowerCase()];
  return addr(key(k));
}
// Receive code from the site: "<wallet>:<seal base58>" (seal = the receiver's next seal key).
export function parseReceiveCode(s) {
  const t = String(s || '').trim().replace(/\s+/g, '');
  const [w, c] = t.split(':');
  const wallet = key(w);
  let seal; try { seal = (c && b58decSafe(c)) || null; } catch { seal = null; }
  if (!seal || seal.length !== SEAL_LEN) throw new Error('that receive code is cut off or wrong. it looks like <wallet>:<code>; ask the receiver to copy it again.');
  return { wallet, seal };
}
import { b58dec } from './sol.mjs';
const b58decSafe = (s) => b58dec(s);
export const receiveCode = (wallet, seal) => `${addr(wallet)}:${b58enc(seal)}`;
