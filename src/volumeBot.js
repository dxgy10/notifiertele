import { cfg, feeTierFor } from './config.js';
import { sleep } from './http.js';
import { jupCategory, jupToken, jupSearch, gmgnRank, gmgnKline1m, dexPairs, geckoWindowVolume, gmgnTokenInfo } from './sources.js';
import { volumeAlert, buttons } from './format.js';
import { watchTvl } from './tvlBot.js';
import { qualityCheck, describeQuality } from './checks.js';
import { sendTelegram, esc, usd, links, getState, saveState, log, withTimeout } from './notify.js';
import { isPaused, markNotif } from './notify.js';
import { trackedHoldings, trackedLine } from './tracked.js';
import { kolLine, withKol } from './bubbles.js';
import { mintInfo } from './chain.js';

const skipUntil = new Map(); // mint -> ts (temporary reject cache)
const scanInfo = { tokens: 0, n: 0 };
const lastAlert = id => { const v = getState().notified[id]; return v == null ? null : typeof v === 'number' ? { at: v, vol5: 0, mcap: 0 } : v; };
// may this token alert again? (quick check with discovery data; final check in evaluate)
function mayRealert(id, vol5, mcap) {
  const c = cfg.vol, L = lastAlert(id), now = Date.now();
  if (!L) return true;
  if (now - L.at < c.cooldownMin * 60e3) return false;
  if (now - L.at > c.silentHours * 3.6e6) return true;
  if (!L.vol5 && !L.mcap) return false; // old record without numbers: stay silent until silentHours
  return (L.vol5 && vol5 >= L.vol5 * c.realertVolX) || (L.mcap && mcap >= L.mcap * (1 + c.realertMcapPct / 100));
}

// candidate discovery: GMGN 5m trending (sorted by volume) first, Jupiter lists as fallback
async function candidates() {
  const c = cfg.vol, st = getState(), now = Date.now();
  const minV = c.mode === '5m' ? c.minVol5m : c.minVol1m;
  const fresh = id => !((skipUntil.get(id) || 0) > now);
  const map = new Map();
  let source = 'gmgn';
  try {
    const rank = (await gmgnRank('5m')).slice().sort((a, b) => (b.volume || 0) - (a.volume || 0));
    scanInfo.tokens = rank.length;
    const pre = rank.filter(r => r.market_cap >= c.minMcap && (r.market_cap <= c.capMcap || r.volume >= c.spike30) && r.volume >= minV
      && (!cfg.requireRevoked || (r.renounced_mint && r.renounced_freeze_account)) && fresh(r.address)).slice(0, 10);
    for (const r of pre) { const t = await jupToken(r.address).catch(() => null); if (t) map.set(t.id, t); }
    if (!rank.length) throw new Error('daftar kosong');
  } catch (e) {
    source = 'jupiter';
    log('vol', 'GMGN trending gagal (' + e.message + '), pakai Jupiter');
    const lists = await Promise.allSettled([jupCategory('toptraded', '5m'), jupCategory('toptrending', '5m')]);
    const fails = lists.filter(l => l.status === 'rejected');
    if (fails.length === 2) log('vol', `Jupiter juga gagal: ${fails[0].reason?.message || fails[0].reason}`);
    for (const l of lists) if (l.status === 'fulfilled') for (const t of l.value || []) map.set(t.id, t);
    scanInfo.tokens = map.size;
  }
  scanInfo.source = source;
  return [...map.values()].filter(t => {
    const vol5 = (t.stats5m?.buyVolume || 0) + (t.stats5m?.sellVolume || 0);
    if (!(t.mcap >= c.minMcap)) return false;
    if (t.mcap > c.capMcap && vol5 < c.spike30) return false;          // big caps: only if volume is pouring in
    if (vol5 < minV) return false;
    if (c.mode === '5m' && !((t.stats5m?.buyVolume || 0) > (t.stats5m?.sellVolume || 0))) return false;
    if (feeTierFor(t.mcap) === null) return false;
    if (cfg.requireRevoked && (t.mintAuthority || t.freezeAuthority)) return false;
    if (!mayRealert(t.id, vol5, t.mcap)) return false;
    return fresh(t.id);
  }).sort((a, b) => (b.stats5m.buyVolume + b.stats5m.sellVolume) - (a.stats5m.buyVolume + a.stats5m.sellVolume));
}

