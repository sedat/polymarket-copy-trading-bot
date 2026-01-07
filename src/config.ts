import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type Config = {
  targetTrader: string;
  copyNotionalUsd: number;
  privateKey: string;
  publicAddress: string;
  pollIntervalMs: number;
  maxSlippageBps: number;
  dryRun: boolean;
  stateFile: string;
  gammaApi: string;
  clobApi: string;
  proxyWalletAddress: string;
  logLevel: string;
  maxRetries: number;
  minRequestIntervalMs: number;
  maxTrades?: number;
  useWebSocket: boolean;
};

const requiredEnv = ["TARGET_TRADER", "PRIVATE_KEY", "PUBLIC_ADDRESS", "PROXY_WALLET_ADDRESS"] as const;

function requireEnv(key: (typeof requiredEnv)[number]): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required env ${key}`);
  }
  return value;
}

function ensureStateDir(path: string) {
  const dir = dirname(path);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

export function loadConfig(): Config {
  const targetTrader = requireEnv("TARGET_TRADER").toLowerCase();
  const privateKey = requireEnv("PRIVATE_KEY");
  const publicAddress = requireEnv("PUBLIC_ADDRESS").toLowerCase();
  const proxyWalletAddress = requireEnv("PROXY_WALLET_ADDRESS").toLowerCase();

  const copyNotionalUsd = parseFloat(process.env.COPY_NOTIONAL_USD || "1.50");
  if (Number.isNaN(copyNotionalUsd) || copyNotionalUsd <= 0) {
    throw new Error("COPY_NOTIONAL_USD must be a positive number");
  }

  const pollIntervalMs = Number(process.env.POLL_INTERVAL_MS || 10000);
  if (Number.isNaN(pollIntervalMs) || pollIntervalMs <= 0) {
    throw new Error("POLL_INTERVAL_MS must be a positive number");
  }
  const maxSlippageBps = Number(process.env.MAX_SLIPPAGE_BPS || 50);
  const dryRun = (process.env.DRY_RUN || "true").toLowerCase() === "true";
  const stateFile = resolve(process.env.STATE_FILE || "./data/state.json");
  const gammaApi = process.env.GAMMA_API || "https://gamma-api.polymarket.com";
  const clobApi = process.env.CLOB_API || "https://clob.polymarket.com";
  const logLevel = process.env.LOG_LEVEL || "info";
  const maxRetries = Number(process.env.MAX_RETRIES || 3);
  const minRequestIntervalMs = Number(process.env.MIN_REQUEST_INTERVAL_MS || 200);
  const useWebSocket = (process.env.USE_WEBSOCKET || "true").toLowerCase() === "true";

  // Parse MAX_TRADES: if undefined/empty/invalid, no limit (undefined)
  let maxTrades: number | undefined;
  const maxTradesEnv = process.env.MAX_TRADES;
  if (maxTradesEnv !== undefined && maxTradesEnv !== "") {
    const parsed = Number(maxTradesEnv);
    if (!Number.isNaN(parsed) && parsed > 0 && Number.isInteger(parsed)) {
      maxTrades = parsed;
    }
    // If invalid, leave as undefined (no limit)
  }

  ensureStateDir(stateFile);

  return {
    targetTrader,
    copyNotionalUsd,
    privateKey,
    publicAddress,
    pollIntervalMs,
    maxSlippageBps,
    dryRun,
    stateFile,
    gammaApi,
    clobApi,
    proxyWalletAddress,
    logLevel,
    maxRetries,
    minRequestIntervalMs,
    maxTrades,
    useWebSocket,
  };
}
