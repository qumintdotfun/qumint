// Qumint web client (devnet or mainnet, see config.js). EXPERIMENTAL, UNAUDITED.
// Static single-page app: hash routes, no server, no trackers.
import { C, Wl, V, bs58lib } from './lib.js';
import { nftArt, sealSigil } from './art.js';
import { hydrate, resolve, collectionUri, assetUri, gateway } from './meta.js';
import * as AW from './arweave.js';
import * as IPFS from './ipfs.js';
import * as LK from './links.js';
import * as ART from './artprep.js';
import './datepick.js';
import { sealHistory } from './sealhist.js';
import * as LD from './launchdash.js';
import * as GX from './generate.js';
import * as RX from './rarpage.js';
import { fileFromUri } from './rarity.js';
import * as AL from './allowlist.js';
import * as QT from './qtoken.js';
import * as WHY from './why.js';
const whyFlags = () => ({ setPrice: C.HAS_SET_PRICE, vault: QT.ON, gift: C.HAS_GIFT });
import * as GF from './gift.js';

const { PublicKey, Keypair } = C;
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join('');

// small style additions shipped with the app (keeps index.html unchanged)
document.head.insertAdjacentHTML('beforeend', `<style>
[hidden]{display:none!important}
input[type=file]{font:13px 'JetBrains Mono',monospace;color:rgba(226,224,242,.7)}
input[type=file]::file-selector-button{font:700 13px 'JetBrains Mono',monospace;margin-right:12px;padding:8px 14px;border-radius:10px;background:rgba(226,224,242,.05);color:#E2E0F2;border:1px solid rgba(165,143,224,.42);cursor:pointer}
input[type=file]::file-selector-button:hover{border-color:#A58FE0}
/* tv snow: soft static noise that flickers in place. no drifting light. */
body::after{inset:-50%;background:var(--snow) repeat;background-size:160px 160px;opacity:.07;mix-blend-mode:normal;animation:snow 1.6s steps(1) infinite}
@keyframes snow{0%{transform:translate(0,0)}11%{transform:translate(-7%,-11%)}22%{transform:translate(-15%,6%)}33%{transform:translate(8%,-19%)}44%{transform:translate(-4%,17%)}55%{transform:translate(-14%,9%)}66%{transform:translate(13%,1%)}77%{transform:translate(2%,13%)}88%{transform:translate(4%,-6%)}}
@media(prefers-reduced-motion:reduce){body::after{animation:none}}
/* nav */
.nav{gap:12px 22px}.links{gap:4px 6px}.links>a{padding:10px 12px;border-radius:10px;color:#C9C6E2}.links>a:hover{background:rgba(226,224,242,.05)}
.links>a.on{color:#E2E0F2;background:rgba(165,143,224,.12)}
.links .sep{width:1px;height:22px;background:rgba(226,224,242,.14);margin:0 8px}
.nav .b1.sm{color:#13142A}
@media(min-width:1200px){.nav{flex-wrap:nowrap}.links{flex-wrap:nowrap;white-space:nowrap}}
@media(min-width:1200px) and (max-width:1440px){.nav{gap:12px 14px}.links{gap:2px}.links>a{padding:10px 8px;font-size:14px}.nav .wbtn,.nav [data-act=wallet]{font-size:13px;padding:0 12px}}
@media(max-width:1199px){.nav{padding:14px 0 18px}.links{margin-left:0;width:100%;flex-wrap:nowrap;white-space:nowrap;overflow-x:auto;scrollbar-width:thin;padding-bottom:4px}.links .sep{display:none}.links>a{padding:8px 10px;font-size:14px}.links .b1,.links [data-act=wallet]{order:-1;flex:none}.links [data-act=wallet]{margin-right:6px}}
/* bits */
.bar{height:6px;border-radius:99px;background:rgba(226,224,242,.08);overflow:hidden}.bar i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#A58FE0,#7FD8B4)}
.bar.lg{height:10px}
.ell{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.kind{position:absolute;left:10px;top:10px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;padding:3px 8px;border-radius:6px;background:rgba(19,20,42,.78);color:#C9C6E2;z-index:3}
.lc{transition:transform .15s ease,border-color .15s ease}.lc:hover{transform:translateY(-2px);border-color:rgba(165,143,224,.45)}
.lc .artbox img{transition:transform .3s ease}.lc:hover .artbox img{transform:scale(1.03)}
.skel{background:linear-gradient(90deg,rgba(226,224,242,.04),rgba(226,224,242,.09),rgba(226,224,242,.04));background-size:200% 100%;animation:sk 1.4s linear infinite;border-radius:10px}
@keyframes sk{to{background-position:-200% 0}}
.skel.box{aspect-ratio:1/1;border-radius:14px}.skel.line{height:14px}.skel.line.s{width:55%}
.statstrip{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.statstrip .card{padding:18px 20px}.statstrip .n{font-family:'Martian Mono',monospace;font-weight:800;font-stretch:112.5%;letter-spacing:-.05em;font-size:30px;margin-top:6px}
@media(max-width:820px){.statstrip{grid-template-columns:repeat(2,minmax(0,1fr))}}
.sechead{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap}.sechead p{margin-top:6px}
.feat{padding:18px;display:flex;flex-direction:column;gap:14px;flex:1 1 360px;max-width:440px;box-shadow:0 0 80px rgba(24,63,62,.5);position:relative;z-index:2}
.checks{list-style:none;padding:0;margin:0;display:grid;gap:12px}.checks li{display:flex;gap:12px;align-items:flex-start}.checks li::before{content:'';flex:none;width:9px;height:9px;margin-top:8px;background:#7FD8B4;box-shadow:0 0 10px rgba(127,216,180,.5)}
.modes{display:grid;gap:10px}.modes .card{padding:14px 16px;display:flex;gap:14px;align-items:flex-start}.modes .ic{flex:none;width:34px;height:34px;border-radius:8px;display:grid;place-items:center;font-weight:700;background:rgba(165,143,224,.14);color:#A58FE0}
.modes .card.on{border-color:rgba(127,216,180,.45)}.modes .card.on .ic{background:rgba(127,216,180,.14);color:#7FD8B4}
.mintn{align-items:center;flex-wrap:wrap;gap:8px}.chip{font:600 13px 'JetBrains Mono',monospace;padding:7px 14px;border-radius:9px;border:1px solid rgba(165,143,224,.35);background:none;color:#C9C6E2;cursor:pointer;text-decoration:none}.chip:hover{border-color:#7FD8B4;color:#7FD8B4}.chip.on{border-color:#7FD8B4;color:#7FD8B4;background:rgba(127,216,180,.08)}
.tabs{display:flex;flex-wrap:wrap;gap:8px}.tabs .b2{min-height:38px;padding:0 14px;font-size:13px}
.toolbar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
.toolbar input,.toolbar select{margin:0;width:auto;min-width:220px}
select{font:500 14px 'JetBrains Mono',monospace;color:#E2E0F2;background:rgba(19,20,42,.7);border:1px solid rgba(165,143,224,.3);border-radius:10px;padding:10px 12px}
.crumb{font-size:13px;color:#A6A3C4;margin-bottom:18px}.crumb a{color:#A6A3C4;text-decoration:none}.crumb a:hover{color:#7FD8B4}.crumb span{margin:0 8px;opacity:.5}
.kv{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px 18px;margin:0;font-size:14px}.kv dt{color:#A6A3C4}.kv dd{margin:0;word-break:break-all;text-align:right}
.traits{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}.traits div{padding:10px 12px;border-radius:12px;background:rgba(165,143,224,.08);border:1px solid rgba(165,143,224,.2)}.traits .lab{font-size:10.5px}.traits strong{display:block;margin-top:2px;font-size:14px}
.grid.four{grid-template-columns:repeat(auto-fill,minmax(210px,1fr))}
.faqs{display:grid;gap:10px}
/* docs: sidebar list */
.docwrap{display:grid;grid-template-columns:230px minmax(0,1fr);gap:56px;align-items:start}
.side{position:sticky;top:20px}
.toc2{display:flex;flex-direction:column;padding:10px}.toc2 a{display:flex;gap:12px;padding:9px 12px;border-radius:10px;text-decoration:none;color:#C9C6E2;font-size:14px}
.toc2 a .mut{font-size:12px;width:20px}.toc2 a:hover{background:rgba(226,224,242,.05);color:#E2E0F2}.toc2 a.on{background:rgba(165,143,224,.12);color:#E2E0F2}.toc2 a.on .mut{color:#7FD8B4}
.docs{max-width:740px}.docs section{scroll-margin-top:20px;padding-bottom:28px;border-bottom:1px solid rgba(226,224,242,.08)}.docs section:last-child{border:0}
.docs section>h2{display:flex;gap:14px;align-items:baseline;margin:6px 0 14px}.docs section>h2 .mut{font-size:13px;font-weight:400}
.docs section>*+*{margin-top:12px}
@media(max-width:860px){.docwrap{grid-template-columns:1fr;gap:24px}.side{position:static}}
/* footer */
.foot2{margin-top:88px;padding-top:36px;border-top:1px solid rgba(165,143,224,.18);display:grid;grid-template-columns:1.6fr 1fr 1fr 1fr;gap:28px;font-size:14px}
.foot2 h4{margin:0 0 10px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#A6A3C4;font-weight:500}
.foot2 ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}.foot2 a{color:#C9C6E2;text-decoration:none}.foot2 a:hover{color:#7FD8B4}
@media(max-width:820px){.foot2{grid-template-columns:1fr 1fr}}
.spec{display:flex;gap:10px 22px;align-items:center;overflow-x:auto;white-space:nowrap;scrollbar-width:none;font-size:12px;color:#A6A3C4;padding:9px 14px;margin:-12px 0 26px;border:1px solid rgba(226,224,242,.08);border-radius:10px;background:rgba(19,20,42,.35)}
.spec::-webkit-scrollbar{display:none}.spec b{color:#E2E0F2;font-weight:500}.spec .dot{color:#7FD8B4}.spec a{color:#A6A3C4;margin-left:auto}
.hexv{font:500 12.5px/1.7 'JetBrains Mono',monospace;word-break:break-all;letter-spacing:.02em}.hexv .l{color:#7FD8B4}.hexv .p{color:#A58FE0}
.anat{display:flex;height:34px;border-radius:8px;overflow:hidden;font-size:11px;font-weight:700}.anat span{display:grid;place-items:center;color:#13142A}
.anat .s1{background:#A58FE0;width:8%}.anat .s2{flex:1;display:grid;grid-template-columns:repeat(36,1fr);gap:1px;background:#13142A}.anat span.s2{place-items:stretch}.anat .s2 i{display:block;background:#7FD8B4;opacity:.85}
.kv.spec2{grid-template-columns:150px minmax(0,1fr);font-size:13px}.kv.spec2 dd{text-align:left;word-break:normal}
.fp{display:flex;align-items:center;gap:10px;padding-top:10px;border-top:1px solid rgba(226,224,242,.08);font-size:11.5px;color:#A6A3C4}.fp .sig{width:22px;height:22px;border-radius:4px}.fp code{font:500 11.5px 'JetBrains Mono',monospace;color:#C9C6E2}.fp .push{margin-left:auto}
@media(max-width:560px){.kv.spec2{grid-template-columns:1fr}.kv.spec2 dt{margin-top:6px}}
.viz{position:relative;padding:16px;border-radius:12px;background:rgba(10,10,26,.55);border:1px solid rgba(127,216,180,.16);overflow:hidden}
.viz::before{content:'';position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(255,255,255,.025) 0 1px,transparent 1px 3px);pointer-events:none}
.cgrid{display:grid;grid-template-columns:repeat(36,1fr);gap:2px}.cgrid i{display:block;aspect-ratio:1/1.6;border-radius:1px;background:rgba(226,224,242,.06);transition:background .25s,box-shadow .25s}
.cgrid i.s{background:#A58FE0;box-shadow:0 0 6px rgba(165,143,224,.55)}.cgrid i.v{background:#7FD8B4;box-shadow:0 0 6px rgba(127,216,180,.5)}.cgrid i.h{background:#E2E0F2;box-shadow:0 0 8px #E2E0F2}
.vlog{margin-top:12px;font:500 12px/1.65 'JetBrains Mono',monospace;color:#A6A3C4;min-height:96px}.vlog .ok{color:#7FD8B4}.vlog .k{color:#A58FE0}.vlog b{color:#E2E0F2;font-weight:500}
.vlog .cur::after{content:'▍';color:#7FD8B4;animation:bl 1s steps(1) infinite}
.vhead{display:flex;justify-content:space-between;gap:10px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#A6A3C4;margin-bottom:10px}.vhead .on{color:#7FD8B4}.vhead .on::before{content:'● ';animation:bl 1.6s steps(1) infinite}
.anat .s2 i{animation:scan 3.2s linear infinite}@keyframes scan{0%,100%{opacity:.55}50%{opacity:1}}
.slot{color:#7FD8B4}
@media(prefers-reduced-motion:reduce){.cgrid i{transition:none}.anat .s2 i{animation:none}}
.dgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:rgba(226,224,242,.09);border:1px solid rgba(226,224,242,.09);border-radius:12px;overflow:hidden}
.dgrid.c3{grid-template-columns:repeat(3,minmax(0,1fr))}.dgrid.c6{grid-template-columns:repeat(6,minmax(0,1fr))}@media(max-width:1000px){.dgrid.c6{grid-template-columns:repeat(3,minmax(0,1fr))}.dgrid.c6 .dc{grid-column:auto!important}}.dgrid.c2{grid-template-columns:repeat(2,minmax(0,1fr))}
.dc{background:rgba(15,16,34,.94);padding:9px 12px;min-width:0}.dc>span{display:block;font-size:10px;letter-spacing:.09em;text-transform:uppercase;color:#8E8BAD}
.dc>b{display:block;margin-top:3px;font:500 12.5px/1.5 'JetBrains Mono',monospace;color:#E2E0F2;word-break:break-all}.dc>b a{color:#C9C6E2}
.dc.ok>b{color:#7FD8B4}.dc.bad>b{color:#E08FA5}.dc.v>b{color:#A58FE0}.dc.dim>b{color:#A6A3C4}
@media(max-width:700px){.dgrid,.dgrid.c3,.dgrid.c2{grid-template-columns:repeat(2,minmax(0,1fr))}.dgrid.c6{grid-template-columns:1fr}.dgrid .dc{grid-column:auto!important}}
.lab2{display:flex;justify-content:space-between;gap:10px;align-items:baseline;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#A6A3C4;margin-bottom:8px}.lab2 .g{letter-spacing:.04em}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:12px;color:#A6A3C4}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
.terms2{margin-top:28px;padding-top:18px;border-top:1px solid rgba(226,224,242,.08);font-size:11.5px;line-height:1.6;color:#8E8BAD}
</style>`);
// tv snow tile, made once in the browser
{
  const c = document.createElement('canvas'); c.width = c.height = 160;
  const x = c.getContext('2d'); const d = x.createImageData(160, 160);
  for (let i = 0; i < d.data.length; i += 4) { const v = 70 + (Math.random() * 150 | 0); d.data[i] = v; d.data[i + 1] = v; d.data[i + 2] = Math.min(255, v + 10); d.data[i + 3] = 255; }
  x.putImageData(d, 0, 0);
  document.documentElement.style.setProperty('--snow', `url(${c.toDataURL('image/png')})`);
}
const LEAF = (fill, size) => `<svg viewBox="0 0 884 884" width="${size}" height="${size}" aria-hidden="true" class="leaf"><path d="M196.4 0.0h687.6v98.2h-687.6zM98.2 97.6h785.8v98.8h-785.8zM0.0 195.8h884.0v98.8h-884.0zM0.0 294.1h491.1v98.8h-491.1zM589.3 294.1h294.7v98.8h-294.7zM0.0 392.3h392.9v98.8h-392.9zM491.1 392.3h392.9v98.8h-392.9zM0.0 490.5h294.7v98.8h-294.7zM392.9 490.5h491.1v98.8h-491.1zM0.0 588.7h196.4v98.8h-196.4zM294.7 588.7h589.3v98.8h-589.3zM0.0 687.0h98.2v98.8h-98.2zM196.4 687.0h589.3v98.8h-589.3zM98.2 785.2h589.3v98.8h-589.3z" fill="${fill}"/></svg>`;
const badge = (nonce) => Number(nonce) === 0
  ? `<span class="badge ok">${LEAF('#7FD8B4', 12)}unbroken</span>`
  : `<span class="badge">${nonce} seal${Number(nonce) === 1 ? '' : 's'} broken</span>`;

// ---------- shell ----------
const SPEC = [
  ['scheme', 'target-sum winternitz one-time signature (DKKW25). hash-based.'],
  ['parameters', 'w = 16 (4-bit digits) · 36 chains · target sum 297'],
  ['hash', 'keccak-256, truncated to 184-bit chain elements'],
  ['seal (public key)', '41 bytes = 23-byte leaf hash + 18-byte public parameter'],
  ['signature', '849 bytes = 21-byte salt + 36 × 23-byte chain elements'],
  ['what gets signed', 'sha-256 of the action: asset, nonce, action and the next seal'],
  ['key derivation', 'HKDF-SHA256 from your 32-byte seed (24 words), one key per NFT per move'],
  ['one-time rule', 'each seal signs exactly once, then the next seal replaces it on-chain'],
  ['verification', 'on-chain, inside the qumint program, using solana\'s keccak syscall'],
  ['library', 'solana-winternitz 0.3.0'],
];
const specKv = () => `<dl class="kv spec2">${SPEC.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
const hexSeal = (u8) => { const h = hex(u8); return `<span class="hexv"><span class="l">${h.slice(0, 46)}</span><span class="p">${h.slice(46)}</span></span>`; };
// ---- science-style data grid: [label, value, cls?, span?] ----
const dgrid = (cells, cls = '') => `<div class="dgrid ${cls}">${cells.filter(Boolean).map(([k, v, c = '', sp = 1]) => `<div class="dc ${c}"${sp > 1 ? ` style="grid-column:span ${sp}"` : ''}><span>${k}</span><b>${v}</b></div>`).join('')}</div>`;
const xa = (addr, label) => `<a href="${C.explorerAddr(typeof addr === 'string' ? addr : addr.toBase58())}">${esc(label || C.short(addr))}</a>`;
const xt = (sig) => `<a href="${C.explorerTx(sig)}">${esc(sig.slice(0, 6) + '…' + sig.slice(-6))}</a>`;
const when = (t) => (t ? new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' utc' : '?');
const hx = (u8, n) => { const h = hex(u8); return n && h.length > n * 2 ? h.slice(0, n) + '…' + h.slice(-n) : h; };
// ---- verifier visual: the REAL 36 digits of a seal signature, re-verified in this browser ----
const vizHtml = (title) => `<div class="viz" data-viz><div class="vhead"><span>${title}</span><span class="on">re-verified here</span></div>
  <div class="cgrid">${'<i></i>'.repeat(36 * 15)}</div><div class="vlog"></div></div>`;
function playViz(v, ev) {
  const cells = [...v.querySelectorAll('.cgrid i')], log = v.querySelector('.vlog');
  const at = (c, r) => cells[r * 36 + c]; const x = ev.res.x; const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lines = []; const say = (h) => { lines.push(h); log.innerHTML = lines.map((l, i) => `<div class="${i === lines.length - 1 ? 'cur' : ''}">${l}</div>`).join(''); };
  const steps = [
    () => say(`<span class="k">$</span> tx <b>${ev.tx.slice(0, 10)}…</b> · slot ${ev.slot.toLocaleString('en-US')} · seal #${ev.nonce}`),
    () => say(`digest = sha256(${ev.msgLen}-byte message) = <b>${hx(ev.digest, 6)}</b>`),
    () => { x.forEach((d, c) => { for (let r = 0; r < d; r++) at(c, r).className = 's'; }); say(`keccak(salt ‖ P ‖ tweak ‖ digest) → 36 digits · Σ = <b>${ev.res.sum}</b>${ev.res.sum === 297 ? ' ✓' : ' ✗'}`); },
    () => { x.forEach((d, c) => { for (let r = d; r < 15; r++) at(c, r).className = 'v'; }); say(`walked ${ev.res.steps} keccak steps to the 36 chain ends`); },
    () => say(ev.res.ok ? `<span class="ok">leaf ${hx(ev.res.leaf, 5)} == seal #${ev.nonce} leaf ✓ valid</span>` : `<span style="color:#E08FA5">leaf mismatch ✗</span>`),
  ];
  if (reduce) { steps.forEach((f) => f()); return; }
  steps.forEach((f, i) => setTimeout(() => v.isConnected && f(), 350 + i * 700));
}
function verifyGrid(ev) {
  const r = ev.res;
  return dgrid([
    ['transaction', xt(ev.tx)], ['slot', ev.slot.toLocaleString('en-US')], ['time', when(ev.time)], ['action', ev.action.kind === 'transfer' ? 'transfer' : 'list · ' + C.sol(ev.action.priceLamports) + ' SOL'],
    ['signed digest · sha-256', hex(ev.digest), '', 2], ['signer seal #' + ev.nonce + ' · leaf ‖ P', hex(ev.signer), 'v', 2],
    ['salt · 21 B', hex(r.salt), '', 2], ['36 digits (Σ must be 297)', r.x.map((d) => d.toString(16)).join(''), '', 2],
    ['digit sum', String(r.sum), r.sum === 297 ? 'ok' : 'bad'], ['keccak steps', String(r.steps)], ['signature size', ev.sig.length + ' B'], ['message size', ev.msgLen + ' B'],
    ['recomputed leaf · 23 B', hex(r.leaf || []), r.ok ? 'ok' : 'bad', 2], ['result', r.ok ? 'valid ✓ (matches the seal)' : 'INVALID ✗', r.ok ? 'ok' : 'bad', 2],
  ]);
}
function navl(h, t, keys) {
  const cur = (location.hash || '#/').split('/')[1] || '';
  return `<a href="#/${h}"${keys.includes(cur) ? ' class="on" aria-current="page"' : ''}>${t}</a>`;
}
function shell(main) {
  const w = Wl.current();
  const wlabel = w.account ? `${esc(C.short(new PublicKey(w.account.address)))} · disconnect` : 'connect wallet';
  return `
<div class="wrap">
<nav class="nav" aria-label="main">
  <a href="#/" class="home" aria-label="qumint home">${LEAF('#A58FE0', 26)}<span class="wm">qumint<span class="g">_</span></span></a>
  <span class="pill">${C.IS_MAINNET ? 'experimental' : 'devnet'}</span>
  <div class="links">
    ${navl('explore', 'explore', ['explore', 'mint', 'rarity'])}${navl('market', 'market', ['market'])}${navl('my', 'my NFTs', ['my'])}${navl('creator', 'creator', ['creator'])}${navl('transfer', 'transfer', ['transfer'])}${navl('flywheel', 'flywheel', ['flywheel'])}${navl('seed', 'seed', ['seed'])}${navl('docs', 'docs', ['docs'])}
    <span class="sep"></span>
    <a class="b1 sm" href="#/launch">+ launch</a>
    <button class="b2 sm" data-act="wallet">${wlabel}</button>
  </div>
</nav>
<div class="spec" aria-label="network"><span class="dot">●</span><span>solana ${C.NET}</span><span>slot <b id="slot">…</b></span><span>program <b>${esc(C.short(C.PROGRAM_ID))}</b></span><a href="#/docs" data-scroll="d-crypto">how seals are verified →</a></div>
<main id="main">${flashHtml()}${main}</main>
<footer>
<div class="foot2">
  <div class="stack sm"><a href="#/" class="home" aria-label="qumint home">${LEAF('#A58FE0', 22)}<span class="wm" style="font-size:20px">qumint<span class="g">_</span></span></a>
    <p class="mut sm" style="max-width:320px">the sealed NFT launchpad on solana. every NFT is frozen on-chain and moved only by a one-time, hash-based seal.</p>
    <span class="pill" style="align-self:flex-start">live on ${C.NET}</span></div>
  <div><h4>collect</h4><ul><li><a href="#/explore">explore launches</a></li><li><a href="#/market">market</a></li><li><a href="#/my">my NFTs</a></li><li><a href="#/creator">creator dashboard</a></li><li><a href="#/transfer">transfer</a></li>${C.HAS_GIFT ? '<li><a href="#/gift">send a gift</a></li>' : ''}<li><a href="#/flywheel">flywheel</a></li>${QT.ON ? '<li><a href="#/qumint">QUMINT vault</a></li>' : ''}<li><a href="#/seed">seed backup</a></li></ul></div>
  <div><h4>create</h4><ul><li><a href="#/launch">launch a collection</a></li><li><a href="#/generate">generate art from layers</a></li><li><a href="#/docs" data-scroll="d-create">creator guide</a></li><li><a href="#/docs" data-scroll="d-reveal">hidden reveal</a></li><li><a href="#/docs" data-scroll="d-fees">fees</a></li></ul></div>
  <div><h4>qumint</h4><ul><li><a href="#/why">why qumint</a></li><li><a href="#/docs">docs</a></li><li><a href="https://x.com/qumintdotfun">x · @qumintdotfun</a></li><li><a href="#/bug">report a bug</a></li><li><a href="${C.explorerAddr(C.PROGRAM_ID.toBase58())}">program on ${C.NET}</a></li><li><span class="mut">built on solana</span></li><li><a href="#/token">QUMINT token</a></li></ul></div>
</div>
  <div class="terms2"><span style="letter-spacing:.08em;text-transform:uppercase;font-size:10.5px">terms</span><br>qumint runs on solana ${C.NET}. it is an experiment: the program and seal library are early software and have not been audited yet. only use amounts you can afford to lose. back up your seed: your 24 words are the only way to recover your seals, and nobody can restore them for you. sealed NFTs trade on the qumint market.</div>
</footer>
</div>
<div id="modal"></div>`;
}

let route = '';
let page = {};
const app = document.getElementById('app');

