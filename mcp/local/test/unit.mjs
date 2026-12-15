// node test/unit.mjs — offline tests for the local signer. The Solana RPC is mocked with accounts
// built in the mainnet program's real layouts. Everything is named "test". Files go to a temp folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'test-signer-'));
process.env.QUMINT_MCP_HOME = HOME;
const SOL = await import('../lib/sol.mjs');
const S = await import('../lib/store.mjs');
const { Qumint, parseReceiveCode, receiveCode, toLamports, sol } = await import('../lib/qumint.mjs');
const { makeServer } = await import('../server.mjs');
const { key, addr, b58enc, newKeypair, eq } = SOL;

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, d); } };
const throws = async (n, f, re) => { try { await f(); ok(n, false, 'did not throw'); } catch (e) { ok(n, re.test(e.message), e.message); } };

// ---------- 1 basics ----------
const kp = newKeypair();
const msg = crypto.randomBytes(100);
ok('1a ed25519 signature verifies with node crypto', crypto.verify(null, msg, crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), kp.publicKey]), format: 'der', type: 'spki' }), SOL.signBytes(kp, msg)));
ok('1b base58 round trip', eq(SOL.b58dec(b58enc(kp.publicKey)), kp.publicKey));
ok('1c PDA vector (web3.js test)', b58enc(SOL.createProgramAddress([new TextEncoder().encode('Talking'), new TextEncoder().encode('Squirrels')], 'BPFLoader1111111111111111111111111111111111')) === 'HwRVBufQ4haG5XSgpspwKtNd3PC9GM9m1196uJW36vds');
ok('1d toLamports / sol', toLamports('0.05') === 50_000_000n && sol(1_500_000_000n) === '1.5' && sol(0n) === '0');
await throws('1e bad SOL amount refused', () => toLamports('1e9'), /not a SOL amount/);

// ---------- 2 keystore ----------
const words = S.newSeedWords();
ok('2a new words are 24 valid words', words.split(' ').length === 24 && S.checkWords(words));
await throws('2b short passphrase refused', () => S.createKeystore(words, 'short'), /10 characters/);
const wallet = S.createKeystore(words, 'test passphrase 123');
const ks = fs.readFileSync(path.join(HOME, 'keystore.json'), 'utf8');
ok('2c keystore on disk has no words and no key in clear', !ks.includes(words.split(' ')[0] + ' ' + words.split(' ')[1]) && JSON.parse(ks).wallet === wallet);
await throws('2d wrong passphrase refused', () => S.openKeystore('nope nope nope'), /wrong passphrase/);
await throws('2e second keystore refused', () => S.createKeystore(words, 'test passphrase 123'), /already exists/);
await throws('2f locked: sealKey refused', () => S.sealKey(kp.publicKey, 0), /locked/);
ok('2g unlock returns the same wallet', S.unlock('test passphrase 123', 5) === wallet);
const asset = newKeypair().publicKey;
ok('2h seal keys: 41 bytes, differ per nonce, deterministic', S.sealKey(asset, 0).length === 41 && !eq(S.sealKey(asset, 0), S.sealKey(asset, 1)) && eq(S.sealKey(asset, 1), S.sealKey(asset, 1)));

// ---------- 3 SpendGuard ----------
const PID = 'A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ';
const a1 = { kind: 'transfer', newOwner: newKeypair().publicKey, nextSeal: S.sealKey(asset, 1) };
const sig1 = S.signAction(PID, asset, 0, a1);
ok('3a seal signature is 849 bytes', sig1.length === 849);
ok('3b exact retry gives the same bytes', eq(S.signAction(PID, asset, 0, a1), sig1));
await throws('3c same seal, different message: refused', () => S.signAction(PID, asset, 0, { kind: 'list', priceLamports: 5n, fallbackSeal: S.sealKey(asset, 1) }), /already signed a different action/);
ok('3d the record is on disk', S.spentDigest(asset, 0) === S.digestOf(PID, asset, 0, a1));
ok('3e next nonce is free', S.signAction(PID, asset, 1, { kind: 'list', priceLamports: 5n, fallbackSeal: S.sealKey(asset, 2) }).length === 849);

