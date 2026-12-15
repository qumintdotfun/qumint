// The human side of the signer: a small web page on 127.0.0.1 only.
// - Every action that spends or breaks a seal waits here for the person to type "confirm".
// - The passphrase is typed here, never into the AI chat, and the 24 words are shown only here.
// - The page link carries a one-time secret that is never shown to the AI. The AI only learns
//   "an approval page opened". The index page (for when the browser didn't open) asks for the passphrase.
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import * as S from './store.mjs';
import { explain } from './actions.mjs';

const tok = () => crypto.randomBytes(24).toString('base64url');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class Approvals {
  constructor(cfg, log = () => {}) {
    this.cfg = cfg; this.log = log;
    this.reqs = new Map();     // id -> request
    this.byToken = new Map();  // secret -> id
    this.pageCookie = tok();   // set after the passphrase on the index page
    this.port = 0;
  }
  async start() {
    this.server = http.createServer((q, r) => this.handle(q, r).catch((e) => { this.log('page error: ' + e.message); send(r, 500, 'text/plain', 'error'); }));
    await new Promise((ok, bad) => { this.server.once('error', bad); this.server.listen(this.cfg.approvalPort || 0, '127.0.0.1', ok); });
    this.port = this.server.address().port;
    this.server.unref();
    return this.port;
  }
  base() { return `http://127.0.0.1:${this.port}`; }

  // kind: 'action' (needs a plan with run()), 'setup', 'unlock', 'export'
  add(kind, plan = null) {
    const id = 'q' + crypto.randomBytes(5).toString('hex');
    const secret = tok();
    const req = { id, kind, plan, status: 'waiting', created: Date.now(), result: null, error: null, secret, waiters: [] };
    if (kind === 'setup') req.words = S.newSeedWords();
    this.reqs.set(id, req); this.byToken.set(secret, id);
    setTimeout(() => { if (req.status === 'waiting') this.finish(req, 'expired', null, 'nobody approved it within 15 minutes'); }, 15 * 60e3).unref();
    return req;
  }
  open(req) {
    const url = `${this.base()}/a/${req.secret}`;
    if (this.cfg.openBrowser !== false) openUrl(url, this.log);
    return url;
  }
  finish(req, status, result, error) {
    req.status = status; req.result = result; req.error = error;
    delete req.words; this.byToken.delete(req.secret);
    for (const w of req.waiters.splice(0)) w();
  }
  wait(req, ms) {
    if (!['waiting', 'running'].includes(req.status)) return Promise.resolve();
    return new Promise((ok) => { const t = setTimeout(ok, ms); req.waiters.push(() => { clearTimeout(t); ok(); }); });
  }
  // Run an approved (or auto-approved) action. Never throws: the result lands on the request.
  async run(req) {
    req.status = 'running'; for (const w of req.waiters.splice(0)) w();
    try { this.finish(req, 'done', await req.plan.run(), null); }
    catch (e) { this.finish(req, 'failed', null, explain(e)); }
  }
  view(req) {
    const o = { request: req.id, status: req.status, action: req.plan ? req.plan.title : req.kind };
    if (req.result) o.result = req.result;
    if (req.error) o.error = req.error;
    return o;
  }

  async handle(q, r) {
    const url = new URL(q.url, this.base());
    // Only this exact origin: stops other websites and DNS-rebinding tricks from talking to the signer.
    if (q.headers.host !== `127.0.0.1:${this.port}`) return send(r, 403, 'text/plain', 'wrong host');
    if (q.method === 'POST' && q.headers.origin && q.headers.origin !== this.base()) return send(r, 403, 'text/plain', 'wrong origin');
    const parts = url.pathname.split('/').filter(Boolean);

    if (parts[0] === 'a' && parts[1]) {
      const id = this.byToken.get(parts[1]); const req = id && this.reqs.get(id);
      if (q.method === 'GET' && parts[2] === 'status') {
        const done = req || [...this.reqs.values()].find((x) => x.secret === parts[1]);
        return sendJson(r, done ? this.view(done) : { status: 'gone' });
      }
      if (!req) return send(r, 410, 'text/html', page('Already handled', '<p>This approval link was already used or has expired. You can close this tab.</p>'));
      if (q.method === 'GET') return send(r, 200, 'text/html', this.render(req));
      if (q.method === 'POST') return sendJson(r, await this.decide(req, await body(q)));
    }
    if (parts.length === 0 && q.method === 'GET') {
      const ok = (q.headers.cookie || '').includes('qm=' + this.pageCookie);
      return send(r, 200, 'text/html', ok ? this.index() : page('Qumint signer', `<p>Type your passphrase to see what is waiting for approval.</p>
        <form method="post" action="/"><input type="password" name="pass" autofocus placeholder="passphrase"> <button>Show</button></form>`));
    }
    if (parts.length === 0 && q.method === 'POST') {
      const b = await body(q);
      try { S.unlock(b.pass || '', this.cfg.unlockMinutes); } catch { return send(r, 401, 'text/html', page('Wrong passphrase', '<p><a href="/">Try again</a></p>')); }
      r.writeHead(303, { location: '/', 'set-cookie': `qm=${this.pageCookie}; Path=/; HttpOnly; SameSite=Strict` }); return r.end();
    }
    return send(r, 404, 'text/plain', 'not found');
  }

  index() {
    const w = [...this.reqs.values()].filter((x) => x.status === 'waiting');
    return page('Waiting for approval', w.length ? '<ul>' + w.map((x) => `<li><a href="/a/${x.secret}">${esc(x.plan ? x.plan.title : x.kind)}</a></li>`).join('') + '</ul>' : '<p>Nothing is waiting.</p>');
  }

  async decide(req, b) {
    if (req.status !== 'waiting') return this.view(req);
    if (b.decision === 'deny') { this.finish(req, 'denied', null, 'the person said no'); return this.view(req); }
    const conf = String(b.confirm || '').trim().toLowerCase();
    if (req.kind === 'setup') {
      if (conf !== 'confirm') return { error: 'type confirm' };
      const words = b.mode === 'import' ? String(b.words || '').trim().toLowerCase().split(/\s+/).join(' ') : req.words;
      if (b.mode === 'import' && !S.checkWords(words)) return { error: 'those are not 24 valid seed words (check spelling and order)' };
      if (!b.pass || b.pass.length < 10) return { error: 'use a passphrase of at least 10 characters' };
      if (b.pass !== b.pass2) return { error: 'the two passphrases do not match' };
      try { const wallet = S.createKeystore(words, b.pass); S.unlock(b.pass, this.cfg.unlockMinutes); this.finish(req, 'done', { wallet, note: 'set up. fund this wallet with a little SOL to mint or buy.' }, null); }
      catch (e) { return { error: e.message }; }
      return this.view(req);
    }
    if (!S.unlocked() || req.kind === 'export') {
      try { S.unlock(b.pass || '', this.cfg.unlockMinutes); } catch (e) { return { error: e.message }; }
    }
    if (req.kind === 'unlock') { this.finish(req, 'done', { unlocked: true, minutes: this.cfg.unlockMinutes }, null); return this.view(req); }
    if (conf !== 'confirm') return { error: 'type confirm in the box to approve' };
    if (req.kind === 'export') {
      const sk = S.need().wallet.secretKey;
      this.finish(req, 'done', { exported: true }, null);
      const { b58enc } = await import('./sol.mjs');
      return { status: 'done', secret: b58enc(sk) };
    }
    this.run(req); // async: the page polls /status
    return this.view(req);
  }

  render(req) {
    const locked = !S.unlocked();
    const passBox = `<label>Passphrase<br><input type="password" id="pass" autocomplete="current-password"></label>`;
    const confirmBox = `<label>Type <b>confirm</b> to approve<br><input id="confirm" autocomplete="off" spellcheck="false"></label>`;
    if (req.kind === 'setup') {
      return page('Set up the Qumint signer', `
        <p class="warn"><b>Write the 24 words on paper and keep them offline.</b> They are the only backup of every seal this signer makes.
        Lose them and the NFTs can never move again. Anyone who has them can move the NFTs. Never type them into an AI chat or a website.</p>
        <p><label><input type="radio" name="mode" value="new" checked onchange="m()"> Make new words (recommended for an agent)</label><br>
        <label><input type="radio" name="mode" value="import" onchange="m()"> Use words I already have (for example from qumint.fun)</label></p>
        <div id="new"><ol class="words">${req.words.split(' ').map((w) => `<li>${esc(w)}</li>`).join('')}</ol>
        <label><input type="checkbox" id="wrote"> I wrote all 24 words down, in order</label></div>
        <div id="imp" hidden><textarea id="words" rows="3" placeholder="24 words separated by spaces"></textarea></div>
        <p>A new Solana wallet is made for this agent. It pays for mints and owns what the agent mints.
        Your passphrase encrypts the words and that wallet on this computer (10+ characters).</p>
        <label>Passphrase<br><input type="password" id="pass"></label><label>Passphrase again<br><input type="password" id="pass2"></label>
        ${confirmBox}
        <p><button onclick="go('approve')">Save</button> <button class="no" onclick="go('deny')">Cancel</button></p><p id="out"></p>`,
      `function m(){const i=document.querySelector('[name=mode]:checked').value==='import';document.getElementById('new').hidden=i;document.getElementById('imp').hidden=!i}
       function body(d){const mode=document.querySelector('[name=mode]:checked').value;
         if(d==='approve'&&mode==='new'&&!document.getElementById('wrote').checked)return null;
         return{decision:d,mode,words:v('words'),pass:v('pass'),pass2:v('pass2'),confirm:v('confirm')}}`);
    }
    if (req.kind === 'unlock') {
      return page('Unlock the Qumint signer', `<p>Type your passphrase to unlock the signer for ${this.cfg.unlockMinutes} minutes. Nothing is signed by unlocking.</p>
        ${passBox}<p><button onclick="go('approve')">Unlock</button> <button class="no" onclick="go('deny')">Cancel</button></p><p id="out"></p>`,
      `function body(d){return{decision:d,pass:v('pass')}}`);
    }
    if (req.kind === 'export') {
      return page('Export the agent wallet key', `<p class="warn">This shows the agent wallet's secret key, so you can import it into Phantom (Add wallet → Import private key) and move its SOL out.
        Anyone who sees it can take that SOL. It does <b>not</b> include the 24 seal words.</p>${passBox}${confirmBox}
        <p><button onclick="go('approve')">Show key</button> <button class="no" onclick="go('deny')">Cancel</button></p><p id="out"></p>`,
      `function body(d){return{decision:d,pass:v('pass'),confirm:v('confirm')}}`);
    }
    const p = req.plan;
    return page(p.title, `<p>An AI agent asked to do this with your Qumint signer. Read it, then approve or deny.</p>
      <table>${p.lines.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
      ${locked ? passBox : ''}${confirmBox}
      <p><button onclick="go('approve')">Approve</button> <button class="no" onclick="go('deny')">Deny</button></p><p id="out"></p>`,
    `function body(d){return{decision:d,pass:v('pass'),confirm:v('confirm')}}`);
  }
}

