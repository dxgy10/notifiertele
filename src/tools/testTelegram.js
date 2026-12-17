import { cfg } from '../config.js';
import { sendTelegram } from '../notify.js';
if (!cfg.telegramToken || !cfg.telegramChat) { console.log('Isi TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID di .env dulu'); process.exit(1); }
cfg.dryRun = false;
await sendTelegram('✅ <b>Tes berhasil</b> — bot notifier LP terhubung.', null, { chat: cfg.telegramChat });
console.log('Terkirim. Cek Telegram Anda.');
