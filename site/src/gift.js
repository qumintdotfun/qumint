// Sealed gifting. No program change: a gift is two ordinary seal actions.
//  1. The sender transfers the NFT to THEMSELF and installs a "gift seal": a seal made from a
//     gift secret that travels in the link (#/claim/<asset>/<secret>[/<label>]). The sender can
//     also fund a small "gift fee wallet" (made from the same secret) so the claim costs the
//     receiver nothing.
//  2. Whoever opens the link signs Transfer{their wallet, their OWN next seal} with the gift seal.
//     From then on only the receiver's seed can move it.
// The sender can take it back (sign with the gift seal, back to themself) until someone claims it.
// The link is the gift: anyone holding it can claim. An X handle is only a label on the card.
//
// The secret is derived from the sender's seed, so the sender can find and take back a pending
// gift from any browser where that seed is restored. It goes only in the URL fragment (#...),
// which browsers never send to a server.
import { C, Wl, V, bs58lib } from './lib.js';
import { entropyToMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

const { PublicKey, Keypair, SystemProgram } = C;
const enc = new TextEncoder();
const hex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join('');
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const sha = async (...parts) => new Uint8Array(await crypto.subtle.digest('SHA-256', cat(...parts)));

/** What the sender puts in the gift fee wallet (lamports). Covers the claim's two transactions,
 *  the refundable posting deposit, and the leftover sweep; the unused part goes to the receiver. */
export const GIFT_FEE = 4_000_000n;
/** The fee wallet pays the claim only if it holds at least this (deposit ~0.00198 + rent floor). */
export const MIN_FEE_WALLET = 2_900_000;
const TX_FEE = 5_000;
const RENT_FLOOR = 890_880;
const SPENT = 'qumint.spent.v1';
const LABELS = 'qumint.gifts.v1';

// ---------- derivation (all deterministic) ----------
/** 32-byte gift secret for `asset` at the gift seal's nonce, from the UNLOCKED sender seed.
 *  It is sha256 of a seal key for a made-up "asset" that never exists on-chain, so nobody
 *  without the seed can compute it. */
export async function giftSecret(asset, giftNonce) {
  const tag = new PublicKey(await sha(enc.encode('QUMINT/GIFT/v1/key'), asset.toBytes()));
  return sha(enc.encode('QUMINT/GIFT/v1'), await V.sealKey(tag, giftNonce));
}
export const giftWords = (secret) => entropyToMnemonic(secret, wordlist);
export async function giftSeal(secret, asset, nonce) {
  await V.sealReady();
  return V.seal.seal_key(giftWords(secret), asset.toBytes(), BigInt(nonce));
}
export async function feeWallet(secret) {
  return Keypair.fromSeed(await sha(enc.encode('QUMINT/GIFT/v1/fee'), secret));
}

// ---------- links ----------
export const cleanLabel = (s) => String(s || '').trim().replace(/[^\w@.\- ]/g, '').slice(0, 32);
export function giftLink(asset, secret, label) {
  const l = cleanLabel(label);
  return `${location.origin}${location.pathname}#/claim/${asset.toBase58()}/${bs58lib.encode(secret)}${l ? '/' + encodeURIComponent(l) : ''}`;
}
/** Parse "#/claim/<asset>/<secret>[/<label>]" (or a full URL containing it). */
export function parseClaim(hash) {
  const i = String(hash || '').indexOf('#/claim/');
  if (i < 0) return null;
  const [a, sec, lab] = hash.slice(i + 8).split('/');
  let asset, secret;
  try { asset = new PublicKey(a); secret = bs58lib.decode(sec || ''); } catch { return null; }
  if (secret.length !== 32) return null;
  return { asset, secret, label: cleanLabel(decodeURIComponent(lab || '')) };
}
// labels are only remembered in this browser, to show the sender's own link again
const labels = () => JSON.parse(localStorage.getItem(LABELS) || '{}');
const saveLabel = (asset, nonce, label) => { const l = labels(); l[`${asset.toBase58()}:${nonce}`] = label; localStorage.setItem(LABELS, JSON.stringify(l)); };
export const labelOf = (asset, nonce) => labels()[`${asset.toBase58()}:${nonce}`] || '';

/** If the sender's unlocked seed made the seal this NFT has now, it is a gift waiting to be claimed. */
export async function pending(s) {
  if (!V.isUnlocked() || Number(s.nonce) < 1) return null;
  const n = Number(s.nonce);
  const secret = await giftSecret(s.asset, n);
  if (hex(await giftSeal(secret, s.asset, n)) !== hex(s.currentSeal)) return null;
  const label = labelOf(s.asset, n);
  return { secret, nonce: n, label, link: giftLink(s.asset, secret, label) };
}

// ---------- signing with the gift seal (same one-seal-one-message book as the seed) ----------
async function signWithGift(secret, asset, nonce, action) {
  await V.sealReady();
  const w = giftWords(secret);
  const a = action.newOwner.toBytes();
  const digest = hex(V.seal.message_digest(C.PROGRAM_ID.toBytes(), asset.toBytes(), BigInt(nonce), 1, a, 0n, action.nextSeal));
  const id = `${asset.toBase58()}:${nonce}`;
  const book = JSON.parse(localStorage.getItem(SPENT) || '{}');
  if (book[id] && book[id] !== digest) throw new Error(`seal #${nonce} of this NFT already signed a different action in this browser. one seal, one message: it will not sign again.`);
  book[id] = digest; // record BEFORE releasing the signature
  localStorage.setItem(SPENT, JSON.stringify(book));
  return V.seal.sign(w, C.PROGRAM_ID.toBytes(), asset.toBytes(), BigInt(nonce), 1, a, 0n, action.nextSeal);
}

async function ownerOf(asset) {
  const a = (await C.fetchAssets([asset])).get(asset.toBase58());
  if (!a) throw new Error('could not read this NFT. refresh and try again.');
  return a.owner;
}
// One seal, one message: if the current seal already signed a posted action (whoever posted it),
// the only safe move is to finish THAT action exactly as signed. Returns what it finished, or null.
async function finishLiveIf(s, send, executor, say) {
  const it = await C.liveIntent(C.sealPda(s.asset), s.nonce);
  if (!it) return null;
  if (it.action.kind !== 'transfer') throw new Error('this NFT has an unfinished listing action. open its page and finish it there.');
  say('this seal already signed an action. finishing that one…');
  await send([C.ixExecute(executor, it.payer, s, it.action.newOwner, await ownerOf(s.asset))]);
  return it.action.newOwner;
}
async function clearOldIntent(s, payer, send, say) {
  const addr = C.intentPda(C.sealPda(s.asset), payer);
  const acc = await C.conn.getAccountInfo(addr);
  if (!acc) return;
  const it = C.decodeIntent(acc.data, addr);
  if (it && it.nonce !== s.nonce) { say('clearing an old unfinished action…'); await send([C.ixCloseIntent(payer, addr, payer, C.sealPda(s.asset))]); }
}
// Move what's left in a gift fee wallet to `to` (never leaves a sub-rent amount in an empty wallet).
async function sweep(fee, to, say) {
  const bal = await C.conn.getBalance(fee.publicKey, 'confirmed');
  const amount = bal - TX_FEE;
  if (amount <= 0) return 0;
  if (amount < RENT_FLOOR && (await C.conn.getBalance(to, 'confirmed')) === 0) return 0;
  say('moving the unused gift fee…');
  await Wl.sendLocal([SystemProgram.transfer({ fromPubkey: fee.publicKey, toPubkey: to, lamports: amount })], fee, () => {});
  return amount;
}

// ---------- 1. make a gift (sender; two wallet approvals) ----------
export async function make(asset, { label = '', payFees = true } = {}, say = () => {}) {
  const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet first');
  const s = await C.fetchSeal(asset);
  if (!s) throw new Error('not a qumint NFT');
  if (!(await ownerOf(asset)).equals(me)) throw new Error('this wallet does not own that NFT.');
  const n = Number(s.nonce);
  if (hex(await V.sealKey(asset, n)) !== hex(s.currentSeal)) {
    if (await pending(s)) throw new Error('this NFT is already a gift waiting to be claimed. copy its link again, or take it back first.');
    throw new Error(`your unlocked seed does not hold seal #${n} of this NFT.`);
  }
  const wsend = (ixs) => Wl.send(ixs, [], say);
  const fin = await finishLiveIf(s, wsend, me, say);
  if (fin) throw new Error(`finished an earlier signed action for this NFT (to ${C.short(fin)}). refresh before making a gift.`);
  await clearOldIntent(s, me, wsend, say);
  const secret = await giftSecret(asset, n + 1);
  const action = { kind: 'transfer', newOwner: me, nextSeal: await giftSeal(secret, asset, n + 1) };
  const l = cleanLabel(label);
  saveLabel(asset, n + 1, l);
  say(`signing with seal #${n} in your browser…`);
  const sig = await V.signAction(C.PROGRAM_ID, asset, n, action);
  say('step 1 of 2: posting the signed action…');
  await Wl.send([C.ixStage(me, asset, s.nonce, action, sig)], [], (t) => say('step 1 of 2: ' + t));
  say('step 2 of 2: installing the gift seal…');
  const ixs = [C.ixExecute(me, me, s, me, me)];
  if (payFees) ixs.push(SystemProgram.transfer({ fromPubkey: me, toPubkey: (await feeWallet(secret)).publicKey, lamports: GIFT_FEE }));
  await Wl.send(ixs, [], (t) => say('step 2 of 2: ' + t));
  return { link: giftLink(asset, secret, l), nonce: n + 1, secret };
}

// ---------- 2. take it back (sender; with the gift seal, back to their own seed) ----------
export async function takeBack(asset, say = () => {}) {
  const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet first');
  const s = await C.fetchSeal(asset);
  const g = await pending(s);
  if (!g) throw new Error('this NFT is not a pending gift from your seed (already claimed or taken back?). refresh.');
  if (!(await ownerOf(asset)).equals(me)) throw new Error('connect the wallet that made this gift.');
  const fee = await feeWallet(g.secret);
  const wsend = (ixs) => Wl.send(ixs, [], say);
  const fin = await finishLiveIf(s, wsend, me, say);
  if (fin) {
    await sweep(fee, fin, say).catch(() => {});
    return fin.equals(me) ? { back: true } : { claimedBy: fin };
  }
  await clearOldIntent(s, me, wsend, say);
  const n = g.nonce;
  const action = { kind: 'transfer', newOwner: me, nextSeal: await V.sealKey(asset, n + 1) };
  say(`signing with the gift seal #${n} in your browser…`);
  const sig = await signWithGift(g.secret, asset, n, action);
  say('step 1 of 2: posting the signed action…');
  await Wl.send([C.ixStage(me, asset, s.nonce, action, sig)], [], (t) => say('step 1 of 2: ' + t));
  say('step 2 of 2: taking it back…');
  await Wl.send([C.ixExecute(me, me, s, me, me)], [], (t) => say('step 2 of 2: ' + t));
  await sweep(fee, me, say).catch(() => {});
  return { back: true };
}

// ---------- 3. claim (receiver; no SOL needed when the sender paid the fees) ----------
/** What the claim page shows. state: 'open' | 'mine' (this wallet already has it) | 'gone' */
export async function inspect(asset, secret) {
  const s = await C.fetchSeal(asset);
  if (!s) return { state: 'bad' };
  const a = (await C.fetchAssets([asset])).get(asset.toBase58());
  const n = Number(s.nonce);
  const me = Wl.pubkey();
  const open = hex(await giftSeal(secret, asset, n)) === hex(s.currentSeal);
  const live = open ? await C.liveIntent(C.sealPda(asset), s.nonce).catch(() => null) : null;
  const fee = await feeWallet(secret);
  const feeBal = await C.conn.getBalance(fee.publicKey, 'confirmed').catch(() => 0);
  const state = open ? (live && !(me && live.action.newOwner.equals(me)) ? 'claiming' : 'open') : (me && a && a.owner.equals(me) ? 'mine' : 'gone');
  return { state, s, a, n, feePaid: feeBal >= MIN_FEE_WALLET, live };
}

export async function claim(asset, secret, say = () => {}) {
  const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet first');
  const s = await C.fetchSeal(asset);
  const n = Number(s.nonce);
  if (hex(await giftSeal(secret, asset, n)) !== hex(s.currentSeal)) throw new Error('this gift was already claimed or taken back.');
  const fee = await feeWallet(secret);
  const useFee = (await C.conn.getBalance(fee.publicKey, 'confirmed')) >= MIN_FEE_WALLET;
  const payer = useFee ? fee : null;
  const payKey = useFee ? fee.publicKey : me;
  const send = (ixs, tag = '') => (useFee ? Wl.sendLocal(ixs, fee, (t) => say(tag + t)) : Wl.send(ixs, [], (t) => say(tag + t)));
  const fin = await finishLiveIf(s, (ixs) => send(ixs), payKey, say);
  if (fin) {
    if (useFee) await sweep(payer, fin, say).catch(() => {});
    if (fin.equals(me)) return { claimed: true };
    throw new Error(fin.equals(await ownerOf(asset)) ? 'the sender took this gift back.' : 'someone else claimed this gift with the same link a moment ago.');
  }
  await clearOldIntent(s, payKey, (ixs) => send(ixs), say);
  const owner = await ownerOf(asset);
  const action = { kind: 'transfer', newOwner: me, nextSeal: await V.sealKey(asset, n + 1) };
  say(`signing with the gift seal #${n} in your browser…`);
  const sig = await signWithGift(secret, asset, n, action);
  say('step 1 of 2: posting the claim…');
  await send([C.ixStage(payKey, asset, s.nonce, action, sig)], 'step 1 of 2: ');
  say('step 2 of 2: moving it to you…');
  await send([C.ixExecute(payKey, payKey, s, me, owner)], 'step 2 of 2: ');
  let change = 0;
  if (useFee) change = await sweep(payer, me, say).catch(() => 0);
  return { claimed: true, paidByGift: useFee, change };
}
