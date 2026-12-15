// qumint verify: a read-only API that answers "does this wallet hold a sealed item?", plus Discord Linked Roles.
//
// It never holds keys and can't move anything. It reads the Qumint program's own seal accounts
// (not just Metaplex Core ownership), and proves wallet control with a free signed message.
//
// Cloudflare setup (see SETUP.md):
//   KV binding:  VERIFY
//   Secrets:     PROOF_KEY (random, 32+ chars)                      <- needed for signed checks
//                DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_BOT_TOKEN, ADMIN_KEY   <- Discord roles
//   Optional:    RPC_URL (default: public mainnet RPC; a private Helius/Triton URL is better)
//                FWD_KEY (shared with the qumint.fun/mcp PHP forwarder; lets it pass the caller's IP)
//   Cron:        0 * * * *   (hourly: keeps Discord roles in step when ducks are sold or bought)
//
// Routes (all JSON unless noted; GETs and /v1 POSTs allow any origin):
//   GET  /v1/health
//   GET  /v1/collections                      every Qumint collection (name, creator, minted, holders)
//   GET  /v1/collection/:col                  one collection + holder / Unbroken counts
//   GET  /v1/asset/:asset                     one NFT: owner, seal nonce, Unbroken, listed
//   GET  /v1/wallet/:wallet[?collection=]     what an ADDRESS holds (public chain data, "verified": false)
//   POST /v1/challenge {wallet}               the message to sign
//   POST /v1/verify {wallet,issued,nonce,signature[,collection]}   signed check -> holdings + 24h proof
//   GET  /v1/proof/:proof                     check a proof someone gave you (re-reads the chain)
//   GET  /                                    a small page to try the signed check (HTML)
//   GET  /discord/link                        Discord "Linked Roles" verification URL (HTML flow)
//   POST /discord/register                    one-time: tell Discord the role fields (Authorization: Bearer ADMIN_KEY)
//   POST /mcp                                 MCP server for AI agents (read-only tools; Streamable HTTP)
//   GET  /mcp/key                             builder API key page (tier = QUMINT vaulted: free / builder / pro)
//
// :col may be an address or a short name from COLLECTIONS ("quackers").

export const PROGRAM = 'A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ';
export const CORE = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
export const QUMINT = '6FZFK8MSmgfdrAjt7EhTVAZ5AKaeetbheQ6LyBHBHNSM';
export const QUMINT_DECIMALS = 6;
export const COLLECTIONS = { quackers: 'A6WrUf3uBVtE2pPL6nVtxGZMDCLYrUctFed6D9WZqnYz' };
// Test launches stay out of every list and count (same as the site's config "hide").
export const HIDE_CREATORS = ['2pB3srkHC7nXSuGR63geu8a3wBw65d8p9QygL4jbATnp'];

// Anchor account discriminators, base58 (sha256("account:<Name>")[0..8]).
const DISC = { SealState: 'R9pgAqeYvSt', Vault: 'cJJWPqNMczr', Launch: 'R7vQE78exjo' };
const SEAL_LEN = 41;
const VAULT_SIZE = 226;
const MEM_TTL = 60e3;      // in-memory snapshot: 1 minute
const KV_TTL = 300e3;      // shared snapshot in KV: 5 minutes
const CHALLENGE_TTL = 600; // signed message is good for 10 minutes
const PROOF_TTL = 86400;   // a proof is good for 24 hours
const MAX_WALLETS = 5;     // wallets per Discord account
const DISCORD = 'https://discord.com/api/v10';
const ROLE_FIELDS = [
  // Discord Linked Roles metadata. type 2 = "integer greater than or equal".
  { key: 'quackers', name: 'Quantum Quackers held', description: 'Sealed Quantum Quackers in your linked wallets', type: 2 },
  { key: 'sealed', name: 'Sealed items held', description: 'Sealed Qumint NFTs from any collection', type: 2 },
  { key: 'unbroken', name: 'Unbroken items held', description: 'Sealed NFTs whose first seal was never broken', type: 2 },
  { key: 'vaulted', name: 'QUMINT in Seal Vaults', description: 'Whole QUMINT tokens locked in Seal Vaults you own', type: 2 },
];

const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- base58 / base64 ----------
const A58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
// Byte-array base58 (fast enough for thousands of keys inside the free plan's CPU budget).
export function b58enc(bytes) {
  let zeros = 0; while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) { carry += digits[j] << 8; digits[j] = carry % 58; carry = (carry / 58) | 0; }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let s = '1'.repeat(zeros); for (let i = digits.length - 1; i >= 0; i--) s += A58[digits[i]];
  return s;
}
const A58MAP = new Int8Array(128).fill(-1); for (let i = 0; i < 58; i++) A58MAP[A58.charCodeAt(i)] = i;
export function b58dec(str) {
  str = String(str);
  let zeros = 0; while (zeros < str.length && str[zeros] === '1') zeros++;
  const bytes = [];
  for (let i = zeros; i < str.length; i++) {
    const c = str.charCodeAt(i); const v = c < 128 ? A58MAP[c] : -1;
    if (v < 0) throw new Error('bad base58');
    let carry = v;
    for (let j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 255; carry >>= 8; }
    while (carry) { bytes.push(carry & 255); carry >>= 8; }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i];
  return out;
}
const b64dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64udec = (s) => b64dec(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
export function isAddress(s) { try { return typeof s === 'string' && s.length >= 32 && s.length <= 44 && b58dec(s).length === 32; } catch { return false; } }

// ---------- little-endian reader ----------
// Collections and owners repeat a lot, so remember their base58 (keeps a snapshot build inside the CPU budget).
const KEYMEMO = new Map();
function keyOf(b) {
  const id = String.fromCharCode.apply(null, b);
  let k = KEYMEMO.get(id);
  if (!k) { k = b58enc(b); if (KEYMEMO.size > 20000) KEYMEMO.clear(); KEYMEMO.set(id, k); }
  return k;
}
class R {
  constructor(d, p = 0) { this.d = d; this.p = p; this.v = new DataView(d.buffer, d.byteOffset, d.byteLength); }
  key() { const k = keyOf(this.d.subarray(this.p, this.p + 32)); this.p += 32; return k; }
  u8() { return this.d[this.p++]; }
  u16() { const x = this.v.getUint16(this.p, true); this.p += 2; return x; }
  u32() { const x = this.v.getUint32(this.p, true); this.p += 4; return x; }
  u64() { const x = this.v.getBigUint64(this.p, true); this.p += 8; return x; }
  i64() { const x = this.v.getBigInt64(this.p, true); this.p += 8; return x; }
  skip(n) { this.p += n; return this; }
  str() { const n = this.u32(); if (n > 200 || this.p + n > this.d.length) throw new Error('short'); const s = dec.decode(this.d.subarray(this.p, this.p + n)); this.p += n; return s; }
}

// ---------- RPC ----------
async function rpc(env, method, params) {
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(env.RPC_URL || 'https://api.mainnet-beta.solana.com', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const j = await r.json();
      if (j.error) throw new Error('rpc ' + method + ': ' + (j.error.message || 'error'));
      return j.result;
    } catch (e) { last = e; }
  }
  throw last;
}
async function gpa(env, filters, dataSlice) {
  const cfg = { encoding: 'base64', commitment: 'confirmed', filters };
  if (dataSlice) cfg.dataSlice = dataSlice;
  const res = await rpc(env, 'getProgramAccounts', [PROGRAM, cfg]);
  return res.map((x) => ({ pubkey: x.pubkey, data: b64dec(x.account.data[0]), owner: x.account.owner }));
}
async function gma(env, keys, dataSlice) {
  const out = [];
  const chunks = []; for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
  const res = await Promise.all(chunks.map((c) => rpc(env, 'getMultipleAccounts', [c, { encoding: 'base64', commitment: 'confirmed', ...(dataSlice ? { dataSlice } : {}) }])));
  for (const r of res) for (const a of r.value) out.push(a ? { data: b64dec(a.data[0]), owner: a.owner } : null);
  return out;
}

