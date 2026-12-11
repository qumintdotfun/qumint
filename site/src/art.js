// Deterministic pixel art (same generator as the approved design).
// NFT art placeholders and the 7x7 seal "fingerprints".
export function px(seed, n, pal) {
  let h = 2166136261; const half = Math.ceil(n / 2); const rows = [];
  for (let y = 0; y < n; y++) {
    const r = [];
    for (let x = 0; x < half; x++) {
      const s = seed + ':' + x + ',' + y;
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
      r.push(pal[(h >>> 9) % pal.length]);
    }
    rows.push(r);
  }
  const out = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out.push(rows[y][x < half ? x : n - 1 - x]);
  return out;
}
export const artPal = ['#1B2A57', '#3A2463', '#183F3E', '#23244A', '#2B2C55', '#A58FE0', '#7FD8B4', '#5E4FA0', '#1B1C3A'];
export const livePal = ['#1B1C3A', '#1B1C3A', '#7FD8B4', '#2E9B74', '#183F3E', '#E2E0F2'];
export const brokenPal = ['#1B1C3A', '#1B1C3A', '#A58FE0', '#6E57C7', '#3A2463', '#E2E0F2'];

export function grid(seed, n, pal, cls = '') {
  const cells = px(seed, n, pal).map((c) => `<i style="background:${c}"></i>`).join('');
  return `<div class="px ${cls}" style="grid-template-columns:repeat(${n},minmax(0,1fr))" aria-hidden="true">${cells}</div>`;
}
export const nftArt = (asset) => grid('nft-' + asset, 12, artPal, 'art');
export const sealSigil = (sealHexOrId, intact) =>
  grid('seal-' + sealHexOrId, 7, intact ? livePal : brokenPal, intact ? 'sig' : 'sig broken');
