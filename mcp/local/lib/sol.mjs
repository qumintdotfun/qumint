// Minimal Solana client with no npm packages: base58, ed25519 keys, program addresses (PDAs),
// legacy transactions, and JSON-RPC. Byte layouts follow @solana/web3.js 1.x and are cross-checked
// against the Rust solana SDK by test/vectors (see test/README).
import crypto from 'node:crypto';

// ---------- base58 ----------
const A58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const A58MAP = new Int8Array(128).fill(-1); for (let i = 0; i < 58; i++) A58MAP[A58.charCodeAt(i)] = i;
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
export const hex = (u8) => Buffer.from(u8).toString('hex');
export const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------- public keys ----------
// A key is a 32-byte Uint8Array; addresses are base58 strings at the edges.
export function key(x) {
  if (x instanceof Uint8Array && x.length === 32) return x;
  if (x && x.bytes instanceof Uint8Array) return x.bytes;
  let b; try { b = b58dec(String(x).trim()); } catch { b = null; }
  if (!b || b.length !== 32) throw new Error(`not a Solana address: ${String(x).slice(0, 60)}`);
  return b;
}
export const addr = (k) => b58enc(key(k));
export function isAddress(s) { try { key(s); return true; } catch { return false; } }

export const SYSTEM = key('11111111111111111111111111111111');
export const COMPUTE_BUDGET = key('ComputeBudget111111111111111111111111111111');

// ---------- ed25519 ----------
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
export function keypairFromSeed(seed32) {
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed32)]), format: 'der', type: 'pkcs8' });
  const pub = new Uint8Array(crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32));
  return { publicKey: pub, secretKey: Uint8Array.from([...seed32, ...pub]), _priv: priv };
}
export const keypairFromSecret = (sk64) => {
  const kp = keypairFromSeed(Uint8Array.from(sk64).slice(0, 32));
  if (!eq(kp.publicKey, Uint8Array.from(sk64).slice(32, 64))) throw new Error('secret key does not match its public key');
  return kp;
};
export const newKeypair = () => keypairFromSeed(crypto.randomBytes(32));
export const signBytes = (kp, msg) => new Uint8Array(crypto.sign(null, Buffer.from(msg), kp._priv));

// Is a 32-byte string a point on the ed25519 curve? (curve25519-dalek CompressedEdwardsY::decompress
// is_some(): y is reduced mod p, and a square root of (y^2-1)/(d*y^2+1) must exist.)
const P = 2n ** 255n - 19n;
const D = (-121665n * inv(121666n)) % P + P;
const SQRT_M1 = pow(2n, (P - 1n) / 4n);
function mod(a) { const r = a % P; return r < 0n ? r + P : r; }
function pow(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; }
function inv(a) { return pow(a, P - 2n); }
export function isOnCurve(bytes) {
  let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  y = mod(y);
  const y2 = mod(y * y), u = mod(y2 - 1n), v = mod(D * y2 + 1n);
  // sqrt_ratio_i: x = u v^3 (u v^7)^((p-5)/8); valid if v x^2 == u or == -u
  const v3 = mod(v * v * v), v7 = mod(v3 * v3 * v);
  const x = mod(u * v3 * pow(u * v7, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 === u) return true;
  if (vx2 === mod(-u)) return true; // x * sqrt(-1) is the root
  return u === 0n; // (only reached when u == 0 and v x^2 == 0, i.e. y = +-1)
}
void SQRT_M1;

const sha256 = (...parts) => new Uint8Array(crypto.createHash('sha256').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest());
const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress');
export function createProgramAddress(seeds, programId) {
  const h = sha256(...seeds, key(programId), PDA_MARKER);
  if (isOnCurve(h)) throw new Error('invalid seeds: address on curve');
  return h;
}
export function findProgramAddress(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    try { return [createProgramAddress([...seeds, Uint8Array.of(bump)], programId), bump]; } catch { /* next bump */ }
  }
  throw new Error('no program address found');
}

// ---------- transactions (legacy) ----------
// ix = { programId: key, keys: [{ pubkey, isSigner, isWritable }], data: Uint8Array }
export const meta = (pubkey, isSigner, isWritable) => ({ pubkey: key(pubkey), isSigner, isWritable });
function shortvec(n) { const out = []; for (;;) { let b = n & 0x7f; n >>= 7; if (n) { out.push(b | 0x80); } else { out.push(b); return out; } } }

