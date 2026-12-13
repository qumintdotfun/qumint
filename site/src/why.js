// "why qumint": what makes a qumint NFT different, for collectors and creators.
// Pure html builders. Live/next tags follow the same config flags the rest of the site uses,
// so items flip to "live" on their own when a feature is switched on.

const tag = (live) => live ? '<span class="wtag ok">live</span>' : '<span class="wtag">next</span>';
const card = (f) => `<div class="card pad wcard${f.live ? '' : ' next'}"><div class="between"><span class="g b">${f.n}</span>${tag(f.live)}</div><h3>${f.t}</h3><p class="mut">${f.d}</p>${f.link ? `<a class="sm" href="${f.link[0]}"${f.link[2] ? ` data-scroll="${f.link[2]}"` : ''}>${f.link[1]} →</a>` : ''}</div>`;

export function features(flags = {}) {
  const collect = [
    { t: 'ownership held by a seal', live: true, d: 'every NFT is frozen on-chain. it moves only with its seal: a one-time, hash-based key made from your own seed. a wallet signature alone can\'t move it. quantum-resistant ownership, checked by the program on every move.', link: ['#/docs', 'how seals work', 'd-crypto'] },
    { t: 'unbroken, with a seal history', live: true, d: 'each move breaks the current seal and installs a new one. an NFT that never moved wears the unbroken badge. every NFT page shows its full seal history, read from chain.' },
    { t: 'creators can pass royalties to holders', live: true, d: 'a creator can route part of their resale royalty to the people holding the collection. the split is set at launch and locked for good. each NFT claims its part on-chain from its own page.', link: ['#/docs', 'fees', 'd-fees'] },
    { t: 'fair mints', live: true, d: 'allowlists checked on-chain, a per-wallet limit, a start time, and only direct wallet mints (no contract calls). hidden reveals lock the art order with a provenance hash before the first mint.' },
    { t: 'royalties are never skipped', live: true, d: 'sealed NFTs trade only on the qumint market, because only the qumint program can move them. the creator\'s royalty is part of every resale.' },
    { t: 'quackers holders get 30%', live: true, d: '30% of qumint\'s platform income goes to an on-chain pool for Quantum Quackers holders. each duck claims its part from its NFT page.', link: ['#/flywheel', 'the flywheel'] },
  ];
  const create = [
    { t: 'open launchpad', live: true, d: 'anyone with a solana wallet can launch. free to launch: you pay network fees, a little rent and art storage.', link: ['#/launch', 'launch a collection'] },
    { t: 'flat 1.5%, royalties 100% yours', live: true, d: 'qumint takes a flat 1.5% on mints and resales. your royalty (up to 25%) is paid in full to you, or partly to your holders if you choose.' },
    { t: 'built-in layer generator', live: true, d: 'no art tools needed. drop in your trait layers, set how rare each trait is, add rules and 1/1s, check every piece, then send the set straight to a launch. it runs in your browser. nothing uploads until you launch.', link: ['#/generate', 'generate a collection'] },
    { t: 'arweave or ipfs, your pick', live: true, d: '<strong>arweave</strong> (default): pay once, stored permanently. up to 100 KB per file is free, bigger files are paid in SOL. <strong>ipfs</strong>: content-addressed, online as long as it stays pinned, using your own pinning account (pinata, filebase or lighthouse). or paste a link you already host.' },
    { t: 'generative drops + hidden reveal', live: true, d: 'upload one image for an edition or a folder for a generative set. reveal when you choose, with rarity ranks for every piece after.' },
    { t: 'terms locked at launch', live: true, d: `name, art, supply, royalty and holder share can't be changed by anyone${flags.setPrice ? '. the creator can lower the price, never raise it.' : ', and neither can the price.'} buyers see exactly what they get.` },
    { t: 'open source', live: true, d: 'the program and the site are public under apache-2.0. read every line of the code that guards your NFTs.', link: ['https://github.com/qumintdotfun/qumint', 'github'] },
  ];
  const next = [
    { t: 'price never goes up', live: !!flags.setPrice, d: 'once a mint is live, its price can never be raised, so nobody pays more than the price they saw.' },
    { t: 'seal vault for QUMINT', live: !!flags.vault, d: 'lock QUMINT under the same kind of hash-based seal that guards the NFTs.', link: flags.vault ? ['#/qumint', 'open the vault'] : null },
    { t: 'sealed gifting', live: !!flags.gift, d: 'send a sealed NFT to a friend as a gift.', link: flags.gift ? ['#/gift', 'send a gift'] : null },
  ];
  let n = 0;
  for (const f of [...collect, ...create, ...next]) f.n = String(++n).padStart(2, '0');
  return { collect, create, next };
}

