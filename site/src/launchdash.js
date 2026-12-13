import { LINK_KINDS, readLinks } from './links.js';
// Launch page as a dashboard: step rail, one panel at a time, live preview card.
// UI only. Field names match what doLaunch() in app.js reads, plus new ones for
// cover art, holder share and mint rules (see opts()).
import { grid, artPal } from './art.js';
import * as AL from './allowlist.js';
import * as IPFS from './ipfs.js';
const HSP = !!((globalThis.QUMINT_CONFIG || {}).features || {}).setPrice;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (s, r = document) => r.querySelector(s);
const num = (v, d = 0) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : d; };
const solf = (x) => { if (!Number.isFinite(x)) return '—'; const r = x >= 100 ? x.toFixed(1) : x >= 1 ? x.toFixed(3) : x.toFixed(4); return r.replace(/\.?0+$/, '') || '0'; };
const pctf = (x) => (Math.round(x * 100) / 100).toString();

export const arNote = (ctx) => `files go to arweave and stay there for good. up to 100 KB per file is free${ctx.isMainnet ? '; bigger files are paid in SOL in one transaction.' : ' (testnet limit).'}`;
export const ipfsNote = (p) => `files are pinned to <strong>your own ${p.label} account</strong> (${p.free}), not paid by qumint. they stay online only while that account keeps them pinned: if you delete them or stop paying, your NFTs lose their art. arweave is paid once and kept for good. your key goes only to ${p.label}, never to qumint. <a href="${p.keys}" target="_blank" rel="noopener">get a ${p.label} key ↗</a>`;
export const STEPS = [
  ['type', 'collection'],
  ['art', 'art'],
  ['price', 'price & supply'],
  ['fees', 'fees & holders'],
  ['rules', 'mint rules'],
  ['review', 'review & launch'],
];
export const TRADE_FEE_MAX = 25;

