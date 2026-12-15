// Every action that spends SOL or breaks a seal. Each one is split in two:
//   plan(...)  reads the chain and describes exactly what will happen (shown on the approval page)
//   run()      runs only after the human approved it, re-checks the chain, signs and sends
// The AI never gets the seed, the wallet key, or a seal signature.
import { key, addr, eq, hex, newKeypair, sendIxs, sleep } from './sol.mjs';
import { Qumint, sol, toLamports, parseReceiveCode } from './qumint.mjs';
import * as S from './store.mjs';

const ERRORS = ['FeeTooHigh', 'RoyaltyTooHigh', 'NameTooLong', 'UriTooLong', 'SoldOut', 'StaleNonce', 'BadSignature', 'BadAction',
  'WrongRecipient', 'NotCoreAsset', 'NotListed', 'PriceChanged', 'NotAllowed', 'Math', 'TooEarly', 'RoyaltyTooLow', 'NothingToClaim',
  'MintNotOpen', 'WalletLimit', 'NoCpi', 'NotOnAllowlist', 'AllowlistClosed', 'StillMinting', 'PriceUnchanged', 'MintLocked',
  'VaultLocked', 'BadLock', 'NotSoldOut'];
export function explain(e) {
  const m = String(e && e.message || e);
  const c = m.match(/"Custom":(\d+)/);
  if (c && +c[1] >= 6000 && ERRORS[+c[1] - 6000]) return `${m} (program error: ${ERRORS[+c[1] - 6000]})`;
  if (/insufficient (funds|lamports)|"InsufficientFundsForRent"|AccountNotFound/i.test(m)) return `${m} (the agent wallet probably needs more SOL)`;
  return m;
}

const now = () => Math.floor(Date.now() / 1000);
const short = (k) => { const s = addr(k); return s.slice(0, 4) + '…' + s.slice(-4); };

export class Actions {
  constructor(cfg, rpc) { this.cfg = cfg; this.rpc = rpc; this.q = new Qumint(rpc, cfg.program); }
  wallet() { return S.need().wallet; }
  walletAddr() { const s = S.unlocked(); return s ? addr(s.wallet.publicKey) : S.keystoreWallet(); }
  send(ixs, extra = []) { return sendIxs(this.rpc, this.wallet(), ixs, extra, { priorityMicroLamports: this.cfg.priorityMicroLamports || 0 }); }

  checkSpend(lamports) {
    const L = this.cfg.limits, per = toLamports(String(L.maxSolPerAction)), day = toLamports(String(L.maxSolPerDay));
    if (lamports > per) throw new Error(`this would spend ${sol(lamports)} SOL; the limit per action is ${sol(per)} SOL (config.json limits.maxSolPerAction)`);
    const used = S.spentToday();
    if (used + lamports > day) throw new Error(`this would bring today's spending to ${sol(used + lamports)} SOL; the daily limit is ${sol(day)} SOL (config.json limits.maxSolPerDay)`);
  }
  async mustOwn(asset) {
    const [s, c] = await Promise.all([this.q.seal(asset), this.q.core(asset)]);
    if (!s) throw new Error('that is not a sealed Qumint NFT');
    if (!c) throw new Error('could not read the NFT');
    const me = this.walletAddr();
    if (addr(c.owner) !== me) throw new Error(`this NFT is owned by ${addr(c.owner)}, not by the agent wallet ${me}`);
    return { s, c };
  }