// Same account ordering as the Rust SDK (solana-message CompiledKeys): fee payer first, then
// signer+writable, signer+readonly, writable, readonly, each group sorted by key bytes.
// Duplicates are merged (signer/writable OR-ed).
export function compileMessage(feePayer, ixs, blockhash) {
  const metas = new Map();
  const add = (pk, s, w) => {
    const id = b58enc(pk); const m = metas.get(id);
    if (m) { m.isSigner ||= s; m.isWritable ||= w; } else metas.set(id, { pubkey: pk, isSigner: s, isWritable: w, order: metas.size });
  };
  add(key(feePayer), true, true);
  for (const ix of ixs) { for (const k of ix.keys) add(key(k.pubkey), k.isSigner, k.isWritable); }
  for (const ix of ixs) add(key(ix.programId), false, false);
  const payerId = b58enc(key(feePayer));
  const list = [...metas.values()].sort((a, b) => {
    if (b58enc(a.pubkey) === payerId) return -1; if (b58enc(b.pubkey) === payerId) return 1;
    const ra = (a.isSigner ? 0 : 2) + (a.isWritable ? 0 : 1), rb = (b.isSigner ? 0 : 2) + (b.isWritable ? 0 : 1);
    return ra - rb || Buffer.compare(Buffer.from(a.pubkey), Buffer.from(b.pubkey));
  });
  const idx = new Map(list.map((m, i) => [b58enc(m.pubkey), i]));
  const nSig = list.filter((m) => m.isSigner).length;
  const nRoSigned = list.filter((m) => m.isSigner && !m.isWritable).length;
  const nRoUnsigned = list.filter((m) => !m.isSigner && !m.isWritable).length;
  const out = [nSig, nRoSigned, nRoUnsigned, ...shortvec(list.length)];
  for (const m of list) out.push(...m.pubkey);
  out.push(...key(blockhash));
  out.push(...shortvec(ixs.length));
  for (const ix of ixs) {
    out.push(idx.get(b58enc(key(ix.programId))));
    out.push(...shortvec(ix.keys.length), ...ix.keys.map((k) => idx.get(b58enc(key(k.pubkey)))));
    out.push(...shortvec(ix.data.length), ...ix.data);
  }
  return { message: Uint8Array.from(out), signers: list.slice(0, nSig).map((m) => m.pubkey) };
}

// Sign with every keypair needed (each signer must be in `keypairs`). Returns the wire bytes.
export function buildTx(feePayer, ixs, blockhash, keypairs) {
  const { message, signers } = compileMessage(feePayer, ixs, blockhash);
  const sigs = signers.map((pk) => {
    const kp = keypairs.find((k) => eq(k.publicKey, pk));
    if (!kp) throw new Error('missing signer ' + b58enc(pk));
    return signBytes(kp, message);
  });
  return Uint8Array.from([...shortvec(sigs.length), ...sigs.flatMap((s) => [...s]), ...message]);
}
// Unsigned wire bytes (zero signatures) for simulation.
export function unsignedTx(feePayer, ixs, blockhash) {
  const { message, signers } = compileMessage(feePayer, ixs, blockhash);
  return Uint8Array.from([...shortvec(signers.length), ...new Array(64 * signers.length).fill(0), ...message]);
}
export const txSize = (feePayer, ixs, nSigners) => compileMessage(feePayer, ixs, SYSTEM).message.length + 1 + 64 * nSigners;
export const MAX_TX = 1232;

export const cuLimitIx = (units) => ({ programId: COMPUTE_BUDGET, keys: [], data: Uint8Array.of(2, units & 255, (units >>> 8) & 255, (units >>> 16) & 255, (units >>> 24) & 255) });
export function cuPriceIx(microLamports) {
  const d = new Uint8Array(9); d[0] = 3; new DataView(d.buffer).setBigUint64(1, BigInt(microLamports), true);
  return { programId: COMPUTE_BUDGET, keys: [], data: d };
}
export function ixTransferSol(from, to, lamports) {
  const d = new Uint8Array(12); const v = new DataView(d.buffer); v.setUint32(0, 2, true); v.setBigUint64(4, BigInt(lamports), true);
  return { programId: SYSTEM, keys: [meta(from, true, true), meta(to, false, true)], data: d };
}

