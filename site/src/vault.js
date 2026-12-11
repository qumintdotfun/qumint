// The seed vault and the spend guard. Everything here stays in this browser.
// - The 24 words are stored only encrypted (PBKDF2-SHA256 + AES-GCM, your password).
// - Unlocked words live in memory for this tab only.
// - Spend guard: before any seal signs, we record (asset, nonce) -> message digest.
//   A seal is never allowed to sign a different message. Exact retries are fine.
import init, * as seal from '../seal/qumint_seal_wasm.js';
import wasmBytes from '../seal/qumint_seal_wasm_bg.wasm';

let ready = null;
export const sealReady = () => (ready ||= init({ module_or_path: wasmBytes }));
export { seal };

const VAULT = 'qumint.vault.v1';
const BACKED = 'qumint.backedUp.v1';
const SPENT = 'qumint.spent.v1';
let words = null;

const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function key(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 310000 }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export const hasVault = () => !!localStorage.getItem(VAULT);
export const isUnlocked = () => !!words;
export const isBackedUp = () => localStorage.getItem(BACKED) === '1';
export const markBackedUp = () => localStorage.setItem(BACKED, '1');
export const lock = () => { words = null; };
export const unlockedWords = () => words;

export async function save(newWords, password) {
  await sealReady();
  if (!seal.check_seed_words(newWords)) throw new Error('those words are not a valid 24-word seed');
  if (!password || password.length < 8) throw new Error('use a password of at least 8 characters');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(password, salt),
    new TextEncoder().encode(newWords.trim())));
  localStorage.setItem(VAULT, JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
  words = newWords.trim();
}

export async function unlock(password) {
  const v = JSON.parse(localStorage.getItem(VAULT) || 'null');
  if (!v) throw new Error('no seed in this browser yet');
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, await key(password, unb64(v.salt)), unb64(v.ct));
    words = new TextDecoder().decode(pt);
  } catch { throw new Error('wrong password'); }
  return words;
}

export function forget() {
  localStorage.removeItem(VAULT); localStorage.removeItem(BACKED); words = null;
}

const need = () => { if (!words) throw new Error('unlock your seed first'); return words; };

export async function sealKey(asset, nonce) {
  await sealReady();
  return seal.seal_key(need(), asset.toBytes(), BigInt(nonce));
}

const hex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join('');
const spent = () => JSON.parse(localStorage.getItem(SPENT) || '{}');

// action: {kind:'transfer', newOwner, nextSeal} | {kind:'list', priceLamports, fallbackSeal}
export async function signAction(programId, asset, nonce, action) {
  await sealReady();
  const w = need();
  const tag = action.kind === 'transfer' ? 1 : 2;
  const a = action.kind === 'transfer' ? action.newOwner.toBytes() : new Uint8Array(32);
  const price = action.kind === 'list' ? BigInt(action.priceLamports) : 0n;
  const next = action.kind === 'transfer' ? action.nextSeal : action.fallbackSeal;
  const digest = hex(seal.message_digest(programId.toBytes(), asset.toBytes(), BigInt(nonce), tag, a, price, next));
  const id = `${asset.toBase58()}:${nonce}`;
  const book = spent();
  if (book[id] && book[id] !== digest) {
    throw new Error(`seal #${nonce} of this NFT already signed a different action. one seal, one message: it will not sign again.`);
  }
  book[id] = digest;                       // record BEFORE releasing the signature
  localStorage.setItem(SPENT, JSON.stringify(book));
  return seal.sign(w, programId.toBytes(), asset.toBytes(), BigInt(nonce), tag, a, price, next);
}

export const spentCount = () => Object.keys(spent()).length;