export const css = `<style id="lx-css">
.lx{display:grid;grid-template-columns:200px minmax(0,1fr) 340px;gap:20px;align-items:start}
.lx-top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 24px;margin:0 0 22px}
.lx-top h1{font-size:clamp(24px,2.6vw,32px)}
.lx-crumb{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#A6A3C4}.lx-crumb a{color:#A6A3C4;text-decoration:none}.lx-crumb b{color:#7FD8B4;font-weight:500}
.lx-meter{display:flex;align-items:center;gap:12px;font-size:13px;color:#A6A3C4}.lx-meter .bar{width:160px}
.lx-rail{position:sticky;top:16px;display:flex;flex-direction:column;gap:6px;padding:10px}
.lx-step{display:grid;grid-template-columns:28px 1fr;gap:2px 10px;align-items:center;width:100%;text-align:left;padding:10px;border-radius:12px;border:1px solid transparent;background:none;color:#C9C6E2;font:500 14px 'JetBrains Mono',monospace;cursor:pointer}
.lx-step:hover{background:rgba(226,224,242,.05)}
.lx-step .n{grid-row:span 2;display:grid;place-items:center;width:28px;height:28px;border-radius:50%;border:1px solid rgba(165,143,224,.4);font-size:12px;font-weight:700}
.lx-step small{font-size:11px;color:#8E8BAE;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lx-step.on{background:rgba(165,143,224,.14);border-color:rgba(165,143,224,.35);color:#fff}
.lx-step.on .n{background:#A58FE0;border-color:#A58FE0;color:#13142A}
.lx-step.ok .n{background:rgba(127,216,180,.15);border-color:rgba(127,216,180,.6);color:#7FD8B4}
.lx-step.on.ok .n{background:#7FD8B4;color:#13142A}
.lx-step.warn .n{border-color:#E0B98F;color:#E0B98F}
.lx-main{min-width:0}
.lx-panel{padding:26px;min-height:520px;display:flex;flex-direction:column;gap:18px}
.lx-panel>header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding-bottom:14px;border-bottom:1px solid rgba(165,143,224,.16)}
.lx-panel>header h2{font-size:20px}
.lx-panel .foot{margin-top:auto;display:flex;justify-content:space-between;gap:12px;padding-top:16px;border-top:1px solid rgba(165,143,224,.16)}
.lx-tiles{display:grid;grid-template-columns:1fr;gap:10px}
.lx-tile{position:relative;display:grid;grid-template-columns:48px 1fr;gap:2px 14px;align-items:center;padding:14px 16px;border-radius:14px;border:1px solid rgba(165,143,224,.22);background:rgba(19,20,42,.45);cursor:pointer;transition:border-color .15s,background .15s}
.lx-tile:hover{border-color:rgba(165,143,224,.5)}
.lx-tile input{position:absolute;opacity:0;pointer-events:none}
.lx-tile:has(input:checked){border-color:#7FD8B4;background:rgba(127,216,180,.07);box-shadow:0 0 0 1px rgba(127,216,180,.35) inset}
.lx-tile:has(input:focus-visible){outline:2px solid #7FD8B4;outline-offset:2px}
.lx-tile .ic{grid-row:span 2;width:48px;height:48px;border-radius:10px;overflow:hidden}.lx-tile .ic .px,.lx-drop .th .px{width:100%;height:100%}
.lx-tile .rec{position:absolute;right:10px;top:10px;font-size:10px;letter-spacing:.06em;text-transform:uppercase;padding:2px 7px;border-radius:6px;background:rgba(127,216,180,.15);color:#7FD8B4}
.lx-tile strong{font-size:14px;padding-right:110px}.lx-tile span.mut{font-size:12px;line-height:1.5}
.lx-seg{display:inline-flex;padding:4px;border-radius:12px;background:rgba(19,20,42,.6);border:1px solid rgba(165,143,224,.22);gap:4px;flex-wrap:wrap}
.lx-seg label{position:relative;cursor:pointer}
.lx-seg input{position:absolute;opacity:0;pointer-events:none}
.lx-seg span{display:block;padding:8px 14px;border-radius:9px;font-size:13px;color:#A6A3C4}
.lx-seg input:checked+span{background:rgba(165,143,224,.22);color:#fff}
.lx-seg input:focus-visible+span{outline:2px solid #7FD8B4}
.lx-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.lx-three{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.lx-drop{position:relative;display:flex;align-items:center;gap:14px;padding:14px;border-radius:14px;border:1px dashed rgba(165,143,224,.45);background:rgba(19,20,42,.4);cursor:pointer;min-height:84px;transition:border-color .15s,background .15s}
.lx-drop:hover,.lx-drop.drag{border-color:#7FD8B4;background:rgba(127,216,180,.05)}
.lx-drop input[type=file]{position:absolute;inset:0;opacity:0;cursor:pointer;margin:0;width:100%}
.lx-drop .th{flex:none;width:56px;height:56px;border-radius:10px;overflow:hidden;background:#1B1C3A;display:grid;place-items:center;color:#A58FE0;font-size:22px}
.lx-drop .th img{width:100%;height:100%;object-fit:cover}
.lx-drop .tx{display:flex;flex-direction:column;gap:2px;min-width:0}.lx-drop .tx b{font-size:14px}.lx-drop .tx small{font-size:12px;color:#A6A3C4;overflow:hidden;text-overflow:ellipsis}
.lx-drop.has{border-style:solid;border-color:rgba(127,216,180,.5)}
.lx-field{display:flex;flex-direction:column;gap:6px}.lx-field input,.lx-field textarea{margin-top:0}
.lx-help{font-size:12px;color:#8E8BAE;line-height:1.55}
.lx-help.bad{color:#E8A0B4}.lx-al2{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;align-items:start}.lx-al2 label,.lx-alw{display:flex;flex-direction:column;gap:6px;min-width:0}.lx-al2 input{width:100%;box-sizing:border-box}.lx-tog>div{flex:1;min-width:0}.lx-al2,.lx-alw,.lx-tog .more>p{flex:1 1 100%}.lx-alw textarea{width:100%;box-sizing:border-box;align-self:stretch}.lx textarea{width:100%;font:12px/1.5 "JetBrains Mono",monospace;resize:vertical}
.lx-chips{display:flex;flex-wrap:wrap;gap:6px}
.lx-chips button{font:500 12px 'JetBrains Mono',monospace;padding:5px 10px;border-radius:8px;border:1px solid rgba(165,143,224,.3);background:none;color:#C9C6E2;cursor:pointer}
.lx-chips button:hover{border-color:#7FD8B4;color:#7FD8B4}
.lx-step2{display:flex;align-items:stretch;border:1px solid rgba(165,143,224,.3);border-radius:10px;overflow:hidden;background:rgba(19,20,42,.7)}
.lx-step2 input{border:0;border-radius:0;margin:0;text-align:center;background:none;min-width:0}
.lx-step2 button{flex:none;width:44px;border:0;background:rgba(226,224,242,.05);color:#E2E0F2;font:700 18px 'JetBrains Mono',monospace;cursor:pointer}
.lx-step2 button:hover{background:rgba(165,143,224,.2)}
.lx-range{display:flex;flex-direction:column;gap:8px}
.lx-range .between b{font-size:20px;color:#fff;display:flex;align-items:baseline;gap:2px}
.lx-num{width:5.2ch;font:inherit;font-size:20px;font-weight:700;color:#fff;text-align:right;background:rgba(226,224,242,.06);border:1px solid rgba(226,224,242,.14);border-radius:8px;padding:2px 6px;-moz-appearance:textfield}
.lx-num::-webkit-inner-spin-button,.lx-num::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.lx-num:focus{outline:none;border-color:#7FD8B4}
.lx-badge{flex:none;align-self:flex-start;font-size:11px;letter-spacing:.04em;text-transform:lowercase;color:#7FD8B4;border:1px solid rgba(127,216,180,.45);border-radius:99px;padding:3px 9px;margin-top:2px;white-space:nowrap}
input[type=range].lx-r{-webkit-appearance:none;appearance:none;width:100%;height:6px;padding:0;margin:6px 0;border:0;border-radius:99px;background:linear-gradient(90deg,#A58FE0 0,#7FD8B4 var(--p,0%),rgba(226,224,242,.1) var(--p,0%))}
input[type=range].lx-r::-webkit-slider-thumb{-webkit-appearance:none;width:20px;height:20px;border-radius:50%;background:#E2E0F2;border:3px solid #7FD8B4;cursor:pointer;box-shadow:0 0 12px rgba(127,216,180,.4)}
input[type=range].lx-r::-moz-range-thumb{width:16px;height:16px;border-radius:50%;background:#E2E0F2;border:3px solid #7FD8B4;cursor:pointer}
.lx-split{display:flex;height:34px;border-radius:10px;overflow:hidden;font-size:11px;font-weight:700}
.lx-split i{display:flex;align-items:center;justify-content:center;font-style:normal;min-width:0;overflow:hidden;white-space:nowrap;transition:flex-basis .2s}
.lx-split .c{background:#7FD8B4;color:#13142A}.lx-split .hh{background:#5BB8C4;color:#13142A}.lx-split .t{background:#A58FE0;color:#13142A}.lx-split .bb{background:#6E57C7;color:#E2E0F2}
.lx-legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px;font-size:12px}
.lx-legend span{display:flex;align-items:center;gap:8px}.lx-legend em{flex:none;width:10px;height:10px;border-radius:3px;font-style:normal}
.lx-legend b{margin-left:auto;font-weight:700}
.lx-tog{display:flex;align-items:flex-start;gap:14px;padding:14px;border-radius:12px;border:1px solid rgba(165,143,224,.2);background:rgba(19,20,42,.35)}
.lx-tog .sw{position:relative;flex:none;width:42px;height:24px;margin-top:2px}
.lx-tog .sw input{position:absolute;opacity:0;inset:0;margin:0;width:100%;height:100%;cursor:pointer;z-index:1}
.lx-tog .sw i{position:absolute;inset:0;border-radius:99px;background:rgba(226,224,242,.12);transition:background .15s}
.lx-tog .sw i::after{content:'';position:absolute;left:3px;top:3px;width:18px;height:18px;border-radius:50%;background:#C9C6E2;transition:transform .15s}
.lx-tog .sw input:checked+i{background:#7FD8B4}.lx-tog .sw input:checked+i::after{transform:translateX(18px);background:#13142A}
.lx-tog .sw input:disabled{cursor:not-allowed}
.lx-tog .sw input:focus-visible+i{outline:2px solid #7FD8B4;outline-offset:2px}
.lx-tog>div{flex:1;display:flex;flex-direction:column;gap:6px;min-width:0}
.lx-tog strong{font-size:14px}
.lx-tog .more{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:4px}
.lx-soon{font-size:10px;letter-spacing:.06em;text-transform:uppercase;padding:2px 7px;border-radius:6px;background:rgba(224,185,143,.14);color:#E0B98F;vertical-align:middle;margin-left:6px}
.lx-side{position:sticky;top:16px;display:flex;flex-direction:column;gap:14px}
.lx-pv{padding:14px;display:flex;flex-direction:column;gap:10px;box-shadow:0 0 70px rgba(58,36,99,.45)}
.lx-pv .hd{display:flex;justify-content:space-between;align-items:center;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#A6A3C4}
.lx-pv .hd .dot{color:#7FD8B4}.lx-pv .hd .dot::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;background:#7FD8B4;margin-right:6px;box-shadow:0 0 8px #7FD8B4;animation:lxp 2s ease-in-out infinite}
@keyframes lxp{50%{opacity:.35}}
@media(prefers-reduced-motion:reduce){.lx-pv .hd .dot::before{animation:none}}
.lx-cover{aspect-ratio:1/1}
.lx-cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:2}
.lx-cover .kind{z-index:3}
.lx-pv h3{margin:0;font-size:18px;overflow-wrap:anywhere}
.lx-pv .desc{font-size:12px;color:#A6A3C4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.lx-badges{display:flex;flex-wrap:wrap;gap:6px}.lx-badges .badge{font-size:11px;padding:3px 8px}
.lx-kv{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin:0}
.lx-kv div{padding:7px 8px;min-width:0;border-radius:10px;background:rgba(19,20,42,.55)}
.lx-kv dt{font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#8E8BAE}.lx-kv dd{margin:2px 0 0;font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.lx-kv dt{white-space:nowrap}
.lx-fake{pointer-events:none;opacity:.9}
.lx-next{border-color:rgba(127,216,180,.55);color:#7FD8B4}.lx-next:hover{color:#9AE4C6;border-color:#7FD8B4}
.lx-econ{padding:16px;display:flex;flex-direction:column;gap:10px}
.lx-econ .big{font-size:22px;font-weight:700;color:#7FD8B4}
.lx-go{padding:16px;display:flex;flex-direction:column;gap:10px}
.lx-todo{list-style:none;margin:0;padding:0;display:grid;gap:4px;font-size:12px}
.lx-todo li{display:flex;gap:8px;color:#A6A3C4}.lx-todo li::before{content:'○';color:#E0B98F}.lx-todo li.ok::before{content:'✓';color:#7FD8B4}
.lx-go .b1{width:100%}
.lx-go #status{font-size:12px;color:#A6A3C4;min-height:1em;overflow-wrap:anywhere}
.lx-rev{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.lx-rev div{padding:10px 12px;font-size:13px;border-radius:12px;background:rgba(19,20,42,.5);border:1px solid rgba(165,143,224,.16)}
.lx-rev dt{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8E8BAE}.lx-rev dd{margin:4px 0 0;font-weight:700;overflow-wrap:anywhere}
.lx-rev button{float:right;font:500 11px 'JetBrains Mono',monospace;background:none;border:0;color:#A58FE0;cursor:pointer;padding:0}
.lx .pvgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
@media(max-width:1180px){.lx{grid-template-columns:minmax(0,1fr) 330px}.lx-rail{grid-column:1/-1;position:static;flex-direction:row;overflow-x:auto;padding:6px}.lx-step{grid-template-columns:24px auto;white-space:nowrap;width:auto}.lx-step small{display:none}}
@media(max-width:860px){.lx-legend{grid-template-columns:1fr}.lx-panel>header{flex-direction:column;align-items:flex-start}.lx{grid-template-columns:1fr}.lx-side{position:static}.lx-tiles,.lx-three{grid-template-columns:1fr}.lx-two{grid-template-columns:1fr}.lx-panel{min-height:0;padding:18px}}
</style>`;

