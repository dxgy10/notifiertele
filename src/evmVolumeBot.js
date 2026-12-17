// Volume alert for Base, Ethereum and Robinhood Chain (GMGN data), same shape as SOL/BNB:
//   1m volume >= $10K for 2 minutes in a row, or 5m volume >= $50K, buy > sell (5m), volume spread over the last 2 min of 30s candles
//   (3 of 4 >= EVM_SPREAD_MIN_30S, no candle > 50%), mcap >= $500K, GMGN total fee >= 0.5 ETH,
//   no stocks / RWA / stablecoins. Above $10M mcap only with >= $100K in the last minute.
// Same anti-spam as SOL/BNB: 6h cooldown per token, re-alert only on 2x volume or +100% mcap, else silent 24h.
import { gmgnRank, gmgnTokenInfoChain, gmgnKline1m } from './sources.js';
import { sleep } from './http.js';
import { sendTelegram, getState, saveState, log, isPaused, markNotif, withTimeout } from './notify.js';
import { trackedHoldingsEvm, trackedLine } from './tracked.js';
import { kolLine, withKol } from './bubbles.js';
import { bscAlert, evmButtons, isStockLike, lpWorthy } from './bscVolumeBot.js';
import { EVM } from './chains.js';

const E = (k, d) => +(process.env[k] ?? d);
const C = {
  vol1: E('EVM_MIN_VOL_1M', 10000), vol5: E('EVM_MIN_VOL_5M', 50000), spread30: E('EVM_SPREAD_MIN_30S', 2500),
  spreadPct: E('VOL_SPREAD_PCT', 75), maxShare: E('VOL_SPREAD_MAX_SHARE', 50),
  minMcap: E('EVM_MIN_MCAP', 500000), capMcap: E('VOL_CAP_MCAP', 10e6), bigVol1: E('EVM_BIG_VOL_1M', 100000), minFee: E('EVM_MIN_FEE_ETH', 0.5),
  scanMs: E('EVM_SCAN_SECONDS', 90) * 1e3, // full cycle over all EVM chains (GMGN rate limit)
  cooldownMs: E('VOL_COOLDOWN_MIN', 360) * 60e3, volX: E('VOL_REALERT_VOLUME_X', 2), mcapPct: E('VOL_REALERT_MCAP_PCT', 100), silentMs: E('VOL_SILENT_HOURS', 24) * 3.6e6,
};
export const EVM_CHAINS = (process.env.EVM_CHAINS || 'base,eth,robinhood').split(',').map(s => s.trim()).filter(c => EVM[c]);
export const notifiedKey = chain => chain + 'Notified';
const k = v => { const a = Math.abs(v || 0); return a >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : (v || 0).toFixed(0); };

// 30s candles: last closed minute volume + spread check over the last 2 minutes
async function candles(chain, addr) {
  const kl = await gmgnKline1m(addr, 6, '30s', chain);
  if (!kl?.length) return null;
  const now = Math.floor(Date.now() / 1000), cur = now - (now % 30);
  const win = kl.filter(x => x.t < cur).slice(-4);
  const total = win.reduce((a, x) => a + x.v, 0) || 1, good = win.filter(x => x.v >= C.spread30).length;
  const share = Math.max(...win.map(x => x.v)) / total * 100;
  const need = win.length >= 4 ? Math.ceil(win.length * C.spreadPct / 100 - 1e-9) : win.length;
  return { vol1: win.slice(-2).reduce((a, x) => a + x.v, 0), vol1prev: win.length >= 4 ? win.slice(-4, -2).reduce((a, x) => a + x.v, 0) : 0, ok: win.length >= 2 && good >= need && (win.length < 4 || share <= C.maxShare),
    good, n: win.length, share, v: win.map(x => Math.round(x.v)) };
}

function mayAlert(seen, addr, v5, mcap) {
  const n = seen[addr];
  if (!n) return true;
  const since = Date.now() - n.at;
  if (since < C.cooldownMs) return false;
  if (v5 >= n.vol5 * C.volX || mcap >= n.mcap * (1 + C.mcapPct / 100)) return true;
  return since > C.silentMs;
}

