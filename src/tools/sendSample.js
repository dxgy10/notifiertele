// Usage: node src/tools/sendSample.js <MINT>  -> sends a TEST volume alert in the real format
import { cfg, feeTierFor } from '../config.js';
import { jupToken, gmgnTokenInfo } from '../sources.js';
import { qualityCheck } from '../checks.js';
import { sendTelegram, sendTelegramPhoto } from '../notify.js';
import { chartPng } from '../chart.js';
import fs from 'node:fs';
import { volumeAlert, buttons } from '../format.js';
import { trackedHoldings, trackedLine } from '../tracked.js';
import { mintInfo } from '../chain.js';
import { devHistory, devLines } from '../devHistory.js';
cfg.dryRun = false;
const mint = process.argv[2];
const t = await jupToken(mint);
if (!t) { console.log('token tidak ditemukan'); process.exit(1); }
const q = await qualityCheck(t, feeTierFor(t.mcap) ?? cfg.vol.feeTiers[0].sol, cfg.vol.top10Max);
const gm = await gmgnTokenInfo(mint).catch(() => null);
const tracked = await mintInfo(mint).then(m => trackedHoldings(mint, m.supply)).then(trackedLine).catch(() => null);
const html = volumeAlert(t, q.info, gm, { test: true, tracked });
await sendTelegram(html, buttons(mint), { chat: cfg.telegramChat });
// keep listening for chart-button clicks for N seconds (default 240)
const { runTelegramPoll } = await import('../telegramPoll.js');
const secs = +(process.argv[3] || 240);
console.log(`terkirim, menunggu klik tombol chart ${secs} detik...`);
await runTelegramPoll(Date.now() + secs * 1000);
console.log('terkirim:', t.symbol, 'devSold status:', gm?.dev?.creator_token_status, gm?.dev?.creator_token_balance);