// volume must be spread over the last 5 minutes (30s candles), not one burst
async function volumeSpread(mint) {
  const c = cfg.vol;
  const sec = c.spreadCandle === '1m' ? 60 : 30;
  const k = await gmgnKline1m(mint, 6, c.spreadCandle === '1m' ? '1m' : '30s');
  if (!k?.length) { log('vol', `${mint.slice(0, 6)}: data volume kosong, cek merata dilewati`); return { ok: true, note: 'kline kosong' }; }
  const nowSec = Math.floor(Date.now() / 1000), cur = nowSec - (nowSec % sec);
  const win = k.filter(x => x.t < cur).slice(-Math.round(c.spreadWindowSec / sec)); // closed candles in the check window (default last 2 min)
  const minUsd = c.spreadMinUsd * sec / 60;                            // $1K/min -> $500 per 30s
  const total = win.reduce((a, x) => a + x.v, 0) || 1;
  const good = win.filter(x => x.v >= minUsd).length;
  const maxShare = Math.max(...win.map(x => x.v)) / total * 100;
  const minCandles = Math.ceil(60 / sec);                              // at least 1 minute of data
  const needGood = win.length >= 4 ? Math.ceil(win.length * c.spreadPct / 100 - 1e-9) : win.length; // e.g. 3 of 4 (75%), or all if < 2 min
  const ok = win.length >= minCandles && good >= needGood && (win.length < 4 || maxShare <= c.spreadMaxShare);
  return { ok, good, n: win.length, maxShare, minUsd, mins: win.map(x => Math.round(x.v)) };
}

async function oneMinuteVolume(mint) {
  const pairs = (await dexPairs(mint)).filter(p => p.chainId === 'solana')
    .sort((a, b) => (b.volume?.m5 || 0) - (a.volume?.m5 || 0)).slice(0, 2);
  let buy = 0, sell = 0, scaled = false;
  for (const p of pairs) {
    if ((p.volume?.m5 || 0) < 1000) continue;
    const v = await geckoWindowVolume(p.pairAddress, 60);
    buy += v.buy; sell += v.sell; scaled ||= v.scaled;
  }
  return { buy, sell, total: buy + sell, scaled, pairs };
}

