// QUMINT on-chain features for the site: Seal Vaults, the fee waiver, QUMINT rewards.
// Everything here is switched off unless config has `tokenFeatures: true` AND `token` (the mint),
// so it can ship in the bundle before the program upgrade that adds these instructions.
import { C, V, Wl, bs58lib } from './lib.js';

const { PublicKey, Transaction } = C;
const enc = new TextEncoder();
const CFG = globalThis.QUMINT_CONFIG || {};
export const ON = !!(CFG.tokenFeatures && C.TOKEN_MINT);
export const MINT = ON ? new PublicKey(C.TOKEN_MINT) : null;
export const DECIMALS = 6;
const WAIT = Number(CFG.waiverDelaySecs || 86_400); // the program's WAIVER_DELAY_SECS
const DAY = 86_400;

const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYSTEM = new PublicKey('11111111111111111111111111111111');

const DISC = {
  vault_open: [88, 119, 117, 99, 145, 1, 225, 154],
  vault_deposit: [231, 150, 41, 113, 180, 104, 162, 120],
  vault_stage: [153, 174, 5, 162, 13, 192, 167, 214],
  vault_execute: [178, 197, 13, 168, 151, 20, 174, 40],
  vault_close_intent: [149, 200, 140, 246, 210, 30, 55, 89],
  token_rewards_claim: [176, 25, 75, 220, 247, 128, 250, 127],
};
const ACC = {
  TokenConfig: [92, 73, 255, 43, 107, 51, 117, 101],
  Vault: [211, 8, 232, 43, 2, 152, 117, 119],
  VaultIntent: [48, 74, 15, 151, 177, 121, 113, 135],
  TokenRewards: [47, 215, 64, 46, 53, 173, 19, 12],
  TokenClaim: [82, 62, 210, 197, 254, 152, 116, 18],
};
const hasDisc = (d, k) => d && d.length >= 8 && ACC[k].every((x, i) => d[i] === x);

// ---- addresses ----
const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, C.PROGRAM_ID)[0];
export const configPda = () => pda(enc.encode('token'));
// ["vault", opener, id]: the opening wallet is part of the address, so nobody can take a vault id first
export const vaultPda = (opener, id) => pda(enc.encode('vault'), opener.toBytes(), id);
const VAULT_SIZE = 226; // 8 disc + id 32 + opener 32 + owner 32 + mint 32 + seal 41 + 6 x 8 + bump
export const vintentPda = (vault, payer) => pda(enc.encode('vintent'), vault.toBytes(), payer.toBytes());
export const rewardsPda = (launchAddr) => pda(enc.encode('trewards'), launchAddr.toBytes());
export const claimPda = (sealAddr) => pda(enc.encode('tclaim'), sealAddr.toBytes());
export const ata = (owner, mint = MINT) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_PROGRAM.toBytes(), mint.toBytes()], ATA_PROGRAM)[0];

// ---- bytes ----
const u64le = (n) => { const a = new Uint8Array(8); new DataView(a.buffer).setBigUint64(0, BigInt(n), true); return a; };
const i64le = (n) => { const a = new Uint8Array(8); new DataView(a.buffer).setBigInt64(0, BigInt(n), true); return a; };
const u32le = (n) => { const a = new Uint8Array(4); new DataView(a.buffer).setUint32(0, n, true); return a; };
const cat = (...xs) => { const o = new Uint8Array(xs.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of xs) { o.set(x, p); p += x.length; } return o; };
const dv = (d) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const m = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });
const ix = (name, keys, data = new Uint8Array()) =>
  new C.TransactionInstruction({ programId: C.PROGRAM_ID, keys, data: cat(Uint8Array.from(DISC[name]), data) });

