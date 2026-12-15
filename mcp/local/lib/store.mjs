// Everything the local signer keeps on disk, in one folder (default: <home>/.qumint-mcp):
//   config.json     network, RPC URL, limits (plain text, safe to edit)
//   keystore.json   the 24 seal words + the agent wallet key, encrypted with your passphrase
//                   (scrypt N=2^17 + AES-256-GCM). Never leaves this computer.
//   spent.json      SpendGuard: "<asset>:<nonce>" -> digest of the ONE message that seal signed
//   spend-log.json  SOL this signer spent per UTC day (for the daily limit)
// The seal engine is the site's own WASM (solana-winternitz 0.3.0), so the same 24 words work on qumint.fun.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as seal from '../seal/qumint_seal_wasm.js';
import { keypairFromSecret, newKeypair, hex, key, addr } from './sol.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
seal.initSync({ module: fs.readFileSync(path.join(here, '..', 'seal', 'qumint_seal_wasm_bg.wasm')) });
export { seal };

export const HOME = process.env.QUMINT_MCP_HOME || path.join(os.homedir(), '.qumint-mcp');
const F = (n) => path.join(HOME, n);
const readJson = (n, dflt) => { try { return JSON.parse(fs.readFileSync(F(n), 'utf8')); } catch { return dflt; } };
// Write via a temp file + rename, so a crash never leaves half a file (that matters for spent.json).
function writeJson(n, obj, mode = 0o600) {
  fs.mkdirSync(HOME, { recursive: true });
  const tmp = F(n + '.tmp-' + process.pid);
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode });
  const fd = fs.openSync(tmp, 'r+'); fs.fsyncSync(fd); fs.closeSync(fd);
  fs.renameSync(tmp, F(n));
}

// ---------- config ----------
export const DEFAULT_CONFIG = {
  network: 'mainnet',
  // A private RPC (e.g. a free Helius key) is better: the public one rate-limits list calls.
  rpc: 'https://api.mainnet-beta.solana.com',
  program: 'A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ',
  limits: {
    maxSolPerAction: 1,     // refuse any single action that would spend more than this
    maxSolPerDay: 2,        // refuse once this signer spent this much today (UTC)
    maxMintsPerCall: 10,
  },
  // Allowance: mints and buys at or under this many SOL go through WITHOUT the approval page,
  // inside the daily limit. 0 = always ask (default). Seal-signed actions (send, list, cancel)
  // and launches ALWAYS need the approval page, whatever this says.
  autoApproveUnderSol: 0,
  priorityMicroLamports: 0,
  unlockMinutes: 30,        // how long the words stay unlocked in memory after you type the passphrase
  approvalPort: 0,          // 0 = pick a free port
  openBrowser: true,
};
export function loadConfig() {
  const c = readJson('config.json', null);
  if (!c) { writeJson('config.json', DEFAULT_CONFIG, 0o644); return structuredClone(DEFAULT_CONFIG); }
  return { ...DEFAULT_CONFIG, ...c, limits: { ...DEFAULT_CONFIG.limits, ...(c.limits || {}) } };
}

// ---------- keystore ----------
const KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const kdf = (pass, salt) => crypto.scryptSync(pass.normalize('NFKC'), salt, 32, KDF);
export const hasKeystore = () => fs.existsSync(F('keystore.json'));
export function keystoreWallet() { const k = readJson('keystore.json', null); return k ? k.wallet : null; }

