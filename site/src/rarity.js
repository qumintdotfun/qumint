// Trait rarity for generative collections.
// score(NFT) = sum over trait types of 1 / (share of NFTs with the same value). A missing trait type
// counts as the value "none", so a 1/1 with no regular traits ranks high. Rank 1 = rarest.
// Ranks need the whole folder, so they exist only once the art is public (instant, or after the reveal).
import { gateway } from './meta.js';

const norm = (v) => (v === undefined || v === null || v === '' || /^none$/i.test(String(v).trim()) ? 'none' : String(v).slice(0, 80));
const typeOf = (a) => String(a.trait_type ?? 'trait').slice(0, 60) || 'trait';

// items: [{ key, name?, image?, attributes: [{ trait_type, value }] }]
// -> { total, types: [{ type, values: [{ value, count }] }], byKey: Map(key -> { score, rank, traits: [{ type, value, count, share }] }), order: [key...] rarest first }
export function rank(items) {
  const total = items.length;
  const types = new Map();
  const rows = items.map((it) => {
    const m = new Map();
    for (const a of it.attributes || []) if (a && typeof a === 'object') m.set(typeOf(a), norm(a.value));
    for (const t of m.keys()) if (!types.has(t)) types.set(t, new Map());
    return m;
  });
  for (const m of rows) for (const [t, vals] of types) { const v = m.get(t) ?? 'none'; vals.set(v, (vals.get(v) || 0) + 1); }
  const byKey = new Map();
  items.forEach((it, i) => {
    let score = 0; const traits = [];
    for (const [t, vals] of types) {
      const v = rows[i].get(t) ?? 'none'; const c = vals.get(v);
      score += total / c;
      traits.push({ type: t, value: v, count: c, share: c / total });
    }
    byKey.set(it.key, { key: it.key, n: it.n ?? it.key, score, rank: 0, traits, name: it.name || '', image: it.image || '' });
  });
  const order = [...byKey.keys()].sort((a, b) => byKey.get(b).score - byKey.get(a).score || a - b);
  let prev = null, r = 0;
  order.forEach((k, i) => { const s = byKey.get(k).score; if (prev === null || Math.abs(s - prev) > 1e-9) { r = i + 1; prev = s; } byKey.get(k).rank = r; });
  return {
    total, byKey, order,
    types: [...types].map(([type, vals]) => ({ type, values: [...vals].map(([value, count]) => ({ value, count })).sort((a, b) => a.count - b.count || a.value.localeCompare(b.value)) })),
  };
}

// Which json files make up the collection, and the NFT number each one belongs to.
// launch: { uri, maxSupply }, reveal: { revealed, files, offset } | null -> [{ n, file }] or null (no ranks yet)
export function filesOf(launch, reveal) {
  if (!launch.uri.endsWith('/')) return null;
  if (reveal && !reveal.revealed) return null;
  const out = [];
  for (let n = 1; n <= launch.maxSupply; n++) out.push({ n, file: reveal ? ((n - 1 + reveal.offset) % reveal.files) + 1 : n });
  return out;
}

// Fetch every json once (cached for the visit and in localStorage: the folders are permanent).
const mem = new Map();
const CK = 'qm-rar2:';
export async function load(base, list, onProg = () => {}) {
  const key = base + '|' + list.length;
  if (mem.has(key)) return mem.get(key);
  try {
    const c = JSON.parse(localStorage.getItem(CK + key) || 'null');
    if (c && c.v === 1 && c.items.length === list.length) { const r = rank(c.items); mem.set(key, r); return r; }
  } catch { /* ignore */ }
  const root = gateway(base);
  const items = new Array(list.length); let done = 0, failed = 0, i = 0;
  const one = async (j) => {
    const { n, file } = list[j];
    try {
      const r = await fetch(`${root}${file}.json`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!r.ok) throw new Error(String(r.status));
      const m = await r.json();
      const raw = String(m.image || m.properties?.files?.[0]?.uri || '');
      const img = gateway(raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw) ? base + raw.replace(/^\.?\//, '') : raw);
      items[j] = { key: file, n, name: typeof m.name === 'string' ? m.name.slice(0, 80) : '', image: /^https:\/\//.test(img) ? img : '',
        attributes: Array.isArray(m.attributes) ? m.attributes.slice(0, 40).map((a) => ({ trait_type: a?.trait_type, value: a?.value })) : [] };
    } catch { failed++; items[j] = { key: file, n, name: '', image: '', attributes: [] }; }
    done++; if (done % 10 === 0 || done === list.length) onProg(done, list.length);
  };
  const worker = async () => { while (i < list.length) await one(i++); };
  await Promise.all(Array.from({ length: Math.min(12, list.length) }, worker));
  if (failed > list.length * 0.05) throw new Error(`couldn't read ${failed} of ${list.length} metadata files. try again in a minute.`);
  const r = rank(items);
  mem.set(key, r);
  try { localStorage.setItem(CK + key, JSON.stringify({ v: 1, items })); } catch { /* full: fine */ }
  return r;
}
// file number from an asset's metadata link, if it sits in the collection folder
export function fileFromUri(base, uri) {
  if (!uri || !base.endsWith('/') || !uri.startsWith(base)) return null;
  const m = /^(\d+)\.json$/.exec(uri.slice(base.length));
  return m ? Number(m[1]) : null;
}
export const pctTxt = (s) => { const v = s * 100; return v < 0.1 ? '<0.1%' : v < 10 ? v.toFixed(1).replace(/\.0$/, '') + '%' : Math.round(v) + '%'; };
