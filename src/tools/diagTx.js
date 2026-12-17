// diagnose fee flows over a token's oldest N txs (no swap filter), to see what the swap filter misses
import { cfg } from '../config.js';
import { rpc, mapLimit } from '../http.js';
const call = (m, p) => rpc(cfg.rpcUrl, m, p);
const mint = process.argv[2], N = +process.argv[3] || 150;
const sigs = []; let before;
for (let p = 0; p < 40; p++) {
  const r = await call('getSignaturesForAddress', [mint, { limit: 1000, ...(before ? { before } : {}) }]);
  if (!r?.length) break; sigs.push(...r.filter(s => !s.err).map(s => s.signature)); before = r.at(-1).signature; if (r.length < 1000) break;
}
const pick = sigs.slice(-N);
const txs = await mapLimit(pick, 6, s => call('getTransaction', [s, { maxSupportedTransactionVersion: 1 }]));
let swapSigner = 0, swapOther = 0, none = 0, prio = 0, prioNonSwap = 0;
const ownerOfBal = {};
for (const tx of txs) {
  if (!tx?.meta) continue;
  const m = tx.meta; const keys = tx.transaction.message.accountKeys.map(k => typeof k === 'string' ? k : k.pubkey); const signer = keys[0];
  const bals = [...(m.preTokenBalances || []), ...(m.postTokenBalances || [])].filter(b => b.mint === mint);
  const p = Math.max(0, m.fee - 5000 * tx.transaction.signatures.length);
  if (bals.some(b => b.owner === signer)) { swapSigner++; prio += p; }
  else if (bals.length) { swapOther++; prioNonSwap += p; bals.forEach(b => ownerOfBal[b.owner] = (ownerOfBal[b.owner] || 0) + 1); }
  else { none++; prioNonSwap += p; }
}
console.log({ total: sigs.length, dicek: pick.length, swapOlehSigner: swapSigner, adaSaldoTokenTapiBukanSigner: swapOther, tanpaSaldoToken: none,
  prioSwapSigner: (prio / 1e9).toFixed(4), prioLainnya: (prioNonSwap / 1e9).toFixed(4) });
console.log('pemilik saldo token (bukan signer) terbanyak:', Object.entries(ownerOfBal).sort((a, b) => b[1] - a[1]).slice(0, 5));