const tile = (val, title, text, seed, rec, checked) => `<label class="lx-tile"><input type="radio" name="type" value="${val}"${checked ? ' checked' : ''}>
  ${rec ? '<span class="rec">recommended</span>' : ''}<div class="ic">${grid(seed, 8, artPal)}</div><strong>${title}</strong><span class="mut">${text}</span></label>`;
const drop = (name, title, hint, extra = '') => `<label class="lx-drop" data-drop="${name}"><input type="file" name="${name}" ${extra}><div class="th">+</div><div class="tx"><b>${title}</b><small data-dropnote>${hint}</small></div></label>`;
const stepper = (name, value, attrs = '') => `<div class="lx-step2"><button type="button" data-lxstep="${name}" data-d="-1" aria-label="less">−</button><input name="${name}" value="${value}" inputmode="decimal" ${attrs}><button type="button" data-lxstep="${name}" data-d="1" aria-label="more">+</button></div>`;
const tog = (name, title, text, more = '', { on = false, locked = false, soon = false } = {}) => `<div class="lx-tog"><span class="sw"><input type="checkbox" name="${name}"${on ? ' checked' : ''}${locked ? ' disabled' : ''} aria-label="${esc(title)}"><i></i></span>
  <div><strong>${title}${soon ? '<span class="lx-soon">after launch</span>' : ''}</strong><span class="lx-help">${text}</span>${more ? `<div class="more" data-when="${name}">${more}</div>` : ''}</div></div>`;