// ---------- decoders (layouts from programs/wintermint/src lib.rs + token.rs) ----------
// SealState: disc 8 | asset 32 | collection 32 | current_seal 41 | nonce u64 | listed u8 | price u64 | seller 32 | bump | reward_debt u128
const SEAL_SLICE = { offset: 8, length: 32 + 32 + SEAL_LEN + 8 + 1 + 8 };
function decodeSealSlice(d) {
  const r = new R(d); const asset = r.key(); const collection = r.key(); r.skip(SEAL_LEN);
  const nonce = Number(r.u64()); const listed = r.u8() === 1;
  return { asset, collection, nonce, listed, priceLamports: listed && d.length >= r.p + 8 ? String(r.u64()) : null };
}
// Launch: disc 8 | creator 32 | collection 32 | price u64 | max_supply u32 | minted u32 | royalty u16 | name str ...
const LAUNCH_SLICE = { offset: 8, length: 32 + 32 + 8 + 4 + 4 + 2 + 4 + 32 };
function decodeLaunchSlice(d) {
  const r = new R(d); const creator = r.key(); const collection = r.key();
  const priceLamports = r.u64(); const maxSupply = r.u32(); const minted = r.u32(); r.u16();
  let name = ''; try { name = r.str(); } catch { /* sliced */ }
  return { creator, collection, priceLamports: String(priceLamports), maxSupply, minted, name };
}
// Vault (226 B): disc 8 | id 32 | opener 32 | owner 32 | mint 32 | seal 41 | nonce u64 | settled u64 | pending u64 | pending_since i64 | lock_until i64 | opened i64 | bump
function decodeVault(d) {
  if (d.length < VAULT_SIZE) return null;
  const r = new R(d, 40); const opener = r.key(); const owner = r.key(); const mint = r.key(); r.skip(SEAL_LEN);
  const nonce = Number(r.u64()); const settled = r.u64(); const pending = r.u64(); r.i64(); const lockUntil = Number(r.i64());
  return { opener, owner, mint, nonce, settled: String(settled), pending: String(pending), lockUntil };
}
// Metaplex Core asset: key u8 (1 = AssetV1) | owner 32 | update authority (u8 tag, + 32 if not None) | name str ...
const CORE_SLICE = { offset: 0, length: 1 + 32 + 1 + 32 + 4 + 40 };
function decodeCore(d) {
  if (!d || d.length < 33 || d[0] !== 1) return null;
  const r = new R(d, 1); const owner = r.key(); const ua = r.u8(); if (ua !== 0) r.skip(32);
  let name = ''; try { name = r.str(); } catch { /* sliced */ }
  return { owner, name };
}

// ---------- snapshot: every seal, its current owner, every launch, every vault ----------
// Shared by the API, the Discord refresh and (next) the Qumint MCP. Up to 5 minutes old.
let MEM = null;
export function _resetMemory() { MEM = null; }
export async function snapshot(env, { maxAgeMs = KV_TTL } = {}) {
  const now = Date.now();
  if (MEM && now - MEM.at < Math.min(MEM_TTL, maxAgeMs)) return MEM;
  if (env.VERIFY) {
    const k = await env.VERIFY.get('snap:v2', 'json').catch(() => null);
    if (k && now - k.at < maxAgeMs) { MEM = k; return k; }
  }
  const snap = await buildSnapshot(env);
  MEM = snap;
  if (env.VERIFY) await env.VERIFY.put('snap:v2', JSON.stringify(snap), { expirationTtl: 900 }).catch(() => {});
  return snap;
}
export async function buildSnapshot(env) {
  const [seals, launches, vaults] = await Promise.all([
    gpa(env, [{ memcmp: { offset: 0, bytes: DISC.SealState } }], SEAL_SLICE),
    gpa(env, [{ memcmp: { offset: 0, bytes: DISC.Launch } }], LAUNCH_SLICE),
    gpa(env, [{ dataSize: VAULT_SIZE }, { memcmp: { offset: 0, bytes: DISC.Vault } }]),
  ]);
  const L = {};
  for (const x of launches) {
    const l = decodeLaunchSlice(x.data);
    if (HIDE_CREATORS.includes(l.creator)) continue;
    L[l.collection] = { ...l, launch: x.pubkey };
  }
  const S = seals.map((x) => ({ seal: x.pubkey, ...decodeSealSlice(x.data) })).filter((s) => L[s.collection]);
  const cores = await gma(env, S.map((s) => s.asset), CORE_SLICE);
  const items = [];
  S.forEach((s, i) => {
    const a = cores[i];
    // Must be a real Core asset; a sealed NFT that was never found is skipped, never guessed.
    const c = a && a.owner === CORE ? decodeCore(a.data) : null;
    if (!c) return;
    items.push([s.asset, s.seal, s.collection, s.nonce, s.listed ? 1 : 0, c.owner, c.name, s.priceLamports]);
  });
  const V = [];
  for (const x of vaults) {
    const v = decodeVault(x.data);
    if (v && v.mint === QUMINT) V.push([x.pubkey, v.owner, v.settled, v.pending, v.lockUntil, v.nonce]);
  }
  return { at: Date.now(), items, launches: L, vaults: V };
}
const item = (t) => ({ asset: t[0], seal: t[1], collection: t[2], nonce: t[3], unbroken: t[3] === 0, listed: !!t[4], owner: t[5], name: t[6], priceLamports: t[7] || null });

export function resolveCollection(c) {
  if (!c) return null;
  const k = String(c).toLowerCase();
  if (COLLECTIONS[k]) return COLLECTIONS[k];
  if (isAddress(String(c))) return String(c);
  throw new HttpError(400, 'unknown collection: use an address or one of ' + Object.keys(COLLECTIONS).join(', '));
}
const aliasOf = (col) => Object.keys(COLLECTIONS).find((k) => COLLECTIONS[k] === col) || null;
const qumintUi = (raw) => {
  const s = String(raw).padStart(QUMINT_DECIMALS + 1, '0');
  const whole = s.slice(0, -QUMINT_DECIMALS); const frac = s.slice(-QUMINT_DECIMALS).replace(/0+$/, '');
  return frac ? whole + '.' + frac : whole;
};

// What a set of wallets holds, from the snapshot. `items` may be replaced by a live re-read.
export function holdingsOf(snap, wallets, { collection = null, items = null } = {}) {
  const W = new Set([].concat(wallets));
  const mine = (items || snap.items.map(item)).filter((x) => W.has(x.owner) && (!collection || x.collection === collection));
  const byCol = new Map();
  for (const x of mine) {
    if (!byCol.has(x.collection)) {
      const L = snap.launches[x.collection] || {};
      byCol.set(x.collection, { collection: x.collection, alias: aliasOf(x.collection), name: L.name || '', held: 0, unbroken: 0, items: [] });
    }
    const g = byCol.get(x.collection);
    g.held++; if (x.unbroken) g.unbroken++;
    g.items.push({ asset: x.asset, name: x.name, sealsBroken: x.nonce, unbroken: x.unbroken, listed: x.listed, owner: x.owner });
  }
  let settled = 0n, pending = 0n, lockedUntil = 0, n = 0;
  for (const v of snap.vaults) {
    if (!W.has(v[1])) continue;
    n++; settled += BigInt(v[2]); pending += BigInt(v[3]); lockedUntil = Math.max(lockedUntil, v[4]);
  }
  const total = settled + pending;
  return {
    wallets: [...W],
    holds: mine.length > 0,
    sealed: mine.length,
    unbroken: mine.filter((x) => x.unbroken).length,
    collections: [...byCol.values()],
    vault: { vaults: n, qumint: qumintUi(total), qumintRaw: String(total), settledRaw: String(settled), lockedUntil: lockedUntil || null },
    asOf: new Date(snap.at).toISOString(),
  };
}

