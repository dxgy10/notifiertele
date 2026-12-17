import fs from 'node:fs';
import path from 'node:path';
import { addTracked, removeTracked, trackedGroups, baseName } from './tracked.js';
// Public bot: commands (/start /stop /check /status, owner: /pauseall /resumeall) and button clicks
import { cfg, ROOT } from './config.js';
import { sleep } from './http.js';
import { jupToken, tokenAgeHours, SOL_MINT, USDC_MINT, gmgnTokenInfoChain, gmgnRank } from './sources.js';
import { poolSummary } from './tvlBot.js';
import { usdK, ageStr, feeMode } from './format.js';
import { chartPng } from './chart.js';
import { volumeSample } from './sample.js';
import { bubbleMapPng } from './bubbles.js';
import { devHistory, devMessage } from './devHistory.js';
import { trendingMessage } from './trending.js';
import { EVM, cbParse } from './chains.js';
import { evmEvaluate } from './evmVolumeBot.js';
import { isStockLike } from './bscVolumeBot.js';
import { sendTelegram, sendTelegramPhoto, log, getState, saveState, nextMidnightWIB, esc, STARTED_AT, subscribers, isOwner } from './notify.js';

const api = (m, body) => fetch(`https://api.telegram.org/bot${cfg.telegramToken}/${m}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(m === 'getUpdates' ? 40000 : 15000),
}).then(r => r.json());
const reply = (chat, html, kb) => sendTelegram(html, kb, { chat });

// simple per-chat rate limit (owner unlimited)
const lastUse = new Map();
function limited(chat, kind, secs) {
  if (isOwner(chat)) return false;
  const k = chat + ':' + kind, now = Date.now();
  if (now - (lastUse.get(k) || 0) < secs * 1000) return true;
  lastUse.set(k, now); return false;
}

// 🧑‍💻 dev token history (GMGN), sent as a reply to the alert
async function onDevHistory(q) {
  const chat = q.message?.chat?.id, { addr, chain } = cbParse(q.data);
  if (limited(chat, 'dev', 5)) return api('answerCallbackQuery', { callback_query_id: q.id, text: 'Tunggu sebentar…' });
  await api('answerCallbackQuery', { callback_query_id: q.id, text: 'Mengambil dev history…' });
  const info = await gmgnTokenInfoChain(chain, addr).catch(() => null);
  const h = info?.dev?.creator_address ? await devHistory(chain, info.dev.creator_address).catch(() => null) : null;
  log('tg', `dev history ${info?.symbol} untuk ${chat} -> ${h ? 'ok' : 'gagal'}`);
  if (!h) return reply(chat, '⚠️ Dev history belum bisa diambil untuk token ini (coba lagi sebentar lagi).');
  return api('sendMessage', { chat_id: chat, parse_mode: 'HTML', disable_web_page_preview: true, reply_to_message_id: q.message?.message_id,
    text: devMessage(info.symbol || '', info.dev.creator_address, h) });
}

// owner: /setemoji sol <custom emoji> -> chain icon used by /trending
async function onSetEmoji(msg) {
  const chain = (msg.text.split(/\s+/)[1] || '').toLowerCase();
  const label = { sol: 'SOL', solana: 'SOL', bnb: 'BNB', bsc: 'BNB', base: 'BASE', eth: 'ETH', ethereum: 'ETH', rh: 'RH', robinhood: 'RH' }[chain];
  const ent = (msg.entities || []).find(e => e.type === 'custom_emoji');
  if (!label || !ent) return reply(msg.chat.id, 'Format: <code>/setemoji sol</code> lalu emoji custom (Premium) Solana-nya, di pesan yang sama. Chain: sol, bnb, base, eth, rh.');
  const st = getState(); (st.chainEmoji ||= {})[label] = ent.custom_emoji_id; saveState();
  return reply(msg.chat.id, `✅ Emoji ${label} disimpan: <tg-emoji emoji-id="${ent.custom_emoji_id}">⭐</tg-emoji>`);
}

// 🌊 all Meteora pools (DLMM + DLMM Pro) as link buttons, sent as a reply to the alert
export async function onPools(q) {
  const chat = q.message?.chat?.id, mint = (q.data || '').slice(3);
  if (limited(chat, 'pool', 5)) return api('answerCallbackQuery', { callback_query_id: q.id, text: 'Tunggu sebentar…' });
  await api('answerCallbackQuery', { callback_query_id: q.id, text: 'Mengambil pool Meteora…' }).catch(() => {});
  const [t, sum] = await Promise.all([jupToken(mint).catch(() => null), poolSummary(mint).catch(() => null)]);
  const sym = esc((t?.symbol || '').toLowerCase());
  log('tg', `pool list ${sym} untuk ${chat} -> ${sum ? sum.pools.length : 'gagal'}`);
  if (!sum) return reply(chat, '⚠️ Pool Meteora belum bisa diambil (coba lagi sebentar lagi).');
  if (!sum.pools.length) return api('sendMessage', { chat_id: chat, parse_mode: 'HTML', reply_to_message_id: q.message?.message_id, text: `🌊 <b>$${sym}</b> · belum ada pool DLMM / DLMM Pro di Meteora.` });
  const qs = p => { const o = (p.token_x?.address || p.token_x) === mint ? p.token_y : p.token_x; return { [SOL_MINT]: 'SOL', [USDC_MINT]: 'USDC' }[o?.address || o] || (o?.symbol || '?'); };
  // SOL · PRO · Ts 256/3% · $448 (🟢 = fee quote only); Pro first, then DLMM, each by TVL; Zenith under the biggest of each
  const btn = p => [{ text: `${qs(p)} · ${p._pro ? 'PRO' : 'DLMM'} · ${p._pro ? 'Ts ' + p.pool_config?.tick_spacing : 'Bs ' + p.pool_config?.bin_step}/${p.pool_config?.base_fee_pct}% · ${usdK(p.tvl || 0)}${feeMode(p) === 'Quote only' ? ' · 🟢' : ''}`,
    url: p._pro ? `https://www.meteora.ag/dlmm-pro/${p.address}` : `https://app.meteora.ag/dlmm/${p.address}` }];
  const zen = p => [{ text: '⚡ Open in Zenith', url: `https://t.me/zenith_lp_bot?start=ca_${p.address}_${process.env.ZENITH_REF || 'dxgy10'}` }];
  const group = (l, pro) => { const g = l.map(p => ({ ...p, _pro: pro })).sort((a, b) => (b.tvl || 0) - (a.tvl || 0)).slice(0, 6); return g.flatMap((p, i) => i === 0 ? [btn(p), zen(p)] : [btn(p)]); };
  const kb = [...group(sum.pro, true), ...group(sum.dlmm, false)];
  return api('sendMessage', { chat_id: chat, parse_mode: 'HTML', reply_to_message_id: q.message?.message_id, reply_markup: JSON.stringify({ inline_keyboard: kb }),
    text: `🌊 <b>$${sym}</b> · Meteora pools\nDLMM: ${sum.n} pool · ${usdK(sum.tvlDlmm)}\nDLMM Pro: ${sum.nPro} pool · ${usdK(sum.tvlPro)}` });
}