// ctx: { isMainnet, net, wallet: bool, platformFeeBps, soon: Set of option names not yet in the program }
export function html(ctx) {
  const soon = (k) => ctx.soon && ctx.soon.has(k);
  const fee = ctx.platformFeeBps != null ? pctf(ctx.platformFeeBps / 100) + '%' : 'the platform fee';
  const panel = (id, title, sub, body, i) => `<section class="card lx-panel" data-panel="${id}"${i ? ' hidden' : ''}>
    <header><div><span class="lab g">step ${i + 1} of ${STEPS.length}</span><h2 class="wm">${title}</h2></div><span class="mut sm">${sub}</span></header>
    ${body}
    <div class="foot">${i ? `<button type="button" class="b2 sm" data-lxgo="${STEPS[i - 1][0]}">← ${STEPS[i - 1][1]}</button>` : '<span></span>'}${i < STEPS.length - 1 ? `<button type="button" class="b2 sm lx-next" data-lxgo="${STEPS[i + 1][0]}">${STEPS[i + 1][1]} →</button>` : ''}</div></section>`;

  const pType = `<div class="lx-field"><span class="lab">collection name · up to 24 characters</span><input name="name" required maxlength="24" placeholder="frost relics" autocomplete="off"></div>
  <div class="lx-field"><span class="lab">description · optional</span><textarea name="desc" rows="3" maxlength="600" placeholder="what the collection is about"></textarea></div>
  <div class="lx-field"><span class="lab">links · optional · shown on your mint page, saved with your art</span>
  <div class="lx-two">${LINK_KINDS.map(([k, label, ph]) => `<input name="s_${k}" placeholder="${label}: ${ph}" autocomplete="off" spellcheck="false" aria-label="${label} link">`).join('')}</div>
  <span class="lx-help" data-o="linkmsg">set at launch: they're stored on arweave with your collection, like the art.</span></div>
  <div class="lx-field"><span class="lab">what are you launching</span>
  <div class="lx-tiles">
    ${tile('hgen', 'generative · hidden reveal', 'every NFT is different. everyone sees one placeholder while minting, then you reveal. nobody can snipe a rare piece.', 'lx-h', true, true)}
    ${tile('gen', 'generative · instant', 'every NFT is different and shows its art the moment it is minted, in order.', 'lx-g', false, false)}
    ${tile('ed', 'edition', 'every NFT is the same art. one image, any supply.', 'lx-e', false, false)}
  </div></div>
  <input type="hidden" name="mode" value="hidden"><input type="hidden" name="kind" value="gen">`;

  const pArt = `<div class="between wrapflex"><div class="lx-seg" role="radiogroup" aria-label="where the art comes from">
    <label><input type="radio" name="src" value="up" checked><span>upload it here</span></label>
    <label><input type="radio" name="src" value="link"><span>i already host it</span></label></div>
    <span class="lx-help" id="upnote">${arNote(ctx)}</span></div>
  <div class="stack sm" data-show="up">
    <div class="lx-field"><span class="lab">where the files are stored</span>
    <div class="lx-seg" role="radiogroup" aria-label="where the files are stored">
      <label><input type="radio" name="stor" value="ar" checked><span>arweave · permanent</span></label>
      <label><input type="radio" name="stor" value="ipfs"><span>ipfs · your own pinning key</span></label></div></div>
    <div class="stack sm lx-ipfs" data-show="ipfs" hidden>
      <div class="lx-seg" role="radiogroup" aria-label="pinning service">${Object.entries(IPFS.PROVIDERS).map(([k, p], i) => `<label><input type="radio" name="ipfsprov" value="${k}"${i === 0 ? ' checked' : ''}><span>${p.label}</span></label>`).join('')}</div>
      <input name="ipfskey" type="password" placeholder="paste your pinata JWT" autocomplete="off" spellcheck="false">
      <label class="row sm" style="gap:8px;align-items:center"><input type="checkbox" name="ipfsremember"><span class="mut sm">remember this key in this browser (you need it again to reveal a hidden collection)</span></label>
      <p class="lx-help" id="ipfsnote"></p>
    </div>
    <div class="lx-two">
      <div data-show="gen">${drop('upfolder', 'your generated folder', 'images + 1.json, 2.json… (+ collection.json)', 'webkitdirectory multiple')}</div>
      <div data-show="ed">${drop('upimg', 'the image', 'png, jpg, gif, webp or mp4', 'accept="image/*,video/mp4"')}</div>
      <div data-show="hidden">${drop('upph', 'placeholder image', 'what everyone sees until the reveal', 'accept="image/*,video/mp4"')}</div>
      <div>${drop('cover', 'collection image · optional', 'shown on your mint page and launch card. default: ' + '<span data-coverdef>first NFT</span>', 'accept="image/*"')}</div>
    </div>
    <p class="lx-help" data-show="gen">no folder yet? <a href="#/generate">build one from your trait layers →</a></p>
    <p class="lx-help" data-show="gen">pick the folder your generator made. each json's <code>"image"</code> can just be the file name, like <code>"1.png"</code>. we upload the images, fill in their real links, then the jsons. NFT #1 gets 1.json, and so on, in mint order.</p>
    <p class="lx-help" data-show="hidden">the images go up now, but nobody can tell which NFT gets which until the reveal shuffles them. the jsons stay in this browser, plus a backup file you download.</p>
  </div>
  <div class="stack sm" data-show="link" hidden>
    <p class="lx-help"><strong>generative:</strong> a folder link ending in <code>/</code> with <code>collection.json</code>, <code>1.json</code>, <code>2.json</code>… · <strong>edition:</strong> one link to a json or image. <span id="urilab"></span></p>
    <div class="row" style="flex-wrap:nowrap"><input name="uri" maxlength="200" placeholder="https://arweave.net/…/  or  ipfs://…/" autocomplete="off" spellcheck="false" style="margin:0"><button class="b2 sm" type="button" data-act="preview">preview</button></div>
    <span class="lx-help" id="pvnote">https://, ipfs:// or ar:// only. use permanent hosting.</span>
    <div id="preview" class="pvgrid"></div>
    <div data-show="hidden">${drop('folder', 'your finished folder (stays on your computer)', 'we hash 1.json…N.json and lock that fingerprint on-chain', 'webkitdirectory multiple')}</div>
  </div>
  <span class="lx-help" id="provnote"></span>`;

  const pPrice = `<div class="lx-two">
    <div class="lx-field"><span class="lab">mint price · SOL</span>${stepper('price', '0.01', 'required data-stepv="0.01"')}
      <div class="lx-chips" data-chips="price">${['0', '0.01', '0.05', '0.1', '0.25', '0.5', '1'].map((v) => `<button type="button" data-v="${v}">${v === '0' ? 'free' : v}</button>`).join('')}</div></div>
    <div class="lx-field"><span class="lab">supply</span>${stepper('supply', '100', 'required inputmode="numeric" data-stepv="1"')}
      <div class="lx-chips" data-chips="supply">${['10', '100', '333', '1000', '5000'].map((v) => `<button type="button" data-v="${v}">${v}</button>`).join('')}</div>
      <span class="lx-help" data-show="gen">set from your folder when you pick it. it can't be more than the NFTs in the folder.</span></div>
  </div>
  <div class="card pad lx-earn">
    <div class="between wrapflex"><span class="lab">if it sells out</span><span class="mut sm">platform fee on mints: ${fee}</span></div>
    <div class="lx-three">
      <div><div class="lab">mint sales</div><div class="b" data-o="gross">—</div></div>
      <div><div class="lab">platform fee</div><div class="b" data-o="pfee">—</div></div>
      <div><div class="lab">you receive</div><div class="b g" data-o="net">—</div></div>
    </div></div>
  <p class="lx-help">${HSP ? 'name, art link, supply, royalty and holder share are locked at launch and can\'t be changed after. you can lower the price later while it is minting (never raise it).' : 'name, art link, price, supply, royalty and holder share are locked at launch and can\'t be changed after.'}</p>`;

  const pFees = `<div class="lx-two">
    <div class="lx-range"><div class="between"><span class="lab">creator royalty on resales</span><b><input type="number" class="lx-num" name="royalty" min="${ctx.minTradePct || 0}" max="${TRADE_FEE_MAX}" step="0.01" value="5" inputmode="decimal" aria-label="creator royalty in percent" required>%</b></div>
      <input type="range" class="lx-r" data-for="royalty" min="${ctx.minTradePct || 0}" max="${TRADE_FEE_MAX}" step="0.5" value="5" aria-hidden="true" tabindex="-1">
      <span class="lx-help">paid to you on every resale, all of it: qumint takes no cut of royalties. resales only happen on qumint, so it's always paid. can be 0. ${ctx.minTradePct ? `min ${ctx.minTradePct}%, ` : ''}max ${TRADE_FEE_MAX}%. locked at launch. separately, qumint's own fee is ${ctx.salePct ?? 1.5}% of each sale, the same for every collection.</span></div>
    <div class="lx-range"><div class="between"><span class="lab">share with holders</span><b><input type="number" class="lx-num" name="hshare" min="0" max="100" step="1" value="0" inputmode="numeric" aria-label="holder share in percent">%</b></div>
      <input type="range" class="lx-r" data-for="hshare" min="0" max="100" step="5" value="0" aria-hidden="true" tabindex="-1">
      <span class="lx-help">the part of <em>your</em> royalty that goes to holders. it builds up per NFT on-chain and is paid to whoever owns the NFT when they claim. locked at launch, so holders can count on it.</span></div>
  </div>
  <div class="card pad stack sm">
    <div class="between"><span class="lab">on a 1 SOL resale</span><span class="mut sm">fees <b data-o="feesol">0.065</b> SOL · seller keeps <b data-o="seller">0.935</b> SOL</span></div>
    <div class="lx-split" data-o="split"></div>
    <div class="lx-legend" data-o="legend"></div>
  </div>
  <p class="lx-help">qumint's ${ctx.salePct ?? 1.5}% fee (mints and resales): 40% treasury, 30% Quantum Quackers holders, 20% buyback pot, 10% marketing.</p>`;

  const pRules = `<p class="mut sm">protect the mint from bots and snipers. every rule is checked by the program on-chain, not just by this site.</p>
  <div class="lx-tog"><span class="lx-badge" title="built into the program for every launch">built in</span><div><strong>direct mints only</strong><span class="lx-help">mints must come straight from a wallet. bot contracts calling qumint from another program are refused. this protects every qumint launch; there is nothing to turn on.</span></div></div>
  ${tog('later', 'start at a set time', 'open the mint at a time you pick, so everyone knows when to show up. off = opens the moment you launch.',
    `<input type="datetime-local" name="startat" style="max-width:260px;margin:0"><span class="lx-help" data-o="startrel"></span>`)}
  ${tog('wl', 'limit per wallet', 'cap how many NFTs one wallet can mint from this collection.',
    `<div style="width:180px">${stepper('perwallet', '3', 'inputmode="numeric" data-stepv="1"')}</div><span class="lx-help">per wallet</span>`, { on: true })}
  ${tog('al', 'allowlist window', 'let the wallets on your list mint before the public, at their own price. it needs a public start time: the window closes when the public mint opens.',
    `<div class="lx-al2"><label><span class="lab">allowlist opens</span><input type="datetime-local" name="alstart"><span class="lx-help" data-o="alrel">leave empty to open it at launch</span></label>
      <label><span class="lab">allowlist price (SOL)</span><input name="alprice" inputmode="decimal" placeholder="same as public" autocomplete="off"></label></div>
    <label class="lx-alw"><span class="lab">wallets</span><textarea name="allist" rows="6" spellcheck="false" autocomplete="off" placeholder="one wallet per line. add a number to give a wallet more mints, like:&#10;9bEyVEjfz3Gcoi…, 3"></textarea></label>
    <div class="row" style="gap:10px;align-items:center;flex-wrap:wrap"><label class="b2 sm" style="cursor:pointer">load .csv or .txt<input type="file" name="alfile" accept=".csv,.txt,text/plain,text/csv" hidden></label>
      <span class="lx-help" style="margin:0">mints per wallet when a line has no number</span><div style="width:150px">${stepper('alper', '1', 'inputmode="numeric" data-stepv="1"')}</div></div>
    <p class="lx-help" data-o="alnote"></p>
    <p class="lx-help">the list is published with your collection, so every wallet can check itself and nobody can be added in secret. allowlist mints don't count toward the public per-wallet limit.</p>`)}
  <p class="lx-help">start time, wallet limit and allowlist can be changed after launch from your collection page. a wallet limit slows bots but can't stop someone with many wallets. the start time and hidden reveal do most of the anti-snipe work.</p>`;

  const pReview = `<dl class="lx-rev" data-o="review"></dl>
  <div class="card note">⚠ ${HSP ? 'name, art, supply, royalty and holder share are locked at launch. you can lower the price while it is minting, never raise it.' : 'name, art, price, supply, royalty and holder share are locked at launch.'} qumint is experimental and unaudited.</div>
  <p class="lx-help">keep at least 0.001 SOL in your creator wallet. solana won't pay into a completely empty wallet if the payment is smaller than its rent minimum, so with a tiny mint price the first mints can fail until your wallet holds a little SOL.</p>
  <p class="lx-help">you pay a little ${ctx.isMainnet ? '' : 'devnet '}SOL for on-chain storage${ctx.isMainnet ? ', plus arweave storage for files over 100 KB' : ''}. your wallet asks you to confirm once the art is up.</p>
  ${ctx.wallet ? '<button class="b1" data-wb data-o="launchbtn">launch collection</button>' : '<button class="b1" data-wb type="button" data-act="wallet">connect a wallet to launch</button>'}`;

  const bodies = { type: pType, art: pArt, price: pPrice, fees: pFees, rules: pRules, review: pReview };
  const subs = { type: 'name it and pick a type', art: 'upload or link your art', price: 'what a mint costs', fees: 'what resales pay', rules: 'anti-bot and anti-snipe', review: 'check everything once' };

  return `${css}<div class="lx-top"><div><div class="lx-crumb"><a href="#/explore">launchpad</a> / <b>new collection</b></div><h1 class="wm">launch a sealed collection<span class="g">_</span></h1></div>
  <div class="lx-meter"><span data-o="readyt">0 of 4 ready</span><div class="bar"><i data-o="readyb" style="width:0%"></i></div></div></div>
<form class="lx" data-form="launch" novalidate>
  <nav class="card lx-rail" aria-label="launch steps">${STEPS.map(([id, t], i) => `<button type="button" class="lx-step${i ? '' : ' on'}" data-lxgo="${id}"><span class="n">${i + 1}</span><span>${t}</span><small data-sum="${id}">—</small></button>`).join('')}</nav>
  <div class="lx-main">${STEPS.map(([id, t], i) => panel(id, t, subs[id], bodies[id], i)).join('')}</div>
  <aside class="lx-side">
    <div class="card lx-pv" aria-label="live preview">
      <div class="hd"><span>preview · mint page</span><span class="dot">live</span></div>
      <div class="artbox lx-cover" id="lxCover">${grid('lx-cover', 12, artPal, 'art')}<span class="kind" data-o="kind">hidden reveal</span></div>
      <div><h3 data-o="name">untitled collection</h3><p class="desc" data-o="desc"></p></div>
      <div class="lx-badges" data-o="badges"></div>
      <div class="stack sm" style="gap:6px"><div class="bar lg"><i style="width:0%"></i></div><div class="between sm"><span class="mut">0 / <span data-o="supply">100</span> minted</span><span class="mut" data-o="when">opens at launch</span></div></div>
      <dl class="lx-kv"><div><dt>price</dt><dd data-o="price">0.01 SOL</dd></div><div><dt>wallet max</dt><dd data-o="perw">3</dd></div><div><dt>royalty</dt><dd data-o="tfee">5%</dd></div></dl>
      <div class="b1 lx-fake" aria-hidden="true" data-o="mintbtn">mint · 0.01 SOL</div>
    </div>
    <div class="card lx-go">
      <ul class="lx-todo" data-o="todo"></ul>
      ${ctx.wallet ? '<button class="b1" data-wb data-o="launchbtn">launch collection</button>' : '<button class="b1" data-wb type="button" data-act="wallet">connect a wallet to launch</button>'}
      <p id="status"></p>
    </div>
  </aside>
</form>`;
}