// ---------- mock chain ----------
const disc = (n) => crypto.createHash('sha256').update('account:' + n).digest().subarray(0, 8);
const u64 = (x) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(x)); return b; };
const i64 = (x) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(x)); return b; };
const u32 = (x) => { const b = Buffer.alloc(4); b.writeUInt32LE(x); return b; };
const u16 = (x) => { const b = Buffer.alloc(2); b.writeUInt16LE(x); return b; };
const str = (s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
const K = (x) => Buffer.from(key(x));
const q = new Qumint(null, PID);
const CORE = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
const accounts = new Map();
const put = (a, owner, data, lamports = 1_000_000n) => accounts.set(addr(a), { owner, data, lamports });
const buyback = newKeypair().publicKey, treasury = newKeypair().publicKey, creator = newKeypair().publicKey;
put(q.platformPda(), PID, Buffer.concat([disc('Platform'), K(newKeypair().publicKey), K(buyback), u16(150), Buffer.from([1, 1]), K(treasury), u16(6000), u16(150), u16(0)]));
const launchAcc = (col, { price = 50_000_000n, max = 500, minted = 3, start = 0, perWallet = 0, name = 'test ducks' } = {}) =>
  Buffer.concat([disc('Launch'), K(creator), K(col), u64(price), u32(max), u32(minted), u16(600), str(name), str('https://example.com/test/'), Buffer.from([254]), u16(0), Buffer.alloc(16), i64(start), u16(perWallet)]);
const COL = newKeypair().publicKey;
put(q.launchPda(COL), PID, launchAcc(COL));
const sealAcc = (a, col, seal, nonce, listed = false, price = 0n, seller = new Uint8Array(32)) =>
  Buffer.concat([disc('SealState'), K(a), K(col), Buffer.from(seal), u64(nonce), Buffer.from([listed ? 1 : 0]), u64(price), Buffer.from(seller), Buffer.from([255]), Buffer.alloc(16)]);
const coreAcc = (owner, name) => Buffer.concat([Buffer.from([1]), K(owner), Buffer.from([2]), K(COL), str(name), str('https://example.com/test/1.json')]);
// NFT A: ours (seal from our words); NFT B: ours but listed; NFT C: someone else's, listed for 0.2
const A = newKeypair().publicKey, B = newKeypair().publicKey, C = newKeypair().publicKey, stranger = newKeypair().publicKey;
put(q.sealPda(A), PID, sealAcc(A, COL, S.sealKey(A, 0), 0));
put(A, CORE, coreAcc(wallet, 'test #1'));
put(q.sealPda(B), PID, sealAcc(B, COL, S.sealKey(B, 1), 1, true, 100_000_000n, key(wallet)));
put(B, CORE, coreAcc(wallet, 'test #2'));
put(q.sealPda(C), PID, sealAcc(C, COL, crypto.randomBytes(41), 1, true, 200_000_000n, key(stranger)));
put(C, CORE, coreAcc(stranger, 'test #3'));
put(wallet, '11111111111111111111111111111111', Buffer.alloc(0), 3_000_000_000n);
for (const w of [creator, buyback, treasury, stranger]) put(w, '11111111111111111111111111111111', Buffer.alloc(0), 1_000_000n);
put(q.pda(new TextEncoder().encode('vault'), crypto.randomBytes(32)), PID, Buffer.concat([disc('Vault'), crypto.randomBytes(32), K(newKeypair().publicKey), K(wallet), K('6FZFK8MSmgfdrAjt7EhTVAZ5AKaeetbheQ6LyBHBHNSM'), Buffer.alloc(41), u64(2), u64(250_000_000_000n), u64(500_000n), i64(0), i64(1900000000), i64(1), Buffer.from([1])]));

const sent = []; let simErr = null;
function matches(data, f) {
  if (f.dataSize !== undefined) return data.length === f.dataSize;
  const want = SOL.b58dec(f.memcmp.bytes);
  return Buffer.from(data.subarray(f.memcmp.offset, f.memcmp.offset + want.length)).equals(Buffer.from(want));
}
const accJson = (a) => ({ owner: a.owner, lamports: Number(a.lamports), data: [Buffer.from(a.data).toString('base64'), 'base64'] });
function parseTx(wire) {
  const b = Buffer.from(wire, 'base64'); let p = 0;
  const sv = () => { let n = 0, s = 0; for (;;) { const x = b[p++]; n |= (x & 0x7f) << s; if (!(x & 0x80)) return n; s += 7; } };
  const ns = sv(); const sigs = []; for (let i = 0; i < ns; i++) { sigs.push(b.subarray(p, p + 64)); p += 64; }
  const msgStart = p; const [nReq] = [b[p]]; p += 3; const nk = sv(); const keys = [];
  for (let i = 0; i < nk; i++) { keys.push(addr(b.subarray(p, p + 32))); p += 32; } p += 32;
  const ni = sv(); const ixs = [];
  for (let i = 0; i < ni; i++) { const pi = b[p++]; const na = sv(); const ac = []; for (let j = 0; j < na; j++) ac.push(keys[b[p++]]); const nd = sv(); ixs.push({ program: keys[pi], accounts: ac, data: b.subarray(p, p + nd) }); p += nd; }
  const message = b.subarray(msgStart);
  const sigOk = sigs.every((s, i) => crypto.verify(null, message, crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(SOL.b58dec(keys[i]))]), format: 'der', type: 'spki' }), s));
  return { nReq, keys, ixs, sigOk, size: b.length };
}
const fetchMock = async (_u, o) => {
  const b = JSON.parse(o.body); const R = (result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result }));
  const [p0, p1] = b.params || [];
  switch (b.method) {
    case 'getAccountInfo': { const a = accounts.get(p0); return R({ value: a ? accJson(a) : null }); }
    case 'getMultipleAccounts': return R({ value: p0.map((k) => (accounts.get(k) ? accJson(accounts.get(k)) : null)) });
    case 'getProgramAccounts': return R([...accounts].filter(([, a]) => a.owner === p0 && (p1.filters || []).every((f) => matches(a.data, f))).map(([pubkey, a]) => ({ pubkey, account: accJson(a) })));
    case 'getBalance': return R({ value: Number((accounts.get(p0) || { lamports: 0n }).lamports) });
    case 'getMinimumBalanceForRentExemption': return R(890880);
    case 'getLatestBlockhash': return R({ value: { blockhash: b58enc(crypto.randomBytes(32)), lastValidBlockHeight: 1000 } });
    case 'getBlockHeight': return R(10);
    case 'simulateTransaction': return R({ value: simErr ? { err: simErr, logs: ['Program log: AnchorError test'] } : { err: null, unitsConsumed: 60000, logs: [] } });
    case 'sendTransaction': { const t = parseTx(p0); sent.push(t); return R(b58enc(crypto.randomBytes(64))); }
    case 'getSignatureStatuses': return R({ value: [{ confirmationStatus: 'confirmed', err: null }] });
    default: return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, error: { message: 'unexpected ' + b.method } }));
  }
};

