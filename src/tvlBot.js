// Pool TVL notifier — for CAs flagged by the volume bot, watched TVL_WATCH_HOURS (default 48h)
//  1) FILLED : a pool created after the scan goes from empty to funded
//  2) HIT    : total Meteora TVL (DLMM + DLMM Pro) > TVL_THICK_PCT % of mcap (default 13%)
//  3) QUIET  : after HIT, TVL < TVL_THIN_PCT % (default 7%) of mcap while 1m volume >= min and mcap >= min
import { cfg } from './config.js';
import { sleep } from './http.js';
import { meteoraPoolsForToken, meteoraProPoolsForToken, jupToken, dexPairs, geckoWindowVolume, tokenAgeHours, SOL_MINT, USDC_MINT } from './sources.js';
import { sendTelegram, getState, saveState, log, withTimeout } from './notify.js';
import { isPaused, markNotif } from './notify.js';
import { esc } from './notify.js';
import { usdK, ageStr, LINE2, feeMode, zenithRow } from './format.js';

const env = (k, d) => { const v = parseFloat(process.env[k]); return Number.isFinite(v) ? v : d; };
const T = {
  watchH: env('TVL_WATCH_HOURS', 48), hit: env('TVL_THICK_PCT', 13), quiet: env('TVL_THIN_PCT', 7),
  quietVol: env('TVL_QUIET_MIN_VOL_1M', 1000), quietMcap: env('TVL_QUIET_MIN_MCAP', 70000),
  filledUsd: env('TVL_FILLED_MIN_USD', 1), scanSec: env('TVL_SCAN_SECONDS', 60),
};
const QUOTE = { [SOL_MINT]: 'SOL', [USDC_MINT]: 'USDC' };

export function watchTvl(mint, symbol, since = Date.now()) {
  const st = getState(); st.tvlWatch = st.tvlWatch || {};
  const w = st.tvlWatch[mint];
  if (w) w.until = Date.now() + T.watchH * 3.6e6;
  else st.tvlWatch[mint] = { symbol, since, until: Date.now() + T.watchH * 3.6e6, stage: 'none', pools: {} };
  saveState();
}

const EVENTS = {
  filled: p => `🌊 A new ${p.pro ? 'DLMM Pro ' : ''}${p.quote} pool (${p.pro ? 'Tick ' + p.tick : 'Bin Step ' + p.bin} · ${p.fee}% - ${p.mode}) just got liquidity (${usdK(p.tvl)})${p.pro ? '.' : ' — part of the non-refundable bin rent has already been paid.'}`
    + (p.address ? `\n🔗 <a href="${p.pro ? 'https://www.meteora.ag/dlmm-pro/' : 'https://app.meteora.ag/dlmm/'}${p.address}">Pool</a>` : ''),
  hit: r => `🌊 <b>THICK TVL:</b> Total TVL has hit ${r.toFixed(1)}% of market cap.`,
  quiet: (r, v) => `🏜️ <b>THIN TVL:</b> TVL is thin again (${r.toFixed(1)}% of mcap) while volume is still running (~${usdK(v)}/min) for the last 5 minutes.`,
};

export function tvlAlert(kind, t, sum, extra = {}, test = false) {
  const ratio = t.mcap ? (sum.tvl / t.mcap) * 100 : 0;
  const line = kind === 'filled' ? EVENTS.filled(extra.pool) : kind === 'hit' ? EVENTS.hit(ratio) : EVENTS.quiet(ratio, extra.vol1m || 0);
  return [
    `💦 <b>TVL Notifier</b>${test ? '  <i>(test)</i>' : ''}`,
    '━━━━━━━━━━━━━━━━━━━━',
    `🪙 <b>$${esc((t.symbol || '').toLowerCase())}</b> · ${esc(t.name || '')}`,
    `<code>${t.id}</code>`,
    ``,
    `💰 MCap: <b>${usdK(t.mcap)}</b> · ⏳ Age ${ageStr(tokenAgeHours(t))}`,
    `🏊 Total Meteora TVL: <b>${usdK(sum.tvl)}</b>`,
    `DLMM TVL: ${usdK(sum.tvlDlmm)}`,
    `DLMM Pro TVL: ${usdK(sum.tvlPro)}`,
    '━━━━━━━━━━━━━━━━━━',
    line,
  ].join('\n');
}
export const tvlButtons = (mint, pool) => [
  ...(pool ? [[{ text: '🌊 Open Meteora Pool', url: `https://app.meteora.ag/dlmm/${pool}` }]] : []),
  [{ text: '🦎 GMGN', url: `https://gmgn.ai/sol/token/${mint}` }, { text: '📈 DexScreener', url: `https://dexscreener.com/solana/${mint}` }],
  [{ text: '📊 1m', callback_data: `c1:${mint}` }, { text: '📊 5m', callback_data: `c5:${mint}` }, { text: '📊 15m', callback_data: `c15:${mint}` }],
];

