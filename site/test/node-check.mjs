import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as C from '../src/chain.js';
import init, * as seal from '../seal/qumint_seal_wasm.js';
const { Keypair, Transaction } = C;
await init({ module_or_path: readFileSync(new URL('../seal/qumint_seal_wasm_bg.wasm', import.meta.url)) });
let bad = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) bad++; };
const sh = (s) => [...createHash('sha256').update(s).digest().subarray(0, 8)];
for (const n of ['init_platform','create_launch','mint_sealed','stage_intent','execute_intent','buy','close_intent']) {
  const ix = n === 'stage_intent' ? null : null;
}
// discriminators via ix data
const payer = Keypair.generate().publicKey, asset = Keypair.generate().publicKey, col = Keypair.generate().publicKey;
const words = seal.new_seed_words();
const s0 = seal.seal_key(words, asset.toBytes(), 0n), s1 = seal.seal_key(words, asset.toBytes(), 1n);
ok(s0.length === 41 && s1.length === 41, 'seal keys 41 bytes');
const launch = { collection: col, creator: payer };
const devw = Keypair.generate().publicKey;
const platform = { buyback: payer, treasury: devw };
const chk = (ix, n) => ok(JSON.stringify([...ix.data.subarray(0, 8)]) === JSON.stringify(sh('global:' + n)), 'disc ' + n);
chk(C.ixCreateLaunch(payer, col, { name: 'x', uri: 'y', priceLamports: 1n, maxSupply: 1, royaltyBps: 1 }), 'create_launch');
chk(C.ixMintSealed(payer, launch, asset, platform, s0), 'mint_sealed');
const to = Keypair.generate().publicKey;
const sig = seal.sign(words, C.PROGRAM_ID.toBytes(), asset.toBytes(), 0n, 1, to.toBytes(), 0n, s1);
ok(sig.length === 849, 'signature 849 bytes');
const st = C.ixStage(payer, asset, 0n, { kind: 'transfer', newOwner: to, nextSeal: s1 }, sig); chk(st, 'stage_intent');
ok(st.data.length === 8 + 8 + 1 + 32 + 41 + 4 + 849, 'stage data length ' + st.data.length);
const sealState = { asset, collection: col, seller: payer, nonce: 0n };
const exi = C.ixExecute(payer, payer, sealState, to, payer); chk(exi, 'execute_intent');
ok(exi.keys.length === 13 && exi.keys[8].pubkey.equals(C.launchPda(col)) && exi.keys[8].isWritable && exi.keys[9].pubkey.equals(payer) && exi.keys[9].isWritable, 'execute_intent: launch + owner after new_owner, writable');
chk(C.ixBuy(payer, sealState, launch, platform, 5n, s1), 'buy');
chk(C.ixCloseIntent(payer, C.intentPda(C.sealPda(asset), payer), payer, C.sealPda(asset)), 'close_intent');
for (const [n, k] of [['Platform'],['Launch'],['SealState'],['Intent']].map(x=>[x[0]])) {}
// tx size with budget for one signer
const tx = new Transaction({ feePayer: payer, blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 }).add(st);
const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
ok(size <= 1232, 'stage tx size ' + size + ' / 1232');
const lst = C.ixStage(payer, asset, 0n, { kind: 'list', priceLamports: 10n ** 9n, fallbackSeal: s1 },
  seal.sign(words, C.PROGRAM_ID.toBytes(), asset.toBytes(), 0n, 2, new Uint8Array(32), 10n ** 9n, s1));
