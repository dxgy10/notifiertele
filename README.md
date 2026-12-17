# Notifier Tele · Volume Alert Bot

Bot Telegram untuk LP (liquidity provider) yang memantau token yang volumenya lagi kencang:

- 🟣 **Solana** (Jupiter + GMGN)
- 🟡 **BNB Chain**
- 🔵 **Base**, ⚪ **Ethereum**, 🟢 **Robinhood Chain**

Setiap alert berisi mcap, total fee, launchpad, likuiditas, umur, volume 5 menit, buy/sell, viewer GMGN, top10, mint/freeze, dev sold, tracked wallet + KOL (GMGN), tag **SUS** / **PVP**, dan tombol:
GMGN · Bubblemaps (gambar holder map) · Dev history · Pool Meteora · chart 1m/5m/15m · Open in Zenith.

## Perintah
| Perintah | Fungsi |
|---|---|
| `/scan <CA>` | Cek token dengan format volume alert |
| `/check <CA>` | Total TVL Meteora vs mcap (THIN/NORMAL/SOLID/THICK) |
| `/trending [sol\|bnb\|base\|eth\|rh]` | Top 10 token yang lolos filter 24 jam terakhir |
| `/status` | Status bot |
| Owner: `/track`, `/untrack`, `/tracked`, `/testvol [chain]`, `/log`, `/pauseall`, `/resumeall`, `/privatemode`, `/allowgroup [volume]`, `/removegroup` | |

## Pasang
1. Node.js 20+.
2. `npm ci`
3. Salin `.env.example` jadi `.env`, isi **TELEGRAM_BOT_TOKEN**, **TELEGRAM_CHAT_ID**, **SOLANA_RPC_URL** (Helius gratis), **GMGN_API_KEY**, dan opsional **JUPITER_API_KEY**.
4. `node src/index.js`

Tracked wallet disimpan di `data/tracked.json` (tidak ikut repo). Tambah lewat `/track <wallet> <nama>`.

> ⚠️ Jangan pernah commit file `.env` atau folder `data/`. Bot ini hanya butuh alamat publik, tidak pernah butuh private key / seed phrase.

Bukan saran finansial. DYOR NFA.
