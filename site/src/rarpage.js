// Rarity page for one collection (#/rarity/<collection>): ranks, trait filters, sort.
// Also the small rank box on the NFT page. Scoring lives in rarity.js.
import * as RA from './rarity.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtScore = (x) => (x >= 100 ? Math.round(x).toString() : x.toFixed(1));

export const css = `<style id="rx-css">
.rx{display:grid;grid-template-columns:260px minmax(0,1fr);gap:20px;align-items:start}
.rx-f{position:sticky;top:16px;padding:14px;display:flex;flex-direction:column;gap:6px;max-height:calc(100vh - 32px);overflow:auto}
.rx-f details{border-bottom:1px solid rgba(165,143,224,.14);padding:6px 0}
.rx-f summary{cursor:pointer;display:flex;justify-content:space-between;font-size:13px;padding:4px 2px;list-style:none}
.rx-f summary::-webkit-details-marker{display:none}
.rx-f summary b{font-weight:500}.rx-f summary span{color:#8E8BAE;font-size:12px}
.rx-f label{display:grid;grid-template-columns:18px 1fr auto;gap:8px;align-items:center;font-size:12px;padding:4px 2px;cursor:pointer;border-radius:6px}
.rx-f label:hover{background:rgba(226,224,242,.04)}
.rx-f label input{margin:0;accent-color:#7FD8B4}
.rx-f label em{font-style:normal;color:#8E8BAE}
.rx-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:14px}
.rx-bar select,.rx-bar input{margin:0;width:auto}
.rx-chips{display:flex;flex-wrap:wrap;gap:6px}
.rx-chips button{font:500 11px 'JetBrains Mono',monospace;padding:4px 9px;border-radius:8px;border:1px solid rgba(127,216,180,.4);background:rgba(127,216,180,.08);color:#7FD8B4;cursor:pointer}
.rx-g{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}
.rx-c{padding:10px;display:flex;flex-direction:column;gap:8px;cursor:pointer;text-align:left;font:inherit;color:inherit;border:1px solid rgba(165,143,224,.18)}
.rx-c:hover{border-color:rgba(127,216,180,.55)}
.rx-c .artbox img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:2}
.rx-c strong{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rx-rk{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:700;padding:3px 8px;border-radius:7px;background:rgba(165,143,224,.16);color:#C9B8F5;white-space:nowrap}
.rx-rk.top{background:rgba(224,185,143,.16);color:#E0B98F}
.rx-rk.mid{background:rgba(127,216,180,.13);color:#7FD8B4}
.rx-st{font-size:11px;color:#8E8BAE}
.rx-st.m{color:#7FD8B4}
.rx-tr{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.rx-tr div{padding:9px 11px;border-radius:12px;background:rgba(165,143,224,.08);border:1px solid rgba(165,143,224,.2)}
.rx-tr span{display:block;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:#A6A3C4}
.rx-tr strong{display:block;margin-top:2px;font-size:14px}
.rx-tr em{font-style:normal;font-size:11px;color:#7FD8B4}
.rx-dlg{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:41;width:min(820px,94vw);max-height:92vh;overflow:auto;padding:20px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:18px;background:rgba(27,28,58,.95)}
.rx-dlg .artbox img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:2}
@media(max-width:860px){.rx{grid-template-columns:1fr}.rx-f{position:static;max-height:none}.rx-dlg{grid-template-columns:1fr}}
</style>`;

const tier = (r, total) => (r <= Math.max(1, Math.ceil(total * 0.01)) ? 'top' : r <= Math.ceil(total * 0.1) ? 'mid' : '');
export const rankBadge = (e, total) => `<span class="rx-rk ${tier(e.rank, total)}" title="rarity score ${fmtScore(e.score)}">rank ${e.rank} / ${total}</span>`;

// ---------- collection page ----------
// L: launch, RV: reveal|null, opts: { minted: () => Promise<Map(file -> asset)>, art: (seed) => html }
export function shell(L, RV) {
  const id = L.collection.toBase58();
  const head = `${css}<div class="crumb"><a href="#/explore">explore</a><span>/</span><a href="#/mint/${id}">${esc(L.name)}</a><span>/</span>rarity</div>
  <div class="sechead" style="margin-bottom:18px"><div><span class="lab g">rarity</span><h1 class="wm">${esc(L.name)} rarity<span class="g">_</span></h1>
  <p class="mut sm" style="max-width:720px">every trait adds 1 ÷ (share of NFTs that have it) to an NFT's score. rarer traits add more. rank 1 is the rarest. a missing trait counts as "none". computed in your browser from the collection's own metadata.</p></div>
  <a class="b2 sm" href="#/mint/${id}">← back to the collection</a></div>`;
  if (!L.uri.endsWith('/')) return head + '<div class="card note">this is an edition: every NFT is the same, so there is nothing to rank.</div>';
  if (RV && !RV.revealed) return head + '<div class="card note">this collection is hidden until the reveal. ranks show up here once the creator reveals, so nobody can snipe a rare piece while minting.</div>';
  return head + '<div id="rxbody"><div class="loading" id="rxload">reading the collection\'s metadata…</div></div><div id="rxdlg"></div>';
}