// Re-read, right now, the NFTs the snapshot says these wallets hold (owner + seal), so a signed
// check never reports something already sold. NFTs bought in the last few minutes show up on the next snapshot.
export async function confirmHeld(env, snap, wallets) {
  const W = new Set([].concat(wallets));
  const cand = snap.items.map(item).filter((x) => W.has(x.owner));
  if (!cand.length) return [];
  const [cores, seals] = await Promise.all([
    gma(env, cand.map((x) => x.asset), CORE_SLICE),
    gma(env, cand.map((x) => x.seal), SEAL_SLICE),
  ]);
  const out = [];
  cand.forEach((x, i) => {
    const c = cores[i] && cores[i].owner === CORE ? decodeCore(cores[i].data) : null;
    const s = seals[i] && seals[i].owner === PROGRAM ? decodeSealSlice(seals[i].data) : null;
    if (!c || !s || s.asset !== x.asset || s.collection !== x.collection) return;
    out.push({ ...x, owner: c.owner, nonce: s.nonce, unbroken: s.nonce === 0, listed: s.listed, priceLamports: s.priceLamports });
  });
  return out;
}

export function collectionInfo(snap, col) {
  const L = snap.launches[col];
  if (!L) return null;
  const its = snap.items.map(item).filter((x) => x.collection === col);
  return {
    collection: col, alias: aliasOf(col), name: L.name, creator: L.creator, launch: L.launch,
    minted: L.minted, maxSupply: L.maxSupply, priceLamports: L.priceLamports,
    holders: new Set(its.map((x) => x.owner)).size, unbroken: its.filter((x) => x.unbroken).length,
    listed: its.filter((x) => x.listed).length, asOf: new Date(snap.at).toISOString(),
  };
}

// ---------- signed sign-in (stateless: the nonce is an HMAC, so no storage per check) ----------
async function hmac(env, data) {
  if (!env.PROOF_KEY || String(env.PROOF_KEY).length < 32) throw new HttpError(503, 'PROOF_KEY secret is not set (32+ characters)');
  const k = await crypto.subtle.importKey('raw', enc.encode('qumint-verify/' + env.PROOF_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}
export function signInMessage(site, wallet, purpose, issued, nonce) {
  return [
    'qumint verify', '',
    'Sign this free message to prove you own this wallet.',
    'It is not a transaction and it cannot move anything.', '',
    'Wallet: ' + wallet,
    'For: ' + purpose,
    'Site: ' + site,
    'Issued: ' + issued,
    'Nonce: ' + nonce,
  ].join('\n');
}
async function makeChallenge(env, site, wallet, purpose) {
  if (!isAddress(wallet)) throw new HttpError(400, 'wallet must be a Solana address');
  const issued = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
  const nonce = hex((await hmac(env, ['ch', site, wallet, purpose, issued].join('|'))).subarray(0, 16));
  return { wallet, purpose, issued, nonce, message: signInMessage(site, wallet, purpose, issued, nonce), expiresIn: CHALLENGE_TTL };
}
async function checkSignature(env, site, purpose, body) {
  const { wallet, issued, nonce, signature } = body || {};
  if (!isAddress(wallet)) throw new HttpError(400, 'wallet must be a Solana address');
  const t = Date.parse(issued);
  if (!issued || isNaN(t) || Date.now() - t > CHALLENGE_TTL * 1000 || t - Date.now() > 60e3) throw new HttpError(401, 'message expired: ask for a new one');
  const want = hex((await hmac(env, ['ch', site, wallet, purpose, issued].join('|'))).subarray(0, 16));
  if (nonce !== want) throw new HttpError(401, 'message was not issued by this server');
  let sig; try { sig = b58dec(signature); } catch { sig = null; }
  if (!sig || sig.length !== 64) throw new HttpError(400, 'signature must be base58, 64 bytes');
  const key = await crypto.subtle.importKey('raw', b58dec(wallet), { name: 'Ed25519' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, enc.encode(signInMessage(site, wallet, purpose, issued, nonce)));
  if (!ok) throw new HttpError(401, 'signature does not match this wallet');
  return wallet;
}
async function makeProof(env, wallet) {
  const now = Math.floor(Date.now() / 1000);
  const body = b64u(enc.encode(JSON.stringify({ v: 1, w: wallet, iat: now, exp: now + PROOF_TTL })));
  return body + '.' + b64u(await hmac(env, 'proof|' + body));
}
async function readProof(env, token) {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac) return null;
  const want = b64u(await hmac(env, 'proof|' + body));
  if (want.length !== mac.length) return null;
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ mac.charCodeAt(i);
  if (diff) return null;
  const c = JSON.parse(dec.decode(b64udec(body)));
  return c.exp > Date.now() / 1000 ? c : null;
}

// ---------- encrypted Discord session (lives in the page URL fragment, never stored) ----------
async function aes(env) {
  if (!env.PROOF_KEY) throw new HttpError(503, 'PROOF_KEY secret is not set');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('qumint-verify-session/' + env.PROOF_KEY));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function sealSession(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(env), enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return b64u(out);
}
async function openSession(env, s) {
  try {
    const b = b64udec(s);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, await aes(env), b.subarray(12));
    const o = JSON.parse(dec.decode(pt));
    if (o.until < Date.now()) throw 0;
    return o;
  } catch { throw new HttpError(401, 'Discord session expired: start again from Discord'); }
}

// ---------- Discord ----------
async function discordForm(env, params) {
  const r = await fetch(DISCORD + '/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, ...params }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) { const e = new HttpError(502, 'Discord sign-in failed: ' + (j.error_description || j.error || r.status)); e.code = j.error; throw e; }
  return { at: j.access_token, rt: j.refresh_token, exp: Date.now() + (j.expires_in || 604800) * 1000 };
}
export function roleValues(h, quackers = COLLECTIONS.quackers) {
  const q = h.collections.find((c) => c.collection === quackers);
  return {
    quackers: String(q ? q.held : 0),
    sealed: String(h.sealed),
    unbroken: String(h.unbroken),
    vaulted: String(BigInt(h.vault.qumintRaw) / 10n ** BigInt(QUMINT_DECIMALS)),
  };
}
const short = (w) => w.slice(0, 4) + '…' + w.slice(-4);
async function pushRole(env, token, wallets, values) {
  const r = await fetch(DISCORD + '/users/@me/applications/' + env.DISCORD_CLIENT_ID + '/role-connection', {
    method: 'PUT', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({
      platform_name: 'qumint',
      platform_username: wallets.length ? wallets.map(short).join(', ').slice(0, 100) : 'no wallet',
      metadata: values,
    }),
  });
  return r.status;
}
const valStr = (v) => ROLE_FIELDS.map((f) => v[f.key]).join(',');
async function saveLink(env, rec) {
  await env.VERIFY.put('dlink:' + rec.id, JSON.stringify(rec), { metadata: { w: rec.wallets, l: rec.last || '', e: rec.exp } });
}
async function dropLink(env, rec) {
  await env.VERIFY.delete('dlink:' + rec.id);
  for (const w of rec.wallets) { if ((await env.VERIFY.get('dw:' + w)) === rec.id) await env.VERIFY.delete('dw:' + w); }
}
// Refresh one linked Discord account: new token if needed, then push its current role values.
async function refreshLink(env, rec, snap, { force = false } = {}) {
  const values = roleValues(holdingsOf(snap, rec.wallets));
  const s = valStr(values);
  let changed = false;
  if (rec.exp - Date.now() < 2 * 86400e3) {
    try { Object.assign(rec, await discordForm(env, { grant_type: 'refresh_token', refresh_token: rec.rt })); changed = true; }
    catch (e) { if (e.code === 'invalid_grant') { await dropLink(env, rec); return 'dropped'; } return 'error'; }
  }
  if (force || s !== rec.last) {
    const st = await pushRole(env, rec.at, rec.wallets, values);
    if (st === 401 || st === 403) { await dropLink(env, rec); return 'dropped'; }
    if (st >= 200 && st < 300) { rec.last = s; changed = true; }
  }
  if (changed) await saveLink(env, rec);
  return changed ? 'updated' : 'same';
}
// Hourly: walk linked accounts (KV key metadata holds wallets + last values, so unchanged ones cost nothing).
export async function refreshAll(env, budget = 30) {
  if (!env.VERIFY || !env.DISCORD_CLIENT_ID) return { skipped: true };
  const snap = await snapshot(env);
  const cursor = (await env.VERIFY.get('cron:cursor')) || undefined;
  const page = await env.VERIFY.list({ prefix: 'dlink:', cursor, limit: 1000 });
  const done = { checked: 0, updated: 0, dropped: 0 };
  let ranOut = false;
  for (const k of page.keys) {
    const m = k.metadata || {};
    const s = valStr(roleValues(holdingsOf(snap, m.w || [])));
    done.checked++;
    if (s === m.l && m.e - Date.now() > 2 * 86400e3) continue;
    if (budget < 2) { ranOut = true; break; }
    budget -= 2;
    const rec = await env.VERIFY.get(k.name, 'json');
    if (!rec) continue;
    const r = await refreshLink(env, rec, snap);
    if (r === 'updated') done.updated++; else if (r === 'dropped') done.dropped++;
  }
  // Finished this page? Move on next hour (or start over). Ran out of budget? Same page again next hour.
  if (!ranOut) {
    if (page.list_complete) { if (cursor) await env.VERIFY.delete('cron:cursor'); } else await env.VERIFY.put('cron:cursor', page.cursor);
  }
  return done;
}

// ---------- HTTP ----------
export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization' };
const json = (o, status = 200, extra = {}) => new Response(JSON.stringify(o, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra } });
const html = (body, status = 200, extra = {}) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', ...extra } });
async function bodyOf(req) { try { return await req.json(); } catch { throw new HttpError(400, 'body must be JSON'); } }
const cookie = (req, name) => { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]*)')); return m ? m[1] : null; };