// evaluate one token; force=true skips rules (for /testvol-style samples)
export async function evmEvaluate(chain, r, { force = false, test = false, chatOnly = null } = {}) {
  const ch = EVM[chain], tag = chain, sym = r.symbol;
  const info = await gmgnTokenInfoChain(ch.gm, r.address).catch(e => { log(tag, `${sym}: ${e.message}`); return null; });
  if (!info) return false;
  const mcap = +r.market_cap || (+info.price?.price || 0) * (+(info.circulating_supply || info.total_supply) || 0);
  const vol5 = +r.volume || (+info.price?.volume_5m || 0);
  const c = await candles(ch.gm, r.address).catch(() => null) || { vol1: 0, ok: true, v: [] };
  if (!force) {
    if (isStockLike(r, info)) { log(tag, `${sym} dilewati: saham/RWA/stablecoin`); return false; }
    const fee = +info.total_fee || 0;
    if (fee < C.minFee) { log(tag, `${sym} gagal: total fee ${fee.toFixed(2)} ETH < ${C.minFee}`); return false; }
    const lw = lpWorthy(info, r);
    if (!lw.ok) { log(tag, `${sym} dilewati (LP tidak worth): ${lw.why}`); return false; }
    const bv = +info.price?.buy_volume_5m || 0, sv = +info.price?.sell_volume_5m || 0;
    if (bv <= sv) { log(tag, `${sym} gagal: buy ≤ sell (5m: $${k(bv)} / $${k(sv)})`); return false; }
    if (mcap > C.capMcap) {
      if (c.vol1 < C.bigVol1) { log(tag, `${sym} dilewati: mcap $${k(mcap)} > $${k(C.capMcap)}, vol 1m $${k(c.vol1)} < $${k(C.bigVol1)}`); return false; }
    } else {
      // 1m route needs 2 minutes in a row >= $10K (a single-minute burst is not enough)
      const two = c.vol1 >= C.vol1 && c.vol1prev >= C.vol1;
      if (!two && vol5 < C.vol5) { log(tag, `${sym} gagal: vol 2 menit terakhir $${k(c.vol1prev)} / $${k(c.vol1)} (butuh 2× ≥ $${k(C.vol1)}) dan 5m $${k(vol5)} < $${k(C.vol5)}`); return false; }
      if (!c.ok) { log(tag, `${sym} gagal: volume tidak merata (${c.good}/${c.n} candle ≥ $${k(C.spread30)}, terbesar ${Math.round(c.share)}%) [${c.v}]`); return false; }
    }
  }
  const tracked = withKol(await withTimeout(trackedHoldingsEvm(r.address, ch.rpc), 15e3, `${tag} tracked`).then(trackedLine).catch(() => null), await withTimeout(kolLine(ch.gm, r.address), 15e3, `${tag} kol`).catch(() => null));
  await sendTelegram(bscAlert({ ...r, market_cap: mcap }, info, c.vol1, vol5, { tracked, chain, test }), evmButtons(r.address, chain),
    chatOnly ? { chat: chatOnly } : { kind: 'volume' });
  if (!test) {
    const st = getState(); (st[notifiedKey(chain)] ||= {})[r.address] = { at: Date.now(), vol5, mcap };
    markNotif(tag, sym); saveState();
    log(tag, `NOTIF ${sym} mcap $${k(mcap)} vol1m $${k(c.vol1)} vol5m $${k(vol5)} fee ${(+info.total_fee || 0).toFixed(2)} ETH`);
  }
  return true;
}

async function scanChain(chain) {
  const ch = EVM[chain], st = getState(), seen = (st[notifiedKey(chain)] ||= {});
  const r5 = await gmgnRank('5m', 100, ch.gm);
  const cands = r5.filter(r => {
    const mcap = +r.market_cap || 0, vol5 = +r.volume || 0;
    if (mcap < C.minMcap || vol5 < C.vol1) return false;            // vol5 >= vol1 always, so this is the loosest volume pre-check
    if (mcap > C.capMcap && vol5 < C.bigVol1) return false;
    if (isStockLike(r)) return false;
    return mayAlert(seen, r.address, vol5, mcap);
  }).sort((a, b) => (+b.volume || 0) - (+a.volume || 0)).slice(0, 4);
  if (cands.length) log(chain, `${cands.length} kandidat: ${cands.map(c => c.symbol).join(', ')}`);
  for (const r of cands) await evmEvaluate(chain, r);
  for (const [a, n] of Object.entries(seen)) if (Date.now() - n.at > 3 * 86400e3) delete seen[a];
  return r5.length;
}

export async function runEvmVolumeBot() {
  if (!EVM_CHAINS.length) return;
  // drop big caps alerted before the LP-worthy filter existed (e.g. UNI) so they leave /trending too
  { const st = getState(); let n = 0;
    for (const ch of [...EVM_CHAINS, 'bsc']) for (const [a, v] of Object.entries(st[notifiedKey(ch)] || {})) if (v.mcap > 50e6) { delete st[notifiedKey(ch)][a]; n++; }
    if (n) { saveState(); log('evm', `${n} token big cap dihapus dari riwayat alert`); } }
  log('evm', `bot volume ${EVM_CHAINS.map(c => EVM[c].label).join('/')} jalan (vol 1m ≥ $${k(C.vol1)} atau 5m ≥ $${k(C.vol5)}, buy>sell, mcap ≥ $${k(C.minMcap)}, fee ≥ ${C.minFee} ETH)`);
  const lastOk = {};
  for (;;) {
    for (const chain of EVM_CHAINS) {
      try {
        if (!isPaused()) {
          const n = await withTimeout(scanChain(chain), 60e3, `${chain} scan`);
          if (Date.now() - (lastOk[chain] || 0) > 10 * 60e3) { log(chain, `scan ok: ${n} token dicek`); lastOk[chain] = Date.now(); }
        }
      } catch (e) { log(chain, 'error: ' + e.message); }
      await sleep(C.scanMs / EVM_CHAINS.length);
    }
  }
}