export async function run(L, RV, opts) {
  const list = RA.filesOf(L, RV); const body = document.getElementById('rxbody');
  if (!list || !body) return;
  let R;
  try { R = await RA.load(L.uri, list, (d, n) => { const el = document.getElementById('rxload'); if (el) el.textContent = `reading metadata ${d} / ${n}…`; }); }
  catch (e) { body.innerHTML = `<div class="card note">${esc(e.message || e)}</div>`; return; }
  if (!body.isConnected) return;
  const st = { on: new Set(), sort: 'rank', q: '', shown: 60, minted: null, onlyMinted: false };
  const total = R.total;
  // filter ids are "typeIndex:valueIndex" (trait names can hold any character)
  const fv = (f) => { const [ti, vi] = f.split(':').map(Number); return [R.types[ti].type, R.types[ti].values[vi].value]; };
  const filters = R.types.map((t, ti) => `<details${R.types.length <= 4 ? ' open' : ''}><summary><b>${esc(t.type)}</b><span>${t.values.length}</span></summary>
    ${t.values.map((v, vi) => `<label><input type="checkbox" data-f="${ti}:${vi}" data-fname="${esc(t.type)}=${esc(v.value)}"><span>${esc(v.value)}</span><em>${v.count} · ${RA.pctTxt(v.count / total)}</em></label>`).join('')}</details>`).join('');
  body.innerHTML = `<div class="rx"><aside class="card rx-f" aria-label="trait filters"><div class="between"><span class="lab">traits</span><button class="b2 sm" type="button" data-rx="clear" style="padding:3px 9px">clear</button></div>
    <label style="grid-template-columns:18px 1fr"><input type="checkbox" data-rx="minted"><span>minted only</span></label>${filters}</aside>
  <div><div class="rx-bar"><div class="rx-chips" id="rxchips"></div><div class="row" style="gap:8px;flex-wrap:nowrap">
    <input id="rxq" placeholder="find #" inputmode="numeric" style="max-width:110px" aria-label="find by number">
    <select id="rxsort" aria-label="sort"><option value="rank">rarest first</option><option value="common">most common first</option><option value="num">by number</option></select></div></div>
    <p class="mut sm" id="rxcount"></p><div class="rx-g" id="rxgrid"></div><div class="center" style="margin-top:16px"><button class="b2 sm" type="button" data-rx="more" id="rxmore" hidden>show more</button></div></div></div>`;
  const all = R.order.map((k) => R.byKey.get(k));
  const pick = () => {
    const by = new Map();
    for (const f of st.on) { const [t, v] = fv(f); if (!by.has(t)) by.set(t, new Set()); by.get(t).add(v); }
    let xs = all.filter((e) => [...by].every(([t, vs]) => vs.has(e.traits.find((x) => x.type === t)?.value)));
    if (st.onlyMinted && st.minted) xs = xs.filter((e) => st.minted.has(e.key));
    if (st.q) xs = xs.filter((e) => String(e.n) === st.q || e.name.endsWith('#' + st.q));
    if (st.sort === 'common') xs = xs.slice().reverse();
    if (st.sort === 'num') xs = xs.slice().sort((a, b) => a.n - b.n);
    return xs;
  };
  const card = (e) => {
    const asset = st.minted && st.minted.get(e.key);
    return `<button type="button" class="card rx-c" data-rxk="${e.key}"><div class="artbox">${opts.art('rx-' + e.key)}${e.image ? `<img src="${esc(e.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</div>
      <strong>${esc(e.name || '#' + e.n)}</strong><div class="between">${rankBadge(e, total)}<span class="rx-st${asset ? ' m' : ''}">${st.minted ? (asset ? 'minted' : 'not minted') : ''}</span></div></button>`;
  };
  const draw = () => {
    const xs = pick();
    document.getElementById('rxcount').textContent = `${xs.length === total ? `all ${total}` : `${xs.length} of ${total}`} NFTs`;
    document.getElementById('rxgrid').innerHTML = xs.length ? xs.slice(0, st.shown).map(card).join('') : '<div class="card note">no NFT has all of these traits.</div>';
    const more = document.getElementById('rxmore'); more.hidden = xs.length <= st.shown; more.textContent = `show ${Math.min(120, xs.length - st.shown)} more`;
    document.getElementById('rxchips').innerHTML = [...st.on].map((f) => { const [t, v] = fv(f); return `<button type="button" data-rxoff="${esc(f)}">${esc(t)}: ${esc(v)} ×</button>`; }).join('');
  };
  const dialog = (key) => {
    const e = R.byKey.get(key); const asset = st.minted && st.minted.get(key);
    const box = document.getElementById('rxdlg');
    box.innerHTML = `<div class="veil" data-rx="close"></div><div class="card rx-dlg" role="dialog" aria-label="${esc(e.name)}"><div class="artbox">${opts.art('rx-' + key)}${e.image ? `<img src="${esc(e.image)}" alt="" referrerpolicy="no-referrer">` : ''}</div>
      <div class="stack sm"><h2 class="wm" style="margin:0">${esc(e.name || '#' + e.n)}</h2><div class="row" style="gap:8px">${rankBadge(e, total)}<span class="rx-st">score ${fmtScore(e.score)}</span></div>
      <div class="rx-tr">${e.traits.map((t) => `<div><span>${esc(t.type)}</span><strong>${esc(t.value)}</strong><em>${RA.pctTxt(t.share)} have this · +${fmtScore(1 / t.share)}</em></div>`).join('')}</div>
      <div class="row">${asset ? `<a class="b1 sm" href="#/nft/${asset}">open this NFT</a>` : `<span class="mut sm">${st.minted ? 'not minted yet.' : ''}</span>`}<button class="b2 sm" type="button" data-rx="close">close</button></div></div></div>`;
  };
  body.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.dataset.f != null) { if (t.checked) st.on.add(t.dataset.f); else st.on.delete(t.dataset.f); st.shown = 60; draw(); }
    if (t.dataset.rx === 'minted') { st.onlyMinted = t.checked; draw(); }
    if (t.id === 'rxsort') { st.sort = t.value; draw(); }
  });
  body.addEventListener('input', (ev) => { if (ev.target.id === 'rxq') { st.q = ev.target.value.replace(/\D/g, ''); draw(); } });
  document.getElementById('main').addEventListener('click', (ev) => {
    const off = ev.target.closest('[data-rxoff]');
    if (off) { st.on.delete(off.dataset.rxoff); body.querySelectorAll('[data-f]').forEach((c) => { c.checked = st.on.has(c.dataset.f); }); draw(); return; }
    const k = ev.target.closest('[data-rxk]'); if (k) { dialog(Number(k.dataset.rxk)); return; }
    const b = ev.target.closest('[data-rx]'); if (!b || b.tagName === 'INPUT') return;
    if (b.dataset.rx === 'close') document.getElementById('rxdlg').innerHTML = '';
    if (b.dataset.rx === 'more') { st.shown += 120; draw(); }
    if (b.dataset.rx === 'clear') { st.on.clear(); body.querySelectorAll('[data-f]').forEach((c) => { c.checked = false; }); draw(); }
  });
  draw();
  opts.minted().then((m) => { st.minted = m; if (body.isConnected) draw(); }).catch(() => {});
}

// ---------- NFT page box ----------
// fills #traits with shares and adds the rank; returns quietly when the collection can't be ranked
export async function nftBox(L, RV, assetUri) {
  const list = RA.filesOf(L, RV); const file = RA.fileFromUri(L.uri, assetUri);
  if (!list || !file) return;
  const tb = document.getElementById('traitbox'); const lab = tb && tb.querySelector('.lab');
  if (lab) lab.textContent = 'traits · ranking…';
  let R; try { R = await RA.load(L.uri, list); } catch { if (lab) lab.textContent = 'traits'; return; }
  const e = R.byKey.get(file); const box = document.getElementById('traits');
  if (!e || !box || !box.isConnected) return;
  lab.innerHTML = `traits · ${rankBadge(e, R.total)} <a href="#/rarity/${L.collection.toBase58()}" class="sm" style="margin-left:8px">see all ranks →</a>`;
  box.innerHTML = e.traits.map((t) => `<div><span class="lab">${esc(t.type)}</span><strong>${esc(t.value)}</strong><span class="mut sm">${RA.pctTxt(t.share)} have this</span></div>`).join('');
  tb.hidden = false;
}
