import { linksFromJson } from './links.js';
// NFT metadata and art. Reads the creator's metadata link; never changes it.
// A launch link ending in "/" is a folder: collection.json + 1.json, 2.json, ...
// Any other link is shared by the collection and every NFT (an edition).
const cache = new Map();

export const gateway = (u) => {
  if (!u) return '';
  u = String(u).trim();
  if (u.startsWith('ipfs://')) return 'https://ipfs.io/ipfs/' + u.slice(7).replace(/^ipfs\//, '');
  // turbo-gateway serves new uploads at once; arweave.net can take an hour to see them
  if (u.startsWith('ar://')) return 'https://turbo-gateway.com/' + u.slice(5);
  if (u.startsWith('https://arweave.net/')) return 'https://turbo-gateway.com/' + u.slice(20);
  return u;
};
const isHttps = (u) => /^https:\/\//i.test(u);
const looksLikeImage = (u) => /\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i.test(u);

export const collectionUri = (base) => (base.endsWith('/') ? base + 'collection.json' : base);
export const assetUri = (base, n) => (base.endsWith('/') ? `${base}${n}.json` : base);

// -> { image, name, description, attributes } (fields may be empty). Never throws.
export function resolve(uri) {
  const u = gateway(uri);
  if (!u || !isHttps(u)) return Promise.resolve({});
  if (!cache.has(u)) cache.set(u, load(u));
  return cache.get(u);
}
async function load(u) {
  if (looksLikeImage(u)) return { image: u };
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch(u, { signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    clearTimeout(t);
    if (!r.ok) return {};
    const type = r.headers.get('content-type') || '';
    if (type.startsWith('image/')) return { image: u };
    const j = await r.json();
    const image = gateway(j.image || j.image_url || (j.properties?.files?.[0]?.uri) || '');
    const cover = gateway(typeof j.qumint_cover === 'string' ? j.qumint_cover : '');
    return {
      image: isHttps(image) || image.startsWith('data:image/') ? image : '',
      cover: isHttps(cover) ? cover : '',
      name: typeof j.name === 'string' ? j.name.slice(0, 80) : '',
      description: typeof j.description === 'string' ? j.description.slice(0, 600) : '',
      attributes: Array.isArray(j.attributes) ? j.attributes.slice(0, 30) : [],
      links: linksFromJson(j),
    };
  } catch { return {}; }
}

// After a render: any element with data-meta="<uri>" gets the art from that link.
// With data-cover it prefers the collection cover ("qumint_cover") when the link has one.
// The pixel placeholder stays if the link has no usable image.
export function hydrate(root = document) {
  root.querySelectorAll('[data-meta]').forEach(async (el) => {
    const uri = el.getAttribute('data-meta'), wantCover = el.hasAttribute('data-cover');
    el.removeAttribute('data-meta');
    const m0 = await resolve(uri);
    const m = wantCover && m0.cover ? { ...m0, image: m0.cover } : m0;
    if (!m.image || !el.isConnected) return;
    const img = new Image();
    img.alt = m.name || '';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.className = 'nftimg';
    img.onload = () => { el.querySelectorAll('.px.art,.tag').forEach((x) => x.remove()); el.prepend(img); };
    img.src = m.image;
    const cap = el.parentElement?.querySelector('[data-meta-name]');
    if (cap && m.name) cap.textContent = m.name;
  });
}
