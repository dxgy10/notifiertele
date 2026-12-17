// EVM chains for volume alerts and buttons: GMGN chain id, label, Zenith chain id, DexScreener / GeckoTerminal ids, native coin, RPC
export const EVM = {
  bsc: { gm: 'bsc', label: 'BNB', zenith: 56, dex: 'bsc', gecko: 'bsc', native: 'BNB', rpc: process.env.BSC_RPC_URL || 'https://bsc-dataseed.bnbchain.org' },
  base: { gm: 'base', label: 'BASE', zenith: 8453, dex: 'base', gecko: 'base', native: 'ETH', rpc: process.env.BASE_RPC_URL || 'https://mainnet.base.org' },
  eth: { gm: 'eth', label: 'ETH', zenith: 1, dex: 'ethereum', gecko: 'eth', native: 'ETH', rpc: process.env.ETH_RPC_URL || 'https://ethereum-rpc.publicnode.com' },
  robinhood: { gm: 'robinhood', label: 'RH', zenith: 4663, dex: 'robinhood', gecko: 'robinhood', native: 'ETH', rpc: process.env.ROBINHOOD_RPC_URL || '' },
};
// callback data: "bm:<addr>" (old: 0x = bsc, else sol) or "bm:<chain>:<addr>"
export function cbParse(data) {
  const p = String(data || '').split(':');
  if (p.length >= 3) return { kind: p[0], chain: p[1], addr: p[2] };
  return { kind: p[0], chain: /^0x/i.test(p[1] || '') ? 'bsc' : 'sol', addr: p[1] };
}