  // ---------- launch a collection ----------
  async planLaunch(p) {
    const name = String(p.name || '').trim(), uri = String(p.metadata_uri || '').trim();
    if (!name) throw new Error('name is required');
    if (Buffer.byteLength(name) > 24) throw new Error('name is too long (24 bytes max: the program adds " #123456")');
    if (!/^https:\/\/\S+$/.test(uri) && !/^ar:\/\/\S+$/.test(uri) && !/^ipfs:\/\/\S+$/.test(uri)) throw new Error('metadata_uri must be an https://, ar:// or ipfs:// link to the collection metadata (or a folder ending in "/")');
    if (Buffer.byteLength(uri) > 200) throw new Error('metadata_uri is too long (200 bytes max)');
    const priceLamports = toLamports(p.price_sol);
    const maxSupply = Number(p.max_supply);
    if (!Number.isInteger(maxSupply) || maxSupply < 1 || maxSupply > 1_000_000) throw new Error('max_supply must be a whole number from 1 to 1,000,000');
    const platform = await this.q.platform();
    if (!platform) throw new Error('could not read the Qumint platform account (wrong network or program in config.json?)');
    const royaltyBps = Math.round(Number(p.royalty_percent ?? platform.minTradeFeeBps / 100) * 100);
    if (!(royaltyBps >= platform.minTradeFeeBps && royaltyBps <= 2500)) throw new Error(`royalty_percent must be between ${platform.minTradeFeeBps / 100} and 25`);
    const holderShareBps = Math.round(Number(p.holder_share_percent || 0) * 100);
    if (!(holderShareBps >= 0 && holderShareBps <= 10000)) throw new Error('holder_share_percent must be 0 to 100');
    const startTs = p.start_time ? Math.floor(new Date(p.start_time).getTime() / 1000) : 0;
    if (p.start_time && !(startTs > 0)) throw new Error('start_time must be an ISO date like 2026-12-20T15:00:00Z');
    const maxPerWallet = Number(p.max_per_wallet || 0);
    if (!Number.isInteger(maxPerWallet) || maxPerWallet < 0 || maxPerWallet > 65535) throw new Error('max_per_wallet must be 0 (no limit) to 65535');
    const lines = [
      ['Action', 'Launch a new sealed collection'], ['Name', name], ['Metadata', uri],
      ['Mint price', sol(priceLamports) + ' SOL'], ['Supply', String(maxSupply)],
      ['Resale royalty', royaltyBps / 100 + '%' + (holderShareBps ? ` (${holderShareBps / 100}% of it to holders)` : '')],
      ['Minting opens', startTs ? new Date(startTs * 1000).toISOString() : 'right away'],
      ['Per-wallet limit', maxPerWallet ? String(maxPerWallet) : 'none'],
      ['Creator wallet', this.walletAddr() + ' (this agent wallet receives mint proceeds)'],
      ['Cost', 'account rent and network fees only (about 0.01 SOL)'],
    ];
    return {
      kind: 'launch', title: `Launch "${name}"`, lines, spend: 0n, auto: false,
      run: async () => {
        const me = this.wallet();
        const collection = newKeypair();
        const ixs = [this.q.ixCreateLaunch(me.publicKey, collection.publicKey, { name, uri, priceLamports, maxSupply, royaltyBps, holderShareBps })];
        if (startTs || maxPerWallet) ixs.push(this.q.ixSetMintRules(me.publicKey, this.q.launchPda(collection.publicKey), startTs, maxPerWallet));
        const { signature } = await this.send(ixs, [collection]);
        return { collection: addr(collection.publicKey), launch: addr(this.q.launchPda(collection.publicKey)), signature };
      },
    };
  }

  // ---------- mint ----------
  async planMint(p) {
    const col = p.collection;
    const count = Number(p.count || 1);
    if (!Number.isInteger(count) || count < 1 || count > this.cfg.limits.maxMintsPerCall) throw new Error(`count must be 1 to ${this.cfg.limits.maxMintsPerCall}`);
    const [L, platform] = await Promise.all([this.q.launch(col), this.q.platform()]);
    if (!L) throw new Error('that is not a Qumint collection');
    if (L.minted + count > L.maxSupply) throw new Error(`only ${L.maxSupply - L.minted} left in this collection`);
    if (L.startTs && L.startTs > now()) throw new Error(`minting opens ${new Date(L.startTs * 1000).toISOString()}`);
    const me = this.walletAddr();
    if (L.maxPerWallet) {
      const used = me ? await this.q.walletMints(L.address, me) : 0;
      if (used + count > L.maxPerWallet) throw new Error(`this wallet may mint ${Math.max(0, L.maxPerWallet - used)} more (limit ${L.maxPerWallet} per wallet)`);
    }
    const spend = L.priceLamports * BigInt(count);
    this.checkSpend(spend);
    const auto = this.autoOk(spend);
    const lines = [
      ['Action', `Mint ${count} sealed NFT${count > 1 ? 's' : ''}`], ['Collection', `${L.name} (${addr(L.collection)})`],
      ['Price', `${sol(L.priceLamports)} SOL each, ${sol(spend)} SOL total`], ['Plus', 'about 0.005 SOL rent + fees per NFT'],
      ['Minted so far', `${L.minted} / ${L.maxSupply}`], ['Paid from', me || '(agent wallet)'],
      ['Seals', 'each new NFT gets seal #0 from this signer\'s 24 words'],
    ];
    return {
      kind: 'mint', title: `Mint ${count} × ${L.name}`, lines, spend, auto,
      run: async () => {
        const fresh = await this.q.launch(col);
        if (fresh.priceLamports > L.priceLamports) throw new Error('the mint price went up after you approved; nothing was minted');
        const wallet = this.wallet();
        const fee = fresh.priceLamports * BigInt(platform.feeBps) / 10000n, dev = fee * BigInt(platform.treasuryShareBps) / 10000n;
        const bad = await this.q.emptyPayeeProblem([[fresh.creator, fresh.priceLamports - fee, 'creator'], [platform.buyback, fee - dev, 'rewards pool'], [platform.treasury, dev, 'platform fee']]);
        if (bad) throw new Error(bad);
        const minted = [];
        for (let i = 0; i < count; i++) {
          const asset = newKeypair();
          const s0 = S.sealKey(asset.publicKey, 0);
          try {
            const { signature } = await this.send([this.q.ixMintSealed(wallet.publicKey, fresh, asset.publicKey, platform, s0)], [asset]);
            S.addSpent(fresh.priceLamports);
            minted.push({ asset: addr(asset.publicKey), signature });
          } catch (e) {
            if (!minted.length) throw e;
            return { minted, note: `${minted.length} of ${count} minted; the rest stopped: ${explain(e)}` };
          }
        }
        return { minted };
      },
    };
  }