// qumint.fun/mcp forwarder (PHP on the site host). It proves itself with the FWD_KEY secret,
// then the caller's IP (for rate limits) and the public origin come from its headers.
const FWD_ORIGINS = ['https://qumint.fun'];
const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]{2,45})$/;
function forwarded(env, req) {
  const k = req.headers.get('x-qumint-fwd-key');
  if (!k || !env.FWD_KEY || k.length !== env.FWD_KEY.length) return null;
  let diff = 0; for (let i = 0; i < k.length; i++) diff |= k.charCodeAt(i) ^ env.FWD_KEY.charCodeAt(i);
  if (diff) return null;
  const ip = req.headers.get('x-qumint-fwd-ip') || '';
  const origin = req.headers.get('x-qumint-fwd-origin') || '';
  return { ip: IP_RE.test(ip) ? ip : 'fwd', origin: FWD_ORIGINS.includes(origin) ? origin : null };
}
const FWD = new WeakMap(); // request -> forwarder info
const callerIp = (req) => (FWD.has(req) ? FWD.get(req).ip : req.headers.get('cf-connecting-ip') || 'anon');

async function handle(req, env) {
  const url = new URL(req.url);
  const fwd = forwarded(env, req);
  if (fwd) FWD.set(req, fwd);
  const site = (fwd && fwd.origin) || url.origin;
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const parts = p.split('/').filter(Boolean);
  if (p === '/mcp') return mcpHttp(req, env, site);
  if (p === '/mcp/key' && req.method === 'GET') return html(PAGE_MCPKEY);
  if (p === '/mcp/key/challenge' && req.method === 'POST') return json(await makeChallenge(env, site, (await bodyOf(req)).wallet, KEY_PURPOSE));
  if (p === '/mcp/key' && req.method === 'POST') {
    const wallet = await checkSignature(env, site, KEY_PURPOSE, await bodyOf(req));
    const vaulted = vaultedWhole(await snapshot(env), wallet);
    return json({ ...(await makeMcpKey(env, wallet)), wallet, tier: tierFor(vaulted).name, vaultedQumint: vaulted, use: 'Authorization: Bearer <key> on POST ' + site + '/mcp/' });
  }
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (p === '/' && req.method === 'GET') return html(PAGE_CHECK);
  if (p === '/v1/health') return json({ ok: true, program: PROGRAM, signedChecks: !!env.PROOF_KEY, discord: !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET), kv: !!env.VERIFY });

  if (req.method === 'GET' && parts[0] === 'v1') {
    const snap = await snapshot(env);
    if (p === '/v1/collections') return json({ collections: Object.keys(snap.launches).map((c) => collectionInfo(snap, c)), asOf: new Date(snap.at).toISOString() });
    if (parts[1] === 'collection' && parts[2]) {
      const c = collectionInfo(snap, resolveCollection(parts[2]));
      return c ? json(c) : json({ error: 'not a Qumint collection' }, 404);
    }
    if (parts[1] === 'asset' && parts[2]) {
      if (!isAddress(parts[2])) throw new HttpError(400, 'asset must be an address');
      const t = snap.items.find((x) => x[0] === parts[2]);
      if (!t) return json({ asset: parts[2], sealed: false, note: 'not a sealed Qumint NFT (or minted in the last few minutes)' }, 404);
      const x = item(t);
      return json({ ...x, sealed: true, sealsBroken: x.nonce, collectionName: (snap.launches[x.collection] || {}).name || '', asOf: new Date(snap.at).toISOString() });
    }
    if (parts[1] === 'wallet' && parts[2]) {
      if (!isAddress(parts[2])) throw new HttpError(400, 'wallet must be a Solana address');
      return json({ verified: false, note: 'public chain data for this address. Use POST /v1/verify to prove the caller owns it.', ...holdingsOf(snap, parts[2], { collection: resolveCollection(url.searchParams.get('collection')) }) });
    }
    if (parts[1] === 'proof' && parts[2]) {
      const c = await readProof(env, parts[2]);
      if (!c) return json({ valid: false }, 401);
      const items = await confirmHeld(env, snap, c.w);
      return json({ valid: true, wallet: c.w, signedAt: new Date(c.iat * 1000).toISOString(), expires: new Date(c.exp * 1000).toISOString(),
        ...holdingsOf(snap, c.w, { collection: resolveCollection(url.searchParams.get('collection')), items }) });
    }
  }
  if (req.method === 'POST' && p === '/v1/challenge') {
    const b = await bodyOf(req);
    return json(await makeChallenge(env, site, b.wallet, 'check'));
  }
  if (req.method === 'POST' && p === '/v1/verify') {
    const b = await bodyOf(req);
    const wallet = await checkSignature(env, site, 'check', b);
    const snap = await snapshot(env);
    const items = await confirmHeld(env, snap, wallet);
    return json({ verified: true, proof: await makeProof(env, wallet), ...holdingsOf(snap, wallet, { collection: resolveCollection(b.collection), items }) });
  }

  // ----- Discord Linked Roles -----
  if (parts[0] === 'discord') {
    if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET || !env.VERIFY) throw new HttpError(503, 'Discord is not set up on this Worker yet');
    const redirect = site + '/discord/callback';
    if (p === '/discord/link' && req.method === 'GET') {
      const state = hex(crypto.getRandomValues(new Uint8Array(16)));
      const q = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: 'role_connections.write identify', state, prompt: 'consent' });
      return new Response(null, { status: 302, headers: { location: 'https://discord.com/oauth2/authorize?' + q, 'set-cookie': `qv_state=${state}; Path=/discord; Max-Age=900; HttpOnly; Secure; SameSite=Lax` } });
    }
    if (p === '/discord/callback' && req.method === 'GET') {
      const state = url.searchParams.get('state');
      if (!state || state !== cookie(req, 'qv_state')) return html(page('Link expired', '<p>This link expired. Go back to Discord and start again.</p>'), 400);
      if (!url.searchParams.get('code')) return html(page('Cancelled', '<p>Discord sign-in was cancelled. You can close this page.</p>'), 400);
      const t = await discordForm(env, { grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: redirect });
      const me = await (await fetch(DISCORD + '/users/@me', { headers: { authorization: 'Bearer ' + t.at } })).json();
      if (!me || !me.id) throw new HttpError(502, 'could not read your Discord account');
      const s = await sealSession(env, { id: me.id, name: me.username || me.id, ...t, until: Date.now() + 20 * 60e3 });
      return new Response(null, { status: 302, headers: { location: site + '/discord/connect#s=' + s, 'set-cookie': 'qv_state=; Path=/discord; Max-Age=0; HttpOnly; Secure; SameSite=Lax' } });
    }
    if (p === '/discord/connect' && req.method === 'GET') return html(PAGE_DISCORD);
    if (p === '/discord/status' && req.method === 'POST') {
      const ses = await openSession(env, (await bodyOf(req)).s);
      const rec = await env.VERIFY.get('dlink:' + ses.id, 'json');
      return json({ discord: ses.name, wallets: rec ? rec.wallets : [], max: MAX_WALLETS });
    }
    if (p === '/discord/challenge' && req.method === 'POST') {
      const b = await bodyOf(req);
      const ses = await openSession(env, b.s);
      return json(await makeChallenge(env, site, b.wallet, 'discord @' + ses.name + ' (' + ses.id + ')'));
    }
    if (p === '/discord/finish' && req.method === 'POST') {
      const b = await bodyOf(req);
      const ses = await openSession(env, b.s);
      const wallet = await checkSignature(env, site, 'discord @' + ses.name + ' (' + ses.id + ')', b);
      const rec = (await env.VERIFY.get('dlink:' + ses.id, 'json')) || { id: ses.id, wallets: [] };
      Object.assign(rec, { name: ses.name, at: ses.at, rt: ses.rt, exp: ses.exp });
      if (!rec.wallets.includes(wallet)) {
        if (rec.wallets.length >= MAX_WALLETS) throw new HttpError(400, `up to ${MAX_WALLETS} wallets per Discord account`);
        rec.wallets.push(wallet);
      }
      const snap = await snapshot(env);
      // One wallet counts for one Discord account: linking it here unlinks it from anyone else.
      const prev = await env.VERIFY.get('dw:' + wallet);
      if (prev && prev !== ses.id) {
        const old = await env.VERIFY.get('dlink:' + prev, 'json');
        if (old) { old.wallets = old.wallets.filter((w) => w !== wallet); await refreshLink(env, old, snap, { force: true }); }
      }
      await env.VERIFY.put('dw:' + wallet, ses.id);
      const items = await confirmHeld(env, snap, rec.wallets);
      const h = holdingsOf(snap, rec.wallets, { items });
      const values = roleValues(h);
      const st = await pushRole(env, rec.at, rec.wallets, values);
      if (st < 200 || st >= 300) throw new HttpError(502, 'Discord refused the role update (' + st + '). Try again from Discord.');
      rec.last = valStr(values);
      await saveLink(env, rec);
      return json({ ok: true, discord: ses.name, wallets: rec.wallets, roles: values, holdings: h });
    }
    if (p === '/discord/remove' && req.method === 'POST') {
      const b = await bodyOf(req);
      const ses = await openSession(env, b.s);
      const rec = await env.VERIFY.get('dlink:' + ses.id, 'json');
      if (!rec) return json({ ok: true, wallets: [] });
      Object.assign(rec, { at: ses.at, rt: ses.rt, exp: ses.exp });
      rec.wallets = rec.wallets.filter((w) => w !== b.wallet);
      if ((await env.VERIFY.get('dw:' + b.wallet)) === ses.id) await env.VERIFY.delete('dw:' + b.wallet);
      await refreshLink(env, rec, await snapshot(env), { force: true });
      return json({ ok: true, wallets: rec.wallets });
    }
    if (p === '/discord/register' && req.method === 'POST') {
      if (!env.ADMIN_KEY || req.headers.get('authorization') !== 'Bearer ' + env.ADMIN_KEY) return json({ error: 'not allowed' }, 401);
      if (!env.DISCORD_BOT_TOKEN) throw new HttpError(503, 'DISCORD_BOT_TOKEN secret is not set');
      const r = await fetch(DISCORD + '/applications/' + env.DISCORD_CLIENT_ID + '/role-connections/metadata', {
        method: 'PUT', headers: { authorization: 'Bot ' + env.DISCORD_BOT_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(ROLE_FIELDS),
      });
      return json({ status: r.status, discord: await r.json().catch(() => null) }, r.ok ? 200 : 502);
    }
  }
  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) {
      const status = e instanceof HttpError ? e.status : 502;
      return json({ error: e instanceof HttpError ? e.message : 'upstream error, try again in a minute' }, status);
    }
  },
  async scheduled(_ev, env, ctx) { ctx.waitUntil(refreshAll(env).catch(() => {})); },
};

