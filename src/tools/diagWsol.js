// sample txs across a token's life and sum fee-like flows: priority, SOL to wallets, wSOL to wallet-owned token accounts
import { cfg } from '../config.js';
import { rpc, mapLimit } from '../http.js';
const call = (m, p) => rpc(cfg.rpcUrl, m, p);
const SYSTEM = '11111111111111111111111111111111', WSOL = 'So11111111111111111111111111111111111111112';
const mint = process.argv[2], N = +process.argv[3] || 120;
const sigs = []; let before;
for (let p = 0; p < 40; p++) {
  const r = await call('getSignaturesForAddress', [mint, { limit: 1000, ...(before ? { before } : {}) }]);
  if (!r?.length) break; sigs.push(...r.filter(s => !s.err).map(s => s.signature)); before = r.at(-1).signature; if (r.length < 1000) break;
}
const step = Math.max(1, Math.floor(sigs.length / N));
const pick = sigs.filter((_, i) => i % step === 0).slice(0, N);
const txs = await mapLimit(pick, 6, s => call('getTransaction', [s, { maxSupportedTransactionVersion: 1 }]));
const owners = new Map();
async function own(keys) { const need = [...new Set(keys)].filter(k => !owners.has(k)); for (let i = 0; i < need.length; i += 100) { const c = need.slice(i, i + 100); const r = await call('getMultipleAccounts', [c, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]); c.forEach((k, j) => owners.set(k, r.value[j]?.owner || SYSTEM)); } }
let prio = 0, solW = 0, wsolW = 0, wsolPool = 0, n = 0; const rec = {};
for (const tx of txs) {
  if (!tx?.meta) continue; n++;
  const m = tx.meta; const keys = [...tx.transaction.message.accountKeys.map(k => typeof k === 'string' ? k : k.pubkey), ...(m.loadedAddresses?.writable || []), ...(m.loadedAddresses?.readonly || [])];
  const signer = keys[0]; prio += Math.max(0, m.fee - 5000 * tx.transaction.signatures.length);
  // wSOL deltas per owner
  const pre = new Map((m.preTokenBalances || []).filter(b => b.mint === WSOL).map(b => [b.accountIndex, b]));
  const post = (m.postTokenBalances || []).filter(b => b.mint === WSOL);
  const wOwners = [];
  for (const b of post) {
    const d = Number(b.uiTokenAmount.amount) - Number(pre.get(b.accountIndex)?.uiTokenAmount.amount || 0);
    if (d > 0 && b.owner !== signer) wOwners.push([b.owner, d]);
  }
  await own(wOwners.map(x => x[0]));
  for (const [o, d] of wOwners) { if (owners.get(o) === SYSTEM) { wsolW += d; rec[o] = (rec[o] || 0) + d; } else wsolPool += d; }
}
const k = sigs.length / n;
console.log({ totalTx: sigs.length, sampel: n,
  prio_totalEst: (prio / 1e9 * k).toFixed(2), wsolKeWallet_totalEst: (wsolW / 1e9 * k).toFixed(2), wsolKePool_totalEst: (wsolPool / 1e9 * k).toFixed(2) });
console.log('penerima wSOL (wallet) terbesar:', Object.entries(rec).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a, v]) => [a, (v / 1e9).toFixed(4)]));
