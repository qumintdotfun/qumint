// Collection social links. Stored in the collection's own json on Arweave as "qumint_links"
// (plus the common "external_url" for the website). No program change: set at launch.
export const LINK_KINDS = [
  ['x', 'X', 'https://x.com/yourcollection', /^https:\/\/(www\.)?(x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/?$/i],
  ['discord', 'discord', 'https://discord.gg/invite', /^https:\/\/(www\.)?(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]{2,40}\/?$/i],
  ['telegram', 'telegram', 'https://t.me/yourgroup', /^https:\/\/(www\.)?t\.me\/[A-Za-z0-9_+]{3,40}\/?$/i],
  ['website', 'website', 'https://yourcollection.com', /^https:\/\/[^\s"'<>]{4,120}$/i],
];

// "@name" or bare handles become full links; returns '' for empty.
export function normLink(kind, v) {
  v = String(v || '').trim();
  if (!v) return '';
  if (kind === 'x' && /^@?[A-Za-z0-9_]{1,15}$/.test(v)) return 'https://x.com/' + v.replace(/^@/, '');
  if (kind === 'telegram' && /^@?[A-Za-z0-9_]{3,40}$/.test(v)) return 'https://t.me/' + v.replace(/^@/, '');
  if (kind === 'discord' && /^[A-Za-z0-9-]{2,40}$/.test(v)) return 'https://discord.gg/' + v;
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  return v.replace(/^http:\/\//i, 'https://');
}

// form values -> { links, bad: [label...] }
export function readLinks(get) {
  const links = {}, bad = [];
  for (const [k, label, , re] of LINK_KINDS) {
    const v = normLink(k, get(k));
    if (!v) continue;
    if (re.test(v)) links[k] = v; else bad.push(label);
  }
  return { links, bad };
}

// from any metadata json -> clean links (only https, only known shapes)
export function linksFromJson(j) {
  const src = j && typeof j.qumint_links === 'object' && j.qumint_links ? j.qumint_links : {};
  const out = {};
  for (const [k, , , re] of LINK_KINDS) {
    const v = typeof src[k] === 'string' ? src[k].trim() : '';
    if (v && re.test(v)) out[k] = v;
  }
  if (!out.website && typeof j?.external_url === 'string' && LINK_KINDS[3][3].test(j.external_url.trim())) out.website = j.external_url.trim();
  return out;
}

export function addLinks(json, links) {
  if (!links || !Object.keys(links).length) return json;
  const o = { ...json, qumint_links: links };
  if (links.website && !o.external_url) o.external_url = links.website;
  return o;
}

const ICON = { x: '𝕏', discord: 'discord', telegram: 'telegram', website: 'website' };
export function linksHtml(links, esc) {
  const ks = LINK_KINDS.map(([k]) => k).filter((k) => links && links[k]);
  if (!ks.length) return '';
  return `<div class="row slinks" style="flex-wrap:wrap;gap:8px">${ks.map((k) => `<a class="chip" href="${esc(links[k])}" target="_blank" rel="noopener nofollow ugc">${ICON[k]} ↗</a>`).join('')}</div>`;
}