// ---------- JSON-RPC ----------
export class Rpc {
  constructor(url, fetchImpl = globalThis.fetch) { this.url = url; this.fetch = fetchImpl; this.id = 0; }
  async call(method, params = []) {
    let last;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }) });
        if (r.status === 429) { last = new Error('the RPC is rate-limiting (429). set a private RPC URL in config.json'); await sleep(800 * (i + 1)); continue; }
        const j = await r.json();
        if (j.error) { const e = new Error(`rpc ${method}: ${j.error.message || 'error'}`); e.rpc = j.error; throw e; }
        return j.result;
      } catch (e) { if (e.rpc) throw e; last = e; await sleep(300 * (i + 1)); }
    }
    throw last;
  }
  async account(k, opts = {}) {
    const r = await this.call('getAccountInfo', [addr(k), { encoding: 'base64', commitment: 'confirmed', ...opts }]);
    return r && r.value ? toAcc(r.value) : null;
  }
  async accounts(keys, opts = {}) {
    const out = [];
    for (let i = 0; i < keys.length; i += 100) {
      const r = await this.call('getMultipleAccounts', [keys.slice(i, i + 100).map(addr), { encoding: 'base64', commitment: 'confirmed', ...opts }]);
      for (const a of r.value) out.push(a ? toAcc(a) : null);
    }
    return out;
  }
  async programAccounts(programId, filters, opts = {}) {
    const r = await this.call('getProgramAccounts', [addr(programId), { encoding: 'base64', commitment: 'confirmed', filters, ...opts }]);
    return r.map((x) => ({ pubkey: key(x.pubkey), ...toAcc(x.account) }));
  }
  async balance(k) { return BigInt((await this.call('getBalance', [addr(k), { commitment: 'confirmed' }])).value); }
  async blockhash() { const r = await this.call('getLatestBlockhash', [{ commitment: 'confirmed' }]); return r.value; }
  async rentMin(size) { return BigInt(await this.call('getMinimumBalanceForRentExemption', [size])); }
  async simulate(wire) {
    const r = await this.call('simulateTransaction', [Buffer.from(wire).toString('base64'), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }]);
    return r.value;
  }
  async send(wire) {
    return this.call('sendTransaction', [Buffer.from(wire).toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]);
  }
  // Wait until confirmed, or until the blockhash expires. Returns { ok, err }.
  async confirm(sig, lastValidBlockHeight, timeoutMs = 90_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const r = await this.call('getSignatureStatuses', [[sig], { searchTransactionHistory: false }]).catch(() => null);
      const s = r && r.value && r.value[0];
      if (s && s.err) return { ok: false, err: s.err };
      if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return { ok: true };
      if (lastValidBlockHeight) {
        const h = await this.call('getBlockHeight', [{ commitment: 'confirmed' }]).catch(() => 0);
        if (h > lastValidBlockHeight) return { ok: false, err: 'expired (blockhash too old, nothing happened)' };
      }
      await sleep(1500);
    }
    return { ok: false, err: 'not confirmed in time; check the signature on an explorer before retrying' };
  }
}
function toAcc(v) { return { data: new Uint8Array(Buffer.from(v.data[0], 'base64')), owner: key(v.owner), lamports: BigInt(v.lamports) }; }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Simulate, add a compute-unit limit from what it really used, sign, send, confirm.
// Returns { signature } or throws an Error whose .logs carries the program logs.
export async function sendIxs(rpc, payer, ixs, extraSigners = [], { priorityMicroLamports = 0 } = {}) {
  const signers = [payer, ...extraSigners];
  const bh0 = await rpc.blockhash();
  const sim = await rpc.simulate(unsignedTx(payer.publicKey, ixs, bh0.blockhash));
  if (sim.err) {
    const e = new Error('the transaction would fail: ' + JSON.stringify(sim.err) + explainLogs(sim.logs));
    e.logs = sim.logs; e.simErr = sim.err; throw e;
  }
  let final = ixs;
  if (sim.unitsConsumed > 0) {
    const pre = [cuLimitIx(Math.min(1_400_000, Math.ceil(sim.unitsConsumed * 1.25) + 10_000))];
    if (priorityMicroLamports > 0) pre.push(cuPriceIx(priorityMicroLamports));
    if (txSize(payer.publicKey, [...pre, ...ixs], signers.length) <= MAX_TX) final = [...pre, ...ixs];
  }
  const bh = await rpc.blockhash();
  const wire = buildTx(payer.publicKey, final, bh.blockhash, signers);
  if (wire.length > MAX_TX) throw new Error(`transaction too large (${wire.length} bytes)`);
  const signature = await rpc.send(wire);
  const c = await rpc.confirm(signature, bh.lastValidBlockHeight);
  if (!c.ok) { const e = new Error(`transaction ${signature} failed: ${typeof c.err === 'string' ? c.err : JSON.stringify(c.err)}`); e.signature = signature; throw e; }
  return { signature };
}
function explainLogs(logs) {
  if (!logs || !logs.length) return '';
  const m = logs.filter((l) => /Error|failed|AnchorError|insufficient/i.test(l)).slice(-3);
  return m.length ? ' | ' + m.join(' | ') : '';
}