// 🫧 holder bubble map (our own picture from GMGN top holders)
async function onBubble(q) {
  const chat = q.message?.chat?.id, { addr, chain } = cbParse(q.data);
  if (limited(chat, 'bubble', 10)) return api('answerCallbackQuery', { callback_query_id: q.id, text: 'Tunggu sebentar…' });
  await api('answerCallbackQuery', { callback_query_id: q.id, text: 'Membuat holder map…' });
  const sym = (await gmgnTokenInfoChain(chain, addr).catch(() => null))?.symbol || '';
  const png = await bubbleMapPng(chain, addr, sym).catch(e => { log('tg', 'bubble: ' + e.message); return null; });
  log('tg', `bubble ${sym} untuk ${chat} -> ${png ? 'ok' : 'gagal'}`);
  if (!png) return reply(chat, '⚠️ Holder map belum bisa dibuat untuk token ini (coba lagi sebentar lagi).');
  await sendTelegramPhoto(png, `🫧 <b>$${esc(sym)}</b> · holder map`, null, q.message?.message_id, chat);
}

async function onChart(q) {
  const chat = q.message?.chat?.id;
  const { kind, addr: mint, chain } = cbParse(q.data);
  const tf = { c1: 1, c5: 5, c15: 15 }[kind] || 5;
  if (limited(chat, 'chart', 5)) return api('answerCallbackQuery', { callback_query_id: q.id, text: 'Tunggu sebentar…' });
  await api('answerCallbackQuery', { callback_query_id: q.id, text: `Membuat chart ${tf}m…` });
  const t = /^0x/i.test(mint)
    ? await gmgnTokenInfoChain(EVM[chain]?.gm || 'bsc', mint).then(i => i && ({ id: mint, chain, symbol: i.symbol, usdPrice: +i.price?.price, mcap: +i.price?.price * +(i.circulating_supply || i.total_supply || 0), createdAt: new Date((i.open_timestamp || i.creation_timestamp) * 1000).toISOString() })).catch(() => null)
    : await jupToken(mint);
  const png = t ? await chartPng(t, tf).catch(() => null) : null;
  log('tg', `chart ${tf}m ${t?.symbol} untuk ${chat} -> ${png ? 'ok' : 'tidak ada data'}`);
  if (!png) return reply(chat, `⚠️ Chart ${tf}m belum tersedia untuk token ini.`);
  await sendTelegramPhoto(png, `📊 <b>$${esc((t.symbol || '').toLowerCase())}</b> · ${tf}m chart`, null, q.message?.message_id, chat);
}

