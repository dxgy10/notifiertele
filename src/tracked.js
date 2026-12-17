// Wallets the owner tracks (stored in GMGN's wallet-export format); volume alerts show how much of a token each KOL holds,
// with side wallets (cupsey1, cupsey2, chairman_dn3, Aurelius 12 ...) merged under one name.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, ROOT } from './config.js';
import { rpc } from './http.js';

const FILE = path.join(ROOT, 'data', 'tracked.json');
const EMO = ['😄', '🙃', '😶', '🥸', '😏', '🤓', '😎', '🙂', '😐', '🤔', '😁', '🤠', '😋', '😅', '😃', '😴', '🧐', '😜', '😇', '😬', '😌', '🥳'];
const gmgnEntry = (address, name) => ({ address, name, emoji: EMO[Math.floor(Math.random() * EMO.length)], alertsOnToast: true, alertsOnFeed: true, alertsOnBubble: true, sound: 'default' });
export const loadTracked = () => {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')).map(w => w.name ? w : gmgnEntry(w.address, w.label)); } catch { return []; }
};
export const saveTracked = l => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(l, null, 1)); };

// "cupsey12" -> cupsey · "chairman_dn3" -> chairman · "gake2_13" -> gake2 · "Aurelius 21" -> Aurelius · "top caller pf8" -> top caller pf
export function baseName(name) {
  let b = String(name).trim().replace(/[\s_-]*\d+$/, '').replace(/[\s_-]+$/, '');
  if (b.includes('_')) b = b.split('_')[0];
  return b || String(name).trim();
}
const key = n => baseName(n).toLowerCase();

// add a wallet; a name without a number (or one already taken) gets the next number in its group, e.g. cupsey -> cupsey15
export function addTracked(name, address) {
  const list = loadTracked();
  if (list.some(w => w.address === address)) return { exists: true, name: list.find(w => w.address === address).name };
  let finalName = name.trim();
  const taken = list.some(w => w.name.toLowerCase() === finalName.toLowerCase());
  if (!/\d$/.test(finalName) || taken) {
    const b = baseName(finalName), group = list.filter(w => key(w.name) === b.toLowerCase());
    const nums = group.map(w => +(w.name.match(/(\d+)$/)?.[1] || 0));
    const sep = group.find(w => /\s\d+$/.test(w.name)) ? ' ' : '';
    finalName = `${b}${sep}${Math.max(0, ...nums) + 1}`;
  }
  list.push(gmgnEntry(address, finalName)); saveTracked(list);
  return { name: finalName, total: list.length, group: list.filter(w => key(w.name) === key(finalName)).length };
}

// remove by exact name or address; a bare group name (e.g. "cupsey") removes every wallet in that group
export function removeTracked(q) {
  const list = loadTracked(), ql = q.trim().toLowerCase();
  let left = list.filter(w => w.name.toLowerCase() !== ql && w.address !== q.trim());
  if (left.length === list.length) left = list.filter(w => key(w.name) !== ql);
  saveTracked(left);
  return list.length - left.length;
}

// grouped list for /tracked: [{ name, n }]
export function trackedGroups() {
  const m = new Map();
  for (const w of loadTracked()) { const k = key(w.name); const g = m.get(k) || { name: baseName(w.name), n: 0 }; g.n++; m.set(k, g); }
  return [...m.values()];
}

// -> [{ label, pct }] per KOL (side wallets summed), sorted by size; null when no wallets are tracked.
// One getProgramAccounts call lists every holder of the mint (owner + amount only), then owners are matched against the list.
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(buf) {
  let n = 0n; for (const x of buf) n = n * 256n + BigInt(x);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of buf) { if (x) break; s = '1' + s; }
  return s;
}
export async function trackedHoldings(mint, supply) {
  const list = loadTracked();
  if (!list.length) return null;
  const mi = await rpc(cfg.rpcUrl, 'getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const prog = mi?.value?.owner, dec = mi?.value?.data?.parsed?.info?.decimals ?? 6;
  const filters = [{ memcmp: { offset: 0, bytes: mint } }, ...(prog === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' ? [{ dataSize: 165 }] : [])];
  const accs = await rpc(cfg.rpcUrl, 'getProgramAccounts', [prog, { encoding: 'base64', filters, dataSlice: { offset: 32, length: 40 } }]);
  const byOwner = new Map();
  for (const a of accs || []) {
    const buf = Buffer.from(a.account.data[0], 'base64');
    const amt = Number(buf.readBigUInt64LE(32)) / 10 ** dec;
    if (amt > 0) { const o = b58(buf.subarray(0, 32)); byOwner.set(o, (byOwner.get(o) || 0) + amt); }
  }
  const groups = new Map();
  for (const w of list) {
    const amt = byOwner.get(w.address); if (!amt) continue;
    const k = key(w.name), g = groups.get(k) || { label: baseName(w.name), amt: 0, wallets: [] };
    g.amt += amt; g.wallets.push({ address: w.address, amt }); groups.set(k, g);
  }
  return [...groups.values()].map(g => ({ label: g.label, pct: supply ? g.amt / supply * 100 : 0, wallets: g.wallets.map(x => ({ address: x.address, pct: supply ? x.amt / supply * 100 : 0 })) }))
    .filter(g => g.pct >= 0.01).sort((a, b) => b.pct - a.pct); // ignore dust < 0.01%
}
// BNB Chain: balanceOf for every tracked 0x wallet in one batched JSON-RPC call
const BSC_RPC = process.env.BSC_RPC_URL || 'https://bsc-dataseed.bnbchain.org';
export async function trackedHoldingsEvm(token, rpc = BSC_RPC) {
  if (!rpc) return null;
  const list = loadTracked().filter(w => /^0x[0-9a-fA-F]{40}$/.test(w.address));
  if (!list.length) return null;
  const call = (id, data) => ({ jsonrpc: '2.0', id, method: 'eth_call', params: [{ to: token, data }, 'latest'] });
  const body = [call('s', '0x18160ddd'), ...list.map((w, i) => call(i, '0x70a08231' + w.address.slice(2).toLowerCase().padStart(64, '0')))];
  const res = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) }).then(r => r.json());
  const val = id => { const x = res.find(r => r.id === id)?.result; return x && x !== '0x' ? BigInt(x) : 0n; };
  const supply = val('s'); if (!supply) return [];
  const groups = new Map();
  list.forEach((w, i) => {
    const b = val(i); if (!b) return;
    const kk = key(w.name), g = groups.get(kk) || { label: baseName(w.name), raw: 0n }; g.raw += b; groups.set(kk, g);
  });
  return [...groups.values()].map(g => ({ label: g.label, pct: Number(g.raw * 1000000n / supply) / 10000 }))
    .filter(g => g.pct >= 0.01).sort((a, b) => b.pct - a.pct);
}
const fmtPct = p => p >= 1 ? p.toFixed(2) + '%' : p.toFixed(3) + '%';
export const trackedLine = h => h == null ? null : '👀 Tracked Wallet:\n' + (h.length
  ? h.slice(0, 8).map(x => `${x.label}: ${fmtPct(x.pct)}`).join(', ') + (h.length > 8 ? ` +${h.length - 8} lainnya` : '')
  : 'No tracked wallet inside');
