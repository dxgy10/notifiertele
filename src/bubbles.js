// Holder bubble map (our own Bubblemaps-style picture) from GMGN top holders.
// Bubbles = top holders sized by % of supply; wallets funded by the same address are linked as a cluster;
// pools/LP are grey; tracked KOL wallets and the dev are labelled.
import fs from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { cfg, ROOT } from './config.js';
import { getJSON, rpc, mapLimit } from './http.js';
import { loadTracked, baseName, trackedHoldings } from './tracked.js';
import { mintInfo } from './chain.js';

const FONTS = ['Regular', 'SemiBold', 'Bold'].map(w => path.join(ROOT, 'assets', 'fonts', `Poppins-${w}.ttf`)).filter(f => fs.existsSync(f));
const cache = new Map();

export async function topHolders(chain, address, limit = 60) {
  const k = chain + address, c = cache.get(k);
  if (c && Date.now() - c.at < 3 * 60e3) return c.data;
  const q = new URLSearchParams({ chain, address, limit, timestamp: Math.floor(Date.now() / 1000), client_id: crypto.randomUUID() });
  const r = await getJSON(`https://openapi.gmgn.ai/v1/market/token_top_holders?${q}`, { headers: { 'X-APIKEY': cfg.gmgnKey, 'User-Agent': 'gmgn-cli/1.7.3' } });
  if (r?.code !== 0) throw new Error('gmgn holders: ' + (r?.message || r?.code));
  const data = r.data?.list || [];
  cache.set(k, { at: Date.now(), data });
  return data;
}

// first SOL funder of a wallet = sender of the system transfer in its oldest tx. Busy wallets (1000+ tx: CEX, bots) are not traced.
const funderCache = new Map();
async function firstFunder(addr) {
  if (funderCache.has(addr)) return funderCache.get(addr);
  let out = { from: null, busy: false };
  const sigs = await rpc(cfg.rpcUrl, 'getSignaturesForAddress', [addr, { limit: 1000 }]);
  if (sigs?.length >= 1000) out.busy = true;
  else for (const sg of (sigs || []).slice(-2).reverse()) {
    const tx = await rpc(cfg.rpcUrl, 'getTransaction', [sg.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }]);
    const ins = [...(tx?.transaction?.message?.instructions || []), ...(tx?.meta?.innerInstructions || []).flatMap(i => i.instructions)];
    const t = ins.find(i => i.program === 'system' && /^(transfer|createAccount|transferWithSeed)$/.test(i.parsed?.type || '') && (i.parsed.info.destination || i.parsed.info.newAccount) === addr);
    if (t?.parsed.info.source && t.parsed.info.source !== addr) { out.from = t.parsed.info.source; break; }
  }
  funderCache.set(addr, out);
  if (funderCache.size > 5000) funderCache.delete(funderCache.keys().next().value);
  return out;
}

// trace funding up to `hops` steps back (Solana only). Returns Map wallet -> funder for every traced step.
async function traceFunding(start, hops = 2, budget = 90) {
  const up = new Map(); let frontier = [...new Set(start)];
  for (let h = 0; h < hops && frontier.length && budget > 0; h++) {
    const batch = frontier.slice(0, budget); budget -= batch.length;
    const res = await mapLimit(batch, 6, a => firstFunder(a));
    const next = [];
    batch.forEach((a, i) => { const f = res[i]?.from; if (f && !up.has(a)) { up.set(a, f); next.push(f); } });
    frontier = [...new Set(next)].filter(a => !up.has(a));
  }
  return up;
}

const PAL = ['#2ee59d', '#38d6f5', '#b48cff', '#ff6b9a', '#9be15d', '#7dd3fc'];
const short = a => a.length > 12 ? a.slice(0, 4) + '…' + a.slice(-4) : a;
const X = s => String(s).replace(/[<&>]/g, '');

