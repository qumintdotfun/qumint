// node test/run.mjs — offline tests for the verify Worker. Solana RPC, Discord and KV are mocked,
// with accounts built byte-for-byte in the mainnet program's layouts. Names are "test".
import { webcrypto, createHash } from 'node:crypto';
import path from 'node:path'; import url from 'node:url';
const dir = path.dirname(url.fileURLToPath(import.meta.url));
const W = await import(path.join(dir, '..', 'worker.js'));
const { default: worker, _resetRate, b58enc, b58dec, PROGRAM, CORE, QUMINT, COLLECTIONS, HIDE_CREATORS, refreshAll, _resetMemory } = W;
let pass = 0, fail = 0; const ok = (n, c, d = '') => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, d); } };

// ---- keys ----
const kp = async () => { const k = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']); return { k, pub: b58enc(new Uint8Array(await webcrypto.subtle.exportKey('raw', k.publicKey))) }; };
const sign = async (k, m) => b58enc(new Uint8Array(await webcrypto.subtle.sign({ name: 'Ed25519' }, k.privateKey, new TextEncoder().encode(m))));
const rnd = () => b58enc(webcrypto.getRandomValues(new Uint8Array(32)));
const alice = await kp(), bob = await kp(), carol = await kp();

// ---- account builders (real layouts) ----
const disc = (n) => createHash('sha256').update('account:' + n).digest().subarray(0, 8);
const u64 = (x) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(x)); return b; };
const i64 = (x) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(x)); return b; };
const u32 = (x) => { const b = Buffer.alloc(4); b.writeUInt32LE(x); return b; };
const u16 = (x) => { const b = Buffer.alloc(2); b.writeUInt16LE(x); return b; };
const key = (k) => Buffer.from(b58dec(k));
const str = (s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
const sealAcc = (asset, col, nonce, listed) => Buffer.concat([disc('SealState'), key(asset), key(col), Buffer.alloc(41, 7), u64(nonce), Buffer.from([listed ? 1 : 0]), u64(listed ? 250_000_000 : 0), Buffer.alloc(32), Buffer.from([255]), Buffer.alloc(16)]);
const launchAcc = (creator, col, name) => Buffer.concat([disc('Launch'), key(creator), key(col), u64(50_000_000), u32(500), u32(3), u16(0), str(name), str('https://test/uri'), Buffer.from([254]), u16(0), Buffer.alloc(16), i64(0), u16(20)]);
const vaultAcc = (owner, mint, settled, pending, lockUntil) => Buffer.concat([disc('Vault'), Buffer.alloc(32, 1), key(rnd()), key(owner), key(mint), Buffer.alloc(41, 9), u64(1), u64(settled), u64(pending), i64(0), i64(lockUntil), i64(1), Buffer.from([253])]);
const coreAcc = (owner, col, name) => Buffer.concat([Buffer.from([1]), key(owner), Buffer.from([2]), key(col), str(name), str('https://test/meta.json')]);

// ---- chain state ----
const Q = COLLECTIONS.quackers, HIDDEN = rnd(), OTHER = rnd();
const accounts = new Map(); // address -> { owner, data }
const put = (addr, owner, data) => accounts.set(addr, { owner, data });
put(rnd(), PROGRAM, launchAcc(rnd(), Q, 'test ducks'));
put(rnd(), PROGRAM, launchAcc(HIDE_CREATORS[0], HIDDEN, 'test hidden'));
put(rnd(), PROGRAM, launchAcc(rnd(), OTHER, 'test other'));
const assets = {};
function nft(tag, col, owner, nonce = 0, listed = false, coreOwnerProgram = CORE) {
  const asset = rnd(), seal = rnd();
  put(seal, PROGRAM, sealAcc(asset, col, nonce, listed));
  put(asset, coreOwnerProgram, coreAcc(owner, col, tag));
  assets[tag] = { asset, seal, col };
}
nft('test #1', Q, alice.pub, 0);
nft('test #2', Q, alice.pub, 2, true);
nft('test #3', Q, bob.pub, 0);
nft('test #4', HIDDEN, alice.pub, 0);
nft('test #5', OTHER, alice.pub, 1);
nft('test #6', Q, alice.pub, 0, false, rnd()); // not a Core account: must be ignored
put(rnd(), PROGRAM, vaultAcc(alice.pub, QUMINT, 250_000_500_000n, 1_000_000n, 1900000000));
put(rnd(), PROGRAM, vaultAcc(alice.pub, QUMINT, 1_000_000_000_000n, 0n, 0));
put(rnd(), PROGRAM, vaultAcc(alice.pub, rnd(), 9_999_000_000n, 0n, 0)); // other mint: ignored
const setOwner = (tag, owner) => { const a = accounts.get(assets[tag].asset); a.data = coreAcc(owner, assets[tag].col, tag); };
const setNonce = (tag, nonce) => { accounts.get(assets[tag].seal).data = sealAcc(assets[tag].asset, assets[tag].col, nonce, false); };

function matches(data, f) {
  if (f.dataSize !== undefined) return data.length === f.dataSize;
  const want = b58dec(f.memcmp.bytes);
  return Buffer.from(data.subarray(f.memcmp.offset, f.memcmp.offset + want.length)).equals(Buffer.from(want));
}
const slice = (d, s) => (s ? d.subarray(s.offset, s.offset + s.length) : d);
let rpcCalls = 0;
function rpcReply(b) {
  rpcCalls++;
  if (b.method === 'getProgramAccounts') {
    const [prog, cfg] = b.params;
    const res = [...accounts].filter(([, a]) => a.owner === prog && cfg.filters.every((f) => matches(a.data, f)))
      .map(([pk, a]) => ({ pubkey: pk, account: { owner: a.owner, data: [Buffer.from(slice(a.data, cfg.dataSlice)).toString('base64'), 'base64'] } }));
    return { result: res };
  }
  if (b.method === 'getMultipleAccounts') {
    const [keys, cfg] = b.params;
    if (keys.length > 100) return { error: { message: 'too many' } };
    return { result: { value: keys.map((k) => { const a = accounts.get(k); return a ? { owner: a.owner, data: [Buffer.from(slice(a.data, cfg.dataSlice)).toString('base64'), 'base64'] } : null; }) } };
  }
  return { error: { message: 'unexpected ' + b.method } };
}

// ---- Discord mock ----
const dUsers = { tokA: { id: '1001', username: 'test_a' }, tokB: { id: '1002', username: 'test_b' } };
const roleConn = {}; let roleCalls = 0, putMeta = null, refreshMode = 'ok', revoked = new Set();
let codeToTok = { codeA: 'tokA', codeB: 'tokB' };
const env = { RPC_URL: 'https://rpc.test', PROOF_KEY: 'p'.repeat(40), DISCORD_CLIENT_ID: '555', DISCORD_CLIENT_SECRET: 'sec', DISCORD_BOT_TOKEN: 'bot', ADMIN_KEY: 'admin-test', FWD_KEY: 'f'.repeat(32) };
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  if (u === env.RPC_URL) return new Response(JSON.stringify(rpcReply(JSON.parse(o.body))));
  if (u === 'https://discord.com/api/v10/oauth2/token') {
    const p = new URLSearchParams(String(o.body));
    if (p.get('client_secret') !== 'sec') return new Response('{}', { status: 401 });
    if (p.get('grant_type') === 'authorization_code') { const t = codeToTok[p.get('code')]; return t ? new Response(JSON.stringify({ access_token: t, refresh_token: 'r-' + t, expires_in: 604800 })) : new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }); }
    if (refreshMode === 'down') return new Response('oops', { status: 500 });
    if (refreshMode === 'revoked') return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    const old = p.get('refresh_token').slice(2); return new Response(JSON.stringify({ access_token: old, refresh_token: 'r-' + old, expires_in: 604800 }));
  }
  const auth = (o.headers || {}).authorization || '';
  if (u === 'https://discord.com/api/v10/users/@me') { const t = dUsers[auth.slice(7)]; return new Response(JSON.stringify(t || {}), { status: t ? 200 : 401 }); }
  if (u === 'https://discord.com/api/v10/users/@me/applications/555/role-connection') {
    roleCalls++; const tok = auth.slice(7);
    if (revoked.has(tok) || !dUsers[tok]) return new Response('{}', { status: 401 });
    roleConn[dUsers[tok].id] = JSON.parse(o.body); return new Response(o.body);
  }
  if (u === 'https://discord.com/api/v10/applications/555/role-connections/metadata') { putMeta = { auth, body: JSON.parse(o.body) }; return new Response(o.body); }
  throw new Error('unexpected fetch ' + u);
};