// ---------- MCP (Model Context Protocol) over HTTP: read-only tools for any AI agent ----------
// Endpoint: POST /mcp (Streamable HTTP, stateless JSON responses). No keys, nothing can move.
// Writes (launch, mint, send, list, buy) need the person's own seal words, so they live in the
// local signer (qumint-mcp/local), which runs on the person's computer.
// ---------- builder tiers: vault QUMINT for higher MCP limits ----------
// A builder signs a free message with their wallet and gets an API key (90 days). On every call the
// tier is read from that wallet's QUMINT in Seal Vaults (snapshot, up to 5 min old), so withdrawing
// drops the tier. Same thresholds as the vault fee tiers. Counts are per Worker instance (soft limits).
export const MCP_TIERS = [
  { name: 'pro', minQumint: 1_000_000, perMin: 1200, listings: 200 },
  { name: 'builder', minQumint: 250_000, perMin: 300, listings: 200 },
  { name: 'free', minQumint: 0, perMin: 30, listings: 50 },
];
const KEY_TTL = 90 * 86400;
const KEY_PURPOSE = 'qumint MCP builder key';
async function makeMcpKey(env, wallet) {
  const now = Math.floor(Date.now() / 1000);
  const body = b64u(enc.encode(JSON.stringify({ v: 1, w: wallet, iat: now, exp: now + KEY_TTL })));
  return { key: 'qmk_' + body + '.' + b64u(await hmac(env, 'mcpkey|' + body)), expires: new Date((now + KEY_TTL) * 1000).toISOString() };
}
async function readMcpKey(env, token) {
  const t = String(token || '');
  if (!t.startsWith('qmk_')) return null;
  const [body, mac] = t.slice(4).split('.');
  if (!body || !mac) return null;
  const want = b64u(await hmac(env, 'mcpkey|' + body));
  if (want.length !== mac.length) return null;
  let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ mac.charCodeAt(i);
  if (diff) return null;
  try { const c = JSON.parse(dec.decode(b64udec(body))); return c.exp > Date.now() / 1000 && isAddress(c.w) ? c : null; } catch { return null; }
}
export function vaultedWhole(snap, wallet) {
  let raw = 0n; for (const v of snap.vaults) if (v[1] === wallet) raw += BigInt(v[2]) + BigInt(v[3]);
  return Number(raw / 10n ** BigInt(QUMINT_DECIMALS));
}
export function tierFor(vaulted) { return MCP_TIERS.find((t) => vaulted >= t.minQumint); }
const RATE = new Map(); // id -> { start, n }
export function _resetRate() { RATE.clear(); }
function overLimit(id, perMin) {
  const now = Date.now(); let r = RATE.get(id);
  if (!r || now - r.start >= 60e3) { r = { start: now, n: 0 }; RATE.set(id, r); if (RATE.size > 50000) RATE.clear(); }
  r.n++;
  return r.n > perMin ? Math.ceil((r.start + 60e3 - now) / 1000) : 0;
}
async function mcpCaller(env, req) {
  const auth = req.headers.get('authorization') || '';
  if (!auth) {
    const ip = callerIp(req);
    return { tier: MCP_TIERS[MCP_TIERS.length - 1], id: 'ip:' + ip, wallet: null, vaulted: 0 };
  }
  const c = await readMcpKey(env, auth.replace(/^Bearer\s+/i, ''));
  if (!c) throw new HttpError(401, 'that API key is not valid or has expired: get a new one at /mcp/key');
  const vaulted = vaultedWhole(await snapshot(env), c.w);
  return { tier: tierFor(vaulted), id: 'w:' + c.w, wallet: c.w, vaulted };
}
const tierInfo = (who) => ({
  tier: who.tier.name, callsPerMinute: who.tier.perMin, wallet: who.wallet, vaultedQumint: who.vaulted,
  tiers: MCP_TIERS.map((t) => ({ tier: t.name, vaultQumint: t.minQumint, callsPerMinute: t.perMin })).reverse(),
  howToUpgrade: 'vault QUMINT at qumint.fun/#/token, then get an API key at /mcp/key (sign a free message) and send it as "Authorization: Bearer <key>"',
});

