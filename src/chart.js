// Candlestick chart (market-cap scale) with Bollinger Bands + Supertrend -> PNG buffer
import { Resvg } from '@resvg/resvg-js';
import { getJSON } from './http.js';
import { dexPairs } from './sources.js';
import { usdK, ageStr } from './format.js';
import { EVM } from './chains.js';

const TF = { 1: { show: 120 }, 5: { show: 72 }, 15: { show: 64 } }; // 1m: 2h, 5m: 6h, 15m: 16h
const WARMUP = 30;

async function ohlcv(pool, tf, limit, net = 'solana') {
  const r = await getJSON(`https://api.geckoterminal.com/api/v2/networks/${net}/pools/${pool}/ohlcv/minute?aggregate=${tf}&limit=${limit}&currency=usd`);
  return (r?.data?.attributes?.ohlcv_list || []).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })).sort((a, b) => a.t - b.t);
}

// Bollinger Bands (20, 2)
function bollinger(c, n = 20, k = 2) {
  return c.map((_, i) => {
    if (i < n - 1) return null;
    const w = c.slice(i - n + 1, i + 1).map(x => x.c);
    const m = w.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n);
    return { mid: m, up: m + k * sd, lo: m - k * sd };
  });
}

// Supertrend (ATR 10, multiplier 3)
function supertrend(c, n = 10, mult = 3) {
  const out = []; let atr = null, fu = null, fl = null, dir = 1;
  c.forEach((x, i) => {
    const tr = i ? Math.max(x.h - x.l, Math.abs(x.h - c[i - 1].c), Math.abs(x.l - c[i - 1].c)) : x.h - x.l;
    atr = atr == null ? tr : (atr * (n - 1) + tr) / n;
    const hl2 = (x.h + x.l) / 2, bu = hl2 + mult * atr, bl = hl2 - mult * atr;
    const pc = i ? c[i - 1].c : x.c;
    fu = fu == null || bu < fu || pc > fu ? bu : fu;
    fl = fl == null || bl > fl || pc < fl ? bl : fl;
    if (dir === 1 && x.c < fl) dir = -1; else if (dir === -1 && x.c > fu) dir = 1;
    out.push(i < n - 1 ? null : { v: dir === 1 ? fl : fu, dir });
  });
  return out;
}

