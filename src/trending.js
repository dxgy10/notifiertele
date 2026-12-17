// 📈 Trending: tokens that passed the volume filters (alerted in the last 24h), ranked by current 1h volume.
// /trending [sol|solana|bnb|bsc] on demand, and broadcast at 07:00, 12:00, 17:00, 23:00 WIB.
import { gmgnRank, gmgnTokenInfoChain } from './sources.js';
import { getState, saveState, sendTelegram, log } from './notify.js';
import { mapLimit } from './http.js';
import { usdK } from './format.js';
import { jupToken, dexPairs } from './sources.js';

const WIB = 7 * 3600e3, HOURS = [7, 12, 17, 23], WINDOW = 24 * 3600e3;
const esc = s => String(s ?? '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

// chain aliases -> [gmgn chain, label, state key]; more chains get added here once they have volume alerts
const CHAINS = {
  sol: ['sol', 'SOL', 'notified'], solana: ['sol', 'SOL', 'notified'],
  bnb: ['bsc', 'BNB', 'bscNotified'], bsc: ['bsc', 'BNB', 'bscNotified'],
  base: ['base', 'BASE', 'baseNotified'],
  eth: ['eth', 'ETH', 'ethNotified'], ethereum: ['eth', 'ETH', 'ethNotified'],
  rh: ['robinhood', 'RH', 'robinhoodNotified'], robinhood: ['robinhood', 'RH', 'robinhoodNotified'],
};
const SOON = { ely: 'Elysium', elysium: 'Elysium' };
// chain icon: Telegram custom emoji set by the owner with /setemoji (needs the bot owner's Premium), else a plain fallback
const FALLBACK = { SOL: '🟣', BNB: '🟡', BASE: '🔵', ETH: '⚪', RH: '🟢' };
const icon = label => { const id = getState().chainEmoji?.[label]; return id ? `<tg-emoji emoji-id="${id}">${FALLBACK[label]}</tg-emoji>` : (FALLBACK[label] || `(${label})`); };
const gmgnLink = (chain, a) => `https://gmgn.ai/${chain}/token/${a}`;

let stats = { seen: 0, failed: 0 };
const DEX = { bsc: 'bsc', base: 'base', eth: 'ethereum', robinhood: 'robinhood' };
// cheap on GMGN on purpose: 1 rank call per chain; tokens not in that list come from Jupiter (SOL) / DexScreener (EVM)
async function chainTokens([chain, label, key]) {
  const st = getState(), now = Date.now();
  const seen = Object.entries(st[key] || {}).map(([a, v]) => [a, typeof v === 'number' ? v : v?.at || 0])
    .filter(([, at]) => now - at < WINDOW).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([a]) => a);
  stats.seen += seen.length;
  if (!seen.length) return [];
  const rank = await gmgnRank('1h', 100, chain).catch(() => []);
  const byAddr = new Map(rank.map(r => [String(r.address).toLowerCase(), r]));
  const rows = await mapLimit(seen, 4, async a => {
    const r = byAddr.get(a.toLowerCase());
    if (r) return { chain, label, address: a, symbol: r.symbol, mcap: +r.market_cap || 0, vol1h: +r.volume || 0 };
    if (chain === 'sol') {
      const t = await jupToken(a).catch(() => null);
      if (t) return { chain, label, address: a, symbol: t.symbol, mcap: +t.mcap || 0, vol1h: (+t.stats1h?.buyVolume || 0) + (+t.stats1h?.sellVolume || 0) };
    } else {
      const ps = await dexPairs(a, DEX[chain] || chain).catch(() => []);
      if (ps.length) {
        const p = ps.sort((x, y) => (y.liquidity?.usd || 0) - (x.liquidity?.usd || 0))[0];
        return { chain, label, address: a, symbol: p.baseToken?.symbol, mcap: +(p.marketCap || p.fdv) || 0, vol1h: ps.reduce((s2, x) => s2 + (+x.volume?.h1 || 0), 0) };
      }
    }
    stats.failed++; return null;
  });
  return rows.filter(Boolean);
}

const cache = new Map(); // arg -> { at, html }
export async function trendingMessage(arg = '') {
  const a = String(arg || '').toLowerCase().trim();
  const c0 = cache.get(a); if (c0 && Date.now() - c0.at < 180e3) return c0.html;
  const html = await buildTrending(a);
  if (!/belum bisa diambil/.test(html)) cache.set(a, { at: Date.now(), html });
  return html;
}
async function buildTrending(a) {
  if (a && SOON[a]) return `📈 Trending <b>${SOON[a]}</b> belum tersedia — menunggu volume alert untuk chain ini.`;
  if (a && !CHAINS[a]) return '⚠️ Chain tidak dikenal. Pakai: <code>/trending</code>, <code>/trending sol</code>, atau <code>/trending bnb</code>, <code>/trending base</code>, <code>/trending eth</code>, <code>/trending rh</code>';
  const sets = a ? [CHAINS[a]] : [CHAINS.sol, CHAINS.bnb, CHAINS.base, CHAINS.eth, CHAINS.rh];
  stats = { seen: 0, failed: 0 };
  const all = (await Promise.all(sets.map(c => chainTokens(c).catch(e => { log('trend', c[1] + ' error: ' + e.message); return []; })))).flat();
  // EVM: only pools a small retail LP can work with (big caps like UNI are out of scope)
  const top = all.filter(t => t.vol1h > 0 && (t.chain === 'sol' || t.mcap <= 10e6)).sort((x, y) => y.vol1h - x.vol1h).slice(0, 10);
  const head = `📈 <b>TRENDING${a ? ' · ' + sets[0][1] : ''}</b>`;
  log('trend', `${a || 'semua'}: ${stats.seen} token tercatat 24 jam, ${all.length} dapat data, ${stats.failed} gagal, tampil ${top.length}`);
  if (!top.length && stats.failed) return `${head}\n\n⚠️ Data belum bisa diambil (GMGN lagi sibuk/limit). Coba lagi sebentar.`;
  if (!top.length) return `${head}\n\nBelum ada token yang lolos filter volume dalam 24 jam terakhir.`;
  return [head, '', ...top.map((t, i) => `${i + 1}. ${icon(t.label)} <a href="${gmgnLink(t.chain, t.address)}">${esc(t.symbol)}</a> · MC ${usdK(t.mcap)} · 1h vol ${usdK(t.vol1h)}`)].join('\n');
}

// scheduled broadcast at the WIB hours above (once per slot, survives restarts)
export async function runTrending() {
  for (;;) {
    try {
      const w = new Date(Date.now() + WIB), h = w.getUTCHours(), slot = w.toISOString().slice(0, 10) + 'T' + h;
      const st = getState();
      if (HOURS.includes(h) && w.getUTCMinutes() < 30 && st.trendingSent !== slot) {
        st.trendingSent = slot; saveState();
        await sendTelegram(await trendingMessage(''), null, { disablePreview: true, kind: 'trending' });
        log('trend', `trending terkirim (${slot} WIB)`);
      }
    } catch (e) { log('trend', 'error: ' + e.message); }
    await new Promise(r => setTimeout(r, 60e3));
  }
}
