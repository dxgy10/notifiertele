// BNB Chain volume alert (GMGN data), same shape as the Solana rule:
//   5m volume >= BSC_MIN_VOL_5M with buy > sell, volume spread evenly (last 2 min of 30s candles: 3 of 4 >= BSC_SPREAD_MIN_30S,
//   no single candle > 50%), mcap >= BSC_MIN_MCAP, GMGN total fee >= BSC_MIN_FEE_BNB, not a tokenized stock.
// Same anti-spam as Solana: 6h cooldown per token, re-alert only on 2x volume or +100% mcap, else silent 24h.
import { gmgnRank, gmgnTokenInfoChain, gmgnKline1m } from './sources.js';
import { sleep } from './http.js';
import { sendTelegram, getState, saveState, log, esc, isPaused, markNotif, withTimeout } from './notify.js';
import { LINE } from './format.js';
import { trackedHoldingsEvm, trackedLine } from './tracked.js';
import { kolLine, withKol } from './bubbles.js';
import { EVM } from './chains.js';

const E = (k, d) => +(process.env[k] ?? d);
const C = {
  vol5: E('BSC_MIN_VOL_5M', 20000), spread30: E('BSC_SPREAD_MIN_30S', 2000), spreadPct: E('VOL_SPREAD_PCT', 75), maxShare: E('VOL_SPREAD_MAX_SHARE', 50),
  minMcap: E('BSC_MIN_MCAP', 120000), capMcap: E('VOL_CAP_MCAP', 10e6), spike30: E('VOL_SPIKE_30S', 100000), minFee: E('BSC_MIN_FEE_BNB', 3),
  scanMs: E('BSC_SCAN_SECONDS', 20) * 1e3,
  cooldownMs: E('VOL_COOLDOWN_MIN', 360) * 60e3, volX: E('VOL_REALERT_VOLUME_X', 2), mcapPct: E('VOL_REALERT_MCAP_PCT', 100), silentMs: E('VOL_SILENT_HOURS', 24) * 3.6e6,
};

const k = v => { const a = Math.abs(v || 0); return a >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : (v || 0).toFixed(0); };
const px = p => !p ? '-' : p >= 1 ? p.toFixed(4) : p.toPrecision(4);
const age = ts => { if (!ts) return '-'; const h = (Date.now() / 1000 - ts) / 3600; return h < 1 ? Math.round(h * 60) + 'm' : h < 48 ? h.toFixed(1) + 'h' : Math.round(h / 24) + 'd'; };
const devTxt = s => s === 'creator_close' ? '✅' : s === 'creator_hold' ? '❌ (masih hold)' : s ? '❔' : '❔';

export const evmButtons = (addr, chain = 'bsc') => {
  const c = EVM[chain], d = x => `${x}:${chain}:${addr}`;
  return [
    [{ text: '🦎 GM', url: `https://gmgn.ai/${c.gm}/token/${addr}` }, { text: '🫧 BM', callback_data: d('bm') }, { text: '🧑‍💻 Dev', callback_data: d('dh') }],
    [{ text: '📊 1m', callback_data: d('c1') }, { text: '📊 5m', callback_data: d('c5') }, { text: '📊 15m', callback_data: d('c15') }],
    [{ text: '⚡ Open in Zenith', url: `https://t.me/zenith_lp_bot?start=ca_${c.zenith}_${addr.replace(/^0x/i, '')}_${process.env.ZENITH_REF || 'dxgy10'}` }],
  ];
};
export const bscButtons = addr => evmButtons(addr, 'bsc');

export function bscAlert(r, info, v1, v5, { test = false, tracked = null, dev = [], chain = 'bsc' } = {}) {
  const ch = EVM[chain];
  const p = info?.price || {};
  const buys = +p.buys_5m || 0, sells = +p.sells_5m || 0, bv = +p.buy_volume_5m || 0, sv = +p.sell_volume_5m || 0;
  const top10 = +(info?.stat?.top_10_holder_rate ?? r.top_10_holder_rate ?? 0) * 100;
  const details = [
    `💧 Liq: $${k(+(info?.liquidity ?? r.liquidity))} · ⏳ Age ${age(+(info?.open_timestamp || r.open_timestamp || r.creation_timestamp))}`,
    `📊 Vol 1m: $${k(v1)} · 5m: $${k(v5)}`,
    `🟢 buy ${buys} ($${k(bv)}) / 🔴 sell ${sells} ($${k(sv)})`,
    ...((info?.visiting_count ?? r.visiting_count) != null ? [`👁 Viewer ATM: <b>${(info?.visiting_count ?? r.visiting_count)}</b>${+(info?.visiting_count ?? r.visiting_count) < 150 ? ' · Viewers too low' : ''}`] : []),
    `👥 Top10: ${top10.toFixed(1)}%`,
    `🧑‍💻 Dev sold: ${devTxt(info?.dev?.creator_token_status || r.creator_token_status)}`,
    ...(tracked ? [esc(tracked)] : []),
  ].join('\n');
  const lp = info?.launchpad_platform || info?.launchpad || r.launchpad_platform || r.launchpad;
  return [
    `🚨 <b>VOLUME ALERT · ${ch.label}</b> 🚨${test ? '  <i>(tes)</i>' : ''}`, LINE,
    `🪙 <b>$${esc(info?.symbol || r.symbol)}</b> · ${esc(info?.name || r.name)}`,
    `<code>${r.address}</code>`, '',
    `💰 MCap: <b>$${k(+r.market_cap)}</b> · 💲 Price $${px(+(p.price || r.price))}`,
    `💵 Total fees: <b>${(+info?.total_fee || 0).toFixed(2)} ${ch.native}</b>`,
    `🚀 Launchpad: <b>${esc(lp || 'DEX langsung')}</b>`, '',
    `<blockquote expandable>${details}</blockquote>`,
  ].join('\n');
}

