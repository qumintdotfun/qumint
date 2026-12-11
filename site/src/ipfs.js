// Upload art to IPFS with the creator's OWN pinning key, straight from their browser.
// Qumint has no server and holds no key: the key is sent only to the pinning service
// the creator picked. Files stay online only while that pinning account keeps them.
// Every upload is one folder, so links look like ipfs://<folder cid>/<file name>.

export const PROVIDERS = {
  pinata: {
    label: 'pinata', kind: 'pinata', keyName: 'JWT',
    url: 'https://api.pinata.cloud/pinning/pinFileToIPFS',
    test: 'https://api.pinata.cloud/data/testAuthentication',
    keys: 'https://app.pinata.cloud/',
    free: '1 GB free',
  },
  filebase: {
    label: 'filebase', kind: 'kubo', keyName: 'IPFS RPC API key',
    url: 'https://rpc.filebase.io/api/v0/add',
    keys: 'https://console.filebase.com/keys',
    free: '5 GB free',
  },
  lighthouse: {
    label: 'lighthouse', kind: 'kubo', keyName: 'API key',
    url: 'https://upload.lighthouse.storage/api/v0/add',
    keys: 'https://files.lighthouse.storage/',
    free: 'see their plans',
  },
};

// kubo reads each part's filename with url.QueryUnescape, so '+' or '%' in a name would change it
const kuboName = (n) => encodeURIComponent(n);
// the path part of a link: each file name, escaped the way a URL needs
export const linkName = (n) => encodeURIComponent(n);
export const url = (cid, name = '') => `ipfs://${cid}/${name ? linkName(name) : ''}`;

function send(u, headers, body, onPct) {
  if (typeof XMLHttpRequest === 'undefined') {
    return fetch(u, { method: 'POST', headers, body, credentials: 'omit' }).then(async (r) => ({ status: r.status, text: await r.text() }));
  }
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open('POST', u);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable && onPct) onPct(e.loaded / e.total); };
    x.onload = () => res({ status: x.status, text: x.responseText });
    x.onerror = () => rej(new Error('could not reach the pinning service. check your connection and try again.'));
    x.send(body);
  });
}

function refused(p, r) {
  if (r.status === 401 || r.status === 403) return new Error(`${p.label} refused the key (${r.status}). check that you pasted the whole ${p.keyName}${p.kind === 'pinata' ? ' and that it can pin files' : ''}.`);
  if (r.status === 402 || r.status === 413 || /quota|limit|exceed|plan/i.test(r.text)) return new Error(`${p.label} says the account is out of space or over its plan (${r.status}). free some space or upgrade there, or use arweave.`);
  return new Error(`${p.label} upload failed (${r.status}): ${String(r.text).slice(0, 160)}`);
}

// kubo answers with one json object per line (sometimes a json array). The wrapping folder has Name "".
export function folderCidFromKubo(text) {
  const rows = [];
  for (const line of String(text).split('\n')) {
    const s = line.trim(); if (!s) continue;
    let j; try { j = JSON.parse(s); } catch { continue; }
    (Array.isArray(j) ? j : [j]).forEach((x) => rows.push(x));
  }
  const dir = rows.find((x) => x && x.Name === '' && (x.Hash || x.Cid));
  if (!dir) throw new Error('the pinning service did not return a folder link: ' + String(text).slice(0, 160));
  return dir.Hash || dir.Cid?.['/'] || dir.Cid;
}

// Quick check before anything uploads, where the service offers one.
export async function checkKey(p, key) {
  if (!key) throw new Error(`paste your ${p.label} ${p.keyName} first`);
  if (!p.test) return true;
  let r;
  try { r = await fetch(p.test, { headers: { Authorization: 'Bearer ' + key }, credentials: 'omit' }); }
  catch { throw new Error(`could not reach ${p.label}. check your connection.`); }
  if (!r.ok) throw refused(p, { status: r.status, text: await r.text() });
  return true;
}

// files: [{ name, data: Uint8Array, type }] (flat names, no folders). -> folder cid
export async function uploadFolder(p, key, files, { say = () => {}, label = 'qumint' } = {}) {
  if (!files.length) throw new Error('nothing to upload');
  const names = new Set();
  for (const f of files) {
    if (!f.name || /[\\/]/.test(f.name)) throw new Error(`bad file name: ${f.name}`);
    if (names.has(f.name)) throw new Error(`two files are both named ${f.name}`);
    names.add(f.name);
  }
  const total = files.reduce((n, f) => n + f.data.length, 0);
  const fd = new FormData();
  let u = p.url;
  if (p.kind === 'pinata') {
    const dir = (label.replace(/[^a-z0-9._-]+/gi, '-').slice(0, 40) || 'qumint');
    for (const f of files) fd.append('file', new Blob([f.data], { type: f.type || 'application/octet-stream' }), `${dir}/${f.name}`);
    fd.append('pinataMetadata', JSON.stringify({ name: dir }));
    fd.append('pinataOptions', JSON.stringify({ cidVersion: 1 }));
  } else {
    for (const f of files) fd.append('file', new Blob([f.data], { type: f.type || 'application/octet-stream' }), kuboName(f.name));
    u += '?wrap-with-directory=true&cid-version=1&pin=true';
  }
  say(`uploading to ipfs (${p.label})… 0% (${files.length} file${files.length > 1 ? 's' : ''})`);
  let r;
  for (let attempt = 0; ; attempt++) {
    r = await send(u, { Authorization: 'Bearer ' + key }, fd, (x) => say(`uploading to ipfs (${p.label})… ${Math.round(x * 100)}% (${files.length} file${files.length > 1 ? 's' : ''}, ${(total / 1048576).toFixed(1)} MB)`));
    if (r.status >= 500 && attempt < 2) { say(`${p.label} is busy, trying again…`); await new Promise((ok) => setTimeout(ok, 2000 * (attempt + 1))); continue; }
    break;
  }
  if (r.status < 200 || r.status >= 300) throw refused(p, r);
  if (p.kind === 'pinata') {
    let j; try { j = JSON.parse(r.text); } catch { throw new Error('pinata answered with something unexpected: ' + r.text.slice(0, 160)); }
    if (!j.IpfsHash) throw new Error('pinata did not return a folder link');
    return j.IpfsHash;
  }
  return folderCidFromKubo(r.text);
}
