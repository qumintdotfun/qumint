// Wallet connection through the Wallet Standard (Phantom, Solflare, Backpack...).
// The wallet only pays fees and prices. It never holds or sees seal keys.
import { getWallets } from '@wallet-standard/app';
import { PublicKey, Transaction, TransactionInstruction, VersionedTransaction } from '@solana/web3.js';
import { conn, NET } from './chain.js';

const CHAIN = `solana:${NET}`;
let state = { wallet: null, account: null };
const listeners = new Set();
export const onWallet = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((f) => f(state));

export function available() {
  const { get } = getWallets();
  return get().filter((w) => w.features['standard:connect'] && w.features['solana:signTransaction'] &&
    w.chains.some((c) => c.startsWith('solana:')));
}

export const current = () => state;
export const pubkey = () => (state.account ? new PublicKey(state.account.address) : null);

// Follow account switches inside the wallet (Phantom: switching accounts in the extension).
const watched = new WeakSet();
let gen = 0; // bumped on every connect/disconnect: late wallet callbacks from before are dropped
function setAccount(w, acct) {
  const was = state.account?.address;
  state = { wallet: w, account: acct || null };
  if ((acct?.address || null) !== (was || null)) emit();
}
function watch(w) {
  if (watched.has(w)) return;
  watched.add(w);
  w.features['standard:events']?.on('change', ({ accounts }) => {
    if (state.wallet !== w || !accounts) return;
    if (accounts[0]) return setAccount(w, accounts[0]);
    // The new account hasn't approved this site yet: ask quietly, else show "connect wallet".
    // Phantom also fires this (with no accounts) while WE disconnect: a quiet reconnect that lands
    // after our own disconnect must be ignored, or the button needs several presses.
    const g = gen;
    w.features['standard:connect'].connect({ silent: true })
      .then((r) => { if (g === gen && state.wallet === w) setAccount(w, (r.accounts && r.accounts[0]) || w.accounts[0]); })
      .catch(() => { if (g === gen && state.wallet === w) setAccount(w, null); });
  });
  // Some wallets switch accounts without an event: check every 2 seconds.
  setInterval(() => {
    if (state.wallet !== w) return;
    const a = w.accounts[0];
    if (a && a.address !== state.account?.address) setAccount(w, a);
  }, 2000);
}

export async function connect(w) {
  gen++;
  const res = await w.features['standard:connect'].connect();
  const acct = (res.accounts && res.accounts[0]) || w.accounts[0];
  if (!acct) throw new Error('the wallet shared no account');
  localStorage.setItem('qumint.wallet', w.name);
  watch(w);
  state = { wallet: w, account: acct };
  emit();
  return state;
}

// Forget the wallet first, then tell the wallet. Anything it fires while disconnecting
// (Phantom: a "change" event, then a quiet reconnect) no longer matches and is ignored.
export async function disconnect() {
  const w = state.wallet;
  gen++;
  state = { wallet: null, account: null };
  localStorage.removeItem('qumint.wallet');
  emit();
  try { await w?.features['standard:disconnect']?.disconnect(); } catch {}
}

export async function autoConnect() {
  const name = localStorage.getItem('qumint.wallet');
  if (!name) return;
  const g = gen;
  const tryIt = async () => {
    if (g !== gen || state.account || localStorage.getItem('qumint.wallet') !== name) return true; // user acted since
    const w = available().find((x) => x.name === name);
    if (w && w.accounts.length) { watch(w); state = { wallet: w, account: w.accounts[0] }; emit(); return true; }
    return false;
  };
  if (!(await tryIt())) getWallets().on('register', () => tryIt());
}

// Would these instructions fit in one transaction? (signers = wallet + extra keypairs)
export function fits(ixs, signers = 1) {
  try {
    const tx = new Transaction({ feePayer: pubkey() || PublicKey.default, blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 0 });
    ixs.forEach((i) => tx.add(i));
    return tx.serializeMessage().length + 1 + 64 * signers <= 1232;
  } catch { return false; }
}

