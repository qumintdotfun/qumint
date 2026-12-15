// The tools an AI agent sees. Reads answer at once. Anything that spends SOL or breaks a seal
// becomes a request that a person approves on the local page (or, for small mints/buys, an
// allowance the person set in config.json).
import { addr, key, eq } from './sol.mjs';
import { Qumint, sol, qumintUi, resolveCollection, receiveCode } from './qumint.mjs';
import * as S from './store.mjs';

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const RO = { readOnlyHint: true, openWorldHint: true };
const WR = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

export const TOOLS = [
  { name: 'qumint_status', title: 'Signer status', annotations: RO, inputSchema: obj({}),
    description: 'Start here. Shows the network, the agent wallet address and SOL balance, whether the signer is set up and unlocked, the spending limits and what was spent today.' },
  { name: 'qumint_collections', title: 'List collections', annotations: RO, inputSchema: obj({}),
    description: 'Lists every Qumint collection: name, address, mint price, minted / supply, whether minting is open.' },
  { name: 'qumint_collection', title: 'One collection', annotations: RO, inputSchema: obj({ collection: str('collection address, or "quackers"') }, ['collection']),
    description: 'Details of one collection: price, supply, mint rules, fees, holders, Unbroken count, listings and floor price, and how many the agent wallet minted.' },
  { name: 'qumint_check_seal', title: 'Check a seal', annotations: RO, inputSchema: obj({ asset: str('the NFT (asset) address') }, ['asset']),
    description: 'Checks one sealed NFT: owner, collection, seals broken so far (0 = Unbroken), listing, any signed action waiting on-chain, and whether this signer\'s words hold its current seal.' },
  { name: 'qumint_nfts', title: 'Sealed NFTs of a wallet', annotations: RO, inputSchema: obj({ wallet: str('wallet address (default: the agent wallet)'), collection: str('optional collection address or "quackers"') }),
    description: 'Lists the sealed Qumint NFTs a wallet owns, with seal count, Unbroken and listing status.' },
  { name: 'qumint_vaults', title: 'Seal Vaults of a wallet', annotations: RO, inputSchema: obj({ wallet: str('wallet address (default: the agent wallet)') }),
    description: 'Reads the QUMINT Seal Vaults a wallet owns: amount (settled + pending), lock time. Read only: vault deposits and withdrawals stay on qumint.fun for now.' },
  { name: 'qumint_listings', title: 'NFTs for sale', annotations: RO, inputSchema: obj({ collection: str('optional collection address or "quackers"') }),
    description: 'Lists sealed NFTs for sale on qumint.fun, cheapest first.' },
  { name: 'qumint_receive_code', title: 'Receive code', annotations: { readOnlyHint: true }, inputSchema: obj({ asset: str('the NFT someone wants to send to the agent wallet') }, ['asset']),
    description: 'Makes the receive code (wallet:seal) someone needs to send a specific sealed NFT to the agent wallet, so that this signer\'s words guard it next. Needs the signer unlocked.' },
  { name: 'qumint_request', title: 'Request status', annotations: RO, inputSchema: obj({ request_id: str('the id a write tool returned') }, ['request_id']),
    description: 'Status of a request that is waiting for the person\'s approval: waiting, running, done (with signatures), denied, failed or expired.' },

  { name: 'qumint_setup', title: 'Set up the signer', annotations: { readOnlyHint: false }, inputSchema: obj({}),
    description: 'One time: opens a page on this computer where the person creates (or imports) the 24 seal words and a passphrase. A new agent wallet is created. The words are shown only on that page, never to the AI.' },
  { name: 'qumint_unlock', title: 'Unlock', annotations: { readOnlyHint: false }, inputSchema: obj({}),
    description: 'Opens a page where the person types the passphrase, so reads that need the words (receive codes, "is this my seal") work for a while. Signs nothing.' },
  { name: 'qumint_launch_collection', title: 'Launch a collection', annotations: WR,
    inputSchema: obj({ name: str('collection name, up to 24 bytes'), metadata_uri: str('https/ar/ipfs link to the collection JSON, or a folder ending in "/" holding collection.json and 1.json, 2.json, …'),
      price_sol: str('mint price in SOL, e.g. "0.05"'), max_supply: num('how many NFTs can be minted'), royalty_percent: num('resale royalty % (at least the platform minimum)'),
      holder_share_percent: num('optional: % of the royalty paid to holders'), start_time: str('optional ISO time when minting opens'), max_per_wallet: num('optional per-wallet mint limit, 0 = none') },
    ['name', 'metadata_uri', 'price_sol', 'max_supply']),
    description: 'Launches a new sealed collection with the agent wallet as creator. Needs the person\'s approval on the local page.' },
  { name: 'qumint_mint', title: 'Mint', annotations: WR, inputSchema: obj({ collection: str('collection address or "quackers"'), count: num('how many (default 1)') }, ['collection']),
    description: 'Mints sealed NFTs to the agent wallet. Each gets seal #0 from this signer\'s words. Needs approval, unless it is inside the person\'s allowance.' },
  { name: 'qumint_send_nft', title: 'Send a sealed NFT', annotations: WR,
    inputSchema: obj({ asset: str('the NFT address'), to: str('the receiver\'s receive code "wallet:code" (best), or a wallet address (then THIS signer keeps the seal)') }, ['asset', 'to']),
    description: 'Sends a sealed NFT from the agent wallet. Breaks the current seal. Always needs the person\'s approval.' },
  { name: 'qumint_list_nft', title: 'List for sale', annotations: WR, inputSchema: obj({ asset: str('the NFT address'), price_sol: str('price in SOL') }, ['asset', 'price_sol']),
    description: 'Lists a sealed NFT for sale on qumint.fun. Breaks the current seal. Always needs approval.' },
  { name: 'qumint_cancel_listing', title: 'Cancel a listing', annotations: WR, inputSchema: obj({ asset: str('the NFT address') }, ['asset']),
    description: 'Cancels a listing; the NFT stays in the agent wallet. Breaks the current seal. Always needs approval.' },
  { name: 'qumint_buy_nft', title: 'Buy', annotations: WR, inputSchema: obj({ asset: str('the NFT address'), max_price_sol: str('the most you will pay, in SOL') }, ['asset', 'max_price_sol']),
    description: 'Buys a listed sealed NFT into the agent wallet. Needs approval, unless it is inside the person\'s allowance.' },
  { name: 'qumint_export_wallet', title: 'Export wallet key', annotations: { readOnlyHint: false }, inputSchema: obj({}),
    description: 'Opens a page where the person can see the agent wallet\'s secret key (to import it into Phantom and move SOL out). The key is shown only on that page.' },
].map((t) => ({ ...t, annotations: { title: t.title, ...t.annotations } }));

