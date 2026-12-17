// fetch helpers with per-host rate limiting and retry
const sleep = ms => new Promise(r => setTimeout(r, ms));
export { sleep };

class Limiter {
  constructor(perMinute) { this.gap = 60000 / perMinute; this.next = 0; }
  async wait() {
    const now = Date.now();
    const at = Math.max(now, this.next);
    this.next = at + this.gap;
    if (at > now) await sleep(at - now);
  }
}

const limiters = {
  'api.geckoterminal.com': new Limiter(25),
  'api.dexscreener.com': new Limiter(240),
  'api.jup.ag': new Limiter(50),
  'lite-api.jup.ag': new Limiter(50),
  'dlmm.datapi.meteora.ag': new Limiter(200),
  'openapi.gmgn.ai': new Limiter(40), // shared by SOL, BNB, Base, ETH, Robinhood bots: stay under GMGN's limit
  rpc: new Limiter(480),
};

export function limiterFor(url) {
  const h = new URL(url).hostname;
  return limiters[h] || limiters.rpc;
}

// hosts that ban by IP on bursts (GMGN): after a 429 stop calling them for a while instead of retrying into the ban
const COOL_HOSTS = new Set(['openapi.gmgn.ai']);
const cool = new Map(); // host -> { until, ms }
export const coolingDown = url => (cool.get(new URL(url).hostname)?.until || 0) > Date.now();

export async function getJSON(url, { headers = {}, tries = 4 } = {}) {
  let wait = 1500;
  const host = new URL(url).hostname;
  for (let i = 0; i < tries; i++) {
    if (coolingDown(url)) throw new Error('rate limited (jeda): ' + url.split('?')[0]);
    await limiterFor(url).wait();
    try {
      const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 lp-notifier', ...headers }, signal: AbortSignal.timeout(20000) });
      if (res.ok) { if (COOL_HOSTS.has(host)) cool.delete(host); return await res.json(); }
      if (res.status === 429 && COOL_HOSTS.has(host)) {
        const ms = Math.min(5 * 60e3, (cool.get(host)?.ms || 30e3) * 2);
        cool.set(host, { until: Date.now() + ms, ms });
        throw new Error(`rate limited, jeda ${Math.round(ms / 1000)}s: ` + url.split('?')[0]);
      }
      if (res.status === 429 || res.status >= 500) { await sleep(wait); wait *= 2; continue; }
      throw new Error(`${res.status} ${url.split('?')[0]}`);
    } catch (e) {
      if (i === tries - 1 || /rate limited/.test(e.message)) throw e;
      await sleep(wait); wait *= 2;
    }
  }
  throw new Error('rate limited: ' + url.split('?')[0]);
}

let rpcId = 0;
export async function rpc(url, method, params, tries = 4) {
  let wait = 1000;
  for (let i = 0; i < tries; i++) {
    await limiters.rpc.wait();
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.status === 429 || res.status >= 500) { await sleep(wait); wait *= 2; continue; }
      const j = await res.json();
      if (j.error) {
        if (/rate|limit|busy/i.test(j.error.message || '')) { await sleep(wait); wait *= 2; continue; }
        throw new Error(`rpc ${method}: ${j.error.message}`);
      }
      return j.result;
    } catch (e) {
      if (i === tries - 1) throw e;
      await sleep(wait); wait *= 2;
    }
  }
  throw new Error(`rpc ${method}: rate limited`);
}

export async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = undefined; } }
  }));
  return out;
}