export function createKeystore(words, passphrase, walletSecret = null) {
  words = String(words).trim().toLowerCase().split(/\s+/).join(' ');
  if (!seal.check_seed_words(words)) throw new Error('those are not 24 valid seed words');
  if (!passphrase || passphrase.length < 10) throw new Error('use a passphrase of at least 10 characters');
  if (hasKeystore()) throw new Error('a keystore already exists. move keystore.json away first if you really want a new one.');
  const kp = walletSecret ? keypairFromSecret(walletSecret) : newKeypair();
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', kdf(passphrase, salt), iv);
  const pt = Buffer.from(JSON.stringify({ words, wallet: Buffer.from(kp.secretKey).toString('base64') }));
  const ct = Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
  writeJson('keystore.json', { v: 1, kdf: 'scrypt', ...KDF, maxmem: undefined, salt: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64'), wallet: addr(kp.publicKey) });
  return addr(kp.publicKey);
}
export function openKeystore(passphrase) {
  const k = readJson('keystore.json', null);
  if (!k) throw new Error('no keystore yet: run setup first');
  const salt = Buffer.from(k.salt, 'base64'), iv = Buffer.from(k.iv, 'base64'), ct = Buffer.from(k.ct, 'base64');
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(String(passphrase).normalize('NFKC'), salt, 32, { N: k.N, r: k.r, p: k.p, maxmem: 256 * 1024 * 1024 }), iv);
    d.setAuthTag(ct.subarray(ct.length - 16));
    const pt = JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString());
    const wallet = keypairFromSecret(Buffer.from(pt.wallet, 'base64'));
    return { words: pt.words, wallet };
  } catch { throw new Error('wrong passphrase'); }
}

// ---------- unlocked session (memory only) ----------
let SESSION = null; // { words, wallet, until }
export function unlock(passphrase, minutes) {
  const { words, wallet } = openKeystore(passphrase);
  SESSION = { words, wallet, until: Date.now() + minutes * 60e3 };
  return addr(wallet.publicKey);
}
export function lock() { SESSION = null; }
export function unlocked() { if (SESSION && Date.now() > SESSION.until) SESSION = null; return SESSION; }
export function need() { const s = unlocked(); if (!s) { const e = new Error('locked'); e.locked = true; throw e; } return s; }

export const sealKey = (asset, nonce) => seal.seal_key(need().words, key(asset), BigInt(nonce));

// ---------- SpendGuard ----------
// Before a seal signs, record "<asset>:<nonce>" -> digest of the exact message. A seal that already
// signed something else is refused for good. Exact retries (same digest) are fine: signing is deterministic.
const tagOf = (a) => (a.kind === 'transfer' ? 1 : 2);
const aOf = (a) => (a.kind === 'transfer' ? key(a.newOwner) : new Uint8Array(32));
const priceOf = (a) => (a.kind === 'list' ? BigInt(a.priceLamports) : 0n);
const nextOf = (a) => (a.kind === 'transfer' ? a.nextSeal : a.fallbackSeal);
export function digestOf(programId, asset, nonce, action) {
  return hex(seal.message_digest(key(programId), key(asset), BigInt(nonce), tagOf(action), aOf(action), priceOf(action), nextOf(action)));
}
export function spentDigest(asset, nonce) { return readJson('spent.json', {})[`${addr(asset)}:${BigInt(nonce)}`] || null; }
export function signAction(programId, asset, nonce, action) {
  const { words } = need();
  const digest = digestOf(programId, asset, nonce, action);
  const id = `${addr(asset)}:${BigInt(nonce)}`;
  const book = readJson('spent.json', {});
  if (book[id] && book[id] !== digest) throw new Error(`seal #${nonce} of this NFT already signed a different action. one seal, one message: it will not sign again.`);
  book[id] = digest;
  writeJson('spent.json', book);              // recorded (and flushed) BEFORE the signature exists
  return seal.sign(words, key(programId), key(asset), BigInt(nonce), tagOf(action), aOf(action), priceOf(action), nextOf(action));
}

// ---------- daily spend ----------
const today = () => new Date().toISOString().slice(0, 10);
export function spentToday() { const l = readJson('spend-log.json', {}); return BigInt(l[today()] || 0); }
export function addSpent(lamports) {
  const l = readJson('spend-log.json', {});
  l[today()] = String(BigInt(l[today()] || 0) + BigInt(lamports));
  for (const d of Object.keys(l)) if (d < new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10)) delete l[d];
  writeJson('spend-log.json', l);
}
export const newSeedWords = () => seal.new_seed_words();
export const checkWords = (w) => seal.check_seed_words(String(w).trim().toLowerCase().split(/\s+/).join(' '));