// ---- accounts ----
export function decodeConfig(d) {
  if (!hasDisc(d, 'TokenConfig')) return null;
  const v = dv(d);
  const tier = (o) => ({ minAmount: v.getBigUint64(o, true), feeBps: v.getUint16(o + 8, true) });
  return { mint: new PublicKey(d.slice(8, 40)), tiers: [tier(40), tier(50)].filter((t) => t.minAmount > 0n) };
}
export function decodeVault(d, address) {
  if (!hasDisc(d, 'Vault') || d.length < VAULT_SIZE) return null;
  const v = dv(d);
  return {
    address, id: d.slice(8, 40), opener: new PublicKey(d.slice(40, 72)), owner: new PublicKey(d.slice(72, 104)), mint: new PublicKey(d.slice(104, 136)),
    currentSeal: d.slice(136, 177), nonce: v.getBigUint64(177, true), settled: v.getBigUint64(185, true),
    pending: v.getBigUint64(193, true), pendingSince: Number(v.getBigInt64(201, true)), lockUntil: Number(v.getBigInt64(209, true)),
    openedTs: Number(v.getBigInt64(217, true)),
  };
}
export function decodeVaultIntent(d, address) {
  if (!hasDisc(d, 'VaultIntent')) return null;
  const v = dv(d);
  const o = { address, payer: new PublicKey(d.slice(8, 40)), vault: new PublicKey(d.slice(40, 72)), nonce: v.getBigUint64(72, true) };
  const tag = d[80];
  o.action = tag === 0
    ? { kind: 'withdraw', amount: v.getBigUint64(81, true), recipient: new PublicKey(d.slice(89, 121)), nextSeal: d.slice(121, 162) }
    : { kind: 'lock', lockUntil: Number(v.getBigInt64(81, true)), nextSeal: d.slice(89, 130) };
  return o;
}
export function decodeRewards(d) {
  if (!hasDisc(d, 'TokenRewards')) return null;
  const v = dv(d);
  const lo = v.getBigUint64(72, true), hi = v.getBigUint64(80, true);
  return { launch: new PublicKey(d.slice(8, 40)), mint: new PublicKey(d.slice(40, 72)), perNft: (hi << 64n) | lo, totalIn: v.getBigUint64(88, true) };
}
export function decodeClaim(d) {
  if (!hasDisc(d, 'TokenClaim')) return null;
  const v = dv(d);
  return { debt: (v.getBigUint64(16, true) << 64n) | v.getBigUint64(8, true) };
}

export const counted = (x, now) => (now >= x.pendingSince + WAIT ? x.settled + x.pending : x.settled);
export const total = (x) => x.settled + x.pending;
export const feeFor = (base, amount, tiers) => tiers.reduce((f, t) => (amount >= t.minAmount ? Math.min(f, t.feeBps) : f), base);
// Lock time left -> mint-spot weight (same table as tools/vault-snapshot.mjs).
const WEIGHTS = [[365, 4], [180, 2.5], [90, 1.75], [30, 1.25], [0, 1]];
export const weightOf = (lockUntil, now) => { const left = Math.max(0, lockUntil - now); for (const [d, w] of WEIGHTS) if (left >= d * DAY - 3_600) return w; return 1; };
export const fmt = (raw) => {
  const n = BigInt(raw); const whole = n / 10n ** BigInt(DECIMALS); const frac = n % 10n ** BigInt(DECIMALS);
  const f = frac ? '.' + frac.toString().padStart(DECIMALS, '0').replace(/0+$/, '').slice(0, 2) : '';
  return whole.toLocaleString('en-US') + f;
};
export const parseAmount = (s) => {
  const t = String(s).trim().replace(/,/g, ''); if (!/^\d+(\.\d+)?$/.test(t)) throw new Error('enter an amount like 250000 or 1.5');
  const [w, f = ''] = t.split('.'); if (f.length > DECIMALS) throw new Error(`at most ${DECIMALS} decimals`);
  return BigInt(w) * 10n ** BigInt(DECIMALS) + BigInt((f + '0'.repeat(DECIMALS)).slice(0, DECIMALS));
};

export async function fetchConfig() {
  const a = await C.conn.getAccountInfo(configPda());
  return a ? decodeConfig(a.data) : null;
}
export async function fetchVault(addr) {
  const a = await C.conn.getAccountInfo(addr);
  return a ? decodeVault(a.data, addr) : null;
}
export async function fetchVaultsOwnedBy(owner) {
  const r = await C.conn.getProgramAccounts(C.PROGRAM_ID, { filters: [{ dataSize: VAULT_SIZE }, { memcmp: { offset: 72, bytes: owner.toBase58() } }] });
  return r.map(({ pubkey, account }) => decodeVault(account.data, pubkey)).filter(Boolean);
}
export async function tokenBalance(owner) {
  try { const r = await C.conn.getTokenAccountBalance(ata(owner)); return BigInt(r.value.amount); } catch { return 0n; }
}

// The seed's vaults: ids k = 0, 1, 2... derived from the words; stops at the first id never opened.
// The address also holds the wallet that opened it, so look each id up by its bytes (any opener).
// A vault found under an id but sealed with someone else's key is not ours: skip it.
export async function seedVaults(max = 20) {
  if (!V.isUnlocked()) return { vaults: [], nextK: 0, nextId: null, nextAddr: null };
  await V.sealReady();
  const me = Wl.pubkey();
  const out = [];
  for (let k = 0; k < max; k++) {
    const id = V.seal.vault_id(V.unlockedWords(), BigInt(k));
    const r = await C.conn.getProgramAccounts(C.PROGRAM_ID, { filters: [{ dataSize: VAULT_SIZE }, { memcmp: { offset: 8, bytes: bs58lib.encode(id) } }] });
    let found = null;
    for (const { pubkey, account } of r) {
      const v = decodeVault(account.data, pubkey); if (!v) continue;
      // Ours only if the seal it carries NOW is the one our words make for this address and nonce.
      // (An id is public once used: anyone can open a look-alike vault with the same id, move it
      // to nonce 1 and name our wallet as its owner. Its seal would still be theirs.)
      if (await sealedByUs(v)) { found = v; break; }
    }
    if (!found) return { vaults: out, nextK: k, nextId: id, nextAddr: me ? vaultPda(me, id) : null };
    out.push({ ...found, k });
  }
  return { vaults: out, nextK: max, nextId: null, nextAddr: null };
}
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// True only when the unlocked seed holds this vault's current seal. Never deposit into a vault that fails this.
export async function sealedByUs(v) {
  if (!V.isUnlocked()) return false;
  try { return eq(v.currentSeal, await vaultSeal(v.address, v.nonce)); } catch { return false; }
}