export const INSTRUCTIONS = `Qumint: sealed NFTs on Solana. Each NFT is frozen and moves only with a one-time, hash-based (quantum-resistant) seal signature.
This server is a local signer. It holds the seal words and an agent wallet on the person's computer. You never see them.
- Call qumint_status first. If it is not set up, call qumint_setup and ask the person to finish the page that opens.
- Reads are instant. Writes (launch, mint, send, list, cancel, buy) open an approval page in the person's browser. Ask them to read it and type "confirm".
  If a write returns status "waiting_for_approval", wait for the person and then call qumint_request with the id.
- A seal signs exactly one message. Never retry a sealed action with different details; if one failed after posting, run the same request again.
- Amounts are SOL strings like "0.05". Collections can be given by address or "quackers".`;

const asJson = (o) => JSON.parse(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? (v.length === 32 ? addr(v) : Buffer.from(v).toString('hex')) : v)));

export class Handlers {
  constructor(cfg, rpc, actions, approvals) { this.cfg = cfg; this.rpc = rpc; this.A = actions; this.ap = approvals; this.q = actions.q; }
  me(w) { if (w) return addr(key(w)); const a = this.A.walletAddr(); if (!a) throw new Error('the signer is not set up yet: call qumint_setup'); return a; }

  async call(name, args = {}) {
    const f = this['t_' + name.replace(/^qumint_/, '')];
    if (!f) throw new Error('unknown tool ' + name);
    return asJson(await f.call(this, args));
  }