// tokenized stocks/ETFs (Ondo "...on", xStocks "...x", Backed, etc.) and other non-meme assets:
// recognised by name, or by a small supply with a high unit price (memecoins are ~1B supply, fractions of a cent)
const STOCK_RE = /tokeni[sz]ed|xstock|\bondo\b|backed|\betf\b|\bstocks?\b|\bshares?\b|\btrust\b|\binc\.?\b|\bcorp\b|\brwa\b|treasur|t-?bill|\bbonds?\b|real estate|\bpaxg\b|\bxaut\b|tether gold/i;
// stablecoins and wrapped majors are never memes
const MAJOR_RE = /^(w?eth|w?bnb|w?btc|cbbtc|cbeth|wsteth|steth|reth|weeth|usdc|usdt|usdt0|usdc\.e|dai|usds|usde|susde|frax|lusd|gho|pyusd|usd0|usd1|eurc|fdusd|tusd)$/i;
export function isStockLike(r, info) {
  const name = `${info?.name || r.name || ''} ${info?.symbol || r.symbol || ''}`;
  if (STOCK_RE.test(name) || MAJOR_RE.test(String(info?.symbol || r.symbol || '').trim())) return true;
  const pr = +(info?.price?.price || r.price || 0);
  if (/usd|eur/i.test(name) && pr > 0.95 && pr < 1.05) return true; // any USD/EUR-pegged stablecoin
  const supply = +(info?.circulating_supply || info?.total_supply || r.total_supply || 0), price = +(info?.price?.price || r.price || 0);
  return supply > 0 && supply < 10e6 && price > 1;
}

// LP-worthy for EVM: small pool with volume pouring through it (fee turnover), not an old deep pool with normal trading.
//   liquidity <= EVM_MAX_LIQ and hourly volume (1h, or the 5m pace x12 for a fresh surge) >= EVM_MIN_TURNOVER x liquidity
const LIQ_MAX = +(process.env.EVM_MAX_LIQ ?? 300000), TURN_MIN = +(process.env.EVM_MIN_TURNOVER ?? 1);
export function lpWorthy(info, r = {}) {
  const liq = +(info?.liquidity ?? r.liquidity ?? 0), v1h = Math.max(+(info?.price?.volume_1h ?? 0), 12 * +(info?.price?.volume_5m ?? 0));
  if (!liq) return { ok: true, liq, v1h, turn: 0, why: 'liq tidak diketahui' };
  const turn = v1h / liq;
  const ok = liq <= LIQ_MAX && turn >= TURN_MIN;
  return { ok, liq, v1h, turn, why: liq > LIQ_MAX ? `liq $${k(liq)} > $${k(LIQ_MAX)}` : `vol/jam $${k(v1h)} cuma ${turn.toFixed(2)}x liq $${k(liq)}` };
}

// volume merata: last 2 minutes of closed 30s candles, 3 of 4 >= spread30, no candle > maxShare% of the window
async function spreadOk(addr) {
  const k = await gmgnKline1m(addr, 6, '30s', 'bsc');
  if (!k?.length) return { ok: true, note: 'kline kosong' };
  const now = Math.floor(Date.now() / 1000), cur = now - (now % 30);
  const win = k.filter(x => x.t < cur).slice(-4);
  const total = win.reduce((a, x) => a + x.v, 0) || 1, good = win.filter(x => x.v >= C.spread30).length;
  const share = Math.max(...win.map(x => x.v)) / total * 100;
  const need = win.length >= 4 ? Math.ceil(win.length * C.spreadPct / 100 - 1e-9) : win.length;
  return { ok: win.length >= 2 && good >= need && (win.length < 4 || share <= C.maxShare), good, n: win.length, share, v: win.map(x => Math.round(x.v)) };
}

