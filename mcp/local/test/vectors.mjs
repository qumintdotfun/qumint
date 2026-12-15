// Cross-check: the signer's own transaction bytes and program addresses must equal what the
// Rust Solana SDK makes from the same inputs. Usage:
//   node test/vectors.mjs spec > spec.json
//   <rust vec tool> < spec.json > rust.json
//   node test/vectors.mjs check rust.json
import fs from 'node:fs';
import { keypairFromSeed, buildTx, addr, b58enc, findProgramAddress, hex } from '../lib/sol.mjs';
import { Qumint } from '../lib/qumint.mjs';

const seed = (n) => Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n * 13) & 255);
const kp = (n) => keypairFromSeed(seed(n));
const PROGRAM = 'A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ';
const q = new Qumint(null, PROGRAM);
const payer = kp(1), collection = kp(2), asset = kp(3), other = kp(4);
const BH = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const sealBytes = (n) => Uint8Array.from({ length: 41 }, (_, i) => (i + n) & 255);
const platform = { buyback: other.publicKey, treasury: kp(5).publicKey, feeBps: 150, treasuryShareBps: 6000, saleFeeBps: 150 };
const launch = { collection: collection.publicKey, creator: kp(6).publicKey, royaltyBps: 600, holderShareBps: 0 };
const sealState = { asset: asset.publicKey, collection: collection.publicKey, nonce: 3n, seller: kp(7).publicKey, priceLamports: 5n };

const cases = [
  { name: 'create_launch + set_mint_rules', ixs: [q.ixCreateLaunch(payer.publicKey, collection.publicKey, { name: 'test launch', uri: 'https://example.com/test/', priceLamports: 50_000_000n, maxSupply: 500, royaltyBps: 600, holderShareBps: 0 }), q.ixSetMintRules(payer.publicKey, q.launchPda(collection.publicKey), 1_800_000_000, 20)], signers: [payer, collection] },
  { name: 'mint_sealed', ixs: [q.ixMintSealed(payer.publicKey, launch, asset.publicKey, platform, sealBytes(0))], signers: [payer, asset] },
  { name: 'stage_intent transfer', ixs: [q.ixStage(payer.publicKey, asset.publicKey, 3n, { kind: 'transfer', newOwner: other.publicKey, nextSeal: sealBytes(4) }, new Uint8Array(849).fill(9))], signers: [payer] },
  { name: 'stage_intent list', ixs: [q.ixStage(payer.publicKey, asset.publicKey, 3n, { kind: 'list', priceLamports: 123456789n, fallbackSeal: sealBytes(4) }, new Uint8Array(849).fill(7))], signers: [payer] },
  { name: 'execute_intent (owner == executor)', ixs: [q.ixExecute(payer.publicKey, payer.publicKey, sealState, other.publicKey, payer.publicKey)], signers: [payer] },
  { name: 'buy (creator == seller dup)', ixs: [q.ixBuy(payer.publicKey, { ...sealState, seller: launch.creator }, launch, platform, 5n, sealBytes(5))], signers: [payer] },
  { name: 'close_intent + cu limit', ixs: [{ programId: 'ComputeBudget111111111111111111111111111111', keys: [], data: Uint8Array.of(2, 0x40, 0x0d, 0x03, 0) }, q.ixCloseIntent(payer.publicKey, q.intentPda(q.sealPda(asset.publicKey), payer.publicKey), payer.publicKey, q.sealPda(asset.publicKey))], signers: [payer] },
];
const enc = new TextEncoder();
const pdaCases = [
  [[enc.encode('platform')]], [[enc.encode('authority')]], [[enc.encode('launch'), collection.publicKey]], [[enc.encode('seal'), asset.publicKey]],
  [[enc.encode('intent'), q.sealPda(asset.publicKey), payer.publicKey]], [[enc.encode('wallet'), q.launchPda(collection.publicKey), payer.publicKey]],
];

const mode = process.argv[2];
if (mode === 'spec') {
  process.stdout.write(JSON.stringify({
    pdas: pdaCases.map(([seeds]) => ({ program: PROGRAM, seeds: seeds.map((s) => hex(s)) })),
    txs: cases.map((c) => ({ name: c.name, blockhash: BH, signerSeeds: c.signers.map((s) => hex(s.secretKey.slice(0, 32))),
      ixs: c.ixs.map((i) => ({ programId: addr(i.programId), keys: i.keys.map((k) => [addr(k.pubkey), k.isSigner, k.isWritable]), data: hex(i.data) })) })),
  }));
} else if (mode === 'check') {
  const rust = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  let pass = 0, fail = 0;
  const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
  pdaCases.forEach(([seeds], i) => { const [a, b] = findProgramAddress(seeds, PROGRAM); ok(rust.pdas[i][0] === b58enc(a) && rust.pdas[i][1] === b, `pda ${i} ${b58enc(a)}`); });
  cases.forEach((c, i) => {
    const js = hex(buildTx(c.signers[0].publicKey, c.ixs, BH, c.signers));
    ok(js === rust.txs[i], `tx "${c.name}" (${js.length / 2} bytes) byte-identical to Rust SDK`);
  });
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