const MCP_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MCP_VERSION = '1.0.0';
const sol9 = (l) => { if (l == null) return null; const s = String(l).padStart(10, '0'); const f = s.slice(-9).replace(/0+$/, ''); return s.slice(0, -9) + (f ? '.' + f : ''); };
const mstr = (description) => ({ type: 'string', description });
const mobj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const MRO = { readOnlyHint: true, openWorldHint: true };
export const MCP_TOOLS = [
  { name: 'qumint_about', title: 'What Qumint is', inputSchema: mobj({}),
    description: 'Explains Qumint sealed NFTs (seals, Unbroken, vaults), the fees, and how an agent can act (the local signer). Call this first if you are new to Qumint.' },
  { name: 'qumint_tier', title: 'My limits', inputSchema: mobj({}),
    description: 'Your access tier on this server (free, builder or pro), your calls per minute, and how vaulting QUMINT raises them.' },
  { name: 'qumint_collections', title: 'List collections', inputSchema: mobj({}),
    description: 'Every Qumint collection: name, address, mint price, minted / supply, holders, Unbroken and listed counts.' },
  { name: 'qumint_collection', title: 'One collection', inputSchema: mobj({ collection: mstr('collection address, or "quackers"') }, ['collection']),
    description: 'One collection with holders, Unbroken count, listings and floor price.' },
  { name: 'qumint_check_seal', title: 'Check a sealed NFT', inputSchema: mobj({ asset: mstr('the NFT (asset) address') }, ['asset']),
    description: 'Live check of one NFT: is it sealed by Qumint, who owns it, how many seals were broken (0 = Unbroken), is it listed and for how much.' },
  { name: 'qumint_wallet', title: 'What a wallet holds', inputSchema: mobj({ wallet: mstr('Solana wallet address'), collection: mstr('optional collection address or "quackers"') }, ['wallet']),
    description: 'Sealed NFTs and Seal Vault QUMINT held by a wallet address (public chain data, re-read live; this does not prove who controls the wallet).' },
  { name: 'qumint_vaults', title: 'Seal Vaults', inputSchema: mobj({ wallet: mstr('optional wallet address; without it, totals for all vaults') }),
    description: 'QUMINT locked in Seal Vaults: for one wallet, or totals across Qumint.' },
  { name: 'qumint_listings', title: 'NFTs for sale', inputSchema: mobj({ collection: mstr('optional collection address or "quackers"') }),
    description: 'Sealed NFTs for sale on qumint.fun, cheapest first (up to 50; 200 for builder and pro tiers).' },
].map((t) => ({ ...t, annotations: { title: t.title, ...MRO } }));
const MCP_INSTRUCTIONS = 'Qumint (qumint.fun) is a Solana launchpad for sealed NFTs: each NFT is frozen and moves only with a one-time, hash-based (quantum-resistant) seal signature from its owner\'s seed. This server is read-only and holds no keys. Data can be up to 5 minutes old except qumint_check_seal and qumint_wallet, which re-read the chain. To launch, mint, send, list or buy, the person runs the Qumint local signer (an MCP server on their own computer) and approves each action there.';