// ---- KV mock (with list + metadata, like Cloudflare KV) ----
const kv = new Map(); let kvWrites = 0;
env.VERIFY = {
  get: async (k, t) => { const e = kv.get(k); if (!e) return null; return t === 'json' ? JSON.parse(e.v) : e.v; },
  put: async (k, v, o = {}) => { kvWrites++; kv.set(k, { v, m: o.metadata }); },
  delete: async (k) => { kvWrites++; kv.delete(k); },
  list: async ({ prefix, cursor, limit }) => { const keys = [...kv.keys()].filter((k) => k.startsWith(prefix)).sort(); const start = cursor ? Number(cursor) : 0; const page = keys.slice(start, start + limit); const done = start + limit >= keys.length; return { keys: page.map((n) => ({ name: n, metadata: kv.get(n).m })), list_complete: done, cursor: done ? undefined : String(start + limit) }; },
};
const SITE = 'https://verify.test';
const call = async (p, init = {}) => { const r = await worker.fetch(new Request(SITE + p, init), env); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { r, j, t }; };
const post = (p, body, headers = {}) => call(p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const fresh = () => { _resetMemory(); kv.delete('snap:v2'); };

// ---- 0 constants ----
ok('0a discriminators match sha256', ['SealState', 'Vault', 'Launch'].every((n) => worker && b58enc(disc(n))) && b58enc(disc('SealState')) === 'R9pgAqeYvSt' && b58enc(disc('Vault')) === 'cJJWPqNMczr' && b58enc(disc('Launch')) === 'R7vQE78exjo');
ok('0b vault account is 226 bytes', vaultAcc(alice.pub, QUMINT, 1, 1, 0).length === 226);
ok('0c seal account is 179 bytes', sealAcc(rnd(), Q, 0, false).length === 179);

// ---- 1 public reads ----
let x = await call('/v1/health');
ok('1a health', x.j.ok && x.j.signedChecks && x.j.discord && x.j.kv);
x = await call('/v1/wallet/' + alice.pub);
ok('1b wallet: sealed counts (hidden test launch + non-Core asset ignored)', x.j.sealed === 3 && x.j.unbroken === 1 && x.j.verified === false, JSON.stringify(x.j));
const qc = x.j.collections.find((c) => c.collection === Q);
ok('1c quackers group', qc && qc.alias === 'quackers' && qc.name === 'test ducks' && qc.held === 2 && qc.unbroken === 1);
ok('1d listed + seals broken', qc.items.some((i) => i.listed && i.sealsBroken === 2));
ok('1e vault total (other mint ignored)', x.j.vault.vaults === 2 && x.j.vault.qumint === '1250001.5' && x.j.vault.lockedUntil === 1900000000, JSON.stringify(x.j.vault));
x = await call('/v1/wallet/' + alice.pub + '?collection=quackers');
ok('1f collection filter by alias', x.j.sealed === 2);
x = await call('/v1/wallet/' + alice.pub + '?collection=' + OTHER);
ok('1g collection filter by address', x.j.sealed === 1 && x.j.unbroken === 0);
ok('1h unknown collection 400', (await call('/v1/wallet/' + alice.pub + '?collection=nope')).r.status === 400);
ok('1i bad wallet 400', (await call('/v1/wallet/notanaddress')).r.status === 400);
x = await call('/v1/wallet/' + carol.pub);
ok('1j empty wallet', x.j.holds === false && x.j.sealed === 0 && x.j.vault.qumint === '0');
x = await call('/v1/asset/' + assets['test #3'].asset);
ok('1k asset', x.j.sealed && x.j.owner === bob.pub && x.j.unbroken && x.j.collectionName === 'test ducks');
ok('1l non-sealed asset 404', (await call('/v1/asset/' + assets['test #6'].asset)).r.status === 404);
x = await call('/v1/collection/quackers');
ok('1m collection info', x.j.holders === 2 && x.j.unbroken === 2 && x.j.listed === 1 && x.j.minted === 3 && x.j.maxSupply === 500);
x = await call('/v1/collections');
ok('1n collections hide test launches', x.j.collections.length === 2 && !x.j.collections.some((c) => c.collection === HIDDEN));
ok('1o CORS on reads', x.r.headers.get('access-control-allow-origin') === '*');
const before = rpcCalls; await call('/v1/wallet/' + bob.pub);
ok('1p snapshot cached (no RPC on repeat)', rpcCalls === before);
_resetMemory(); const b2 = rpcCalls; await call('/v1/wallet/' + bob.pub);
ok('1q shared KV snapshot used after isolate restart', rpcCalls === b2);

// ---- 2 signed check ----
let ch = (await post('/v1/challenge', { wallet: alice.pub })).j;
ok('2a challenge message names wallet + site', ch.message.includes('Wallet: ' + alice.pub) && ch.message.includes('Site: ' + SITE) && ch.message.includes('cannot move anything'));
let sig = await sign(alice.k, ch.message);
x = await post('/v1/verify', { wallet: alice.pub, issued: ch.issued, nonce: ch.nonce, signature: sig });
ok('2b verify ok', x.j.verified && x.j.sealed === 3 && x.j.proof, JSON.stringify(x.j));
const proof = x.j.proof;
x = await post('/v1/verify', { wallet: alice.pub, issued: ch.issued, nonce: ch.nonce, signature: await sign(bob.k, ch.message) });
ok('2c wrong key refused', x.r.status === 401);
x = await post('/v1/verify', { wallet: bob.pub, issued: ch.issued, nonce: ch.nonce, signature: sig });
ok('2d signature for another wallet refused', x.r.status === 401);
x = await post('/v1/verify', { wallet: alice.pub, issued: ch.issued, nonce: '0'.repeat(32), signature: sig });
ok('2e forged nonce refused', x.r.status === 401);
const old = new Date(Date.now() - 11 * 60e3); old.setMilliseconds(0);
x = await post('/v1/verify', { wallet: alice.pub, issued: old.toISOString(), nonce: ch.nonce, signature: sig });
ok('2f expired refused', x.r.status === 401);
const other = (await worker.fetch(new Request('https://evil.test/v1/challenge', { method: 'POST', body: JSON.stringify({ wallet: alice.pub }) }), env).then((r) => r.json()));
x = await post('/v1/verify', { wallet: alice.pub, issued: other.issued, nonce: other.nonce, signature: await sign(alice.k, other.message) });
ok('2g message from another site refused', x.r.status === 401);
setOwner('test #1', carol.pub); // sold after the snapshot
x = await post('/v1/verify', { wallet: alice.pub, issued: ch.issued, nonce: ch.nonce, signature: sig, collection: 'quackers' });
ok('2h signed check re-reads: sold NFT dropped', x.j.verified && x.j.sealed === 1, JSON.stringify(x.j));
setNonce('test #2', 0);
x = await post('/v1/verify', { wallet: alice.pub, issued: ch.issued, nonce: ch.nonce, signature: sig, collection: 'quackers' });
ok('2i signed check uses live seal nonce', x.j.unbroken === 1);
setOwner('test #1', alice.pub); setNonce('test #2', 2);
x = await call('/v1/proof/' + proof);
ok('2j proof valid', x.j.valid && x.j.wallet === alice.pub && x.j.sealed === 3);
x = await call('/v1/proof/' + proof.slice(0, -2) + 'xx');
ok('2k tampered proof refused', x.r.status === 401);
const noKey = await worker.fetch(new Request(SITE + '/v1/challenge', { method: 'POST', body: JSON.stringify({ wallet: alice.pub }) }), { ...env, PROOF_KEY: '' });
ok('2l no PROOF_KEY -> 503', noKey.status === 503);

// ---- 3 Discord linked roles ----
x = await call('/discord/link');
const loc = new URL(x.r.headers.get('location'));
const state = loc.searchParams.get('state');
ok('3a link redirects to Discord with scopes', loc.host === 'discord.com' && loc.searchParams.get('scope') === 'role_connections.write identify' && loc.searchParams.get('redirect_uri') === SITE + '/discord/callback' && x.r.headers.get('set-cookie').includes('HttpOnly'));
x = await call('/discord/callback?code=codeA&state=wrong', { headers: { cookie: 'qv_state=' + state } });
ok('3b bad state refused', x.r.status === 400);
const session = async (code) => {
  const l = await call('/discord/link'); const st = new URL(l.r.headers.get('location')).searchParams.get('state');
  const c = await call(`/discord/callback?code=${code}&state=${st}`, { headers: { cookie: 'qv_state=' + st } });
  return new URL(c.r.headers.get('location')).hash.slice(3);
};
const sA = await session('codeA');
ok('3c callback gives encrypted session in fragment', sA.length > 40 && !sA.includes('tokA'));
x = await call('/discord/connect'); ok('3d connect page', x.t.includes('Linked Roles') && x.r.headers.get('x-frame-options') === 'DENY');
x = await post('/discord/status', { s: sA }); ok('3e status', x.j.discord === 'test_a' && x.j.wallets.length === 0);
const linkWallet = async (s, who) => { const c = (await post('/discord/challenge', { s, wallet: who.pub })).j; return post('/discord/finish', { s, wallet: who.pub, issued: c.issued, nonce: c.nonce, signature: await sign(who.k, c.message) }); };
let c = (await post('/discord/challenge', { s: sA, wallet: alice.pub })).j;
ok('3f discord message names the Discord account', c.message.includes('For: discord @test_a (1001)'));
x = await post('/discord/finish', { s: sA, wallet: alice.pub, issued: c.issued, nonce: c.nonce, signature: await sign(alice.k, (await post('/v1/challenge', { wallet: alice.pub })).j.message) });
ok('3g a plain check signature cannot link Discord', x.r.status === 401);
x = await linkWallet(sA, alice);
ok('3h finish links + pushes roles', x.j.ok && roleConn['1001'] && roleConn['1001'].metadata.quackers === '2' && roleConn['1001'].metadata.sealed === '3' && roleConn['1001'].metadata.unbroken === '1' && roleConn['1001'].metadata.vaulted === '1250001', JSON.stringify(roleConn['1001']));
ok('3i platform name + short wallet', roleConn['1001'].platform_name === 'qumint' && roleConn['1001'].platform_username.includes('…'));
ok('3j record saved with metadata', kv.get('dlink:1001').m.w[0] === alice.pub && kv.get('dlink:1001').m.l === '2,3,1,1250001' && kv.get('dw:' + alice.pub).v === '1001');
x = await linkWallet(sA, bob);
ok('3k second wallet adds up', roleConn['1001'].metadata.quackers === '3' && x.j.wallets.length === 2);
const sB = await session('codeB');
x = await linkWallet(sB, alice);
ok('3l wallet moves to the new Discord account', roleConn['1002'].metadata.quackers === '2' && roleConn['1001'].metadata.quackers === '1' && JSON.parse(kv.get('dlink:1001').v).wallets.length === 1);
x = await post('/discord/remove', { s: sB, wallet: alice.pub });
ok('3m remove wallet -> roles to 0', x.j.wallets.length === 0 && roleConn['1002'].metadata.quackers === '0' && !kv.has('dw:' + alice.pub));
const sess = sA.slice(0, 20) + (sA[20] === 'A' ? 'B' : 'A') + sA.slice(21);
ok('3n tampered session refused', (await post('/discord/status', { s: sess })).r.status === 401);
for (let i = 0; i < 4; i++) await linkWallet(sA, await kp());
x = await linkWallet(sA, await kp());
ok('3o max 5 wallets', x.r.status === 400 && /up to 5/.test(x.j.error));

// ---- 4 hourly refresh ----
fresh(); let rc = roleCalls;
let r = await refreshAll(env);
ok('4a nothing changed -> no Discord calls', roleCalls === rc && r.checked === 2, JSON.stringify(r));
setOwner('test #3', carol.pub); fresh(); // bob sells his duck
r = await refreshAll(env);
ok('4b sale -> role values pushed', roleConn['1001'].metadata.quackers === '0' && r.updated === 1, JSON.stringify(r));
const recA = JSON.parse(kv.get('dlink:1001').v); recA.exp = Date.now() + 3600e3; await env.VERIFY.put('dlink:1001', JSON.stringify(recA), { metadata: { w: recA.wallets, l: recA.last, e: recA.exp } });
refreshMode = 'down'; r = await refreshAll(env);
ok('4c Discord down during token refresh -> link kept', kv.has('dlink:1001'));
refreshMode = 'ok'; r = await refreshAll(env);
ok('4d token refreshed before expiry', JSON.parse(kv.get('dlink:1001').v).exp > Date.now() + 6 * 86400e3);
setOwner('test #3', bob.pub); fresh(); revoked.add('tokA');
r = await refreshAll(env);
ok('4e app removed in Discord (401) -> link + wallet index dropped', !kv.has('dlink:1001') && !kv.has('dw:' + bob.pub) && r.dropped === 1);
revoked.clear();
// budget + cursor: 30 linked accounts that all changed, budget 10 -> finishes over several runs
for (let i = 0; i < 30; i++) { const id = 'z' + String(i).padStart(3, '0'); dUsers['t' + id] = { id, username: id }; await env.VERIFY.put('dlink:' + id, JSON.stringify({ id, wallets: [bob.pub], at: 't' + id, rt: 'r-t' + id, exp: Date.now() + 7 * 86400e3, last: 'x' }), { metadata: { w: [bob.pub], l: 'x', e: Date.now() + 7 * 86400e3 } }); }
let runs = 0; do { r = await refreshAll(env, 10); runs++; } while ([...kv].some(([k, e]) => k.startsWith('dlink:z') && e.m.l === 'x') && runs < 10);
ok('4f budgeted refresh finishes over runs', runs >= 3 && runs < 10 && roleConn['z029'].metadata.quackers === '1', 'runs ' + runs);

// ---- 5 register metadata ----
ok('5a register needs admin key', (await post('/discord/register', {}, { authorization: 'Bearer nope' })).r.status === 401);
x = await post('/discord/register', {}, { authorization: 'Bearer admin-test' });
ok('5b register sends 4 integer fields with bot token', x.r.status === 200 && putMeta.auth === 'Bot bot' && putMeta.body.length === 4 && putMeta.body.every((f) => f.type === 2 && /^[a-z0-9_]{1,50}$/.test(f.key) && f.name.length <= 100 && f.description.length <= 200));
const noDiscord = await worker.fetch(new Request(SITE + '/discord/link'), { ...env, DISCORD_CLIENT_ID: '' });
ok('5c Discord not set up -> 503', noDiscord.status === 503);
ok('5d check page served', (await call('/')).t.includes('Prove you hold a sealed item'));
ok('5e unknown route 404', (await call('/nope')).r.status === 404);

// ---- 6 many seals: getMultipleAccounts chunks of 100 ----
for (let i = 0; i < 230; i++) nft('test bulk ' + i, Q, carol.pub, i % 2);
fresh(); x = await call('/v1/wallet/' + carol.pub);
ok('6a 230+ NFTs read in 100-account chunks', x.j.sealed === 230 && x.j.unbroken === 115, x.j.sealed + '/' + x.j.unbroken);
setOwner('test #1', carol.pub);
c = (await post('/v1/challenge', { wallet: carol.pub })).j;
x = await post('/v1/verify', { wallet: carol.pub, issued: c.issued, nonce: c.nonce, signature: await sign(carol.k, c.message) });
ok('6b signed check with 230+ items (a just-bought NFT waits for the next snapshot)', x.j.verified && x.j.sealed === 230, String(x.j.sealed));
fresh(); x = await post('/v1/verify', { wallet: carol.pub, issued: c.issued, nonce: c.nonce, signature: await sign(carol.k, c.message) });
ok('6c after the snapshot refresh it counts', x.j.sealed === 231, String(x.j.sealed));


// ---- 7 MCP over HTTP (read-only tools) ----
nft('test listed', Q, bob.pub, 2, true);
const rpcM = (method, params, id = 1) => post('/mcp', { jsonrpc: '2.0', id, method, params }, { accept: 'application/json, text/event-stream' });
const tool = async (name, args = {}) => { const x = await rpcM('tools/call', { name, arguments: args }); return x.j.result; };
fresh();
x = await rpcM('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
ok('7a initialize echoes a supported protocol and names the server', x.j.result.protocolVersion === '2025-06-18' && x.j.result.serverInfo.name === 'qumint' && !!x.j.result.capabilities.tools);
x = await rpcM('initialize', { protocolVersion: '1999-01-01' });
ok('7b unknown protocol -> server offers its latest', x.j.result.protocolVersion === '2025-11-25');
x = await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' });
ok('7c notification -> 202, no body', x.r.status === 202 && x.t === '');
x = await rpcM('tools/list', {});
ok('7d tools/list: 8 read-only tools', x.j.result.tools.length === 8 && x.j.result.tools.every((t) => t.annotations.readOnlyHint && t.inputSchema.type === 'object'));
let t = await tool('qumint_collections');
ok('7e collections hides the smoke-test creator', !t.isError && t.structuredContent.collections.length === 2 && !t.structuredContent.collections.some((c) => c.name === 'test hidden'));
t = await tool('qumint_collection', { collection: 'quackers' });
ok('7f collection by alias with floor price from listings', t.structuredContent.collection === Q && t.structuredContent.floorSol === '0.25', JSON.stringify(t.structuredContent));
t = await tool('qumint_check_seal', { asset: assets['test listed'].asset });
ok('7g check_seal live: listed, price, seals broken', t.structuredContent.sealed && t.structuredContent.listed && t.structuredContent.priceSol === '0.25' && t.structuredContent.sealsBroken === 2 && t.structuredContent.live);
t = await tool('qumint_check_seal', { asset: rnd() });
ok('7h check_seal on an unknown asset -> sealed false', t.structuredContent.sealed === false);
t = await tool('qumint_check_seal', { asset: 'not-an-address' });
ok('7i bad address -> tool error, not a crash', t.isError === true && /address/.test(t.content[0].text));
setNonce('test #3', 1);
t = await tool('qumint_check_seal', { asset: assets['test #3'].asset });
ok('7j check_seal re-reads the chain (nonce moved after the snapshot)', t.structuredContent.sealsBroken === 1 && t.structuredContent.unbroken === false);
t = await tool('qumint_wallet', { wallet: bob.pub });
ok('7k wallet holdings (public data, verified false)', t.structuredContent.verified === false && t.structuredContent.sealed === 2, String(t.structuredContent.sealed));
t = await tool('qumint_vaults', { wallet: alice.pub });
ok('7l vaults for a wallet (other mints ignored)', t.structuredContent.count === 2 && t.structuredContent.totalQumint === '1250001.5', t.structuredContent.totalQumint);
t = await tool('qumint_vaults', {});
ok('7m vault totals across Qumint', t.structuredContent.count === 2 && t.structuredContent.owners === 1);
t = await tool('qumint_listings', { collection: 'quackers' });
ok('7n listings', t.structuredContent.listings.length === 1 && t.structuredContent.listings[0].priceSol === '0.25');
t = await tool('qumint_about');
ok('7o about: honest wording (resistant, not proof)', /not quantum-proof/.test(JSON.stringify(t.structuredContent)));
x = await rpcM('nope/method', {});
ok('7p unknown method -> -32601', x.j.error.code === -32601);
x = await post('/mcp', [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
ok('7q batch: answers only the requests', Array.isArray(x.j) && x.j.length === 2 && x.j[0].id === 1 && x.j[1].id === 2);
x = await call('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
ok('7r parse error -> -32700', x.r.status === 400 && x.j.error.code === -32700);
x = await call('/mcp', { method: 'OPTIONS' });
ok('7s CORS preflight allows the MCP headers', x.r.status === 204 && /mcp-protocol-version/.test(x.r.headers.get('access-control-allow-headers')));
x = await call('/mcp', { method: 'DELETE' });
ok('7t DELETE -> 405', x.r.status === 405);
x = await call('/mcp');
ok('7u GET in a browser -> a short help page', x.r.status === 200 && /remote MCP server/.test(x.t));

// ---- 8 builder tiers (vault QUMINT for higher limits) ----
_resetRate();
const rpcAs = (method, params, headers = {}) => post('/mcp', { jsonrpc: '2.0', id: 9, method, params }, headers);
x = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} });
ok('8a no key -> free tier, 30/min', x.j.result.structuredContent.tier === 'free' && x.j.result.structuredContent.callsPerMinute === 30);
const getKey = async (who) => { const c = (await post('/mcp/key/challenge', { wallet: who.pub })).j; return post('/mcp/key', { wallet: who.pub, issued: c.issued, nonce: c.nonce, signature: await sign(who.k, c.message) }); };
x = await getKey(alice);
ok('8b signed key for a 1.25M-vault wallet -> pro', x.r.status === 200 && x.j.key.startsWith('qmk_') && x.j.tier === 'pro' && x.j.vaultedQumint === 1250001, JSON.stringify(x.j));
const aliceKey = x.j.key;
x = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, { authorization: 'Bearer ' + aliceKey });
ok('8c pro key -> 1200/min', x.j.result.structuredContent.tier === 'pro' && x.j.result.structuredContent.callsPerMinute === 1200 && x.j.result.structuredContent.wallet === alice.pub);
x = await getKey(bob);
const bobKey = x.j.key;
ok('8d key for a wallet with no vault -> free', x.j.tier === 'free');
x = await rpcAs('tools/list', {}, { authorization: 'Bearer ' + aliceKey.slice(0, -2) + 'xx' });
ok('8e tampered key -> 401', x.r.status === 401 && x.j.error.code === -32001);
c = (await post('/mcp/key/challenge', { wallet: bob.pub })).j;
x = await post('/mcp/key', { wallet: bob.pub, issued: c.issued, nonce: c.nonce, signature: await sign(alice.k, c.message) });
ok('8f key needs the wallet\'s own signature', x.r.status === 401);
c = (await post('/v1/challenge', { wallet: bob.pub })).j;
x = await post('/mcp/key', { wallet: bob.pub, issued: c.issued, nonce: c.nonce, signature: await sign(bob.k, c.message) });
ok('8g a message signed for another purpose is refused', x.r.status === 401);
_resetRate();
let limited = 0;
for (let i = 0; i < 31; i++) { const y = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, { authorization: 'Bearer ' + bobKey }); if (y.j.error) limited = i + 1; }
ok('8h free tier: call 31 in a minute is refused with retry info', limited === 31);
x = await rpcAs('tools/list', {}, { authorization: 'Bearer ' + bobKey });
ok('8i tools/list is not counted', !!x.j.result);
x = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, { authorization: 'Bearer ' + aliceKey });
ok('8j the limit is per key (pro key unaffected)', !x.j.error);
x = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, { 'cf-connecting-ip': '203.0.113.9' });
ok('8k no key: limited per IP, a different IP is fine', !x.j.error);
x = await call('/mcp/key');
ok('8l key page', x.r.status === 200 && /builder key/.test(x.t));

