// Independent in-browser verifier for qumint seals: solana-winternitz 0.3.0
// (DKKW25 target-sum Winternitz, w=16, 36 chains, Keccak-256 truncated to 23 bytes), leaf 0.
// Ported from the crate's primitives.rs so anyone can re-check a seal signature without trusting the site.
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256 } from '@noble/hashes/sha256';

export const CHAINS = 36, POS = 16, TARGET = 297, SALT = 21, EL = 23, PARAM = 18, PK = 41, SIG = 849;
const kv = (...parts) => { const h = keccak_256.create(); for (const p of parts) h.update(p); return h.digest(); };
const enc = new TextEncoder();
export const DOMAIN = enc.encode('WINTERMINT/SEAL/v1');

// Canonical seal message (wm-msg v1) -> sha256 digest.
export function messageDigest(programId, asset, nonce, action) {
  const parts = [DOMAIN, programId, asset, u64(nonce)];
  if (action.kind === 'transfer') parts.push(Uint8Array.of(1), action.newOwner, action.nextSeal);
  else parts.push(Uint8Array.of(2), u64(action.priceLamports), action.fallbackSeal);
  const msg = concat(parts);
  return { msg, digest: sha256(msg) };
}
function u64(n) { const a = new Uint8Array(8); new DataView(a.buffer).setBigUint64(0, BigInt(n), true); return a; }
function concat(a) { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length; } return out; }

// Construction 6 encode at leaf 0: 36 low-first nibbles of keccak(salt||P||tweak||msg), must sum to 297.
export function digits(salt, param, digest) {
  const tweak = Uint8Array.of(2, 0, 0, 0, 0);
  const d = kv(salt, param, tweak, digest);
  const x = []; for (let i = 0; i < CHAINS; i++) x.push((d[i >> 1] >> (4 * (i & 1))) & 15);
  return { x, sum: x.reduce((a, b) => a + b, 0) };
}

// Full verification. Returns details for display.
export function verify(sealPk, digest, sig) {
  if (sealPk.length !== PK || sig.length !== SIG || digest.length !== 32) return { ok: false, why: 'bad sizes' };
  const param = sealPk.slice(EL), salt = sig.slice(0, SALT), els = sig.slice(SALT);
  const { x, sum } = digits(salt, param, digest);
  if (sum !== TARGET) return { ok: false, why: 'digit sum ' + sum, x, sum, salt };
  const buf = new Uint8Array(PARAM + 7 + EL); buf.set(param, 0); buf[PARAM] = 0; // role chain, leaf 0 (be) = 0
  const ends = []; let steps = 0;
  for (let i = 0; i < CHAINS; i++) {
    buf[PARAM + 5] = i; buf.set(els.slice(i * EL, (i + 1) * EL), PARAM + 7);
    for (let k = x[i]; k < POS - 1; k++) { buf[PARAM + 6] = k + 1; const h = kv(buf); buf.set(h.slice(0, EL), PARAM + 7); steps++; }
    ends.push(buf.slice(PARAM + 7));
  }
  const leaf = kv(param, Uint8Array.of(1, 0, 0, 0, 0, 0), concat(ends)).slice(0, EL);
  const ok = leaf.every((b, i) => b === sealPk[i]);
  return { ok, x, sum, salt, leaf, steps };
}