// ----- state -> UI -----
const typeOf = (f) => (f.mode.value === 'hidden' ? 'hgen' : f.kind.value === 'ed' ? 'ed' : 'gen');
export function read(f) {
  const t = typeOf(f);
  const per = Math.floor(num(f.perwallet.value, 0));
  return {
    t, up: f.src.value === 'up', name: f.name.value.trim(), desc: f.desc.value.trim(),
    price: num(f.price.value, NaN), supply: num(f.supply.value, NaN), fee: num(f.royalty.value, 0), hold: num(f.hshare.value, 0),
    startAt: f.startat.value, per, wl: per > 0,
    al: !!(f.al && f.al.checked), alStart: f.alstart ? f.alstart.value : '', alPriceTxt: f.alprice ? f.alprice.value.trim() : '',
    alPer: Math.floor(num(f.alper ? f.alper.value : 1, 1)),
  };
}

export function status(f, art) {
  const s = read(f);
  const keyOk = !s.up || !f.stor || f.stor.value !== 'ipfs' || !!f.ipfskey.value.trim();
  const hasArt = keyOk && s.up
    ? (s.t === 'ed' ? !!art.img : (!!art.scan && !art.scan.errors.length) && (s.t !== 'hgen' || !!art.ph))
    : (/^(https:\/\/|ipfs:\/\/|ar:\/\/)/.test(f.uri.value.trim()) && (s.t !== 'hgen' || !!art.provScan));
  const nameOk = !!s.name && new TextEncoder().encode(s.name).length <= 24;
  const priceOk = Number.isFinite(s.price) && s.price >= 0;
  const supplyOk = Number.isInteger(s.supply) && s.supply >= 1 && s.supply <= 1_000_000 && (!art.scan || s.t === 'ed' || !s.up || s.supply <= art.scan.count);
  const startOk = !s.startAt || new Date(s.startAt).getTime() > Date.now();
  const allowOk = Number.isInteger(s.per) && s.per >= 0 && s.per <= 65535;
  let alOk = true, alMsg = '';
  if (s.al) {
    const p = AL.parse(f.allist.value, s.alPer);
    s.alList = p; s.alPrice = s.alPriceTxt === '' ? s.price : num(s.alPriceTxt, NaN);
    const pubMs = s.startAt ? new Date(s.startAt).getTime() : 0, alMs = s.alStart ? new Date(s.alStart).getTime() : 0;
    if (!pubMs) alMsg = 'set a public start time (above): the allowlist mints before it.';
    else if (alMs && alMs >= pubMs) alMsg = 'the allowlist has to open before the public start.';
    else if (!(s.alPer >= 1 && s.alPer <= 65535)) alMsg = 'mints per wallet must be at least 1.';
    else if (!Number.isFinite(s.alPrice) || s.alPrice < 0) alMsg = 'the allowlist price must be a number (0 = free).';
    else if (!p.entries.length) alMsg = 'add at least one wallet.';
    else if (p.bad.length) alMsg = `${p.bad.length} line${p.bad.length > 1 ? 's are' : ' is'} not a wallet: ${p.bad.slice(0, 2).map((x) => x.slice(0, 24)).join(', ')}${p.bad.length > 2 ? '…' : ''}`;
    alOk = !alMsg;
    if (alOk) { const tot = p.entries.reduce((a, e) => a + e.n, 0); alMsg = `✓ ${p.entries.length.toLocaleString('en-US')} wallet${p.entries.length > 1 ? 's' : ''} · ${tot.toLocaleString('en-US')} allowlist mints in total${p.dupes ? ` · ${p.dupes} repeated line${p.dupes > 1 ? 's' : ''} merged` : ''}`; }
  }
  s.alOk = alOk; s.alMsg = alMsg;
  return {
    s,
    done: { type: nameOk, art: hasArt, price: priceOk && supplyOk, fees: true, rules: startOk && allowOk && alOk, review: nameOk && hasArt && priceOk && supplyOk && startOk && allowOk && alOk },
    todo: [['name your collection', nameOk], [keyOk ? 'add your art' : 'add your art (and your ipfs key)', hasArt], ['set price and supply', priceOk && supplyOk], ['mint rules look right', startOk && allowOk && alOk]],
  };
}

