// Telegram message formats
import { esc } from './notify.js';

export const usdK = v => {
  v = v || 0;
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  return '$' + v.toFixed(0);
};
export const price = p => {
  if (!p) return '$0';
  if (p >= 1) return '$' + p.toFixed(4);
  if (p >= 0.01) return '$' + p.toFixed(5);
  const s = p.toFixed(20).match(/^0\.(0*)(\d{1,4})/);
  return '$0.' + s[1] + s[2]; // e.g. $0.0001464
};
export const ageStr = h => h == null ? '?' : h < 1 ? Math.round(h * 60) + 'm' : h < 48 ? h.toFixed(1) + 'h' : Math.floor(h / 24) + 'd';
const yn = b => (b ? '✅' : '❌');

export const LINE = '———————————————';
export const zenithRow = mint => [{ text: '⚡ Open in Zenith', url: `https://t.me/zenith_lp_bot?start=ca_${mint}_${process.env.ZENITH_REF || 'dxgy10'}` }];
export const buttons = mint => [
  [{ text: '🦎 GM', url: `https://gmgn.ai/sol/token/${mint}` }, { text: '🫧 BM', callback_data: `bm:${mint}` }, { text: '🧑‍💻 Dev', callback_data: `dh:${mint}` }, { text: '🌊 Pool', callback_data: `pl:${mint}` }],
  [{ text: '📊 1m', callback_data: `c1:${mint}` }, { text: '📊 5m', callback_data: `c5:${mint}` }, { text: '📊 15m', callback_data: `c15:${mint}` }],
  zenithRow(mint),
];

// dev sold: GMGN creator status / balance (null if unknown)
export function devSold(gm) {
  if (!gm?.dev) return null;
  const st = gm.dev.creator_token_status || '';
  if (/close|sell|sold/i.test(st)) return true;
  if (gm.dev.creator_token_balance !== undefined) return Number(gm.dev.creator_token_balance) === 0;
  return null;
}

// % of supply still held by the dev
export function devPct(gm, t) {
  const bal = Number(gm?.dev?.creator_token_balance || 0);
  const sup = Number(gm?.total_supply || gm?.circulating_supply || t?.totalSupply || 0);
  if (!sup) return '?';
  const p = (bal / sup) * 100;
  return (p < 0.01 ? p.toFixed(4) : p.toFixed(2)) + '%';
}

/** t = Jupiter token, info = qualityCheck info, gm = GMGN token info (optional) */
export function volumeAlert(t, info, gm, { test = false, pvp = false, tracked = null, dev = [], title = null } = {}) {
  const s5 = t.stats5m || {};
  const ds = devSold(gm);
  const fee = info.feeSol != null ? `${info.feeSol.toFixed(1)} SOL` : info.organicLabel ? `organic ${info.organicLabel}` : '?';
  const details = [
    `💧 Liq: ${usdK(t.liquidity)} · ⏳ Age ${ageStr(info.ageH)}`,
    `📊 Vol 5m: <b>${usdK((s5.buyVolume || 0) + (s5.sellVolume || 0))}</b>`,
    `🟢 buy ${s5.numBuys ?? '?'} (${usdK(s5.buyVolume)}) / 🔴 sell ${s5.numSells ?? '?'} (${usdK(s5.sellVolume)})`,
    ...(gm?.visiting_count != null ? [`👁 Viewer ATM: <b>${gm.visiting_count}</b>${+gm.visiting_count < 150 ? ' · Viewers too low' : ''}`] : []),
    `👥 Top10: ${info.top10 != null ? info.top10.toFixed(1) + '%' : '?'}`,
    `🔐 Mint/freeze: ${yn(info.mintRevoked && info.freezeRevoked)}`,
    `🧑‍💻 Dev sold: ${ds == null ? '❔' : ds ? '✅' : '❌ (' + devPct(gm, t) + ')'}`,
    ...(tracked ? [esc(tracked)] : []),
  ].join('\n');
  // Sus: mcap < $200K and any of: no tracked wallet / KOL, GMGN viewers < 150 (only for tokens younger than 6h), top 10 < 10%
  const sus = t.mcap < 200e3 && (((!tracked || /No tracked wallet/i.test(tracked)) && !/KOL \(GMGN\)/.test(tracked || ''))
    || (gm?.visiting_count != null && +gm.visiting_count < 150 && info.ageH != null && info.ageH < 6) || (info.top10 != null && info.top10 < 10));
  return [
    title || `🚨 <b>VOLUME ALERT</b> 🚨${test ? '  <i>(tes)</i>' : ''}`,
    ...(pvp ? ['❗ <b>PVP DETECTED</b> ❗'] : []),
    LINE,
    `🪙 <b>$${esc((t.symbol || '').toLowerCase())}</b> · ${esc(t.name)}`,
    `<code>${t.id}</code>`,
    ...(sus ? ['🤨 <b>SUS</b>'] : []),
    ``,
    `💰 MCap: <b>${usdK(t.mcap)}</b> · 💲 Price ${price(t.usdPrice)}`,
    `💵 Total fees: <b>${fee}</b>`,
    `🚀 Launchpad: <b>${esc(gm?.launchpad_platform || gm?.launchpad || t.launchpad || 'DEX langsung')}</b>`,
    ``,
    `<blockquote expandable>${details}</blockquote>`,
  ].join('\n');
}