export function page(flags = {}) {
  const F = features(flags);
  const nextLive = F.next.filter((f) => f.live), nextSoon = F.next.filter((f) => !f.live);
  return `
<div class="stack">
<header class="stack sm">
  <span class="lab g">why qumint</span>
  <h1 class="wm big">what makes a qumint NFT different<span class="g">_</span></h1>
  <p class="lead">a normal NFT is held by a wallet key. a qumint NFT is held by its seal: frozen on-chain, moved only by a one-time hash-based key from your own seed. around that sit fair mints, royalties that can flow to holders, and a flat fee.</p>
  <div class="row"><a class="b1" href="#/explore">explore launches</a><a class="b2" href="#/launch">launch a collection</a></div>
</header>
<section class="stack gapt"><div class="sechead"><div><span class="lab">for collectors</span><h2 class="wm">what you hold</h2></div></div>
  <div class="cards3 wgrid">${F.collect.map(card).join('')}</div></section>
<section class="stack gapt"><div class="sechead"><div><span class="lab">for creators</span><h2 class="wm">what you launch</h2></div></div>
  <div class="cards3 wgrid">${F.create.concat(nextLive).map(card).join('')}</div></section>
<section class="stack gapt"><div class="sechead"><div><span class="lab">how a resale splits</span><h2 class="wm">one sale, worked through</h2><p class="mut">example: 1 SOL resale, 5% royalty, creator passes 40% of it to holders. the numbers are this example's, not a promise.</p></div></div>
  <div class="card pad"><table class="wtab"><tbody>
    <tr><td>seller</td><td class="r">0.935 SOL</td></tr>
    <tr><td>creator (royalty after holder part)</td><td class="r">0.030 SOL</td></tr>
    <tr><td>holders of the collection, claimed per NFT</td><td class="r g">0.020 SOL</td></tr>
    <tr><td>qumint (flat 1.5%)</td><td class="r">0.015 SOL</td></tr>
  </tbody></table><p class="mut sm" style="margin-top:12px">the program does this split inside the buy itself. nothing is held back or sent later by hand.</p></div></section>
${nextSoon.length ? `<section class="stack gapt"><div class="sechead"><div><span class="lab">next</span><h2 class="wm">coming next</h2></div></div>
  <div class="cards3 wgrid">${nextSoon.map(card).join('')}</div></section>` : ''}
</div>`;
}

// short strip for the mint and launch pages: 3 cards and a link to the full page.
export function strip(kind, flags = {}, holderPct = 0) {
  const F = features(flags);
  const pick = kind === 'creator'
    ? [F.create[2], F.create[3], F.create[1], F.collect[2]]
    : [F.collect[0], holderPct > 0 ? { ...F.collect[2], t: `${holderPct}% of this royalty goes to holders`, d: 'this creator routes part of every resale royalty to holders. it\'s locked at launch. each NFT claims its part on-chain from its own page.' } : F.collect[4], F.collect[1]];
  return `<section class="stack gapt wstrip"><div class="sechead"><div><span class="lab g">why qumint</span><h2 class="wm">${kind === 'creator' ? 'why launch here' : 'what you\'re minting'}</h2></div><a class="b2 sm" href="#/why">everything that's different</a></div>
  <div class="cards3 wgrid${pick.length === 4 ? ' two' : ''}">${pick.map((f, i) => card({ ...f, n: String(i + 1).padStart(2, '0') })).join('')}</div></section>`;
}