export async function bubbleMapPng(chain, address, symbol = '') {
  symbol = String(symbol || '').replace(/[^\x20-\u024F]/g, '').trim() || short(address);
  const list = (await topHolders(chain, address)).filter(h => +h.amount_percentage > 0).slice(0, 60);
  if (!list.length) return null;
  const tracked = new Map(loadTracked().map(w => [w.address.toLowerCase(), baseName(w.name)]));

  // holder nodes
  const nodes = list.map(h => {
    const tags = [...(h.tags || []), ...(h.maker_token_tags || [])];
    const pool = +h.addr_type === 2 || !!h.exchange;
    // Solana: an off-curve holder (program address) that is not a pool = lock / vesting / escrow (e.g. Streamflow), not a wallet
    const lock = !pool && chain === 'sol' && h.is_on_curve === false;
    return {
      id: h.address.toLowerCase(), addr: h.address, holder: true, pct: +h.amount_percentage * 100, pool, lock, 
      funderRaw: !pool && !h.native_transfer?.name ? (h.native_transfer?.from_address || '') : '',
      dev: tags.some(t => /creator|dev/i.test(t)), kol: tracked.get(h.address.toLowerCase()) || (h.twitter_username && !pool ? '@' + h.twitter_username : null),
      funder: !pool && !h.native_transfer?.name ? (h.native_transfer?.from_address || '').toLowerCase() : '',
    };
  });
  // tracked (KOL) wallets that hold the token but are outside the top list are added too
  if (chain === 'sol') {
    const th = await mintInfo(address).then(m => trackedHoldings(address, m.supply)).catch(() => null);
    for (const g of th || []) for (const w of g.wallets || []) {
      const ex = nodes.find(n => n.id === w.address.toLowerCase());
      if (ex) ex.kol = g.label;
      else if (w.pct >= 0.01) nodes.push({ id: w.address.toLowerCase(), addr: w.address, holder: true, pct: w.pct, pool: false, dev: false, kol: g.label, funderRaw: '' });
    }
  }
  // pools/LP are not drawn (only their % stays in the header)
  const lpPct = nodes.filter(n => n.pool).reduce((a, n) => a + n.pct, 0), lockPct = nodes.filter(n => n.lock).reduce((a, n) => a + n.pct, 0);
  for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].pool || nodes[i].lock) nodes.splice(i, 1);
  nodes.forEach(n => { n.r = n.pool ? Math.max(10, Math.sqrt(n.pct) * 15) : 9 + Math.sqrt(n.pct) * 20; });
  const byId = new Map(nodes.map(n => [n.id, n]));
  // funding chains: GMGN gives step 1; on Solana we trace further back on-chain (and step 1 for holders GMGN left blank)
  const up = new Map();
  for (const n of nodes) if (n.funderRaw) up.set(n.addr, n.funderRaw);
  if (chain === 'sol') {
    const blank = nodes.filter(n => n.holder && !n.pool && !n.funderRaw).map(n => n.addr);
    const t1 = await traceFunding(blank, 1, 40).catch(() => new Map());
    for (const [a, f] of t1) up.set(a, f);
    const t2 = await traceFunding([...new Set(up.values())].filter(f => !byId.has(f.toLowerCase())), 2, 90).catch(() => new Map());
    for (const [a, f] of t2) if (!up.has(a)) up.set(a, f);
  }
  const edges = [];
  for (const [a, f] of up) {
    const ka = a.toLowerCase(), kf = f.toLowerCase();
    if (ka === kf) continue;
    let fa = byId.get(kf); if (!fa) { fa = { id: kf, holder: false, r: 6 }; byId.set(kf, fa); nodes.push(fa); }
    let na = byId.get(ka); if (!na) { na = { id: ka, holder: false, r: 6 }; byId.set(ka, na); nodes.push(na); }
    edges.push([fa, na]);
  }
  // clusters = connected parts with 2+ holders
  const par = new Map(nodes.map(n => [n, n]));
  const find = n => par.get(n) === n ? n : (par.set(n, find(par.get(n))), par.get(n));
  for (const [a, b] of edges) par.set(find(a), find(b));
  const comp = new Map();
  for (const n of nodes) { const r = find(n); if (!comp.has(r)) comp.set(r, []); comp.get(r).push(n); }
  const clusters = [...comp.values()].filter(g => g.filter(n => n.holder).length > 1)
    .sort((a, b) => b.reduce((s, n) => s + (n.pct || 0), 0) - a.reduce((s, n) => s + (n.pct || 0), 0));
  clusters.forEach((g, i) => g.forEach(n => { n.cl = i; }));
  // drop funding wallets that link nothing (keeps the map clean)
  const keep = new Set(nodes.filter(n => n.holder || n.cl != null));
  for (let i = nodes.length - 1; i >= 0; i--) if (!keep.has(nodes[i])) nodes.splice(i, 1);
  for (let i = edges.length - 1; i >= 0; i--) if (!keep.has(edges[i][0]) || !keep.has(edges[i][1])) edges.splice(i, 1);

  // layout: spread out like Bubblemaps (repulsion + springs + soft circular boundary)
  const W = 1000, H = 820, CX = W / 2, CY = H / 2 + 20, RAD = 360;
  let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  nodes.forEach(n => { const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * RAD; n.x = CX + Math.cos(a) * d; n.y = CY + Math.sin(a) * d; });
  for (const [f, h] of edges) if (!f.holder) { f.x = h.x + (rnd() - 0.5) * 40; f.y = h.y + (rnd() - 0.5) * 40; }
  for (let it = 0; it < 700; it++) {
    const t = 1 - it / 700;
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j]; let dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 0.1;
      const want = a.r + b.r + 26;
      if (d < want * 1.6) { const p = (want * 1.6 - d) * 0.02 * (d < want ? 4 : 1); dx /= d; dy /= d; a.x -= dx * p; a.y -= dy * p; b.x += dx * p; b.y += dy * p; }
    }
    for (const [a, b] of edges) { const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, f = (d - (a.r + b.r + 34)) * 0.06; a.x += dx / d * f; a.y += dy / d * f; b.x -= dx / d * f; b.y -= dy / d * f; }
    for (const n of nodes) {
      const dx = n.x - CX, dy = n.y - CY, d = Math.hypot(dx, dy);
      if (d > RAD - n.r) { n.x = CX + dx / d * (RAD - n.r); n.y = CY + dy / d * (RAD - n.r); }
      n.x += (CX - n.x) * 0.0015 * t; n.y += (CY - n.y) * 0.0015 * t;
    }
  }

  const col = n => n.cl != null ? PAL[n.cl % PAL.length] : n.kol ? '#ffd166' : n.dev ? '#ff5d7a' : null;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Poppins">
