// Generate page: build a generative collection from trait layers, right in the browser.
// Nothing is uploaded here. The result is a folder (1.png + 1.json …) that goes straight into
// the launch page, or downloads as a zip. Logic lives in genart.js.
import * as GA from './genart.js';
import * as RA from './rarity.js';
import { css as lxCss, go as lxGo } from './launchdash.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : d; };
const pct = (x) => { const v = x * 100; return v === 0 ? '0' : v < 0.1 ? '<0.1' : v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v).toString(); };
const kb = (n) => (n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
const FREE = 100 * 1024;
const STORE = 'qm-gen-v1';

export const STEPS = [
  ['layers', 'layers'], ['rarity', 'rarity'], ['rules', 'rules'], ['ones', '1/1s'], ['details', 'details'], ['make', 'generate'], ['export', 'export'],
];

// Lives for the whole visit, so leaving the page and coming back keeps the work.
const S = {
  layers: [], rules: [], ones: [], errors: [],
  name: '', desc: '{name}, a sealed NFT on qumint.', count: 100, unique: true, fmt: 'png', q: 0.9, size: 0, crisp: false, code: GA.newCode(),
  base: { w: 0, h: 0 }, mixed: false, thumbs: new Map(),
  out: null, rar: null, stale: false, busy: false, cancel: false, step: 'layers', filter: '', sort: 'n', rk: null, shown: 120, loading: '',
};
let handoff = null;
export function takeHandoff() { const h = handoff; handoff = null; return h; }
export function hasWork() { return !!S.out; }

// ---------- settings memory (per browser) ----------
function save() {
  try {
    localStorage.setItem(STORE, JSON.stringify({
      name: S.name, desc: S.desc, count: S.count, unique: S.unique, fmt: S.fmt, q: S.q, size: S.size, crisp: S.crisp, rules: S.rules,
      order: S.layers.map((l) => l.id), none: Object.fromEntries(S.layers.map((l) => [l.id, l.none])),
      w: Object.fromEntries(S.layers.flatMap((l) => l.traits.map((t) => [t.id, t.weight]))),
    }));
  } catch { /* private mode */ }
}
function loadSaved() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; } }
(() => { const o = loadSaved(); if (!o) return; for (const k of ['name', 'desc', 'count', 'unique', 'fmt', 'q', 'size', 'crisp']) if (o[k] != null) S[k] = o[k]; })();