// 🔕 per user: stop new-pool notifs of this token for this chat until 00:00 WIB
async function onMute(q, mint, mute) {
  const chat = String(q.message?.chat?.id);
  const sub = subscribers()[chat] || (subscribers()[chat] = { on: true, since: Date.now() });
  sub.mutes = sub.mutes || {};
  if (mute) sub.mutes[mint] = nextMidnightWIB(); else delete sub.mutes[mint];
  saveState();
  const sym = getState().watchCA?.[mint]?.symbol;
  const name = sym ? '$' + esc(sym.toLowerCase()) : mint.slice(0, 6) + '…';
  await api('answerCallbackQuery', { callback_query_id: q.id, text: mute ? `Notif pool ${name} dimatikan` : `Notif pool ${name} aktif` });
  if (mute) await reply(chat, `🔕 Notif pool baru untuk <b>${name}</b> dimatikan sampai 00:00 WIB.`, [[{ text: '🔔 Turn on again', callback_data: `unmute:${mint}` }]]);
  else await reply(chat, `🔔 Notif pool baru untuk <b>${name}</b> aktif lagi.`);
}

const Q = { [SOL_MINT]: 'SOL', [USDC_MINT]: 'USDC' };
async function onCheck(mint, chat) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint || '')) return reply(chat, '⚠️ Format: <code>/check CA_token</code>');
  if (limited(chat, 'check', 10)) return reply(chat, '⏳ Tunggu 10 detik sebelum /check lagi.');
  const msg = await checkMessage(mint);
  return reply(chat, msg || '⚠️ Token tidak ditemukan atau mcap belum tersedia.');
}

