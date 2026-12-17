import { cfg } from './config.js';
import { getJSON } from './http.js';

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

// ---------- Jupiter Tokens API v2 ----------
const JUP = 'https://api.jup.ag/tokens/v2';
const jupHeaders = () => (cfg.jupKey ? { 'x-api-key': cfg.jupKey } : {});

export async function jupCategory(category, interval = '5m', limit = 100) {
  return getJSON(`${JUP}/${category}/${interval}?limit=${limit}`, { headers: jupHeaders() });
}
export async function jupToken(mint) {
  const r = await getJSON(`${JUP}/search?query=${mint}`, { headers: jupHeaders() });
  return (r || []).find(t => t.id === mint) || null;
}
export async function jupRecent() {
  return getJSON(`${JUP}/recent`, { headers: jupHeaders() });
}

// token age in hours (first pool creation, falls back to token createdAt)
export function tokenAgeHours(t) {
  const ts = Date.parse(t?.firstPool?.createdAt || t?.createdAt || '');
  return Number.isFinite(ts) ? (Date.now() - ts) / 3.6e6 : null;
}

// ---------- DexScreener ----------
export async function dexPairs(mint, chain = 'solana') {
  const r = await getJSON(`https://api.dexscreener.com/token-pairs/v1/${chain}/${mint}`);
  return Array.isArray(r) ? r : [];
}