async function mcpTool(env, name, a = {}, who = { tier: MCP_TIERS[MCP_TIERS.length - 1], wallet: null, vaulted: 0 }) {
  if (name === 'qumint_tier') return tierInfo(who);
  const snap = await snapshot(env);
  const L = snap.launches;
  if (name === 'qumint_about') return {
    what: 'Sealed NFTs on Solana. Every NFT is permanently frozen; only its seal can move it. A seal is a one-time Winternitz (hash-based) signature key derived from the owner\'s 24-word seed, separate from the wallet key. Each action breaks the current seal for good and installs the next one.',
    terms: { unbroken: 'the first seal is intact: never sold, sent or listed', sealsBroken: 'how many seals the NFT has used (its nonce)', sealVault: 'QUMINT locked under a seal; vault holders get lower platform fees' },
    honesty: 'quantum-resistant ownership, not quantum-proof: Solana itself still uses Ed25519 for wallets and transactions.',
    program: PROGRAM, qumintToken: QUMINT, site: 'https://qumint.fun',
    act: 'Writes need the local signer: an MCP server that runs on the person\'s computer, keeps the seed encrypted there, and asks the person to type "confirm" on a local page for every action. The AI never sees the seed or signs seals.',
    collections: Object.keys(L).length, sealedNfts: snap.items.length, asOf: new Date(snap.at).toISOString(),
  };
  if (name === 'qumint_collections') return { collections: Object.keys(L).map((c) => ({ ...collectionInfo(snap, c), priceSol: sol9(L[c].priceLamports), site: 'https://qumint.fun/#/mint/' + c })).sort((x, y) => y.minted - x.minted), asOf: new Date(snap.at).toISOString() };
  if (name === 'qumint_collection') {
    const col = resolveCollection(a.collection); const c = collectionInfo(snap, col);
    if (!c) throw new HttpError(404, 'not a Qumint collection');
    const listed = snap.items.map(item).filter((x) => x.collection === col && x.listed && x.priceLamports).sort((x, y) => (BigInt(x.priceLamports) < BigInt(y.priceLamports) ? -1 : 1));
    return { ...c, priceSol: sol9(c.priceLamports), floorSol: listed.length ? sol9(listed[0].priceLamports) : null, site: 'https://qumint.fun/#/mint/' + col };
  }
  if (name === 'qumint_check_seal') {
    if (!isAddress(a.asset)) throw new HttpError(400, 'asset must be an address');
    const t = snap.items.find((x) => x[0] === a.asset);
    if (!t) return { asset: a.asset, sealed: false, note: 'not a sealed Qumint NFT (or minted in the last few minutes)' };
    const x = item(t);
    const [cores, seals] = await Promise.all([gma(env, [x.asset], CORE_SLICE), gma(env, [x.seal], SEAL_SLICE)]);
    const c = cores[0] && cores[0].owner === CORE ? decodeCore(cores[0].data) : null;
    const s = seals[0] && seals[0].owner === PROGRAM ? decodeSealSlice(seals[0].data) : null;
    if (!c || !s || s.asset !== x.asset) return { asset: a.asset, sealed: false, note: 'the seal account no longer matches; treat as not sealed' };
    return { asset: x.asset, sealed: true, name: x.name, owner: c.owner, collection: x.collection, collectionName: (L[x.collection] || {}).name || '',
      sealsBroken: s.nonce, unbroken: s.nonce === 0, listed: s.listed, priceSol: s.listed ? sol9(s.priceLamports) : null, live: true, site: 'https://qumint.fun/#/nft/' + x.asset };
  }
  if (name === 'qumint_wallet') {
    if (!isAddress(a.wallet)) throw new HttpError(400, 'wallet must be a Solana address');
    const items = await confirmHeld(env, snap, a.wallet);
    return { verified: false, note: 'public chain data for this address; it does not prove who controls it', ...holdingsOf(snap, a.wallet, { collection: resolveCollection(a.collection), items }) };
  }
  if (name === 'qumint_vaults') {
    const V = a.wallet ? snap.vaults.filter((v) => v[1] === a.wallet) : snap.vaults;
    if (a.wallet && !isAddress(a.wallet)) throw new HttpError(400, 'wallet must be a Solana address');
    const tot = V.reduce((n, v) => n + BigInt(v[2]) + BigInt(v[3]), 0n);
    return { wallet: a.wallet || null, vaults: a.wallet ? V.map((v) => ({ vault: v[0], qumint: qumintUi(BigInt(v[2]) + BigInt(v[3])), lockedUntil: v[4] > 0 ? new Date(v[4] * 1000).toISOString() : null, sealsBroken: v[5] })) : undefined,
      count: V.length, owners: new Set(V.map((v) => v[1])).size, totalQumint: qumintUi(tot), asOf: new Date(snap.at).toISOString() };
  }
  if (name === 'qumint_listings') {
    const col = a.collection ? resolveCollection(a.collection) : null;
    const ls = snap.items.map(item).filter((x) => x.listed && x.priceLamports && (!col || x.collection === col)).sort((x, y) => (BigInt(x.priceLamports) < BigInt(y.priceLamports) ? -1 : 1)).slice(0, who.tier.listings);
    return { listings: ls.map((x) => ({ asset: x.asset, name: x.name, collection: x.collection, priceSol: sol9(x.priceLamports), seller: x.owner, sealsBroken: x.nonce, site: 'https://qumint.fun/#/nft/' + x.asset })), asOf: new Date(snap.at).toISOString() };
  }
  throw new HttpError(400, 'unknown tool ' + name);
}
async function mcpOne(env, m, who) {
  const isReq = m && m.id !== undefined && m.id !== null;
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return { jsonrpc: '2.0', id: isReq ? m.id : null, error: { code: -32600, message: 'invalid request' } };
  const p = m.params || {};
  if (m.method === 'initialize') return { jsonrpc: '2.0', id: m.id, result: { protocolVersion: MCP_PROTOCOLS.includes(p.protocolVersion) ? p.protocolVersion : MCP_PROTOCOLS[0],
    capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'qumint', title: 'Qumint (read-only)', version: MCP_VERSION }, instructions: MCP_INSTRUCTIONS } };
  if (!isReq) return null; // notifications (initialized, cancelled, ...) need no answer
  if (m.method === 'ping') return { jsonrpc: '2.0', id: m.id, result: {} };
  if (m.method === 'tools/list') return { jsonrpc: '2.0', id: m.id, result: { tools: MCP_TOOLS } };
  if (m.method === 'tools/call') {
    const wait = overLimit(who.id, who.tier.perMin);
    if (wait) return { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: `rate limit: ${who.tier.perMin} tool calls per minute on the ${who.tier.name} tier. try again in ${wait}s, or vault QUMINT for a higher tier (call qumint_tier)`, data: { retryAfter: wait, tier: who.tier.name } } };
    try {
      const out = await mcpTool(env, p.name, p.arguments || {}, who);
      return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false } };
    } catch (e) {
      return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'Error: ' + (e instanceof HttpError ? e.message : 'the chain could not be read just now; try again in a minute') }], isError: true } };
    }
  }
  return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'method not found: ' + m.method } };
}
const MCP_CORS = { ...CORS, 'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version, mcp-session-id, last-event-id', 'access-control-expose-headers': 'mcp-session-id' };
async function mcpHttp(req, env, site) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: MCP_CORS });
  if (req.method === 'GET' && !(req.headers.get('accept') || '').includes('text/event-stream')) {
    return html(page('Qumint MCP', `<p>This is the read-only Qumint MCP server. Add <code>${site}/mcp/</code> to your AI app as a remote MCP server (Streamable HTTP).</p>`));
  }
  if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: { allow: 'POST, OPTIONS', ...MCP_CORS } });
  let body; try { body = await req.json(); } catch { return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }), { status: 400, headers: { 'content-type': 'application/json', ...MCP_CORS } }); }
  const batch = Array.isArray(body);
  if (batch && body.length > 20) return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batch too large' } }), { status: 400, headers: { 'content-type': 'application/json', ...MCP_CORS } });
  let who;
  try { who = await mcpCaller(env, req); }
  catch (e) { return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: e instanceof HttpError ? e.message : 'could not check the API key, try again' } }), { status: e instanceof HttpError ? e.status : 502, headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer', ...MCP_CORS } }); }
  const res = (await Promise.all((batch ? body : [body]).map((m) => mcpOne(env, m, who)))).filter(Boolean);
  if (!res.length) return new Response(null, { status: 202, headers: MCP_CORS });
  return new Response(JSON.stringify(batch ? res : res[0]), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...MCP_CORS } });
}