const rel = (ms) => { const m = Math.round(ms / 60000); if (m < 60) return `in ${m} min`; const h = Math.round(m / 6) / 10; return h < 48 ? `in ${h} h` : `in ${Math.round(h / 24)} days`; };
const TYPE_LABEL = { hgen: 'hidden reveal', gen: 'generative', ed: 'edition' };

// art: { scan, ph, img, cover, provScan, thumbs: [url], urls: {ph,img,cover}, pvImg }
export function sync(f, art, ctx) {
  const st = status(f, art); const s = st.s;
  const o = (k) => f.parentElement.querySelectorAll(`[data-o="${k}"]`);
  const set = (k, v) => o(k).forEach((el) => { el.textContent = v; });
  const feeBps = ctx.platformFeeBps ?? 150; // placeholder until the platform is set up (launching is off then)
  // rail
  STEPS.forEach(([id]) => { const b = f.querySelector(`.lx-step[data-lxgo="${id}"]`); b.classList.toggle('ok', !!st.done[id]); });
  const sums = {
    type: s.name ? `${s.name} · ${TYPE_LABEL[s.t]}` : TYPE_LABEL[s.t],
    art: s.up ? (art.scan ? `${art.scan.count} NFTs in folder` : art.img ? 'image picked' : 'nothing picked yet') : (f.uri.value.trim() ? 'linked' : 'no link yet'),
    price: `${Number.isFinite(s.price) ? solf(s.price) : '?'} SOL · ${Number.isFinite(s.supply) ? s.supply : '?'}`,
    fees: `${pctf(s.fee)}% royalty${s.hold ? ` · ${s.hold}% to holders` : ''}`,
    rules: [s.wl ? `${s.per}/wallet` : 'no wallet limit', s.startAt ? 'scheduled' : 'opens at launch', s.al && s.alOk ? `allowlist ${s.alList.entries.length}` : ''].filter(Boolean).join(' · '),
    review: st.done.review ? 'ready' : 'not ready',
  };
  Object.entries(sums).forEach(([k, v]) => { const el = f.querySelector(`[data-sum="${k}"]`); if (el) el.textContent = v; });
  const ready = st.todo.filter(([, ok]) => ok).length;
  set('readyt', `${ready} of ${st.todo.length} ready`);
  o('readyb').forEach((el) => { el.style.width = (ready * 100) / st.todo.length + '%'; });
  o('todo').forEach((el) => { el.innerHTML = st.todo.map(([t, ok]) => `<li class="${ok ? 'ok' : ''}">${t}</li>`).join(''); });
  // preview card
  set('name', s.name || 'untitled collection'); set('desc', s.desc);
  set('kind', TYPE_LABEL[s.t]);
  set('supply', Number.isFinite(s.supply) ? s.supply.toLocaleString('en-US') : '?');
  const priceTxt = Number.isFinite(s.price) ? (s.price === 0 ? 'free' : solf(s.price) + ' SOL') : '—';
  set('price', priceTxt); set('mintbtn', s.price === 0 ? 'mint · free' : 'mint · ' + priceTxt);
  set('perw', s.wl ? String(s.per) : 'no limit'); set('tfee', pctf(s.fee) + '%'); set('hold', s.hold + '%');
  const startMs = s.startAt ? new Date(s.startAt).getTime() : 0;
  set('when', startMs ? (startMs > Date.now() ? 'opens ' + rel(startMs - Date.now()) : 'start time is in the past') : 'opens at launch');
  set('alnote', s.al ? s.alMsg : '');
  o('alnote').forEach((el) => el.classList.toggle('bad', s.al && !s.alOk));
  const alMs = s.alStart ? new Date(s.alStart).getTime() : 0;
  set('alrel', alMs ? (alMs > Date.now() ? rel(alMs - Date.now()) + ' · your local time' : 'opens at launch (that time has passed)') : 'leave empty to open it at launch');
  if (s.al && s.alOk) set('when', 'allowlist ' + (alMs > Date.now() ? 'opens ' + rel(alMs - Date.now()) : 'opens at launch'));
  set('startrel', startMs ? (startMs > Date.now() ? rel(startMs - Date.now()) + ' · your local time' : 'pick a time in the future') : '');
  o('badges').forEach((el) => {
    el.innerHTML = ['<span class="badge ok">sealed</span>', s.t === 'hgen' ? '<span class="badge">hidden until reveal</span>' : '', s.al ? '<span class="badge ok">allowlist first</span>' : '', s.wl ? `<span class="badge">max ${s.per} per wallet</span>` : '', s.hold ? `<span class="badge ok">holders earn ${s.hold}%</span>` : ''].join('');
  });
  // cover
  const cv = $('#lxCover');
  const coverUrl = art.urls.cover || (s.t === 'hgen' ? art.urls.ph : s.t === 'ed' ? art.urls.img : art.thumbs[0]) || (!s.up && art.pvImg) || '';
  let img = cv.querySelector('img');
  if (coverUrl) { if (!img) { img = document.createElement('img'); img.alt = ''; cv.prepend(img); } if (img.getAttribute('src') !== coverUrl) img.src = coverUrl; } else if (img) img.remove();
  const def = f.querySelector('[data-coverdef]'); if (def) def.textContent = s.t === 'hgen' ? 'the placeholder' : s.t === 'ed' ? 'the image' : 'NFT #1';
  // earnings
  const gross = Number.isFinite(s.price) && Number.isFinite(s.supply) ? s.price * s.supply : NaN;
  set('gross', solf(gross) + ' SOL'); set('pfee', solf((gross * feeBps) / 10000) + ' SOL'); set('net', solf(gross - (gross * feeBps) / 10000) + ' SOL');
  // fee split on 1 SOL
  const plat = (ctx.salePct ?? 1.5) / 100;
  const roy = s.fee / 100, creator = roy * (1 - s.hold / 100), holders = roy * (s.hold / 100), t = roy + plat;
  set('feesol', solf(t)); set('seller', solf(1 - t));
  f.querySelectorAll('input[type=range].lx-r').forEach((r) => r.style.setProperty('--p', ((r.value - r.min) * 100) / (r.max - r.min) + '%'));
  const tsh = (ctx.treasuryPct ?? 70) / 100;
  const parts = [['c', 'you', creator, '#7FD8B4'], ['hh', 'holders', holders, '#5BB8C4'], ['t', 'treasury', plat * tsh, '#A58FE0'], ['bb', 'Quackers holders', plat * (1 - tsh), '#6E57C7']];
  o('split').forEach((el) => {
    el.innerHTML = t ? parts.filter(([, , v]) => v > 0).map(([c, n, v]) => `<i class="${c}" style="flex-basis:${(v / t) * 100}%" title="${n}">${v / t > 0.24 ? n : ''}</i>`).join('') : '<i style="flex-basis:100%;background:rgba(226,224,242,.08);color:#A6A3C4">no fees</i>';
  });
  o('legend').forEach((el) => { el.innerHTML = parts.map(([, n, v, col]) => `<span><em style="background:${col}"></em>${n}<b>${solf(v)} SOL</b></span>`).join(''); });
  f.querySelectorAll('[data-when]').forEach((el) => { const c = f.elements[el.dataset.when]; el.style.display = c && c.checked ? '' : 'none'; });
  // review grid
  o('review').forEach((el) => {
    const row = (k, v, go) => `<div><dt>${k}${go ? `<button type="button" data-lxgo="${go}">edit</button>` : ''}</dt><dd>${esc(v)}</dd></div>`;
    el.innerHTML = [
      row('name', s.name || '— missing', 'type'), row('type', TYPE_LABEL[s.t], 'type'),
      row('links', (() => { const r = readLinks((k) => f.elements['s_' + k]?.value); return r.bad.length ? '— check ' + r.bad.join(', ') : Object.keys(r.links).join(', ') || 'none'; })(), 'type'),
      row('art', sums.art + (art.urls.cover ? ' · custom collection image' : ''), 'art'), row('price', priceTxt, 'price'),
      row('supply', Number.isFinite(s.supply) ? s.supply.toLocaleString('en-US') : '?', 'price'), row('platform fee on mints', pctf(feeBps / 100) + '% · same for every launch'),
      row('creator royalty', `${pctf(s.fee)}% of each resale · all yours`, 'fees'), row('holder share', s.hold ? `${s.hold}% of your royalty` : 'none', 'fees'), row('qumint fee on resales', `${pctf(ctx.salePct ?? 1.5)}% · same for every launch`),
      row('start', startMs ? new Date(startMs).toLocaleString() : 'at launch', 'rules'), row('per wallet', s.wl ? `${s.per} max` : 'no limit', 'rules'),
      row('allowlist', s.al ? (s.alOk ? `${s.alList.entries.length} wallets · ${s.alPrice === 0 ? 'free' : solf(s.alPrice) + ' SOL'} · opens ${alMs ? new Date(alMs).toLocaleString() : 'at launch'}` : '— ' + s.alMsg) : 'none', 'rules'),
      row('mint path', 'direct wallet mints only · built in'), row('if it sells out', `you receive ${solf(gross - (gross * feeBps) / 10000)} SOL`),
    ].join('');
  });
  f.querySelectorAll('[data-o="launchbtn"]').forEach((lb) => lb.classList.toggle('off', !st.done.review));
  return st;
}

