import { retry, createLogger, fetchWithRateLimit } from "./utils.js";
import type { Logger } from "pino";

export type Trade = {
  id: string;
  marketId: string;
  outcomeId: string;
  side: "buy" | "sell";
  price: number;
  amount: number;
  timestamp: number;
};

export type TradeResponse = {
  trades: Trade[];
};

function normalizeTrade(raw: any): Trade {
  // API returns timestamp in seconds, convert to milliseconds for consistency
  const rawTimestamp = raw.timestamp ?? raw.created_at ?? Date.now() / 1000;
  const timestamp = Number(rawTimestamp) < 1e12 ? Number(rawTimestamp) * 1000 : Number(rawTimestamp);
  
  return {
    id: String(raw.transactionHash ?? raw.id ?? raw.trade_id ?? raw._id ?? Date.now()),
    marketId: raw.conditionId ?? raw.marketId ?? raw.market_id ?? raw.market ?? "",
    outcomeId: raw.asset ?? raw.outcomeId ?? raw.outcome_id ?? raw.token_id ?? raw.tokenId ?? "",
    side: (raw.side || "BUY").toUpperCase() === "SELL" ? "sell" : "buy",
    price: Number(raw.price ?? raw.avg_price ?? raw.execution_price ?? 0),
    amount: Number(raw.size ?? raw.amount ?? raw.quantity ?? 0),
    timestamp,
  };
}

export class PolymarketApi {
  private readonly logger: Logger;
  private readonly minRequestIntervalMs: number;

  constructor(
    private readonly gammaApi: string,
    private readonly trader: string,
    logLevel?: string,
    minRequestIntervalMs: number = 200,
  ) {
    this.logger = createLogger(logLevel);
    this.minRequestIntervalMs = minRequestIntervalMs;
  }

  async fetchRecentTrades(since?: number): Promise<Trade[]> {
    return retry(
      async () => {
        const url = new URL(`${this.gammaApi.replace(/\/$/, "")}/trades`);
        url.searchParams.set("user", this.trader);
        url.searchParams.set("limit", "50");
        url.searchParams.set("offset", "0");
        if (since) {
          // Note: Data API doesn't have start_time param, but we filter by timestamp after fetch
          // We could use offset to paginate, but for now we'll fetch and filter
        }

        this.logger.debug({
          msg: "🔍 Fetching trades from Polymarket",
          url: url.toString(),
          since: since ? new Date(since).toISOString() : undefined,
        });

        const res = await fetchWithRateLimit(url, undefined, this.minRequestIntervalMs);
        if (!res.ok) {
          throw new Error(`Data API trades request failed: ${res.status} ${res.statusText}`);
        }

        const body = (await res.json()) as any[];
        // Data API returns array directly, not wrapped in trades property
        const trades = Array.isArray(body) ? body : [];
        this.logger.debug({
          msg: "📥 Received raw trades from API",
          rawCount: trades.length,
          sampleRawTrade: trades[0] ? {
            id: trades[0].transactionHash || trades[0].id,
            timestamp: trades[0].timestamp || trades[0].created_at,
            price: trades[0].price,
            amount: trades[0].size || trades[0].amount,
          } : undefined,
        });

        const normalized = trades.map(normalizeTrade).filter((t: Trade) => t.price > 0 && t.amount > 0);
        
        this.logger.debug({
          msg: "✅ Normalized trades",
          normalizedCount: normalized.length,
          sampleTrade: normalized[0] ? {
            id: normalized[0].id.slice(0, 16) + "...",
            side: normalized[0].side,
            price: normalized[0].price,
            amount: normalized[0].amount,
            timestamp: new Date(normalized[0].timestamp).toISOString(),
          } : undefined,
        });
        
        // Filter by timestamp if since is provided
        let filtered = normalized;
        if (since) {
          filtered = normalized.filter((t: Trade) => t.timestamp >= since);
          this.logger.debug({
            msg: "🔎 Filtered trades by timestamp",
            beforeFilter: normalized.length,
            afterFilter: filtered.length,
            sinceTimestamp: new Date(since).toISOString(),
          });
        }
        
        return filtered;
      },
      { maxRetries: 3 },
    );
  }
}
