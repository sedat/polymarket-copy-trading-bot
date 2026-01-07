import "dotenv/config";
import { loadConfig } from "./config.js";
import { PolymarketApi } from "./polymarketApi.js";
import { CopyBot } from "./bot.js";
import { ClobExecutor, LoggingExecutor } from "./orderExecutor.js";
import { createLogger } from "./utils.js";

const logger = createLogger();
let botInstance: CopyBot | null = null;

async function main() {
  const config = loadConfig();

  // Only create REST API client if not using WebSocket (for polling mode)
  const api = config.useWebSocket
    ? null
    : new PolymarketApi(
        config.gammaApi,
        config.targetTrader,
        config.logLevel,
        config.minRequestIntervalMs,
      );

  const executor = config.dryRun
    ? new LoggingExecutor(config.copyNotionalUsd)
    : new ClobExecutor(config);

  // Use MAX_TRADES from config (undefined = no limit)
  botInstance = new CopyBot(api, executor, config, config.maxTrades);
  
  // Register graceful shutdown handlers
  process.on("SIGINT", async () => {
    if (botInstance) {
      await botInstance.stop();
    }
    process.exit(0);
  });

  process.on("SIGTERM", async () => {
    if (botInstance) {
      await botInstance.stop();
    }
    process.exit(0);
  });

  await botInstance.start();
}

main().catch((err) => {
  logger.error({
    msg: "💥 Fatal error - Bot crashed",
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  if (botInstance) {
    botInstance.stop().finally(() => process.exit(1));
  } else {
    process.exit(1);
  }
});
