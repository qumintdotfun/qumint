// Generative art builder: pure logic (no DOM). Layers -> weighted, rule-checked, unique
// trait combos -> metadata in the launchpad's folder format (1.json, 2.json… + images).
// Same inputs + same shuffle code = the same collection, on any machine.

// ---- seeded randomness (mulberry32 seeded from a string) ----
export function rng(code) {
  let h = 1779033703 ^ String(code).length;
  for (const c of String(code)) { h = Math.imul(h ^ c.charCodeAt(0), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
export function shuffle(arr, r) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }

const IMG = /\.(png|jpe?g|webp|gif|avif)$/i;
const tidy = (s) => s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

// "03_Background" -> { order: 3, name: 'background' } ; "Blue Sky#40.png" -> { name: 'blue sky', weight: 40 }
export function layerName(folder) {
  const m = /^(\d+)[\s._-]+(.+)$/.exec(folder);
  return { order: m ? Number(m[1]) : null, name: tidy(m ? m[2] : folder) };
}
export function traitName(file) {
  const stem = file.replace(/\.[^.]+$/, '');
  const m = /^(.*?)#(\d+(?:\.\d+)?)$/.exec(stem);
  return { name: tidy(m ? m[1] : stem), weight: m ? Number(m[2]) : null };
}

// files: [{ path: 'root/01_background/blue#20.png', file }] (path = webkitRelativePath)
// -> { layers: [{ id, name, traits: [{ id, name, weight, file }], none: 0 }], errors: [] }
export function parseLayers(files) {
  const errors = []; const by = new Map(); let flat = 0;
  for (const { path, file } of files) {
    const parts = String(path).split(/[\\/]/).filter(Boolean);
    const fname = parts[parts.length - 1];
    if (fname.startsWith('.') || !IMG.test(fname)) continue;
    if (parts.length < 3) { flat++; continue; }
    const folder = parts[parts.length - 2];
    if (!by.has(folder)) by.set(folder, []);
    by.get(folder).push({ fname, file });
  }
  if (flat && !by.size) errors.push('put each layer in its own folder: background/, body/, eyes/… inside the folder you pick');
  const layers = [...by.entries()].map(([folder, list]) => {
    const ln = layerName(folder);
    const seen = new Set();
    const traits = list.sort((a, b) => a.fname.localeCompare(b.fname, 'en', { numeric: true })).map(({ fname, file }) => {
      const t = traitName(fname); let name = t.name || 'unnamed'; let k = 2;
      while (seen.has(name)) name = `${t.name} ${k++}`;
      seen.add(name);
      return { id: `${ln.name}/${name}`, name, weight: t.weight ?? 10, file };
    });
    return { id: ln.name, folder, order: ln.order, name: ln.name, traits, none: 0 };
  });
  layers.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.folder.localeCompare(b.folder, 'en', { numeric: true }));
  if (!layers.length && !errors.length) errors.push('no images found. layers must be png, jpg, webp or gif');
  return { layers, errors };
}

// chance (0..1) of each trait in its layer, 'none' included
export function shares(layer) {
  const tot = layer.traits.reduce((s, t) => s + Math.max(0, t.weight), 0) + Math.max(0, layer.none);
  return { tot, of: (w) => (tot > 0 ? Math.max(0, w) / tot : 0) };
}
// how many different combos the layers allow (ignores rules), capped
export function combos(layers) {
  let n = 1;
  for (const l of layers) { const k = l.traits.filter((t) => t.weight > 0).length + (l.none > 0 ? 1 : 0); n *= Math.max(1, k); if (n > 1e15) return Infinity; }
  return n;
}

// every combo that passes the rules, with its chance weight. null when there are too many to list.
export function allCombos(layers, rules, cap = 200000) {
  if (combos(layers) > cap) return null;
  const opts = layers.map((l) => [...l.traits.filter((t) => t.weight > 0).map((t) => [t, t.weight]), ...(l.none > 0 || !l.traits.some((t) => t.weight > 0) ? [[null, Math.max(l.none, 1)]] : [])]);
  const out = [];
  const walk = (i, picks, w) => {
    if (i === layers.length) { if (!breaks(picks, rules)) out.push({ picks: picks.slice(), w }); return; }
    for (const [t, tw] of opts[i]) { picks.push(t); walk(i + 1, picks, w * tw); picks.pop(); }
  };
  walk(0, [], 1);
  return out;
}
// how many combos survive the rules (exact when listable, else the no-rules count)
export function validCount(layers, rules) { const all = allCombos(layers, rules); return all ? all.length : combos(layers); }

function pickOne(layer, r) {
  const { tot } = shares(layer);
  if (tot <= 0) return null;
  let x = r() * tot;
  for (const t of layer.traits) { if (t.weight <= 0) continue; x -= t.weight; if (x < 0) return t; }
  return null; // landed in 'none'
}
// rules: [{ a: traitId, kind: 'never'|'needs', b: traitId }]
export function breaks(picks, rules) {
  const has = new Set(picks.filter(Boolean).map((t) => t.id));
  for (const { a, kind, b } of rules) {
    if (kind === 'never' && has.has(a) && has.has(b)) return true;
    if (kind === 'needs' && has.has(a) && !has.has(b)) return true;
  }
  return false;
}
export function pickCombo(layers, rules, r, tries = 300) {
  for (let i = 0; i < tries; i++) {
    const p = layers.map((l) => pickOne(l, r));
    if (!breaks(p, rules)) return p;
  }
  return null;
}
export const dnaOf = (picks) => picks.map((t) => (t ? t.id : '-')).join('|');

// Plans the whole collection. ones: [{ name, file }] (1/1 pieces, part of `count`).
// -> { items: [{ n, kind: 'gen'|'one', picks?, one? }], errors: [] }  (n = 1..count, mint order)
export function plan({ layers, rules = [], ones = [], count, code, unique = true }) {
  const errors = [];
  const r = rng(code);
  const genCount = count - ones.length;
  if (!Number.isInteger(count) || count < 1) errors.push('pick how many NFTs to make');
  if (genCount < 0) errors.push(`you have ${ones.length} 1/1s but only ${count} NFTs in total`);
  if (errors.length) return { items: [], errors };
  if (genCount > 0 && !layers.length) return { items: [], errors: ['add your layers first'] };
  const room = validCount(layers, rules);
  if (unique && genCount > room) return { items: [], errors: [`your layers${rules.length ? ' and rules' : ''} only allow ${room.toLocaleString('en-US')} different combos. add traits, turn off "every NFT unique", or make fewer`] };
  const seen = new Set(); const gen = [];
  let budget = genCount * 60 + 2000;
  while (gen.length < genCount && budget-- > 0) {
    const p = pickCombo(layers, rules, r);
    if (!p) break;
    const d = dnaOf(p);
    if (unique && seen.has(d)) continue;
    seen.add(d); gen.push(p);
  }
  if (unique && gen.length < genCount) {
    // random draws keep hitting the same combos: finish by drawing (weighted) from the unused ones
    const left = (allCombos(layers, rules) || []).filter((c) => !seen.has(dnaOf(c.picks)));
    while (gen.length < genCount && left.length) {
      const tot = left.reduce((a, c) => a + c.w, 0); let x = r() * tot; let k = 0;
      for (; k < left.length - 1; k++) { x -= left[k].w; if (x < 0) break; }
      const [c] = left.splice(k, 1); seen.add(dnaOf(c.picks)); gen.push(c.picks);
    }
  }
  if (gen.length < genCount) return { items: [], errors: [`only found ${gen.length} of ${genCount} ${unique ? 'unique ' : ''}combos that pass your rules. loosen a rule, add traits, or make fewer`] };
  const all = [...gen.map((picks) => ({ kind: 'gen', picks })), ...ones.map((one) => ({ kind: 'one', one }))];
  shuffle(all, r);
  return { items: all.map((it, i) => ({ ...it, n: i + 1 })), errors };
}

// counts per trait (and 1/1s) over a planned collection
export function rarity(layers, items) {
  const out = layers.map((l) => ({ layer: l.name, rows: new Map([...l.traits.map((t) => [t.name, 0]), ['none', 0]]) }));
  let ones = 0;
  for (const it of items) {
    if (it.kind === 'one') { ones++; continue; }
    it.picks.forEach((t, i) => { const m = out[i].rows; const k = t ? t.name : 'none'; m.set(k, (m.get(k) || 0) + 1); });
  }
  out.forEach((o) => { if (!o.rows.get('none')) o.rows.delete('none'); });
  return { layers: out, ones, total: items.length };
}

// metadata json for NFT n. image is the bare file name; the launch page swaps in the arweave link.
export function meta(it, { name, desc, ext, mime, layerNames = [] }) {
  const title = `${name} #${it.n}`;
  const image = `${it.n}.${ext}`;
  const attributes = it.kind === 'one'
    ? [{ trait_type: '1 of 1', value: it.one.name }]
    : it.picks.map((t, i) => (t ? { trait_type: layerNames[i] || `layer ${i + 1}`, value: t.name } : null)).filter(Boolean);
  return {
    name: title,
    description: (desc || '').replaceAll('{name}', title).replaceAll('{n}', String(it.n)),
    image,
    attributes,
    properties: { files: [{ uri: image, type: mime }], category: 'image' },
  };
}

export function rarityCsv(rar) {
  const lines = ['layer,trait,count,percent'];
  for (const l of rar.layers) for (const [k, v] of l.rows) lines.push(`"${l.layer}","${k}",${v},${((v * 100) / rar.total).toFixed(2)}`);
  if (rar.ones) lines.push(`"1/1","(all)",${rar.ones},${((rar.ones * 100) / rar.total).toFixed(2)}`);
  return lines.join('\n') + '\n';
}

// ---- minimal zip writer (stored, no compression: images are already compressed) ----
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
// entries: [{ name, data: Uint8Array }] -> array of Uint8Array parts (wrap in a Blob)
export function zip(entries) {
  const te = new TextEncoder(); const parts = []; const central = []; let off = 0;
  const dosT = 0, dosD = (2026 - 1980) << 9 | 12 << 5 | 1;
  for (const { name, data } of entries) {
    const nb = te.encode(name); const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, dosT, true); h.setUint16(12, dosD, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, nb.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), nb, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, dosT, true); c.setUint16(14, dosD, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const csize = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  return [...parts, ...central, new Uint8Array(e.buffer)];
}