  // ---------- sealed actions: send / list / cancel ----------
  async planSeal(kind, p) {
    const asset = key(p.asset);
    const { s, c } = await this.mustOwn(asset);
    const n = s.nonce;
    let lines, title, toWallet = null, code = null, priceLamports = 0n;
    if (kind === 'send') {
      if (s.listed) throw new Error('this NFT is listed for sale: cancel the listing first');
      const to = String(p.to || '').trim();
      if (to.includes(':')) { code = parseReceiveCode(to); toWallet = code.wallet; } else toWallet = key(to);
      if (addr(toWallet) === this.walletAddr()) throw new Error('that is the agent wallet itself');
      title = `Send ${c.name || short(asset)} to ${short(toWallet)}`;
      lines = [['Action', 'Send a sealed NFT'], ['NFT', `${c.name} (${addr(asset)})`], ['To wallet', addr(toWallet)],
        ['Next seal', code ? 'the receiver\'s (from their receive code): only their 24 words can move it next'
          : 'STAYS WITH THIS SIGNER\'S 24 WORDS: the wallet receives it, but only these words can move it again. use a receive code to hand it to someone else'],
        ['Seal', `seal #${n} signs once and is broken for good`]];
    } else if (kind === 'list') {
      if (s.listed) throw new Error('this NFT is already listed: cancel first to change the price');
      priceLamports = toLamports(p.price_sol);
      if (priceLamports <= 0n) throw new Error('price must be above 0');
      title = `List ${c.name || short(asset)} for ${sol(priceLamports)} SOL`;
      lines = [['Action', 'List a sealed NFT for sale on qumint.fun'], ['NFT', `${c.name} (${addr(asset)})`], ['Price', sol(priceLamports) + ' SOL'],
        ['Seal', `seal #${n} signs the listing and is broken for good; a cancel uses the next seal`]];
    } else {
      if (!s.listed) throw new Error('this NFT is not listed');
      title = `Cancel the listing of ${c.name || short(asset)}`;
      lines = [['Action', 'Cancel a listing (the NFT stays in this wallet)'], ['NFT', `${c.name} (${addr(asset)})`], ['Listed at', sol(s.priceLamports) + ' SOL'],
        ['Seal', `seal #${n} signs once and is broken for good`]];
    }
    return {
      kind, title, lines, spend: 0n, auto: false,
      run: async () => {
        const me = this.wallet().publicKey;
        const fresh = await this.q.seal(asset);
        if (fresh.nonce !== n) throw new Error('this NFT moved on since you approved; nothing was signed');
        if (!eq(S.sealKey(asset, n), fresh.currentSeal)) throw new Error('this signer\'s 24 words do not hold this NFT\'s current seal, so it cannot act on it');
        let action, newOwner;
        if (kind === 'send') { newOwner = toWallet; action = { kind: 'transfer', newOwner: toWallet, nextSeal: code ? code.seal : S.sealKey(asset, n + 1n) }; }
        else if (kind === 'cancel') { newOwner = me; action = { kind: 'transfer', newOwner: me, nextSeal: S.sealKey(asset, n + 1n) }; }
        else { newOwner = asset; action = { kind: 'list', priceLamports, fallbackSeal: S.sealKey(asset, n + 1n) }; }
        const nx = action.kind === 'transfer' ? action.nextSeal : action.fallbackSeal;
        if (eq(nx, fresh.currentSeal)) throw new Error('that receive code is the seal this NFT already has; ask the receiver for a fresh code');
        const sealAddr = this.q.sealPda(asset);
        // One seal, one message: if this seal already signed a posted action, finish THAT one, as signed.
        const live = await this.q.liveIntent(sealAddr, n);
        if (live) {
          const to = live.action.kind === 'transfer' ? live.action.newOwner : asset;
          const { signature } = await this.send([this.q.ixExecute(me, live.payer, fresh, to, me)]);
          return { finishedEarlierAction: true, note: `seal #${n} had already signed another action (${live.action.kind === 'list' ? 'list for ' + sol(live.action.priceLamports) + ' SOL' : 'send to ' + addr(live.action.newOwner)}). a seal signs once, so that action was finished instead of this one.`, signature };
        }
        const intentAddr = this.q.intentPda(sealAddr, me);
        const old = await this.rpc.account(intentAddr);
        if (old) {
          const it = Qumint.decodeIntent(old.data, intentAddr);
          if (it && it.nonce !== n) await this.send([this.q.ixCloseIntent(me, intentAddr, me, sealAddr)]);
          else throw new Error('this NFT has an unfinished signed action that could not be read; not signing again');
        }
        const sig = S.signAction(this.q.pid, asset, n, action);
        const staged = await this.send([this.q.ixStage(me, asset, n, action, sig)]);
        let exec;
        for (let i = 0; ; i++) {
          try { exec = await this.send([this.q.ixExecute(me, me, fresh, newOwner, me)]); break; }
          catch (e) { if (i < 3 && /TooEarly|"Custom":6014/.test(e.message)) { await sleep(2500); continue; } e.message += ` (the signed action is posted on-chain; run the same request again to finish it)`; throw e; }
        }
        return { stageSignature: staged.signature, executeSignature: exec.signature, sealBroken: Number(n), newSealNonce: Number(n) + 1 };
      },
    };
  }

