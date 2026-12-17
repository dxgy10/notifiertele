// Build a volume alert in the real format for any token (used by the owner's /testvol command and the sample tool)
import { cfg, feeTierFor } from './config.js';
import { jupToken, gmgnTokenInfo } from './sources.js';
import { qualityCheck } from './checks.js';
import { volumeAlert, buttons } from './format.js';
import { trackedHoldings, trackedLine } from './tracked.js';
import { kolLine, withKol } from './bubbles.js';
import { mintInfo } from './chain.js';
import { devHistory, devLines } from './devHistory.js';

export async function volumeSample(mint, { title = null } = {}) {
  const t = await jupToken(mint);
  if (!t) return null;
  const q = await qualityCheck(t, feeTierFor(t.mcap) ?? cfg.vol.feeTiers[0].sol, cfg.vol.top10Max);
  const gm = await gmgnTokenInfo(mint).catch(() => null);
  const tracked = await mintInfo(mint).then(m => trackedHoldings(mint, m.supply)).then(trackedLine).catch(() => null);
  const kol = await kolLine('sol', mint).catch(() => null);
  return { html: volumeAlert(t, q.info, gm, { test: !title, tracked: withKol(tracked, kol), title }), kb: buttons(mint), symbol: t.symbol };
}