// ---- fee waiver: remaining accounts [TokenConfig, Vault] for mint / buy ----
// The vault that lowers `wallet`'s fee the most right now, or null.
// waiverInfo: { accounts, feeBps } (feeBps = the fee this wallet's best vault gives, baseBps if none).
export async function waiverInfo(wallet, baseBps) {
  const none = { accounts: [], feeBps: baseBps };
  if (!ON || !wallet) return none;
  try {
    const cfg = await fetchConfig(); if (!cfg || !cfg.tiers.length) return none;
    const now = Math.floor(Date.now() / 1000);
    const vs = (await fetchVaultsOwnedBy(wallet)).filter((v) => v.mint.equals(cfg.mint));
    let best = null, bestFee = baseBps;
    for (const v of vs) { const f = feeFor(baseBps, counted(v, now), cfg.tiers); if (f < bestFee) { best = v; bestFee = f; } }
    return best ? { accounts: [m(configPda(), false, false), m(best.address, false, false)], feeBps: bestFee } : none;
  } catch { return none; }
}
export async function waiverAccounts(wallet, baseBps) { return (await waiverInfo(wallet, baseBps)).accounts; }
// What a minter pays for one mint (program P4): the creator always gets price - base fee,
// the fee wallets get price * feeBps, so a vault's discount comes off the minter's total.
export function mintCost(price, baseBps, feeBps) {
  const p = BigInt(price);
  return p - (p * BigInt(baseBps)) / 10000n + (p * BigInt(feeBps)) / 10000n;
}
export const withAccounts = (i, extra) => { if (extra.length) i.keys.push(...extra); return i; };

// ---- instructions ----
export function ixVaultOpen(owner, id, initialSeal) {
  const vault = vaultPda(owner, id);
  return ix('vault_open', [
    m(owner, true, true), m(configPda(), false, false), m(MINT, false, false), m(vault, false, true),
    m(ata(vault), false, true), m(TOKEN_PROGRAM, false, false), m(ATA_PROGRAM, false, false), m(SYSTEM, false, false),
  ], cat(id, initialSeal));
}
export function ixVaultDeposit(owner, vault, amount) {
  return ix('vault_deposit', [
    m(owner, true, false), m(vault, false, true), m(MINT, false, false), m(ata(owner), false, true),
    m(ata(vault), false, true), m(TOKEN_PROGRAM, false, false),
  ], u64le(amount));
}
// action: {kind:'withdraw', amount, recipient, nextSeal} | {kind:'lock', lockUntil, nextSeal}
const actionBytes = (a) => a.kind === 'withdraw'
  ? cat(Uint8Array.of(0), u64le(a.amount), a.recipient.toBytes(), a.nextSeal)
  : cat(Uint8Array.of(1), i64le(a.lockUntil), a.nextSeal);
export function ixVaultStage(payer, vault, nonce, action, signature) {
  return ix('vault_stage', [
    m(payer, true, true), m(vault, false, false), m(vintentPda(vault, payer), false, true), m(SYSTEM, false, false),
  ], cat(u64le(nonce), actionBytes(action), u32le(signature.length), signature));
}
export function ixVaultExecute(executor, intentPayer, vault, recipient) {
  return ix('vault_execute', [
    m(executor, true, true), m(vintentPda(vault, intentPayer), false, true), m(intentPayer, false, true), m(vault, false, true),
    m(MINT, false, false), m(ata(vault), false, true), m(recipient, false, false), m(ata(recipient), false, true),
    m(TOKEN_PROGRAM, false, false), m(ATA_PROGRAM, false, false), m(SYSTEM, false, false),
  ]);
}
export function ixVaultCloseIntent(closer, intentPayer, vault) {
  return ix('vault_close_intent', [m(closer, true, false), m(vintentPda(vault, intentPayer), false, true), m(intentPayer, false, true), m(vault, false, false)]);
}
export function ixRewardsClaim(payer, sealState, owner) {
  const seal = C.sealPda(sealState.asset);
  const launch = C.launchPda(sealState.collection);
  const rw = rewardsPda(launch);
  return ix('token_rewards_claim', [
    m(payer, true, true), m(seal, false, false), m(sealState.asset, false, false), m(launch, false, false),
    m(rw, false, false), m(MINT, false, false), m(ata(rw), false, true), m(claimPda(seal), false, true),
    m(owner, false, false), m(ata(owner), false, true), m(TOKEN_PROGRAM, false, false), m(ATA_PROGRAM, false, false), m(SYSTEM, false, false),
  ]);
}