// Explicit compute budget (Phantom's guide: transactions with explicit compute-unit and loaded-data
// limits are easier for the wallet to preview). The site simulates the transaction first (no
// signatures needed) and sets each limit to what it really used plus a safety margin. If the
// simulation fails or the limits don't fit, the transaction goes out exactly as before.
const CB = new PublicKey('ComputeBudget111111111111111111111111111111');
const cbIx = (tag, n) => new TransactionInstruction({ programId: CB, keys: [], data: Uint8Array.of(tag, n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255) });
export async function withBudget(ixs, payer, blockhash, signers = 1) {
  if (ixs.some((i) => i.programId.equals(CB))) return ixs;
  try {
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight: 0 });
    ixs.forEach((i) => tx.add(i));
    const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    let b64 = ''; for (let i = 0; i < raw.length; i += 0x8000) b64 += String.fromCharCode(...raw.subarray(i, i + 0x8000));
    const r = await conn._rpcRequest('simulateTransaction', [btoa(b64), { encoding: 'base64', sigVerify: false, commitment: 'confirmed' }]);
    const v = r && r.result && r.result.value;
    if (!v || v.err || !(v.unitsConsumed > 0)) return ixs;
    const out = [cbIx(2, Math.min(1400000, Math.ceil(v.unitsConsumed * 1.25) + 10000))];
    if (v.loadedAccountsDataSize > 0) out.push(cbIx(4, Math.min(64 * 1024 * 1024, Math.ceil(v.loadedAccountsDataSize * 1.25) + 256 * 1024)));
    const next = [...out, ...ixs];
    return fits(next, signers) ? next : ixs;
  } catch { return ixs; }
}

// Sign with the wallet (plus any extra keypairs, e.g. a fresh asset), send, confirm.
export async function send(ixs, extraSigners = [], onStatus = () => {}) {
  if (!state.account) throw new Error('connect a wallet first');
  const payer = pubkey();
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
  (await withBudget(ixs, payer, blockhash, 1 + extraSigners.length)).forEach((i) => tx.add(i));
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  if (bytes.length > 1232) throw new Error(`transaction too large (${bytes.length} bytes)`);
  onStatus('waiting for your wallet…');
  const [out] = await state.wallet.features['solana:signTransaction'].signTransaction({
    transaction: bytes, account: state.account, chain: CHAIN,
  });
  onStatus('sending…');
  const sig = await sendSigned(cosign(out.signedTransaction, extraSigners));
  onStatus('confirming…');
  await waitFor(sig, lastValidBlockHeight);
  return sig;
}