// ---------- 4 MCP protocol + reads ----------
const cfg = { ...S.DEFAULT_CONFIG, rpc: 'https://rpc.test', openBrowser: false, limits: { ...S.DEFAULT_CONFIG.limits } };
const srv = await makeServer({ cfg, fetchImpl: fetchMock });
const call = async (name, args = {}) => { const r = await srv.onMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }); return r.result.isError ? { error: r.result.content[0].text } : r.result.structuredContent; };
let r = await srv.onMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
ok('4a initialize', r.result.protocolVersion === '2025-06-18' && r.result.serverInfo.name === 'qumint' && /local signer/.test(r.result.instructions));
ok('4b notifications get no answer', (await srv.onMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })) === null);
r = await srv.onMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
ok('4c 18 tools, writes marked destructive', r.result.tools.length === 18 && r.result.tools.find((t) => t.name === 'qumint_send_nft').annotations.destructiveHint === true);
let x = await call('qumint_status');
ok('4d status: set up, unlocked, balance', x.setUp && x.unlocked && x.wallet === wallet && x.solBalance === '3', JSON.stringify(x));
x = await call('qumint_collections');
ok('4e collections', x.collections.length === 1 && x.collections[0].priceSol === '0.05' && x.collections[0].mintOpen);
x = await call('qumint_collection', { collection: addr(COL) });
ok('4f collection: holders, floor, listings', x.holders === 2 && x.floorSol === '0.1' && x.listed === 2, JSON.stringify(x));
x = await call('qumint_check_seal', { asset: addr(A) });
ok('4g check_seal: ours, Unbroken', x.sealed && x.unbroken && x.thisSignerHoldsSeal === true && x.owner === wallet);
x = await call('qumint_check_seal', { asset: addr(C) });
ok('4h check_seal: someone else\'s seal', x.thisSignerHoldsSeal === false && x.listed && x.priceSol === '0.2');
x = await call('qumint_nfts');
ok('4i my NFTs', x.count === 2 && x.nfts.every((n) => n.thisSignerHoldsSeal));
x = await call('qumint_vaults');
ok('4j vaults', x.vaults.length === 1 && x.totalQumint === '250000.5' && x.vaults[0].lockedUntil.startsWith('2030'));
x = await call('qumint_listings');
ok('4k listings cheapest first', x.listings.length === 2 && x.listings[0].priceSol === '0.1');
x = await call('qumint_receive_code', { asset: addr(C) });
const rc = parseReceiveCode(x.receiveCode);
ok('4l receive code = wallet + our seal for the next nonce', addr(rc.wallet) === wallet && eq(rc.seal, S.sealKey(C, 2)));