function mayAlert(st, addr, v5, mcap) {
  const n = st.bscNotified[addr];
  if (!n) return true;
  const since = Date.now() - n.at;
  if (since < C.cooldownMs) return false;
  if (v5 >= n.vol5 * C.volX || mcap >= n.mcap * (1 + C.mcapPct / 100)) return true;
  return since > C.silentMs;
}

async function scanOnce() {
  const [r1, r5] = await Promise.all([gmgnRank('1m', 100, 'bsc'), gmgnRank('5m', 100, 'bsc')]);
  const v1 = new Map(r1.map(x => [x.address, +x.volume || 0]));
  const byAddr = new Map([...r5, ...r1].map(x => [x.address, x]));
  const st = getState(); st.bscNotified ||= {};
  const cands = [];
  for (const [addr, r] of byAddr) {
    const vol1 = v1.get(addr) || 0, vol5 = +(r5.find(x => x.address === addr)?.volume) || 0;
    const mcap = +r.market_cap || 0;
    if (mcap < C.minMcap) continue;
    if (mcap > C.capMcap && vol5 < C.spike30) continue;   // big caps: only if volume is pouring in
    if (isStockLike(r)) continue;
    if (vol5 < C.vol5) continue;
    if (!mayAlert(st, addr, vol5, mcap)) continue;
    cands.push({ addr, r, vol1, vol5, mcap });
  }
  if (cands.length) log('bsc', `${cands.length} kandidat: ${cands.map(c => c.r.symbol).join(', ')}`);
  for (const c of cands.slice(0, 5)) {
    const info = await gmgnTokenInfoChain('bsc', c.addr).catch(e => { log('bsc', `${c.r.symbol}: ${e.message}`); return null; });
    if (!info) continue;
    if (isStockLike(c.r, info)) { log('bsc', `${c.r.symbol} dilewati: token saham/ETF`); continue; }
    const fee = +info.total_fee || 0;
    if (fee < C.minFee) { log('bsc', `${c.r.symbol} gagal: total fee ${fee.toFixed(2)} BNB < ${C.minFee}`); continue; }
    const lw = lpWorthy(info, c.r);
    if (!lw.ok) { log('bsc', `${c.r.symbol} dilewati (LP tidak worth): ${lw.why}`); continue; }
    const bv = +info.price?.buy_volume_5m || 0, sv = +info.price?.sell_volume_5m || 0;
    if (bv <= sv) { log('bsc', `${c.r.symbol} gagal: buy ≤ sell (5m: $${k(bv)} / $${k(sv)})`); continue; }
    let sp = await spreadOk(c.addr).catch(e => ({ ok: true, note: e.message }));
    if (c.mcap > C.capMcap) {
      const top = Math.max(0, ...(sp.v || []));
      if (top < C.spike30) { log('bsc', `${c.r.symbol} dilewati: mcap $${k(c.mcap)} > $${k(C.capMcap)} tanpa candle 30s ≥ $${k(C.spike30)} (terbesar $${k(top)})`); continue; }
      sp = { ...sp, ok: true };
    }
    if (!sp.ok) { log('bsc', `${c.r.symbol} gagal: volume tidak merata (${sp.good}/${sp.n} candle ≥ $${k(C.spread30)}, terbesar ${Math.round(sp.share)}%) [${sp.v}]`); continue; }
    const tracked = withKol(await withTimeout(trackedHoldingsEvm(c.addr), 15e3, 'bsc tracked').then(trackedLine).catch(() => null), await withTimeout(kolLine('bsc', c.addr), 15e3, 'bsc kol').catch(() => null));
    await sendTelegram(bscAlert(c.r, info, c.vol1, c.vol5, { tracked }), bscButtons(c.addr), { kind: 'volume' });
    st.bscNotified[c.addr] = { at: Date.now(), vol5: c.vol5, mcap: c.mcap };
    markNotif('bsc', c.r.symbol); saveState();
    log('bsc', `NOTIF ${c.r.symbol} mcap $${k(c.mcap)} vol1m $${k(c.vol1)} vol5m $${k(c.vol5)} fee ${fee.toFixed(1)} BNB`);
  }
  for (const [a, n] of Object.entries(st.bscNotified)) if (Date.now() - n.at > 3 * 86400e3) delete st.bscNotified[a];
  return byAddr.size;
}

export async function runBscVolumeBot() {
  log('bsc', `bot volume BNB jalan (vol 5m ≥ $${k(C.vol5)} buy>sell + merata 30s ≥ $${k(C.spread30)}, mcap ≥ $${k(C.minMcap)}, fee ≥ ${C.minFee} BNB)`);
  let lastOk = 0;
  for (;;) {
    try {
      if (!isPaused()) {
        const n = await withTimeout(scanOnce(), 90e3, 'bsc scan');
        if (Date.now() - lastOk > 10 * 60e3) { log('bsc', `scan ok: ${n} token dicek`); lastOk = Date.now(); }
      }
    } catch (e) { log('bsc', 'error: ' + e.message); }
    await sleep(C.scanMs);
  }
}