// DLMM + DLMM Pro pools of a token (Pro is beta: if its API fails, DLMM still counts)
export async function poolSummary(mint) {
  const [d, pr] = await Promise.all([meteoraPoolsForToken(mint), meteoraProPoolsForToken(mint).catch(() => [])]);
  const dlmm = d.filter(p => !p.is_blacklisted), pro = pr.filter(p => !p.is_blacklisted);
  const sumT = l => l.reduce((a, p) => a + (p.tvl || 0), 0);
  const pools = [...dlmm, ...pro], tvlDlmm = sumT(dlmm), tvlPro = sumT(pro);
  return { pools, dlmm, pro, tvlDlmm, tvlPro, tvl: tvlDlmm + tvlPro, n: dlmm.length, nPro: pro.length, maxTvl: Math.max(0, ...pools.map(p => p.tvl || 0)) };
}

async function vol1m(mint) {
  const pairs = (await dexPairs(mint)).sort((a, b) => (b.volume?.m5 || 0) - (a.volume?.m5 || 0)).slice(0, 2);
  let v = 0;
  for (const p of pairs) if ((p.volume?.m5 || 0) >= 500) v += (await geckoWindowVolume(p.pairAddress, 60)).total;
  return v;
}

async function checkToken(mint, w) {
  const [t, sum] = await Promise.all([jupToken(mint), poolSummary(mint)]);
  if (!t?.mcap) return;
  const ratio = (sum.tvl / t.mcap) * 100;
  // 1) newly filled pools (created after the scan)
  for (const p of sum.pools) {
    const prev = w.pools[p.address];
    const tvl = p.tvl || 0;
    if (prev === undefined && p.created_at < w.since) { w.pools[p.address] = tvl; continue; } // existed before scan: baseline
    const held = getState().pendingPools?.[p.address];  // a 2nd+ pool held back by the pool notifier: it announces the fill itself
    if (!w.filledSent && !held && (prev ?? 0) < T.filledUsd && tvl >= T.filledUsd) { // only once per token: the first LP in
      const other = (p.token_x?.address || p.token_x) === mint ? p.token_y : p.token_x;
      const info = { quote: QUOTE[other?.address || other] || other?.symbol, bin: p.pool_config?.bin_step, tick: p.pool_config?.tick_spacing, pro: !!p._pro, fee: p.pool_config?.base_fee_pct, mode: feeMode(p), address: p.address, tvl };
      await sendTelegram(tvlAlert('filled', t, sum, { pool: info }), [zenithRow(mint)], { kind: 'tvl' });
      w.filledSent = true;
      markNotif('tvl', t.symbol + ' (filled)');
      log('tvl', `FILLED ${t.symbol} ${p.name} ${usdK(tvl)}`);
    }
    w.pools[p.address] = tvl;
  }
  // 2) TVL hit / 3) quiet again
  if (w.stage !== 'hit' && ratio > T.hit) {
    await sendTelegram(tvlAlert('hit', t, sum), null, { kind: 'tvl' });
    w.stage = 'hit'; markNotif('tvl', t.symbol + ' (thick)'); log('tvl', `HIT ${t.symbol} ${ratio.toFixed(1)}%`);
  } else if (w.stage === 'hit' && ratio < T.quiet && t.mcap >= T.quietMcap) {
    const v = ((t.stats5m?.buyVolume || 0) + (t.stats5m?.sellVolume || 0)) / 5; // avg per minute, last 5 min
    if (v >= T.quietVol) {
      await sendTelegram(tvlAlert('quiet', t, sum, { vol1m: v }), null, { kind: 'tvl' });
      w.stage = 'quiet'; markNotif('tvl', t.symbol + ' (thin)'); log('tvl', `QUIET ${t.symbol} ${ratio.toFixed(1)}% vol ${usdK(v)}`);
    }
  }
}

export async function runTvlBot() {
  log('tvl', `bot TVL pool jalan (CA hasil scan, 48 jam, DLMM + DLMM Pro, thick > ${T.hit}%)`);
  const st = getState(); st.tvlWatch = st.tvlWatch || {};
  for (;;) {
    const started = Date.now();
    if (isPaused()) { await sleep(15000); continue; }
    for (const [m, w] of Object.entries(st.tvlWatch)) {
      if (w.until < Date.now()) { delete st.tvlWatch[m]; continue; }
      try { await withTimeout(checkToken(m, w), 120e3, 'tvl ' + w.symbol); } catch (e) { log('tvl', `${w.symbol} error: ${e.message}`); }
    }
    saveState();
    await sleep(Math.max(5000, T.scanSec * 1000 - (Date.now() - started)));
  }
}
