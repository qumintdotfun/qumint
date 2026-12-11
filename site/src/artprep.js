// Turns a creator's generated folder (images + 1.json, 2.json… + optional collection.json)
// into upload jobs, then rewrites each json to point at the uploaded images.
// Pure logic: works on { name, size, bytes() } objects so it can be tested outside a browser.

const isUrl = (s) => /^[a-z][a-z0-9+.-]*:/i.test(s);
const base = (s) => String(s).split(/[\\/]/).pop().split('?')[0];
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm', glb: 'model/gltf-binary', mp3: 'audio/mpeg', wav: 'audio/wav', html: 'text/html' };
export const mimeOf = (name) => MIME[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
const dec = new TextDecoder();

// fields in a metadata json that point at media
function refs(j) {
  const out = [];
  if (typeof j.image === 'string') out.push(['image', j.image]);
  if (typeof j.animation_url === 'string') out.push(['animation_url', j.animation_url]);
  (j.properties?.files || []).forEach((f, i) => { if (f && typeof f.uri === 'string') out.push(['file' + i, f.uri]); });
  return out;
}
function setRef(j, field, v) {
  if (field === 'image' || field === 'animation_url') j[field] = v;
  else j.properties.files[Number(field.slice(4))].uri = v;
}

// files: [{ name, size, bytes: async () => Uint8Array }]
// -> { count, jsons: Map<n, obj>, collection: obj|null, media: Map<basename, file>, errors: [] }
export async function scanFolder(files) {
  const byName = new Map();
  for (const f of files) if (!base(f.name).startsWith('.')) byName.set(base(f.name), f);
  const nums = [...byName.keys()].map((k) => /^(\d+)\.json$/.exec(k)).filter(Boolean).map((m) => Number(m[1]));
  const errors = [];
  const count = nums.length ? Math.max(...nums) : 0;
  if (!count) return { count: 0, jsons: new Map(), collection: null, media: new Map(), errors: ['no 1.json, 2.json… found in this folder'] };
  const lacking = [];
  for (let k = 1; k <= count; k++) if (!byName.has(`${k}.json`)) lacking.push(`${k}.json`);
  if (lacking.length) errors.push(`missing ${lacking.slice(0, 5).join(', ')}${lacking.length > 5 ? ` and ${lacking.length - 5} more` : ''}`);
  const parse = async (f) => { try { return JSON.parse(dec.decode(await f.bytes())); } catch { errors.push(`${base(f.name)} is not valid json`); return null; } };
  const jsons = new Map();
  for (let k = 1; k <= count; k++) { const f = byName.get(`${k}.json`); if (f) { const j = await parse(f); if (j) jsons.set(k, j); } }
  const cf = byName.get('collection.json');
  const collection = cf ? await parse(cf) : null;
  const media = new Map();
  const notFound = new Set();
  for (const [label, j] of [...jsons.entries(), ['collection', collection]]) {
    if (!j) continue;
    for (const [, v] of refs(j)) {
      if (!v || isUrl(v)) continue;
      const f = byName.get(base(v));
      if (f) media.set(base(v), f); else notFound.add(`${label === 'collection' ? 'collection' : label}.json → ${base(v)}`);
    }
  }
  if (notFound.size) errors.push(`these files point at images that aren't in the folder: ${[...notFound].slice(0, 4).join(', ')}${notFound.size > 4 ? '…' : ''}`);
  for (const [k, j] of jsons) if (!refs(j).some(([f]) => f === 'image')) { errors.push(`${k}.json has no "image"`); break; }
  return { count, jsons, collection, media, errors };
}

// After the media upload: write final urls into every json. ids: Map<basename, arweave id>.
// -> Map<'1.json'|…|'collection.json', Uint8Array> (these exact bytes are what gets hashed and uploaded)
export function finalize(scan, ids, urlOf, { name, description } = {}) {
  const te = new TextEncoder();
  const fix = (j) => {
    const c = structuredClone(j);
    for (const [field, v] of refs(c)) if (v && !isUrl(v)) setRef(c, field, urlOf(ids.get(base(v))));
    return c;
  };
  const out = new Map();
  for (let k = 1; k <= scan.count; k++) out.set(`${k}.json`, te.encode(JSON.stringify(fix(scan.jsons.get(k)))));
  let col = scan.collection ? fix(scan.collection) : null;
  if (!col) {
    const first = JSON.parse(new TextDecoder().decode(out.get('1.json')));
    col = { name: name || first.name || 'collection', description: description || '', image: first.image };
  }
  out.set('collection.json', te.encode(JSON.stringify(col)));
  return out;
}

// One image -> the metadata json every NFT of an edition (or a placeholder) shares.
export function editionJson({ name, description, imageUrl, type }) {
  return new TextEncoder().encode(JSON.stringify({
    name, description: description || '', image: imageUrl,
    properties: { files: [{ uri: imageUrl, type }], category: type.startsWith('video/') ? 'video' : 'image' },
  }));
}
