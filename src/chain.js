// On-chain checks via Solana RPC: mint/freeze authority, top10 (excluding pools), priority-fee estimate
import { cfg } from './config.js';
import { rpc, mapLimit } from './http.js';

const SYSTEM = '11111111111111111111111111111111';
const BURN = new Set(['1nc1nerator11111111111111111111111111111111']);
const JITO_TIP = new Set([
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5', 'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY', 'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh', 'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL', '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
]);
const call = (m, p) => rpc(cfg.rpcUrl, m, p);

export async function mintInfo(mint) {
  const r = await call('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const info = r?.value?.data?.parsed?.info;
  if (!info) throw new Error('mint not found');
  return { mintRevoked: !info.mintAuthority, freezeRevoked: !info.freezeAuthority, decimals: info.decimals, supply: Number(info.supply) / 10 ** info.decimals };
}

// Top 10 holder % of supply, ignoring accounts owned by programs (pools, vaults, bonding curves, lockers) and burn
export async function top10ExPools(mint, supply) {
  const largest = (await call('getTokenLargestAccounts', [mint]))?.value || [];
  if (!largest.length) return { pct: 0, excluded: 0 };
  const tokAccs = await call('getMultipleAccounts', [largest.map(a => a.address), { encoding: 'jsonParsed' }]);
  const owners = tokAccs.value.map(a => a?.data?.parsed?.info?.owner || null);
  const uniq = [...new Set(owners.filter(Boolean))];
  const ownerAccs = uniq.length ? (await call('getMultipleAccounts', [uniq, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }])).value : [];
  const ownerProg = new Map(uniq.map((o, i) => [o, ownerAccs[i]?.owner || SYSTEM]));
  const perOwner = new Map(); let excluded = 0;
  largest.forEach((a, i) => {
    const o = owners[i]; if (!o) return;
    const amt = Number(a.uiAmountString ?? a.uiAmount ?? 0);
    if (BURN.has(o) || ownerProg.get(o) !== SYSTEM) { excluded += amt; return; }
    perOwner.set(o, (perOwner.get(o) || 0) + amt);
  });
  const top = [...perOwner.values()].sort((a, b) => b - a).slice(0, 10).reduce((s, x) => s + x, 0);
  return { pct: supply ? (top / supply) * 100 : 0, excludedPct: supply ? (excluded / supply) * 100 : 0 };
}

// ---- Lifetime "total fees" estimate (matches GMGN-style: priority fee + tips + bot/platform fees) ----
const RENT = new Set([2039280, 890880, 1461600, 2074080, 946560, 1197120]);
const ownerCache = new Map();
async function ownersOf(keys) {
  const need = [...new Set(keys)].filter(k => !ownerCache.has(k));
  for (let i = 0; i < need.length; i += 100) {
    const chunk = need.slice(i, i + 100);
    const r = await call('getMultipleAccounts', [chunk, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]);
    chunk.forEach((k, j) => ownerCache.set(k, r.value[j]?.owner || SYSTEM));
  }
}

// fees (lamports) paid by the trader in one tx: priority fee + SOL sent to third-party wallets (tips, bot fees)
async function txFees(tx, mint) {
  if (!tx?.meta) return 0;
  const m = tx.meta, nSig = tx.transaction.signatures.length;
  const keys = [...tx.transaction.message.accountKeys, ...(m.loadedAddresses?.writable || []), ...(m.loadedAddresses?.readonly || [])]
    .map(k => (typeof k === 'string' ? k : k.pubkey));
  const signer = keys[0];
  const isSwap = [...(m.preTokenBalances || []), ...(m.postTokenBalances || [])].some(b => b.mint === mint && b.owner === signer);
  if (!isSwap) return 0;
  let fees = Math.max(0, m.fee - 5000 * nSig);
  if (!cfg.feeIncludeTips) return fees;
  const cand = [];
  keys.forEach((k, i) => {
    if (i < nSig) return;
    const d = m.postBalances[i] - m.preBalances[i];
    if (d > 0 && d < 5e9 && !RENT.has(d) && m.preBalances[i] > 0) cand.push([k, d]);
  });
  if (cand.length) {
    await ownersOf(cand.map(c => c[0]));
    for (const [k, d] of cand) if (ownerCache.get(k) === SYSTEM) fees += d; // plain wallets = tips / platform fees
  }
  return fees;
}

const getTx = s => call('getTransaction', [s, { maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);

// Launch txs (oldest `headN`) are counted exactly (snipers pay the biggest fees);
// the rest is estimated from an evenly spread sample. Returns total SOL.
export async function lifetimeFees(mint, { headN = 400, sample = cfg.feeSampleTx, maxPages = 40 } = {}) {
  const sigs = []; let before;
  for (let p = 0; p < maxPages; p++) {
    const r = await call('getSignaturesForAddress', [mint, { limit: 1000, ...(before ? { before } : {}) }]);
    if (!r?.length) break;
    sigs.push(...r.filter(s => !s.err).map(s => s.signature));
    before = r[r.length - 1].signature;
    if (r.length < 1000) break;
  }
  const head = sigs.slice(-headN), rest = sigs.slice(0, Math.max(0, sigs.length - headN));
  const step = Math.max(1, Math.floor(rest.length / sample));
  const restSample = rest.filter((_, i) => i % step === 0).slice(0, sample);
  const sum = async list => (await mapLimit(list, 6, async s => txFees(await getTx(s), mint))).reduce((a, b) => a + (b || 0), 0);
  const headSol = (await sum(head)) / 1e9;
  const restAvg = restSample.length ? (await sum(restSample)) / 1e9 / restSample.length : 0;
  const totalSol = headSol + restAvg * rest.length;
  return { totalSol, txCount: sigs.length, headSol, restAvg, sampled: head.length + restSample.length, truncated: sigs.length >= maxPages * 1000 };
}

// creator of a pool = fee payer of the pool account's first transaction
const creatorCache = new Map();
export async function poolCreator(pool) {
  if (creatorCache.has(pool)) return creatorCache.get(pool);
  let before, oldest;
  for (let i = 0; i < 5; i++) {
    const r = await call('getSignaturesForAddress', [pool, { limit: 1000, ...(before ? { before } : {}) }]);
    if (!r?.length) break;
    oldest = r[r.length - 1].signature; before = oldest;
    if (r.length < 1000) break;
  }
  if (!oldest) return null;
  const tx = await call('getTransaction', [oldest, { maxSupportedTransactionVersion: 1 }]);
  const k = tx?.transaction?.message?.accountKeys?.[0];
  const c = typeof k === 'string' ? k : k?.pubkey || null;
  creatorCache.set(pool, c);
  return c;
}

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export async function walletSolUsdc(addr) {
  const [b, t] = await Promise.all([
    call('getBalance', [addr]),
    call('getTokenAccountsByOwner', [addr, { mint: USDC }, { encoding: 'jsonParsed' }]),
  ]);
  const usdc = (t?.value || []).reduce((a, x) => a + (x.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
  return { sol: (b?.value || 0) / 1e9, usdc };
}
