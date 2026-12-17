import { cfg } from './config.js';
import { runVolumeBot } from './volumeBot.js';
import { log } from './notify.js';
import { runTelegramPoll } from './telegramPoll.js';
import { runBscVolumeBot } from './bscVolumeBot.js';
import { runTrending } from './trending.js';
import { runEvmVolumeBot } from './evmVolumeBot.js';

// Volume alert bots: Solana, BNB, Base / Ethereum / Robinhood Chain, plus Telegram commands and the /trending schedule.
log('main', `mulai · DRY_RUN=${cfg.dryRun} · RPC=${new URL(cfg.rpcUrl).host}`);
const jobs = [runTelegramPoll()];
if (cfg.vol.enabled) jobs.push(runVolumeBot());
if (process.env.BSC_ENABLED !== 'false') jobs.push(runBscVolumeBot());
if (process.env.EVM_ENABLED !== 'false') jobs.push(runEvmVolumeBot());
if (process.env.TRENDING_ENABLED !== 'false') jobs.push(runTrending());
await Promise.all(jobs);