const size2 = new Transaction({ feePayer: payer, blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 }).add(lst).serialize({ requireAllSignatures: false, verifySignatures: false }).length;
ok(size2 <= 1232, 'list stage tx size ' + size2 + ' / 1232');
const mt = new Transaction({ feePayer: payer, blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 }).add(C.ixMintSealed(payer, launch, asset, platform, s0)).serialize({ requireAllSignatures: false, verifySignatures: false }).length;
ok(mt <= 1232, 'mint tx size ' + mt);
// mainnet-prep additions: dev wallet after treasury in mint (index 9) and buy (index 9)
const mi = C.ixMintSealed(payer, launch, asset, platform, s0);
ok(mi.keys.length === 13 && mi.keys[9].pubkey.equals(devw) && mi.keys[9].isWritable && mi.keys[10].pubkey.equals(C.walletMintsPda(C.launchPda(launch.collection), payer)) && mi.keys[10].isWritable, 'mint_sealed: treasury then wallet counter (accounts 10, 11 of 13)');
ok(C.ixSetMintRules(payer, col, 1700000000, 3).data.length === 18 && Buffer.from(C.ixSetMintRules(payer, col, 0, 0).data.slice(0, 8)).equals(Buffer.from(createHash('sha256').update('global:set_mint_rules').digest().slice(0, 8))), 'set_mint_rules data');
const bi = C.ixBuy(payer, sealState, launch, platform, 5n, s1);
ok(bi.keys.length === 13 && bi.keys[9].pubkey.equals(devw) && bi.keys[9].isWritable && bi.keys[2].isWritable, 'buy: treasury is account 10 of 13; launch writable');
const cl = C.ixClaimRewards(payer, sealState, to); chk(cl, 'claim_rewards');
ok(cl.keys.length === 5 && cl.keys[1].isWritable && cl.keys[2].isWritable && !cl.keys[3].isWritable && cl.keys[4].pubkey.equals(to) && cl.keys[4].isWritable, 'claim_rewards accounts');
ok(!C.ixSetHolderShare, 'no set_holder_share (fees locked at launch)');
const crl = C.ixCreateLaunch(payer, col, { name: 'ab', uri: 'c', priceLamports: 5n, maxSupply: 7, royaltyBps: 500, holderShareBps: 4000 });
ok(crl.data.length === 8 + 6 + 5 + 8 + 4 + 2 + 2 && crl.data[crl.data.length - 2] + crl.data[crl.data.length - 1] * 256 === 4000, 'create_launch carries holder share last');
const fi = C.ixFinalizeReveal(payer, col); chk(fi, 'finalize_reveal');
ok(fi.keys.length === 3 && fi.keys[0].isSigner && fi.keys[1].isWritable && fi.keys[2].pubkey.toBase58() === 'SysvarS1otHashes111111111111111111111111111', 'finalize_reveal accounts');
// decoders vs the Rust layouts
const u = (n, b) => { const a = Buffer.alloc(b); if (b === 8) a.writeBigUInt64LE(BigInt(n)); else if (b === 4) a.writeUInt32LE(n); else if (b === 2) a.writeUInt16LE(n); else a.writeUInt8(n); return a; };
const adm = Keypair.generate().publicKey, tre = Keypair.generate().publicKey;
const pd = Buffer.concat([Buffer.from([77,92,204,58,187,98,91,12]), adm.toBuffer(), tre.toBuffer(), u(250, 2), u(254, 1), u(255, 1), devw.toBuffer(), u(5000, 2), u(3000, 2), u(100, 2)]);
const P = C.decodePlatform(pd);
ok(P.admin.equals(adm) && P.buyback.equals(tre) && P.feeBps === 250 && P.treasury.equals(devw) && P.treasuryShareBps === 5000 && P.saleFeeBps === 3000 && P.minTradeFeeBps === 100, 'decodePlatform (new layout)');
const u128 = (n) => { const a = Buffer.alloc(16); a.writeBigUInt64LE(BigInt(n) & 0xffffffffffffffffn, 0); a.writeBigUInt64LE(BigInt(n) >> 64n, 8); return a; };
const str = (x) => Buffer.concat([u(Buffer.byteLength(x), 4), Buffer.from(x)]);
const big = 123456789012345678901234567n;
const ld = Buffer.concat([Buffer.from([144,51,51,163,206,85,213,38]), adm.toBuffer(), col.toBuffer(), u(5, 8), u(10, 4), u(3, 4), u(500, 2), str('nm'), str('https://u/'), u(254, 1), u(4000, 2), u128(big), u(1700000000, 8), u(3, 2), Buffer.alloc(40)]);
const LL = C.decodeLaunch(ld, col);
ok(LL.name === 'nm' && LL.uri === 'https://u/' && LL.holderShareBps === 4000 && LL.rewardPerNft === big && LL.startTs === 1700000000 && LL.maxPerWallet === 3, 'decodeLaunch (holder share, index, mint rules)');
const sd = Buffer.concat([Buffer.from([144,101,95,167,77,138,43,57]), asset.toBuffer(), col.toBuffer(), Buffer.from(s0), u(3, 8), u(1, 1), u(77, 8), adm.toBuffer(), u(250, 1), u128(big - 5n * C.REWARD_SCALE - 1n)]);
const SS = C.decodeSeal(sd, asset);
ok(SS.nonce === 3n && SS.listed && SS.rewardDebt === big - 5n * C.REWARD_SCALE - 1n && C.pendingReward(LL, SS) === 5n, 'decodeSeal + pendingReward');
const prov = Buffer.alloc(32, 7);
const rd = (revealed, target) => Buffer.concat([Buffer.from([28,51,127,162,116,179,55,2]), col.toBuffer(), prov, u(revealed, 1), u(10, 4), u(3, 4), u(250, 1), u(target, 8)]);
const R1 = C.decodeReveal(rd(0, 12345), col), R2 = C.decodeReveal(rd(1, 12345), col), R0 = C.decodeReveal(rd(0, 0), col);
ok(R1.armed && R1.targetSlot === 12345n && !R2.armed && R2.revealed && R2.offset === 3 && !R0.armed, 'decodeReveal: armed / revealed / not yet');
console.log(bad ? `${bad} FAILED` : 'all checks passed');