export function go(f, id) {
  f.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== id; });
  f.querySelectorAll('.lx-step').forEach((b) => b.classList.toggle('on', b.dataset.lxgo === id));
  // one launch button at a time: on the review step it sits under the summary, elsewhere in the side card
  f.querySelectorAll('.lx-go [data-wb]').forEach((b) => { b.hidden = id === 'review'; });
  const r = f.querySelector('.lx-rail'); if (r && getComputedStyle(r).position !== 'sticky') r.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const top = f.getBoundingClientRect().top; if (top < 0) window.scrollTo({ top: window.scrollY + top - 16, behavior: 'smooth' });
}

export function stepBy(f, name, d) {
  const el = f.elements[name]; const st = num(el.dataset.stepv, 1);
  let v = num(el.value, 0) + d * st; if (v < (name === 'price' ? 0 : 1)) v = name === 'price' ? 0 : 1;
  el.value = name === 'price' ? String(Math.round(v * 1e6) / 1e6) : String(Math.round(v));
}

export function setType(f, t) {
  f.mode.value = t === 'hgen' ? 'hidden' : 'now';
  f.kind.value = t === 'ed' ? 'ed' : 'gen';
}

// set the file-drop tile's look after a pick
export function dropNote(input, text, thumbUrl) {
  const d = input.closest('.lx-drop'); if (!d) return;
  d.classList.toggle('has', !!input.files.length);
  const n = d.querySelector('[data-dropnote]'); if (n && text) n.textContent = text;
  const th = d.querySelector('.th'); if (th) th.innerHTML = thumbUrl ? `<img src="${thumbUrl}" alt="">` : input.files.length ? '✓' : '+';
}

