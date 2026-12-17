// Dev token history from GMGN: how many tokens the creator launched, how many migrated, best ATH and top 5 by mcap now.
import { cfg } from './config.js';
import { getJSON } from './http.js';
import { esc } from './notify.js';

const cache = new Map();
const kfmt = v => { v = +v || 0; return v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : v.toFixed(0); };

export async function devHistory(chain, wallet) {
  if (!wallet || !cfg.gmgnKey) return null;
  const k = chain + wallet, c = cache.get(k);
  if (c && Date.now() - c.at < 10 * 60e3) return c.data;
  const q = new URLSearchParams({ chain, wallet_address: wallet, limit: 100, timestamp: Math.floor(Date.now() / 1000), client_id: crypto.randomUUID() });
  const r = await getJSON(`https://openapi.gmgn.ai/v1/user/created_tokens?${q}`, { headers: { 'X-APIKEY': cfg.gmgnKey, 'User-Agent': 'gmgn-cli/1.7.3' } });
  if (r?.code !== 0) throw new Error('gmgn dev: ' + (r?.message || r?.code));
  const d = r.data || {}, toks = d.tokens || [];
  const ath = d.creator_ath_info || {};
  const data = {
    total: +d.inner_count || toks.length, open: +d.open_count || 0, ratio: +d.open_ratio || 0,
    ath: ath.ath_token ? { symbol: ath.symbol || toks.find(t => t.token_address === ath.ath_token)?.symbol || '?', mc: +ath.ath_mc || 0 } : null,
    top5: toks.map(t => ({ symbol: t.symbol, mc: +(t.market_cap || t.marcket_cap || 0), ath: +(t.token_ath_mc || 0) }))
      .filter(t => t.ath > 0 || t.mc > 0).sort((a, b) => (b.ath || b.mc) - (a.ath || a.mc)).slice(0, 5),
  };
  cache.set(k, { at: Date.now(), data });
  return data;
}

// message sent when the "🧑‍💻 Dev" button is pressed
export function devMessage(symbol, creator, h) {
  return [
    `🧑‍💻 <b>Dev history · $${esc(symbol)}</b>${h.ath ? ` (ATH ${kfmt(h.ath.mc)})` : ''}`,
    `<code>${creator}</code>`,
    `Created: <b>${h.total.toLocaleString('id-ID')}</b> tokens · <b>${h.open}</b> migrate (${(h.ratio * 100).toFixed(1)}%)`,
    ...(h.top5.length ? ['', '🏆 <b>Top 5 tokens:</b>', ...h.top5.map((t, i) => `${i + 1}. $${esc(t.symbol)} · ${kfmt(t.mc)} · ATH ${kfmt(t.ath)}`)] : []),
  ].join('\n');
}

export const devLines = h => h ? [devMessage('', '', h)] : [];