// ---------- pages ----------
function page(title, body, script = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · qumint_</title><style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;
background:radial-gradient(1200px 600px at 20% -10%,#3a2a6b55,transparent),#16132a;color:#e9e6f5;
font:15px/1.55 "Martian Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
main{width:min(560px,92vw);padding:28px;border:1px solid #ffffff1a;border-radius:16px;background:#ffffff08}
h1{font-size:20px;margin:0 0 6px}h1 b{color:#9b7bf0}.m{color:#a9a3c4}button{font:inherit;cursor:pointer;margin:6px 6px 0 0;
padding:10px 14px;border-radius:10px;border:1px solid #9b7bf066;background:#9b7bf022;color:#e9e6f5}button:hover{background:#9b7bf044}
button[disabled]{opacity:.5;cursor:default}.ok{color:#7be0a6}.bad{color:#f08a9b}pre{white-space:pre-wrap;word-break:break-all;
font-size:12px;background:#0006;padding:10px;border-radius:10px;max-height:320px;overflow:auto}a{color:#b9a3ff}
li{margin:4px 0}code{font-size:12px}</style></head><body><main><h1>qumint<b>_</b> ${title}</h1>${body}</main>
<script>${WALLET_JS}${script}</script></body></html>`;
}
const WALLET_JS = `
const A='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(b){let n=0n;for(const x of b)n=n*256n+BigInt(x);let s='';while(n>0n){s=A[Number(n%58n)]+s;n/=58n}for(const x of b){if(x)break;s='1'+s}return s}
const $=(id)=>document.getElementById(id);
function providers(){const w=[];if(window.phantom&&window.phantom.solana)w.push(['Phantom',window.phantom.solana]);
if(window.solflare)w.push(['Solflare',window.solflare]);if(window.backpack)w.push(['Backpack',window.backpack]);
if(!w.length&&window.solana)w.push(['Wallet',window.solana]);return w}
async function connectWith(p){const r=await p.connect();const k=(r&&r.publicKey)||p.publicKey;if(!k)throw new Error('wallet did not share an address');return k.toString()}
async function signWith(p,msg){const r=await p.signMessage(new TextEncoder().encode(msg),'utf8');const s=r&&r.signature?r.signature:r;return b58(new Uint8Array(s))}
async function post(path,body){const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const j=await r.json().catch(()=>({error:'bad reply'}));if(!r.ok)throw new Error(j.error||('error '+r.status));return j}
function walletButtons(el,onPick){const ps=providers();el.innerHTML='';
if(!ps.length){const u=encodeURIComponent(location.href),o=encodeURIComponent(location.origin);
el.innerHTML='<p class="m">No Solana wallet found in this browser. Open this page inside your wallet app:</p>'+
'<a href="https://phantom.app/ul/browse/'+u+'?ref='+o+'">open in Phantom</a> · <a href="https://solflare.com/ul/v1/browse/'+u+'?ref='+o+'">open in Solflare</a>';return}
for(const [n,p] of ps){const b=document.createElement('button');b.textContent='connect '+n;b.onclick=()=>onPick(p,b);el.appendChild(b)}}
function esc(s){return String(s).replace(/[&<>"]/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
`;
const PAGE_CHECK = page('verify', `
<p class="m">Prove you hold a sealed item. You sign a free message; nothing is sent from your wallet.</p>
<div id="w"></div><p id="st" class="m"></p><div id="out"></div>`, `
walletButtons($('w'),async(p,b)=>{try{b.disabled=true;$('st').textContent='connecting…';
const wallet=await connectWith(p);const ch=await post('/v1/challenge',{wallet});
$('st').textContent='sign the message in your wallet…';const signature=await signWith(p,ch.message);
const r=await post('/v1/verify',{wallet,issued:ch.issued,nonce:ch.nonce,signature});
$('st').innerHTML=r.holds?'<span class="ok">verified: you hold '+r.sealed+' sealed item(s), '+r.unbroken+' Unbroken</span>':'<span class="bad">verified wallet, but it holds no sealed items</span>';
$('out').innerHTML=r.collections.map(c=>'<p><b>'+esc(c.name)+'</b>: '+c.held+' held, '+c.unbroken+' Unbroken</p>').join('')+
'<p>QUMINT in Seal Vaults: '+esc(r.vault.qumint)+'</p><pre>'+esc(JSON.stringify(r,null,2))+'</pre>'}
catch(e){$('st').innerHTML='<span class="bad">'+esc(e.message)+'</span>';b.disabled=false}});`);
const PAGE_MCPKEY = page('MCP builder key', `
<p class="m">Get an API key for the Qumint MCP server. You sign a free message; nothing is sent from your wallet.
Your limits follow the QUMINT in your Seal Vaults: 250,000+ = builder (300 calls/min), 1,000,000+ = pro (1,200/min), otherwise free (30/min).</p>
<div id="w"></div><p id="st" class="m"></p><div id="out"></div>`, `
walletButtons($('w'),async(p,b)=>{try{b.disabled=true;$('st').textContent='connecting…';
const wallet=await connectWith(p);const ch=await post('/mcp/key/challenge',{wallet});
$('st').textContent='sign the message in your wallet…';const signature=await signWith(p,ch.message);
const r=await post('/mcp/key',{wallet,issued:ch.issued,nonce:ch.nonce,signature});
$('st').innerHTML='<span class="ok">tier: '+esc(r.tier)+' ('+esc(r.vaultedQumint)+' QUMINT vaulted). key valid until '+esc(r.expires.slice(0,10))+'</span>';
$('out').innerHTML='<p>Keep this key private. Anyone with it gets this wallet\'s tier (it can\'t move anything).</p><pre>'+esc(r.key)+'</pre><p class="m">Send it as <code>Authorization: Bearer &lt;key&gt;</code> to <code>'+esc(location.origin)+'/mcp/</code>.</p>';b.disabled=false}
catch(e){$('st').innerHTML='<span class="bad">'+esc(e.message)+'</span>';b.disabled=false}});`);
const PAGE_DISCORD = page('discord roles', `
<p class="m">Link a wallet to <b id="who">your Discord</b>. You sign a free message; nothing is sent from your wallet.
Your roles follow what the wallet holds and update every hour.</p>
<div id="linked"></div><div id="w"></div><p id="st" class="m"></p>`, `
const s=new URLSearchParams(location.hash.slice(1)).get('s');
function showLinked(ws){$('linked').innerHTML=ws.length?'<p>Linked wallets:</p><ul>'+ws.map(w=>'<li><code>'+esc(w)+'</code> <button data-w="'+esc(w)+'">remove</button></li>').join('')+'</ul>':'';
for(const b of $('linked').querySelectorAll('button'))b.onclick=async()=>{b.disabled=true;try{const r=await post('/discord/remove',{s,wallet:b.dataset.w});showLinked(r.wallets);$('st').textContent='removed. Discord updates in a moment.'}catch(e){$('st').innerHTML='<span class="bad">'+esc(e.message)+'</span>'}}}
if(!s){$('st').innerHTML='<span class="bad">Start from Discord: Server menu → Linked Roles → qumint.</span>'}
else{post('/discord/status',{s}).then(r=>{$('who').textContent='@'+r.discord;showLinked(r.wallets)}).catch(e=>{$('st').innerHTML='<span class="bad">'+esc(e.message)+'</span>'});
walletButtons($('w'),async(p,b)=>{try{b.disabled=true;$('st').textContent='connecting…';
const wallet=await connectWith(p);const ch=await post('/discord/challenge',{s,wallet});
$('st').textContent='sign the message in your wallet…';const signature=await signWith(p,ch.message);
const r=await post('/discord/finish',{s,wallet,issued:ch.issued,nonce:ch.nonce,signature});showLinked(r.wallets);
$('st').innerHTML='<span class="ok">done. Quantum Quackers: '+r.roles.quackers+' · sealed: '+r.roles.sealed+' · Unbroken: '+r.roles.unbroken+' · vaulted QUMINT: '+r.roles.vaulted+'</span><br>You can go back to Discord. To add another wallet, switch accounts in your wallet and connect again.';b.disabled=false}
catch(e){$('st').innerHTML='<span class="bad">'+esc(e.message)+'</span>';b.disabled=false}})}`);