// /check text (also used by tools)
export async function checkMessage(mint) {
  const [t, sum] = await Promise.all([jupToken(mint), poolSummary(mint)]);
  if (!t?.mcap) return null;
  const r = (sum.tvl / t.mcap) * 100, thick = parseFloat(process.env.TVL_THICK_PCT) || 13, thin = parseFloat(process.env.TVL_THIN_PCT) || 7;
  const tag = r > thick ? '🌊 THICK POOL' : r >= 10 ? '💪 SOLID POOL' : r < thin ? '🏜️ THIN POOL' : '⚖️ NORMAL POOL';  // <7 thin · 7-10 normal · 10-13 solid · >13 thick
  const row = p => {
    const o = (p.token_x?.address || p.token_x) === mint ? p.token_y : p.token_x;
    const q = Q[o?.address || o] || esc(o?.symbol || '?');
    return p._pro ? `• ${q} · Tick ${p.pool_config?.tick_spacing} · ${p.pool_config?.base_fee_pct}% → ${usdK(p.tvl || 0)}`
      : `• ${q} · Bin ${p.pool_config?.bin_step} · ${p.pool_config?.base_fee_pct}% → ${usdK(p.tvl || 0)}`;
  };
  const list = (title, l) => l.length ? [`${title} (${l.length}):`, ...l.sort((a, b) => (b.tvl || 0) - (a.tvl || 0)).slice(0, 5).map(row), ...(l.length > 5 ? [`… +${l.length - 5} pool lain`] : [])] : [`${title}: belum ada.`];
  return [
    '🔍 <b>TVL Check</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `🪙 <b>$${esc((t.symbol || '').toLowerCase())}</b> · ${esc(t.name || '')}`,
    `<code>${mint}</code>`,
    '',
    `💰 MCap: <b>${usdK(t.mcap)}</b> · ⏳ Age ${ageStr(tokenAgeHours(t))}`,
    `🏊 Total Meteora TVL: <b>${usdK(sum.tvl)}</b>`,
    `DLMM TVL: ${usdK(sum.tvlDlmm)}`,
    `DLMM Pro TVL: ${usdK(sum.tvlPro)}`,
    '━━━━━━━━━━━━━━━━━━',
    `📐 TVL to MCap: <b>${r.toFixed(2)}%</b>`,
    `<b>${tag}</b>`,
    '━━━━━━━━━━━━━━━━━━',
    ...list('DLMM pools', sum.dlmm),
    ...list('DLMM Pro pools', sum.pro),
  ].join('\n');
}

const ago = ts => {
  if (!ts) return '-';
  const m = Math.floor((Date.now() - ts) / 60000);
  return m < 1 ? 'baru saja' : m < 60 ? `${m} menit lalu` : m < 1440 ? `${Math.floor(m / 60)} jam lalu` : `${Math.floor(m / 1440)} hari lalu`;
};

// owner: wallets shown as "label hold: x%" in volume alerts
async function onTrack(c, text, chat) {
  const parts = text.trim().split(/\s+/).slice(1);
  if (c === '/track') {
    const addr = parts.find(x => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x) || /^0x[0-9a-fA-F]{40}$/.test(x)), label = parts.filter(x => x !== addr).join(' ');
    if (!addr || !label) return reply(chat, '⚠️ Format: <code>/track cupsey ALAMAT_WALLET</code>');
    const r = addTracked(label, addr);
    if (r.exists) return reply(chat, `ℹ️ Wallet ini sudah ada sebagai <b>${esc(r.name)}</b>.`);
    return reply(chat, `✅ Ditambahkan sebagai <b>${esc(r.name)}</b> (grup ${esc(baseName(r.name))}: ${r.group} wallet · total ${r.total}).`);
  }
  if (c === '/untrack') {
    const n = removeTracked(parts.join(' '));
    return reply(chat, n ? `🗑️ ${n} wallet dihapus.` : '⚠️ Nama/alamat tidak ditemukan. Lihat /tracked');
  }
  const g = trackedGroups().sort((a, b) => a.name.localeCompare(b.name));
  return reply(chat, g.length ? [`👀 <b>Tracked wallets</b> · ${g.length} nama · ${g.reduce((a, x) => a + x.n, 0)} wallet`, g.map(x => `${esc(x.name)}${x.n > 1 ? ` (${x.n})` : ''}`).join(', ')].join('\n') : 'Belum ada. Tambah: <code>/track cupsey ALAMAT</code>');
}

