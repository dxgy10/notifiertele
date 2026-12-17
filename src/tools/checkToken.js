// Usage: npm run test-token -- <MINT>
// Shows every filter result for one token, to compare against GMGN.
import { cfg, feeTierFor } from '../config.js';
import { jupToken, tokenAgeHours } from '../sources.js';
import { mintInfo, top10ExPools } from '../chain.js';
import { estimateFees, qualityCheck } from '../checks.js';
import { gmgnTokenInfo } from '../sources.js';

const mint = process.argv[2];
if (!mint) { console.log('pakai: npm run test-token -- <MINT>'); process.exit(1); }
const t = await jupToken(mint);
if (!t) { console.log('token tidak ditemukan di Jupiter'); process.exit(1); }
const age = tokenAgeHours(t);
const m = await mintInfo(mint);
const top = await top10ExPools(mint, m.supply).catch(e => ({ pct: NaN, excludedPct: NaN, err: e.message }));
if (top.err) console.log('top10 via RPC gagal:', top.err, '(pakai Helius)');
const f = await estimateFees(t);
console.log({
  symbol: t.symbol, mcap: Math.round(t.mcap), umurJam: age?.toFixed(1),
  vol5m: Math.round((t.stats5m?.buyVolume || 0) + (t.stats5m?.sellVolume || 0)),
  mintDicabut: m.mintRevoked, freezeDicabut: m.freezeRevoked,
  top10TanpaPool: top.pct.toFixed(2) + '%', porsiPoolDikecualikan: top.excludedPct.toFixed(2) + '%',
  jupiterTopHolders: t.audit?.topHoldersPercentage?.toFixed(2) + '%',
  feeAwalPeluncuran: f.headSol.toFixed(2) + ' SOL', txDihitung: f.sampled, totalTx: f.txCount,
  estimasiTotalFee: f.estSol.toFixed(2) + ' SOL', syaratFeeTier: feeTierFor(t.mcap),
  organic: `${t.organicScore?.toFixed(1)} (${t.organicScoreLabel})`, modeFee: age !== null && age < cfg.feeEstMaxAgeH ? 'estimasi chain' : 'organic score',
});

const gm = await gmgnTokenInfo(mint).catch(e => ({ err: e.message }));
console.log('GMGN:', gm?.err ? gm.err : { total_fee: (+gm.total_fee).toFixed(2) + ' SOL', trade_fee: (+gm.trade_fee).toFixed(2) + ' SOL', top10_gmgn: (gm.dev?.top_10_holder_rate * 100).toFixed(2) + '%' });
const q = await qualityCheck(t, feeTierFor(t.mcap) ?? cfg.dlmm.minFeeSol, cfg.vol.top10Max);
console.log('HASIL FILTER:', q.ok ? 'LOLOS' : 'GAGAL', q.reasons, 'sumber fee:', q.info.feeMode);
