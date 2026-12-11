// Allowlist: a list of (wallet, mints) pairs, committed on-chain as a Merkle root.
// Same tree as programs/wintermint/src/rules.rs: leaf = sha256(0x00 || wallet || u16 LE),
// node = sha256(0x01 || smaller || larger); leaves sorted, an odd one is carried up.
import { C } from './lib.js';
const { PublicKey } = C;

const sha = async (parts) => {
  const n = parts.reduce((a, p) => a + p.length, 0); const b = new Uint8Array(n); let o = 0;
  for (const p of parts) { b.set(p, o); o += p.length; }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', b));
};
const cmp = (a, b) => { for (let i = 0; i < 32; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
export const leaf = (wallet, n) => sha([Uint8Array.of(0), wallet.toBytes(), Uint8Array.of(n & 255, (n >> 8) & 255)]);
const parent = (a, b) => (cmp(a, b) <= 0 ? sha([Uint8Array.of(1), a, b]) : sha([Uint8Array.of(1), b, a]));

// text: one wallet per line, optionally "wallet, 3" (or tab / space). -> { entries:[{wallet,n}], bad:[line], dupes }
export function parse(text, defaultN = 1) {
  const map = new Map(); const bad = []; let dupes = 0;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const [w, c] = line.split(/[\s,;]+/);
    let pk; try { pk = new PublicKey(w); } catch { if (!/^wallet$/i.test(w)) bad.push(line); continue; }
    const n = c === undefined || c === '' ? defaultN : Number(c);
    if (!Number.isInteger(n) || n < 1 || n > 65535) { bad.push(line); continue; }
    const k = pk.toBase58();
    if (map.has(k)) dupes++;
    map.set(k, Math.max(map.get(k) || 0, n));
  }
  return { entries: [...map].map(([w, n]) => ({ wallet: new PublicKey(w), n })), bad, dupes };
}

// The program accepts proofs of up to 13 steps (a longer one does not fit in a transaction): 2^13 wallets.
export const MAX_WALLETS = 8192;
export async function build(entries) {
  if (entries.length > MAX_WALLETS) throw new Error(`an allowlist can hold up to ${MAX_WALLETS} wallets (this one has ${entries.length}).`);
  const leaves = await Promise.all(entries.map((e) => leaf(e.wallet, e.n)));
  const levels = [[...leaves].sort(cmp)];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1]; const next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? await parent(cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  const root = levels[levels.length - 1][0] || new Uint8Array(32);
  return {
    root, levels,
    proof(l) {
      let i = levels[0].findIndex((x) => cmp(x, l) === 0); if (i < 0) return null;
      const out = [];
      for (const lv of levels.slice(0, -1)) { if ((i ^ 1) < lv.length) out.push(lv[i ^ 1]); i >>= 1; }
      return out;
    },
  };
}
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
// public file: anyone can rebuild the tree from it and check it against the on-chain root
export const toJson = (entries, root) => JSON.stringify({ qumint_allowlist: 1, root: hex(root), wallets: entries.map((e) => [e.wallet.toBase58(), e.n]) });

// Fetch the public list, check it against the on-chain root, find this wallet. -> {n, proof} | null
export async function lookup(listJson, rootOnChain, wallet) {
  const ents = (listJson.wallets || []).map(([w, n]) => ({ wallet: new PublicKey(w), n: Number(n) }));
  const t = await build(ents);
  if (cmp(t.root, rootOnChain) !== 0) throw new Error("the allowlist file doesn't match the on-chain allowlist");
  const e = ents.find((x) => x.wallet.equals(wallet)); if (!e) return { n: 0, proof: null, total: ents.length };
  return { n: e.n, proof: t.proof(await leaf(e.wallet, e.n)), total: ents.length };
}
