import fs from 'node:fs';
import path from 'node:path';
import { cfg, ROOT } from './config.js';

const sleepMs = ms => new Promise(r => setTimeout(r, ms));

// subscribers: anyone who sent /start. The owner (TELEGRAM_CHAT_ID) is always subscribed by default.
export function subscribers() {
  state.subs = state.subs || {};
  const o = String(cfg.telegramChat || '');
  if (o && !state.subs[o]) state.subs[o] = { on: true, owner: true, since: Date.now() };
  return state.subs;
}
export const isOwner = chat => String(chat) === String(cfg.telegramChat);

async function sendOne(chat, html, keyboard, retry = false) {
  const res = await fetch(`https://api.telegram.org/bot${cfg.telegramToken}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text: html, parse_mode: 'HTML', disable_web_page_preview: true, ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) }),
    signal: AbortSignal.timeout(15000),
  }).catch(e => ({ ok: false, status: 0, text: async () => e.message }));
  if (res.status === 403) { const s = subscribers()[String(chat)]; if (s) { s.on = false; s.blocked = true; saveState(); } return; } // user blocked the bot
  if (res.status === 429 && !retry) { await sleepMs(3000); return sendOne(chat, html, keyboard, true); }
  if (!res.ok) {
    const t = await res.text();
    // custom emoji not allowed (bot owner without Premium) -> resend with the plain fallback emoji
    if (res.status === 400 && html.includes('<tg-emoji')) return sendOne(chat, html.replace(/<tg-emoji[^>]*>(.*?)<\/tg-emoji>/g, '$1'), keyboard, retry);
    console.error('Telegram error', chat, res.status, t);
  }
}

/** opts.chat = reply to one chat; otherwise broadcast to all active subscribers (opts.filter(chatId, sub) to skip some) */
export async function sendTelegram(html, keyboard, opts = {}) {
  const ts = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
  if (cfg.dryRun || !cfg.telegramToken) {
    console.log(`\n[${ts}] ---- NOTIF (dry run${opts.chat ? ' -> ' + opts.chat : ''}) ----\n` + html.replace(/<[^>]+>/g, '') + '\n');
    return;
  }
  if (opts.chat) return sendOne(opts.chat, html, keyboard);
  for (const [id, sub] of Object.entries(subscribers())) {
    if (!sub.on || (opts.filter && !opts.filter(id, sub))) continue;
    if (sub.only && !(opts.kind && sub.only.includes(opts.kind))) continue; // group set to receive only some alert kinds
    await sendOne(id, html, keyboard);
    await sleepMs(40); // stay under Telegram's ~30 msg/s
  }
}

export const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
export const usd = v => '$' + (v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v.toFixed(0));
export const links = mint =>
  `<a href="https://gmgn.ai/sol/token/${mint}">GMGN</a> · <a href="https://dexscreener.com/solana/${mint}">DexScreener</a> · <a href="https://jup.ag/tokens/${mint}">Jupiter</a> · <a href="https://solscan.io/token/${mint}">Solscan</a>`;

// tiny JSON state persisted to data/state.json
const STATE = path.join(ROOT, 'data', 'state.json');
let state = { notified: {}, seenPools: {}, watch: {} };
try { state = { ...state, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch {}
export function getState() { return state; }
export function saveState() {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state));
}

const LOG = path.join(ROOT, 'data', 'bot.log');
export function log(tag, ...a) {
  const line = `[${new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' })}] [${tag}] ` + a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, line + '\n');
    if (fs.statSync(LOG).size > 2e6) fs.writeFileSync(LOG, fs.readFileSync(LOG, 'utf8').slice(-1e6)); // keep it small
  } catch {}
}

// photo + caption (HTML) + optional inline buttons
export async function sendTelegramPhoto(png, html, keyboard, replyTo, chat = cfg.telegramChat) {
  if (cfg.dryRun || !cfg.telegramToken || !chat) { console.log('[dry run photo]\n' + html.replace(/<[^>]+>/g, '')); return; }
  const fd = new FormData();
  fd.append('chat_id', String(chat));
  fd.append('caption', html);
  fd.append('parse_mode', 'HTML');
  if (keyboard) fd.append('reply_markup', JSON.stringify({ inline_keyboard: keyboard }));
  if (replyTo) fd.append('reply_to_message_id', String(replyTo));
  fd.append('photo', new Blob([png], { type: 'image/png' }), 'chart.png');
  const res = await fetch(`https://api.telegram.org/bot${cfg.telegramToken}/sendPhoto`, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) }).catch(e => ({ ok: false, status: 0, text: async () => e.message }));
  if (!res.ok) { console.error('Telegram photo error', res.status, await res.text()); return false; }
  return true;
}

// next 00:00 WIB (UTC+7) as ms timestamp
export function nextMidnightWIB() {
  const now = Date.now(), off = 7 * 3600e3;
  const d = new Date(now + off); d.setUTCHours(24, 0, 0, 0);
  return d.getTime() - off;
}
export const isDlmmMuted = () => (state.dlmmMuteUntil || 0) > Date.now();

export const isPaused = () => !!state.paused;

export const STARTED_AT = Date.now();
// remember last notification per kind (vol | pool | tvl) for /status
export function markNotif(kind, symbol) {
  state.last = state.last || {};
  state.last[kind] = { symbol, at: Date.now() };
  saveState();
}

// guard: never let one step hang a bot loop forever
export function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout ${label} ${ms / 1000}s`)), ms); })]).finally(() => clearTimeout(t));
}
