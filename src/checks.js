// Shared token quality checks: mint/freeze, top10 (ex pools), fees (young) or organic score (old)
import { cfg } from './config.js';
import { mintInfo, top10ExPools, lifetimeFees } from './chain.js';
import { tokenAgeHours, gmgnTokenInfo } from './sources.js';

const ORG_RANK = { low: 0, medium: 1, high: 2 };
const feeCache = new Map(); // mint -> { at, estSol, avgSol, txCount }

// lifetime total fees (cached 10 min; fees only grow, so a stale value only under-counts)
export async function estimateFees(t) {
  const c = feeCache.get(t.id);
  if (c && Date.now() - c.at < 10 * 60e3) return c;
  const f = await lifetimeFees(t.id);
  const r = { at: Date.now(), estSol: f.totalSol, txCount: f.txCount, sampled: f.sampled, headSol: f.headSol };
  feeCache.set(t.id, r);
  return r;
}

/**
 * @param t Jupiter token object
 * @param needSol fee needed in SOL for young tokens
 * @param top10Max max top10 % (ex pools)
 * returns { ok, reasons[], info{} }
 */
export async function qualityCheck(t, needSol, top10Max) {
  const reasons = [], info = {};
  const age = tokenAgeHours(t); info.ageH = age;

  const m = await mintInfo(t.id);
  info.mintRevoked = m.mintRevoked; info.freezeRevoked = m.freezeRevoked;
  if (cfg.requireRevoked && (!m.mintRevoked || !m.freezeRevoked)) reasons.push('mint/freeze belum dicabut');

  if (!reasons.length) {
    let top;
    try { top = await top10ExPools(t.id, m.supply); info.top10Src = 'chain'; }
    catch { top = { pct: t.audit?.topHoldersPercentage ?? 100, excludedPct: 0 }; info.top10Src = 'jupiter'; }
    info.top10 = top.pct; info.poolPct = top.excludedPct;
    if (top.pct >= top10Max) reasons.push(`top10 ${top.pct.toFixed(1)}%`);
  }

  // 1) GMGN total fees (exact) when an API key is set
  let gm = null;
  if (!reasons.length && cfg.gmgnKey) { try { gm = await gmgnTokenInfo(t.id); } catch (e) { info.gmgnErr = e.message; } }
  if (!reasons.length && gm) {
    info.feeMode = 'gmgn'; info.feeSol = parseFloat(gm.total_fee) || 0; info.tradeFee = parseFloat(gm.trade_fee) || 0;
    if (info.feeSol < needSol) reasons.push(`total fee ${info.feeSol.toFixed(1)} SOL < ${needSol}`);
  } else if (!reasons.length) {
    // 2) fallback: chain estimate for young tokens, organic score for older ones
    if (age !== null && age < cfg.feeEstMaxAgeH) {
      const f = await estimateFees(t);
      info.feeSol = f.estSol; info.feeTx = f.txCount; info.feeMode = 'estimasi';
      if (f.estSol < needSol) reasons.push(`fee ~${f.estSol.toFixed(1)} SOL < ${needSol}`);
    } else {
      info.organic = t.organicScore; info.organicLabel = t.organicScoreLabel; info.feeMode = 'organic';
      if ((ORG_RANK[t.organicScoreLabel] ?? -1) < (ORG_RANK[cfg.minOrganic] ?? 1)) reasons.push(`organic ${t.organicScoreLabel || '-'}`);
    }
  }
  return { ok: !reasons.length, reasons, info };
}

export function describeQuality(info) {
  const parts = [];
  if (info.top10 !== undefined) parts.push(info.top10Src === 'jupiter'
    ? `Top10 (Jupiter, RPC gagal): <b>${info.top10.toFixed(1)}%</b>`
    : `Top10 (tanpa pool): <b>${info.top10.toFixed(1)}%</b>`);
  if (info.feeMode === 'gmgn') parts.push(`Total fee (GMGN): <b>${info.feeSol.toFixed(1)} SOL</b>`);
  if (info.feeMode === 'estimasi') parts.push(`Total fee ≈ <b>${info.feeSol.toFixed(1)} SOL</b> (${info.feeTx} tx)`);
  if (info.feeMode === 'organic') parts.push(`Organic score: <b>${(info.organic ?? 0).toFixed(0)} (${info.organicLabel})</b>`);
  parts.push(`Mint/freeze: ${info.mintRevoked && info.freezeRevoked ? '✅ dicabut' : '⚠️ aktif'}`);
  return parts.join('\n');
}
