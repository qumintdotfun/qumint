// Upload art to Arweave through Turbo (ar.io), straight from the creator's browser.
// No Qumint server. Files are signed by a throwaway "upload key" kept in this browser,
// so the wallet isn't asked to sign every file. Storage the free tier doesn't cover is
// paid in SOL from the creator's wallet in ONE transaction, credited to that upload key.
// Data items follow ANS-104 with the Solana signature type Turbo uses (type 4).
import { ed25519 } from '@noble/curves/ed25519';

// Real Arweave on both. The ar.io test sandbox accepts uploads but doesn't serve them back,
// so testnet uses the real service's free tier and can't pay (devnet SOL isn't money).
const TURBO = { upload: 'https://upload.ardrive.io', pay: 'https://payment.ardrive.io', gateway: 'https://arweave.net' };
const DEVNET = { ...TURBO, canPay: false };
const MAINNET = { ...TURBO, canPay: true };
export const cfg = (cluster) => (cluster === 'mainnet-beta' ? MAINNET : DEVNET);

const te = new TextEncoder();
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const sha = async (alg, b) => new Uint8Array(await crypto.subtle.digest(alg, b));
const hexOf = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const b64url = (b) => {
  let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const b58 = (b) => {
  let n = 0n; for (const x of b) n = n * 256n + BigInt(x);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x) break; s = '1' + s; }
  return s;
};

async function deepHash(d) {
  if (Array.isArray(d)) {
    let acc = await sha('SHA-384', cat(te.encode('list'), te.encode(String(d.length))));
    for (const c of d) acc = await sha('SHA-384', cat(acc, await deepHash(c)));
    return acc;
  }
  const tag = cat(te.encode('blob'), te.encode(String(d.byteLength)));
  return sha('SHA-384', cat(await sha('SHA-384', tag), await sha('SHA-384', d)));
}

// Avro long (zigzag varint) and the ANS-104 tag block.
function avroLong(n) {
  let m = n >= 0 ? n * 2 : -n * 2 - 1;
  const out = [];
  do { let b = m % 128; m = Math.floor(m / 128); if (m) b |= 0x80; out.push(b); } while (m);
  return Uint8Array.from(out);
}
function encodeTags(tags) {
  if (!tags.length) return new Uint8Array(0);
  const parts = [avroLong(tags.length)];
  for (const { name, value } of tags) {
    const n = te.encode(name), v = te.encode(value);
    parts.push(avroLong(n.length), n, avroLong(v.length), v);
  }
  parts.push(avroLong(0));
  return cat(...parts);
}
const u64le = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };

// The upload key: random, local, only ever holds storage credits.
export function uploadKey() {
  let hex = localStorage.getItem('qumint.upkey');
  if (!hex || hex.length !== 64) {
    hex = hexOf(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem('qumint.upkey', hex);
  }
  const secret = Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
  const pub = ed25519.getPublicKey(secret);
  return { secret, pub, address: b58(pub) };
}

// -> { id, bytes } : a signed ANS-104 data item.
export async function makeItem(data, contentType, key, extraTags = []) {
  const tags = encodeTags([{ name: 'Content-Type', value: contentType }, { name: 'App-Name', value: 'qumint' }, ...extraTags]);
  const anchor = crypto.getRandomValues(new Uint8Array(32));
  const sigType = 4;
  const sigData = await deepHash([te.encode('dataitem'), te.encode('1'), te.encode(String(sigType)), key.pub, new Uint8Array(0), anchor, tags, data]);
  const signature = ed25519.sign(te.encode(hexOf(sigData)), key.secret);
  const bytes = cat(Uint8Array.from([sigType, 0]), signature, key.pub, Uint8Array.from([0]), Uint8Array.from([1]), anchor,
    u64le(extraTags.length + 2), u64le(tags.length), tags, data);
  return { id: b64url(await sha('SHA-256', signature)), bytes };
}

class NeedFunds extends Error {}

async function postItem(c, item) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(`${c.upload}/v1/tx/solana`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: item.bytes, credentials: 'omit' });
    } catch (e) { if (attempt < 3) { await sleep(1500 * (attempt + 1)); continue; } throw new Error('could not reach the arweave upload service'); }
    if (r.ok || r.status === 202) return;
    if (r.status === 402) throw new NeedFunds('not enough storage credit');
    if (r.status >= 500 && attempt < 3) { await sleep(1500 * (attempt + 1)); continue; }
    throw new Error(`arweave upload refused (${r.status}): ${(await r.text()).slice(0, 160)}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function info(c) {
  const [u, p] = await Promise.all([fetch(`${c.upload}/info`).then((r) => r.json()), fetch(`${c.pay}/v1/info`).then((r) => r.json())]);
  return { freeItem: Number(u.freeUploadLimitBytes || 0), depositTo: p.addresses?.solana };
}
// Storage price in lamports for items larger than the free limit (with a 10% cushion).
export async function quote(c, sizes) {
  const { freeItem } = await info(c);
  const paid = sizes.filter((s) => s > freeItem).reduce((a, b) => a + b + 1100, 0);
  if (!paid) return { lamports: 0n, paidBytes: 0 };
  const [w, s] = await Promise.all([
    fetch(`${c.pay}/v1/price/bytes/${paid}`).then((r) => r.json()),
    fetch(`${c.pay}/v1/price/solana/1000000000`).then((r) => r.json()),
  ]);
  const lam = (BigInt(w.winc) * 1_000_000_000n * 11n) / (BigInt(s.winc) * 10n) + 1n;
  return { lamports: lam, paidBytes: paid };
}
async function balanceWinc(c, address) {
  const r = await fetch(`${c.pay}/v1/account/balance/solana?address=${address}`);
  if (!r.ok) return 0n;
  const j = await r.json();
  return BigInt(j.winc || j.effectiveBalance || 0);
}

// Uploads a list of { name, data: Uint8Array, type } with progress. pay(lamports, depositTo, memo)
// must send SOL from the creator's wallet and return the tx signature. -> Map name -> id.
export async function uploadAll(c, files, { say = () => {}, pay } = {}) {
  const key = uploadKey();
  const ids = new Map();
  let doneBytes = 0;
  const total = files.reduce((n, f) => n + f.data.length, 0) || 1;
  const pending = [...files];
  let funded = false, stop = false;
  const worker = async () => {
    while (pending.length && !stop) {
      const f = pending.shift();
      const item = await makeItem(f.data, f.type, key);
      try { await postItem(c, item); }
      catch (e) { pending.unshift(f); stop = true; throw e; }
      ids.set(f.name, item.id);
      doneBytes += f.data.length;
      say(`uploading to arweave… ${Math.round((doneBytes / total) * 100)}% (${ids.size} / ${files.length} files)`);
    }
  };
  for (;;) {
    stop = false;
    const res = await Promise.allSettled(Array.from({ length: Math.min(4, files.length) }, worker));
    const bad = res.find((r) => r.status === 'rejected');
    if (!bad) return ids;
    {
      const e = bad.reason;
      if (!(e instanceof NeedFunds)) throw e;
      if (funded || !pay) throw new Error('the storage credit ran out. try again, or connect a wallet to pay for storage.');
      funded = true;
      // the free allowance is used up or these files are over the free size: price all that's left
      const left = pending.map((f) => f.data.length + 1100);
      const [w, s] = await Promise.all([
        fetch(`${c.pay}/v1/price/bytes/${left.reduce((a, b) => a + b, 0)}`).then((r) => r.json()),
        fetch(`${c.pay}/v1/price/solana/1000000000`).then((r) => r.json()),
      ]);
      const need = (BigInt(w.winc) * 1_000_000_000n * 12n) / (BigInt(s.winc) * 10n) + 10_000n;
      const { depositTo } = await info(c);
      say(`storage for the rest costs about ${(Number(need) / 1e9).toFixed(4)} SOL. confirm in your wallet…`);
      const sig = await pay(need, depositTo, 'turboCreditDestinationAddress=' + key.address);
      say('payment sent. waiting for storage credit…');
      await fetch(`${c.pay}/v1/account/balance/solana`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tx_id: sig }) }).catch(() => {});
      for (let i = 0; i < 60 && (await balanceWinc(c, key.address)) === 0n; i++) await sleep(3000);
    }
  }
}

export async function uploadManifest(c, paths, indexPath) {
  const key = uploadKey();
  const m = { manifest: 'arweave/paths', version: '0.2.0', index: { path: indexPath }, paths: {} };
  for (const [p, id] of paths) m.paths[p] = { id };
  const item = await makeItem(te.encode(JSON.stringify(m)), 'application/x.arweave-manifest+json', key);
  await postItem(c, item);
  return item.id;
}
export const url = (c, id, path = '') => `${c.gateway}/${id}${path ? '/' + path : ''}`;