function render(html) {
  app.innerHTML = shell(html);
  hydrate(app);
}
// Outcome of the last action: a toast (easy to miss while looking at the wallet popup) plus a
// line that stays at the top of the page until the next page change or a click on it.
let flash = null;
function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = msg; t.setAttribute('role', kind === 'err' ? 'alert' : 'status'); document.body.appendChild(t);
  setTimeout(() => t.remove(), kind === 'err' ? 14000 : 9000);
  flash = { msg, kind, hash: location.hash };
  const f = $('#flash'); if (f) f.outerHTML = flashHtml();
}
function flashHtml() {
  if (!flash || flash.hash !== location.hash) return '<div id="flash" hidden></div>';
  return `<div id="flash" class="flash ${flash.kind}" role="${flash.kind === 'err' ? 'alert' : 'status'}"><span>${flash.kind === 'err' ? '✕' : '✓'} ${esc(flash.msg)}</span><button class="b2 sm" data-act="flashx" aria-label="dismiss">ok</button></div>`;
}
const bpsPct = (b) => (Number(b) / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
function errText(e) {
  const s = (e && (e.message || String(e))) || 'something went wrong';
  if (/0x1776|BadSignature/.test(s)) return 'the seal signature was rejected.';
  if (/0x1788\b|MintLocked/.test(s)) return 'the QUMINT mint is already set.';
  if (/0x178b\b|NotSoldOut/.test(s)) return 'QUMINT rewards start once the collection is sold out.';
  if (/0x1775|StaleNonce/.test(s)) return 'this NFT moved on since you loaded it. refresh and try again.';
  if (/0x1774\b|SoldOut/.test(s)) return 'this launch is sold out.';
  if (/0x1780\b|NothingToClaim/.test(s)) return 'nothing to claim yet.';
  if (/0x1781\b|MintNotOpen/.test(s)) return 'minting has not opened yet.';
  if (/0x1782\b|WalletLimit/.test(s)) return 'this wallet has reached the mint limit for this launch.';
  if (/0x1783\b|NoCpi/.test(s)) return 'mints must come straight from a wallet.';
  if (/0x1784\b|NotOnAllowlist/.test(s)) return "this wallet isn't on the allowlist (or the list changed). refresh and try again.";
  if (/0x1785\b|AllowlistClosed/.test(s)) return 'the allowlist window is closed.';
  if (/0x1787\b|PriceUnchanged/.test(s)) return 'the price can only go down. type a lower price.';
  if (/0x1786\b|StillMinting/.test(s)) return 'this collection is still minting. its rewards pool pays out once minting has finished.';
  if (/0x177e\b|TooEarly/.test(s)) return 'too early. wait a few seconds and try again.';
  if (/0x177f\b|RoyaltyTooLow/.test(s)) return 'the royalty is below the platform minimum.';
  if (/User rejected|rejected the request/i.test(s)) return 'you cancelled in your wallet. nothing happened.';
  if (/\b429\b|Too many requests/i.test(s)) return 'the network is busy right now (too many requests). wait a few seconds and try again.';
  if (/Blockhash not found|block height exceeded/i.test(s)) return 'the wallet approval took too long and the transaction expired. nothing was charged. try again and approve within a minute.';
  if (/Failed to fetch|NetworkError|fetch failed/i.test(s)) return "couldn't reach the network. check your connection and try again.";
  if (/insufficient funds for rent/i.test(s)) return "this payment can't land: a wallet receiving it (often the creator's) is empty, and solana won't pay a tiny amount into an empty wallet. the creator needs to keep about 0.001 SOL in their wallet. nothing was charged.";
  if (/insufficient|0x1\b/i.test(s)) return C.IS_MAINNET ? 'not enough SOL in your wallet for this, plus network fees.' : 'not enough devnet SOL in your wallet. get some at faucet.solana.com.';
  return s.length > 240 ? s.slice(0, 240) + '…' : s;
}

// ---------- wallet picker ----------
async function walletButton() {
  if (Wl.current().account) { await Wl.disconnect(); rerender(); return; }
  const ws = Wl.available();
  const m = $('#modal');
  m.innerHTML = `<div class="veil" data-act="close"></div><div class="dialog card" role="dialog" aria-label="connect a wallet">
    <h2>connect a solana wallet</h2>
    <p class="mut">it pays fees and prices. it can't move a sealed NFT. ${C.IS_MAINNET ? 'use it on solana mainnet.' : 'switch it to <strong>devnet</strong>.'}</p>
    ${ws.length ? ws.map((w, i) => `<button class="b2 wide" data-act="pickwallet" data-i="${i}"><img src="${esc(w.icon)}" alt="" width="22" height="22"> ${esc(w.name)}</button>`).join('')
      : '<p>no solana wallet found in this browser. install phantom, solflare or backpack, then reload.</p>'}
    <button class="b2" data-act="close">cancel</button></div>`;
  m.onclick = async (ev) => {
    const b = ev.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'close') { m.innerHTML = ''; return; }
    if (b.dataset.act === 'pickwallet') {
      try { await Wl.connect(ws[Number(b.dataset.i)]); m.innerHTML = ''; rerender(); }
      catch (e) { toast(errText(e), 'err'); }
    }
  };
}

// ---------- unlock prompt (used by mint / nft / market) ----------
function seedGate(nextLabel = 'continue') {
  if (!V.hasVault()) return `<div class="card note">no seed in this browser yet. <a href="#/seed">make or restore your seed</a> first.</div>`;
  if (!V.isBackedUp()) return `<div class="card note">finish your <a href="#/seed">seed backup</a> first.</div>`;
  if (!V.isUnlocked()) return `<form class="card unlock" data-form="unlock"><label><span class="lab">seed password</span>
    <input type="password" name="pw" autocomplete="current-password" required minlength="8"></label>
    <button class="b1">unlock seed</button><span class="mut sm">unlocked only in this tab, until you close it.</span></form>`;
  return '';
}
async function handleUnlock(form) {
  try { await V.unlock(form.pw.value); toast('seed unlocked for this tab.'); rerender(); }
  catch (e) { toast(errText(e), 'err'); }
}

// ---------- pages ----------
const P = {};

// ---------- shared data ----------
let snap = null;
async function snapshot(fresh = false) {
  if (!fresh && snap && Date.now() - snap.t < 20000) return snap;
  const [launches, seals, platform] = await Promise.all([C.fetchLaunches(), C.fetchSeals(), C.fetchPlatform().catch(() => null)]);
  const keys = launches.map((l) => C.revealPda(l.address));
  for (let i = 0; i < keys.length; i += 100) {
    const infos = await C.conn.getMultipleAccountsInfo(keys.slice(i, i + 100)).catch(() => []);
    infos.forEach((x, j) => { launches[i + j].reveal = x ? C.decodeReveal(x.data, keys[i + j]) : null; });
  }
  launches.sort((x, y) => (y.minted < y.maxSupply) - (x.minted < x.maxSupply) || y.minted - x.minted);
  const by = new Map(launches.map((l) => [l.collection.toBase58(), (l.sealStats = { n: 0, moves: 0 })]));
  seals.forEach((x) => { const st = by.get(x.collection.toBase58()); if (st) { st.n++; st.moves += Number(x.nonce); } });
  snap = { t: Date.now(), launches, seals, platform };
  return snap;
}
const kindOf = (L) => L.reveal ? (L.reveal.revealed ? 'generative' : 'hidden reveal') : (L.uri.endsWith('/') ? 'generative' : 'edition');
const pct = (L) => Math.min(100, Math.round((L.minted * 100) / Math.max(1, L.maxSupply)));
const statusBadge = (L) => L.minted >= L.maxSupply
  ? `<span class="badge">${L.reveal && L.reveal.revealed ? 'revealed' : 'sold out'}</span>` : '<span class="badge ok">live</span>';
function launchCard(L) {
  const id = L.collection.toBase58();
  return `<article class="card item lc"><a href="#/mint/${id}" class="artbox" data-cover data-meta="${esc(collectionUri(L.uri))}">${nftArt(id)}<span class="kind">${kindOf(L)}</span></a>
    <div class="between"><strong class="ell">${esc(L.name)}</strong>${statusBadge(L)}</div>
    <div class="bar"><i style="width:${pct(L)}%"></i></div>
    <div class="between sm"><span class="mut">${L.minted} / ${L.maxSupply} minted</span><span>${C.sol(L.priceLamports)} SOL</span></div>
    <div class="between sm"><span class="mut">by ${esc(C.short(L.creator))}</span><a href="#/mint/${id}">${L.minted >= L.maxSupply ? 'view' : 'mint'} →</a></div>
    <div class="fp" title="this launch's on-chain fingerprint">${sealSigil('launch-' + id, !(L.reveal && !L.reveal.revealed))}<code>${L.reveal ? 'prov ' + hex(L.reveal.provenance).slice(0, 8) : 'id ' + hex(L.address.toBytes()).slice(0, 8)}</code><span class="push">${L.reveal ? 'art order locked' : (L.sealStats ? `${L.sealStats.n} sealed · ${L.sealStats.moves} moves` : '')}</span></div></article>`;
}
// load more: long lists show PAGE_N cards at a time; chain reads (batchHtml may be async) and art/metadata load only for cards on screen
const PAGE_N = 24;
function pager(box, items, batchHtml, cls = '') {
  let shown = 0, busy = false;
  box.innerHTML = `<div class="grid ${cls}"></div><div class="row center loadmore" style="display:none"><button class="b2" type="button" data-more>load more</button></div>`;
  const g = box.firstElementChild, wrap = box.lastElementChild, btn = wrap.firstElementChild;
  const more = async () => {
    if (busy) return; busy = true; btn.disabled = true; btn.textContent = 'loading…';
    try {
      const slice = items.slice(shown, shown + PAGE_N);
      const html = await batchHtml(slice);
      if (!g.isConnected) return;
      g.insertAdjacentHTML('beforeend', html); shown += slice.length; hydrate(g);
    } catch (e) { toast(errText(e), 'err'); }
    finally {
      busy = false; btn.disabled = false;
      wrap.style.display = shown < items.length ? '' : 'none';
      btn.textContent = `load more · ${shown} of ${items.length} shown`;
    }
  };
  btn.addEventListener('click', more);
  return more();
}
const skelCards = (n) => `<div class="grid four">${Array.from({ length: n }, () => '<div class="card item"><div class="skel box"></div><div class="skel line"></div><div class="skel line s"></div></div>').join('')}</div>`;
const fmt = (n) => Number(n).toLocaleString('en-US');

P.home = async () => {
  const top = `
<header class="hero">
  <div class="copy">
    <span class="lab g">the sealed NFT launchpad on solana</span>
    <h1 class="wm big">launch NFTs with quantum-resistant ownership<span class="g">_</span></h1>
    <p class="lead">anyone can launch a collection here. every NFT minted from it is frozen on-chain and moved only by its <span class="v">seal</span>: a one-time, hash-based key held by its owner.</p>
    <div class="row"><a class="b1" href="#/launch">launch a collection</a><a class="b2" href="#/explore">explore launches</a></div>
    <p class="mut sm">&gt; live on solana ${C.NET}.</p>
  </div>
  <div class="card feat" id="featured">
    <span class="lab g">featured launch</span>
    <div class="artbox">${nftArt('genesis-1')}<span class="tag">[YOUR ART]</span></div>
    <div class="skel line"></div><div class="skel line s"></div>
  </div>
</header>
<section class="statstrip" id="stats">
  ${[['collections launched', 'launches'], ['NFTs minted', 'minted'], ['still unbroken', 'unbroken'], ['listed for sale', 'listed']].map(([t, k]) => `<div class="card"><div class="lab">${t}</div><div class="n" data-k="${k}">—</div></div>`).join('')}
</section>
<section class="stack gapt">
  <div class="sechead"><div><h2 class="wm">live launches</h2><p class="mut">mint straight from the creator. every piece is minted sealed and starts out unbroken.</p></div><a class="b2 sm" href="#/explore">see all launches</a></div>
  <div id="launchgrid">${skelCards(4)}</div>
</section>
<section class="stack gapt" id="mktsec">
  <div class="sechead"><div><h2 class="wm">on the market</h2><p class="mut">sealed NFTs trade only here. buying breaks the seller's seal and installs yours.</p></div><a class="b2 sm" href="#/market">open the market</a></div>
  <div id="mktgrid">${skelCards(4)}</div>
</section>
<section class="stack gapt">
  <div class="sechead"><div><span class="lab g">under the hood</span><h2 class="wm">hash-based seals, verified on-chain</h2><p class="mut">no elliptic curves in the seal. just hash chains, checked by the qumint program on every move.</p></div><a class="b2 sm" href="#/docs" data-scroll="d-crypto">full spec</a></div>
  <div class="stack">
    <div><div class="lab2"><span>network · live from ${C.NET}</span><span class="g">read just now</span></div><div id="netgrid">${dgrid([['program', '…'], ['slot', '…'], ['launches', '…'], ['sealed NFTs', '…'], ['seals broken (total)', '…'], ['still unbroken', '…'], ['listed', '…'], ['platform fee', '…']])}</div></div>
    <div id="latestver"><div class="lab2"><span>latest seal signature · re-verified in your browser</span></div><div class="card note mut">looking for the most recent seal that signed something…</div></div>
  </div>
</section>`;
  const rest = `
<section class="stack gapt">
  <div class="sechead"><h2 class="wm">how it works</h2><a class="b2 sm" href="#/why">what makes it different</a></div>
  <div class="cards3">
    <div class="card pad"><span class="g b">01</span><h3>creators launch</h3><p class="mut">set a name, price, supply and royalty, and upload your art: one image for an edition, or a folder of images and 1.json, 2.json… for a generative collection.</p></div>
    <div class="card pad"><span class="g b">02</span><h3>collectors mint sealed</h3><p class="mut">the collector's browser makes a backup seed. each NFT is minted frozen and guarded by seal #0, made from that seed.</p></div>
    <div class="card pad"><span class="g b">03</span><h3>every move breaks a seal</h3><p class="mut">sending, listing or selling uses the current seal exactly once. NFTs that never moved wear the unbroken badge.</p></div>
  </div>
</section>
<section class="cards2 gapt" style="align-items:center">
  <div class="stack">
    <span class="lab g">for creators</span>
    <h2 class="wm mid">your collection, live in a few minutes<span class="g">_</span></h2>
    <ul class="checks">
      <li><span><strong>upload in the browser.</strong> <span class="mut">art goes to arweave for good, or to ipfs with your own pinning key. no command line.</span></span></li>
      <li><span><strong>fair generative drops.</strong> <span class="mut">hidden until reveal: a provenance hash locks the art order before the first mint, so nobody can snipe the rare ones.</span></span></li>
      <li><span><strong>royalties that are always paid.</strong> <span class="mut">the creator sets a royalty on resales, up to 25%, and keeps all of it. they can share any part with holders. sealed NFTs only trade here, so it's never skipped.</span></span></li>
      <li><span><strong>nothing hidden.</strong> <span class="mut">name, art, ${C.HAS_SET_PRICE ? 'supply and royalty are locked at launch. only the creator can lower the price, it can never go up, and every change is on-chain' : 'price, supply and royalty are locked at launch'}. buyers see exactly what they get.</span></span></li>
    </ul>
    <div class="row"><a class="b1" href="#/launch">launch a collection</a><a class="b2" href="#/docs" data-scroll="d-create">read the creator guide</a></div>
  </div>
  <div class="modes">
    <div class="card on"><span class="ic">◆</span><div><strong>generative · hidden until reveal</strong><div class="mut sm">everyone sees one placeholder while minting. you reveal at the end. recommended.</div></div></div>
    <div class="card"><span class="ic">▦</span><div><strong>generative · right away</strong><div class="mut sm">each NFT shows its own art the moment it's minted, in order.</div></div></div>
    <div class="card"><span class="ic">●</span><div><strong>edition</strong><div class="mut sm">one image, many copies. best for open editions and passes.</div></div></div>
    <div class="card"><span class="ic">⌁</span><div><strong>already hosted?</strong><div class="mut sm">paste an arweave, ipfs or https link instead of uploading.</div></div></div>
  </div>
</section>
<section class="cards2 gapt">
  <div class="card pad"><span class="lab">why hash-based</span><h2 class="h">the wallet key is not what moves the NFT</h2>
  <p class="mut">solana wallets sign with Ed25519, an elliptic-curve scheme that a large enough quantum computer could break. seals are winternitz signatures. they rely only on hash functions, which are expected to hold up.</p></div>
  <div class="card pad green"><span class="lab g">solana is going post-quantum</span><h2 class="h">target: mar 31, 2027</h2>
  <p class="mut">the solana foundation is targeting post-quantum asset security on mainnet by then. qumint NFTs are already sealed with hash-based keys, and we plan to adopt solana's post-quantum wallet keys when they ship.</p>
  <a class="sm" href="https://solana.com/news/solana-is-going-post-quantum">read solana's announcement</a></div>
</section>
<section class="stack gapt">
  <div class="sechead"><h2 class="wm">questions</h2><a class="b2 sm" href="#/docs">all docs</a></div>
  <div class="faqs">
    <details class="card pad"><summary>what does "sealed" mean?</summary><p class="mut">the NFT is frozen on-chain. your wallet can't move it on its own. each move needs the NFT's current seal, a one-time key made from your qumint seed, and that seal is used up when it signs.</p></details>
    <details class="card pad"><summary>do i need a new wallet?</summary><p class="mut">no. phantom, solflare or backpack pay for things as usual. you also back up a 24-word qumint seed once, which makes your seals.</p></details>
    <details class="card pad"><summary>can i sell on magic eden or tensor?</summary><p class="mut">no. sealed NFTs trade only on the qumint market, because only the qumint program can move them.</p></details>
    <details class="card pad"><summary>what makes it quantum-resistant?</summary><p class="mut">the seal is a hash-based signature (winternitz). hash-based signatures are one of the families NIST standardized for post-quantum security, and solana's own post-quantum roadmap includes one. no elliptic curve guards the NFT, only keccak hash chains.</p></details>
  </div>
</section>
<section class="card pad gapt between wrapflex" style="padding:34px">
  <div><h2 class="wm mid">ready to launch one<span class="g">_</span></h2><p class="mut" style="margin-top:8px">${C.IS_MAINNET ? 'free to launch. you pay solana network fees, a little rent and art storage.' : 'free to launch on devnet. you pay only solana network fees.'}</p></div>
  <div class="row"><a class="b1" href="#/launch">launch a collection</a><a class="b2" href="#/explore">explore launches</a></div>
</section>`;
  render(top + rest);
  if (pendingScroll) { document.getElementById(pendingScroll)?.scrollIntoView(); pendingScroll = null; }
  const { launches, seals } = await snapshot();
  if (!$('#launchgrid')) return;
  const minted = launches.reduce((n, l) => n + l.minted, 0);
  const unbroken = seals.filter((x) => Number(x.nonce) === 0).length;
  const listedSeals = seals.filter((x) => x.listed);
  const set = (k, v) => { const el = $(`#stats [data-k=${k}]`); if (el) el.textContent = v; };
  set('launches', fmt(launches.length)); set('minted', fmt(minted));
  set('unbroken', seals.length ? Math.round((unbroken * 100) / seals.length) + '%' : '—'); set('listed', fmt(listedSeals.length));
  const broken = seals.reduce((n, x) => n + Number(x.nonce), 0);
  const ng = $('#netgrid'); if (ng) ng.innerHTML = dgrid([['program', xa(C.PROGRAM_ID)], ['slot', lastSlot ? lastSlot.toLocaleString('en-US') : '…'], ['launches', fmt(launches.length)], ['sealed NFTs', fmt(seals.length)],
    ['seals broken (total)', fmt(broken)], ['still unbroken', seals.length ? `${fmt(unbroken)} · ${Math.round((unbroken * 100) / seals.length)}%` : '0'], ['listed', fmt(listedSeals.length)], ['mint fee', snap.platform ? bpsPct(snap.platform.feeBps) : '?']]);
  latestVerification(seals);
  const F = launches.find((l) => l.minted < l.maxSupply) || launches[0];
  const fe = $('#featured');
  if (F && fe) {
    const id = F.collection.toBase58();
    fe.innerHTML = `<span class="lab g">featured launch</span>
      <a href="#/mint/${id}" class="artbox" data-cover data-meta="${esc(collectionUri(F.uri))}">${nftArt(id)}<span class="kind">${kindOf(F)}</span></a>
      <div class="between"><strong class="ell" style="font-size:18px">${esc(F.name)}</strong>${statusBadge(F)}</div>
      <div class="bar lg"><i style="width:${pct(F)}%"></i></div>
      <div class="between sm"><span class="mut">${F.minted} / ${F.maxSupply} minted · by ${esc(C.short(F.creator))}</span><span class="b">${C.sol(F.priceLamports)} SOL</span></div>
      <a class="b1" href="#/mint/${id}">${F.minted >= F.maxSupply ? 'view collection' : 'mint now'}</a>`;
    hydrate(fe);
  } else if (fe) { fe.querySelectorAll('.skel').forEach((x) => x.remove()); }
  const g = $('#launchgrid');
  g.innerHTML = launches.length ? `<div class="grid four">${launches.slice(0, 8).map(launchCard).join('')}</div>`
    : '<div class="card note">no launches yet. <a href="#/launch">be the first</a>.</div>';
  hydrate(g);
  const mg = $('#mktgrid');
  if (!listedSeals.length) { mg.innerHTML = '<div class="card note">nothing listed yet. mint one and be the first to list.</div>'; return; }
  const assets = await C.fetchAssets(listedSeals.map((x) => x.asset));
  const live = listedSeals.filter((x) => assets.get(x.asset.toBase58())?.owner.equals(x.seller)).sort((x, y) => Number(x.priceLamports - y.priceLamports));
  if (!$('#mktgrid')) return;
  mg.innerHTML = live.length ? grid(live.slice(0, 4), assets, 'four') : '<div class="card note">nothing listed yet. mint one and be the first to list.</div>';
  hydrate(mg);
};

async function loadNftHistory(asset, s) {
  let h;
  try { h = await sealHistory(C, bs58lib, asset); } catch (e) { const st = $('#verstate'); if (st) st.textContent = 'could not read history'; return; }
  if (!$('#verbody')) return;
  const n = Number(s.nonce);
  const mint = h.events.find((e) => e.kind === 'mint');
  const stages = h.events.filter((e) => e.kind === 'stage');
  // per-seal marks in the history list
  for (let k = 0; k <= n; k++) {
    const el = document.querySelector(`[data-hv="${k}"]`); if (!el) continue;
    const st = [...stages].reverse().find((e) => e.nonce === k && e.res);
    const inst = k === 0 ? mint : h.events.find((e) => (e.kind === 'execute' || e.kind === 'buy') && e.nonce === k - 1);
    el.innerHTML = [st ? `<span class="${st.res.ok ? 'g' : 'v'}">· signed ${xt(st.tx)} ${st.res.ok ? '✓' : '✗'}</span>` : '', inst ? `<span class="mut">· installed ${xt(inst.tx)}</span>` : ''].join(' ');
  }
  const chainOk = h.sealAt[n] && hex(h.sealAt[n]) === hex(s.currentSeal);
  const last = [...stages].reverse().find((e) => e.res);
  const st = $('#verstate'), body = $('#verbody');
  if (!last) {
    st.innerHTML = '<span class="g">nothing to verify yet</span>';
    body.innerHTML = `<div class="card note mut">seal #0 hasn't signed anything: this NFT has never moved. its first send or listing will be re-verified here.</div>` +
      (mint ? `<div style="margin-top:12px">${dgrid([['minted in', xt(mint.tx)], ['slot', mint.slot.toLocaleString('en-US')], ['time', when(mint.time)], ['seal #0 installed', hex(mint.seal), 'ok', 1]], 'c2')}</div>` : '');
    return;
  }
  st.innerHTML = `<span class="${last.res.ok ? 'g' : 'v'}">${last.res.ok ? 'valid ✓' : 'invalid ✗'}</span>`;
  body.innerHTML = `<div class="cards2" style="align-items:start;gap:14px"><div class="stack sm">${verifyGrid(last)}
    ${dgrid([['history', `${h.events.length} program calls read`], ['signatures checked', `${stages.filter((e) => e.res && e.res.ok).length} / ${stages.filter((e) => e.res).length} valid`, 'ok'], ['replayed seal chain', chainOk ? 'matches the seal on-chain ✓' : 'could not rebuild fully', chainOk ? 'ok' : 'dim', 2]])}</div>
    ${vizHtml('seal #' + last.nonce + ' · the real 36 digits')}</div>`;
  playViz(body.querySelector('[data-viz]'), last);
}
async function latestVerification(seals) {
  const box = $('#latestver'); if (!box) return;
  const cand = [...seals].filter((x) => Number(x.nonce) > 0).sort((a, b) => Number(b.nonce - a.nonce)).slice(0, 6);
  for (const c of cand) {
    try {
      const h = await sealHistory(C, bs58lib, c.asset);
      const ev = [...h.events].reverse().find((e) => e.kind === 'stage' && e.res);
      if (!ev || !$('#latestver')) continue;
      box.innerHTML = `<div class="lab2"><span>latest seal signature · NFT <a href="#/nft/${c.asset.toBase58()}">${esc(C.short(c.asset))}</a> · re-verified in your browser</span><span class="g">${ev.res.ok ? 'valid ✓' : 'invalid ✗'}</span></div>
        <div class="cards2" style="align-items:start;gap:14px"><div>${verifyGrid(ev)}</div>${vizHtml('seal #' + ev.nonce + ' · the real 36 digits')}</div>`;
      playViz(box.querySelector('[data-viz]'), ev); return;
    } catch { /* try the next one */ }
  }
  box.innerHTML = '<div class="lab2"><span>latest seal signature</span></div><div class="card note mut">could not find a recent seal signature to re-check right now. open any NFT that has moved to see its signatures re-verified.</div>';
}