  async t_status() {
    const w = this.A.walletAddr(), s = S.unlocked();
    return {
      network: this.cfg.network, program: this.cfg.program, rpc: this.cfg.rpc.replace(/api-key=[^&]+/, 'api-key=…'),
      setUp: S.hasKeystore(), wallet: w, solBalance: w ? sol(await this.rpc.balance(w)) : null,
      unlocked: !!s, unlockedMinutesLeft: s ? Math.ceil((s.until - Date.now()) / 60e3) : 0,
      limits: this.cfg.limits, autoApproveUnderSol: this.cfg.autoApproveUnderSol, spentTodaySol: sol(S.spentToday()),
      approvalPage: `http://127.0.0.1:${this.ap.port}/ (the person can open it to see waiting approvals)`,
      next: !S.hasKeystore() ? 'call qumint_setup' : undefined,
    };
  }
  async t_collections() {
    const Ls = await this.q.launches();
    const t = Math.floor(Date.now() / 1000);
    return { collections: Ls.sort((a, b) => b.minted - a.minted).map((L) => ({
      name: L.name, collection: L.collection, creator: L.creator, priceSol: sol(L.priceLamports), minted: L.minted, maxSupply: L.maxSupply,
      mintOpen: L.minted < L.maxSupply && !(L.startTs > t), opensAt: L.startTs > t ? new Date(L.startTs * 1000).toISOString() : undefined,
      maxPerWallet: L.maxPerWallet || 0, site: `https://qumint.fun/#/mint/${addr(L.collection)}` })) };
  }
  async t_collection({ collection }) {
    const col = resolveCollection(collection);
    const [L, platform] = await Promise.all([this.q.launch(col), this.q.platform()]);
    if (!L) throw new Error('not a Qumint collection');
    const seals = await this.q.sealsOf(col);
    const cores = await this.q.cores(seals.map((s) => s.asset));
    const owners = new Set(cores.filter(Boolean).map((c) => addr(c.owner)));
    const listed = seals.filter((s) => s.listed).sort((a, b) => (a.priceLamports < b.priceLamports ? -1 : 1));
    const w = this.A.walletAddr();
    return {
      name: L.name, collection: col, launch: L.address, creator: L.creator, metadata: L.uri,
      priceSol: sol(L.priceLamports), minted: L.minted, maxSupply: L.maxSupply,
      mintOpensAt: L.startTs ? new Date(L.startTs * 1000).toISOString() : 'open', maxPerWallet: L.maxPerWallet || 0,
      royaltyPercent: L.royaltyBps / 100, holderSharePercentOfRoyalty: (L.holderShareBps || 0) / 100,
      platformFeePercent: platform ? platform.feeBps / 100 : null, saleFeePercent: platform ? platform.saleFeeBps / 100 : null,
      holders: owners.size, unbroken: seals.filter((s) => s.nonce === 0n).length, listed: listed.length,
      floorSol: listed.length ? sol(listed[0].priceLamports) : null,
      agentWalletMinted: w ? await this.q.walletMints(L.address, w) : null,
    };
  }
  async t_check_seal({ asset }) {
    const a = key(asset);
    const [s, c] = await Promise.all([this.q.seal(a), this.q.core(a)]);
    if (!s) return { asset: addr(a), sealed: false, note: 'not a sealed Qumint NFT' };
    const L = await this.q.launch(s.collection);
    let pending = null; try { const it = await this.q.liveIntent(s.address, s.nonce); if (it) pending = it.action.kind === 'list' ? `list for ${sol(it.action.priceLamports)} SOL` : `send to ${addr(it.action.newOwner)}`; } catch (e) { pending = e.message; }
    const u = S.unlocked();
    return {
      asset: addr(a), sealed: true, name: c ? c.name : null, owner: c ? addr(c.owner) : null,
      collection: addr(s.collection), collectionName: L ? L.name : null,
      sealsBroken: Number(s.nonce), unbroken: s.nonce === 0n,
      listed: s.listed, priceSol: s.listed ? sol(s.priceLamports) : null, seller: s.listed ? addr(s.seller) : null,
      signedActionWaiting: pending,
      thisSignerHoldsSeal: u ? eq(S.sealKey(a, s.nonce), s.currentSeal) : 'unknown (signer locked: call qumint_unlock)',
      currentSealKey: Buffer.from(s.currentSeal).toString('hex'),
    };
  }
  async t_nfts({ wallet, collection }) {
    const w = this.me(wallet);
    const rows = await this.q.nftsOf(w, collection ? resolveCollection(collection) : null);
    const u = S.unlocked();
    return { wallet: w, count: rows.length, nfts: rows.map(({ s, c }) => ({
      asset: addr(s.asset), name: c.name, collection: addr(s.collection), sealsBroken: Number(s.nonce), unbroken: s.nonce === 0n,
      listed: s.listed, priceSol: s.listed ? sol(s.priceLamports) : null,
      thisSignerHoldsSeal: u ? eq(S.sealKey(s.asset, s.nonce), s.currentSeal) : undefined })) };
  }
  async t_vaults({ wallet }) {
    const w = this.me(wallet);
    const vs = await this.q.vaultsOf(w);
    const total = vs.reduce((n, v) => n + v.settled + v.pending, 0n);
    return { wallet: w, vaults: vs.map((v) => ({ vault: addr(v.address), qumint: qumintUi(v.settled + v.pending), settled: qumintUi(v.settled), pending: qumintUi(v.pending),
      lockedUntil: v.lockUntil > 0 ? new Date(v.lockUntil * 1000).toISOString() : null, sealsBroken: v.nonce })), totalQumint: qumintUi(total),
      note: 'deposits and withdrawals: qumint.fun/#/token (each needs a typed "confirm" and the seed-backup warning there)' };
  }
  async t_listings({ collection }) {
    let seals = await this.q.listed();
    if (collection) { const c = resolveCollection(collection); seals = seals.filter((s) => addr(s.collection) === c); }
    seals.sort((a, b) => (a.priceLamports < b.priceLamports ? -1 : 1));
    seals = seals.slice(0, 50);
    const cores = await this.q.cores(seals.map((s) => s.asset));
    return { listings: seals.map((s, i) => ({ asset: addr(s.asset), name: cores[i] ? cores[i].name : null, collection: addr(s.collection), priceSol: sol(s.priceLamports), seller: addr(s.seller), sealsBroken: Number(s.nonce) })) };
  }
  async t_receive_code({ asset }) {
    if (!S.hasKeystore()) throw new Error('the signer is not set up yet: call qumint_setup');
    if (!S.unlocked()) return this.t_unlock();
    const s = await this.q.seal(asset);
    if (!s) throw new Error('not a sealed Qumint NFT');
    return { asset: addr(key(asset)), receiveCode: receiveCode(this.A.walletAddr(), S.sealKey(asset, s.nonce + 1n)), forSeal: Number(s.nonce) + 1,
      note: 'give this to the current owner. it only works while the NFT is at its current seal; make a fresh one if it moves first.' };
  }
  async t_request({ request_id }) {
    const r = this.ap.reqs.get(String(request_id));
    if (!r) throw new Error('no such request (requests are kept until the signer restarts)');
    if (['waiting', 'running'].includes(r.status)) await this.ap.wait(r, 20_000);
    return this.ap.view(r);
  }