// ---- qumint.fun/mcp forwarder ----
_resetRate();
const fwdH = (ip, key = 'f'.repeat(32)) => ({ 'cf-connecting-ip': '198.51.100.7', 'x-qumint-fwd-key': key, 'x-qumint-fwd-ip': ip, 'x-qumint-fwd-origin': 'https://qumint.fun' });
let lim = 0;
for (let i = 0; i < 31; i++) { const y = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, fwdH('203.0.113.50')); if (y.j.error) lim = i + 1; }
ok('9a forwarded: limit is per real caller IP', lim === 31);
x = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, fwdH('203.0.113.51'));
ok('9b forwarded: another caller behind the same host is fine', !x.j.error);
for (let i = 0; i < 31; i++) await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, fwdH('203.0.113.60', 'x'.repeat(32)));
x = await rpcAs('tools/call', { name: 'qumint_tier', arguments: {} }, fwdH('203.0.113.61', 'x'.repeat(32)));
ok('9c wrong forwarder key: IP header ignored (counted as the sender)', !!x.j.error);
x = await call('/mcp', { headers: fwdH('203.0.113.52') });
ok('9d help page shows qumint.fun when forwarded', x.r.status === 200 && x.t.includes('https://qumint.fun/mcp/'));
x = await call('/mcp', { headers: fwdH('203.0.113.52', 'x'.repeat(32)) });
ok('9e help page ignores origin from an unproven forwarder', !x.t.includes('https://qumint.fun/mcp/'));
c = (await post('/mcp/key/challenge', { wallet: bob.pub }, fwdH('203.0.113.53'))).j;
ok('9f key message names qumint.fun when forwarded', c.message.includes('qumint.fun') && !c.message.includes(SITE));
x = await post('/mcp/key', { wallet: bob.pub, issued: c.issued, nonce: c.nonce, signature: await sign(bob.k, c.message) }, fwdH('203.0.113.53'));
ok('9g key flow works through the forwarder', x.r.status === 200 && x.j.key.startsWith('qmk_') && x.j.use.includes('https://qumint.fun/mcp/'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