const norm = x => (x || '').trim().toLowerCase();
// PVP: another token (different CA) with the same name AND ticker that also passes the total-fee rule for its own mcap
// (mcap in a fee tier and GMGN total fee >= that tier). Copycats that would not pass the filter are ignored.
async function pvpCheck(t) {
  const st = getState(), key = norm(t.symbol) + '|' + norm(t.name);
  st.names = st.names || {};
  const cand = new Map();
  for (const m of (st.names[key] || []).filter(m => m !== t.id)) cand.set(m, 0);
  try {
    for (const x of await jupSearch(t.symbol))
      if (x.id !== t.id && norm(x.symbol) === norm(t.symbol) && norm(x.name) === norm(t.name)) cand.set(x.id, x.mcap || 0);
  } catch {}
  st.names[key] = [...new Set([...(st.names[key] || []), t.id])].slice(-20);
  const list = [...cand.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const out = [];
  for (const [id, mc0] of list) {
    if (mc0 && mc0 < cfg.vol.minMcap) continue;
    const gm = await gmgnTokenInfo(id).catch(() => null);
    const mcap = mc0 || (+gm?.price?.price || 0) * (+gm?.circulating_supply || 0);
    const need = feeTierFor(mcap), fee = +gm?.total_fee || 0;
    if (need != null && fee >= need) out.push({ id, mcap, fee });
  }
  return out;
}

async function evaluate(t) {
  const c = cfg.vol;
  // 5m mode: Jupiter's 5-minute buy/sell volume (all pools) is enough — already checked in candidates()
  const v = c.mode === '5m'
    ? { buy: t.stats5m.buyVolume, sell: t.stats5m.sellVolume, total: t.stats5m.buyVolume + t.stats5m.sellVolume }
    : await oneMinuteVolume(t.id);
  if (c.mode !== '5m' && (v.total < c.minVol1m || v.buy <= v.sell)) {
    log('vol', `${t.symbol} gagal 1m: ${usd(v.total)} (buy ${usd(v.buy)} / sell ${usd(v.sell)})`);
    skipUntil.set(t.id, Date.now() + 30e3);
    return;
  }
  let sp = await volumeSpread(t.id).catch(e => ({ ok: true, note: e.message }));
  // above VOL_CAP_MCAP (10M) only alert when a 30s candle reaches VOL_SPIKE_30S ($100K); a spike may be lopsided, so no max-share rule then
  if (t.mcap > cfg.vol.capMcap) {
    const top = Math.max(0, ...(sp.mins || []));
    if (top < cfg.vol.spike30) { log('vol', `${t.symbol} dilewati: mcap $${(t.mcap / 1e6).toFixed(1)}M > ${(cfg.vol.capMcap / 1e6).toFixed(0)}M tanpa candle 30s ≥ $${cfg.vol.spike30 / 1e3}K (terbesar $${Math.round(top / 1e3)}K)`); skipUntil.set(t.id, Date.now() + 60e3); return; }
    sp = { ...sp, ok: true };
  }
  if (!sp.ok) {
    log('vol', `${t.symbol} gagal: volume tidak merata (${sp.good}/${sp.n} candle ≥ $${sp.minUsd}, terbesar ${sp.maxShare.toFixed(0)}%) [${sp.mins.join(', ')}]`);
    skipUntil.set(t.id, Date.now() + 60e3);
    return;
  }
  const need = feeTierFor(t.mcap);
  const q = await qualityCheck(t, need, c.top10Max);
  if (!q.ok) {
    log('vol', `${t.symbol} gagal: ${q.reasons.join(', ')}`);
    skipUntil.set(t.id, Date.now() + 5 * 60e3);
    return;
  }
  const gm = await gmgnTokenInfo(t.id).catch(() => null);
  const pvp = await pvpCheck(t).catch(() => []);
  if (pvp.length) log('vol', `${t.symbol} PVP: ${pvp.map(p => `${p.id.slice(0, 6)} $${Math.round(p.mcap / 1e3)}K ${p.fee.toFixed(0)} SOL`).join(', ')}`);
  const tracked = await withTimeout(mintInfo(t.id).then(m => trackedHoldings(t.id, m.supply)), 20e3, 'tracked').then(trackedLine).catch(() => null);
  const kol = await withTimeout(kolLine('sol', t.id), 15e3, 'kol').catch(() => null);
  const msg = volumeAlert(t, q.info, gm, { pvp: pvp.length > 0, tracked: withKol(tracked, kol) });
  await sendTelegram(msg, buttons(t.id), { kind: 'volume' });
  watchTvl(t.id, t.symbol);
  markNotif('vol', t.symbol);
  const st = getState(); st.notified[t.id] = { at: Date.now(), vol5: (t.stats5m?.buyVolume || 0) + (t.stats5m?.sellVolume || 0), mcap: t.mcap }; saveState();
  log('vol', `NOTIF ${t.symbol}`);
}

export async function runVolumeBot() {
  log('vol', 'bot volume jalan');
  for (;;) {
    const started = Date.now();
    if (isPaused()) { await sleep(15000); continue; }
    try {
      const list = await withTimeout(candidates(), 90e3, 'cari kandidat');
      if (list.length) log('vol', `${list.length} kandidat: ${list.slice(0, 8).map(t => t.symbol).join(', ')}`);
      else if (++scanInfo.n % 4 === 1) log('vol', `scan ok (${scanInfo.source}): ${scanInfo.tokens} token dicek, belum ada kandidat`);
      for (const t of list.slice(0, 10)) {
        try { await withTimeout(evaluate(t), 120e3, 'cek ' + t.symbol); } catch (e) { log('vol', `${t.symbol} error: ${e.message}`); skipUntil.set(t.id, Date.now() + 60e3); }
      }
    } catch (e) { log('vol', 'scan error: ' + e.message); }
    await sleep(Math.max(1000, cfg.vol.scanSec * 1000 - (Date.now() - started)));
  }
}
export { pvpCheck as _pvp };