export async function chartPng(t, tf = 5) {
  const ch = /^0x/i.test(t.id) ? EVM[t.chain || 'bsc'] : null;
  const pairs = (await dexPairs(t.id, ch ? ch.dex : 'solana')).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
  if (!pairs.length) return null;
  const show = TF[tf]?.show || 72;
  const k = t.usdPrice ? t.mcap / t.usdPrice : 1; // price -> market cap
  const all = (await ohlcv(pairs[0].pairAddress, tf, Math.min(1000, show + WARMUP), ch ? ch.gecko : 'solana'))
    .map(x => ({ ...x, o: x.o * k, h: x.h * k, l: x.l * k, c: x.c * k }));
  if (all.length < 5) return null;
  // young tokens have few candles: shorten indicator periods so they still show
  const bbN = Math.min(20, Math.max(5, Math.floor(all.length / 2)));
  const stN = Math.min(10, Math.max(3, Math.floor(all.length / 3)));
  const bbAll = bollinger(all, bbN);
  // Supertrend on log prices (memecoins are too volatile for linear ATR), mapped back
  const lg = all.map(x => ({ h: Math.log(x.h), l: Math.log(x.l), c: Math.log(x.c) }));
  const stAll = supertrend(lg, stN).map(x => (x ? { v: Math.exp(x.v), dir: x.dir } : null));
  const off = Math.max(0, all.length - show);
  const c = all.slice(off), bb = bbAll.slice(off), st = stAll.slice(off);

  const W = 1000, H = 600, L = 20, R = 96, T = 78, VH = 80, B = 34;
  const PH = H - T - VH - B - 10;
  const vals = c.flatMap(x => [x.h, x.l]).concat(bb.filter(Boolean).flatMap(b => [b.up, b.lo]), st.filter(Boolean).map(x => x.v));
  const hi = Math.max(...vals), lo = Math.min(...vals);
  const pad = (hi - lo) * 0.05 || hi * 0.05;
  const yMax = hi + pad, yMin = Math.max(0, lo - pad);
  const y = v => T + (yMax - v) / (yMax - yMin) * PH;
  const vMax = Math.max(...c.map(x => x.v)) || 1;
  const cw = (W - L - R) / c.length, bw = Math.max(1.5, cw * 0.62);
  const X = i => L + i * cw + cw / 2;
  const up = '#2ecc8f', dn = '#ff5c6c';
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="DejaVu Sans, Arial, sans-serif">
<rect width="100%" height="100%" fill="#0e1513"/>`;
  for (let i = 0; i <= 4; i++) {
    const v = yMin + (yMax - yMin) * i / 4, yy = y(v);
    s += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#1d2926"/><text x="${W - R + 8}" y="${yy + 4}" font-size="13" fill="#8aa39b">${usdK(v)}</text>`;
  }
  s += `<clipPath id="pa"><rect x="${L}" y="${T}" width="${W - L - R}" height="${PH}"/></clipPath><g clip-path="url(#pa)">`;
  // Bollinger: shaded band + lines
  const bi = bb.map((b, i) => (b ? i : -1)).filter(i => i >= 0);
  if (bi.length > 1) {
    const upPts = bi.map(i => `${X(i)},${y(bb[i].up)}`), loPts = bi.slice().reverse().map(i => `${X(i)},${y(bb[i].lo)}`);
    s += `<polygon points="${upPts.concat(loPts).join(' ')}" fill="#5b8def" opacity="0.08"/>`;
    s += `<polyline points="${upPts.join(' ')}" fill="none" stroke="#5b8def" stroke-width="1.3" opacity="0.8"/>`;
    s += `<polyline points="${bi.map(i => `${X(i)},${y(bb[i].lo)}`).join(' ')}" fill="none" stroke="#5b8def" stroke-width="1.3" opacity="0.8"/>`;
    s += `<polyline points="${bi.map(i => `${X(i)},${y(bb[i].mid)}`).join(' ')}" fill="none" stroke="#f0b94d" stroke-width="1.1" stroke-dasharray="5 4" opacity="0.8"/>`;
  }
  s += `</g>`;
  // candles + volume
  c.forEach((x, i) => {
    const cx = X(i), col = x.c >= x.o ? up : dn;
    s += `<line x1="${cx}" x2="${cx}" y1="${y(x.h)}" y2="${y(x.l)}" stroke="${col}" stroke-width="1.3"/>`;
    const top = y(Math.max(x.o, x.c)), h = Math.max(1.5, Math.abs(y(x.o) - y(x.c)));
    s += `<rect x="${cx - bw / 2}" y="${top}" width="${bw}" height="${h}" fill="${col}" rx="1"/>`;
    const vh = (x.v / vMax) * (VH - 8);
    s += `<rect x="${cx - bw / 2}" y="${H - B - vh}" width="${bw}" height="${vh}" fill="${col}" opacity="0.45"/>`;
  });
  // Supertrend: segments coloured by direction (clipped to chart area)
  s += `<g clip-path="url(#pa)">`;
  for (let i = 1; i < st.length; i++) {
    const a = st[i - 1], b = st[i];
    if (!a || !b || a.dir !== b.dir) continue;
    s += `<line x1="${X(i - 1)}" y1="${y(a.v)}" x2="${X(i)}" y2="${y(b.v)}" stroke="${b.dir === 1 ? up : dn}" stroke-width="2.4"/>`;
  }
  s += `</g>`;
  for (let i = 0; i < c.length; i += Math.ceil(c.length / 6)) {
    const d = new Date((c[i].t + 7 * 3600) * 1000);
    s += `<text x="${X(i)}" y="${H - 12}" font-size="12" fill="#8aa39b" text-anchor="middle">${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}</text>`;
  }
  const last = c.at(-1);
  const ageH = (() => { const ts = Date.parse(t?.firstPool?.createdAt || t?.createdAt || ''); return Number.isFinite(ts) ? (Date.now() - ts) / 3.6e6 : null; })();
  s += `<text x="${L}" y="34" font-size="24" font-weight="bold" fill="#ffffff">$${(t.symbol || '').toLowerCase()}</text>
<text x="${L}" y="58" font-size="15" fill="#8aa39b">${tf}m · ${ageStr(ageH)}</text>
<text x="${W - R}" y="34" font-size="22" font-weight="bold" fill="#ffffff" text-anchor="end">${usdK(t.mcap)}</text>
<text x="${W - R}" y="58" font-size="12" fill="#8aa39b" text-anchor="end"><tspan fill="#5b8def">— BB(${bbN},2)</tspan>   <tspan fill="${up}">— Supertrend(${stN},3)</tspan></text>
<line x1="${L}" x2="${W - R}" y1="${y(last.c)}" y2="${y(last.c)}" stroke="#ffffff" stroke-dasharray="4 4" opacity="0.35"/>
</svg>`;
  return new Resvg(s, { fitTo: { mode: 'width', value: W } }).render().asPng();
}