// ---------- images ----------
const outDims = () => {
  const { w, h } = S.base; if (!w || !h) return { w: 0, h: 0 };
  if (!S.size) return { w, h };
  const k = S.size / Math.max(w, h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
};
const MIME = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg' };
// decoded layer images at output size, with a memory cap
const cache = new Map(); let cacheKey = '';
async function bitmap(t, w, h) {
  const key = `${w}x${h}:${S.crisp}`;
  if (key !== cacheKey) { cache.forEach((b) => b.close?.()); cache.clear(); cacheKey = key; }
  let b = cache.get(t.id);
  if (b) { cache.delete(t.id); cache.set(t.id, b); return b; }
  try { b = await createImageBitmap(t.file, { resizeWidth: w, resizeHeight: h, resizeQuality: S.crisp ? 'pixelated' : 'high' }); }
  catch { b = await createImageBitmap(t.file); }
  cache.set(t.id, b);
  const cap = Math.max(24, Math.floor(9e8 / (w * h * 4)));
  while (cache.size > cap) { const [k, old] = cache.entries().next().value; old.close?.(); cache.delete(k); }
  return b;
}
async function paint(ctx, picks, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = !S.crisp; ctx.imageSmoothingQuality = 'high';
  for (const t of picks) if (t) ctx.drawImage(await bitmap(t, w, h), 0, 0, w, h);
}
function thumbOf(src, sw, sh, size = 64) {
  const k = size / Math.max(sw, sh); const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
  const x = c.getContext('2d'); x.imageSmoothingEnabled = !(S.crisp || k > 1); x.drawImage(src, 0, 0, c.width, c.height);
  try { const u = c.toDataURL('image/webp', 0.82); return u.startsWith('data:image/webp') ? u : c.toDataURL('image/png'); } catch { return ''; }
}

async function loadLayers(fileList) {
  const files = [...fileList].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
  const { layers, errors } = GA.parseLayers(files);
  S.errors = errors; S.out = null; S.rar = null;
  if (errors.length) { S.layers = []; return; }
  const o = loadSaved();
  for (const l of layers) {
    const big = Math.max(...l.traits.map((t) => t.weight));
    if (big > 100) l.traits.forEach((t) => { t.weight = Math.max(t.weight > 0 ? 1 : 0, Math.round((t.weight * 100) / big)); });
    if (o) { if (o.none && o.none[l.id] != null) l.none = o.none[l.id]; l.traits.forEach((t) => { if (o.w && o.w[t.id] != null) t.weight = o.w[t.id]; }); }
  }
  if (o && o.order) { const at = (id) => { const i = o.order.indexOf(id); return i < 0 ? 1e9 : i; }; layers.sort((a, b) => at(a.id) - at(b.id)); }
  if (o && o.rules) { const ids = new Set(layers.flatMap((l) => l.traits.map((t) => t.id))); S.rules = o.rules.filter((r) => ids.has(r.a) && ids.has(r.b)); }
  S.layers = layers; S.thumbs.clear();
  const dims = new Map(); let i = 0; const all = layers.flatMap((l) => l.traits);
  for (const t of all) {
    S.loading = `reading layer images ${++i} / ${all.length}…`; drawLoading();
    try { const b = await createImageBitmap(t.file); dims.set(`${b.width}x${b.height}`, (dims.get(`${b.width}x${b.height}`) || 0) + 1); S.thumbs.set(t.id, thumbOf(b, b.width, b.height)); b.close?.(); }
    catch { S.errors.push(`couldn't read ${t.file.name}`); }
  }
  S.loading = '';
  const top = [...dims.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top) { const [w, h] = top[0].split('x').map(Number); S.base = { w, h }; }
  S.mixed = dims.size > 1;
  if (!S.name) { const root = (files[0].path.split(/[\\/]/)[0] || '').replace(/[_-]+/g, ' ').trim(); if (root && !/^(layers?|traits?|input|assets?)$/i.test(root)) S.name = root.toLowerCase(); }
  save();
}

// ---------- page ----------
const gcss = `<style id="gx-css">
.gx .lx-panel{min-height:560px}
.gx-ex{font-size:12px;line-height:1.6;padding:12px 14px;border-radius:12px;background:rgba(19,20,42,.55);border:1px solid rgba(165,143,224,.16);white-space:pre;overflow:auto;color:#C9C6E2}
.gx-ex b{color:#7FD8B4;font-weight:500}
.gx-layers{display:flex;flex-direction:column;gap:8px}
.gx-layer{display:grid;grid-template-columns:28px 1fr auto auto;gap:12px;align-items:center;padding:10px 12px;border-radius:12px;border:1px solid rgba(165,143,224,.2);background:rgba(19,20,42,.4)}
.gx-layer .ix{display:grid;place-items:center;width:28px;height:28px;border-radius:50%;border:1px solid rgba(165,143,224,.4);font-size:12px;font-weight:700}
.gx-layer .strip{display:flex;gap:4px;overflow:hidden}
.gx-th{flex:none;width:34px;height:34px;border-radius:7px;background:repeating-conic-gradient(#23244A 0 25%,#1B1C3A 0 50%) 0 0/10px 10px;overflow:hidden}
.gx-th img{width:100%;height:100%;object-fit:contain;image-rendering:auto}
.gx-px img{image-rendering:pixelated}
.gx-mv{display:flex;gap:4px}.gx-mv button,.gx-x{width:30px;height:30px;border-radius:8px;border:1px solid rgba(165,143,224,.3);background:none;color:#C9C6E2;cursor:pointer;font:700 13px 'JetBrains Mono',monospace}
.gx-mv button:hover,.gx-x:hover{border-color:#7FD8B4;color:#7FD8B4}.gx-mv button:disabled{opacity:.3;cursor:default}
.gx-rl{display:flex;flex-direction:column;gap:14px}
.gx-rcard{padding:14px 16px;border-radius:14px;border:1px solid rgba(165,143,224,.2);background:rgba(19,20,42,.4);display:flex;flex-direction:column;gap:8px}
.gx-rcard header{display:flex;justify-content:space-between;align-items:center;gap:10px}
.gx-rcard header h3{margin:0;font-size:15px}
.gx-row{display:grid;grid-template-columns:34px minmax(80px,1fr) minmax(120px,2fr) 64px 70px;gap:10px;align-items:center;font-size:13px}
.gx-row input[type=range]{margin:0}
.gx-row input[type=number]{margin:0;padding:6px 8px;text-align:right;font-size:13px}
.gx-row .p{text-align:right;color:#7FD8B4;font-weight:700}
.gx-row .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gx-row.none .nm{color:#8E8BAE;font-style:italic}
.gx-row.zero .p{color:#8E8BAE}
.gx-rule{display:grid;grid-template-columns:minmax(0,1fr) 150px minmax(0,1fr) auto;gap:10px;align-items:center}
.gx-rule select{margin:0;min-width:0}
.gx-rules{display:flex;flex-direction:column;gap:6px}
.gx-rules li{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;border-radius:10px;background:rgba(19,20,42,.5);font-size:13px}
.gx-rules em{font-style:normal;color:#E0B98F;margin:0 6px}
.gx-ones{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.gx-one{display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:12px;border:1px solid rgba(165,143,224,.2);background:rgba(19,20,42,.4)}
.gx-one .gx-th{width:100%;height:auto;aspect-ratio:1/1}
.gx-one input{margin:0;padding:6px 8px;font-size:12px}
.gx-one .between{gap:6px}
.gx-prog{display:flex;flex-direction:column;gap:8px}
.gx-gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px}
.gx-gal button{position:relative;padding:0;border:1px solid rgba(165,143,224,.18);border-radius:10px;overflow:hidden;background:repeating-conic-gradient(#23244A 0 25%,#1B1C3A 0 50%) 0 0/12px 12px;cursor:pointer;aspect-ratio:1/1}
.gx-gal button:hover{border-color:#7FD8B4}
.gx-gal img{width:100%;height:100%;object-fit:cover;display:block}
.gx-gal span{position:absolute;left:4px;bottom:4px;font-size:10px;padding:1px 5px;border-radius:5px;background:rgba(19,20,42,.8);color:#E2E0F2}
.gx-gal .one span{background:#E0B98F;color:#13142A;font-weight:700}
.gx-rt{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.gx-rt table{width:100%;border-collapse:collapse;font-size:12px}
.gx-rt th{text-align:left;font-weight:500;color:#A6A3C4;padding:4px 0;border-bottom:1px solid rgba(165,143,224,.2)}
.gx-rt td{padding:3px 0}.gx-rt td:nth-child(n+2){text-align:right;color:#C9C6E2}
.gx-stale{padding:10px 14px;border-radius:12px;background:rgba(224,185,143,.1);border:1px solid rgba(224,185,143,.35);color:#E0B98F;font-size:13px}
.gx-pv canvas{width:100%;height:100%;display:block;position:relative;z-index:2;background:repeating-conic-gradient(#23244A 0 25%,#1B1C3A 0 50%) 0 0/16px 16px}
.gx-tl{list-style:none;margin:0;padding:0;display:grid;gap:3px;font-size:12px}
.gx-tl li{display:flex;justify-content:space-between;gap:8px}.gx-tl li span{color:#8E8BAE}.gx-tl li b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gx-big{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:rgba(10,10,24,.78);padding:20px}
.gx-big .card{display:grid;grid-template-columns:minmax(0,1fr) 240px;gap:18px;padding:18px;width:min(860px,96vw);max-height:92vh;overflow:auto}
.gx-big img{width:100%;border-radius:12px;background:repeating-conic-gradient(#23244A 0 25%,#1B1C3A 0 50%) 0 0/16px 16px}
.gx-sum{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.gx-sum div{padding:10px 12px;border-radius:12px;background:rgba(19,20,42,.5);border:1px solid rgba(165,143,224,.16)}
.gx-sum dt{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8E8BAE}.gx-sum dd{margin:4px 0 0;font-weight:700}
.gx-load{font-size:12px;color:#7FD8B4}
@media(max-width:860px){.gx-row{grid-template-columns:34px 1fr 64px 60px}.gx-row input[type=range]{display:none}.gx-rule{grid-template-columns:1fr}.gx-big .card{grid-template-columns:1fr}.gx-sum{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style>`;

export function html() {
  const panel = (id, title, sub, i) => `<section class="card lx-panel" data-panel="${id}"${id === S.step ? '' : ' hidden'}>
    <header><div><span class="lab g">step ${i + 1} of ${STEPS.length}</span><h2 class="wm">${title}</h2></div><span class="mut sm">${sub}</span></header>
    <div class="stack" data-body="${id}" style="gap:16px"></div>
    <div class="foot">${i ? `<button type="button" class="b2 sm" data-lxgo="${STEPS[i - 1][0]}">← ${STEPS[i - 1][1]}</button>` : '<span></span>'}${i < STEPS.length - 1 ? `<button type="button" class="b2 sm lx-next" data-lxgo="${STEPS[i + 1][0]}">${STEPS[i + 1][1]} →</button>` : ''}</div></section>`;
  const subs = { layers: 'one folder per trait', rarity: 'how often each trait shows up', rules: 'traits that clash or belong together', ones: 'hand-made pieces, optional', details: 'name, size and format', make: 'make and check every NFT', export: 'send it to your launch' };
  return `${lxCss}${gcss}<div class="lx-top"><div><div class="lx-crumb"><a href="#/launch">launchpad</a> / <b>generate art</b></div><h1 class="wm">generate a collection<span class="g">_</span></h1>
  <p class="mut sm" style="margin:6px 0 0">stack your trait layers into unique NFTs. it all runs in this browser: nothing is uploaded until you launch.</p></div>
  <div class="lx-meter"><span data-o="readyt"></span><div class="bar"><i data-o="readyb" style="width:0%"></i></div></div></div>
<form class="lx gx" data-form="gen" novalidate>
  <nav class="card lx-rail" aria-label="generator steps">${STEPS.map(([id, t], i) => `<button type="button" class="lx-step${id === S.step ? ' on' : ''}" data-lxgo="${id}"><span class="n">${i + 1}</span><span>${t}</span><small data-sum="${id}">—</small></button>`).join('')}</nav>
  <div class="lx-main">${STEPS.map(([id, t], i) => panel(id, t, subs[id], i)).join('')}</div>
  <aside class="lx-side">
    <div class="card lx-pv gx-pv" aria-label="random sample">
      <div class="hd"><span>random sample</span><span class="dot">live</span></div>
      <div class="artbox lx-cover"><canvas id="gxCanvas" width="512" height="512"></canvas></div>
      <ul class="gx-tl" data-o="sample"></ul>
      <button type="button" class="b2 sm" data-gx="roll">↻ another one</button>
    </div>
    <div class="card lx-econ"><dl class="lx-kv" style="grid-template-columns:repeat(2,minmax(0,1fr))" data-o="facts"></dl><span class="lx-help" data-o="combo"></span></div>
  </aside>
</form><div data-o="big"></div>`;
}

// ---------- panels ----------
const rowId = (s) => esc(s);
function bodyLayers() {
  const ex = `<b>quantum quackers/</b>          ← pick this folder
  1_background/   blue.png  pink#20.png  void#2.png
  2_body/         duck.png  robo duck#5.png
  3_eyes/         …
  4_hat/          …            (bottom layer first)`;
  const list = S.layers.length ? `<div class="gx-layers">${S.layers.map((l, i) => `<div class="gx-layer"><span class="ix">${i + 1}</span>
      <div class="stack" style="gap:4px;min-width:0"><strong>${esc(l.name)}</strong><span class="lx-help">${l.traits.length} trait${l.traits.length === 1 ? '' : 's'}${i === 0 ? ' · drawn first (back)' : i === S.layers.length - 1 ? ' · drawn last (front)' : ''}</span></div>
      <div class="strip">${l.traits.slice(0, 6).map((t) => `<span class="gx-th"><img src="${S.thumbs.get(t.id) || ''}" alt=""></span>`).join('')}</div>
      <div class="gx-mv"><button type="button" data-gx="up" data-i="${i}" aria-label="move up"${i ? '' : ' disabled'}>↑</button><button type="button" data-gx="down" data-i="${i}" aria-label="move down"${i < S.layers.length - 1 ? '' : ' disabled'}>↓</button></div></div>`).join('')}</div>` : '';
  const dims = S.base.w ? `<span class="lx-help">layer size ${S.base.w} × ${S.base.h} px${S.mixed ? ' · ⚠ some layers have a different size; they get stretched to fit' : ''}</span>` : '';
  return `<label class="lx-drop${S.layers.length ? ' has' : ''}"><input type="file" name="gxlayers" webkitdirectory multiple><div class="th">${S.layers.length ? '✓' : '+'}</div>
    <div class="tx"><b>${S.layers.length ? 'pick a different folder' : 'your layers folder'}</b><small>${S.layers.length ? `${S.layers.length} layers · ${S.layers.reduce((n, l) => n + l.traits.length, 0)} traits` : 'a folder with one sub-folder per layer'}</small></div></label>
  ${S.loading ? `<span class="gx-load">${esc(S.loading)}</span>` : ''}
  ${S.errors.length ? `<div class="card note">⚠ ${esc(S.errors.join('. '))}</div>` : ''}
  ${list}${dims}
  ${S.layers.length ? '<p class="lx-help">use ↑ ↓ to set the stacking order: layer 1 is the background, the last layer sits on top.</p>' : `<div class="gx-ex">${ex}</div>
  <p class="lx-help">every image in a layer is one trait. use png with transparent backgrounds, all the same size. add <code>#20</code> to a file name to set its weight (rarity), or set it in the next step. a number in front of a folder name (<code>1_</code>, <code>2_</code>) sets the order.</p>`}`;
}
function bodyRarity() {
  if (!S.layers.length) return '<p class="mut">add your layers first.</p>';
  return `<p class="lx-help">weights are relative inside each layer: a trait at 20 shows up twice as often as one at 10. <b>none</b> lets a layer be empty on some NFTs. the % is the chance per NFT.</p>
  <div class="gx-rl${S.crisp ? ' gx-px' : ''}">${S.layers.map((l, li) => {
    const sh = GA.shares(l);
    const row = (key, name, w, thumb, cls = '') => `<div class="gx-row ${cls}${w <= 0 ? ' zero' : ''}"><span class="gx-th">${thumb ? `<img src="${thumb}" alt="">` : ''}</span><span class="nm" title="${esc(name)}">${esc(name)}</span>
      <input type="range" class="lx-r" min="0" max="100" step="1" value="${Math.min(100, w)}" data-w="${key}" aria-label="${esc(name)} weight" style="--p:${Math.min(100, w)}%">
      <input type="number" min="0" max="1000" step="1" value="${w}" data-w="${key}" aria-label="${esc(name)} weight"><span class="p" data-pc="${key}">${pct(sh.of(w))}%</span></div>`;
    return `<div class="gx-rcard"><header><h3>${li + 1} · ${esc(l.name)}</h3><div class="lx-chips"><button type="button" data-gx="even" data-l="${li}">even out</button></div></header>
      ${l.traits.map((t, ti) => row(`${li}:${ti}`, t.name, t.weight, S.thumbs.get(t.id))).join('')}
      ${row(`${li}:none`, 'none (empty)', l.none, '', 'none')}</div>`;
  }).join('')}</div>`;
}
function traitOptions(sel) {
  return S.layers.map((l) => `<optgroup label="${esc(l.name)}">${l.traits.map((t) => `<option value="${rowId(t.id)}"${t.id === sel ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>`).join('');
}
const tname = (id) => { const [l, ...t] = id.split('/'); return `<b>${esc(t.join('/'))}</b> <span class="mut">(${esc(l)})</span>`; };
function bodyRules() {
  if (!S.layers.length) return '<p class="mut">add your layers first.</p>';
  return `<p class="lx-help">optional. <b>never with</b>: the two traits never appear on the same NFT. <b>only with</b>: the first trait only shows up when the second one is there too.</p>
  <div class="gx-rule"><select name="ra">${traitOptions()}</select><select name="rk"><option value="never">never with</option><option value="needs">only with</option></select><select name="rb">${traitOptions()}</select><button type="button" class="b2 sm" data-gx="addrule">add rule</button></div>
  ${S.rules.length ? `<ul class="gx-rules" style="list-style:none;margin:0;padding:0">${S.rules.map((r, i) => `<li><span>${tname(r.a)}<em>${r.kind === 'never' ? 'never with' : 'only with'}</em>${tname(r.b)}</span><button type="button" class="gx-x" data-gx="delrule" data-i="${i}" aria-label="remove rule">×</button></li>`).join('')}</ul>` : '<p class="mut sm">no rules yet: any trait can go with any other.</p>'}
  <p class="lx-help">rules make some combos impossible, so the real share of a trait can end up a little off its weight. the rarity table after generating shows the real numbers.</p>`;
}
function bodyOnes() {
  return `<p class="lx-help">hand-made pieces that skip the layers. each one counts toward your total and gets a random spot in the mint order. their files are used as they are (no resizing).</p>
  <label class="lx-drop"><input type="file" name="gxones" accept="image/png,image/jpeg,image/webp,image/gif" multiple><div class="th">+</div><div class="tx"><b>add 1/1 images</b><small>png, jpg, webp or gif · pick several at once</small></div></label>
  ${S.ones.length ? `<div class="gx-ones">${S.ones.map((o, i) => `<div class="gx-one"><span class="gx-th"><img src="${o.thumb}" alt=""></span><input value="${esc(o.name)}" data-one="${i}" maxlength="40" aria-label="1/1 name">
    <div class="between"><span class="lx-help">${kb(o.file.size)}</span><button type="button" class="gx-x" data-gx="delone" data-i="${i}" aria-label="remove">×</button></div></div>`).join('')}</div>` : '<p class="mut sm">no 1/1s. that\'s fine.</p>'}`;
}
function bodyDetails() {
  const d = outDims();
  const seg = (name, val, opts) => `<div class="lx-seg" role="radiogroup">${opts.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}"${String(val) === String(v) ? ' checked' : ''}><span>${t}</span></label>`).join('')}</div>`;
  return `<div class="lx-two">
    <div class="lx-field"><span class="lab">collection name</span><input name="gname" maxlength="40" value="${esc(S.name)}" placeholder="quantum quackers" autocomplete="off"><span class="lx-help">NFTs are named "${esc(S.name || 'name')} #1", "#2"… the launch name itself is 24 characters max.</span></div>
    <div class="lx-field"><span class="lab">how many NFTs</span><div class="lx-step2"><button type="button" data-gx="cnt" data-d="-1" aria-label="less">−</button><input name="gcount" value="${S.count}" inputmode="numeric"><button type="button" data-gx="cnt" data-d="1" aria-label="more">+</button></div>
      <div class="lx-chips">${[100, 333, 500, 1000, 5000].map((v) => `<button type="button" data-gx="setcnt" data-v="${v}">${v}</button>`).join('')}</div></div>
  </div>
  <div class="lx-field"><span class="lab">description · <code>{name}</code> becomes "${esc(S.name || 'name')} #1"</span><textarea name="gdesc" rows="2" maxlength="600">${esc(S.desc)}</textarea></div>
  <div class="lx-two">
    <div class="lx-field"><span class="lab">image size</span>${seg('gsize', S.size, [[0, 'original'], [512, '512'], [1024, '1024'], [2048, '2048']])}<span class="lx-help">${d.w ? `output ${d.w} × ${d.h} px` : 'longest side, in px'}</span></div>
    <div class="lx-field"><span class="lab">format</span>${seg('gfmt', S.fmt, [['png', 'png'], ['webp', 'webp'], ['jpg', 'jpg']])}<span class="lx-help">png keeps every pixel and transparency. webp and jpg are much smaller, best for grainy or painted art (jpg has no transparency).</span>
      <div data-q${S.fmt === 'png' ? ' hidden' : ''}>${seg('gq', S.q, [[0.75, 'small'], [0.85, 'balanced'], [0.92, 'high'], [1, 'max']])}</div></div>
  </div>
  <div class="lx-tog"><span class="sw"><input type="checkbox" name="gcrisp"${S.crisp ? ' checked' : ''} aria-label="pixel art"><i></i></span><div><strong>pixel art</strong><span class="lx-help">keep hard pixel edges when resizing (no blur). turn on for pixel art, then pick a bigger size to upscale cleanly.</span></div></div>
  <div class="lx-tog"><span class="sw"><input type="checkbox" name="guniq"${S.unique ? ' checked' : ''} aria-label="every NFT unique"><i></i></span><div><strong>every NFT unique</strong><span class="lx-help">no two NFTs get the exact same set of traits.</span></div></div>
  <div class="lx-field"><span class="lab">shuffle code</span><div class="row" style="flex-wrap:nowrap"><input name="gcode" value="${esc(S.code)}" maxlength="40" spellcheck="false" style="margin:0"><button type="button" class="b2 sm" data-gx="newcode">new</button></div>
    <span class="lx-help">same layers + same settings + same code = the exact same collection. keep it if you want to rebuild it later.</span></div>`;
}
function bodyMake() {
  const ready = readyToMake();
  const p = S.busy ? S.prog : null;
  let out = `<div class="row">${S.busy ? '<button type="button" class="b2" data-gx="cancel">stop</button>' : `<button type="button" class="b1" data-gx="make"${ready.ok ? '' : ' disabled'}>${S.out ? 'generate again' : `generate ${S.count.toLocaleString('en-US')} NFTs`}</button>`}
    <span class="lx-help">${ready.ok ? `${S.count.toLocaleString('en-US')} NFTs · ${outDims().w} × ${outDims().h} px · ${S.fmt}` : esc(ready.why)}</span></div>`;
  if (p) out += `<div class="gx-prog"><div class="bar lg"><i style="width:${(p.done * 100) / p.of}%"></i></div><span class="lx-help">${p.done} / ${p.of} · ${esc(p.what)}</span></div>`;
  if (S.genErr) out += `<div class="card note">⚠ ${esc(S.genErr)}</div>`;
  if (S.out && !S.busy) {
    if (S.stale) out += '<div class="gx-stale">you changed settings since this run. generate again to apply them.</div>';
    const items = filtered();
    out += `<div class="between wrapflex"><span class="lab">${items.length === S.out.length ? `all ${S.out.length}` : `${items.length} of ${S.out.length}`} · click one to see it big</span>
      <div class="row" style="gap:8px;flex-wrap:nowrap"><select name="gsort" style="margin:0;width:auto" aria-label="sort"><option value="n">mint order</option><option value="rank"${S.sort === 'rank' ? ' selected' : ''}>rarest first</option></select><select name="gfilter" style="margin:0;max-width:220px"><option value="">every NFT</option>${S.out.some((o) => o.kind === 'one') ? `<option value="1/1"${S.filter === '1/1' ? ' selected' : ''}>only 1/1s</option>` : ''}${S.layers.map((l) => `<optgroup label="${esc(l.name)}">${l.traits.map((t) => `<option value="${rowId(t.id)}"${S.filter === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>`).join('')}</select></div></div>
    <div class="gx-gal${S.crisp ? ' gx-px' : ''}">${items.slice(0, S.shown).map((o) => `<button type="button" data-gx="big" data-n="${o.n}" class="${o.kind === 'one' ? 'one' : ''}"><img src="${o.thumb}" alt="#${o.n}"><span>#${o.n}${o.kind === 'one' ? ' · 1/1' : ''}${S.sort === 'rank' && S.rk ? ` · rank ${S.rk.byKey.get(o.n).rank}` : ''}</span></button>`).join('')}</div>
    ${items.length > S.shown ? `<button type="button" class="b2 sm" data-gx="more">show ${Math.min(240, items.length - S.shown)} more</button>` : ''}
    <details><summary class="lab" style="cursor:pointer">rarity table · real counts</summary><div class="gx-rt" style="margin-top:10px">${S.rar.layers.map((l) => `<table><tr><th>${esc(l.layer)}</th><th>count</th><th>%</th></tr>${[...l.rows].sort((a, b) => a[1] - b[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td><td>${pct(v / S.rar.total)}</td></tr>`).join('')}</table>`).join('')}${S.rar.ones ? `<table><tr><th>1/1</th><th>count</th><th>%</th></tr><tr><td>all 1/1s</td><td>${S.rar.ones}</td><td>${pct(S.rar.ones / S.rar.total)}</td></tr></table>` : ''}</div></details>`;
  }
  return out;
}
function bodyExport() {
  if (!S.out) return '<p class="mut">generate your collection first.</p>';
  const bytes = S.out.reduce((n, o) => n + o.blob.size, 0);
  const over = S.out.filter((o) => o.blob.size > FREE).length;
  const biggest = Math.max(...S.out.map((o) => o.blob.size));
  return `<dl class="gx-sum"><div><dt>NFTs</dt><dd>${S.out.length.toLocaleString('en-US')}</dd></div><div><dt>images</dt><dd>${kb(bytes)}</dd></div><div><dt>biggest file</dt><dd>${kb(biggest)}</dd></div><div><dt>over 100 KB</dt><dd class="${over ? '' : 'g'}">${over ? over.toLocaleString('en-US') : 'none'}</dd></div></dl>
  ${over ? `<p class="lx-help">⚠ ${over} image${over > 1 ? 's are' : ' is'} over 100 KB. on mainnet that's fine, you pay a little SOL for storage at launch. on testnet the limit is hard: try webp or a smaller size.</p>` : '<p class="lx-help">every image is under 100 KB, so arweave storage is free.</p>'}
  ${S.stale ? '<div class="gx-stale">settings changed since this run. generate again first if you want them in.</div>' : ''}
  <div class="row"><button type="button" class="b1" data-gx="tolaunch">use in a new launch →</button><button type="button" class="b2" data-gx="zip">download zip</button></div>
  <p class="lx-help"><b>use in a new launch</b> opens the launch page with this folder already picked. hidden reveal is the default there, so nobody can snipe a rare while minting. <b>download zip</b> saves <code>1.${esc(S.fmt)}</code>, <code>1.json</code>… plus <code>rarity.csv</code>: unzip it and pick that folder on the launch page later. keep a copy either way.</p>`;
}
const BODIES = { layers: bodyLayers, rarity: bodyRarity, rules: bodyRules, ones: bodyOnes, details: bodyDetails, make: bodyMake, export: bodyExport };

let roomKey = '', roomVal = 0;
function roomNow() {
  const k = JSON.stringify([S.layers.map((l) => [l.none > 0, l.traits.map((t) => t.weight > 0)]), S.rules]);
  if (k !== roomKey) { roomKey = k; roomVal = GA.validCount(S.layers, S.rules); }
  return roomVal;
}
function readyToMake() {
  if (S.busy) return { ok: false, why: 'working…' };
  const gen = S.count - S.ones.length;
  if (!Number.isInteger(S.count) || S.count < 1 || S.count > 20000) return { ok: false, why: 'pick 1 to 20,000 NFTs' };
  if (gen > 0 && !S.layers.length) return { ok: false, why: 'add your layers first' };
  if (gen < 0) return { ok: false, why: `you have ${S.ones.length} 1/1s but only ${S.count} NFTs` };
  if (!S.name.trim()) return { ok: false, why: 'give the collection a name (details)' };
  const room = roomNow();
  if (S.unique && gen > room) return { ok: false, why: `your layers${S.rules.length ? ' and rules' : ''} only allow ${room.toLocaleString('en-US')} combos. add traits, make fewer, or turn off "every NFT unique"` };
  return { ok: true };
}
function filtered() {
  let xs = S.out;
  if (S.filter === '1/1') xs = xs.filter((o) => o.kind === 'one');
  else if (S.filter) xs = xs.filter((o) => o.kind === 'gen' && o.picks.some((t) => t && t.id === S.filter));
  if (S.sort === 'rank' && S.rk) xs = xs.slice().sort((a, b) => S.rk.byKey.get(a.n).rank - S.rk.byKey.get(b.n).rank || a.n - b.n);
  return xs;
}

// ---------- drawing ----------
let root = null;
function drawLoading() { if (!root || S.step !== 'layers') return; const b = root.querySelector('[data-body="layers"]'); if (b) b.innerHTML = bodyLayers(); }
function drawPanel(id = S.step) { if (!root) return; const b = root.querySelector(`[data-body="${id}"]`); if (b) b.innerHTML = BODIES[id](); }
function drawSide() {
  if (!root) return;
  const set = (k, h) => root.parentElement.querySelectorAll(`[data-o="${k}"]`).forEach((el) => { el.innerHTML = h; });
  const room = roomNow(); const d = outDims();
  set('facts', [['layers', S.layers.length || '—'], ['traits', S.layers.reduce((n, l) => n + l.traits.length, 0) || '—'], ['NFTs', S.count.toLocaleString('en-US')], ['1/1s', S.ones.length || 'none'], ['size', d.w ? `${d.w}×${d.h}` : '—'], ['rules', S.rules.length || 'none']]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join(''));
  set('combo', S.layers.length ? `${room === Infinity ? 'more than a quadrillion' : room.toLocaleString('en-US')} possible combos${S.unique && S.count - S.ones.length > room ? ' · ⚠ not enough for your count' : ''}` : 'drop your layers folder to start.');
  const sums = {
    layers: S.layers.length ? `${S.layers.length} layers` : 'nothing yet',
    rarity: S.layers.length ? 'weights set' : '—',
    rules: S.rules.length ? `${S.rules.length} rule${S.rules.length > 1 ? 's' : ''}` : 'none',
    ones: S.ones.length ? `${S.ones.length} 1/1${S.ones.length > 1 ? 's' : ''}` : 'none',
    details: `${S.count} · ${S.fmt}${S.name ? ' · ' + S.name : ''}`,
    make: S.busy ? 'working…' : S.out ? `${S.out.length} made${S.stale ? ' · old' : ''}` : 'not yet',
    export: S.out ? 'ready' : '—',
  };
  Object.entries(sums).forEach(([k, v]) => { const el = root.querySelector(`[data-sum="${k}"]`); if (el) el.textContent = v; });
  const done = { layers: S.layers.length > 0 || S.count === S.ones.length, rarity: S.layers.length > 0, rules: true, ones: true, details: !!S.name.trim(), make: !!S.out && !S.stale, export: false };
  STEPS.forEach(([id]) => root.querySelector(`.lx-step[data-lxgo="${id}"]`)?.classList.toggle('ok', !!done[id] && id !== 'export'));
  const todo = [done.layers, done.details, done.make]; const n = todo.filter(Boolean).length;
  set('readyt', `${n} of 3 ready`); root.parentElement.querySelectorAll('[data-o="readyb"]').forEach((el) => { el.style.width = (n * 100) / 3 + '%'; });
}
let sampleN = 0;
async function drawSample(reroll) {
  const cv = root && root.querySelector('#gxCanvas'); if (!cv) return;
  if (reroll) sampleN++;
  const list = root.parentElement.querySelector('[data-o="sample"]');
  if (!S.layers.length) { const x = cv.getContext('2d'); x.clearRect(0, 0, cv.width, cv.height); if (list) list.innerHTML = '<li><span>no layers yet</span></li>'; return; }
  const picks = GA.pickCombo(S.layers, S.rules, GA.rng(S.code + ':sample:' + sampleN));
  if (!picks) { if (list) list.innerHTML = '<li><span>your rules block every combo</span></li>'; return; }
  const { w, h } = outDims(); const k = Math.min(1, 512 / Math.max(w, h));
  cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  const my = ++drawSample.tick;
  const x = cv.getContext('2d');
  await paint(x, picks, cv.width, cv.height).catch(() => {});
  if (my !== drawSample.tick) return;
  cv.style.imageRendering = S.crisp ? 'pixelated' : 'auto';
  if (list) list.innerHTML = picks.map((t, i) => `<li><span>${esc(S.layers[i].name)}</span><b>${t ? esc(t.name) + ` · ${pct(GA.shares(S.layers[i]).of(t.weight))}%` : 'none'}</b></li>`).join('');
}
drawSample.tick = 0;
function changed({ panel = false, sample = true } = {}) {
  if (S.out) S.stale = true;
  save(); drawSide(); if (panel) drawPanel(); if (sample) drawSample();
}

// ---------- generate ----------
async function make() {
  const ready = readyToMake(); if (!ready.ok) return;
  S.genErr = '';
  const planned = GA.plan({ layers: S.layers, rules: S.rules, ones: S.ones, count: S.count, code: S.code, unique: S.unique });
  if (planned.errors.length) { S.genErr = planned.errors.join('. '); drawPanel('make'); return; }
  S.busy = true; S.cancel = false; S.prog = { done: 0, of: planned.items.length, what: 'starting…' }; drawPanel('make'); drawSide();
  const { w, h } = outDims();
  const mime = MIME[S.fmt]; const te = new TextEncoder(); const layerNames = S.layers.map((l) => l.name);
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const x = cv.getContext('2d');
  const toBlob = (c) => (c.convertToBlob ? c.convertToBlob({ type: mime, quality: S.q }) : new Promise((r) => c.toBlob(r, mime, S.q)));
  const out = []; let last = 0;
  try {
    for (const it of planned.items) {
      if (S.cancel) throw new Error('stopped');
      let blob, ext, type, thumb;
      if (it.kind === 'gen') {
        await paint(x, it.picks, w, h);
        blob = await toBlob(cv); ext = S.fmt; type = blob.type || mime;
        if (type !== mime) ext = type === 'image/png' ? 'png' : ext; // browsers without webp encode fall back to png
        thumb = thumbOf(cv, w, h, 160);
      } else {
        blob = it.one.file; ext = (it.one.file.name.split('.').pop() || 'png').toLowerCase(); type = it.one.file.type || 'image/png'; thumb = it.one.thumb;
      }
      const json = GA.meta(it, { name: S.name.trim(), desc: S.desc, ext, mime: type, layerNames });
      out.push({ ...it, blob, ext, type, thumb, json: te.encode(JSON.stringify(json, null, 1)) });
      S.prog.done = out.length; S.prog.what = `#${it.n}`;
      if (performance.now() - last > 120) { last = performance.now(); drawPanel('make'); await new Promise((r) => setTimeout(r, 0)); }
    }
    S.out = out; S.rar = GA.rarity(S.layers, planned.items);
    S.rk = RA.rank(out.map((o) => ({ key: o.n, attributes: JSON.parse(new TextDecoder().decode(o.json)).attributes }))); S.stale = false; S.filter = ''; S.shown = 120;
  } catch (e) { S.genErr = e.message === 'stopped' ? 'stopped. nothing was kept from this run.' : `couldn't finish: ${e.message || e}`; }
  S.busy = false; S.prog = null;
  drawPanel('make'); drawPanel('export'); drawSide();
}

function folderFiles() {
  const files = [];
  for (const o of S.out) {
    files.push(new File([o.blob], `${o.n}.${o.ext}`, { type: o.type }));
    files.push(new File([o.json], `${o.n}.json`, { type: 'application/json' }));
  }
  return files;
}
async function downloadZip(btn) {
  btn.disabled = true; const t = btn.textContent; btn.textContent = 'packing…';
  try {
    const te = new TextEncoder(); const entries = [];
    for (const o of S.out) {
      entries.push({ name: `${o.n}.${o.ext}`, data: new Uint8Array(await o.blob.arrayBuffer()) });
      entries.push({ name: `${o.n}.json`, data: o.json });
    }
    entries.push({ name: 'rarity.csv', data: te.encode(GA.rarityCsv(S.rar)) });
    entries.push({ name: 'shuffle-code.txt', data: te.encode(`shuffle code: ${S.code}\nlayers (bottom to top): ${S.layers.map((l) => l.name).join(', ')}\n`) });
    const blob = new Blob(GA.zip(entries), { type: 'application/zip' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `${(S.name.trim() || 'collection').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${S.out.length}.zip`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } finally { btn.disabled = false; btn.textContent = t; }
}
async function showBig(n) {
  const o = S.out.find((v) => v.n === n); if (!o) return;
  const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result)); fr.readAsDataURL(o.blob); });
  const j = JSON.parse(new TextDecoder().decode(o.json));
  const box = root.parentElement.querySelector('[data-o="big"]');
  box.innerHTML = `<div class="gx-big" data-gx="close"><div class="card" role="dialog" aria-label="${esc(j.name)}"><img src="${url}" alt="" style="image-rendering:${S.crisp ? 'pixelated' : 'auto'}">
    <div class="stack sm"><h3 style="margin:0">${esc(j.name)}</h3><ul class="gx-tl">${j.attributes.map((a) => `<li><span>${esc(a.trait_type)}</span><b>${esc(a.value)}</b></li>`).join('')}</ul>
    ${S.rk ? `<span class="lx-help">rarity rank <b style="color:#7FD8B4">${S.rk.byKey.get(n).rank}</b> of ${S.rk.total} · score ${S.rk.byKey.get(n).score.toFixed(1)}</span>` : ''}
    <span class="lx-help">${o.ext} · ${kb(o.blob.size)}${o.blob.size > FREE ? ' · over 100 KB' : ''}</span>
    <div class="row"><button type="button" class="b2 sm" data-gx="step" data-d="-1">←</button><button type="button" class="b2 sm" data-gx="step" data-d="1">→</button><button type="button" class="b2 sm" data-gx="close">close</button></div></div></div></div>`;
  box.dataset.n = n;
}