// ---- seal signing for vaults (same one-seal-one-message guard as NFTs) ----
const SPENT = 'qumint.spent.v1';
const hex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join('');
export async function vaultSeal(vault, nonce) {
  await V.sealReady();
  return V.seal.seal_key(V.unlockedWords(), vault.toBytes(), BigInt(nonce));
}
export async function signVault(vault, nonce, action) {
  await V.sealReady();
  const w = V.unlockedWords(); if (!w) throw new Error('unlock your seed first');
  const tag = action.kind === 'withdraw' ? 1 : 2;
  const amount = action.kind === 'withdraw' ? BigInt(action.amount) : BigInt(action.lockUntil);
  const rcpt = action.kind === 'withdraw' ? action.recipient.toBytes() : new Uint8Array(32);
  const digest = hex(V.seal.vault_message_digest(C.PROGRAM_ID.toBytes(), vault.toBytes(), BigInt(nonce), tag, amount, rcpt, action.nextSeal));
  const id = `${vault.toBase58()}:${nonce}`;
  const book = JSON.parse(localStorage.getItem(SPENT) || '{}');
  if (book[id] && book[id] !== digest) throw new Error(`seal #${nonce} of this vault already signed a different action. it will not sign again: finish that one.`);
  book[id] = digest; // record BEFORE releasing the signature
  localStorage.setItem(SPENT, JSON.stringify(book));
  return V.seal.sign_vault(w, C.PROGRAM_ID.toBytes(), vault.toBytes(), BigInt(nonce), tag, amount, rcpt, action.nextSeal);
}

// The program never refuses a signed vault action (it rotates the seal instead), so check here
// BEFORE signing, or the seal is spent for nothing.
export function precheck(v, action, now = Math.floor(Date.now() / 1000)) {
  if (action.kind === 'withdraw' && v.address && action.recipient.equals(v.address)) throw new Error('a vault can\'t pay itself. withdraw to a wallet.');
  if (action.kind === 'withdraw' && action.amount > 0n) {
    if (now < v.lockUntil) throw new Error(`this vault is locked until ${new Date(v.lockUntil * 1000).toLocaleString()}.`);
    if (action.amount > total(v)) throw new Error(`the vault holds ${fmt(total(v))} QUMINT.`);
  }
  if (action.kind === 'lock') {
    if (action.lockUntil < v.lockUntil) throw new Error('a lock can only be extended.');
    if (action.lockUntil > now + 365 * DAY - 120) throw new Error('a lock can be at most a year ahead.');
  }
}

// Can this wallet receive QUMINT right now? Its token account (if it exists yet) must be its own
// and not frozen. Otherwise the program refuses the withdrawal (reason 4) and the seal moves on.
export async function recipientPayable(recipient) {
  const a = await C.conn.getAccountInfo(ata(recipient));
  if (!a) return true; // created when the tokens are paid
  if (!a.owner.equals(TOKEN_PROGRAM) || a.data.length < 109) return false;
  return new PublicKey(a.data.slice(32, 64)).equals(recipient) && a.data[108] !== 2;
}
// What happened to a signed action once applied: the program refuses (and still rotates the seal)
// instead of failing, so read the vault back to tell the user.
// 1 too much, 2 locked, 3 lock not allowed, 4 recipient can't be paid.
export const REFUSED = {
  1: 'the vault refused it: that is more than it holds. nothing moved; the seal moved on.',
  2: 'the vault refused it: it is locked. nothing moved; the seal moved on.',
  3: 'the vault refused it: a lock can only be extended, up to a year. nothing changed; the seal moved on.',
  4: 'the vault refused it: that wallet can\'t receive QUMINT (it is the vault itself, or its token account belongs to another key or is frozen). nothing moved; the seal moved on.',
};
export function refusedReason(before, action, after, now = Math.floor(Date.now() / 1000)) {
  if (!after || after.nonce === before.nonce) return 0;
  if (action.kind === 'lock') return after.lockUntil === action.lockUntil ? 0 : 3;
  if (after.owner.equals(action.recipient) && (action.amount === 0n || total(after) + action.amount === total(before))) return 0;
  if (action.amount > 0n && action.amount > total(before)) return 1;
  if (action.amount > 0n && now < before.lockUntil) return 2;
  return 4;
}