  // ---------- writes ----------
  async t_setup() {
    if (S.hasKeystore()) return { setUp: true, wallet: S.keystoreWallet(), note: 'already set up. to start over, move keystore.json out of ' + S.HOME };
    const req = this.ap.add('setup'); this.ap.open(req);
    return this.pending(req, 'A setup page opened in the person\'s browser. Ask them to write down the 24 words, choose a passphrase and type confirm. Then call qumint_status.');
  }
  async t_unlock() {
    if (!S.hasKeystore()) throw new Error('the signer is not set up yet: call qumint_setup');
    if (S.unlocked()) return { unlocked: true };
    const req = this.ap.add('unlock'); this.ap.open(req);
    await this.ap.wait(req, 40_000);
    return req.status === 'done' ? { unlocked: true } : this.pending(req, 'An unlock page opened in the person\'s browser. Ask them to type the passphrase there (never in this chat), then try again.');
  }
  async t_export_wallet() {
    if (!S.hasKeystore()) throw new Error('the signer is not set up yet');
    const req = this.ap.add('export'); this.ap.open(req);
    return this.pending(req, 'A page opened in the person\'s browser that can show the agent wallet key after the passphrase and "confirm". It is shown only there.');
  }
  t_launch_collection(a) { return this.action(() => this.A.planLaunch(a)); }
  t_mint(a) { return this.action(() => this.A.planMint({ ...a, collection: resolveCollection(a.collection) })); }
  t_send_nft(a) { return this.action(() => this.A.planSeal('send', a)); }
  t_list_nft(a) { return this.action(() => this.A.planSeal('list', a)); }
  t_cancel_listing(a) { return this.action(() => this.A.planSeal('cancel', a)); }
  t_buy_nft(a) { return this.action(() => this.A.planBuy(a)); }

  async action(planFn) {
    if (!S.hasKeystore()) throw new Error('the signer is not set up yet: call qumint_setup first');
    const plan = await planFn();
    const run = plan.run;
    plan.run = async () => { if (plan.spend) this.A.checkSpend(plan.spend); return run(); }; // limits re-checked at run time
    const req = this.ap.add('action', plan);
    if (plan.auto && S.unlocked()) {
      this.ap.run(req);
      return this.settle(req, 'Running inside the allowance.');
    }
    this.ap.open(req);
    return this.settle(req, 'An approval page opened in the person\'s browser on this computer. Ask them to check it and type "confirm". Then call qumint_request with this request id.');
  }
  async settle(req, msg) {
    const until = Date.now() + 45_000;
    while (['waiting', 'running'].includes(req.status) && Date.now() < until) await this.ap.wait(req, until - Date.now());
    return ['waiting', 'running'].includes(req.status) ? this.pending(req, msg) : this.ap.view(req);
  }
  pending(req, message) {
    return { request: req.id, status: req.status === 'waiting' ? 'waiting_for_approval' : req.status, action: req.plan ? req.plan.title : req.kind, message };
  }
}