// ---------- events ----------
export function attach(form) {
  root = form;
  const onKey = (ev) => {
    const box = root && root.parentElement.querySelector('[data-o="big"]');
    if (!box || !box.innerHTML) return;
    if (ev.key === 'Escape') box.innerHTML = '';
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') { const n = Number(box.dataset.n) + (ev.key === 'ArrowRight' ? 1 : -1); if (n >= 1 && n <= S.out.length) showBig(n); }
  };
  document.addEventListener('keydown', onKey);
  new MutationObserver((m, obs) => { if (!form.isConnected) { document.removeEventListener('keydown', onKey); obs.disconnect(); } }).observe(document.body, { childList: true, subtree: true });

  STEPS.forEach(([id]) => drawPanel(id));
  drawSide(); drawSample();
  form.parentElement.addEventListener('click', async (ev) => {
    const g = ev.target.closest('[data-lxgo]');
    if (g && form.contains(g)) { S.step = g.dataset.lxgo; lxGo(form, S.step); drawPanel(S.step); return; }
    const b = ev.target.closest('[data-gx]'); if (!b) return;
    const a = b.dataset.gx; const i = Number(b.dataset.i);
    if (a === 'close') { if (ev.target === b || b.tagName === 'BUTTON') root.parentElement.querySelector('[data-o="big"]').innerHTML = ''; return; }
    if (a === 'step') { const box = root.parentElement.querySelector('[data-o="big"]'); const n = Number(box.dataset.n) + Number(b.dataset.d); if (n >= 1 && n <= S.out.length) showBig(n); return; }
    if (a === 'roll') return drawSample(true);
    if (a === 'up' || a === 'down') { const j = a === 'up' ? i - 1 : i + 1; [S.layers[i], S.layers[j]] = [S.layers[j], S.layers[i]]; changed({ panel: true }); drawPanel('rarity'); return; }
    if (a === 'even') { S.layers[Number(b.dataset.l)].traits.forEach((t) => { t.weight = 10; }); changed({ panel: true }); return; }
    if (a === 'addrule') {
      const r = { a: form.ra.value, kind: form.rk.value, b: form.rb.value };
      if (r.a === r.b) return;
      if (r.a.split('/')[0] === r.b.split('/')[0] && r.kind === 'needs') return;
      if (!S.rules.some((x) => x.a === r.a && x.b === r.b && x.kind === r.kind)) S.rules.push(r);
      changed({ panel: true }); return;
    }
    if (a === 'delrule') { S.rules.splice(i, 1); changed({ panel: true }); return; }
    if (a === 'delone') { S.ones.splice(i, 1); changed({ panel: true, sample: false }); return; }
    if (a === 'cnt') { S.count = Math.max(1, Math.round(num(form.gcount.value, S.count) + Number(b.dataset.d))); form.gcount.value = S.count; changed({ sample: false }); return; }
    if (a === 'setcnt') { S.count = Number(b.dataset.v); form.gcount.value = S.count; changed({ sample: false }); return; }
    if (a === 'newcode') { S.code = GA.newCode(); form.gcode.value = S.code; changed(); return; }
    if (a === 'make') return make();
    if (a === 'cancel') { S.cancel = true; return; }
    if (a === 'more') { S.shown += 240; drawPanel('make'); return; }
    if (a === 'big') return showBig(Number(b.dataset.n));
    if (a === 'zip') return downloadZip(b);
    if (a === 'tolaunch') {
      handoff = { files: folderFiles(), name: S.name.trim(), desc: S.desc.includes('{') ? '' : S.desc.trim(), count: S.out.length };
      location.hash = '#/launch';
    }
  });
  form.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.dataset.w) {
      const [li, k] = t.dataset.w.split(':'); const l = S.layers[Number(li)];
      const v = Math.max(0, Math.min(1000, Math.round(num(t.value, 0))));
      if (k === 'none') l.none = v; else l.traits[Number(k)].weight = v;
      form.querySelectorAll(`[data-w="${t.dataset.w}"]`).forEach((el) => { if (el !== t) el.value = el.type === 'range' ? Math.min(100, v) : v; if (el.type === 'range') el.style.setProperty('--p', Math.min(100, v) + '%'); });
      const sh = GA.shares(l);
      [...l.traits.map((tr, ti) => [ti, tr.weight]), ['none', l.none]].forEach(([kk, w]) => { const el = form.querySelector(`[data-pc="${li}:${kk}"]`); if (el) { el.textContent = pct(sh.of(w)) + '%'; el.parentElement.classList.toggle('zero', w <= 0); } });
      changed(); return;
    }
    if (t.dataset.one != null) { S.ones[Number(t.dataset.one)].name = t.value.trim() || 'untitled'; changed({ sample: false }); return; }
    if (t.name === 'gname') { S.name = t.value; changed({ sample: false }); return; }
    if (t.name === 'gdesc') { S.desc = t.value; changed({ sample: false }); return; }
    if (t.name === 'gcount') { S.count = Math.max(0, Math.round(num(t.value, 0))); changed({ sample: false }); return; }
    if (t.name === 'gcode') { S.code = t.value.trim() || 'qumint'; changed(); }
  });
  form.addEventListener('change', async (ev) => {
    const t = ev.target;
    if (t.name === 'gxlayers') { if (!t.files.length) return; S.layers = []; await loadLayers(t.files); changed({ panel: true }); ['rarity', 'rules', 'details', 'make', 'export'].forEach((p) => drawPanel(p)); S.stale = false; drawSide(); return; }
    if (t.name === 'gxones') {
      for (const file of t.files) {
        let thumb = '';
        try { const b = await createImageBitmap(file); thumb = thumbOf(b, b.width, b.height, 160); b.close?.(); } catch { continue; }
        S.ones.push({ name: file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim(), file, thumb });
      }
      t.value = ''; changed({ panel: true, sample: false }); return;
    }
    if (t.name === 'gsize') { S.size = Number(t.value); changed({ panel: true }); return; }
    if (t.name === 'gfmt') { S.fmt = t.value; const qd = form.querySelector('[data-q]'); if (qd) qd.hidden = S.fmt === 'png'; changed({ sample: false }); return; }
    if (t.name === 'gq') { S.q = Number(t.value); changed({ sample: false }); return; }
    if (t.name === 'gcrisp') { S.crisp = t.checked; changed(); drawPanel('rarity'); return; }
    if (t.name === 'guniq') { S.unique = t.checked; changed({ sample: false }); return; }
    if (t.name === 'gfilter') { S.filter = t.value; S.shown = 120; drawPanel('make'); }
    if (t.name === 'gsort') { S.sort = t.value; S.shown = 120; drawPanel('make'); }
  });
}