export const LINE2 = '━━━━━━━━━━━━━━━━━━━━';
// Meteora DLMM collect_fee_mode: 0 = fee in both tokens, 1 = fee only in token Y
const QUOTE_MINTS = ['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'];
export function feeMode(p) {
  const m = p.pool_config?.collect_fee_mode;
  if (m === 0) return 'Base + Quote';
  if (m === 1) return QUOTE_MINTS.includes(p.token_y?.address) ? 'Quote only' : 'Base only';
  return '?';
}
const short = a => (a ? a.slice(0, 4) + '…' + a.slice(-4) : '?');
const num2 = v => (v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

/** p = Meteora pool, t = Jupiter token, quoteSym = 'SOL'|'USDC', extra = { ageH, gm, creator, bal, creatorCount, test } */
export const poolUrl = p => p._pro ? `https://www.meteora.ag/dlmm-pro/${p.address}` : `https://app.meteora.ag/dlmm/${p.address}`;
export function dlmmAlert(p, t, quoteSym, x = {}) {
  const cfgp = p.pool_config || {};
  const ds = devSold(x.gm);
  const url = poolUrl(p), kind = p._pro ? 'DLMM PRO ' : '';
  return [
    x.filled
      ? `💧 <b>${kind}${quoteSym} POOL JUST FILLED</b> ${quoteSym === 'SOL' ? '🟣' : '🔵'} · TVL <b>${usdK(p.tvl || 0)}</b>${x.test ? '  <i>(tes)</i>' : ''}`
      : `🆕 <b>NEW ${kind}${quoteSym} POOL</b> ${quoteSym === 'SOL' ? '🟣' : '🔵'}${x.test ? '  <i>(tes)</i>' : ''}`,
    LINE2,
    `🪙 <b>$${esc((t.symbol || '').toLowerCase())}</b> · ${esc(t.name)}`,
    `<code>${t.id}</code>`,
    ``,
    p._pro ? `🏷️ DLMM Pro · Tick Spacing <b>${cfgp.tick_spacing}</b> · Base Fee <b>${cfgp.base_fee_pct}%</b>` : `🏷️ Bin Step <b>${cfgp.bin_step}</b> · Base Fee <b>${cfgp.base_fee_pct}%</b>`,
    `💸 Fee collection: <b>${feeMode(p)}</b>`,
    `💰 MCap: <b>${usdK(t.mcap)}</b>`,
    `⏳ Token Age: ${ageStr(x.ageH)}`,
    `🧑‍💻 Dev sold: ${ds == null ? '❔' : ds ? '✅' : '❌ (' + devPct(x.gm, t) + ')'}`,
    ``,
    `👤 Pool Creator: <a href="https://solscan.io/account/${x.creator}">${short(x.creator)}</a>`,
    `👛 Balance: ${num2(x.bal?.sol)} SOL · ${num2(x.bal?.usdc)} USDC`,
    `🔁 Pools created since scan: <b>${x.poolCount ?? 1}x</b>`,
    ``,
    `🔗 <code>${url}</code>`,
  ].join('\n');
}
export const dlmmButtons = (pool, mint, pro = false) => [
  [pro ? { text: '🌊 Open Meteora Pool', url: `https://www.meteora.ag/dlmm-pro/${pool}` } : { text: '🌊 Open Meteora Pool', url: `https://app.meteora.ag/dlmm/${pool}` }],
  zenithRow(mint),
];