<defs>
<radialGradient id="bg" cx="50%" cy="52%" r="65%"><stop offset="0" stop-color="#0b1434"/><stop offset="0.7" stop-color="#060a1c"/><stop offset="1" stop-color="#03050c"/></radialGradient>
<radialGradient id="nb" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#2b3657"/><stop offset="1" stop-color="#141a2f"/></radialGradient>
<radialGradient id="lp" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#3a4256"/><stop offset="1" stop-color="#1c2131"/></radialGradient>
${PAL.map((c, i) => `<radialGradient id="h${i}" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="${c}" stop-opacity="0.45"/><stop offset="1" stop-color="${c}" stop-opacity="0.12"/></radialGradient>`).join('')}
<radialGradient id="hk" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#ffd166" stop-opacity="0.5"/><stop offset="1" stop-color="#ffd166" stop-opacity="0.12"/></radialGradient>
<radialGradient id="hr" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#f0a03c" stop-opacity="0.22"/><stop offset="1" stop-color="#f0a03c" stop-opacity="0.06"/></radialGradient>
<radialGradient id="hd" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#ff5d7a" stop-opacity="0.5"/><stop offset="1" stop-color="#ff5d7a" stop-opacity="0.12"/></radialGradient>
<filter id="gl" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="5"/></filter>
<marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#8a96b8" fill-opacity="0.8"/></marker>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>`;
  // arrows (stop at the target's edge)
  for (const [a, b] of edges) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
    const x1 = a.x + dx / d * (a.r + 2), y1 = a.y + dy / d * (a.r + 2), x2 = b.x - dx / d * (b.r + 3), y2 = b.y - dy / d * (b.r + 3);
    const c = col(b) || col(a);
    s += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${c || '#8a96b8'}" stroke-opacity="${c ? 0.75 : 0.45}" stroke-width="1.2" marker-end="url(#ar)"/>`;
  }
  for (const n of [...nodes].sort((a, b) => b.r - a.r)) {
    const c = col(n), cx = n.x.toFixed(1), cy = n.y.toFixed(1);
    if (!n.holder) { s += `<circle cx="${cx}" cy="${cy}" r="${n.r}" fill="${c ? c + '33' : '#141a2f'}" stroke="${c || '#4a5578'}" stroke-width="1.3" stroke-dasharray="2.5 2"/>`; continue; }
    const fill = n.pool ? 'url(#lp)' : n.cl != null ? `url(#h${n.cl % PAL.length})` : n.kol ? 'url(#hk)' : n.dev ? 'url(#hd)' : 'url(#nb)';
    const inB = false;
    if (n.kol) s += `<circle cx="${cx}" cy="${cy}" r="${n.r + 3}" fill="none" stroke="#ffd166" stroke-width="4" opacity="0.7" filter="url(#gl)"/>`;
    else if (c && !inB) s += `<circle cx="${cx}" cy="${cy}" r="${n.r + 2}" fill="none" stroke="${c}" stroke-width="3" opacity="0.4" filter="url(#gl)"/>`;
    s += `<circle cx="${cx}" cy="${cy}" r="${n.r.toFixed(1)}" fill="${fill}" stroke="${n.kol ? '#ffd166' : c || (n.pool ? '#6b7489' : '#33405f')}" stroke-width="${n.kol ? 2.5 : c ? (inB ? 1.3 : 2) : 1}" stroke-opacity="${n.kol ? 1 : c ? (inB ? 0.75 : 0.95) : 0.7}"/>`;
    const label = n.kol ? null : (n.dev ? 'DEV' : n.pool ? 'LP' : null);
    if (label) s += `<text x="${cx}" y="${(n.y + n.r + 14).toFixed(1)}" font-size="12" font-weight="600" fill="${c || '#9aa6c4'}" text-anchor="middle">${X(label)} ${n.pct.toFixed(1)}%</text>`;
    else if (!n.kol && n.r >= 24) s += `<text x="${cx}" y="${(n.y + 4).toFixed(1)}" font-size="11" font-weight="600" fill="#c9d3ea" fill-opacity="0.85" text-anchor="middle">${n.pct.toFixed(1)}%</text>`;
  }
  // tracked wallet labels on top of everything (gold, with a dark outline so they stay readable)
  for (const n of nodes.filter(n => n.holder && n.kol)) {
    const t = `${X(n.kol)} ${n.pct.toFixed(2)}%`, ty = (n.y - n.r - 9).toFixed(1);
    s += `<text x="${n.x.toFixed(1)}" y="${ty}" font-size="13" font-weight="700" fill="#ffd166" stroke="#060a1c" stroke-width="4" paint-order="stroke" text-anchor="middle">${t}</text>`;
  }
  // header + compact stats
  const hold = nodes.filter(n => n.holder), wal = hold.filter(n => !n.pool).sort((a, b) => b.pct - a.pct);
  const top10 = wal.slice(0, 10).reduce((a, n) => a + n.pct, 0), pools = lpPct;
  const clPct = clusters.reduce((a, g) => a + g.reduce((b, n) => b + (n.pct || 0), 0), 0);
  s += `<text x="28" y="44" font-size="26" font-weight="700" fill="#ffffff">$${X(symbol)}</text>
<text x="28" y="68" font-size="14" fill="#7f8db3">Top 10 ${top10.toFixed(1)}% · LP ${pools.toFixed(1)}%${lockPct >= 0.1 ? ` · Locked ${lockPct.toFixed(1)}%` : ''} · ${clusters.length} cluster (${clPct.toFixed(1)}%)</text>`;
  const kols = nodes.filter(n => n.holder && n.kol).sort((a, b) => b.pct - a.pct);
  if (kols.length) s += `<text x="28" y="92" font-size="14" font-weight="600" fill="#ffd166">Tracked: ${X(kols.slice(0, 4).map(n => `${n.kol} ${n.pct.toFixed(2)}%`).join(', '))}${kols.length > 4 ? ` +${kols.length - 4}` : ''}</text>`;
  let ly = 44;
  clusters.slice(0, 4).forEach((g, i) => { const hs = g.filter(n => n.holder); s += `<circle cx="${W - 210}" cy="${ly - 5}" r="6" fill="${PAL[i % PAL.length]}"/><text x="${W - 196}" y="${ly}" font-size="13" fill="#c9d3ea">${hs.length} wallet · ${hs.reduce((a, n) => a + n.pct, 0).toFixed(1)}%</text>`; ly += 22; });
  s += `<text x="${W - 28}" y="${H - 20}" font-size="11" fill="#4d5a7c" text-anchor="end">garis = asal dana (on-chain, s/d 3 langkah) · ${short(address)}</text></svg>`;
  return new Resvg(s, { fitTo: { mode: 'width', value: W }, font: { fontFiles: FONTS, loadSystemFonts: !FONTS.length, defaultFontFamily: 'Poppins' } }).render().asPng();
}

// KOLs GMGN recognises among the top holders (wallets with a public X/Twitter handle) -> "🎤 KOL (GMGN): @a 1.18%, @b 0.5%"
export async function kolList(chain, address) {
  const l = await topHolders(chain, address).catch(() => null);
  const mine = new Set(loadTracked().map(w => w.address.toLowerCase())); // already shown as tracked wallets
  return (l || []).filter(h => h.twitter_username && +h.addr_type !== 2 && !h.exchange && !mine.has(h.address.toLowerCase()))
    .map(h => ({ handle: '@' + h.twitter_username, name: h.twitter_name || h.name || '', pct: +h.amount_percentage * 100 }))
    .filter(k => k.pct >= 0.01).sort((a, b) => b.pct - a.pct);
}
export async function kolLine(chain, address) {
  const k = await kolList(chain, address).catch(() => []);
  return k.length ? '🎤 KOL (GMGN): ' + k.slice(0, 6).map(x => `${x.handle} ${x.pct.toFixed(2)}%`).join(', ') + (k.length > 6 ? ` +${k.length - 6}` : '') : null;
}
export const withKol = (tracked, kol) => kol ? (tracked ? tracked + '\n' + kol : kol) : tracked;