// owner: last lines of data/bot.log, optionally filtered — /log · /log 50 · /log vol · /log wallet 30
// subscriber cap: set by the owner with /setmax (stored in state), else MAX_SUBSCRIBERS from .env
const maxSubs = () => getState().maxSubs ?? parseInt(process.env.MAX_SUBSCRIBERS || '50', 10);

async function onLog(text, chat) {
  const parts = text.trim().split(/\s+/).slice(1);
  const n = Math.min(80, +(parts.find(x => /^\d+$/.test(x))) || 25), q = parts.find(x => !/^\d+$/.test(x))?.toLowerCase();
  let lines = [];
  try { lines = fs.readFileSync(path.join(ROOT, 'data', 'bot.log'), 'utf8').trim().split('\n'); } catch {}
  if (q) lines = lines.filter(l => l.toLowerCase().includes(q));
  const out = lines.slice(-n).join('\n').slice(-3800);
  return reply(chat, out ? `<pre>${esc(out)}</pre>` : 'Log kosong.');
}

async function onStatus(chat) {
  const st = getState(), now = Date.now(), subs = subscribers();
  const me = subs[String(chat)];
  const tvl = Object.values(st.tvlWatch || {}).filter(w => w.until > now);
  const tvlOn = process.env.TVL_ENABLED !== 'false';
  const up = now - STARTED_AT, h = Math.floor(up / 3.6e6), m = Math.floor((up % 3.6e6) / 60000);
  const L = st.last || {};
  const last = k => (L[k] ? `$${esc((L[k].symbol || '').toLowerCase())} · ${ago(L[k].at)}` : '-');
  const v = cfg.vol;
  const volRule = v.mode === '5m' ? `5m ≥ ${usdK(v.minVol5m)}` : `1m ≥ ${usdK(v.minVol1m)}`;
  const myMutes = Object.values(me?.mutes || {}).filter(x => x > now).length;
  const lines = [
    '📟 <b>Bot Status</b>',
    '━━━━━━━━━━━━━━━━━━━━',
    `${st.paused ? '⏸️ <b>BOT PAUSED</b>' : '🟢 <b>RUNNING</b>'} · uptime ${h}j ${m}m`,
    `🔔 Langganan Anda: ${me?.on ? '✅ aktif' : '⛔ berhenti (ketik /start)'}${myMutes ? ` · ${myMutes} token di-🔕` : ''}`,
    '',
    `🚨 Volume: ${volRule} · buy &gt; sell · merata`,
    `   MCap ${usdK(v.minMcap)}–${v.maxMcap ? usdK(v.maxMcap) : '∞'} · Top10 &lt; ${v.top10Max}%`,
    `   Notif terakhir: ${last('vol')}`,
    `🆕 Pool DLMM: semua pool baru · filter mcap vs total fee`,
    `   Notif terakhir: ${last('pool')}`,
    `💦 TVL: ${tvlOn ? `dipantau ${tvl.length} CA` : '⛔ nonaktif'}`,
    `   Notif terakhir: ${last('tvl')}`,
  ];
  if (isOwner(chat)) {
    const all = Object.values(subs), on = all.filter(s => s.on).length;
    lines.push('', `👥 Subscriber: <b>${Object.entries(subs).filter(([k, s]) => s.on && !isOwner(k)).length}/${maxSubs()}</b> aktif (di luar Anda) · ${all.length - on} berhenti/blokir`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━', 'Perintah: /scan CA · /trending · /check CA · /status · /stop · /start' + (isOwner(chat) ? '\nOwner: /pauseall · /resumeall · /track · /untrack · /tracked · /log · /setmax · /privatemode on|off · (di grup) /allowgroup [volume] · /removegroup' : ''));
  await reply(chat, lines.join('\n'));
}

export async function onCommand(text, chat, from = {}, chatObj = {}) {
  const [cmd, arg] = text.trim().split(/\s+/);
  const c = cmd.toLowerCase().replace(/@.*$/, '');
  const st = getState(), subs = subscribers(), id = String(chat);
  const byOwner = isOwner(from.id) || isOwner(chat), isGroup = /^-/.test(id);
  // owner, inside a group: whitelist this group for all alerts and switch the bot to private (owner + groups only)
  if (c === '/allowgroup' && !isGroup) return reply(chat, '⚠️ Perintah ini harus dikirim <b>di dalam grup</b> yang mau di-whitelist, bukan di chat pribadi.\nUntuk mematikan subscriber lain sekarang: /privatemode on');
  if (c === '/allowgroup' && isGroup && byOwner) {
    const only = arg && /^vol(ume)?$/i.test(arg) ? ['volume'] : null; // /allowgroup volume -> volume alerts only (SOL + BNB)
    subs[id] = { ...(subs[id] || {}), on: true, blocked: false, group: true, since: subs[id]?.since || Date.now(), name: chatObj.title || 'grup', only };
    st.privateOnly = true;
    let off = 0;
    for (const [k, v] of Object.entries(subs)) if (!isOwner(k) && !v.group && v.on) { v.on = false; v.paused = true; off++; }
    saveState(); log('tg', `grup ${id} ${subs[id].name} di-whitelist, mode privat, ${off} subscriber dimatikan`);
    return reply(chat, `✅ <b>Grup ini aktif menerima ${only ? 'volume alert saja (SOL + BNB)' : 'semua alert'}.</b>\nBot sekarang privat: hanya owner & grup yang di-whitelist (${off} subscriber lain dimatikan).`);
  }
  if (c === '/removegroup' && isGroup && byOwner) {
    if (subs[id]) subs[id].on = false; saveState(); log('tg', `grup ${id} dihapus dari whitelist`);
    return reply(chat, '⏹️ Grup ini tidak lagi menerima alert.');
  }
  // owner: send a test alert to every active recipient (owner + whitelisted groups)
  if (c === '/testalert' && byOwner) {
    const n = Object.entries(subs).filter(([, v]) => v.on).length;
    await sendTelegram('🧪 <b>TEST ALERT</b>\n———————————————\nBot terhubung. Alert volume, pool DLMM, TVL & ATH akan masuk ke sini.', null);
    log('tg', `test alert ke ${n} penerima`);
    return isGroup ? undefined : reply(chat, `✅ Test terkirim ke ${n} penerima.`);
  }
  // owner: send a test volume alert (real format) to every active recipient — /testvol [CA]
  // /testvol base|eth|rh|bnb -> sample alert of that chain's top-volume token to every recipient
  const evmKey = { base: 'base', eth: 'eth', ethereum: 'eth', rh: 'robinhood', robinhood: 'robinhood', bnb: 'bsc', bsc: 'bsc' }[(arg || '').toLowerCase()];
  if (c === '/testvol' && byOwner && evmKey) {
    const rank = (await gmgnRank('5m', 100, EVM[evmKey].gm).catch(() => [])).filter(r => +r.market_cap >= 100e3 && !isStockLike(r)).sort((a, b) => (+b.volume || 0) - (+a.volume || 0));
    if (!rank.length) return reply(chat, '⚠️ Belum ada token untuk contoh di chain ini.');
    await evmEvaluate(evmKey, rank[0], { force: true, test: true });
    const n = Object.values(subs).filter(v => v.on).length;
    log('tg', `test volume alert ${EVM[evmKey].label} ${rank[0].symbol} ke ${n} penerima`);
    return isGroup ? undefined : reply(chat, `✅ Test volume alert ${EVM[evmKey].label} (${esc(rank[0].symbol)}) terkirim ke ${n} penerima.`);
  }
  if (c === '/testvol' && byOwner) {
    const st0 = getState();
    const mint = arg || Object.entries(st0.notified || {}).sort((a, b) => (b[1].at || b[1]) - (a[1].at || a[1]))[0]?.[0];
    if (!mint) return reply(chat, 'Format: <code>/testvol CA</code>');
    const smp = await volumeSample(mint).catch(() => null);
    if (!smp) return reply(chat, '⚠️ Token tidak ditemukan.');
    await sendTelegram(smp.html, smp.kb, { kind: 'volume' });
    const n = Object.values(subs).filter(v => v.on).length;
    log('tg', `test volume alert ${smp.symbol} ke ${n} penerima`);
    return isGroup ? undefined : reply(chat, `✅ Test volume alert ${esc(smp.symbol)} terkirim ke ${n} penerima.`);
  }
  if (c === '/privatemode' && isOwner(chat)) {
    const on = (arg || '').toLowerCase() !== 'off';
    st.privateOnly = on;
    for (const [k, v] of Object.entries(subs)) {
      if (on && !isOwner(k) && !v.group && v.on) { v.on = false; v.paused = true; }       // pause everyone except owner + groups
      if (!on && v.paused) { v.on = true; delete v.paused; }
    }
    saveState(); log('tg', `mode privat ${on ? 'ON' : 'OFF'}`);
    const groups = Object.values(subs).filter(v => v.group && v.on).map(v => esc(v.name)).join(', ') || '-';
    return reply(chat, on ? `🔒 Mode privat ON. Penerima: Anda + grup (${groups}).` : '🔓 Mode privat OFF. Subscriber lama yang tadi dimatikan sudah diaktifkan lagi; /start terbuka sesuai kuota.');
  }
  if (isGroup && !byOwner && (c === '/start' || c === '/stop')) return;  // only the owner manages a group
  if (c === '/start' && st.privateOnly && !isOwner(chat)) {
    log('tg', `mode privat, tolak ${id} ${from.username || ''}`);
    return reply(chat, '🔒 <b>Bot ini sedang privat.</b>');
  }
  if (c === '/start') {
    const max = maxSubs();
    const active = Object.entries(subs).filter(([k, s]) => s.on && !isOwner(k)).length;
    if (!isOwner(chat) && !subs[id]?.on && active >= max) {
      log('tg', `kuota penuh, tolak ${id} ${from.username || ''}`);
      return reply(chat, `🙏 <b>Maaf, kuota subscriber sudah penuh</b> (${max} orang).\nCoba lagi nanti.`);
    }
    subs[id] = { ...(subs[id] || {}), on: true, blocked: false, since: subs[id]?.since || Date.now(), name: from.username || from.first_name || '' };
    saveState(); log('tg', `subscribe ${id} ${subs[id].name}`);
    return reply(chat, '▶️ <b>Notif aktif.</b>\nAnda akan menerima: 🚨 Volume alert · 🆕 Pool DLMM baru · 💦 TVL\n\nPerintah: /check CA · /status · /stop');
  }
  if (c === '/stop') {
    if (subs[id]) subs[id].on = false; saveState(); log('tg', `unsubscribe ${id}`);
    return reply(chat, '⏸️ <b>Notif dihentikan untuk Anda.</b>\nKetik /start untuk berlangganan lagi.');
  }
  if (c === '/pauseall' && isOwner(chat)) { st.paused = true; saveState(); return reply(chat, '⏸️ <b>Seluruh bot dihentikan</b> (semua subscriber). /resumeall untuk menyalakan.'); }
  if (c === '/resumeall' && isOwner(chat)) { st.paused = false; saveState(); return reply(chat, '▶️ <b>Seluruh bot aktif lagi.</b>'); }
  if ((c === '/track' || c === '/untrack' || c === '/tracked') && isOwner(chat)) return onTrack(c, text, chat);
  if (c === '/log' && isOwner(chat)) return onLog(text, chat);
  if (c === '/setmax' && isOwner(chat)) {
    const n = parseInt(text.trim().split(/\s+/)[1], 10);
    if (!(n >= 0)) return reply(chat, `Batas subscriber sekarang: <b>${maxSubs()}</b>\nUbah: <code>/setmax 10</code>`);
    const st = getState(); st.maxSubs = n; saveState(); log('tg', `batas subscriber diubah ke ${n}`);
    return reply(chat, `✅ Batas subscriber sekarang <b>${n}</b> (di luar Anda).`);
  }
  if (c === '/check') return onCheck(arg, chat);
  if (c === '/trending') {
    if (limited(chat, 'trend', 10)) return reply(chat, '⏳ Tunggu 10 detik sebelum /trending lagi.');
    return reply(chat, await trendingMessage(arg));
  }
  if (c === '/scan') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(arg || '')) return reply(chat, '⚠️ Format: <code>/scan CA_token</code>');
    if (limited(chat, 'scan', 10)) return reply(chat, '⏳ Tunggu 10 detik sebelum /scan lagi.');
    const smp = await volumeSample(arg, { title: '🔎 <b>TOKEN SCAN</b> 🔎' }).catch(() => null);
    if (!smp) return reply(chat, '⚠️ Token tidak ditemukan.');
    log('tg', `scan ${smp.symbol} untuk ${chat}`);
    return reply(chat, smp.html, smp.kb);
  }
  if (c === '/status') return onStatus(chat);
}