// ---------- 5 approvals (local page) ----------
const port = srv.approvals.port;
const req = (method, p, { body, host = `127.0.0.1:${port}`, origin, cookie } = {}) => new Promise((res, rej) => {
  const h = { host, 'content-type': 'application/json' }; if (origin) h.origin = origin; if (cookie) h.cookie = cookie;
  const rq = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, (rs) => { let d = ''; rs.on('data', (c) => (d += c)); rs.on('end', () => res({ status: rs.statusCode, body: d, headers: rs.headers })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const pendingSecret = () => [...srv.approvals.reqs.values()].find((r) => r.status === 'waiting').secret;
// mint: the tool waits up to 45 s for the person; approve from the "page" while it waits
let tp = call('qumint_mint', { collection: addr(COL), count: 2 });
await SOL.sleep(150);
let sec = pendingSecret();
x = await req('GET', '/a/' + sec, { host: 'evil.test:' + port });
ok('5a wrong Host header refused (DNS rebinding)', x.status === 403);
x = await req('POST', '/a/' + sec, { body: { decision: 'approve', confirm: 'confirm' }, origin: 'https://evil.test' });
ok('5b cross-site POST refused', x.status === 403);
x = await req('GET', '/a/' + sec);
ok('5c approval page shows the action', x.status === 200 && /Mint 2 sealed NFTs/.test(x.body) && /0\.1 SOL total/.test(x.body));
x = await req('POST', '/a/' + sec, { body: { decision: 'approve', confirm: 'yes' } });
ok('5d approve without typing confirm: refused', /type confirm/.test(JSON.parse(x.body).error));
x = await req('POST', '/a/' + sec, { body: { decision: 'approve', confirm: 'confirm' } });
let out = await tp;
ok('5e approved mint ran: 2 NFTs', out.status === 'done' && out.result.minted.length === 2, JSON.stringify(out));
const mintTx = sent[sent.length - 1];
const mintIx = mintTx.ixs.find((i) => i.program === PID);
ok('5f mint tx: wallet + new asset signed, CU limit first, signatures valid', mintTx.nReq === 2 && mintTx.sigOk && mintTx.ixs[0].program === 'ComputeBudget111111111111111111111111111111' && mintIx.accounts[4] === out.result.minted[1].asset);
ok('5g mint carries seal #0 from our words', eq(mintIx.data.subarray(8), S.sealKey(out.result.minted[1].asset, 0)));
ok('5h spend log counts 0.1 SOL', S.spentToday() === 100_000_000n);
x = await req('GET', '/a/' + sec);
ok('5i a used approval link is dead', x.status === 410);
x = await req('GET', '/');
ok('5j index asks for the passphrase first', /passphrase/.test(x.body) && !/Mint/.test(x.body));
// deny path
tp = call('qumint_list_nft', { asset: addr(A), price_sol: '1.5' });
await SOL.sleep(150); sec = pendingSecret();
await req('POST', '/a/' + sec, { body: { decision: 'deny' } });
out = await tp;
ok('5k denied: nothing signed', out.status === 'denied' && !S.spentDigest(A, 0));

// ---------- 6 sealed actions ----------
const sendSeal = async (tool, args) => { const t = call(tool, args); await SOL.sleep(150); await req('POST', '/a/' + pendingSecret(), { body: { decision: 'approve', confirm: 'confirm' } }); return t; };
const n0 = sent.length;
const recv = newKeypair().publicKey, recvSeal = crypto.randomBytes(41);
out = await sendSeal('qumint_send_nft', { asset: addr(A), to: receiveCode(recv, recvSeal) });
ok('6a send ran: stage then execute (2 transactions)', out.status === 'done' && sent.length === n0 + 2, JSON.stringify(out));
const st = sent[n0].ixs.find((i) => i.program === PID), ex = sent[n0 + 1].ixs.find((i) => i.program === PID);
ok('6b stage carries nonce 0, the receiver, their seal and an 849-byte seal signature', Buffer.from(st.data.subarray(8, 16)).readBigUInt64LE() === 0n && st.data[16] === 0 && addr(st.data.subarray(17, 49)) === addr(recv) && eq(st.data.subarray(49, 90), recvSeal) && st.data.readUInt32LE(90) === 849 && st.data.length === 94 + 849);
ok('6c execute names the receiver', ex.accounts[7] === addr(recv));
ok('6d SpendGuard recorded seal #0 of that NFT', !!S.spentDigest(A, 0));
await throws('6e send of someone else\'s NFT refused', () => call('qumint_send_nft', { asset: addr(C), to: addr(recv) }).then((o) => { if (o.error) throw new Error(o.error); }), /owned by/);
x = await call('qumint_send_nft', { asset: addr(B), to: addr(recv) });
ok('6f send of a listed NFT refused', /cancel the listing first/.test(x.error || ''));
x = await call('qumint_cancel_listing', { asset: addr(A) });
ok('6g cancel on an unlisted NFT refused', /not listed/.test(x.error || ''));
// a seal that already signed something posted on-chain: finish that, never sign another
const live = { kind: 'list', price: 777n };
const intentAddr = q.intentPda(q.sealPda(B), stranger);
put(intentAddr, PID, Buffer.concat([disc('Intent'), K(stranger), K(q.sealPda(B)), u64(1), Buffer.from([1]), u64(live.price), Buffer.from(S.sealKey(B, 2))]));
const n1 = sent.length;
out = await sendSeal('qumint_cancel_listing', { asset: addr(B) });
ok('6h a posted earlier action is finished instead (no new signature)', out.status === 'done' && out.result.finishedEarlierAction && sent.length === n1 + 1 && !S.spentDigest(B, 1), JSON.stringify(out));
accounts.delete(addr(intentAddr));

// ---------- 7 buy + limits + allowance ----------
x = await call('qumint_buy_nft', { asset: addr(C), max_price_sol: '0.1' });
ok('7a buy above max price refused', /above your max/.test(x.error || ''));
cfg.limits.maxSolPerAction = 0.15;
x = await call('qumint_buy_nft', { asset: addr(C), max_price_sol: '1' });
ok('7b per-action limit', /limit per action/.test(x.error || ''));
cfg.limits.maxSolPerAction = 1; cfg.limits.maxSolPerDay = 0.25;
x = await call('qumint_buy_nft', { asset: addr(C), max_price_sol: '1' });
ok('7c daily limit (0.1 already spent today)', /daily limit/.test(x.error || ''));
cfg.limits.maxSolPerDay = 2; cfg.autoApproveUnderSol = 0.5;
const n2 = sent.length;
out = await call('qumint_buy_nft', { asset: addr(C), max_price_sol: '0.2' });
const bx = sent[n2] && sent[n2].ixs.find((i) => i.program === PID);
ok('7d inside the allowance a buy runs without the page', out.status === 'done' && sent.length === n2 + 1, JSON.stringify(out));
ok('7e buy: price guard + our seal for nonce 2', bx && Buffer.from(bx.data.subarray(16, 24)).readBigUInt64LE() === 200_000_000n && eq(bx.data.subarray(24, 65), S.sealKey(C, 2)));
cfg.autoApproveUnderSol = 0;
// launch always needs the page
tp = call('qumint_launch_collection', { name: 'test launch', metadata_uri: 'https://example.com/test/', price_sol: '0.01', max_supply: 10, royalty_percent: 5, max_per_wallet: 2 });
await SOL.sleep(150); sec = pendingSecret();
x = await req('GET', '/a/' + sec);
ok('7f launch page shows the creator wallet and rules', /test launch/.test(x.body) && /Per-wallet limit/.test(x.body));
await req('POST', '/a/' + sec, { body: { decision: 'approve', confirm: 'confirm' } });
out = await tp;
const lt = sent[sent.length - 1];
ok('7g launch: create + mint rules in one tx, collection signed', out.status === 'done' && lt.nReq === 2 && lt.ixs.filter((i) => i.program === PID).length === 2 && lt.sigOk);
x = await call('qumint_launch_collection', { name: 'test name that is far too long for it', metadata_uri: 'https://example.com/x.json', price_sol: '0', max_supply: 1 });
ok('7h long name refused', /too long/.test(x.error || ''));
simErr = { InstructionError: [0, { Custom: 6017 }] };
tp = call('qumint_mint', { collection: addr(COL) }); await SOL.sleep(150);
await req('POST', '/a/' + pendingSecret(), { body: { decision: 'approve', confirm: 'confirm' } });
out = await tp;
ok('7i a failing simulation is reported with the program error name', out.status === 'failed' && /MintNotOpen/.test(out.error), JSON.stringify(out));
simErr = null;

// ---------- 8 locked signer ----------
S.lock();
tp = call('qumint_mint', { collection: addr(COL) }); await SOL.sleep(150);
sec = pendingSecret();
x = await req('GET', '/a/' + sec);
ok('8a locked: the page asks for the passphrase', /Passphrase/.test(x.body));
x = await req('POST', '/a/' + sec, { body: { decision: 'approve', confirm: 'confirm', pass: 'wrong wrong' } });
ok('8b wrong passphrase on the page', /wrong passphrase/.test(JSON.parse(x.body).error));
await req('POST', '/a/' + sec, { body: { decision: 'approve', confirm: 'confirm', pass: 'test passphrase 123' } });
out = await tp;
ok('8c right passphrase: runs', out.status === 'done');
const textOut = JSON.stringify(out) + JSON.stringify(await call('qumint_status'));
ok('8d nothing the AI sees contains the words, key or page secret', !textOut.includes(words.split(' ').slice(0, 3).join(' ')) && !textOut.includes(sec) && !textOut.includes(b58enc(S.need().wallet.secretKey)));

console.log(`\n${pass} passed, ${fail} failed`);
fs.rmSync(HOME, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