// Every posted action of this vault at `nonce`, whoever paid for it. Throws if the RPC can't answer
// or an action can't be read: then we must NOT sign (one seal, one message).
export async function liveVaultIntent(vaultAddr, nonce) {
  const r = await C.conn.getProgramAccounts(C.PROGRAM_ID, { filters: [
    { memcmp: { offset: 0, bytes: bs58lib.encode(Uint8Array.from(ACC.VaultIntent)) } },
    { memcmp: { offset: 40, bytes: vaultAddr.toBase58() } }] });
  const at = r.map(({ pubkey, account }) => decodeVaultIntent(account.data, pubkey)).filter((it) => !it || it.nonce === nonce);
  if (at.some((it) => !it)) throw new Error('this vault has a posted action this site can\'t read. do not sign again; report it on the bug page.');
  return at[0] || null;
}

// Post a signed vault action and apply it. If this seal already posted one, finish THAT one.
export async function runVaultAction(v, buildAction, say) {
  const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet first');
  const fresh = await fetchVault(v.address);
  if (fresh.nonce !== v.nonce) throw new Error('this vault moved on since you loaded it. refresh.');
  if (!(await sealedByUs(fresh))) throw new Error('your unlocked seed does not hold this vault\'s current seal.');
  // Any wallet may have posted this seal's action (e.g. before a wallet change): finish THAT one.
  const live = await liveVaultIntent(v.address, fresh.nonce);
  if (live) {
    say('this seal already signed an action. finishing that one…');
    const to = live.action.kind === 'withdraw' ? live.action.recipient : me;
    await Wl.send([ixVaultExecute(me, live.payer, v.address, to)], [], say);
    const why = refusedReason(fresh, live.action, await fetchVault(v.address));
    return why ? 'finished the earlier signed action, but ' + REFUSED[why] : 'finished the earlier signed action';
  }
  const intentAddr = vintentPda(v.address, me);
  const ia = await C.conn.getAccountInfo(intentAddr);
  const it = ia ? decodeVaultIntent(ia.data, intentAddr) : null;
  if (it) { say('clearing an old unfinished action…'); await Wl.send([ixVaultCloseIntent(me, me, v.address)], [], say); }
  const n = Number(fresh.nonce);
  const action = await buildAction(await vaultSeal(v.address, n + 1));
  precheck(fresh, action);
  if (action.kind === 'withdraw' && action.amount > 0n && !(await recipientPayable(action.recipient))) {
    throw new Error('this wallet\'s QUMINT token account belongs to another key or is frozen, so it can\'t receive the withdrawal. nothing was signed. use another wallet.');
  }
  say(`signing with vault seal #${n} in your browser…`);
  const sig = await signVault(v.address, n, action);
  say('step 1 of 2: posting the signed action…');
  await Wl.send([ixVaultStage(me, v.address, fresh.nonce, action, sig)], [], (t) => say('step 1 of 2: ' + t));
  say('step 2 of 2: applying it…');
  const to = action.kind === 'withdraw' ? action.recipient : me;
  await Wl.send([ixVaultExecute(me, me, v.address, to)], [], (t) => say('step 2 of 2: ' + t));
  const why = refusedReason(fresh, action, await fetchVault(v.address));
  return why ? REFUSED[why] : 'done';
}

// QUMINT waiting for each of `seals` (SealState objects) in collections that have a rewards pool.
export async function pendingRewards(seals) {
  const byLaunch = new Map();
  for (const s of seals) { const l = C.launchPda(s.collection).toBase58(); if (!byLaunch.has(l)) byLaunch.set(l, null); }
  const keys = [...byLaunch.keys()].map((l) => rewardsPda(new PublicKey(l)));
  const infos = keys.length ? await C.conn.getMultipleAccountsInfo(keys) : [];
  [...byLaunch.keys()].forEach((l, i) => byLaunch.set(l, infos[i] ? decodeRewards(infos[i].data) : null));
  const withPool = seals.filter((s) => byLaunch.get(C.launchPda(s.collection).toBase58()));
  const claims = withPool.length ? await C.conn.getMultipleAccountsInfo(withPool.map((s) => claimPda(C.sealPda(s.asset)))) : [];
  return withPool.map((s, i) => {
    const r = byLaunch.get(C.launchPda(s.collection).toBase58());
    const debt = claims[i] ? decodeClaim(claims[i].data).debt : 0n;
    return { seal: s, amount: (r.perNft - debt) / C.REWARD_SCALE };
  }).filter((x) => x.amount > 0n);
}