// Several transactions, ONE wallet approval (Wallet Standard signTransaction takes many inputs).
// All signed transactions are sent right away (no waiting between them), then confirmed. Waiting
// for each before sending the next made the last ones in a batch of 10 outlive their blockhash.
// Each is independent: one that fails does not stop the others.
// items: [{ ixs, signers }]. Returns [{ sig } | { err } | { skipped: true }] in the same order.
export async function sendMany(items, onStatus = () => {}) {
  if (!state.account) throw new Error('connect a wallet first');
  const payer = pubkey();
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  // Same-shaped transactions (e.g. 10 mints) share one simulation: keeps the RPC rate low.
  const budgeted = [], seen = new Map();
  for (const { ixs, signers = [] } of items) {
    const shape = ixs.map((i) => i.programId.toBase58() + ':' + i.keys.length + ':' + i.data.length + ':' + [...i.data.subarray(0, 8)].join(',')).join('|');
    const pre = seen.get(shape);
    if (pre) { const next = [...pre, ...ixs]; budgeted.push(pre.length && fits(next, 1 + signers.length) ? next : ixs); continue; }
    const next = await withBudget(ixs, payer, blockhash, 1 + signers.length);
    seen.set(shape, next.slice(0, next.length - ixs.length));
    budgeted.push(next);
  }
  const inputs = items.map((_, k) => {
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
    budgeted[k].forEach((i) => tx.add(i));
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    if (bytes.length > 1232) throw new Error(`transaction too large (${bytes.length} bytes)`);
    return { transaction: bytes, account: state.account, chain: CHAIN };
  });
  onStatus(`waiting for your wallet (${items.length} transactions, one approval)…`);
  const outs = await state.wallet.features['solana:signTransaction'].signTransaction(...inputs);
  const res = items.map(() => ({ skipped: true }));
  onStatus(`sending ${outs.length}…`);
  const sent = []; // one after another but without waiting for confirmations (a few seconds for 10; gentle on RPC rate limits)
  for (let k = 0; k < outs.length; k++) {
    let raw; try { raw = cosign(outs[k].signedTransaction, items[k].signers || []); } catch (err) { sent.push({ err }); continue; }
    sent.push(await sendSigned(raw).then((sig) => ({ sig }), (err) => ({ err })));
  }
  // one status poll for the whole batch (not one per transaction: keeps the RPC rate low)
  const wait = sent.map((s, i) => (s.err ? (res[i] = s, -1) : i)).filter((i) => i >= 0);
  for (let t = 0; wait.length && t < 90; t++) {
    onStatus(`confirming ${outs.length - wait.length} / ${outs.length}…`);
    const { value } = await conn.getSignatureStatuses(wait.map((i) => sent[i].sig));
    for (let k = wait.length - 1; k >= 0; k--) {
      const st = value[k], i = wait[k];
      if (st && st.err) { res[i] = { err: new Error('transaction failed: ' + JSON.stringify(st.err)) }; wait.splice(k, 1); }
      else if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) { res[i] = { sig: sent[i].sig }; wait.splice(k, 1); }
    }
    if (!wait.length) break;
    if (t % 5 === 4 && (await conn.getBlockHeight('confirmed')) > lastValidBlockHeight) {
      wait.forEach((i) => { res[i] = { err: new Error('the transaction expired before it landed. nothing happened. try again.') }; }); wait.length = 0; break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  wait.forEach((i) => { res[i] = { err: new Error('still not confirmed after 90 seconds. check the explorer before retrying: ' + sent[i].sig) }; });
  return res;
}

// Send with a local keypair as the only signer and fee payer (no wallet popup). Used by gift
// links: the gift's own fee wallet pays the claim, so the receiver needs no SOL.
export async function sendLocal(ixs, payer, onStatus = () => {}) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: payer.publicKey, blockhash, lastValidBlockHeight });
  ixs.forEach((i) => tx.add(i));
  tx.sign(payer);
  const bytes = tx.serialize();
  if (bytes.length > 1232) throw new Error(`transaction too large (${bytes.length} bytes)`);
  onStatus('sending…');
  const sig = await sendSigned(bytes);
  onStatus('confirming…');
  await waitFor(sig, lastValidBlockHeight);
  return sig;
}

// Extra signers (e.g. a fresh NFT asset key) sign AFTER the wallet. Phantom warns ("this dApp could
// be malicious") when a transaction reaches it already signed by someone else. Signing the exact
// message bytes the wallet returned keeps the wallet's signature valid even if it changed the message.
function cosign(signed, signers) {
  if (!signers.length) return signed;
  const vtx = VersionedTransaction.deserialize(signed);
  vtx.sign(signers);
  return vtx.serialize();
}

// A transaction is only valid for about a minute after its blockhash. If the wallet popup stayed
// open longer than that, the network refuses it: say so plainly (nothing was charged).
async function sendSigned(raw) {
  try { return await conn.sendRawTransaction(raw, { skipPreflight: false }); }
  catch (e) {
    const m = String((e && e.message) || e);
    if (/Blockhash not found|block height exceeded|BlockhashNotFound/i.test(m)) {
      throw new Error('the wallet approval took too long and the transaction expired. nothing was charged. press the button again and approve within a minute.');
    }
    throw e;
  }
}

// Poll for confirmation over plain HTTP (no websocket needed).
async function waitFor(sig, lastValidBlockHeight) {
  for (let i = 0; i < 90; i++) {
    const { value: [st] } = await conn.getSignatureStatuses([sig]);
    if (st && st.err) throw new Error('transaction failed: ' + JSON.stringify(st.err));
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return;
    if (i % 5 === 4 && (await conn.getBlockHeight('confirmed')) > lastValidBlockHeight) {
      throw new Error('the transaction expired before it landed. nothing happened. try again.');
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('still not confirmed after 90 seconds. check the explorer before retrying: ' + sig);
}

export { Transaction, VersionedTransaction };
