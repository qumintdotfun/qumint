// Wallet connection through the Wallet Standard (Phantom, Solflare, Backpack...).
// The wallet only pays fees and prices. It never holds or sees seal keys.
import { getWallets } from '@wallet-standard/app';
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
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
    w.features['standard:connect'].connect({ silent: true })
      .then((r) => setAccount(w, (r.accounts && r.accounts[0]) || w.accounts[0]))
      .catch(() => setAccount(w, null));
  });
  // Some wallets switch accounts without an event: check every 2 seconds.
  setInterval(() => {
    if (state.wallet !== w) return;
    const a = w.accounts[0];
    if (a && a.address !== state.account?.address) setAccount(w, a);
  }, 2000);
}

export async function connect(w) {
  const res = await w.features['standard:connect'].connect();
  const acct = (res.accounts && res.accounts[0]) || w.accounts[0];
  if (!acct) throw new Error('the wallet shared no account');
  localStorage.setItem('qumint.wallet', w.name);
  watch(w);
  state = { wallet: w, account: acct };
  emit();
  return state;
}

export async function disconnect() {
  try { await state.wallet?.features['standard:disconnect']?.disconnect(); } catch {}
  state = { wallet: null, account: null };
  localStorage.removeItem('qumint.wallet');
  emit();
}

export async function autoConnect() {
  const name = localStorage.getItem('qumint.wallet');
  if (!name) return;
  const tryIt = async () => {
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

// Sign with the wallet (plus any extra keypairs, e.g. a fresh asset), send, confirm.
export async function send(ixs, extraSigners = [], onStatus = () => {}) {
  if (!state.account) throw new Error('connect a wallet first');
  const payer = pubkey();
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
  ixs.forEach((i) => tx.add(i));
  if (extraSigners.length) tx.partialSign(...extraSigners);
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  if (bytes.length > 1232) throw new Error(`transaction too large (${bytes.length} bytes)`);
  onStatus('waiting for your wallet…');
  const [out] = await state.wallet.features['solana:signTransaction'].signTransaction({
    transaction: bytes, account: state.account, chain: CHAIN,
  });
  onStatus('sending…');
  const sig = await sendSigned(out.signedTransaction);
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
  const inputs = items.map(({ ixs, signers = [] }) => {
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight });
    ixs.forEach((i) => tx.add(i));
    if (signers.length) tx.partialSign(...signers);
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    if (bytes.length > 1232) throw new Error(`transaction too large (${bytes.length} bytes)`);
    return { transaction: bytes, account: state.account, chain: CHAIN };
  });
  onStatus(`waiting for your wallet (${items.length} transactions, one approval)…`);
  const outs = await state.wallet.features['solana:signTransaction'].signTransaction(...inputs);
  const res = items.map(() => ({ skipped: true }));
  onStatus(`sending ${outs.length}…`);
  const sent = []; // one after another but without waiting for confirmations (a few seconds for 10; gentle on RPC rate limits)
  for (const o of outs) sent.push(await sendSigned(o.signedTransaction).then((sig) => ({ sig }), (err) => ({ err })));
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