// ----- explore -----
P.explore = async () => {
  render(`<div class="stack">
  <div class="sechead"><div><span class="lab g">explore</span><h1 class="wm">every launch<span class="g">_</span></h1><p class="mut" id="excount">reading ${C.NET}…</p></div><a class="b1 sm" href="#/launch">+ launch a collection</a></div>
  <div class="toolbar">
    <div class="tabs" role="group" aria-label="filter">${[['all', 'all'], ['live', 'live'], ['done', 'sold out'], ['hidden', 'hidden reveal'], ['edition', 'editions']].map(([k, t]) => `<button class="b2" data-act="exf" data-f="${k}" aria-pressed="${(page.exf || 'all') === k}">${t}</button>`).join('')}</div>
    <div class="row"><input id="exq" type="search" placeholder="search by name" autocomplete="off" value="${esc(page.exq || '')}">
    <select id="exs" aria-label="sort">${[['hot', 'most minted'], ['new', 'latest launched'], ['old', 'oldest launched'], ['cheap', 'price: low to high'], ['dear', 'price: high to low'], ['close', 'closest to selling out']].map(([k, t]) => `<option value="${k}"${(page.exs || 'hot') === k ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
  </div>
  <div id="exgrid">${skelCards(8)}</div></div>`);
  const { launches } = await snapshot();
  page.exAll = launches;
  drawExplore();
};
// when each launch was created: the block time of its launch account's first transaction (cached)
const launchTime = new Map();
async function loadLaunchTimes(list) {
  const todo = list.filter((l) => !launchTime.has(l.address.toBase58()));
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const l = todo[i++]; let before, oldest = null;
      try {
        for (let page = 0; page < 6; page++) {
          const sigs = await C.conn.getSignaturesForAddress(l.address, { limit: 1000, before });
          if (!sigs.length) break;
          oldest = sigs[sigs.length - 1]; before = oldest.signature;
          if (sigs.length < 1000) break;
        }
      } catch { /* leave unknown */ }
      launchTime.set(l.address.toBase58(), oldest ? (oldest.blockTime || oldest.slot / 2.5) : 0);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}
const tOf = (l) => launchTime.get(l.address.toBase58()) || 0;
function drawExplore() {
  const g = $('#exgrid'); if (!g || !page.exAll) return;
  const f = page.exf || 'all', q = (page.exq || '').trim().toLowerCase(), so = page.exs || 'hot';
  let L = page.exAll.filter((l) => {
    const done = l.minted >= l.maxSupply, k = kindOf(l);
    if (f === 'live' && done) return false; if (f === 'done' && !done) return false;
    if (f === 'hidden' && !l.reveal) return false; if (f === 'edition' && k !== 'edition') return false;
    return !q || l.name.toLowerCase().includes(q);
  });
  if ((so === 'new' || so === 'old') && page.exAll.some((l) => !launchTime.has(l.address.toBase58()))) {
    g.innerHTML = skelCards(4);
    loadLaunchTimes(page.exAll).then(() => { if ($('#exgrid')) drawExplore(); });
    return;
  }
  const by = { hot: (x, y) => y.minted - x.minted, new: (x, y) => tOf(y) - tOf(x), old: (x, y) => tOf(x) - tOf(y), cheap: (x, y) => Number(x.priceLamports - y.priceLamports), dear: (x, y) => Number(y.priceLamports - x.priceLamports), close: (x, y) => pct(y) - pct(x) };
  L = [...L].sort(by[so]);
  const c = $('#excount'); if (c) c.textContent = `${page.exAll.length} collection${page.exAll.length === 1 ? '' : 's'} on ${C.NET} · ${L.length} shown`;
  if (!L.length) { g.innerHTML = '<div class="card note">nothing matches. try another filter.</div>'; return; }
  pager(g, L, (s) => s.map(launchCard).join(''), 'four');
}

// ----- flywheel -----
// QUMINT vault page (vaults, fee waiver, rewards); stays dark until config.tokenFeatures is on.
const qctx = { render, esc, toast, dgrid, seedGate, errText, rerender: () => rerender(), $, get page() { return page; } };
P.qumint = QT.page(qctx);

P.why = async () => { render(WHY.page(whyFlags())); };
P.flywheel = async () => {
  render(`<div class="loading">reading the flywheel from ${C.NET}…</div>`);
  const F = C.FLY;
  let qcol = null; try { qcol = F.quackers ? new PublicKey(F.quackers) : null; } catch { qcol = null; }
  const [pl, pool, L] = await Promise.all([C.fetchPlatform().catch(() => null), C.fetchPool().catch(() => null), qcol ? C.fetchLaunch(qcol).catch(() => null) : null]);
  const addrs = [['split wallet', pl && pl.treasury.toBase58()], ['treasury', F.treasury], ['buyback pot', F.buyback]].filter(([, x]) => x);
  const bals = await C.fetchBalances(addrs.map(([, x]) => x)).catch(() => addrs.map(() => 0));
  const solx = (l) => C.sol(BigInt(Math.round(Number(l)))) + ' SOL';
  const share = pl ? (10000 - pl.treasuryShareBps) / 10000 : 0.3;
  const toHolders = pool ? pool.distributed + pool.waiting : 0n;
  const minted = L ? L.minted : 0;
  const est = share > 0 ? Number(toHolders) / share : 0;
  const fee = pl ? bpsPct(pl.feeBps) : '1.5%', sale = pl ? bpsPct(pl.saleFeeBps) : '1.5%';
  const seg = (w, c, t) => `<i style="flex-basis:${w}%;background:${c};display:flex;align-items:center;justify-content:center;color:#151530;font-style:normal;font-size:12px;font-weight:700">${t}</i>`;
  const addrRow = addrs.map(([k, x], i) => [k, `<a href="${C.explorerAddr(x)}" target="_blank" rel="noopener">${solx(bals[i])}</a>`]);
  render(`<div class="stack" style="gap:28px">
<div><span class="lab g">flywheel</span><h1 class="wm">flywheel<span class="g">_</span></h1><p class="mut" style="margin-top:8px">qumint fee: ${fee} of every mint, ${sale} of every resale.</p></div>
<section class="card pad stack sm"><span class="lab">where it goes</span>
<div style="display:flex;height:34px;border-radius:9px;overflow:hidden;gap:2px">${seg(40, '#A58FE0', '40% treasury')}${seg(30, '#7FD8B4', '30% Quackers')}${seg(20, '#6E57C7', '20% buyback')}${seg(10, '#5BB8C4', '10%')}</div>
<p class="mut sm">40% treasury · 30% Quantum Quackers holders · 20% buyback pot · 10% marketing. the program pays the Quackers 30% into an on-chain rewards pool, which starts paying holders once Quantum Quackers has sold out; the split wallet forwards the rest automatically.</p></section>
${C.TOKEN_MINT ? `<section class="card pad stack sm" id="tokcard"><span class="lab">QUMINT buyback and burn</span>
<p class="sm">the 20% buyback pot buys QUMINT on the open market and burns it. it runs automatically, and every buy and burn is a public transaction from the buyback wallet${F.buyback ? ` <a href="${C.explorerAddr(F.buyback)}" target="_blank" rel="noopener"><code>${esc(C.short(F.buyback))}</code></a>` : ''}.</p>
<p class="sm">official QUMINT address: <a href="${C.explorerAddr(C.TOKEN_MINT)}" target="_blank" rel="noopener"><code>${esc(C.TOKEN_MINT)}</code></a> <button class="b2 sm" data-act="copyaddr" data-link="${esc(C.TOKEN_MINT)}">copy</button></p>
<p class="mut sm">the only official address is the one on this site and on <a href="https://x.com/qumintdotfun">@qumintdotfun</a>. any other address is not ours. we never DM first. <a href="#/token">token details →</a></p></section>` : ''}
<section class="stack sm"><span class="lab">live, read from chain</span>${dgrid([
  ['to Quackers holders, all time', solx(toHolders), 'g'],
  ['moved to duck rewards', pool ? solx(pool.distributed) : '0 SOL'],
  ['waiting in the pool', pool ? solx(pool.waiting) : '0 SOL'],
  ['per duck, waiting', minted && pool ? solx(Number(pool.waiting) / minted) : '—'],
  ['platform income, all time (est.)', est ? solx(est) : '0 SOL'],
  ...addrRow,
], 'c3')}</section>
<section class="stack sm"><div class="between"><span class="lab">Quantum Quackers</span>${L ? `<a href="#/rarity/${L.collection.toBase58()}">rarity →</a>` : ''}</div>
${L ? `<div class="grid four">${launchCard(L)}</div>` : '<div class="card note">the collection opens at launch.</div>'}</section>
</div>`);
};

// ----- docs -----
P.docs = async () => {
  const [pl, upAuth] = await Promise.all([C.fetchPlatform().catch(() => null), C.fetchUpgradeAuthority().catch(() => undefined)]);
  const addr = (k) => k ? `<a href="${C.explorerAddr(k.toBase58 ? k.toBase58() : k)}" target="_blank" rel="noopener"><code style="word-break:break-all">${k.toBase58 ? k.toBase58() : k}</code></a>` : '<span class="mut">not set up yet</span>';
  const fee = pl ? (pl.feeBps / 100).toFixed(2).replace(/\.?0+$/, '') + '%' : 'a small';
  const toc = [['what', 'what qumint is'], ['crypto', 'the cryptography'], ['collect', 'for collectors'], ['moves', 'sending, selling, buying'], ['create', 'for creators'], ['folder', 'generative folder format'], ['reveal', 'hidden reveal'], ['rules', 'mint rules (anti-bot)'], ['fees', 'fees'], ['control', 'who controls what'], ['limits', 'good to know'], ['faq', 'faq']];
  render(`<div class="stack" style="gap:28px">
<div><span class="lab g">docs</span><h1 class="wm">how qumint works<span class="g">_</span></h1><p class="mut" style="margin-top:8px">everything about seals, minting, trading and launching, in plain words.</p></div>
<div class="docwrap">
<aside class="side"><nav class="card toc2" aria-label="contents">${toc.map(([id, t], i) => `<a href="#/docs" data-scroll="d-${id}" data-toc="d-${id}"><span class="mut">${String(i + 1).padStart(2, '0')}</span>${t}</a>`).join('')}</nav></aside>
<div class="docs stack">

<section id="d-what"><h2><span class="mut">01</span>what qumint is</h2>
<p>qumint is an NFT launchpad on solana. anyone can launch a collection. every NFT minted here is a metaplex core asset that is <strong>frozen on-chain</strong>. the owner's normal wallet key can't move it. the only thing that can is its <strong>seal</strong>: a one-time winternitz signature key that only the owner's browser can make.</p>
<p>each move uses the current seal once and installs the next one. seals rely only on hash functions, which is why we call it <strong>quantum-resistant ownership</strong>.</p>

</section>
<section id="d-crypto"><h2><span class="mut">02</span>the cryptography</h2>
<p>every seal is a <strong>winternitz one-time signature</strong> key, the target-sum variant from DKKW25. it is hash-based: its security rests on keccak-256 being hard to invert, not on elliptic curves, which is what makes it a candidate for resisting quantum attacks.</p>
<div class="card pad">${specKv()}</div>
<div class="card pad stack sm"><span class="lab">anatomy of one seal signature · 849 bytes</span>
  <div class="anat"><span class="s1">salt</span><span class="s2">${'<i></i>'.repeat(36)}</span></div>
  <div class="legend"><span><i style="background:#A58FE0"></i>21-byte salt</span><span><i style="background:#7FD8B4"></i>36 chain elements × 23 bytes</span></div></div>
<p><strong>check it yourself.</strong> every NFT page reads that NFT's transactions from ${C.NET} and re-runs the verifier in your browser: an independent javascript port of solana-winternitz, tested against the rust crate. it shows the real digest, salt, the 36 digits and the recomputed leaf, next to the seal they must match.</p>
<p><strong>signing.</strong> your browser hashes the action (asset, nonce, action, next seal) with sha-256, salts it, and splits the result into 36 four-bit digits. a salt is searched until the digits add up to exactly 297. that fixed sum replaces the usual checksum: no other valid digest can be reached by walking chains forward. each digit says how many steps to reveal on its hash chain.</p>
<p><strong>verifying.</strong> the qumint program walks each of the 36 chains the rest of the way with solana's keccak syscall, hashes the ends into a leaf, and compares it with the 41-byte seal stored on-chain. if it matches, the move goes through and the next seal is installed. the old seal can never sign again.</p>
<p><strong>keys.</strong> your 24 words are a 32-byte seed. each seal key comes from HKDF-SHA256 over that seed, the NFT's address and the move number, so one paper backup covers every NFT you'll ever hold here.</p>

</section>
<section id="d-collect"><h2><span class="mut">03</span>for collectors</h2>
<ol class="dots">
<li><strong>back up a seed.</strong> on <a href="#/seed">seed backup</a> your browser makes 24 words. write them on paper. every seal for every qumint NFT you own comes from them. your wallet's recovery phrase does not cover them.</li>
<li><strong>set a password.</strong> the words are stored in this browser only in encrypted form. the password unlocks them when you sign.</li>
<li><strong>connect a wallet and mint.</strong> any solana wallet (phantom, solflare, backpack). it pays the price and fees. it can't move the NFT.</li>
<li><strong>new device?</strong> choose "restore a seed i already have" and type your 24 words.</li>
</ol>
<p class="mut">the "unbroken" badge means seal #0 is still intact: the NFT has never been sent or sold. the seal history on each NFT page shows how many seals have broken.</p>

</section>
<section id="d-moves"><h2><span class="mut">04</span>sending, selling, buying</h2>
<ul class="dots">
<li><strong>send:</strong> the recipient opens the NFT page and copies their <em>receive code</em> (their next seal for that NFT, public and safe to share). you paste their wallet address and that code. your browser signs with the current seal, then two wallet approvals post and apply it.</li>
<li><strong>list:</strong> set a price. this breaks the current seal and installs a fallback seal from your seed so you can still cancel.</li>
<li><strong>cancel:</strong> sends the NFT back to yourself with the fallback seal. nothing moves; the listing clears.</li>
<li><strong>buy:</strong> one wallet approval. the price splits into qumint's fee, the collection's royalty and the seller's share. your seed installs the next seal, so the seller's seals stop working.</li>
</ul>
<p class="mut">sealed NFTs trade only here. other marketplaces can't move them.</p>

</section>
<section id="d-create"><h2><span class="mut">05</span>for creators</h2>
<ol class="dots">
<li>on <a href="#/launch">launch</a>, set a name (24 characters max), price, supply, royalty (25% max) and how much of it goes to holders.</li>
<li>add your art. <strong>upload it here</strong>: pick one image (an edition) or your generator's folder (a generative collection). the site uploads it from your browser to arweave, or to ipfs with your own pinning key. or pick <strong>i already host it</strong> and paste a link.</li>
<li>pick how the art appears: <strong>right away</strong> or <strong>hidden until reveal</strong>.</li>
<li>optional: set when minting opens and a per-wallet limit (see <a href="#/docs" data-scroll="d-rules">mint rules</a>).</li>
<li>launch. you pay a little SOL for on-chain storage. you get each mint price minus the platform's fee, and your full royalty on every resale here (minus what you share with holders).</li>
</ol>
<p><strong>edition</strong>: every NFT shares one image. <strong>generative</strong>: every NFT has its own json. NFT #1 gets <code>1.json</code>, #2 gets <code>2.json</code>, in mint order. name, art link, supply and royalty can't be changed after launch${C.HAS_SET_PRICE ? '; the creator can lower the price while it is minting, never raise it' : ', and neither can the price'}. the start time, per-wallet limit and allowlist can. the royalty and holder share are locked for good, so holders know the terms can't change under them.</p>
<p><strong>art storage.</strong> uploads go to <a href="https://arweave.org" target="_blank" rel="noopener">arweave</a> through ar.io's turbo service, which keeps files for good. there's no qumint server in between. a throwaway upload key in your browser signs the files, so your wallet isn't asked once per file. files up to 100 KB each are free. ${C.IS_MAINNET ? 'larger files are paid in SOL from your wallet, in one transaction, before anything uploads.' : 'on testnet that free allowance is the limit (about 10 MB in total).'}</p>
<p><strong>ipfs instead.</strong> pick <strong>ipfs · your own pinning key</strong> and paste a key from your own <a href="https://pinata.cloud" target="_blank" rel="noopener">pinata</a>, <a href="https://filebase.com" target="_blank" rel="noopener">filebase</a> or <a href="https://lighthouse.storage" target="_blank" rel="noopener">lighthouse</a> account. the files are pinned to that account and your collection points at <code>ipfs://…</code> links. the key goes from your browser straight to that service, never to qumint, and is only saved if you tick <em>remember</em>. the catch: ipfs files stay online only while someone pins them. if you unpin them or your plan lapses, your NFTs lose their art. arweave is paid once and kept for good. the allowlist file always goes to arweave (it's small and free there).</p>

</section>
<section id="d-folder"><h2><span class="mut">06</span>generative folder format</h2>
<p>the same layout most generators export. supply can't be more than the number of numbered jsons.</p>
<p><strong>social links.</strong> add your X, discord, telegram and website in the first launch step. they are saved with your art on arweave (in <code>collection.json</code>, or the shared json for editions and hidden reveals) as <code>"qumint_links": { "x": "https://x.com/…", "discord": "https://discord.gg/…", "telegram": "https://t.me/…", "website": "https://…" }</code>, and shown on your mint page. like the art, they are set at launch. hosting the art yourself? put the same field in your json.</p>
<p>only have trait layers? the <a href="#/generate">generator</a> stacks them into unique NFTs in your browser: one folder per layer, set how rare each trait is, add rules and hand-made 1/1s, check every piece, then send the result straight to a new launch or download it as a zip. nothing is uploaded until you launch.</p>
<p><strong>rarity ranks.</strong> every generative collection gets a <code>rarity</code> page (from its collection page): each trait adds 1 ÷ (share of NFTs that have it) to a score, rank 1 is the rarest, and a missing trait counts as "none". it is computed in the browser from the collection's own jsons, with trait filters and sorting, and each NFT page shows its rank. hidden-reveal collections show ranks only after the reveal, so nobody can snipe a rare piece while minting.</p>
<pre class="code">your-folder/
  collection.json   name, description, image for the collection (optional)
  1.json            NFT #1
  2.json            NFT #2
  …
  1.png, 2.png …    the images</pre>
<pre class="code">{
  "name": "frost relics #1",
  "description": "…",
  "image": "1.png",
  "attributes": [ { "trait_type": "background", "value": "aurora" } ]
}</pre>
<p>when you upload here, <code>"image"</code> can be just the file name. the site uploads the images first, swaps each name for its arweave link, then uploads the jsons as one folder. jsons that already hold full links are left as they are. if you host the folder yourself, every link must be a full <code>https://</code>, <code>ipfs://</code> or <code>ar://</code> link.</p>

</section>
<section id="d-reveal"><h2><span class="mut">07</span>hidden reveal</h2>
<p>with "hidden until reveal", every NFT shows one placeholder while minting, so nobody can wait for a rare piece.</p>
<ol class="dots">
<li><strong>at launch</strong> you pick a placeholder image and your finished folder. the images go up to arweave. the jsons don't: your browser hashes <code>1.json</code>…<code>N.json</code> and locks that fingerprint (the <em>provenance hash</em>) on-chain, keeps the jsons, and downloads a backup file for you.</li>
<li><strong>to reveal</strong>, press "upload my art and reveal" on your collection page (or pick the backup file on another computer). the site checks every file against the hash, uploads the jsons, then reveals. revealing <strong>ends minting</strong>.</li>
<li>at the reveal, which file each NFT gets is shifted by the hash of a solana block produced a few slots <em>after</em> the creator reveals, which nobody can know in advance. anyone can finish that step a few seconds later. if nobody does within about 3 minutes, a fixed fallback is used, so waiting can't buy a better result. the most a creator could do is pick between those two outcomes. it is not a verifiable random function (vrf).</li>
<li>anyone can then press "reveal all NFTs" (or "reveal this NFT"), and anyone can press "verify provenance".</li>
</ol>
<p class="mut">the images are public on arweave from launch, but nothing links an image to an NFT number until the reveal. provenance hash = sha256 of the joined lowercase hex sha256 of each file, 1.json to N.json, in order.</p>

</section>
<section id="d-rules"><h2><span class="mut">08</span>mint rules (anti-bot)</h2>
<ul class="dots">
<li><strong>start time:</strong> a creator can set when minting opens. before then, the program refuses every mint. a start time in the future also pauses a launch that's already minting.</li>
<li><strong>per-wallet limit:</strong> a creator can cap how many NFTs one wallet may mint (0 = no limit). the program counts each wallet's mints in a tiny on-chain record, created on that wallet's first mint (a little rent, paid once).</li>
<li><strong>no minting through other programs:</strong> a mint has to be its own instruction in a wallet's transaction. the program refuses mints wrapped inside another program, a common trick for bundling or gaming mints.</li>
<li><strong>allowlist window:</strong> a creator can let a list of wallets mint before the public start, at a separate price. each wallet on the list gets its own number of mints, and those don't count toward the public per-wallet limit. the window closes when the public mint opens.</li>
<li>the program stores only a fingerprint of the list (a merkle root). the full list is published on arweave, so anyone can check who is on it, and a wallet proves its place when it mints. nobody can be added without the creator publishing a new list on-chain.</li>
<li>creators can change the start time, limit and allowlist any time before the launch sells out.</li>
</ul>
<p class="mut">honest limit: these slow bots down, but someone with many wallets can still mint more than their share. a holder-first window and a falling start price are planned after launch.</p>

</section>
<section id="d-fees"><h2><span class="mut">09</span>fees</h2>
<ul class="dots">
<li><strong>qumint fee:</strong> ${fee} of each mint and ${pl ? bpsPct(pl.saleFeeBps) : '1.5%'} of each resale. that's the only platform fee, the same for every collection.</li>
<li><strong>creator royalty:</strong> every resale also pays the collection's royalty, set by its creator (0 to 25%${pl && pl.minTradeFeeBps ? `, at least ${bpsPct(pl.minTradeFeeBps)}` : ''}). all of it goes to the creator: qumint takes no cut. because resales only happen on qumint, it's always paid.</li>
<li><strong>holder rewards:</strong> a creator can pass any part of their royalty to the holders of their collection. the royalty and holder share are set at launch and the program won't let anyone change them later. it builds up per NFT on-chain, and anyone can press "claim" on an NFT page: the SOL always goes to the NFT's current owner. when an NFT is sold or sent, its unclaimed rewards go to the old owner first.</li>
<li><strong>where platform income goes:</strong> 40% treasury, 30% Quantum Quackers holders, 20% buyback pot, 10% marketing. the program pays ${pl ? bpsPct(10000 - pl.treasuryShareBps) : '30%'} to Quackers holders ${pl ? `<a href="${C.explorerAddr(pl.buyback.toBase58())}"><code>${C.short(pl.buyback)}</code></a>` : ''} and ${pl ? bpsPct(pl.treasuryShareBps) : '70%'} to a split wallet ${pl ? `<a href="${C.explorerAddr(pl.treasury.toBase58())}"><code>${C.short(pl.treasury)}</code></a>` : ''}. it automatically sends 40 to the treasury, 20 to the buyback pot (held as SOL), 10 to marketing. the Quackers share collects in the pool from day one and is paid out, split evenly per duck, once the collection has sold out, so nobody gets a bigger slice by minting early.</li>
<li>solana network fees and a little rent for each NFT's seal record. no hidden fees.</li>
</ul>

</section>
<section id="d-control"><h2><span class="mut">10</span>who controls what</h2>
<p>no single person holds the keys. control sits with a 2-of-3 <a href="https://squads.so" target="_blank" rel="noopener">squads</a> multisig: any change needs two of three separate signers to approve it.</p>
<div class="card pad"><dl class="kv spec2">
<dt>network</dt><dd>solana ${C.NET}</dd>
<dt>program</dt><dd>${addr(C.PROGRAM_ID)}</dd>
<dt>upgrade authority</dt><dd>${upAuth === null ? 'none: the program can no longer be changed' : addr(upAuth)}</dd>
<dt>platform admin</dt><dd>${addr(pl && pl.admin)}</dd>
<dt>split wallet</dt><dd>${addr(pl && pl.treasury)}</dd>
<dt>Quackers rewards</dt><dd>${addr(pl && pl.buyback)}</dd>
${C.TOKEN_MINT ? `<dt>QUMINT token</dt><dd>${addr(C.TOKEN_MINT)}</dd>` : ''}
</dl></div>
<ul class="dots">
<li><strong>setup lock:</strong> only the program's deployer could set up the platform, so nobody could jump in first and set themselves as admin.</li>
<li><strong>the admin can</strong> change the mint fee (10% max), the resale fee (10% max), the treasury/rewards split and the two fee addresses. every change is a public on-chain event.</li>
<li><strong>the admin can't</strong> move anyone's NFT, touch holder rewards, or change a launch's price, supply, royalty or holder share. nobody can, not even the creator. only seals move NFTs.</li>
<li><strong>upgrades:</strong> the program can still be upgraded, by the same multisig, so bugs can be fixed. we plan to make it immutable after an audit. ${C.IS_MAINNET ? '' : 'on this test network the addresses above belong to the test deployment.'}</li>
</ul>
<p class="mut">the values above are read live from the chain when you open this page.</p>

</section>
<section id="d-limits"><h2><span class="mut">11</span>good to know</h2>
<ul class="dots">

<li><strong>unaudited.</strong> the program and the seal library haven't been audited. keep amounts small.</li>
<li><strong>lose your seed, lose your NFT.</strong> nobody can recover it: not us, not your wallet.</li>
<li><strong>clearing browser data</strong> removes the encrypted seed and the log that stops a seal from signing twice. keep your paper backup.</li>

<li><strong>art links are the creator's.</strong> if the creator's hosting disappears, the art does too. prefer collections on arweave or ipfs.</li>
</ul>

</section>
<section id="d-faq"><h2><span class="mut">12</span>faq</h2>
<details class="card pad"><summary>how are bots kept out?</summary><p class="mut">creators can set a start time and a per-wallet limit, and the program refuses mints that come through another program. hidden reveals stop sniping rare pieces, since nobody knows which art an NFT gets until after minting. none of this fully stops someone with many wallets.</p></details>
<details class="card pad"><summary>how do holder rewards work?</summary><p class="mut">if a creator shares part of their royalty, every resale adds SOL to a pool for that collection, split evenly per NFT. open your NFT's page and press claim. unclaimed rewards go to the owner at the time of each sale or transfer.</p></details>
<details class="card pad"><summary>why two wallet approvals to send or list?</summary><p class="mut">a seal signature is 849 bytes. with the rest of the transaction it fills one solana transaction, so the signed action is posted first and applied second.</p></details>
<details class="card pad"><summary>can i list on magic eden or tensor?</summary><p class="mut">no. the NFT is frozen and only this program can move it.</p></details>
<details class="card pad"><summary>what happens when solana goes post-quantum?</summary><p class="mut">the solana foundation targets post-quantum asset security on mainnet by mar 31, 2027. we plan to adopt solana's post-quantum wallet keys when they ship, so both the seal and the wallet are post-quantum.</p></details>
<details class="card pad"><summary>is this on mainnet?</summary><p class="mut">${C.IS_MAINNET ? 'yes, as an experiment. nothing has been audited yet, so keep amounts small.' : 'this is the devnet test site, with free test SOL.'}</p></details>
</section>
</div></div></div>`);
  docSpy();
  if (pendingScroll) { document.getElementById(pendingScroll)?.scrollIntoView(); pendingScroll = null; }
};

function docSpy() {
  const links = [...document.querySelectorAll('[data-toc]')];
  if (!links.length || !('IntersectionObserver' in window)) return;
  const on = (id) => links.forEach((l) => l.classList.toggle('on', l.dataset.toc === id));
  on(links[0].dataset.toc);
  const io = new IntersectionObserver((es) => { const v = es.filter((e) => e.isIntersecting).sort((x, y) => x.boundingClientRect.top - y.boundingClientRect.top)[0]; if (v) on(v.target.id); }, { rootMargin: '0px 0px -70% 0px' });
  document.querySelectorAll('.docs section').forEach((x) => io.observe(x));
}

// ----- seed backup -----
P.seed = async () => {
  const s = page;
  if (!s.step) s.step = V.hasVault() ? (V.isBackedUp() ? 'have' : 'resume') : 'intro';
  const prog = ['the rules', 'write it down', 'check it', 'lock it'];
  const at = { intro: 0, restore: 0, words: 1, quiz: 2, lock: 3, done: 3, have: 3, resume: 0 }[s.step];
  const steps = `<ol class="steps" aria-label="progress">${prog.map((l, i) => `<li class="${i < at ? 'did' : i === at ? 'now' : ''}">${l}</li>`).join('')}</ol>`;
  let body = '';
  if (s.step === 'intro') body = `
<h1 class="wm">lose the seed, lose the NFT<span class="g">_</span></h1>
<p>your seed is 24 words. every seal for every qumint NFT you own is made from it, right here in your browser. it never leaves this device.</p>
<div class="card pad"><strong>read this before you continue</strong><ul class="dots">
<li>there is no reset. qumint cannot recover a seed.</li>
<li>your wallet's recovery phrase does <strong>not</strong> cover your seals. this is a second, separate backup.</li>
<li>anyone who gets these words can move your sealed NFTs.</li></ul></div>
<div class="row"><button class="b1" data-act="newseed">make my seed</button><button class="b2" data-act="restore">restore a seed i already have</button></div>`;
  if (s.step === 'resume') body = `
<h1 class="wm">finish your backup</h1>
<p class="mut">this browser holds a seed that was never confirmed as backed up. unlock it to see the words, then check them.</p>
<form class="card unlock" data-form="resume"><label><span class="lab">seed password</span><input type="password" name="pw" required minlength="8"></label><button class="b1">unlock</button></form>
<button class="b2" data-act="forget">remove it and start over</button>`;
  if (s.step === 'restore') body = `
<h1 class="wm">restore your seed</h1>
<p class="mut">type your 24 words in order, separated by spaces. they stay in this browser.</p>
<form class="stack" data-form="restore">
<label><span class="lab">24 words</span><textarea name="words" rows="4" required autocomplete="off" spellcheck="false"></textarea></label>
<label><span class="lab">new password for this browser (8+ characters)</span><input type="password" name="pw" required minlength="8" autocomplete="new-password"></label>
<div class="row"><button class="b2" type="button" data-act="back-intro">back</button><button class="b1">restore</button></div></form>`;
  if (s.step === 'words') {
    const list = s.words.split(' ');
    body = `
<h1 class="wm">write these 24 words on paper</h1>
<p class="mut">in order. pen and paper beats a screenshot: screenshots get synced to clouds.</p>
<div class="card pad">
<ol class="words ${s.shown ? '' : 'blur'}">${list.map((w, i) => `<li><span class="mut">${i + 1}</span><span>${esc(w)}</span></li>`).join('')}</ol>
${s.shown ? '' : '<div class="row center"><span>make sure nobody can see your screen.</span><button class="b2" data-act="reveal">show my words</button></div>'}
${s.shown ? '<div class="row center"><button class="b2" data-act="copyseed">copy words</button><span class="mut sm">only paste into a password manager, never chat, notes or email. clipboard clears in 60s. paper is still the backup.</span></div>' : ''}
</div>
<div class="stack sm">
<label class="chk"><input type="checkbox" data-chk="1" ${s.c1 ? 'checked' : ''}><span>i wrote all 24 words on paper, in order.</span></label>
<label class="chk"><input type="checkbox" data-chk="2" ${s.c2 ? 'checked' : ''}><span>i understand nobody can recover this seed for me.</span></label>
<label class="chk"><input type="checkbox" data-chk="3" ${s.c3 ? 'checked' : ''}><span>i understand my wallet recovery phrase does not back up my seals.</span></label>
</div>
<div class="row">${s.shown && s.c1 && s.c2 && s.c3 ? '<button class="b1" data-act="toquiz">check my backup</button>' : '<button class="b1 off" disabled>show the words and tick all three</button>'}</div>`;
  }
  if (s.step === 'quiz') {
    const list = s.words.split(' ');
    body = `
<h1 class="wm">prove the paper works</h1>
<p class="mut">pick the right word for each position, reading from your paper.</p>
${s.quiz.map((q, qi) => `<fieldset class="card pad quiz"><legend class="lab">word #${q.n + 1}</legend>
<div class="row">${q.opts.map((o) => `<button class="b2 ${q.pick === o ? (o === list[q.n] ? 'right' : 'wrong') : ''}" data-act="pick" data-q="${qi}" data-w="${esc(o)}" aria-pressed="${q.pick === o}">${esc(o)}</button>`).join('')}</div>
</fieldset>`).join('')}
<div class="row"><button class="b2" data-act="towords">show the words again</button>
${s.quiz.every((q) => q.pick === list[q.n]) ? '<button class="b1" data-act="tolock">next</button>' : '<button class="b1 off" disabled>get all three right to continue</button>'}</div>`;
  }
  if (s.step === 'lock') body = `
<h1 class="wm">lock it in this browser</h1>
<p class="mut">pick a password. your seed is stored here only in encrypted form, and you'll type this password to unlock it when you sign. it is not a backup: your paper is.</p>
<form class="stack" data-form="lock">
<label><span class="lab">password (8+ characters)</span><input type="password" name="pw" required minlength="8" autocomplete="new-password"></label>
<label><span class="lab">same password again</span><input type="password" name="pw2" required minlength="8" autocomplete="new-password"></label>
<button class="b1">finish</button></form>`;
  if (s.step === 'done' || s.step === 'have') body = `
<section class="card pad stack">
<h1 class="wm">seed backed up<span class="g">_</span></h1>
<p>keep the paper somewhere safe and dry. you will need it to use qumint on a new browser or device.</p>
<p class="mut">&gt; this browser also keeps a record of every seal it has used (${V.spentCount()} so far), so a seal can never sign two different things.</p>
${sessionStorage.getItem('qumint.return') ? `<div class="row"><a class="b1" href="${esc(sessionStorage.getItem('qumint.return'))}">back to your gift</a></div>` : `<div class="row"><a class="b1" href="#/mint">go mint</a><a class="b2" href="#/market">browse the market</a></div>`}
</section>
<details class="card pad"><summary>use a different seed in this browser</summary>
<p class="mut">only if your current seed's NFTs are moved or you have its words on paper. this removes the encrypted copy from this browser.</p>
<button class="b2" data-act="forget">remove this browser's seed</button></details>`;
  render(`<div class="narrow stack">${steps}${body}</div>`);
};

function makeQuiz(words) {
  const list = words.split(' ');
  const idx = new Set(); while (idx.size < 3) idx.add(crypto.getRandomValues(new Uint32Array(1))[0] % 24);
  return [...idx].sort((a, b) => a - b).map((n) => {
    const opts = new Set([list[n]]);
    while (opts.size < 3) opts.add(list[crypto.getRandomValues(new Uint32Array(1))[0] % 24]);
    return { n, opts: [...opts].sort(() => crypto.getRandomValues(new Int8Array(1))[0]), pick: null };
  });
}

// ----- mint -----
P.mint = async (arg) => {
  render(`<div class="loading">loading launches from ${C.NET}…</div>`);
  const [launches, platform] = await Promise.all([snapshot().then((x) => x.launches), C.fetchPlatform()]);
  launches.sort((a, b) => (b.minted < b.maxSupply) - (a.minted < a.maxSupply) || b.minted - a.minted);
  if (!launches.length || !platform) { render(`<div class="narrow stack"><h1 class="wm">no launches yet</h1><p class="mut">open one on the <a href="#/launch">launchpad</a>.</p></div>`); return; }
  const L = (arg && launches.find((l) => l.collection.toBase58() === arg)) || launches[0];
  page.launch = L; page.platform = platform;
  const RV = await C.fetchReveal(L.address);
  page.reveal = RV;
  const w = Wl.current().account;
  page.myMints = w && L.maxPerWallet ? await C.fetchWalletMints(L.address, Wl.pubkey()).catch(() => null) : null;
  page.myFeeBps = w && QT.ON ? (await QT.waiverInfo(Wl.pubkey(), platform.feeBps)).feeBps : platform.feeBps;
  const ALC = await C.fetchAllowlist(L.address).catch(() => null);
  page.alPriceLamports = ALC && ALC.on ? ALC.priceLamports : null;
  const nowMs = Date.now();
  const alLive = !!(ALC && ALC.on && L.minted < L.maxSupply && L.startTs * 1000 > nowMs);
  const alOpen = alLive && ALC.startTs * 1000 <= nowMs;
  page.al = ALC; page.alMe = null; page.alUsed = 0; page.alErr = '';
  if (alLive && w) {
    try {
      const j = await fetch(gateway(ALC.listUri)).then((r) => { if (!r.ok) throw new Error('could not load the allowlist file'); return r.json(); });
      page.alMe = await AL.lookup(j, ALC.root, Wl.pubkey());
      if (page.alMe.n) page.alUsed = await C.fetchAlMints(L.address, Wl.pubkey()).catch(() => 0);
    } catch (e) { page.alErr = errText(e); }
  }
  const isCreator = !!(w && Wl.pubkey().equals(L.creator));
  const kind = RV ? (RV.revealed ? 'revealed generative collection' : 'hidden until reveal: every NFT shows the placeholder for now')
    : (L.uri.endsWith('/') ? 'generative: each NFT has its own art' : 'edition: every NFT shares this art');
  const provLine = RV ? `<p class="mut sm">provenance hash <code class="plainc">${hex(RV.provenance)}</code>${RV.revealed ? ` · starting offset ${RV.offset}` : ''}</p>` : '';
  let creatorPanel = '';
  if (RV && RV.armed) creatorPanel = `<div class="card pad stack sm"><span class="lab g">reveal: one step left</span>
    <p class="mut sm">the creator revealed. the shuffle is fixed by the hash of block ${RV.targetSlot}, which anyone can now lock in. it costs only a network fee.</p>
    <div class="row"><button class="b1 sm" data-act="finalizerev">finish the reveal</button></div></div>`;
  else if (RV && !RV.revealed && isCreator) creatorPanel = `<div class="card pad stack sm"><span class="lab g">creator: reveal</span>
    <p class="mut sm">revealing uploads your real jsons, checks them against your provenance hash, then points the collection at them. it <strong>ends minting</strong> at ${L.minted} NFTs, so reveal after you sell out or when you're done.</p>
    ${revStoreHtml(L)}
    <div class="row"><button class="b1 sm" data-act="revealup">upload my art and reveal</button><button class="b2 sm" data-act="revealbak">download backup file</button></div>
    <label class="stack sm"><span class="lab">on another computer? pick your backup file</span><input type="file" name="revfile" accept=".json,application/json"></label>
    <details><summary class="sm">or paste a folder link you host yourself</summary><div class="stack sm">
      <input id="revbase" placeholder="https://arweave.net/…/" autocomplete="off" spellcheck="false">
      <div class="row"><button class="b2 sm" data-act="reveal">check files and reveal</button></div></div></details></div>`;
  if (RV && RV.revealed) creatorPanel = `<div class="card pad stack sm"><span class="lab g">revealed</span>
    <p class="mut sm">anyone can point the NFTs at their real art, and anyone can check the art matches the hash locked in before minting.</p>
    <div class="row"><button class="b2 sm" data-act="revealall">reveal all NFTs</button><button class="b2 sm" data-act="verifyprov">verify provenance</button></div></div>`;
  if (isCreator && L.minted < L.maxSupply) creatorPanel += `<details class="card pad stack sm"><summary class="sm">creator: mint rules (${L.startTs * 1000 > Date.now() ? 'opens ' + new Date(L.startTs * 1000).toLocaleString() : 'open'} · ${L.maxPerWallet ? L.maxPerWallet + ' per wallet' : 'no wallet limit'})</summary>
    <p class="mut sm">a start time in the future pauses minting until then. clear it to open now.</p>
    <div class="row"><input id="mrstart" type="datetime-local" value="${localInput(L.startTs)}"><input id="mrper" inputmode="numeric" value="${L.maxPerWallet}" style="max-width:90px" aria-label="max per wallet"><span class="sm mut">per wallet</span><button class="b2 sm" data-act="setrules">save</button></div></details>`;
  if (isCreator && L.minted < L.maxSupply && C.HAS_SET_PRICE) creatorPanel += `<details class="card pad stack sm"><summary class="sm">creator: price (${C.sol(L.priceLamports)} SOL)</summary>
    <p class="mut sm">you can lower the public mint price while the collection is minting. the price can only go down: once lowered, it can't be raised back. a cut to under half the price, or to free, needs "lower" typed in the second box.</p>
    <div class="row"><input id="newprice" inputmode="decimal" placeholder="new price in SOL" style="max-width:140px"><input id="pricecf" placeholder='type "lower" for big cuts' autocomplete="off" style="max-width:170px"><button class="b2 sm" data-act="setprice">lower the price</button></div></details>`;
  if (isCreator && L.minted < L.maxSupply) creatorPanel += `<details class="card pad stack sm"><summary class="sm">creator: allowlist (${ALC && ALC.on ? (alLive ? (alOpen ? 'open now' : 'opens ' + new Date(ALC.startTs * 1000).toLocaleString()) : 'closed: public mint is open') : 'off'})</summary>
    <p class="mut sm">wallets on the list mint before the public start${L.startTs * 1000 > nowMs ? ` (${new Date(L.startTs * 1000).toLocaleString()})` : ''}, at the allowlist price. ${L.startTs * 1000 > nowMs ? '' : '<strong>set a public start time in the future first</strong>, or the window has no time to run. '}saving replaces the whole list and publishes it.</p>
    <textarea id="alnew" rows="5" spellcheck="false" placeholder="one wallet per line, optionally: wallet, 3"></textarea>
    <div class="row" style="flex-wrap:wrap"><label class="stack sm"><span class="lab">opens</span><input id="alstart2" type="datetime-local" value="${ALC && ALC.on ? localInput(ALC.startTs) : ''}"></label>
      <label class="stack sm"><span class="lab">price (SOL)</span><input id="alprice2" inputmode="decimal" value="${ALC && ALC.on ? C.sol(ALC.priceLamports) : C.sol(L.priceLamports)}" style="max-width:110px"></label>
      <label class="stack sm"><span class="lab">mints per wallet (no number)</span><input id="alper2" inputmode="numeric" value="1" style="max-width:90px"></label></div>
    <div class="row"><button class="b2 sm" data-act="setal">publish and save allowlist</button>${ALC && ALC.on ? '<button class="b2 sm" data-act="aloff">turn the allowlist off</button>' : ''}<span class="mut sm" id="alstatus"></span></div></details>`;
  const gate = seedGate();
  const soldOut = L.minted >= L.maxSupply;
  const notOpen = !soldOut && L.startTs * 1000 > Date.now();
  const atLimit = !soldOut && L.maxPerWallet > 0 && page.myMints != null && page.myMints >= L.maxPerWallet;
  const alMe = page.alMe, alLeft = alMe && alMe.n ? Math.max(0, alMe.n - page.alUsed) : 0;
  const alBtn = !alLive ? '' : !alOpen ? `<button class="b1 off" disabled>allowlist opens ${new Date(ALC.startTs * 1000).toLocaleString()}</button>`
    : !(w && V.isUnlocked()) ? '<button class="b1 off" disabled>finish steps 1 and 2 to check the allowlist</button>'
    : page.alErr ? `<button class="b1 off" disabled>allowlist unavailable</button>`
    : !alMe || !alMe.n ? '<button class="b1 off" disabled>this wallet is not on the allowlist</button>'
    : !alLeft ? `<button class="b1 off" disabled>allowlist mints used (${alMe.n} of ${alMe.n})</button>`
    : `${mintPicker(ALC.priceLamports, true)}<button class="b1" data-act="mintal">allowlist mint${mintLbl(true)} · ${C.sol(myCost(ALC.priceLamports))} SOL${mintEach(true)}</button>${vaultNote(ALC.priceLamports)}`;
  const alCard = !alLive ? '' : `<div class="card pad stack sm alcard"><div class="between"><span class="lab g">allowlist ${alOpen ? 'open now' : 'phase'}</span><span class="badge ${alOpen ? 'ok' : ''}">${alOpen ? 'live' : 'soon'}</span></div>
      <p class="sm">${alOpen ? 'listed wallets can mint now' : 'listed wallets mint first, from ' + new Date(ALC.startTs * 1000).toLocaleString()} until the public mint opens ${new Date(L.startTs * 1000).toLocaleString()}. allowlist price <strong>${C.sol(ALC.priceLamports)} SOL</strong>.</p>
      ${w ? `<p class="sm ${alMe && alMe.n ? 'g' : 'mut'}">${page.alErr ? '⚠ ' + esc(page.alErr) : !alMe ? 'unlock your seed to check this wallet.' : alMe.n ? `✓ this wallet is on the list: ${alMe.n} mint${alMe.n > 1 ? 's' : ''}, ${alLeft} left.` : `this wallet isn't on the list (${alMe.total.toLocaleString('en-US')} wallets are). it can mint when the public opens.`}</p>` : '<p class="mut sm">connect a wallet to check if it is on the list.</p>'}
      <p class="mut sm"><a href="${esc(gateway(ALC.listUri))}" target="_blank" rel="noopener">the public list</a> is checked against the root stored on-chain.</p></div>`;
  const rulesNote = [notOpen ? `${alLive ? 'public ' : ''}minting opens ${new Date(L.startTs * 1000).toLocaleString()}` : '', L.maxPerWallet ? `limit ${L.maxPerWallet} per wallet${page.myMints != null ? ` (you minted ${page.myMints})` : ''}` : ''].filter(Boolean).join(' · ');
  const others = launches.filter((l) => l !== L && l.minted < l.maxSupply).concat(launches.filter((l) => l !== L && l.minted >= l.maxSupply)).slice(0, 4);
  const id = L.collection.toBase58();
  const kindShort = RV ? (RV.revealed ? 'generative (revealed)' : 'generative, hidden until reveal') : (L.uri.endsWith('/') ? 'generative' : 'edition');
  render(`
<div class="crumb"><a href="#/explore">explore</a><span>/</span>${esc(L.name)}</div>
<div class="split">
  <div class="stack mintl">
  <div class="artbox big"${page.minted ? '' : ' data-cover'} data-meta="${esc(page.minted ? assetUri(L.uri, page.mintedNum) : collectionUri(L.uri))}">${nftArt(L.collection.toBase58())}</div>
  <div class="card pad"><span class="lab">locked at launch</span>
    <ul class="checks" style="margin-top:14px">
      <li><span class="mut">${C.HAS_SET_PRICE ? 'name, art link, supply, royalty and holder share can\'t be changed by anyone. the price can never go up.' : 'name, art link, price, supply, royalty and holder share can\'t be changed by anyone.'}</span></li>
      <li><span class="mut">every NFT is minted frozen and guarded by seal #0 from the minter's own seed.</span></li>
      ${RV ? '<li><span class="mut">the art order is locked by the provenance hash above, before the first mint.</span></li>' : ''}
      <li><span class="mut">resales happen only on the qumint market, so the royalty is always paid.</span></li>
    </ul></div>
  </div>
  <div class="stack">
    <span class="lab g">live on ${C.NET}</span>
    <h1 class="wm">${esc(L.name)}</h1>
    <p class="mut" id="ldesc">every piece is minted frozen and sealed. it starts out unbroken.</p>
    <div id="lslinks"></div>
    <p class="mut sm">by ${esc(C.short(L.creator))}${isCreator ? ' (you)' : ''} · ${kind}</p>
    ${provLine}
    <dl class="stats">
      <div class="card"><dt class="lab">price</dt><dd>${C.sol(L.priceLamports)} SOL</dd></div>
      <div class="card"><dt class="lab">minted</dt><dd>${L.minted} / ${L.maxSupply}</dd></div>
      <div class="card"><dt class="lab">royalty</dt><dd>${bpsPct(L.royaltyBps)}</dd></div>
      <div class="card"><dt class="lab">to holders</dt><dd>${bpsPct(L.holderShareBps)} <span class="mut sm">of creator part</span></dd></div>
    </dl>
    <div class="stack sm"><div class="bar lg"><i style="width:${Math.min(100, Math.round(L.minted * 100 / Math.max(1, L.maxSupply)))}%"></i></div>
    <div class="between sm"><span class="mut">${Math.min(100, Math.round(L.minted * 100 / Math.max(1, L.maxSupply)))}% minted</span><span class="mut">${Math.max(0, L.maxSupply - L.minted)} left</span></div></div>
    ${page.minted ? `<div class="card pad stack"><div class="between"><h2>sealed.</h2>${badge(0)}</div>
      <div class="sealrow">${sealSigil(hex(page.mintedSeal), true)}<div><div>seal #0 installed</div><div class="mut sm">this picture is the fingerprint of your seal. it changes every time a seal breaks.</div></div></div>
      ${page.mintedAll && page.mintedAll.length > 1 ? `<div class="stack sm"><span class="lab">you minted ${page.mintedAll.length}</span><div class="row" style="flex-wrap:wrap">${page.mintedAll.map((a, i) => `<a class="chip" href="#/nft/${a}">NFT ${i + 1} →</a>`).join('')}</div></div>` : ''}
      ${page.mintedNote ? `<p class="sm" style="color:#E0B48F">⚠ ${esc(page.mintedNote)}</p>` : ''}
      <div class="row"><a class="b1" href="#/nft/${page.minted}">view my NFT</a><button class="b2" data-act="again">mint more</button></div></div>` : `
    <ol class="flow">
      <li class="card"><span class="mark ${w ? 'ok' : ''}">${w ? '✓' : '1'}</span><div><div>connect a solana wallet</div><div class="mut sm">pays for the mint. it will not be able to move the NFT.</div></div>
        ${w ? '' : '<button class="b2" data-act="wallet">connect</button>'}</li>
      <li class="card"><span class="mark ${V.isUnlocked() ? 'ok' : ''}">${V.isUnlocked() ? '✓' : '2'}</span><div><div>back up and unlock your seed</div><div class="mut sm">one seed makes every seal you will ever use. lose it and the NFT is stuck forever.</div></div></li>
      <li class="card"><span class="mark">3</span><div><div>mint sealed</div><div class="mut sm">your browser derives seal #0 for this NFT. only its public half goes on-chain.</div></div></li>
    </ol>
    ${gate}
    ${rulesNote ? `<p class="sm">&gt; ${rulesNote}</p>` : ''}
    ${alCard}
    ${alBtn ? alBtn : soldOut ? `<button class="b1 off" disabled>${RV && RV.revealed ? 'minting ended at the reveal' : 'sold out'}</button>` : notOpen ? '<button class="b1 off" disabled>not open yet</button>' : atLimit ? '<button class="b1 off" disabled>wallet limit reached</button>' : (w && V.isUnlocked() ? `${mintPicker(L.priceLamports, false)}<button class="b1" data-act="mint">mint ${mintN(false) > 1 ? mintN(false) + ' sealed NFTs' : 'sealed NFT'} · ${C.sol(myCost(L.priceLamports))} SOL${mintEach(false)}</button>${vaultNote(L.priceLamports)}` : '<button class="b1 off" disabled>finish steps 1 and 2 to mint</button>')}
    <p class="mut sm" id="status">&gt; you pay the price plus solana network fees.</p>`}
    ${creatorPanel}
  </div>
</div>
<section class="gapt">
  <div><div class="lab2"><span>launch record · on-chain now</span><span class="g">${L.minted}/${L.maxSupply}</span></div>
    ${dgrid([['type', kindShort, '', 2], ['minted', `${L.minted} / ${L.maxSupply}`], ['price', `${C.sol(L.priceLamports)} SOL`],
      ['price (lamports)', String(L.priceLamports)], ['royalty', L.royaltyBps + ' bps'], ['holder share', L.holderShareBps + ' bps of royalty'], ['holder rewards so far', `${C.sol(L.rewardPerNft / C.REWARD_SCALE)} SOL per NFT`], ['qumint fee', platform.feeBps + ' bps mint · ' + platform.saleFeeBps + ' bps resale'], ['standard', 'mpl core · frozen'],
      ['launch account', xa(L.address)], ['collection', xa(L.collection)], ['creator', xa(L.creator) + (isCreator ? ' (you)' : '')], ['program', xa(C.PROGRAM_ID)],
      RV ? ['provenance · sha-256', hex(RV.provenance), 'v', 4] : null,
      RV ? ['reveal', RV.revealed ? `revealed · offset ${RV.offset} of ${RV.files}` : 'not yet', RV.revealed ? 'ok' : 'dim', 2] : null,
      ALC && ALC.on ? ['allowlist', `${alLive ? (alOpen ? 'open' : 'opens ' + new Date(ALC.startTs * 1000).toLocaleString()) : 'closed'} · ${C.sol(ALC.priceLamports)} SOL`, alLive ? 'ok' : 'dim', 2] : null,
      ALC && ALC.on ? ['allowlist root · sha-256', hex(ALC.root), 'v', 2] : null,
      ['art link', `<a href="${esc(gateway(collectionUri(L.uri)))}">${esc(L.uri.length > 60 ? L.uri.slice(0, 58) + '…' : L.uri)}</a>`, '', RV ? 2 : 4]])}</div>
</section>
${WHY.strip('collector', whyFlags(), L.royaltyBps > 0 && L.holderShareBps > 0 ? +(L.holderShareBps / 100).toFixed(2) : 0)}
<section class="stack gapt">
  <div class="sechead"><div><h2 class="wm">minted so far</h2><p class="mut">${L.minted} of ${L.maxSupply}, each one frozen and sealed.</p></div>${L.uri.endsWith('/') && !(RV && !RV.revealed) ? `<a class="b2 sm" href="#/rarity/${id}">rarity ranks &amp; traits →</a>` : RV && !RV.revealed ? '<span class="mut sm">rarity ranks show after the reveal</span>' : ''}</div>
  <div id="mintedgrid">${L.minted ? skelCards(Math.min(4, L.minted)) : '<div class="card note">nothing minted yet. be the first.</div>'}</div>
</section>
${others.length ? `<section class="stack gapt"><div class="sechead"><h2 class="wm">more launches</h2><a class="b2 sm" href="#/explore">see all</a></div>
  <div class="grid four">${others.map((l) => { l.reveal = l.reveal ?? null; return launchCard(l); }).join('')}</div></section>` : ''}`);
  if (L.minted) C.fetchSealsOf(L.collection).then(async (ss) => {
    const g = $('#mintedgrid'); if (!g) return;
    if (!ss.length) { g.innerHTML = '<div class="card note">nothing minted yet. be the first.</div>'; return; }
    await pager(g, ss, async (s) => cards(s, await C.fetchAssets(s.map((x) => x.asset))), 'four');
  }).catch(() => { const g = $('#mintedgrid'); if (g) g.innerHTML = '<div class="card note">couldn\'t load the minted NFTs right now.</div>'; });
  resolve(collectionUri(L.uri)).then((m) => { const d = $('#ldesc'); if (d && m.description) d.textContent = m.description; const sl = $('#lslinks'); if (sl && m.links) sl.innerHTML = LK.linksHtml(m.links, esc); });
};

async function provFromLink(base, n, say) {
  const root = gateway(base);
  let done = 0;
  const cache = new Map();
  const getOne = async (k) => {
    const r = await fetch(`${root}${k}.json`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (!r.ok) return null;
    done++; if (say && done % 10 === 0) say(`checked ${done} / ${n} files…`);
    return new Uint8Array(await r.arrayBuffer());
  };
  // fetch 8 at a time, hash in order
  for (let k = 1; k <= n; k += 8) {
    const ks = []; for (let j = k; j < Math.min(k + 8, n + 1); j++) ks.push(j);
    const got = await Promise.all(ks.map(getOne));
    ks.forEach((j, i) => cache.set(j, got[i]));
  }
  return provenance(async (k) => cache.get(k), n);
}
async function revealFiles() {
  const L = page.launch;
  const got = page.revFile || await idbGet(L.collection.toBase58());
  if (!got) throw new Error('no saved reveal files in this browser. pick your backup file.');
  return got;
}
// where the revealed jsons go. defaults to ipfs when the placeholder is on ipfs.
function revStoreHtml(L) {
  const sv = savedIpfs();
  const def = L.uri.startsWith('ipfs://') ? (sv ? sv.p : 'pinata') : 'ar';
  const opts = [['ar', 'arweave · permanent'], ...Object.entries(IPFS.PROVIDERS).map(([k, p]) => [k, 'ipfs · ' + p.label])];
  return `<div class="stack sm"><span class="lab">store the revealed files on</span>
    <div class="row" style="flex-wrap:wrap;gap:12px">${opts.map(([k, t]) => `<label class="row sm" style="gap:6px"><input type="radio" name="revstor" value="${k}"${k === def ? ' checked' : ''}>${esc(t)}</label>`).join('')}</div>
    <input id="revkey" type="password" placeholder="your pinning key (only for ipfs)" autocomplete="off" spellcheck="false" value="${esc(sv && def !== 'ar' ? sv.key : '')}">
    <span class="mut sm">ipfs files stay online only while your pinning account keeps them. the key goes only to that service.</span></div>`;
}
async function useRevealStore(say) {
  const pick = document.querySelector('input[name=revstor]:checked')?.value || 'ar';
  if (pick === 'ar') { STORE = { kind: 'ar' }; return; }
  const p = IPFS.PROVIDERS[pick], key = ($('#revkey')?.value || '').trim();
  say(`checking your ${p.label} key…`);
  await IPFS.checkKey(p, key);
  STORE = { kind: 'ipfs', p, key, label: (page.launch?.name || 'qumint') + '-reveal' };
}
async function doRevealUp() {
  const L = page.launch, RV = page.reveal;
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    await useRevealStore(say);
    const { files } = await revealFiles();
    say('checking your files against the provenance hash…');
    const p = await provenance(async (k) => files.get(`${k}.json`) || null, RV.files);
    if (hex(p) !== hex(RV.provenance)) throw new Error('these files do not match the provenance hash you locked in. nothing was uploaded.');
    const base = await uploadJsons(files, say);
    await doReveal(base);
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
async function doRevealBak() {
  try { const { name, files } = await revealFiles(); revealBackup(page.launch.collection.toBase58(), name, files); }
  catch (e) { toast(errText(e), 'err'); }
}
async function onRevFile(input) {
  try {
    const j = JSON.parse(await input.files[0].text());
    if (j.qumint !== 'reveal-files' || !j.files) throw new Error('that is not a qumint reveal backup file');
    if (j.collection !== page.launch.collection.toBase58()) throw new Error('that backup is for a different collection');
    const te = new TextEncoder();
    page.revFile = { name: j.name, files: new Map(Object.entries(j.files).map(([k, v]) => [k, te.encode(v)])) };
    toast('backup loaded. press "upload my art and reveal".');
  } catch (e) { toast(errText(e), 'err'); }
}
async function doReveal(baseArg) {
  const L = page.launch, RV = page.reveal;
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const base = typeof baseArg === 'string' ? baseArg : $('#revbase').value.trim();
    if (!/^(https:\/\/|ipfs:\/\/|ar:\/\/).*\/$/.test(base)) throw new Error('the folder link must start with https://, ipfs:// or ar:// and end with /');
    if (new TextEncoder().encode(base).length > 184) throw new Error('the folder link is too long');
    say('checking your files against the provenance hash…');
    const p = await provFromLink(base, RV.files, say);
    if (hex(p) !== hex(RV.provenance)) throw new Error('these files do not match the provenance hash you locked in. nothing was sent.');
    if (L.minted < L.maxSupply && page.revOk !== base) {
      page.revOk = base;
      const m = `files match. revealing ends the mint for good at ${L.minted} of ${L.maxSupply}: the other ${L.maxSupply - L.minted} can never be minted. press "check files and reveal" again to go ahead.`;
      say(m); toast(m); return;
    }
    say('files match. revealing…');
    await Wl.send([C.ixReveal(Wl.pubkey(), L, base)], [], say);
    await finalizeReveal(L, say);
    toast('revealed. now press "reveal all NFTs".'); rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
// Step 2: wait until the target block exists, then lock in the shuffle (anyone can).
async function finalizeReveal(L, say) {
  let rv = await C.fetchReveal(L.address);
  if (!rv || rv.revealed) return;
  if (!rv.armed) throw new Error('the creator has not revealed yet');
  for (let i = 0; i < 60; i++) {
    const slot = BigInt(await C.conn.getSlot('confirmed'));
    if (slot > rv.targetSlot + 1n) break;
    say(`waiting for block ${rv.targetSlot} (now ${slot})…`);
    await new Promise((r) => setTimeout(r, 800));
  }
  say('locking in the shuffle…');
  // If the target block was skipped, the program waits for the next real block ("too early"): try again shortly.
  for (let i = 0; ; i++) {
    try { await Wl.send([C.ixFinalizeReveal(Wl.pubkey(), L.address)], [], say); break; }
    catch (e) {
      if (i >= 4 || !/too early|0x177e|TooEarly/i.test(String(e && e.message || e) + ' ' + errText(e))) throw e;
      say('the shuffle block is not there yet. trying again…');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
async function doFinalizeReveal() {
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    if (!Wl.pubkey()) throw new Error('connect a wallet first. it costs only a network fee.');
    await finalizeReveal(page.launch, say);
    toast('reveal finished. now press "reveal all NFTs".'); rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
async function doRevealAll(single) {
  const L = page.launch || page.launchAcc;
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    if (!Wl.pubkey()) throw new Error('connect a wallet first. revealing costs only network fees.');
    await finalizeReveal(L.address ? L : await C.fetchLaunch(L.collection), say);
    const fresh = await C.fetchLaunch(L.collection);
    let seals = single ? [single] : await C.fetchSealsOf(L.collection);
    const assets = await C.fetchAssets(seals.map((x) => x.asset));
    seals = seals.filter((x) => { const a = assets.get(x.asset.toBase58()); return a && !a.uri.startsWith(fresh.uri); });
    if (!seals.length) { say('every NFT is already revealed.'); return; }
    for (let i = 0; i < seals.length; i += 4) {
      say(`revealing ${Math.min(i + 4, seals.length)} / ${seals.length}…`);
      await Wl.send(seals.slice(i, i + 4).map((x) => C.ixRevealAsset(Wl.pubkey(), fresh, x)), [], () => {});
    }
    toast('revealed.'); rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
async function doVerifyProv() {
  const L = page.launch, RV = page.reveal;
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    say('fetching every file and hashing it…');
    const p = await provFromLink(L.uri, RV.files, say);
    say(hex(p) === hex(RV.provenance) ? 'provenance verified: the revealed art matches the hash locked in before minting.' : 'MISMATCH: the files at the revealed link do not match the provenance hash.');
  } catch (e) { say(errText(e)); }
}
async function doMint() {
  const L = page.launch, platform = page.platform;
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const al = page.mintAl && page.alMe && page.alMe.n ? page.alMe : null;
    const n = mintN(!!al);
    const wi = await QT.waiverInfo(Wl.pubkey(), platform.feeBps);
    const wx = wi.accounts;
    { // each mint pays the creator and the platform fee wallets; an empty one would fail the mint
      const price = BigInt(al && page.alPriceLamports != null ? page.alPriceLamports : L.priceLamports);
      const base = price * BigInt(platform.feeBps) / 10000n; // the creator always gets price - the normal fee
      const fee = price * BigInt(wi.feeBps) / 10000n, dev = fee * BigInt(platform.treasuryShareBps) / 10000n;
      const bad = await C.emptyPayeeProblem([[L.creator, Number(price - base), 'creator'], [platform.buyback, Number(fee - dev), 'rewards pool'], [platform.treasury, Number(dev), 'platform fee']]);
      if (bad) throw new Error(bad);
    }
    say('building the mint' + (n > 1 ? `s (${n})` : '') + '…');
    const items = [];
    for (let i = 0; i < n; i++) {
      const asset = Keypair.generate();
      const s0 = await V.sealKey(asset.publicKey, 0);
      let mix = al ? C.ixMintAllowlist(Wl.pubkey(), L, asset.publicKey, platform, s0, al.n, al.proof) : C.ixMintSealed(Wl.pubkey(), L, asset.publicKey, platform, s0);
      // A vault of this wallet lowers the platform fee: pass it along if it still fits in the transaction.
      if (wx.length && Wl.fits([QT.withAccounts(new C.TransactionInstruction({ ...mix, keys: [...mix.keys] }), wx)], 2)) mix = QT.withAccounts(mix, wx);
      items.push({ ixs: [mix], signers: [asset], asset: asset.publicKey.toBase58(), s0 });
    }
    const res = n === 1 ? [{ sig: await Wl.send(items[0].ixs, items[0].signers, say) }] : await Wl.sendMany(items, say);
    const ok = items.filter((_, i) => res[i].sig);
    const fail = res.find((r) => r.err);
    snap = null;
    if (!ok.length) throw fail ? fail.err : new Error('nothing was minted.');
    page.minted = ok[ok.length - 1].asset; page.mintedSeal = ok[ok.length - 1].s0; page.mintedNum = L.minted + ok.length;
    page.mintedAll = ok.map((x) => x.asset);
    page.mintedNote = ok.length < n ? `${ok.length} of ${n} minted. the rest did not go through${fail ? ': ' + errText(fail.err).replace(/\.$/, '') : ''}.` : '';
    toast(ok.length === 1 ? 'minted. tx ' + res[0].sig.slice(0, 8) + '…' : `minted ${ok.length}${ok.length < n ? ' of ' + n : ''}.`, ok.length < n ? 'err' : undefined);
    rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
// how many this wallet may mint in one go right now
const MINT_CHOICES = [1, 2, 3, 5, 10]; const MINT_TX_MAX = 10; // most NFTs per click (one wallet approval)
function mintMax(al = page.mintAl) {
  const L = page.launch; if (!L) return 1;
  let m = Math.min(MINT_TX_MAX, Math.max(0, L.maxSupply - L.minted));
  if (al && page.alMe && page.alMe.n) m = Math.min(m, Math.max(0, page.alMe.n - (page.alUsed || 0)));
  else if (L.maxPerWallet > 0 && page.myMints != null) m = Math.min(m, Math.max(0, L.maxPerWallet - page.myMints));
  else if (L.maxPerWallet > 0) m = Math.min(m, L.maxPerWallet);
  return Math.max(1, m);
}
const mintN = (al) => Math.min(page.mintN || 1, mintMax(al));
const mintLbl = (al) => (mintN(al) > 1 ? ' ×' + mintN(al) : '');
const mintEach = (al) => (mintN(al) > 1 ? ' each' : '');
// what this wallet pays per mint: a matured vault of its own lowers the platform fee (the discount is the minter's)
const myCost = (priceLamports) => (page.platform && page.myFeeBps != null && page.myFeeBps < page.platform.feeBps ? QT.mintCost(priceLamports, page.platform.feeBps, page.myFeeBps) : BigInt(priceLamports));
const vaultNote = (priceLamports) => (myCost(priceLamports) < BigInt(priceLamports) ? `<p class="sm g">your seal vault lowers the ${bpsPct(page.platform.feeBps)} platform fee to ${bpsPct(page.myFeeBps)}: you pay ${C.sol(myCost(priceLamports))} SOL per mint instead of ${C.sol(priceLamports)}. the creator gets the same.</p>` : '');
function mintPicker(priceLamports, al) {
  const max = mintMax(al);
  const opts = MINT_CHOICES.filter((x) => x <= max); if (!opts.includes(max)) opts.push(max);
  opts.sort((a, b) => a - b);
  const n = Math.min(page.mintN || 1, max);
  if (opts.length < 2) return '';
  return `<div class="row mintn" role="group" aria-label="how many to mint"><span class="lab">how many</span>${opts.map((x) => `<button type="button" class="chip${x === n ? ' on' : ''}" data-act="mintn" data-n="${x}">${x}</button>`).join('')}
    <span class="mut sm">${n > 1 ? `${C.sol(myCost(priceLamports) * BigInt(n))} SOL total · one wallet approval` : ''}</span></div>`;
}

// ----- launchpad -----
P.launch = async () => {
  const w = Wl.current().account;
  if (!C.canLaunch(w)) { // config.launchers set: launching is closed to other wallets for now
    render(`<div class="narrow stack"><section class="card pad stack"><h1 class="wm">launching opens soon<span class="g">_</span></h1><p class="mut">creating collections isn't open to everyone yet. follow <a href="https://x.com/qumintdotfun" target="_blank" rel="noopener">@qumintdotfun</a> to hear when it opens.</p><div class="row"><a class="b1" href="#/mint">browse mints</a>${w ? '' : '<button class="b2" data-act="wallet">connect wallet</button>'}</div></section></div>`);
    return;
  }
  const plat = await C.fetchPlatform().catch(() => null);
  const ctx = {
    isMainnet: C.IS_MAINNET, net: C.NET, wallet: !!w, platformFeeBps: plat ? plat.feeBps : null,
    salePct: plat ? plat.saleFeeBps / 100 : 1.5, minTradePct: plat ? plat.minTradeFeeBps / 100 : 0, treasuryPct: plat ? plat.treasuryShareBps / 100 : 70,
  };
  // keep what the creator already filled in (and picked files) when the wallet connects or changes
  const old = $('form[data-form=launch]');
  render(`<a class="card pad gencall" href="#/generate"><span class="lab g">no art tools?</span> <strong>generate your collection here →</strong> <span class="mut sm">stack trait layers into a full set in your browser, then launch it.</span></a>` + LD.html(ctx) + WHY.strip('creator', whyFlags()));
  const f = $('form[data-form=launch]');
  const lockIfNoPlatform = (form) => { // platform not set up on this network: the program would refuse a launch anyway
    if (plat) return;
    if (!$('#lxnoplat')) form.insertAdjacentHTML('beforebegin', `<div id="lxnoplat" class="card pad" style="border-color:#E0B48F"><strong>launching isn't open yet.</strong> <span class="mut">the platform hasn't been set up on ${C.NET} yet, so the fee numbers below are placeholders and the launch button is off.</span></div>`);
    form.querySelectorAll('[data-o=launchbtn]').forEach((b) => { b.disabled = true; b.classList.add('off'); });
  };
  if (old) { const nb = [...f.querySelectorAll('[data-wb]')]; f.replaceWith(old); old.querySelectorAll('[data-wb]').forEach((el, i) => el.replaceWith(nb[i])); page.lxRefresh?.(); lockIfNoPlatform(old); return; }
  lockIfNoPlatform(f);
  f.addEventListener('lx-type', () => syncLaunch(f));
  page.upPicked = false;
  fillIpfsFields(f);
  syncLaunch(f);
  page.lxRefresh = LD.attach(f, ctx, { getScan: () => page.scan });
  // arriving from the generator: pick its folder for the creator
  const ho = GX.takeHandoff();
  if (ho) {
    try {
      const dt = new DataTransfer(); ho.files.forEach((x) => dt.items.add(x));
      f.upfolder.files = dt.files;
      if (!f.name.value && new TextEncoder().encode(ho.name).length <= 24) f.name.value = ho.name;
      if (!f.desc.value && ho.desc) f.desc.value = ho.desc;
      f.upfolder.dispatchEvent(new Event('change', { bubbles: true }));
      LD.go(f, 'art');
      toast(`${ho.count} generated NFTs picked as your folder.`);
    } catch { toast('this browser could not pass the files over. download the zip on the generate page and pick the folder here.', 'err'); }
  }
};
// rarity ranks for one collection
P.rarity = async (arg) => {
  render(`<div class="loading">loading launches from ${C.NET}…</div>`);
  const launches = (await snapshot()).launches;
  const L = launches.find((l) => l.collection.toBase58() === arg);
  if (!L) { render(`<div class="narrow stack"><h1 class="wm">collection not found</h1><p class="mut"><a href="#/explore">see every launch</a></p></div>`); return; }
  const RV = await C.fetchReveal(L.address);
  render(RX.shell(L, RV));
  RX.run(L, RV, {
    art: (seed) => nftArt(seed),
    minted: async () => {
      const ss = await C.fetchSealsOf(L.collection); const as = await C.fetchAssets(ss.map((x) => x.asset));
      const m = new Map();
      for (const s of ss) { const f = fileFromUri(L.uri, as.get(s.asset.toBase58())?.uri); if (f) m.set(f, s.asset.toBase58()); }
      return m;
    },
  });
};
P.generate = async () => {
  render(GX.html());
  GX.attach($('form[data-form=gen]'));
};
async function doPreview() {
  const f = $('form[data-form=launch]'); const base = f.uri.value.trim();
  const box = $('#preview'), note = $('#pvnote');
  if (!base) { note.textContent = 'paste a link first.'; return; }
  note.textContent = 'loading…'; box.innerHTML = '';
  const folder = base.endsWith('/');
  const links = folder ? [['collection', collectionUri(base)], ['#1', assetUri(base, 1)], ['#2', assetUri(base, 2)], ['#3', assetUri(base, 3)]] : [['every NFT', base]];
  const got = await Promise.all(links.map(([, u]) => resolve(u)));
  box.innerHTML = got.map((m, i) => `<figure class="pv"><div class="artbox">${m.image ? `<img class="nftimg" src="${esc(m.image)}" alt="" referrerpolicy="no-referrer">` : '<div class="pvmiss">no image found</div>'}</div><figcaption class="sm"><span class="lab">${links[i][0]}</span> ${esc(m.name || '')}</figcaption></figure>`).join('');
  const ok = got.filter((m) => m.image).length;
  note.textContent = ok === got.length ? (folder ? 'looks good: generative collection.' : 'looks good: edition.') : `${got.length - ok} of ${got.length} links had no image. check the link before launching.`;
}
// sha256 over the hex sha256 of 1.json..N.json, in order. Same rule the site uses to verify after the reveal.
async function provenance(getBytes, n) {
  const parts = [];
  for (let k = 1; k <= n; k++) {
    const b = await getBytes(k);
    if (!b) throw new Error(`file ${k}.json is missing`);
    parts.push(hex(new Uint8Array(await crypto.subtle.digest('SHA-256', b))));
  }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join(''))));
}
async function provenanceFromFiles(files, n) {
  const byName = new Map([...(files || [])].map((x) => [x.name, x]));
  if (!byName.size) throw new Error('pick your art folder first');
  return provenance(async (k) => { const x = byName.get(`${k}.json`); return x ? new Uint8Array(await x.arrayBuffer()) : null; }, n);
}
async function doLaunch(f) {
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  const btns = [...f.querySelectorAll('button[data-o=launchbtn]')]; btns.forEach((b) => { b.disabled = true; });
  try {
    if (!Wl.pubkey()) throw new Error('connect a wallet first');
    const name = f.name.value.trim();
    if (!name || new TextEncoder().encode(name).length > 24) throw new Error('name must be 1 to 24 characters');
    const priceLamports = C.toLamports(f.price.value);
    const maxSupply = Number(f.supply.value);
    if (!Number.isInteger(maxSupply) || maxSupply < 1 || maxSupply > 1_000_000) throw new Error('supply must be a whole number from 1 to 1,000,000');
    const royaltyBps = Math.round(Number(f.royalty.value) * 100);
    if (!(royaltyBps >= 0 && royaltyBps <= 2500)) throw new Error('royalty must be 0 to 25%');
    const plat = await C.fetchPlatform();
    if (!plat) throw new Error(`launching isn't open yet: the platform hasn't been set up on ${C.NET}`);
    if (plat && royaltyBps < plat.minTradeFeeBps) throw new Error(`royalty must be at least ${bpsPct(plat.minTradeFeeBps)}`);
    const holderShareBps = Math.round(Number(f.hshare.value) * 100);
    if (!(holderShareBps >= 0 && holderShareBps <= 10000)) throw new Error('holder share must be 0 to 100%');
    const rules = readMintRules(f.startat.value, f.perwallet.value);
    let alist = null;
    if (f.al && f.al.checked) {
      const per = Number(f.alper.value || 1);
      const p = AL.parse(f.allist.value, per);
      if (!p.entries.length || p.bad.length) throw new Error('fix the allowlist first (mint rules step)');
      if (!rules.startTs) throw new Error('the allowlist needs a public start time (mint rules step)');
      const alStart = f.alstart.value ? Math.floor(new Date(f.alstart.value).getTime() / 1000) : 0;
      if (alStart && alStart >= rules.startTs) throw new Error('the allowlist has to open before the public start');
      const alPrice = f.alprice.value.trim() === '' ? priceLamports : C.toLamports(f.alprice.value.trim());
      alist = { entries: p.entries, startTs: alStart, price: alPrice };
    }
    const lk = LK.readLinks((k) => f.elements['s_' + k]?.value);
    if (lk.bad.length) throw new Error('check your ' + lk.bad.join(', ') + ' link (collection step)');
    const links = lk.links;
    const hidden = f.mode.value === 'hidden', up = f.src.value === 'up';
    const description = f.desc.value.trim();
    STORE = { kind: 'ar' };
    if (up) await useStoreFrom(f, name, say);
    const collection = Keypair.generate();
    const needScan = () => {
      const scan = page.scan;
      if (!scan) throw new Error('pick your generated folder first');
      if (scan.errors.length) throw new Error(scan.errors.join('. '));
      if (maxSupply > scan.count) throw new Error(`supply can't be more than the ${scan.count} NFTs in your folder`);
      return scan;
    };
    let uri, prov = null;
    if (up && hidden) {
      const scan = needScan();
      const ph = f.upph.files[0]; if (!ph) throw new Error('pick a placeholder image');
      say('uploading your images…');
      const files = await uploadMedia(scan, name, description, say);
      const cover = await uploadCover(f, say);
      applyCover(files, cover); applyLinks(files, links);
      prov = await provenance(async (k) => files.get(`${k}.json`), maxSupply);
      say('uploading the placeholder…');
      uri = await uploadEdition(ph, name, description || 'hidden until reveal', say, cover, links);
      await idbPut(collection.publicKey.toBase58(), { name, files });
      revealBackup(collection.publicKey.toBase58(), name, files);
    } else if (up && f.kind.value === 'ed') {
      say('uploading your image…');
      uri = await uploadEdition(f.upimg.files[0], name, description, say, await uploadCover(f, say), links);
    } else if (up) {
      const scan = needScan();
      say('uploading your images…');
      const files = await uploadMedia(scan, name, description, say);
      applyCover(files, await uploadCover(f, say)); applyLinks(files, links);
      uri = await uploadJsons(files, say);
    } else {
      uri = f.uri.value.trim();
      if (Object.keys(links).length) say('note: with your own link, add the links to your json as "qumint_links" (see docs).');
      if (!/^(https:\/\/|ipfs:\/\/|ar:\/\/)/.test(uri)) throw new Error('the art link must start with https://, ipfs:// or ar://');
      if (hidden && uri.endsWith('/')) throw new Error('for a hidden reveal, the link is the placeholder: one json or image, not a folder');
      if (hidden) { say('hashing your art folder…'); prov = await provenanceFromFiles(f.folder.files, maxSupply); }
    }
    if (new TextEncoder().encode(uri).length > 200) throw new Error('the art link is too long (200 characters max)');
    if (prov) $('#provnote').textContent = 'provenance ' + hex(prov);
    const ixs = [C.ixCreateLaunch(Wl.pubkey(), collection.publicKey, { name, uri, priceLamports, maxSupply, royaltyBps, holderShareBps })];
    if (hidden) ixs.push(C.ixCommitReveal(Wl.pubkey(), C.launchPda(collection.publicKey), prov));
    if (rules.startTs || rules.perWallet) ixs.push(C.ixSetMintRules(Wl.pubkey(), C.launchPda(collection.publicKey), rules.startTs, rules.perWallet));
    let alIx = null;
    if (alist) {
      const { root, uri: luri } = await publishAllowlist(alist.entries, say);
      alIx = C.ixSetAllowlist(Wl.pubkey(), C.launchPda(collection.publicKey), root, alist.startTs, alist.price, luri);
      if (Wl.fits([...ixs, alIx], 2)) { ixs.push(alIx); alIx = null; }
    }
    say('art is up. confirm the launch in your wallet…');
    const sig = await Wl.send(ixs, [collection], say);
    if (alIx) {
      say('launched. one more approval to turn on the allowlist…');
      try { await Wl.send([alIx], [], say); }
      catch (e) { toast('the launch is open, but the allowlist was not saved: ' + errText(e) + ' set it from the collection page.', 'err'); }
    }
    toast('launch opened. tx ' + sig.slice(0, 8) + '…');
    snap = null;
    location.hash = '#/mint/' + collection.publicKey.toBase58();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
  finally { btns.forEach((b) => { b.disabled = false; }); }
}

// ----- art upload (arweave) -----
const AWC = AW.cfg(C.CLUSTER);
const awUrl = (id, path) => AW.url(AWC, id, path);
const asItem = (f) => ({ name: f.name, size: f.size, bytes: async () => new Uint8Array(await f.arrayBuffer()) });
const mb = (n) => (n / 1048576).toFixed(n < 1048576 ? 2 : 1) + ' MB';
function syncLaunch(f) {
  if (!f) return;
  const mode = f.mode.value, src = f.src.value, kind = f.kind.value;
  const ip = !!f.stor && f.stor.value === 'ipfs';
  syncIpfs(f);
  const on = { ipfs: ip, ar: !ip, up: src === 'up', link: src === 'link', now: mode === 'now', hidden: mode === 'hidden', gen: mode === 'hidden' || kind === 'gen', ed: mode === 'now' && kind === 'ed' };
  f.querySelectorAll('[data-show]').forEach((el) => { el.hidden = !on[el.dataset.show]; });
  $('#urilab').textContent = mode === 'hidden' ? 'for a hidden reveal this link is the placeholder everyone sees until the reveal: one json or image, not a folder.' : '';
}
// ----- where uploads go: arweave (default) or ipfs, pinned with the creator's own key -----
let STORE = { kind: 'ar' };
const IPK = 'qumint.ipfs';
const savedIpfs = () => { try { const j = JSON.parse(localStorage.getItem(IPK) || 'null'); return j && IPFS.PROVIDERS[j.p] && j.key ? j : null; } catch { return null; } };
const onIpfs = () => STORE.kind === 'ipfs';
// form fields: stor (ar|ipfs), ipfsprov, ipfskey, ipfsremember. checks the key before anything uploads.
async function useStoreFrom(f, label, say) {
  if (!f.stor || f.stor.value !== 'ipfs') { STORE = { kind: 'ar' }; return; }
  const pk = f.ipfsprov.value, p = IPFS.PROVIDERS[pk], key = f.ipfskey.value.trim();
  if (!p) throw new Error('pick a pinning service');
  say(`checking your ${p.label} key…`);
  await IPFS.checkKey(p, key);
  if (f.ipfsremember && f.ipfsremember.checked) localStorage.setItem(IPK, JSON.stringify({ p: pk, key }));
  else if (savedIpfs()) localStorage.removeItem(IPK);
  STORE = { kind: 'ipfs', p, key, label: label || 'qumint' };
}
const pinFolder = (files, say) => IPFS.uploadFolder(STORE.p, STORE.key, files, { say, label: STORE.label });
function fillIpfsFields(f) {
  const sv = savedIpfs(); if (!sv || !f.ipfskey) return;
  const r = f.querySelector(`input[name=ipfsprov][value="${sv.p}"]`); if (r) r.checked = true;
  f.ipfskey.value = sv.key; if (f.ipfsremember) f.ipfsremember.checked = true;
}
function syncIpfs(f) {
  if (!f.ipfsprov) return;
  const p = IPFS.PROVIDERS[f.ipfsprov.value] || IPFS.PROVIDERS.pinata;
  f.ipfskey.placeholder = `paste your ${p.label} ${p.keyName}`;
  const n = f.querySelector('#ipfsnote'); if (n) n.innerHTML = LD.ipfsNote(p);
  const up = f.querySelector('#upnote');
  if (up && !page.upPicked) up.textContent = f.stor.value === 'ipfs' ? `files are pinned to your own ${p.label} account. no SOL is paid for storage.` : LD.arNote({ isMainnet: C.IS_MAINNET });
}
async function checkFree(sizes, ipfs = onIpfs()) {
  if (AWC.canPay || ipfs) return null;
  const { freeItem } = await AW.info(AWC);
  const lim = freeItem - 1024;
  const big = sizes.filter((x) => x.size > lim);
  return big.length ? `${big.length} file${big.length > 1 ? 's are' : ' is'} over the 100 KB testnet limit (${big.slice(0, 3).map((x) => x.name).join(', ')}). shrink ${big.length > 1 ? 'them' : 'it'} or host the art yourself and paste a link.` : null;
}
async function onArtPicked(f, input) {
  const note = $('#upnote');
  page.upPicked = true;
  const freeTxt = AWC.canPay || f.stor?.value === 'ipfs' ? '' : 'free on testnet.';
  try {
    if (input.name === 'upfolder' || input.name === 'folder') {
      const scan = await ART.scanFolder([...input.files].map(asItem));
      page.scan = input.name === 'upfolder' ? scan : null;
      if (scan.errors.length) { note.textContent = '⚠ ' + scan.errors.join('. '); if (input.name === 'folder') $('#provnote').textContent = '⚠ ' + scan.errors.join('. '); return; }
      f.supply.value = String(scan.count);
      if (input.name === 'folder') { $('#provnote').textContent = `${scan.count} NFTs found. supply set to ${scan.count}.`; return; }
      const media = [...scan.media.values()];
      const bytes = media.reduce((n, x) => n + x.size, 0);
      const warn = await checkFree(media, f.stor?.value === 'ipfs');
      note.textContent = warn ? '⚠ ' + warn : `${scan.count} NFTs, ${media.length} media files, ${mb(bytes)}. supply set to ${scan.count}. ${freeTxt}`;
    } else {
      const x = input.files[0]; if (!x) return;
      const warn = await checkFree([x], f.stor?.value === 'ipfs');
      note.textContent = warn ? '⚠ ' + warn : `${x.name}, ${mb(x.size)}. ${freeTxt}`;
    }
  } catch (e) { note.textContent = errText(e); }
}
// pays Turbo for storage in one wallet transaction (mainnet only)
const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const SYS = new PublicKey('11111111111111111111111111111111');
async function payStorage(lamports, depositTo, memo) {
  const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet to pay for storage');
  const data = new Uint8Array(12); const dv = new DataView(data.buffer); dv.setUint32(0, 2, true); dv.setBigUint64(4, BigInt(lamports), true);
  return Wl.send([
    { programId: SYS, keys: [{ pubkey: me, isSigner: true, isWritable: true }, { pubkey: new PublicKey(depositTo), isSigner: false, isWritable: true }], data: Buffer.from(data) },
    { programId: MEMO, keys: [], data: Buffer.from(new TextEncoder().encode(memo)) },
  ], [], () => {});
}
async function uploadOne(file, say) {
  if (onIpfs()) {
    const name = file.name.split(/[\\/]/).pop() || 'file';
    const cid = await pinFolder([{ name, data: new Uint8Array(await file.arrayBuffer()), type: file.type || ART.mimeOf(name) }], say);
    return { url: IPFS.url(cid, name), type: file.type || ART.mimeOf(name) };
  }
  const ids = await AW.uploadAll(AWC, [{ name: file.name, data: new Uint8Array(await file.arrayBuffer()), type: file.type || ART.mimeOf(file.name) }], { say, pay: payStorage });
  return { url: awUrl(ids.get(file.name)), type: file.type || ART.mimeOf(file.name) };
}
// cover: optional collection picture. it rides along as "qumint_cover" so the mint page
// can show it while every NFT still shares this json (placeholder or edition).
async function uploadEdition(file, name, description, say, cover = '', links = null) {
  if (!file) throw new Error('pick the image first');
  const warn = await checkFree([file]); if (warn) throw new Error(warn);
  const img = await uploadOne(file, say);
  let json = ART.editionJson({ name, description, imageUrl: img.url, type: img.type });
  if (cover) json = new TextEncoder().encode(JSON.stringify({ ...JSON.parse(td.decode(json)), qumint_cover: cover }));
  if (links && Object.keys(links).length) json = new TextEncoder().encode(JSON.stringify(LK.addLinks(JSON.parse(td.decode(json)), links)));
  if (onIpfs()) return IPFS.url(await pinFolder([{ name: 'metadata.json', data: json, type: 'application/json' }], say), 'metadata.json');
  const ids = await AW.uploadAll(AWC, [{ name: 'm.json', data: json, type: 'application/json' }], { say, pay: payStorage });
  return awUrl(ids.get('m.json'));
}
// images up, jsons rewritten. -> Map<'n.json', bytes>
async function uploadMedia(scan, name, description, say) {
  if (!scan) throw new Error('pick your generated folder first');
  if (scan.errors.length) throw new Error(scan.errors.join('. '));
  const media = [...scan.media.values()];
  const warn = await checkFree(media); if (warn) throw new Error(warn);
  const jobs = await Promise.all(media.map(async (x) => ({ name: x.name.split(/[\\/]/).pop(), data: await x.bytes(), type: ART.mimeOf(x.name) })));
  if (onIpfs()) {
    const cid = jobs.length ? await pinFolder(jobs, say) : '';
    return ART.finalize(scan, new Map(jobs.map((j) => [j.name, IPFS.url(cid, j.name)])), (u) => u, { name, description });
  }
  const ids = jobs.length ? await AW.uploadAll(AWC, jobs, { say, pay: payStorage }) : new Map();
  return ART.finalize(scan, ids, (id) => awUrl(id), { name, description });
}
// optional cover image from the launch dashboard -> its arweave link ('' if none)
async function uploadCover(f, say) {
  const file = f.cover && f.cover.files[0]; if (!file) return '';
  const warn = await checkFree([file]); if (warn) throw new Error(warn);
  say('uploading the collection image…');
  return (await uploadOne(file, say)).url;
}
// the cover becomes collection.json's "image" (what the collection shows after a reveal)
function applyCover(files, cover) {
  if (!cover) return;
  const col = JSON.parse(td.decode(files.get('collection.json')));
  col.image = cover;
  files.set('collection.json', new TextEncoder().encode(JSON.stringify(col)));
}
function applyLinks(files, links) {
  if (!links || !Object.keys(links).length || !files.get('collection.json')) return;
  files.set('collection.json', new TextEncoder().encode(JSON.stringify(LK.addLinks(JSON.parse(td.decode(files.get('collection.json'))), links))));
}
// jsons + manifest up. -> folder link ending in /
async function uploadJsons(files, say) {
  const jobs = [...files].map(([n, data]) => ({ name: n, data, type: 'application/json' }));
  if (onIpfs()) return IPFS.url(await pinFolder(jobs, say));
  const ids = await AW.uploadAll(AWC, jobs, { say, pay: payStorage });
  say('linking the folder…');
  const m = await AW.uploadManifest(AWC, [...ids.entries()], 'collection.json');
  return awUrl(m) + '/';
}
// reveal files kept in this browser (IndexedDB) and in a downloaded backup
const idb = () => new Promise((res, rej) => { const r = indexedDB.open('qumint', 1); r.onupgradeneeded = () => r.result.createObjectStore('reveal'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function idbPut(k, v) { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('reveal', 'readwrite'); t.objectStore('reveal').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); }
async function idbGet(k) { const d = await idb(); return new Promise((res) => { const r = d.transaction('reveal').objectStore('reveal').get(k); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); }); }
const td = new TextDecoder();
function revealBackup(collection, name, files) {
  const obj = { qumint: 'reveal-files', collection, name, files: Object.fromEntries([...files].map(([k, v]) => [k, td.decode(v)])) };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: 'application/json' }));
  a.download = `qumint-reveal-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.json`;
  document.body.append(a); a.click(); a.remove();
  return obj;
}

// ----- my NFTs -----
P.my = async () => {
  const me = Wl.pubkey();
  if (!me) { render(`<div class="narrow stack"><h1 class="wm">my NFTs</h1><p class="mut">connect your wallet to see the sealed NFTs it owns.</p><button class="b1" data-act="wallet">connect wallet</button></div>`); return; }
  render(`<div class="loading">reading ${C.NET}…</div>`);
  const seals = await C.fetchSeals();
  const assets = await C.fetchAssets(seals.map((s) => s.asset));
  const mine = seals.filter((s) => assets.get(s.asset.toBase58())?.owner.equals(me));
  render(`<div class="stack"><h1 class="wm">my NFTs<span class="g">_</span></h1>
  <p class="mut">${mine.length} sealed NFT${mine.length === 1 ? '' : 's'} owned by ${esc(C.short(me))}.</p>
  <div id="mylist"></div>
  ${mine.length ? '' : `<div class="card pad stack"><h2>no NFTs in this wallet yet.</h2><p class="mut">three ways to get one:</p>
    <div class="row" style="flex-wrap:wrap;gap:10px"><a class="b1" href="#/explore">mint from a live collection</a><a class="b2" href="#/market">buy one on the market</a><a class="b2" href="#/launch">launch your own collection</a></div></div>`}</div>`);
  if (mine.length) pager($('#mylist'), mine, (s) => cards(s, assets));
};
function grid(list, assets, cls = '') { return `<div class="grid ${cls}">${cards(list, assets)}</div>`; }
function cards(list, assets) {
  return list.map((s) => {
    const a = assets.get(s.asset.toBase58());
    return `<article class="card item"><a href="#/nft/${s.asset.toBase58()}" class="artbox" data-meta="${esc(a?.uri || '')}">${nftArt(s.asset.toBase58())}</a>
    <div class="between"><strong>${esc(a?.name || C.short(s.asset))}</strong>${badge(s.nonce)}</div>
    ${s.listed ? `<div class="between"><div><div class="lab">price</div><div>${C.sol(s.priceLamports)} SOL</div></div><a class="b2 sm" href="#/nft/${s.asset.toBase58()}">view</a></div>` : `<a class="b2 sm" href="#/nft/${s.asset.toBase58()}">view</a>`}
    </article>`;
  }).join('');
}

// ----- creator dashboard: everything a creator launched, read live from chain -----
P.token = async () => {
  const T = C.TOKEN_MINT;
  const sup = T ? await C.fetchTokenSupply() : null;
  const burned = sup != null ? C.TOKEN_START_SUPPLY - sup : null;
  const fmt = (n) => Math.round(n).toLocaleString('en-US');
  const links = T ? [['jupiter', `https://jup.ag/swap/SOL-${T}`], ['dexscreener', `https://dexscreener.com/solana/${T}`], ['solscan', `https://solscan.io/token/${T}`], ['explorer', C.explorerAddr(T)]] : [];
  render(`<div class="stack" style="gap:28px">
<div><span class="lab g">token</span><h1 class="wm">QUMINT<span class="g">_</span></h1><p class="mut" style="margin-top:8px">the qumint token. 20% of qumint's platform income buys it on the open market and burns it.</p></div>
<section class="card pad stack sm" id="tokaddr"><span class="lab">official address</span>
${T ? `<p><a href="${C.explorerAddr(T)}" target="_blank" rel="noopener"><code style="word-break:break-all">${esc(T)}</code></a> <button class="b2 sm" data-act="copyaddr" data-link="${esc(T)}">copy</button></p>
<div class="row">${links.map(([n, u]) => `<a class="b2 sm" href="${u}" target="_blank" rel="noopener">${n} ↗</a>`).join('')}</div>`
  : '<p class="sm">the address is posted here and on @qumintdotfun the moment the token is live.</p>'}
<p class="mut sm">the only official address is the one on this site and on <a href="https://x.com/qumintdotfun">@qumintdotfun</a>. any other address is not ours. we never DM first.</p></section>
${T ? `<section class="stack sm"><span class="lab">live, read from chain</span>${dgrid([
  ['supply at launch', fmt(C.TOKEN_START_SUPPLY)],
  ['supply now', sup != null ? fmt(sup) : '—'],
  ['burned so far', burned != null ? fmt(burned) : '—', 'g'],
], 'c3')}</section>` : ''}
<section class="card pad stack sm"><span class="lab">facts</span><ul class="dots">
<li><strong>supply:</strong> 1,000,000,000, fixed. nobody can mint more or freeze tokens.</li>
<li><strong>trading fees:</strong> half goes to the buyback-and-burn wallet, half to development.</li>
<li><strong>buyback and burn:</strong> 20% of qumint's platform income (the 1.5% fee on every mint and resale), plus that half of the trading fees, buys QUMINT on the open market and burns it, automatically.${C.FLY.buyback ? ` every buy and burn is public: <a href="${C.explorerAddr(C.FLY.buyback)}" target="_blank" rel="noopener">buyback wallet</a>.` : ''} more on the <a href="#/flywheel">flywheel</a> page.</li>
</ul></section>
<p class="mut sm">experimental and unaudited, like the rest of qumint.</p>
</div>`);
};
P.bug = async () => {
  render(`<div class="stack" style="gap:22px;max-width:720px">
<div><span class="lab g">support</span><h1 class="wm">report a bug<span class="g">_</span></h1><p class="mut" style="margin-top:8px">found something broken, odd or unsafe? tell us. qumint is early software and has not been audited yet, so every report helps.</p></div>
<div class="card pad stack sm"><span class="lab">what to include</span>
<ol class="dots">
<li><strong>what you did.</strong> the steps, in order, and the page you were on.</li>
<li><strong>what happened.</strong> what you expected and what you saw instead, with any error text.</li>
<li><strong>links.</strong> your wallet address and the transaction or NFT link on the explorer, if there is one.</li>
<li><strong>screenshots.</strong> of the page and the wallet popup, if you have them.</li>
<li><strong>your setup.</strong> browser and wallet app.</li>
</ol>
<p class="mut sm">never send your 24 seed words, your seal password or your wallet's recovery phrase. nobody from qumint will ever ask for them.</p></div>
<div class="row" style="gap:12px;flex-wrap:wrap"><a class="b1" href="https://x.com/qumintdotfun" target="_blank" rel="noopener">DM @qumintdotfun on X →</a></div>
<div class="card pad stack sm"><span class="lab">stay safe</span>
<p>we never DM first. if someone messages you claiming to be qumint, it is not us. the only site is <strong>qumint.fun</strong>.</p>
<p class="mut sm">security issue? send it by DM and don't post it publicly until we've fixed it. there is no bug bounty yet, so no rewards are promised for reports.</p></div>
</div>`);
};
P.creator = async () => {
  const me = Wl.pubkey();
  if (!me) { render(`<div class="narrow stack"><span class="lab g">creator</span><h1 class="wm">creator dashboard</h1><p class="mut">connect the wallet you launched with to see your collections, mints and earnings.</p><button class="b1" data-act="wallet">connect wallet</button></div>`); return; }
  render(`<div class="loading">reading your launches from ${C.NET}…</div>`);
  const sn = await snapshot(true);
  const mine = sn.launches.filter((l) => l.creator.equals(me));
  if (!mine.length) { render(`<div class="narrow stack"><span class="lab g">creator</span><h1 class="wm">creator dashboard</h1><p class="mut">${esc(C.short(me))} hasn't launched a collection on ${C.NET} yet.</p><p><a class="b1" href="#/launch">+ launch a collection</a></p></div>`); return; }
  const feeBps = sn.platform ? sn.platform.feeBps : 150;
  const als = await Promise.all(mine.map((l) => C.fetchAllowlist(l.address).catch(() => null)));
  const listedBy = new Map(); sn.seals.forEach((x) => { if (x.listed) { const k = x.collection.toBase58(); listedBy.set(k, (listedBy.get(k) || 0) + 1); } });
  const bal = await C.conn.getBalance(me).catch(() => null);
  const nowS = Date.now() / 1000;
  const rows = mine.map((L, i) => {
    const al = als[i] && als[i].on !== false && als[i].root ? als[i] : null;
    const gross = BigInt(L.priceLamports) * BigInt(L.minted);
    const net = gross - (gross * BigInt(feeBps)) / 10000n;
    const perNft = BigInt(L.rewardPerNft || 0n) / C.REWARD_SCALE;
    const toHolders = perNft * BigInt(L.minted);
    const royaltyEst = L.holderShareBps > 0 ? (toHolders * 10000n) / BigInt(L.holderShareBps) : null;
    const RV = L.reveal;
    const stage = L.minted >= L.maxSupply ? 'sold out' : L.startTs > nowS ? (al && al.startTs <= nowS ? 'allowlist live' : 'opens ' + new Date(L.startTs * 1000).toLocaleString()) : 'minting';
    const rv = !RV ? '' : RV.revealed ? 'revealed' : RV.armed ? 'reveal pending: finalize' : 'hidden: reveal from the mint page';
    return { L, al, net, toHolders, royaltyEst, stage, rv, listed: listedBy.get(L.collection.toBase58()) || 0 };
  });
  const sum = (f) => rows.reduce((a, r) => a + f(r), 0n);
  const totMint = rows.reduce((a, r) => a + r.L.minted, 0);
  render(`<div class="stack">
<div class="between wrapflex"><div><span class="lab g">creator</span><h1 class="wm">creator dashboard<span class="g">_</span></h1><p class="mut" style="margin-top:8px">${esc(C.short(me))} · ${mine.length} collection${mine.length === 1 ? '' : 's'} on ${C.NET}. read live from chain.</p></div><a class="b1" href="#/launch">+ new launch</a></div>
${dgrid([['collections', String(mine.length)], ['NFTs minted', totMint.toLocaleString('en-US')], ['mint income (est.)', C.sol(sum((r) => r.net)) + ' SOL', 'g'], ['listed now', String(rows.reduce((a, r) => a + r.listed, 0))],
  ['paid to your holders', C.sol(sum((r) => r.toHolders)) + ' SOL'], ['wallet balance', bal == null ? '…' : C.sol(bal) + ' SOL'], ['royalties', 'paid to your wallet at every resale'], ['qumint fee', bpsPct(feeBps) + ' of mints']])}
<p class="mut sm">mint income = mints × public price, minus the ${bpsPct(feeBps)} qumint fee (allowlist mints at a different price make it an estimate). royalties and mint payments go straight to your wallet, so there's nothing to claim here.</p>
${rows.map(({ L, al, net, toHolders, royaltyEst, stage, rv, listed }) => {
    const id = L.collection.toBase58(), p = pct(L);
    return `<article class="card pad stack cdash">
  <div class="between wrapflex"><div class="row" style="gap:14px;align-items:center"><a class="artbox sm" style="width:64px;height:64px" href="#/mint/${id}" data-cover data-meta="${esc(collectionUri(L.uri))}">${nftArt(id)}</a>
    <div><h2>${esc(L.name)}</h2><div class="mut sm">${kindOf(L)} · ${esc(stage)}${rv ? ' · ' + esc(rv) : ''}</div></div></div>
    <div class="row" style="flex-wrap:wrap;gap:8px"><a class="b1 sm" href="#/mint/${id}">manage</a><a class="b2 sm" href="#/rarity/${id}">rarity</a><a class="b2 sm" href="${C.explorerAddr(L.address)}" target="_blank" rel="noopener">explorer ↗</a></div></div>
  <div class="stack sm"><div class="bar lg"><i style="width:${p}%"></i></div><div class="between sm"><span class="mut">${L.minted} / ${L.maxSupply} minted (${p}%)</span><span class="mut">${Math.max(0, L.maxSupply - L.minted)} left</span></div></div>
  ${dgrid([['price', C.sol(L.priceLamports) + ' SOL'], ['mint income (est.)', C.sol(net) + ' SOL', 'g'], ['royalty', bpsPct(L.royaltyBps) + ' · locked'], ['holder share', L.holderShareBps ? bpsPct(L.holderShareBps) + ' of royalty · locked' : 'none'],
    ['start', L.startTs > nowS ? new Date(L.startTs * 1000).toLocaleString() : 'open'], ['per wallet', L.maxPerWallet ? L.maxPerWallet + ' max' : 'no limit'], ['allowlist', al ? `${C.sol(al.priceLamports)} SOL · ${al.startTs > nowS ? 'opens ' + new Date(al.startTs * 1000).toLocaleString() : L.startTs > nowS ? 'open now' : 'closed'}` : 'none'], ['listed now', String(listed)],
    ['paid to holders', C.sol(toHolders) + ' SOL'], ['resale royalties (est.)', royaltyEst == null ? 'not tracked (no holder share)' : C.sol(royaltyEst) + ' SOL'], ['reveal', L.reveal ? (L.reveal.revealed ? 'done' : L.reveal.armed ? 'finalize pending' : 'hidden') : 'n/a'], ['collection', `<a href="${C.explorerAddr(L.collection)}" target="_blank" rel="noopener">${esc(C.short(L.collection))}</a>`]])}
  <div id="cl-${id}" class="sm"></div>
</article>`;
  }).join('')}
</div>`);
  rows.forEach(({ L }) => resolve(collectionUri(L.uri)).then((m) => { const el = $('#cl-' + L.collection.toBase58()); if (el && m.links) el.innerHTML = LK.linksHtml(m.links, esc); }));
};
// ----- market -----
P.market = async () => {
  render(`<div class="loading">reading listings from ${C.NET}…</div>`);
  const seals = await C.fetchSeals([C.listedFilter()]);
  const assets = await C.fetchAssets(seals.map((s) => s.asset));
  const live = seals.filter((s) => assets.get(s.asset.toBase58())?.owner.equals(s.seller));
  const sort = page.sort || 'cheap';
  live.sort((a, b) => sort === 'cheap' ? Number(a.priceLamports - b.priceLamports) : Number(a.nonce - b.nonce));
  render(`<div class="stack">
  <div class="between wrapflex"><div><h1 class="wm">market<span class="g">_</span></h1><p class="mut">sealed NFTs trade only here. ${live.length} listed on ${C.NET}.</p></div>
  <div class="row" role="group" aria-label="sort"><button class="b2 sm" data-act="sort" data-s="cheap" aria-pressed="${sort === 'cheap'}">cheapest</button><button class="b2 sm" data-act="sort" data-s="fresh" aria-pressed="${sort === 'fresh'}">fewest seals broken</button></div></div>
  <div class="card note"><span class="g">&gt; buying</span> <span class="mut">breaks the seller's seal and installs a new one made from your seed. back up your seed first.</span> <a href="#/seed">seed backup</a></div>
  ${live.length ? '<div id="mklist"></div>' : '<p class="mut">nothing listed yet.</p>'}</div>`);
  if (live.length) pager($('#mklist'), live, (s) => cards(s, assets));
};

// ----- one NFT -----
P.nft = async (arg) => {
  let asset;
  try { asset = new PublicKey(arg); } catch { render('<p>not an NFT address.</p>'); return; }
  render(`<div class="loading">reading this NFT from ${C.NET}…</div>`);
  const s = await C.fetchSeal(asset);
  if (!s) { render('<div class="narrow"><h1 class="wm">not a qumint NFT</h1><p class="mut">no seal record for this address on ${C.NET}.</p></div>'); return; }
  const [assets, platform, launch, pool] = await Promise.all([C.fetchAssets([asset]), C.fetchPlatform(), C.fetchLaunch(s.collection), C.fetchPool().catch(() => null)]);
  const a = assets.get(asset.toBase58());
  // platform rewards pool: if it serves this collection, its waiting SOL is shared per minted NFT.
  const poolHere = pool && launch && pool.launch.equals(launch.address) ? pool : null;
  Object.assign(page, { s, a, platform, launchAcc: launch, asset, poolHere });
  const RVn = launch ? await C.fetchReveal(launch.address) : null;
  const unrevealed = !!(RVn && a && (!RVn.revealed || !a.uri.startsWith(launch.uri)));
  const revealBox = !unrevealed ? '' : (RVn.revealed
    ? `<div class="card note stack sm"><span>this collection has been revealed, but this NFT still shows the placeholder.</span><div class="row"><button class="b2 sm" data-act="revealone">reveal this NFT</button><span class="mut sm" id="status"></span></div></div>`
    : '<div class="card note"><span class="mut">hidden until the creator reveals. the art is locked in by a provenance hash.</span></div>');
  const me = Wl.pubkey();
  const isOwner = me && a && a.owner.equals(me);
  const n = Number(s.nonce);
  const sealHex = hex(s.currentSeal);
  let mineSeal = false;
  if (V.isUnlocked()) { mineSeal = hex(await V.sealKey(asset, n)) === sealHex; }
  const gate = seedGate();
  let actions = '';
  const act = page.act;
  if (act) {
    actions = `<div class="card pad stack">
      <h2>${act === 'send' ? 'send this NFT' : act === 'list' ? 'list for sale' : act === 'cancel' ? 'cancel the listing' : 'buy'}</h2>
      ${act === 'send' ? `<label><span class="lab">recipient wallet</span><input id="to" placeholder="solana address" autocomplete="off"></label>
        <label><span class="lab">recipient's transfer code</span><input id="code" placeholder="they get it on the transfer page, or here under 'receive this NFT'" autocomplete="off"></label>
        <p class="mut sm">the receive code is the recipient's next seal. without it they could not move the NFT after you send it.</p>` : ''}
      ${act === 'list' ? `<label><span class="lab">price in SOL</span><input id="price" placeholder="0.00" inputmode="decimal"></label>
        <p class="mut sm">to cancel later, you send the NFT back to yourself with your next seal. nothing moves.</p>` : ''}
      ${act === 'buy' ? `<p>price <strong>${C.sol(s.priceLamports)} SOL</strong>. your seed installs seal #${n + 1}. the seller's seals stop working.</p>` : ''}
      <ol class="flow2">${(act === 'buy' ? ['pay and take the NFT (one wallet approval)'] : ['sign with seal #' + n + ' in your browser', 'post it on-chain (wallet approval 1)', 'apply it (wallet approval 2)']).map((t, i) => `<li><span class="mark">${i + 1}</span>${t}</li>`).join('')}</ol>
      <div class="row"><button class="b1" data-act="go">${act === 'buy' ? 'buy now' : 'break seal #' + n + ' and ' + (act === 'cancel' ? 'cancel' : act)}</button><button class="b2" data-act="stop">cancel</button></div>
      <p class="mut sm" id="status"></p></div>`;
  } else if (isOwner && !s.listed) {
    const gp = !gate && !mineSeal ? await GF.pending(s).catch(() => null) : null;
    actions = gate || (mineSeal ? `<div class="row"><button class="b1" data-act="send">send</button><button class="b2" data-act="list">list for sale</button>${C.HAS_GIFT ? `<a class="b2" href="#/gift/${asset.toBase58()}">gift</a>` : ''}</div>
      <p class="mut sm">&gt; any of them breaks seal #${n} for good and installs seal #${n + 1}.</p>`
      : gp ? giftBox(asset, gp)
      : `<div class="card note">your unlocked seed does not hold seal #${n} of this NFT. restore the seed that minted or bought it.</div>`);
  } else if (isOwner && s.listed) {
    actions = `<div class="card note">listed for <strong>${C.sol(s.priceLamports)} SOL</strong>.</div>` +
      (gate || (mineSeal ? `<button class="b2" data-act="cancel">cancel listing</button>` : '<div class="card note">your unlocked seed does not hold this NFT\'s fallback seal.</div>'));
  } else if (s.listed && !isOwner) {
    actions = `<div class="card note">for sale: <strong>${C.sol(s.priceLamports)} SOL</strong></div>` + (me ? (gate || `<button class="b1" data-act="buy">buy</button>`) : '<button class="b1" data-act="wallet">connect a wallet to buy</button>');
  }
  // the platform pool pays out only once this collection has finished minting (program rule)
  const poolOpen = !!poolHere && launch.minted > 0 && launch.minted === launch.maxSupply;
  page.poolOpen = poolOpen;
  const poolShare = poolOpen ? poolHere.waiting / BigInt(launch.minted) : 0n;
  const pend = C.pendingReward(launch, s) + poolShare;
  const rewardsBox = launch && launch.holderShareBps > 0 || poolHere || pend > 0n ? `<div class="card pad stack sm"><div class="between"><span class="lab">holder rewards</span><span>${C.sol(pend)} SOL unclaimed</span></div>
    <p class="mut sm">${poolHere ? `this collection gets ${platform ? bpsPct(10000 - platform.treasuryShareBps) : '30%'} of qumint's platform income, shared per NFT${poolOpen ? '' : ', starting once the collection has finished minting'}. ` : ''}${launch?.holderShareBps ? `its creator shares ${bpsPct(launch.holderShareBps)} of their royalty with holders. ` : ''}claiming sends it to the current owner${a ? ` (${esc(C.short(a.owner))})` : ''}; anyone can press it.</p>
    ${pend > 0n ? `<div class="row"><button class="b2 sm" data-act="claim">claim ${C.sol(pend)} SOL</button><span class="mut sm" id="cstatus"></span></div>` : ''}</div>` : '';
  let receive = '';
  if (!isOwner && !s.listed && V.isUnlocked()) {
    const code = me ? tcode(me, await V.sealKey(asset, n + 1)) : bs58lib.encode(await V.sealKey(asset, n + 1));
    receive = `<details class="card pad"><summary>receive this NFT</summary>
      <p class="mut sm">if the owner is sending it to you, give them this transfer code${me ? '' : ' and your wallet address'}. or open the <a href="#/transfer/receive/${asset.toBase58()}">transfer page</a>. it is your seal #${n + 1} for this NFT. it is public, safe to share, and works only for this NFT at this moment.</p>
      <code class="code">${code}</code></details>`;
  }
  const hist = [];
  for (let k = n; k >= 0; k--) hist.push(`<li>${sealSigil(k === n ? sealHex : asset.toBase58() + '-' + k, k === n)}<div style="min-width:0"><div>seal #${k} <span class="${k === n ? 'g' : 'v'}">${k === n ? 'intact' : 'broken'}</span> <span class="sm" data-hv="${k}"></span></div>
    <div class="mut sm">${k === n ? (s.listed ? 'listed · the seller can still cancel with it' : 'the only key that can move this NFT. one use.') : k === 0 ? 'installed at mint' : 'used once, then retired'}</div></div></li>`);
  render(`
<div class="crumb"><a href="#/explore">explore</a><span>/</span>${launch ? `<a href="#/mint/${s.collection.toBase58()}">${esc(launch.name)}</a><span>/</span>` : ''}${esc(a?.name || C.short(asset))}</div>
<div class="split">
  <div class="stack">
    <div class="artbox big" data-meta="${esc(a?.uri || '')}">${nftArt(asset.toBase58())}</div>
    <div class="card sealrow">${sealSigil(sealHex, true)}<div><div class="lab">current seal</div><div>seal #${n} · intact</div><div class="mut sm">the only key that can move this NFT. one use.</div></div></div>
  </div>
  <div class="stack">
    <div class="between"><span class="lab">${esc(launch?.name || 'qumint')}</span>${badge(n)}</div>
    <h1 class="wm">${esc(a?.name || C.short(asset))}</h1>
    <p class="mut">owned by ${isOwner ? 'you ' : ''}(${a ? esc(C.short(a.owner)) : '?'}) · frozen on-chain · <a href="${C.explorerAddr(asset.toBase58())}">explorer</a></p>
    <p class="mut" id="ndesc" hidden></p>
    ${revealBox}
    ${actions}
    ${rewardsBox}
    ${receive}
    <div id="traitbox" hidden><span class="lab">traits</span><div class="traits" id="traits" style="margin-top:10px"></div></div>
    <section class="stack"><div class="between"><h2 class="wm">seal history</h2><span class="mut sm">${n} broken · newest first</span></div>
    <ol class="hist">${hist.join('')}</ol></section>
  </div>
</div>
<section class="gapt" style="margin-top:36px"><div class="lab2"><span>seal record · on-chain now</span><span class="g">${s.listed ? 'listed' : 'intact'}</span></div>
    ${dgrid([['current seal', '#' + n], ['seals broken', String(n)], ['listed', s.listed ? C.sol(s.priceLamports) + ' SOL' : 'no'], ['nonce (u64)', String(s.nonce)], ['owner', a ? xa(a.owner) + (isOwner ? ' (you)' : '') : '?'], ['standard', 'mpl core · frozen'],
      ['leaf · 23 B', hex(s.currentSeal.slice(0, 23)), 'ok', 3], ['public parameter P · 18 B', hex(s.currentSeal.slice(23)), 'v', 3],
      ['asset', xa(asset)], ['seal account', xa(s.address)], ['collection', launch ? `<a href="#/mint/${s.collection.toBase58()}">${esc(launch.name)}</a>` : xa(s.collection)], ['royalty', launch ? launch.royaltyBps + ' bps' : '?'], ['unclaimed rewards', C.sol(pend) + ' SOL'], ['program', xa(C.PROGRAM_ID)], ['seal size', '41 B']], 'c6')}</section>
<section class="stack gapt" id="versec"><div class="lab2"><span>last seal signature · re-verified in your browser</span><span id="verstate">reading ${C.NET}…</span></div><div id="verbody"></div></section>
<section class="stack gapt" id="moresec" hidden><div class="sechead"><h2 class="wm">more from ${esc(launch?.name || 'this collection')}</h2>${launch ? `<a class="b2 sm" href="#/mint/${s.collection.toBase58()}">view collection</a>` : ''}</div><div id="moregrid"></div></section>`);
  loadNftHistory(asset, s);
  if (a?.uri) resolve(a.uri).then((m) => {
    const d = $('#ndesc'); if (d && m.description) { d.textContent = m.description; d.hidden = false; }
    const at = (m.attributes || []).filter((x) => x && (x.trait_type || x.value !== undefined));
    if (at.length && $('#traits')) { $('#traits').innerHTML = at.map((x) => `<div><span class="lab">${esc(x.trait_type || 'trait')}</span><strong>${esc(x.value)}</strong></div>`).join(''); $('#traitbox').hidden = false; }
    if (launch && at.length) RX.nftBox(launch, RVn, a.uri).catch(() => {});
  });
  C.fetchSealsOf(s.collection).then(async (ss) => {
    const rest = ss.filter((x) => !x.asset.equals(asset)).slice(0, 4); if (!rest.length) return;
    const as = await C.fetchAssets(rest.map((x) => x.asset));
    const g = $('#moregrid'); if (!g) return;
    g.innerHTML = grid(rest, as, 'four'); hydrate(g); $('#moresec').hidden = false;
  }).catch(() => {});
};

// ----- gift: turn a sealed NFT into a link; whoever opens it claims it with their own seal -----
const xDm = (link, label) => `https://x.com/messages/compose?text=${encodeURIComponent(`${label ? label + ', ' : ''}i sent you a sealed NFT on qumint. open this to claim it with your own seal: ${link}`)}`;
const xPost = (label) => `https://x.com/intent/tweet?text=${encodeURIComponent(`just sent ${label && label.startsWith('@') ? label : 'a friend'} a sealed NFT on @qumintdotfun. check your DMs.`)}`;
function giftBox(asset, gp, title = 'gift waiting to be claimed') {
  const id = asset.toBase58();
  return `<div class="card pad stack sm"><span class="lab">${title}${gp.label ? ' · for ' + esc(gp.label) : ''}</span>
    <div class="row"><code class="code" style="flex:1;min-width:0">${esc(gp.link)}</code><button type="button" class="b2 sm" data-act="copylink" data-link="${esc(gp.link)}">copy link</button></div>
    <div class="row"><a class="b2 sm" href="${esc(xDm(gp.link, gp.label))}" target="_blank" rel="noopener">send by X DM</a><button type="button" class="b2 sm" data-act="giftback" data-id="${id}">take it back</button></div>
    <p class="mut sm">&gt; the link is the gift: anyone who opens it can claim it. send it in a private message, never in a public post.</p>
    <p class="mut sm" id="gs-${id}"></p></div>`;
}
P.gift = async (arg) => {
  if (!C.HAS_GIFT) return render('<div class="narrow"><h1 class="wm">gifts are coming soon</h1></div>');
  const me = Wl.pubkey();
  const head = `<div class="stack sm"><h1 class="wm">send a gift<span class="g">_</span></h1>
    <p class="mut">turn one of your sealed NFTs into a <strong>gift link</strong>. whoever opens it claims the NFT with a seal from their own seed. they don't need to send you a wallet address or a transfer code first.</p></div>`;
  const shell2 = (body) => render(`<div class="narrow2 stack">${head}${body}</div>`);
  if (!me) return shell2(`<div class="card pad stack sm"><p class="mut">connect your wallet to gift one of your NFTs.</p><button class="b1" data-act="wallet">connect wallet</button></div>`);
  const gate = seedGate();
  if (gate) return shell2(gate);
  if (page.gmade) {
    const m = page.gmade;
    return shell2(`${giftBox(new PublicKey(m.asset), m, 'your gift link is ready')}
      <div class="card pad stack sm"><span class="lab">tell people (without the link)</span>
      <div class="row"><a class="b2 sm" href="${esc(xPost(m.label))}" target="_blank" rel="noopener">post on X</a><a class="b2 sm" href="#/nft/${esc(m.asset)}">view the NFT</a><button type="button" class="b2 sm" data-act="giftpick" data-id="">gift another</button></div>
      <p class="mut sm">the public post mentions the gift but never contains the link.</p></div>`);
  }
  render(`<div class="loading">reading your NFTs on ${C.NET}…</div>`);
  const seals = await C.fetchSeals();
  const assets = await C.fetchAssets(seals.map((s) => s.asset));
  const mine = seals.filter((s) => assets.get(s.asset.toBase58())?.owner.equals(me));
  const rows = [];
  for (const s of mine) {
    const ok = hex(await V.sealKey(s.asset, Number(s.nonce))) === hex(s.currentSeal);
    rows.push({ s, ok, gp: ok ? null : await GF.pending(s).catch(() => null) });
  }
  const want = page.gpick ?? arg ?? '';
  const sel = rows.find((x) => x.ok && x.s.asset.toBase58() === want)?.s || null;
  const tiles = rows.length ? `<div class="txgrid">${rows.map(({ s, ok, gp }) => {
    const id = s.asset.toBase58(); const a = assets.get(id);
    return `<button type="button" class="card txtile${sel && id === sel.asset.toBase58() ? ' on' : ''}" data-act="giftpick" data-id="${id}" ${ok ? '' : 'disabled'}>
      <span class="artbox" data-meta="${esc(a?.uri || '')}">${nftArt(id)}</span><strong>${esc(a?.name || C.short(s.asset))}</strong>
      <span class="mut sm">${gp ? 'gift waiting to be claimed' : !ok ? 'seal not in this seed' : s.listed ? 'listed: gifting cancels it' : 'seal #' + Number(s.nonce)}</span></button>`;
  }).join('')}</div>` : `<div class="card note">this wallet owns no sealed NFTs on ${C.NET}.</div>`;
  const waiting = rows.filter((x) => x.gp);
  const pend = waiting.length ? `<section class="stack sm"><h2 class="wm">waiting to be claimed</h2>${waiting.map(({ s, gp }) => `<div class="stack sm"><strong>${esc(assets.get(s.asset.toBase58())?.name || C.short(s.asset))}</strong>${giftBox(s.asset, gp)}</div>`).join('')}</section>` : '';
  const n = sel ? Number(sel.nonce) : 0;
  const step2 = sel ? `<div class="card pad stack">
      <span class="lab">2 · the gift</span>
      <label><span class="lab">for (optional)</span><input id="glabel" placeholder="@their_x_handle or a name" maxlength="32" autocomplete="off" spellcheck="false"></label>
      <p class="mut sm">just a label on the gift card. qumint can't check X accounts: whoever opens the link can claim it.</p>
      <label class="row" style="gap:8px;align-items:flex-start"><input type="checkbox" id="gfee" checked><span>pay their claim fees: ${C.sol(GF.GIFT_FEE)} SOL. they need no SOL to claim, and what's left over goes to them.</span></label>
      <ol class="flow2">${['sign with seal #' + n + ' in your browser', 'post it on-chain (wallet approval 1)', 'install the gift seal' + ' (wallet approval 2)', 'send the link privately'].map((t, i) => `<li><span class="mark">${i + 1}</span>${t}</li>`).join('')}</ol>
      <div class="row"><button class="b1" type="button" data-act="giftmake">make gift link</button></div>
      <p class="mut sm" id="status">&gt; this breaks seal #${n}. the NFT stays in your wallet until someone claims it, and you can take it back until then.${sel.listed ? ' it also cancels the listing.' : ''}</p></div>` : '';
  shell2(`<div class="card pad stack"><span class="lab">1 · pick an NFT</span>${tiles}</div>${step2}${pend}`);
};
async function doGiftMake() {
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const label = $('#glabel').value;
    const r = await GF.make(new PublicKey(page.gpick ?? ((location.hash || '').split('/')[2] || '')), { label, payFees: $('#gfee').checked }, say);
    page.gmade = { asset: (page.gpick ?? (location.hash || '').split('/')[2]), link: r.link, label: GF.cleanLabel(label) };
    toast('gift link ready. send it in a private message.'); rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
async function doGiftBack(id) {
  const st = $('#gs-' + id) || $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  if (!confirmText('take this gift back? its link stops working.')) return;
  try {
    const r = await GF.takeBack(new PublicKey(id), say);
    if (r.claimedBy) toast(`too late: ${C.short(r.claimedBy)} claimed it a moment ago.`, 'err');
    else toast('taken back. your own seed holds it again, and the old link is dead.');
    page.gmade = null; rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
P.claim = async () => {
  if (!C.HAS_GIFT) return render('<div class="narrow"><h1 class="wm">gifts are coming soon</h1></div>');
  const g = GF.parseClaim(location.hash);
  const shell2 = (body) => render(`<div class="narrow2 stack">${body}</div>`);
  if (!g) return shell2(`<h1 class="wm">claim a gift<span class="g">_</span></h1><form class="card pad stack" data-form="claimlink"><label><span class="lab">gift link</span><input name="link" placeholder="paste the whole link you were sent" autocomplete="off" spellcheck="false"></label><button class="b1">open</button></form>`);
  sessionStorage.setItem('qumint.return', location.hash);
  render(`<div class="loading">reading this gift on ${C.NET}…</div>`);
  await V.sealReady();
  const info = await GF.inspect(g.asset, g.secret);
  const id = g.asset.toBase58();
  if (info.state === 'bad') return shell2(`<h1 class="wm">not a qumint gift</h1><p class="mut">no sealed NFT at that address on ${C.NET}. check the link.</p>`);
  const a = info.a; const n = info.n;
  const card = `<div class="row" style="gap:16px;align-items:center"><div class="artbox" style="width:120px;flex:none" data-meta="${esc(a?.uri || '')}">${nftArt(id)}</div>
    <div class="stack sm"><strong>${esc(a?.name || C.short(g.asset))}</strong><span class="mut sm">from ${esc(a ? C.short(a.owner) : '?')} · ${n} seal${n === 1 ? '' : 's'} broken</span><a class="sm" href="#/nft/${id}">view the NFT</a></div></div>`;
  const title = `<h1 class="wm">${g.label ? 'a sealed NFT for ' + esc(g.label) : 'someone sent you a sealed NFT'}<span class="g">_</span></h1>`;
  if (info.state === 'mine') { sessionStorage.removeItem('qumint.return'); return shell2(`${title}${card}<div class="card note">it's yours. your seed holds its seal now.</div><div class="row"><a class="b1" href="#/nft/${id}">open it</a><a class="b2" href="#/seed">seed backup</a></div>`); }
  if (info.state === 'gone') return shell2(`${title}${card}<div class="card note">this gift was already claimed or taken back. the link no longer works.</div>`);
  if (info.state === 'claiming') return shell2(`${title}${card}<div class="card note">someone posted a claim with this link a moment ago. it is being finished now.</div><button class="b2" data-act="reload">check again</button>`);
  const me = Wl.pubkey();
  const gate = me ? seedGate() : '';
  const steps = [
    ['connect a solana wallet', !!me, me ? 'connected ' + esc(C.short(me)) : 'phantom, solflare or backpack. it will own the NFT.'],
    ['set up your seed', !!me && !gate, 'your 24 words. they make the seal that guards this NFT. back them up on paper.'],
    ['claim it', false, info.feePaid ? 'the sender paid the network fees. you need no SOL.' : 'you pay the network fees: about 0.003 SOL, most of it comes back.'],
  ];
  const list = `<ol class="flow2">${steps.map(([t, done, sub], i) => `<li><span class="mark">${done ? '✓' : i + 1}</span><div><div>${t}</div><div class="mut sm">${sub}</div></div></li>`).join('')}</ol>`;
  const act = !me ? '<button class="b1" data-act="wallet">connect wallet</button>'
    : gate || `<div class="row"><button class="b1" data-act="giftclaim">claim it</button></div><p class="mut sm" id="status">&gt; claiming breaks gift seal #${n} and installs your seal #${n + 1}. from then on only your seed can move it.</p>`;
  shell2(`${title}${card}<div class="card pad stack">${list}${act}</div>
    <p class="mut sm">sealed NFTs are frozen on-chain. a wallet alone can't move them: only the one-time seal from your seed can. qumint is experimental software.</p>`);
};
async function doGiftClaim() {
  const g = GF.parseClaim(location.hash);
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const r = await GF.claim(g.asset, g.secret, say);
    sessionStorage.removeItem('qumint.return');
    toast(`claimed. your seal now guards it${r.change ? ` (and ${C.sol(r.change)} SOL of unused gift fee is yours)` : ''}.`); rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}

// ----- transfer: send a sealed NFT to another wallet, or make a transfer code to receive one -----
// A transfer code is "<wallet>:<next seal>": where the NFT goes, and the receiver's seal for its next step.
const tcode = (wallet, seal) => `${wallet.toBase58()}:${bs58lib.encode(seal)}`;
function parseTcode(str) {
  const t = String(str || '').trim().replace(/\s+/g, '');
  const [w, c] = t.split(':');
  let wallet; try { wallet = new PublicKey(w); } catch { throw new Error('that transfer code does not start with a wallet address. ask the receiver to copy it again.'); }
  let seal; try { seal = bs58lib.decode(c || ''); } catch { seal = null; }
  if (!seal || seal.length !== C.SEAL_LEN) throw new Error('that transfer code is cut off. ask the receiver to copy the whole thing.');
  return { wallet, seal };
}
P.transfer = async (arg) => {
  const parts = (location.hash || '').split('/');
  const tab = parts[2] === 'receive' ? 'receive' : 'send';
  const me = Wl.pubkey();
  const tabs = `<div class="row tabs2" role="tablist"><a class="${tab === 'send' ? 'b1' : 'b2'} sm" href="#/transfer" role="tab" aria-selected="${tab === 'send'}">send</a><a class="${tab === 'receive' ? 'b1' : 'b2'} sm" href="#/transfer/receive" role="tab" aria-selected="${tab === 'receive'}">receive</a></div>`;
  const head = `<div class="stack sm"><h1 class="wm">transfer<span class="g">_</span></h1>
    <p class="mut">a sealed NFT only moves with its seal. so the receiver makes a <strong>transfer code</strong> first: their wallet plus their next seal for that NFT. it's public and safe to share.</p>${tabs}</div>`;
  const shell2 = (body) => render(`<div class="narrow2 stack">${head}${body}</div>`);
  if (!me) return shell2(`<div class="card pad stack sm"><p class="mut">connect your wallet to ${tab === 'send' ? 'send one of your NFTs' : 'make a transfer code'}.</p><button class="b1" data-act="wallet">connect wallet</button></div>`);
  const gate = seedGate();
  if (gate) return shell2(gate);

  if (tab === 'receive') {
    const raw = page.rxasset ?? (parts[3] ? decodeURIComponent(parts[3]) : '');
    let body = `<form class="card pad stack" data-form="rxlookup"><label><span class="lab">the NFT you're receiving</span>
      <input name="nft" value="${esc(raw)}" placeholder="NFT address or its qumint link" autocomplete="off" spellcheck="false"></label>
      <div class="row"><button class="b1">make my transfer code</button><span class="mut sm">the sender can give you the link from their transfer page.</span></div></form>`;
    if (raw) {
      let asset = null;
      try { asset = new PublicKey(raw.split('/').filter(Boolean).pop()); } catch {}
      const s = asset ? await C.fetchSeal(asset).catch(() => null) : null;
      if (!s) body += `<div class="card note">that isn't a qumint NFT on ${C.NET}. check the address.</div>`;
      else {
        const [assets] = await Promise.all([C.fetchAssets([asset])]);
        const a = assets.get(asset.toBase58());
        const n = Number(s.nonce);
        if (a && a.owner.equals(me)) body += `<div class="card note">this wallet already owns it.</div>`;
        else if (s.listed) body += `<div class="card note">it's listed for sale right now. the owner has to cancel the listing before sending it.</div>`;
        else {
          const code = tcode(me, await V.sealKey(asset, n + 1));
          body += `<div class="card pad stack">
            <div class="row" style="gap:14px;align-items:center"><div class="artbox" style="width:72px;flex:none" data-meta="${esc(a?.uri || '')}">${nftArt(asset.toBase58())}</div>
              <div><strong>${esc(a?.name || C.short(asset))}</strong><div class="mut sm">owned by ${esc(a ? C.short(a.owner) : '?')} · next seal #${n + 1}</div></div></div>
            <span class="lab">your transfer code</span><code class="code" id="txcode">${code}</code>
            <div class="row"><button class="b1 sm" type="button" data-act="copytx">copy code</button><span class="mut sm">send it to the owner. it works for this NFT until it next moves.</span></div></div>`;
        }
      }
    }
    return shell2(body);
  }

  // send tab
  render(`<div class="loading">reading your NFTs on ${C.NET}…</div>`);
  const seals = await C.fetchSeals();
  const assets = await C.fetchAssets(seals.map((s) => s.asset));
  const mine = seals.filter((s) => assets.get(s.asset.toBase58())?.owner.equals(me));
  const ready = [];
  for (const s of mine) {
    const ok = !s.listed && hex(await V.sealKey(s.asset, Number(s.nonce))) === hex(s.currentSeal);
    ready.push({ s, ok, gift: !ok && !s.listed && !!(await GF.pending(s).catch(() => null)) });
  }
  const pick = page.txpick && ready.find((x) => x.s.asset.toBase58() === page.txpick && x.ok) ? page.txpick : null;
  const sel = pick ? ready.find((x) => x.s.asset.toBase58() === pick).s : null;
  const tiles = ready.length ? `<div class="txgrid">${ready.map(({ s, ok, gift }) => {
    const id = s.asset.toBase58(); const a = assets.get(id);
    return `<button type="button" class="card txtile${id === pick ? ' on' : ''}" data-act="txpick" data-id="${id}" ${ok ? '' : 'disabled'}>
      <span class="artbox" data-meta="${esc(a?.uri || '')}">${nftArt(id)}</span><strong>${esc(a?.name || C.short(s.asset))}</strong>
      <span class="mut sm">${s.listed ? 'listed: cancel first' : ok ? 'seal #' + Number(s.nonce) : gift ? 'gift waiting to be claimed' : 'seal not in this seed'}</span></button>`;
  }).join('')}</div>` : `<div class="card note">this wallet owns no sealed NFTs on ${C.NET}.</div>`;
  const self = page.txself;
  const link = sel ? `${location.origin}${location.pathname}#/transfer/receive/${sel.asset.toBase58()}` : '';
  const step2 = sel ? `<div class="card pad stack">
      <span class="lab">2 · who gets it</span>
      <div class="row tabs2"><button type="button" class="${self ? 'b2' : 'b1'} sm" data-act="txmode" data-self="0">someone else</button><button type="button" class="${self ? 'b1' : 'b2'} sm" data-act="txmode" data-self="1">my other wallet</button></div>
      ${self ? `<label><span class="lab">your other wallet's address</span><input id="txto" placeholder="solana address" autocomplete="off" spellcheck="false"></label>
        <p class="mut sm">your seed on this browser keeps the seal, so no transfer code is needed. switch Phantom to that wallet afterwards to see it there.</p>`
      : `<div class="stack sm"><span class="mut sm">send the receiver this link. it opens their transfer code for this NFT:</span>
        <div class="row"><code class="code" style="flex:1;min-width:0">${esc(link)}</code><button type="button" class="b2 sm" data-act="copylink" data-link="${esc(link)}">copy link</button></div></div>
        <label><span class="lab">their transfer code</span><input id="txcode" placeholder="paste the code they send back" autocomplete="off" spellcheck="false"></label>`}
      <ol class="flow2">${['sign with seal #' + Number(sel.nonce) + ' in your browser', 'post it on-chain (wallet approval 1)', 'apply it (wallet approval 2)'].map((t, i) => `<li><span class="mark">${i + 1}</span>${t}</li>`).join('')}</ol>
      <div class="row"><button class="b1" type="button" data-act="txsend">send ${esc(assets.get(pick)?.name || C.short(sel.asset))}</button></div>
      <p class="mut sm" id="status">&gt; this breaks seal #${Number(sel.nonce)} for good. the NFT moves only after both approvals.</p></div>` : '';
  shell2(`<div class="card pad stack"><span class="lab">1 · pick an NFT</span>${tiles}</div>${step2}`);
};
async function doTxSend() {
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet first');
    const asset = new PublicKey(page.txpick);
    const s = await C.fetchSeal(asset);
    const n = Number(s.nonce);
    let newOwner, nextSeal;
    if (page.txself) {
      try { newOwner = new PublicKey($('#txto').value.trim()); } catch { throw new Error('that is not a solana address'); }
      nextSeal = await V.sealKey(asset, n + 1);
    } else ({ wallet: newOwner, seal: nextSeal } = parseTcode($('#txcode').value));
    if (newOwner.equals(me)) throw new Error('that is this wallet. pick another wallet to send to.');
    const action = { kind: 'transfer', newOwner, nextSeal };
    if (hex(nextSeal) === hex(s.currentSeal)) throw new Error('that code is the seal this NFT already has. ask the receiver for a fresh transfer code.');
    const sealAddr = C.sealPda(asset);
    const intentAddr = C.intentPda(sealAddr, me);
    // One seal, one message: if this seal already signed an action that is posted on-chain,
    // the only safe move is to finish THAT action. Never close it and sign a different one.
    const live = await C.liveIntent(sealAddr, s.nonce);
    if (live) { await finishLive(live, s, asset, me, say); page.txpick = null; return rerender(); }
    const existing = await C.conn.getAccountInfo(intentAddr);
    if (existing) {
      const it = C.decodeIntent(existing.data, intentAddr);
      if (it && it.nonce !== s.nonce) { say('clearing an old unfinished action…'); await Wl.send([C.ixCloseIntent(me, intentAddr, me, sealAddr)], [], say); }
      else if (it) throw new Error('this NFT has an unfinished signed action. open its page and finish it there.');
    }
    say('signing with seal #' + n + ' in your browser…');
    const sig = await V.signAction(C.PROGRAM_ID, asset, n, action);
    say('step 1 of 2: posting the signed action…');
    await Wl.send([C.ixStage(me, asset, s.nonce, action, sig)], [], (t) => say('step 1 of 2: ' + t));
    say('step 2 of 2: moving it…');
    await Wl.send([C.ixExecute(me, me, s, newOwner, me)], [], (t) => say('step 2 of 2: ' + t));
    toast(`sent to ${C.short(newOwner)}. seal #${n} is broken for good.`);
    page.txpick = null; rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}

// Finish an action the current seal already signed and posted, exactly as it was signed.
async function finishLive(it, s, asset, me, say) {
  const what = it.action.kind === 'transfer'
    ? (it.action.newOwner.equals(me) ? 'cancel the listing' : 'send to ' + C.short(it.action.newOwner))
    : 'list for ' + C.sol(it.action.priceLamports) + ' SOL';
  say(`seal #${Number(s.nonce)} already signed an action: ${what}. a seal signs once, so finishing that one…`);
  const to = it.action.kind === 'transfer' ? it.action.newOwner : asset;
  await Wl.send([C.ixExecute(me, it.payer, s, to, me)], [], say);
  toast(`finished the earlier signed action (${what}). seal #${Number(s.nonce)} is broken for good.`);
}
// Two-step seal action with leftover-intent handling.
async function sealAction(kind) {
  const { s, asset } = page;
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const me = Wl.pubkey(); if (!me) throw new Error('connect a wallet first');
    const fresh = await C.fetchSeal(asset);
    if (fresh.nonce !== s.nonce) throw new Error('this NFT moved on since you loaded it. refresh.');
    const n = Number(s.nonce);
    let action, newOwner;
    if (kind === 'send') {
      const codeIn = $('#code').value.trim();
      if (codeIn.includes(':')) { const t = parseTcode(codeIn); newOwner = t.wallet; $('#to').value = newOwner.toBase58(); }
      else newOwner = new PublicKey($('#to').value.trim());
      const code = codeIn.includes(':') ? parseTcode(codeIn).seal : bs58lib.decode(codeIn);
      if (code.length !== C.SEAL_LEN) throw new Error('the receive code should be 41 bytes. ask the recipient to copy it again.');
      if (newOwner.equals(me)) throw new Error('to keep it, use cancel or leave it. sending to yourself needs no receive code.');
      action = { kind: 'transfer', newOwner, nextSeal: code };
    } else if (kind === 'cancel') {
      newOwner = me;
      action = { kind: 'transfer', newOwner: me, nextSeal: await V.sealKey(asset, n + 1) };
    } else if (kind === 'list') {
      const priceLamports = C.toLamports($('#price').value);
      if (priceLamports <= 0n) throw new Error('price must be above 0');
      newOwner = asset;
      action = { kind: 'list', priceLamports, fallbackSeal: await V.sealKey(asset, n + 1) };
    }
    const sealAddr = C.sealPda(asset);
    const intentAddr = C.intentPda(sealAddr, me);
    const nx = action.kind === 'transfer' ? action.nextSeal : action.fallbackSeal;
    if (hex(nx) === hex(fresh.currentSeal)) throw new Error('that code is the seal this NFT already has. ask the receiver for a fresh code.');
    // One seal, one message: finish what this seal already signed (posted by any wallet), as it was signed.
    const live = await C.liveIntent(sealAddr, s.nonce);
    if (live) { await finishLive(live, s, asset, me, say); page.act = null; return rerender(); }
    const existing = await C.conn.getAccountInfo(intentAddr);
    if (existing) {
      const it = C.decodeIntent(existing.data, intentAddr);
      if (it && it.nonce !== s.nonce) { say('clearing an old unfinished action…'); await Wl.send([C.ixCloseIntent(me, intentAddr, me, sealAddr)], [], say); }
      else if (it) throw new Error('this NFT has an unfinished signed action that could not be read. do not sign again; ask for help.');
    }
    say('signing with seal #' + n + ' in your browser…');
    const sig = await V.signAction(C.PROGRAM_ID, asset, n, action);
    say('step 1 of 2: posting the signed action…');
    await Wl.send([C.ixStage(me, asset, s.nonce, action, sig)], [], (t) => say('step 1 of 2: ' + t));
    say('step 2 of 2: applying it…');
    await Wl.send([C.ixExecute(me, me, s, newOwner, me)], [], (t) => say('step 2 of 2: ' + t));
    done();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
  function done() { toast('done. seal #' + Number(s.nonce) + ' is broken for good.'); page.act = null; rerender(); }
}
async function doClaim() {
  const { s, a } = page;
  const st = $('#cstatus'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    if (!Wl.pubkey()) throw new Error('connect a wallet first. claiming costs only a network fee.');
    const ixs = page.poolOpen && page.poolHere.waiting > 0n ? [C.ixDistributePool(page.launchAcc.address)] : [];
    await Wl.send([...ixs, C.ixClaimRewards(Wl.pubkey(), s, a.owner)], [], say);
    toast('claimed. the SOL went to the owner.'); rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
function readMintRules(startVal, perVal) {
  const perWallet = Number(perVal || 0);
  if (!Number.isInteger(perWallet) || perWallet < 0 || perWallet > 65535) throw new Error('max per wallet must be a whole number (0 = no limit)');
  let startTs = 0;
  if (startVal) { startTs = Math.floor(new Date(startVal).getTime() / 1000); if (!(startTs > 0)) throw new Error('pick a valid start time'); }
  return { startTs, perWallet };
}
const localInput = (ts) => { if (!ts) return ''; const d = new Date(ts * 1000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
// publish the list (arweave) -> { root, uri }
async function publishAllowlist(entries, say) {
  const t = await AL.build(entries);
  say('publishing the allowlist…');
  const data = new TextEncoder().encode(AL.toJson(entries, t.root));
  // the list always goes to arweave: small, free there, kept for good
  const warn = await checkFree([{ name: 'allowlist.json', size: data.length }], false); if (warn) throw new Error(warn);
  const ids = await AW.uploadAll(AWC, [{ name: 'allowlist.json', data, type: 'application/json' }], { say, pay: payStorage });
  return { root: t.root, uri: awUrl(ids.get('allowlist.json')) };
}
async function doSetAllowlist(off) {
  const L = page.launch;
  const st = $('#alstatus'); const say = (t) => { if (st) st.textContent = t; };
  try {
    if (off) {
      await Wl.send([C.ixSetAllowlist(Wl.pubkey(), L.address, new Uint8Array(32), 0, 0n, '')], [], say);
      snap = null; toast('allowlist turned off.'); return rerender();
    }
    const per = Number($('#alper2').value || 1);
    if (!Number.isInteger(per) || per < 1 || per > 65535) throw new Error('mints per wallet must be at least 1');
    const p = AL.parse($('#alnew').value, per);
    if (p.bad.length) throw new Error(`${p.bad.length} line${p.bad.length > 1 ? 's are' : ' is'} not a wallet: ${p.bad[0].slice(0, 30)}`);
    if (!p.entries.length) throw new Error('paste at least one wallet');
    const startTs = $('#alstart2').value ? Math.floor(new Date($('#alstart2').value).getTime() / 1000) : 0;
    if (L.startTs * 1000 <= Date.now()) throw new Error('set the public start time in the future first (mint rules above)');
    if (startTs && startTs >= L.startTs) throw new Error('the allowlist has to open before the public start');
    const price = C.toLamports($('#alprice2').value || '0');
    const { root, uri } = await publishAllowlist(p.entries, say);
    say('confirm in your wallet…');
    await Wl.send([C.ixSetAllowlist(Wl.pubkey(), L.address, root, startTs, price, uri)], [], say);
    snap = null; toast(`allowlist saved: ${p.entries.length} wallets.`); rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}
async function doSetMintRules() {
  const L = page.launch;
  try {
    const r = readMintRules($('#mrstart').value, $('#mrper').value);
    await Wl.send([C.ixSetMintRules(Wl.pubkey(), L.address, r.startTs, r.perWallet)], [], () => {});
    snap = null; toast('mint rules saved.'); rerender();
  } catch (e) { toast(errText(e), 'err'); }
}
async function doSetPrice() {
  const L = page.launch;
  try {
    const v = ($('#newprice').value || '').trim();
    if (!v) throw new Error('type the new price in SOL');
    const p = C.toLamports(v);
    if (p === BigInt(L.priceLamports)) throw new Error('the price is already ' + C.sol(L.priceLamports) + ' SOL');
    if (p > BigInt(L.priceLamports)) throw new Error('the price can only go down. it is ' + C.sol(L.priceLamports) + ' SOL now: type a lower price.');
    const old = BigInt(L.priceLamports);
    if ((p === 0n || p * 2n < old) && ($('#pricecf')?.value || '').trim().toLowerCase() !== 'lower')
      throw new Error('that cuts the price from ' + C.sol(old) + ' to ' + C.sol(p) + ' SOL' + (p === 0n ? ' (free)' : ', more than half') + '. it can never go back up. type "lower" in the second box to do it.');
    if (!confirmText('lower the mint price from ' + C.sol(old) + ' to ' + C.sol(p) + ' SOL? this can\'t be undone: the price can never be raised back.')) return;
    await Wl.send([C.ixSetPrice(Wl.pubkey(), L.address, p)], [], () => {});
    snap = null; toast('price lowered to ' + C.sol(p) + ' SOL.'); rerender();
  } catch (e) { toast(errText(e), 'err'); }
}
async function doBuy() {
  const { s, asset, launchAcc, platform } = page;
  const st = $('#status'); const say = (t) => { if (st) st.textContent = '> ' + t; };
  try {
    const fresh = await C.fetchSeal(asset);
    if (!fresh.listed || fresh.nonce !== s.nonce) throw new Error('the listing changed. refresh.');
    { // the sale pays the seller, the creator, the holders' pool and the platform fee wallets
      const price = BigInt(fresh.priceLamports), L = launchAcc;
      const platformCut = price * BigInt(platform.saleFeeBps) / 10000n, royalty = price * BigInt(L.royaltyBps) / 10000n;
      const holders = royalty * BigInt(L.holderShareBps) / 10000n, dev = platformCut * BigInt(platform.treasuryShareBps) / 10000n;
      const bad = await C.emptyPayeeProblem([[fresh.seller, Number(price - platformCut - royalty), 'seller'], [L.creator, Number(royalty - holders), 'creator'], [platform.buyback, Number(platformCut - dev), 'rewards pool'], [platform.treasury, Number(dev), 'platform fee']]);
      if (bad) throw new Error(bad);
    }
    const mySeal = await V.sealKey(asset, Number(s.nonce) + 1);
    const bix = C.ixBuy(Wl.pubkey(), s, launchAcc, platform, s.priceLamports, mySeal);
    // the resale fee waiver follows the SELLER's vault
    const wx = await QT.waiverAccounts(s.seller, platform.saleFeeBps);
    await Wl.send([wx.length && Wl.fits([QT.withAccounts(new C.TransactionInstruction({ ...bix, keys: [...bix.keys] }), wx)]) ? QT.withAccounts(bix, wx) : bix], [], say);
    toast('bought. your seal #' + (Number(s.nonce) + 1) + ' now guards it.'); page.act = null; rerender();
  } catch (e) { say(errText(e)); toast(errText(e), 'err'); }
}

// ---------- events ----------
let pendingScroll = null;
document.addEventListener('click', async (ev) => {
  const sc = ev.target.closest('[data-scroll]');
  if (sc) { pendingScroll = sc.dataset.scroll; if ((location.hash || '#/') === sc.getAttribute('href')) { ev.preventDefault(); document.getElementById(pendingScroll)?.scrollIntoView({ behavior: 'smooth' }); pendingScroll = null; } return; }
  const b = ev.target.closest('[data-act]'); if (!b || b.closest('#modal')) return;
  const a = b.dataset.act;
  const s = page;
  if (a[0] === 'q' && await QT.onClick(a, b, qctx)) return;
  if (a === 'wallet') return walletButton();
  if (a === 'mintal') { s.mintAl = true; try { return await doMint(); } finally { s.mintAl = false; } }
  if (a === 'setal') return doSetAllowlist(false);
  if (a === 'aloff') return doSetAllowlist(true);
  if (a === 'newseed') { await V.sealReady(); s.words = V.seal.new_seed_words(); s.step = 'words'; s.shown = false; s.c1 = s.c2 = s.c3 = false; return rerender(); }
  if (a === 'restore') { s.step = 'restore'; return rerender(); }
  if (a === 'back-intro') { s.step = 'intro'; return rerender(); }
  if (a === 'reveal') { s.shown = true; return rerender(); }
  if (a === 'toquiz') { s.quiz = makeQuiz(s.words); s.step = 'quiz'; return rerender(); }
  if (a === 'towords') { s.step = 'words'; return rerender(); }
  if (a === 'pick' && s.quiz) { const q = s.quiz[Number(b.dataset.q)]; q.pick = b.dataset.w; return rerender(); }
  if (a === 'tolock') { s.step = V.hasVault() ? 'done' : 'lock'; if (V.hasVault()) { V.markBackedUp(); } return rerender(); }
  if (a === 'forget') {
    if (confirmText('remove this browser\'s encrypted seed? you can only get it back from your paper.')) { V.forget(); page = {}; rerender(); }
    return;
  }
  if (a === 'mint') return doMint();
  if (a === 'again') { page.minted = null; page.mintedAll = null; page.mintedNote = ''; return rerender(); }
  if (a === 'mintn') { page.mintN = Number(b.dataset.n) || 1; return rerender(); }
  if (['send', 'list', 'cancel', 'buy'].includes(a)) { page.act = a; return rerender(); }
  if (a === 'stop') { page.act = null; return rerender(); }
  if (a === 'go') return page.act === 'buy' ? doBuy() : sealAction(page.act);
  if (a === 'sort') { page.sort = b.dataset.s; return rerender(); }
  if (a === 'exf') { page.exf = b.dataset.f; document.querySelectorAll('[data-act=exf]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); return drawExplore(); }
  if (a === 'preview') return doPreview();
  if (a === 'reveal') return doReveal();
  if (a === 'revealup') return doRevealUp();
  if (a === 'revealbak') return doRevealBak();
  if (a === 'revealall') return doRevealAll();
  if (a === 'finalizerev') return doFinalizeReveal();
  if (a === 'claim') return doClaim();
  if (a === 'setrules') return doSetMintRules();
  if (a === 'setprice') return doSetPrice();
  if (a === 'revealone') return doRevealAll(page.s);
  if (a === 'verifyprov') return doVerifyProv();
  if (a === 'reload') return location.reload();
  if (a === 'txpick') { page.txpick = b.dataset.id; return rerender(); }
  if (a === 'txmode') { page.txself = b.dataset.self === '1'; return rerender(); }
  if (a === 'flashx') { flash = null; const f = $('#flash'); if (f) f.outerHTML = flashHtml(); return; }
  if (a === 'txsend') return doTxSend();
  if (a === 'giftpick') { page.gpick = b.dataset.id; page.gmade = null; return rerender(); }
  if (a === 'giftmake') return doGiftMake();
  if (a === 'giftback') return doGiftBack(b.dataset.id);
  if (a === 'giftclaim') return doGiftClaim();
  if (a === 'copyseed') {
    const w = page.words; if (!w) return;
    try {
      await navigator.clipboard.writeText(w);
      toast('copied. paste only into a password manager. clipboard clears in 60s.');
      clearTimeout(window.__seedClip);
      window.__seedClip = setTimeout(async () => { try { if ((await navigator.clipboard.readText().catch(() => w)) === w) await navigator.clipboard.writeText(''); } catch {} }, 60000);
    } catch { toast('copy failed. write the words on paper.'); }
    return;
  }
  if (a === 'copyaddr') { try { await navigator.clipboard.writeText(b.dataset.link); toast('address copied.'); } catch { toast('copy it by hand: select the address and copy.'); } return; }
  if (a === 'copytx' || a === 'copylink') {
    const text = a === 'copytx' ? $('#txcode').textContent : b.dataset.link;
    try { await navigator.clipboard.writeText(text); toast(a === 'copytx' ? 'transfer code copied.' : 'link copied.'); } catch { toast('copy it by hand: select the text and copy.'); }
    return;
  }
});
// A two-click confirm without browser dialogs.
let armed = 0;
function confirmText(msg) {
  if (Date.now() - armed < 6000) { armed = 0; return true; }
  armed = Date.now(); toast(msg + ' click again to confirm.'); return false;
}
document.addEventListener('change', (ev) => {
  const lf = ev.target.closest('form[data-form=launch]');
  if (lf && ['mode', 'src', 'kind', 'stor', 'ipfsprov'].includes(ev.target.name)) { syncLaunch(lf); return; }
  if (lf && ['upfolder', 'folder', 'upimg', 'upph'].includes(ev.target.name)) { onArtPicked(lf, ev.target); return; }
  if (ev.target.name === 'revfile') { onRevFile(ev.target); return; }
  if (ev.target.id === 'exs') { page.exs = ev.target.value; drawExplore(); return; }
  const c = ev.target.closest('[data-chk]'); if (!c) return;
  page['c' + c.dataset.chk] = c.checked; rerender();
});
document.addEventListener('input', (ev) => { if (ev.target.id === 'exq') { page.exq = ev.target.value; drawExplore(); } });
document.addEventListener('submit', async (ev) => {
  const f = ev.target.closest('form[data-form]'); if (!f) return;
  ev.preventDefault();
  const k = f.dataset.form;
  try {
    if (k === 'unlock') return handleUnlock(f);
    if (k === 'rxlookup') { page.rxasset = f.nft.value.trim(); return rerender(); }
    if (k === 'claimlink') { const v = f.link.value.trim(); if (!GF.parseClaim(v)) throw new Error("that isn't a whole gift link. ask the sender to copy it again."); location.hash = '#' + v.slice(v.indexOf('#') + 1); return; }
    if (k === 'resume') { page.words = await V.unlock(f.pw.value); page.step = 'words'; page.shown = false; return rerender(); }
    if (k === 'restore') {
      const words = f.words.value.trim().toLowerCase().split(/\s+/).join(' ');
      await V.save(words, f.pw.value); V.markBackedUp(); page.step = 'done'; toast('seed restored and unlocked.'); return rerender();
    }
    if (k === 'lock') {
      if (f.pw.value !== f.pw2.value) throw new Error('the two passwords differ');
      await V.save(page.words, f.pw.value); V.markBackedUp(); page.words = null; page.step = 'done'; return rerender();
    }
    if (k === 'launch') return doLaunch(f);
  } catch (e) { toast(errText(e), 'err'); }
});

// live devnet slot in the spec strip (real data, every 4 s while the tab is visible)
let lastSlot = 0;
async function tickSlot() {
  if (document.visibilityState === 'visible') { try { lastSlot = await C.conn.getSlot(); } catch { /* ignore */ } }
  const el = document.getElementById('slot'); if (el && lastSlot) el.textContent = lastSlot.toLocaleString('en-US');
  setTimeout(tickSlot, 4000);
}
tickSlot();
// hex "decode" effect for elements marked data-scr
new MutationObserver(() => {
  document.querySelectorAll('[data-scr]').forEach((el) => {
    el.removeAttribute('data-scr');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const spans = [...el.querySelectorAll('.hexv span')]; const finals = spans.map((x) => x.textContent); let f = 0;
    const H = '0123456789abcdef';
    const step = () => { f++; spans.forEach((x, i) => { const t = finals[i]; const k = Math.floor((t.length * f) / 18); x.textContent = t.slice(0, k) + Array.from({ length: t.length - k }, () => H[Math.random() * 16 | 0]).join(''); }); if (f < 18) setTimeout(step, 45); };
    step();
  });
}).observe(document.getElementById('app'), { childList: true, subtree: true });
// keep the slot shown after re-renders
new MutationObserver(() => { const el = document.getElementById('slot'); if (el && lastSlot && el.textContent === '…') el.textContent = lastSlot.toLocaleString('en-US'); }).observe(document.getElementById('app'), { childList: true });

// ---------- router ----------
async function rerender() {
  const [, name = '', arg] = (location.hash || '#/').split('/');
  const fn = P[name || 'home'] || P.home;
  try { await fn(arg && decodeURIComponent(arg)); }
  catch (e) { render(`<div class="narrow stack"><h1 class="wm">couldn't reach ${C.NET}</h1><p class="mut">${esc(errText(e))}</p><button class="b2" data-act="reload">try again</button></div>`); }
}
window.addEventListener('hashchange', () => { page = {}; if (!pendingScroll) window.scrollTo(0, 0); rerender(); });
let lastAddr = null;
Wl.onWallet((st) => {
  const a = st.account?.address || null;
  if (lastAddr && a && a !== lastAddr) toast(`switched to wallet ${C.short(new PublicKey(a))}`);
  lastAddr = a;
  rerender();
});
Wl.autoConnect();
V.sealReady().catch(() => toast('the seal engine failed to load in this browser.', 'err'));
rerender();
