// Reads one NFT's seal history from the chain and re-verifies every seal signature in the browser.
import * as W from './wots.js';
const D = {
  mint: [206, 111, 1, 248, 5, 122, 55, 113], stage: [204, 156, 103, 37, 233, 249, 58, 84],
  exec: [53, 130, 47, 154, 227, 220, 122, 212], buy: [102, 6, 61, 18, 1, 218, 235, 234],
};
const is = (d, k) => D[k].every((x, i) => d[i] === x);
const rd = (d) => { let p = 8; const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return { b: (n) => { const s = d.slice(p, p + n); p += n; return s; }, u8: () => d[p++], u32: () => { const x = v.getUint32(p, true); p += 4; return x; }, u64: () => { const x = v.getBigUint64(p, true); p += 8; return x; } }; };

export async function sealHistory(C, bs58, asset) {
  const sp = C.sealPda(asset);
  const list = (await C.conn.getSignaturesForAddress(sp, { limit: 80 })).filter((s) => !s.err).reverse();
  const txs = [];
  for (let i = 0; i < list.length; i += 8) {
    const part = await Promise.all(list.slice(i, i + 8).map((s) => C.conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }).catch(() => null)));
    txs.push(...part);
  }
  const pid = C.PROGRAM_ID.toBytes(), assetB = asset.toBytes();
  const sealAt = {}; const events = []; let lastStage = null;
  txs.forEach((tx, i) => {
    if (!tx) return;
    const msg = tx.transaction.message;
    const keys = (msg.staticAccountKeys || msg.accountKeys).map((k) => k.toBase58 ? k.toBase58() : String(k));
    const ixs = msg.compiledInstructions || msg.instructions;
    for (const ix of ixs) {
      if (keys[ix.programIdIndex] !== C.PROGRAM_ID.toBase58()) continue;
      const d = typeof ix.data === 'string' ? bs58.decode(ix.data) : Uint8Array.from(ix.data);
      const base = { tx: list[i].signature, slot: tx.slot, time: tx.blockTime };
      if (is(d, 'mint')) { const seal = d.slice(8, 49); sealAt[0] = seal; events.push({ ...base, kind: 'mint', nonce: 0, seal }); }
      else if (is(d, 'stage')) {
        const r = rd(d); const nonce = r.u64(); const v = r.u8();
        const action = v === 0 ? { kind: 'transfer', newOwner: r.b(32), nextSeal: r.b(41) } : { kind: 'list', priceLamports: r.u64(), fallbackSeal: r.b(41) };
        const sig = r.b(r.u32());
        const { msg: m, digest } = W.messageDigest(pid, assetB, nonce, action);
        const signer = sealAt[Number(nonce)];
        const res = signer ? W.verify(signer, digest, sig) : null;
        const ev = { ...base, kind: 'stage', nonce: Number(nonce), action, sig, msgLen: m.length, digest, signer, res };
        events.push(ev); lastStage = ev;
      } else if (is(d, 'exec') && lastStage) {
        const next = lastStage.action.kind === 'transfer' ? lastStage.action.nextSeal : lastStage.action.fallbackSeal;
        sealAt[lastStage.nonce + 1] = next;
        events.push({ ...base, kind: 'execute', nonce: lastStage.nonce, action: lastStage.action.kind, installs: next });
        lastStage.executed = base;
      } else if (is(d, 'buy')) {
        const r = rd(d); const nonce = Number(r.u64()); const max = r.u64(); const seal = r.b(41);
        sealAt[nonce + 1] = seal; events.push({ ...base, kind: 'buy', nonce, max, installs: seal });
      }
    }
  });
  return { events, sealAt, sealPda: sp };
}