function page(title, html, script = '') {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · qumint signer</title><style>
body{font:15px/1.5 ui-monospace,Menlo,Consolas,monospace;background:#17142b;color:#e9e6f5;max-width:720px;margin:32px auto;padding:0 18px}
h1{font-size:20px;color:#c9b8ff}th{text-align:left;color:#a99fd0;padding:4px 14px 4px 0;vertical-align:top;font-weight:normal}td{padding:4px 0;word-break:break-all}
input,textarea{font:inherit;background:#0f0d1e;color:#fff;border:1px solid #4a3f7a;border-radius:6px;padding:8px;width:100%;box-sizing:border-box;margin:4px 0 12px}
input[type=radio],input[type=checkbox]{width:auto}button{font:inherit;background:#7c5cff;color:#fff;border:0;border-radius:6px;padding:9px 18px;cursor:pointer}
button.no{background:#3a3358}.warn{background:#3b1f2e;border:1px solid #8a3b5c;border-radius:6px;padding:10px}
ol.words{columns:3;background:#0f0d1e;border-radius:6px;padding:12px 12px 12px 36px}#out{white-space:pre-wrap}.ok{color:#8ef0b0}.err{color:#ff9db0}
</style></head><body><h1>${esc(title)}</h1>${html}<script>
const v=(i)=>{const e=document.getElementById(i);return e?e.value:''};
${script}
async function go(d){const b=body(d);const o=document.getElementById('out');if(!b){o.className='err';o.textContent='tick the box once the words are written down';return}
 o.className='';o.textContent='…';const r=await fetch(location.pathname,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});const j=await r.json();
 if(j.secret){o.className='ok';o.textContent='secret key (base58):\\n'+j.secret;return}
 if(j.error&&j.status===undefined){o.className='err';o.textContent=j.error;return}
 poll(j)}
async function poll(j){const o=document.getElementById('out');
 for(;;){if(j.status==='running'||j.status==='waiting'){o.className='';o.textContent=j.status==='running'?'signing and sending… keep this tab open':'waiting…';await new Promise(r=>setTimeout(r,1500));
   j=await (await fetch(location.pathname+'/status')).json();continue}
  o.className=j.status==='done'?'ok':'err';
  o.textContent=(j.status==='done'?'done. you can close this tab and go back to the agent.\\n':j.status+(j.error?': '+j.error:'')+'\\n')+(j.result?JSON.stringify(j.result,null,2):'');return}}
</script></body></html>`;
}
function send(r, status, type, b) {
  r.writeHead(status, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'" });
  r.end(b);
}
const sendJson = (r, o) => send(r, 200, 'application/json', JSON.stringify(o));
async function body(q) {
  let s = ''; for await (const c of q) { s += c; if (s.length > 20000) throw new Error('too big'); }
  if ((q.headers['content-type'] || '').includes('application/json')) { try { return JSON.parse(s); } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(s));
}
export function openUrl(url, log = () => {}) {
  try {
    const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    const c = spawn(cmd, args, { stdio: 'ignore', detached: true }); c.on('error', () => log('could not open a browser')); c.unref();
  } catch { log('could not open a browser'); }
}