export async function runTelegramPoll(untilMs = Infinity) {
  if (!cfg.telegramToken) return;
  subscribers(); saveState();
  log('tg', `bot publik · ${Object.values(subscribers()).filter(s => s.on).length} subscriber aktif`);
  api('setMyCommands', { commands: [
    { command: 'start', description: 'Mulai terima notif' },
    { command: 'stop', description: 'Berhenti terima notif' },
    { command: 'trending', description: 'Top 10 token lolos filter volume: /trending [sol|bnb|base|eth|rh]' },
    { command: 'scan', description: 'Scan token format volume alert: /scan CA' },
    { command: 'check', description: 'Cek total TVL Meteora vs mcap: /check CA' },
    { command: 'status', description: 'Status bot' },
  ] }).catch(() => {});
  let offset = 0;
  while (Date.now() < untilMs) {
    try {
      const r = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['callback_query', 'message'] });
      for (const u of r.result || []) {
        offset = u.update_id + 1;
        const msg = u.message;
        if (msg?.text?.startsWith('/setemoji') && isOwner(msg.chat.id)) { onSetEmoji(msg).catch(e => log('tg', 'setemoji error: ' + e.message)); continue; }
        if (msg?.text?.startsWith('/')) { onCommand(msg.text, msg.chat.id, msg.from, msg.chat).catch(e => log('tg', 'cmd error: ' + e.message)); continue; }
        const q = u.callback_query;
        if (!q) continue;
        if (/^c(1|5|15):/.test(q.data || '')) onChart(q).catch(e => log('tg', 'chart error: ' + e.message));
        else if (/^pl:/.test(q.data || '')) onPools(q).catch(e => log('tg', 'pool error: ' + e.message));
        else if (/^bm:/.test(q.data || '')) onBubble(q).catch(e => log('tg', 'bubble error: ' + e.message));
        else if (/^dh:/.test(q.data || '')) onDevHistory(q).catch(e => log('tg', 'dev error: ' + e.message));
        else if (/^(un)?mute:/.test(q.data || '')) { const [a, m] = q.data.split(':'); onMute(q, m, a === 'mute').catch(e => log('tg', 'mute error: ' + e.message)); }
      }
    } catch (e) { log('tg', 'poll error: ' + e.message); await sleep(3000); }
  }
}