// ---------- page ----------
export function page(ctx) {
  const { render, esc, toast, dgrid, seedGate, errText, rerender, $ } = ctx;
  return async () => {
    if (!ON) return render(`<div class="narrow stack"><span class="lab g">QUMINT</span><h1 class="wm">QUMINT<span class="g">_</span></h1><p class="mut">the vault, fee waiver and QUMINT rewards switch on with the next program upgrade.</p></div>`);
    render(`<div class="loading">reading QUMINT from ${C.NET}…</div>`);
    const me = Wl.pubkey();
    const now = Math.floor(Date.now() / 1000);
    const [cfg, pl] = await Promise.all([fetchConfig(), C.fetchPlatform().catch(() => null)]);
    const base = pl ? pl.feeBps : 150;
    const bal = me ? await tokenBalance(me) : 0n;
    const owned = me ? await fetchVaultsOwnedBy(me).catch(() => []) : [];
    const sv = V.isUnlocked() ? await seedVaults() : { vaults: [], nextK: 0, nextId: null };
    const all = new Map(); for (const v of [...owned, ...sv.vaults]) all.set(v.address.toBase58(), { ...all.get(v.address.toBase58()), ...v });
    const vaults = [...all.values()];
    // ours = the unlocked seed holds the vault's current seal. Anything else that names this wallet
    // as owner was set up by someone else's seal: tokens put in it belong to whoever holds that seal.
    for (const v of vaults) v.ours = await sealedByUs(v);
    const mine = owned.filter((v) => cfg && v.mint.equals(cfg.mint));
    const cnt = mine.reduce((a, v) => (counted(v, now) > a ? counted(v, now) : a), 0n);
    const fee = cfg ? feeFor(base, cnt, cfg.tiers) : base;
    const pct = (b) => (b / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
    const tiers = cfg ? cfg.tiers.map((t) => `${fmt(t.minAmount)} QUMINT vaulted → ${pct(t.feeBps)} fee`).join(' · ') : '';
    const tierList = cfg ? [...cfg.tiers].sort((a, b) => (a.minAmount < b.minAmount ? -1 : 1)) : [];
    const totalMine = mine.reduce((a, v) => a + total(v), 0n);
    const nextTier = tierList.find((t) => totalMine < t.minAmount);
    const tierNote = !cfg ? '' : nextTier ? `vault ${fmt(nextTier.minAmount - totalMine)} more QUMINT to reach the ${pct(nextTier.feeBps)} fee.` : 'you are at the lowest fee.';
    const weight = mine.reduce((a, v) => a + Number(counted(v, now)) / 10 ** DECIMALS * weightOf(v.lockUntil, now), 0);
    let ducks = [];
    if (me && C.FLY.quackers) {
      try {
        const seals = (await C.fetchSeals([{ memcmp: { offset: 8 + 32, bytes: C.FLY.quackers } }]));
        const assets = await C.fetchAssets(seals.map((s) => s.asset));
        const minez = seals.filter((s) => { const a = assets.get(s.asset.toBase58()); return a && a.owner.equals(me); });
        ducks = await pendingRewards(minez);
      } catch { ducks = []; }
    }
    const duckTotal = ducks.reduce((a, d) => a + d.amount, 0n);
    const walletBal = bal;
    const row = (v) => {
      const t = total(v), c = counted(v, now), locked = v.lockUntil > now;
      const isMine = me && v.owner.equals(me);
      return `<div class="card pad stack sm">
  <div class="between"><span class="lab">vault ${v.k !== undefined ? '#' + (v.k + 1) : ''} · <a href="${C.explorerAddr(v.address.toBase58())}" target="_blank" rel="noopener">${C.short(v.address)}</a></span><span class="mut sm">seal #${Number(v.nonce)}</span></div>
  ${dgrid([['in this vault', fmt(t) + ' QUMINT', 'g'], ['counting for your fee', fmt(c)], ['still in the 24 h wait', c < t ? fmt(t - c) + ` · counts from ${new Date((v.pendingSince + WAIT) * 1000).toLocaleString()}` : 'none'],
    ['locked?', locked ? `yes, until ${new Date(v.lockUntil * 1000).toLocaleDateString()}` : 'no: you can withdraw any time'], ['owner wallet', isMine ? 'this wallet' : C.short(v.owner)]], 'c3')}
  ${!v.ours ? `<div class="card note sm"><b>${V.isUnlocked() ? 'not sealed by your seed.' : 'unlock your seed to use this vault.'}</b> ${V.isUnlocked() ? 'this vault names your wallet as owner, but its seal is not from your 24 words. do not send QUMINT to it: whoever holds its seal can take it out.' : 'deposits are only offered after the site has checked that your 24 words hold this vault\'s seal.'}</div>` : ''}
  ${isMine && v.ours ? `<div class="stack sm"><span class="lab">1 · add QUMINT</span>
  <p class="mut sm">moves QUMINT from your wallet into this vault. it counts toward your fee discount after 24 hours. you can take it back out any time (unless you lock it), using your 24 words.</p>
  <div class="card note sm"><b>before you vault:</b> make sure your 24-word seed is written down on paper. your wallet alone can't take QUMINT out. if you lose the 24 words, nobody can recover the QUMINT in this vault.</div>
  <p class="sm">available in your wallet: <b class="g">${fmt(walletBal)} QUMINT</b></p>
  <div class="row wrap gap"><input id="dep-${v.address.toBase58()}" placeholder="amount" inputmode="decimal" style="max-width:160px"><button class="b2 sm" data-act="qmax" data-v="${v.address.toBase58()}">max</button><input id="cf-${v.address.toBase58()}" placeholder='type "confirm"' autocomplete="off" style="max-width:160px"><button class="b1" data-act="qdeposit" data-v="${v.address.toBase58()}">add to vault</button></div></div>` : !v.ours ? '' : '<p class="mut sm">only the owner wallet can add QUMINT. the seal can move this vault to the connected wallet.</p>'}
  ${V.isUnlocked() && v.ours ? `<div class="stack sm"><span class="lab">2 · take QUMINT out</span>
  <p class="mut sm">${locked ? `locked until ${new Date(v.lockUntil * 1000).toLocaleDateString()}: nothing can come out before then.` : `sends QUMINT from this vault back to the connected wallet. up to ${fmt(t)} QUMINT.`}</p>
  <div class="row wrap gap"><input id="wd-${v.address.toBase58()}" placeholder="amount" inputmode="decimal" style="max-width:140px"><button class="b2" data-act="qwithdraw" data-v="${v.address.toBase58()}" ${locked ? 'disabled title="locked"' : ''}>withdraw to this wallet</button>
  ${!isMine ? `<button class="b2" data-act="qrehome" data-v="${v.address.toBase58()}">make this wallet the owner</button>` : ''}</div></div>
  <details class="stack sm"><summary class="sm">3 · lock (optional)</summary>
  <p class="mut sm">locking is separate from vaulting and not needed for the fee discount. a lock blocks withdrawals until the date you pick, and can only be extended, never shortened. locked QUMINT will weigh more for mint spots when those open (30 days 1.25x, 90 days 1.75x, 180 days 2.5x, 1 year 4x).</p>
  <div class="row wrap gap"><select id="lk-${v.address.toBase58()}"><option value="30">lock 30 days</option><option value="90">lock 90 days</option><option value="180">lock 180 days</option><option value="364">lock 1 year</option></select><button class="b2" data-act="qlock" data-v="${v.address.toBase58()}">set lock</button></div></details>` : ''}
</div>`;
    };
    render(`<div class="stack" style="gap:28px">
<div><span class="lab g">QUMINT</span><h1 class="wm">QUMINT<span class="g">_</span></h1>
<p class="mut" style="margin-top:8px">put QUMINT in a Seal Vault to lower your qumint fee. a vault is a token account guarded by a seal from your 24 words, so even someone with your wallet can't empty it.</p></div>
<section class="wgrid c3">
  <div class="wcard"><b>vault</b><p class="mut sm">add QUMINT to your vault. after 24 hours it counts: ${tiers ? esc(tiers) : 'more vaulted, lower fee'}. withdraw any time with your 24 words.</p></div>
  <div class="wcard"><b>lock (optional)</b><p class="mut sm">blocks withdrawals until a date you choose. not needed for the fee discount. it will add weight for mint spots when those open.</p></div>
  <div class="wcard"><b>your fee</b><p class="mut sm">the discount applies to your mints automatically. the creator still gets the same amount.</p></div>
</section>
${!me ? '<div class="card note">connect a wallet to see your QUMINT.</div>' : ''}
<section class="stack sm"><span class="lab">you</span>${dgrid([
  ['QUMINT in this wallet', fmt(bal), 'g'], ['QUMINT in your vaults', fmt(totalMine)], ['your fee now', `${pct(fee)} (normal ${pct(base)})`],
  ['QUMINT rewards waiting', fmt(duckTotal)],
], 'c3')}${tiers ? `<p class="sm">${esc(tierNote)}</p><p class="mut sm">${esc(tiers)}. deposits count after 24 hours. moving a vault to another wallet restarts the 24 hours.</p>` : ''}</section>
${ducks.length ? `<section class="card pad stack sm"><span class="lab">QUMINT rewards</span><p class="sm">${ducks.length} of your ducks have ${fmt(duckTotal)} QUMINT waiting.</p><button class="b1" data-act="qclaim">claim all</button><p class="mut sm" id="qstatus"></p></section>` : ''}
<section class="stack sm"><div class="between"><span class="lab">your vaults</span>${V.isUnlocked() && me ? `<button class="b1" data-act="qopen">open a vault</button>` : ''}</div>
${seedGate('see your vaults') || ''}
<p class="mut sm" id="qstatus2"></p>
${vaults.length ? vaults.map(row).join('') : '<div class="card note">no vaults yet. a vault is guarded by a seal from your 24 words: your wallet alone can\'t take QUMINT out.</div>'}</section>
</div>`);
    ctx.page.qvaults = vaults; ctx.page.qducks = ducks; ctx.page.qsv = sv;
  };
}

// click handler for the page's buttons; returns true when it handled the click
export async function onClick(a, b, ctx) {
  const { toast, errText, rerender, $ } = ctx;
  if (a === 'qmax') { const i = $('#dep-' + b.dataset.v); if (i) { const r = BigInt(await tokenBalance(Wl.pubkey())); const d = 10n ** BigInt(DECIMALS); const f = (r % d).toString().padStart(DECIMALS, '0').replace(/0+$/, ''); i.value = (r / d).toString() + (f ? '.' + f : ''); } return true; }
  if (!['qopen', 'qdeposit', 'qlock', 'qwithdraw', 'qrehome', 'qclaim'].includes(a)) return false;
  const st = $('#qstatus2') || $('#qstatus'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet first');
    const vs = ctx.page.qvaults || [];
    const v = b.dataset.v ? vs.find((x) => x.address.toBase58() === b.dataset.v) : null;
    if (a === 'qopen') {
      const sv = ctx.page.qsv; if (!sv || !sv.nextId) throw new Error('unlock your seed first');
      const addr = vaultPda(me, sv.nextId); // from the wallet connected NOW, not the one the page was drawn for
      const seal0 = await vaultSeal(addr, 0);
      await Wl.send([ixVaultOpen(me, sv.nextId, seal0)], [], say);
      toast('vault opened. deposit QUMINT into it.');
    } else if (a === 'qdeposit') {
      const amt = parseAmount($('#dep-' + b.dataset.v).value);
      const cf = $('#cf-' + b.dataset.v);
      if (!cf || cf.value.trim().toLowerCase() !== 'confirm') throw new Error('type "confirm" to vault QUMINT. make sure your 24-word seed is written down first.');
      if (amt > (await tokenBalance(me))) throw new Error('this wallet has less QUMINT than that.');
      const freshV = await fetchVault(v.address);
      if (!freshV || !(await sealedByUs(freshV))) throw new Error('your unlocked seed does not hold this vault\'s seal. not depositing: whoever holds its seal could take the QUMINT out.');
      if (!freshV.owner.equals(me)) throw new Error('this wallet is not the vault\'s owner.');
      await Wl.send([ixVaultDeposit(me, v.address, amt)], [], say);
      toast(`added ${fmt(amt)} QUMINT to the vault. it counts for your fee after 24 hours.`);
    } else if (a === 'qlock') {
      const days = Number($('#lk-' + b.dataset.v).value);
      const until = Math.max(v.lockUntil, Math.floor(Date.now() / 1000) + days * 86_400);
      const r = await runVaultAction(v, async (next) => ({ kind: 'lock', lockUntil: until, nextSeal: next }), say);
      toast(r === 'done' ? `locked until ${new Date(until * 1000).toLocaleDateString()}.` : r, /refused/.test(r) ? 'err' : '');
    } else if (a === 'qwithdraw') {
      const amt = parseAmount($('#wd-' + b.dataset.v).value);
      if (!v.owner.equals(me) && !confirm('this also makes the connected wallet the vault\'s owner (its 24-hour wait restarts). continue?')) return true;
      const r = await runVaultAction(v, async (next) => ({ kind: 'withdraw', amount: amt, recipient: me, nextSeal: next }), say);
      toast(r === 'done' ? `withdrew ${fmt(amt)} QUMINT to this wallet.` : r, /refused/.test(r) ? 'err' : '');
    } else if (a === 'qrehome') {
      const r = await runVaultAction(v, async (next) => ({ kind: 'withdraw', amount: 0n, recipient: me, nextSeal: next }), say);
      toast(r === 'done' ? 'this wallet now owns the vault. its 24-hour wait starts now.' : r, /refused/.test(r) ? 'err' : '');
    } else if (a === 'qclaim') {
      const ducks = ctx.page.qducks || [];
      const items = [];
      for (let i = 0; i < ducks.length; i += 3) items.push({ ixs: ducks.slice(i, i + 3).map((d) => ixRewardsClaim(me, d.seal, me)), signers: [] });
      const res = items.length === 1 ? [{ sig: await Wl.send(items[0].ixs, [], say) }] : await Wl.sendMany(items, say);
      const bad = res.find((x) => x.err); if (bad) throw bad.err;
      toast('QUMINT rewards claimed.');
    }
    rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
  return true;
}