  // ---------- buy ----------
  async planBuy(p) {
    const asset = key(p.asset);
    const s = await this.q.seal(asset);
    if (!s) throw new Error('that is not a sealed Qumint NFT');
    if (!s.listed) throw new Error('this NFT is not for sale');
    const max = toLamports(p.max_price_sol);
    if (s.priceLamports > max) throw new Error(`it is listed at ${sol(s.priceLamports)} SOL, above your max of ${sol(max)} SOL`);
    const [L, platform, c] = await Promise.all([this.q.launch(s.collection), this.q.platform(), this.q.core(asset)]);
    if (addr(s.seller) === this.walletAddr()) throw new Error('the agent wallet is the seller');
    this.checkSpend(s.priceLamports);
    const price = s.priceLamports;
    return {
      kind: 'buy', title: `Buy ${c ? c.name : short(asset)} for ${sol(price)} SOL`, spend: price, auto: this.autoOk(price),
      lines: [['Action', 'Buy a listed sealed NFT'], ['NFT', `${c ? c.name : ''} (${addr(asset)})`], ['Collection', `${L.name} (${addr(L.collection)})`],
        ['Price', sol(price) + ' SOL (refused on-chain if it goes up)'], ['Seller', addr(s.seller)],
        ['Seal', `this signer's 24 words install seal #${Number(s.nonce) + 1} on it`]],
      run: async () => {
        const me = this.wallet().publicKey;
        const fresh = await this.q.seal(asset);
        if (!fresh.listed || fresh.nonce !== s.nonce) throw new Error('the listing changed after you approved; nothing was bought');
        const platformCut = price * BigInt(platform.saleFeeBps) / 10000n, royalty = price * BigInt(L.royaltyBps) / 10000n;
        const holders = royalty * BigInt(L.holderShareBps || 0) / 10000n, dev = platformCut * BigInt(platform.treasuryShareBps) / 10000n;
        const bad = await this.q.emptyPayeeProblem([[fresh.seller, price - platformCut - royalty, 'seller'], [L.creator, royalty - holders, 'creator'], [platform.buyback, platformCut - dev, 'rewards pool'], [platform.treasury, dev, 'platform fee']]);
        if (bad) throw new Error(bad);
        const mySeal = S.sealKey(asset, fresh.nonce + 1n);
        const { signature } = await this.send([this.q.ixBuy(me, fresh, L, platform, price, mySeal)]);
        S.addSpent(price);
        return { asset: addr(asset), signature, sealNonce: Number(fresh.nonce) + 1 };
      },
    };
  }

  autoOk(lamports) {
    const cap = Number(this.cfg.autoApproveUnderSol || 0);
    return cap > 0 && lamports <= toLamports(String(cap));
  }
}
export { hex };