// ---------- GeckoTerminal: buy/sell USD volume in the last `secs` seconds ----------
export async function geckoWindowVolume(poolAddr, secs = 60) {
  const r = await getJSON(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${poolAddr}/trades`);
  const trades = (r?.data || []).map(x => x.attributes);
  const now = Date.now(), from = now - secs * 1000;
  let buy = 0, sell = 0, n = 0, oldest = now;
  for (const t of trades) {
    const ts = Date.parse(t.block_timestamp); oldest = Math.min(oldest, ts);
    if (ts < from) continue;
    const v = parseFloat(t.volume_in_usd) || 0;
    if (t.kind === 'buy') buy += v; else sell += v; n++;
  }
  // API returns max 300 trades; if they all fall inside the window, scale up to cover it
  let scaled = false;
  if (trades.length >= 300 && oldest > from) {
    const k = (secs * 1000) / Math.max(1000, now - oldest);
    buy *= k; sell *= k; scaled = true;
  }
  return { buy, sell, total: buy + sell, trades: n, scaled };
}

// ---------- Meteora DLMM ----------
const MET = 'https://dlmm.datapi.meteora.ag';
export async function meteoraNewestPools(n = 50) {
  const r = await getJSON(`${MET}/pools?page_size=${n}&sort_by=pool_created_at:desc`);
  return r?.data || [];
}
// DLMM Pro (tick-based, beta) has its own data API with the same shape
const MET_PRO = 'https://dlmm-pro.datapi.meteora.ag';
export async function meteoraProNewestPools(n = 50) {
  const r = await getJSON(`${MET_PRO}/pools?page_size=${n}&sort_by=pool_created_at:desc`);
  return (r?.data || []).map(p => ({ ...p, _pro: true }));
}
export async function meteoraProPoolsForToken(mint) {
  const r = await getJSON(`${MET_PRO}/pools?page_size=100&query=${mint}`);
  return (r?.data || []).filter(p => (p.token_x?.address || p.token_x) === mint || (p.token_y?.address || p.token_y) === mint).map(p => ({ ...p, _pro: true }));
}
export async function meteoraPoolsForToken(mint) {
  const r = await getJSON(`${MET}/pools?page_size=200&query=${mint}`);
  return (r?.data || []).filter(p => p.token_x?.address === mint || p.token_y?.address === mint);
}

// ---------- GMGN OpenAPI (read-only): total fees exactly as shown on gmgn.ai ----------
const gmgnCache = new Map();
export async function gmgnTokenInfo(mint) {
  if (!cfg.gmgnKey) return null;
  const c = gmgnCache.get(mint);
  if (c && Date.now() - c.at < 2 * 60e3) return c.data;
  const q = new URLSearchParams({ chain: 'sol', address: mint, timestamp: Math.floor(Date.now() / 1000), client_id: crypto.randomUUID() });
  const r = await getJSON(`https://openapi.gmgn.ai/v1/token/info?${q}`, { headers: { 'X-APIKEY': cfg.gmgnKey, 'User-Agent': 'gmgn-cli/1.7.3' } });
  if (r?.code !== 0) throw new Error('gmgn: ' + (r?.message || r?.code));
  gmgnCache.set(mint, { at: Date.now(), data: r.data });
  return r.data;
}

// GMGN trending (catches brand-new tokens before Jupiter lists them). Cached 30s per chain+interval to respect GMGN rate limits.
const rankCache = new Map();
export async function gmgnRank(interval = '5m', limit = 100, chain = 'sol') {
  if (!cfg.gmgnKey) return [];
  const key = chain + interval, c = rankCache.get(key);
  if (c && Date.now() - c.at < 30e3) return c.data;
  rankCache.set(key, { at: Date.now(), data: c?.data || [] }); // even on error, wait 30s before retrying
  const q = new URLSearchParams({ chain, interval, limit, timestamp: Math.floor(Date.now() / 1000), client_id: crypto.randomUUID() });
  const r = await getJSON(`https://openapi.gmgn.ai/v1/market/rank?${q}`, { headers: { 'X-APIKEY': cfg.gmgnKey, 'User-Agent': 'gmgn-cli/1.7.3' } });
  if (r?.code !== 0) throw new Error('gmgn rank: ' + (r?.message || r?.code));
  const d = r.data?.data ?? r.data; // response is double-wrapped
  const data = d?.rank || [];
  rankCache.set(key, { at: Date.now(), data });
  return data;
}

// GMGN token info for any chain (BNB: chain 'bsc'); cached 2 min
export async function gmgnTokenInfoChain(chain, address) {
  if (chain === 'sol') return gmgnTokenInfo(address);
  if (!cfg.gmgnKey) return null;
  const k = chain + ':' + address, c = gmgnCache.get(k);
  if (c && Date.now() - c.at < 2 * 60e3) return c.data;
  const q = new URLSearchParams({ chain, address, timestamp: Math.floor(Date.now() / 1000), client_id: crypto.randomUUID() });
  const r = await getJSON(`https://openapi.gmgn.ai/v1/token/info?${q}`, { headers: { 'X-APIKEY': cfg.gmgnKey, 'User-Agent': 'gmgn-cli/1.7.3' } });
  if (r?.code !== 0) throw new Error('gmgn: ' + (r?.message || r?.code));
  gmgnCache.set(k, { at: Date.now(), data: r.data });
  return r.data;
}

// GMGN 1-minute candles: [{ t (sec), v (USD) }], oldest -> newest
export async function gmgnKline1m(mint, minutes = 8, resolution = '1m', chain = 'sol') {
  if (!cfg.gmgnKey) return null;
  const to = Math.floor(Date.now() / 1000), from = to - minutes * 60 - 60;
  const q = new URLSearchParams({ chain, address: mint, resolution, from: from * 1000, to: to * 1000, timestamp: to, client_id: crypto.randomUUID() }); // from/to in ms
  const r = await getJSON(`https://openapi.gmgn.ai/v1/market/token_kline?${q}`, { headers: { 'X-APIKEY': cfg.gmgnKey, 'User-Agent': 'gmgn-cli/1.7.3' } });
  if (r?.code !== 0) throw new Error('gmgn kline: ' + (r?.message || r?.code));
  const d = r.data?.data ?? r.data;
  const list = Array.isArray(d) ? d : d?.list || [];
  return list.map(c => ({ t: Number(c.time) > 1e12 ? Math.floor(Number(c.time) / 1000) : Number(c.time), v: parseFloat(c.volume) || 0 })).sort((a, b) => a.t - b.t);
}

export async function jupSearch(query) {
  const r = await getJSON(`${JUP}/search?query=${encodeURIComponent(query)}`, { headers: jupHeaders() });
  return Array.isArray(r) ? r : [];
}
