import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// minimal .env loader (no dependency)
function loadEnv() {
  const f = path.join(ROOT, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadEnv();

const env = (k, d = '') => (process.env[k] ?? '').trim() || d;
const num = (k, d) => { const v = parseFloat(env(k, '')); return Number.isFinite(v) ? v : d; };
const bool = (k, d) => { const v = env(k, '').toLowerCase(); return v ? v === 'true' || v === '1' : d; };

function parseTiers(s) {
  return s.split(',').map(x => x.split(':').map(Number)).filter(([a, b]) => a >= 0 && b >= 0)
    .map(([mcap, sol]) => ({ mcap, sol })).sort((a, b) => a.mcap - b.mcap);
}

export const cfg = {
  telegramToken: env('TELEGRAM_BOT_TOKEN'),
  telegramChat: env('TELEGRAM_CHAT_ID'),
  rpcUrl: env('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com'),
  jupKey: env('JUPITER_API_KEY'),
  gmgnKey: env('GMGN_API_KEY'),
  dryRun: bool('DRY_RUN', false),

  vol: {
    enabled: bool('VOL_ENABLED', true),
    minMcap: num('VOL_MIN_MCAP', 100000),
    maxMcap: num('VOL_MAX_MCAP', 0),                    // DLMM pool notifier upper bound
    capMcap: num('VOL_CAP_MCAP', 10e6),                 // volume alert: above this only on a spike
    spike30: num('VOL_SPIKE_30S', 100000),              // ...a 30s candle with at least this much volume
    mode: env('VOL_MODE', '5m'),
    minVol5m: num('VOL_MIN_VOLUME_5M', 10000),
    minVol1m: num('VOL_MIN_VOLUME_1M', 30000),
    top10Max: num('VOL_TOP10_MAX_PCT', 30),
    feeTiers: parseTiers(env('VOL_FEE_TIERS', '100000:10,200000:20,400000:30,600000:40')),
    scanSec: num('VOL_SCAN_SECONDS', 15),
    cooldownMin: num('VOL_COOLDOWN_MIN', 15),           // min gap between alerts for one token
    realertVolX: num('VOL_REALERT_VOLUME_X', 2),        // re-alert only if 5m volume >= X times the last alert
    realertMcapPct: num('VOL_REALERT_MCAP_PCT', 50),    // ...or mcap up >= this % since the last alert
    silentHours: num('VOL_SILENT_HOURS', 24),           // without such a change, stay silent this long
    spreadCandle: env('VOL_SPREAD_CANDLE', '30s'),     // 30s or 1m (GMGN has no 15s)
    spreadMinutes: num('VOL_SPREAD_MIN_MINUTES', 4),   // of the last 5 closed minutes (= 80% of candles)
    spreadMinUsd: num('VOL_SPREAD_MIN_USD', 1000),
    spreadWindowSec: num('VOL_SPREAD_WINDOW_SEC', 120),  // how far back the spread check looks
    spreadPct: num('VOL_SPREAD_PCT', 75),              // % of candles in the window that must reach the minimum
    spreadMaxShare: num('VOL_SPREAD_MAX_SHARE', 50),   // % of 5m volume one minute may hold
  },
  dlmm: {
    enabled: bool('DLMM_ENABLED', true),
    minFeeSol: num('DLMM_MIN_FEE_SOL', 15),
    top10Max: num('DLMM_TOP10_MAX_PCT', 30),
    scanSec: num('DLMM_SCAN_SECONDS', 30),
    watchHours: num('DLMM_WATCH_HOURS', 72),
  },
  requireRevoked: bool('REQUIRE_MINT_FREEZE_REVOKED', true),
  feeEstMaxAgeH: num('FEE_EST_MAX_AGE_HOURS', 12),
  minOrganic: env('MIN_ORGANIC_LABEL', 'medium').toLowerCase(),
  feeIncludeTips: bool('FEE_INCLUDE_TIPS', true),
  feeSampleTx: num('FEE_SAMPLE_TX', 60),
};

// fee needed (SOL) for a given mcap using tiers; below lowest tier -> null (not eligible)
export function feeTierFor(mcap) {
  let need = null;
  for (const t of cfg.vol.feeTiers) if (mcap >= t.mcap) need = t.sol;
  return need;
}