// Wires the dashboard. hooks: { getScan: () => scan|null }. Returns refresh().
export function attach(f, ctx, hooks) {
  const art = { urls: {}, thumbs: [], pvImg: '' };
  // data: urls, because the site's CSP doesn't allow blob: images
  const urlOf = (file) => new Promise((res) => {
    if (!file || !/^image\//.test(file.type || '') || file.size > 8e6) return res('');
    const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => res(''); r.readAsDataURL(file);
  });
  const refresh = () => {
    art.scan = hooks.getScan(); art.provScan = !!(f.folder.files && f.folder.files.length);
    art.ph = f.upph.files[0]; art.img = f.upimg.files[0];
    const pv = f.querySelector('#preview img'); art.pvImg = pv ? pv.src : '';
    return sync(f, art, ctx);
  };
  const isImg = (x) => /\.(png|jpe?g|gif|webp|avif)$/i.test(x.name);
  f.addEventListener('click', (ev) => {
    const g = ev.target.closest('[data-lxgo]'); if (g) { go(f, g.dataset.lxgo); return; }
    const st = ev.target.closest('[data-lxstep]'); if (st) { stepBy(f, st.dataset.lxstep, Number(st.dataset.d)); f.elements[st.dataset.lxstep].dispatchEvent(new Event('change', { bubbles: true })); return; }
    const ch = ev.target.closest('[data-chips] button'); if (ch) { f.elements[ch.parentElement.dataset.chips].value = ch.dataset.v; refresh(); }
  });
  // fee sliders and their number boxes stay in sync; the number box is the value that's sent
  f.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.for) f.elements[t.dataset.for].value = t.value;
    else if (t.name) { const r = f.querySelector(`[data-for="${t.name}"]`); if (r && t.value !== '') r.value = t.value; }
    refresh();
  });
  f.querySelectorAll('input.lx-num').forEach((n) => n.addEventListener('change', () => {
    let v = Number(n.value);
    if (!Number.isFinite(v)) v = Number(n.min) || 0;
    v = Math.min(Number(n.max), Math.max(Number(n.min) || 0, v));
    n.value = String(Math.round(v * (n.name === 'royalty' ? 100 : 1)) / (n.name === 'royalty' ? 100 : 1));
    const r = f.querySelector(`[data-for="${n.name}"]`); if (r) r.value = n.value;
    refresh();
  }));
  f.addEventListener('change', async (ev) => {
    const t = ev.target;
    if (t.name === 'type') { setType(f, t.value); f.dispatchEvent(new Event('lx-type', { bubbles: true })); }
    if (t.name === 'later') { if (!t.checked) f.startat.value = ''; else if (!f.startat.value) { const d = new Date(Date.now() + 5400e3); d.setMinutes(0, 0, 0); d.setMinutes(-d.getTimezoneOffset()); f.startat.value = d.toISOString().slice(0, 16); } }
    if (t.name === 'wl') f.perwallet.value = t.checked ? (Number(f.perwallet.value) > 0 ? f.perwallet.value : '3') : '0';
    if (t.name === 'perwallet') f.wl.checked = Number(t.value) > 0;
    if (t.name === 'startat') f.later.checked = !!t.value;
    if (t.name === 'al' && t.checked && !f.later.checked) { f.later.checked = true; f.later.dispatchEvent(new Event('change', { bubbles: true })); }
    if (t.name === 'alfile' && t.files[0]) { const txt = await t.files[0].text(); f.allist.value = (f.allist.value.trim() ? f.allist.value.trim() + '\n' : '') + txt; t.value = ''; }
    refresh();
    if (t.type === 'file') {
      const files = [...t.files];
      dropNote(t, files.length > 1 ? `${files.length} files picked` : files[0] ? files[0].name : '', '');
      if (t.name === 'upfolder') {
        const imgs = files.filter(isImg).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })).slice(0, 5);
        art.thumbs = (await Promise.all(imgs.map(urlOf))).filter(Boolean);
        dropNote(t, '', art.thumbs[0] || '');
      } else {
        const u = await urlOf(files[0]);
        if (t.name === 'upph') art.urls.ph = u;
        if (t.name === 'upimg') art.urls.img = u;
        if (t.name === 'cover') art.urls.cover = u;
        dropNote(t, '', u);
      }
      refresh();
    }
  });
  // app.js writes these notes when it finishes scanning a folder or loading a link preview
  const mo = new MutationObserver(() => refresh());
  ['#upnote', '#provnote', '#preview', '#pvnote'].forEach((q) => { const el = f.querySelector(q); if (el) mo.observe(el, { childList: true, characterData: true, subtree: true }); });
  f.querySelectorAll('.lx-drop').forEach((d) => {
    d.addEventListener('dragenter', () => d.classList.add('drag')); d.addEventListener('dragleave', () => d.classList.remove('drag')); d.addEventListener('drop', () => d.classList.remove('drag'));
  });
  refresh();
  return refresh;
}
