import { PolymarketApi, Trade } from "./polymarketApi.js";
import { PolymarketWs, Trade as WsTrade } from "./polymarketWs.js";
import { BotState, StateStore } from "./state.js";
import { Config } from "./config.js";
import { CopyIntent, OrderExecutor } from "./orderExecutor.js";
import { sleep, createLogger } from "./utils.js";
import type { Logger } from "pino";

export interface BotMetrics {
  tradesAttempted: number;
  tradesFailed: number;
  lastTickAt?: number;
  uptimeMs: number;
  startTime: number;
}

export class CopyBot {
  private readonly stateStore: StateStore;
  private state: BotState;
  private tradesExecuted: number = 0;
  private readonly maxTrades: number;
  private abortController: AbortController;
  private isRunning: boolean = false;
  private readonly logger: Logger;
  private metrics: BotMetrics;
  private tickCount: number = 0;
  private readonly metricsLogInterval: number = 20; // Log metrics every 20 ticks
  private wsClient: PolymarketWs | null = null;
  private metricsInterval: NodeJS.Timeout | null = null;

  constructor(
    private readonly api: PolymarketApi | null,
    private readonly executor: OrderExecutor,
    private readonly config: Config,
    maxTrades?: number,
  ) {
    this.stateStore = new StateStore(config.stateFile);
    this.state = this.stateStore.load();
    this.maxTrades = maxTrades ?? Infinity;
    this.abortController = new AbortController();
    this.logger = createLogger(config.logLevel);
    this.metrics = {
      tradesAttempted: 0,
      tradesFailed: 0,
      startTime: Date.now(),
      uptimeMs: 0,
    };
  }

  async start(): Promise<void> {
    this.isRunning = true;

    // Validate target trader address format
    if (!/^0x[a-fA-F0-9]{40}$/.test(this.config.targetTrader)) {
      throw new Error(`Invalid target trader address format: ${this.config.targetTrader}`);
    }

    const mode = this.config.dryRun ? "🧪 DRY RUN MODE" : "🚀 LIVE MODE";
    const connectionMode = this.config.useWebSocket ? "📡 WebSocket" : "🔄 REST Polling";

    this.logger.info({
      msg: `🤖 ${mode} - Copy Trading Bot Started`,
      config: {
        targetTrader: this.config.targetTrader.slice(0, 10) + "..." + this.config.targetTrader.slice(-8),
        logic: `Always invest $${this.config.copyNotionalUsd.toFixed(2)} per trade`,
        maxTrades: this.maxTrades === Infinity ? "unlimited" : this.maxTrades,
        connectionMode,
        ...(this.config.useWebSocket ? {} : { pollInterval: `${this.config.pollIntervalMs / 1000}s` }),
      },
    });

    if (this.config.useWebSocket) {
      await this.startWebSocket();
    } else {
      await this.startPolling();
    }
  }

  private async startWebSocket(): Promise<void> {
    // Start periodic metrics logging
    this.metricsInterval = setInterval(() => {
      this.metrics.uptimeMs = Date.now() - this.metrics.startTime;
      this.logMetrics();
    }, this.config.pollIntervalMs * this.metricsLogInterval);

    this.wsClient = new PolymarketWs({
      targetTrader: this.config.targetTrader,
      logLevel: this.config.logLevel,
      onTrade: (trade) => this.handleWsTrade(trade),
      onError: (error) => {
        this.logger.error({
          msg: "❌ WebSocket error",
          error: error.message,
        });
      },
      onConnect: () => {
        this.logger.info({ msg: "✅ WebSocket connected and listening for trades" });
      },
      onDisconnect: () => {
        this.logger.warn({ msg: "⚠️ WebSocket disconnected, will attempt to reconnect" });
      },
    });

    try {
      await this.wsClient.connect();

      // Keep the process alive while WebSocket is connected
      while (!this.abortController.signal.aborted && this.isRunning) {
        await sleep(1000);

        if (this.tradesExecuted >= this.maxTrades) {
          this.logger.info({
            msg: "🎯 Max trades limit reached",
            tradesExecuted: this.tradesExecuted,
            maxTrades: this.maxTrades,
          });
          await this.stop();
          process.exit(0);
        }
      }
    } catch (err) {
      this.logger.error({
        msg: "❌ WebSocket connection failed",
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private async handleWsTrade(trade: WsTrade): Promise<void> {
    // Check if already processed
    const processedIds = new Set(this.state.processedTradeIds ?? []);
    if (processedIds.has(trade.id)) {
      this.logger.debug({
        msg: "⏭️ Trade already processed, skipping",
        tradeId: trade.id.slice(0, 16) + "...",
      });
      return;
    }

    // Skip if price per share is less than $0.35
    if (trade.price < 0.35) {
      this.logger.info({
        msg: "⏭️ Skipping trade - price per share too low",
        trade: {
          id: trade.id.slice(0, 8) + "...",
          side: trade.side.toUpperCase(),
          price: `$${trade.price.toFixed(4)}`,
          size: `${trade.amount.toFixed(2)} shares`,
        },
        minPricePerShare: "$0.35",
      });
      this.markTradeProcessed(trade);
      return;
    }

    // Check max trades limit
    if (this.tradesExecuted >= this.maxTrades) {
      this.logger.info({
        msg: "⏭️ Max trades limit reached, ignoring trade",
        tradeId: trade.id.slice(0, 16) + "...",
      });
      return;
    }

    this.metrics.tradesAttempted++;

    try {
      await this.execute(trade);
      this.tradesExecuted++;
      this.markTradeProcessed(trade);
      this.stateStore.save(this.state);
    } catch (err) {
      this.metrics.tradesFailed++;
      const sideEmoji = trade.side === "buy" ? "🟢" : "🔴";
      this.logger.error({
        msg: `❌ ${sideEmoji} ${trade.side.toUpperCase()} ORDER FAILED`,
        trade: {
          id: trade.id.slice(0, 8) + "...",
          side: trade.side.toUpperCase(),
          price: `$${trade.price.toFixed(4)}`,
          size: `${trade.amount.toFixed(2)} shares`,
        },
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private markTradeProcessed(trade: Trade | WsTrade): void {
    if (!this.state.processedTradeIds) {
      this.state.processedTradeIds = [];
    }
    if (!this.state.processedTradeIds.includes(trade.id)) {
      this.state.processedTradeIds.push(trade.id);
      if (this.state.processedTradeIds.length > 100) {
        this.state.processedTradeIds = this.state.processedTradeIds.slice(-100);
      }
    }
    if (!this.state.lastSeenAt || trade.timestamp > this.state.lastSeenAt) {
      this.state.lastSeenAt = trade.timestamp;
    }
  }

  private async startPolling(): Promise<void> {
    if (!this.api) {
      throw new Error("REST API client is required for polling mode");
    }

    // Validate target trader exists and has trading history
    try {
      const initialTrades = await this.api.fetchRecentTrades();
      if (initialTrades.length === 0) {
        this.logger.warn({
          msg: "⚠️  Warning: Target trader has no recent trades",
          targetTrader: this.config.targetTrader.slice(0, 10) + "..." + this.config.targetTrader.slice(-8),
        });
      }
    } catch (err) {
      this.logger.error({
        msg: "❌ Failed to validate target trader",
        targetTrader: this.config.targetTrader.slice(0, 10) + "..." + this.config.targetTrader.slice(-8),
        error: err instanceof Error ? err.message : String(err),
      });
      throw new Error(`Failed to fetch trades for target trader: ${this.config.targetTrader}`);
    }

    while (!this.abortController.signal.aborted) {
      try {
        await this.tick();
        if (this.tradesExecuted >= this.maxTrades) {
          this.logger.info({
            msg: "🎯 Max trades limit reached",
            tradesExecuted: this.tradesExecuted,
            maxTrades: this.maxTrades,
          }, "Shutting down");
          await this.stop();
          process.exit(0);
        }
      } catch (err) {
        this.logger.error({
          msg: "❌ Tick failed",
          error: err instanceof Error ? err.message : String(err),
        });
      }
      if (this.abortController.signal.aborted) {
        break;
      }
      await sleep(this.config.pollIntervalMs);
    }
  }

  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }
    this.isRunning = false;
    this.abortController.abort();

    // Clean up WebSocket client
    if (this.wsClient) {
      await this.wsClient.disconnect();
      this.wsClient = null;
    }

    // Clean up metrics interval
    if (this.metricsInterval) {
      clearInterval(this.metricsInterval);
      this.metricsInterval = null;
    }

    this.stateStore.save(this.state);
    this.logger.info({
      msg: "🛑 Bot shutting down",
      tradesExecuted: this.tradesExecuted,
    });
  }

  private async tick() {
    if (!this.api) {
      throw new Error("REST API client is required for tick()");
    }

    this.tickCount++;
    this.metrics.lastTickAt = Date.now();
    this.metrics.uptimeMs = Date.now() - this.metrics.startTime;

    const trades = await this.api.fetchRecentTrades(this.state.lastSeenAt);
    const newTrades = this.filterNewTrades(trades);
    if (!newTrades.length) {
      // Log metrics periodically even when no new trades
      if (this.tickCount % this.metricsLogInterval === 0) {
        this.logMetrics();
      }
      return;
    }

    // Process all new trades and update state
    let stateUpdated = false;
    for (const trade of newTrades) {
      if (this.tradesExecuted >= this.maxTrades) {
        break;
      }
      
      // Skip if price per share is less than $0.35, these are usually 'what if' trades which will likely burn your money
      if (trade.price < 0.35) {
        this.logger.info({
          msg: "⏭️  Skipping trade - price per share too low",
          trade: {
            id: trade.id.slice(0, 8) + "...",
            side: trade.side.toUpperCase(),
            price: `$${trade.price.toFixed(4)}`,
            size: `${trade.amount.toFixed(2)} shares`,
          },
          minPricePerShare: "$0.35",
        });
        
        // Still mark as processed so we don't try again
        if (!this.state.processedTradeIds) {
          this.state.processedTradeIds = [];
        }
        if (!this.state.processedTradeIds.includes(trade.id)) {
          this.state.processedTradeIds.push(trade.id);
          if (this.state.processedTradeIds.length > 100) {
            this.state.processedTradeIds = this.state.processedTradeIds.slice(-100);
          }
        }
        
        // Update last seen timestamp
        if (!this.state.lastSeenAt || trade.timestamp > this.state.lastSeenAt) {
          this.state.lastSeenAt = trade.timestamp;
        }
        
        stateUpdated = true;
        continue;
      }
      
      this.metrics.tradesAttempted++;
      try {
        await this.execute(trade);
        this.tradesExecuted++;
        
        // Update processed trade IDs (keep last 100)
        if (!this.state.processedTradeIds) {
          this.state.processedTradeIds = [];
        }
        const wasAlreadyProcessed = this.state.processedTradeIds.includes(trade.id);
        if (!wasAlreadyProcessed) {
          this.state.processedTradeIds.push(trade.id);
          if (this.state.processedTradeIds.length > 100) {
            this.state.processedTradeIds = this.state.processedTradeIds.slice(-100);
          }
        } else {
          this.logger.warn({
            msg: "⚠️  WARNING: Attempted to process trade that was already in processedTradeIds",
            tradeId: trade.id.slice(0, 16) + "...",
            timestamp: new Date(trade.timestamp).toISOString(),
          });
        }
        
        // Update last seen timestamp
        if (!this.state.lastSeenAt || trade.timestamp > this.state.lastSeenAt) {
          this.state.lastSeenAt = trade.timestamp;
        }
        
        this.logger.debug({
          msg: "💾 Marking trade as processed",
          tradeId: trade.id.slice(0, 16) + "...",
          tradeTimestamp: new Date(trade.timestamp).toISOString(),
          newLastSeenAt: new Date(this.state.lastSeenAt).toISOString(),
          processedIdsCount: this.state.processedTradeIds.length,
        });
        
        stateUpdated = true;
        // Trade execution confirmation is already logged by executor
      } catch (err) {
        this.metrics.tradesFailed++;
        const sideEmoji = trade.side === "buy" ? "🟢" : "🔴";
        this.logger.error({
          msg: `❌ ${sideEmoji} ${trade.side.toUpperCase()} ORDER FAILED`,
          trade: {
            id: trade.id.slice(0, 8) + "...",
            side: trade.side.toUpperCase(),
            price: `$${trade.price.toFixed(4)}`,
            size: `${trade.amount.toFixed(2)} shares`,
          },
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    
    // Save state once after processing all trades (more efficient)
    if (stateUpdated) {
      this.stateStore.save(this.state);
    }

    // Log metrics periodically
    if (this.tickCount % this.metricsLogInterval === 0) {
      this.logMetrics();
    }
  }

  private logMetrics() {
    const successRate = this.metrics.tradesAttempted > 0 
      ? ((this.metrics.tradesAttempted - this.metrics.tradesFailed) / this.metrics.tradesAttempted * 100).toFixed(1)
      : "0.0";
    const uptimeMinutes = Math.floor(this.metrics.uptimeMs / 1000 / 60);
    const uptimeHours = Math.floor(uptimeMinutes / 60);
    const uptimeDisplay = uptimeHours > 0 
      ? `${uptimeHours}h ${uptimeMinutes % 60}m`
      : `${uptimeMinutes}m`;
    
    this.logger.info({
      msg: "📊 Bot Metrics",
      trades: {
        executed: this.tradesExecuted,
        attempted: this.metrics.tradesAttempted,
        failed: this.metrics.tradesFailed,
        successRate: `${successRate}%`,
      },
      uptime: uptimeDisplay,
    });
  }

  getMetrics(): BotMetrics {
    return {
      ...this.metrics,
      uptimeMs: Date.now() - this.metrics.startTime,
    };
  }

  private filterNewTrades(trades: Trade[]): Trade[] {
    const seenAt = this.state.lastSeenAt ?? 0;
    const processedIds = new Set(this.state.processedTradeIds ?? []);
    const MAX_TRACKED_IDS = 100;
    
    this.logger.debug({
      msg: "🔍 Filtering trades for duplicates",
      totalTrades: trades.length,
      lastSeenAt: seenAt ? new Date(seenAt).toISOString() : "never",
      processedIdsCount: processedIds.size,
      sampleProcessedIds: Array.from(processedIds).slice(0, 3).map(id => id.slice(0, 16) + "..."),
    });
    
    const filtered = trades
      .filter((t) => {
        // Filter by timestamp
        if (t.timestamp < seenAt) {
          this.logger.debug({
            msg: "⏭️  Excluding trade (too old)",
            tradeId: t.id.slice(0, 16) + "...",
            tradeTimestamp: new Date(t.timestamp).toISOString(),
            lastSeenAt: new Date(seenAt).toISOString(),
          });
          return false;
        }
        // Filter by ID if timestamp matches
        if (t.timestamp === seenAt && processedIds.has(t.id)) {
          this.logger.debug({
            msg: "⏭️  Excluding trade (already processed - same timestamp)",
            tradeId: t.id.slice(0, 16) + "...",
            timestamp: new Date(t.timestamp).toISOString(),
          });
          return false;
        }
        // Include if timestamp is newer or ID not seen
        const isNewer = t.timestamp > seenAt;
        const isNewId = !processedIds.has(t.id);
        const shouldInclude = isNewer || isNewId;
        
        if (!shouldInclude) {
          this.logger.debug({
            msg: "⏭️  Excluding trade (already processed)",
            tradeId: t.id.slice(0, 16) + "...",
            tradeTimestamp: new Date(t.timestamp).toISOString(),
            lastSeenAt: new Date(seenAt).toISOString(),
            isNewer,
            isNewId,
          });
        }
        
        return shouldInclude;
      })
      .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    
    // Only log at INFO level when there are new trades, otherwise use DEBUG
    if (filtered.length > 0) {
      this.logger.info({
        msg: "✅ Deduplication complete - NEW TRADES FOUND",
        beforeFilter: trades.length,
        afterFilter: filtered.length,
        excluded: trades.length - filtered.length,
        newTradeIds: filtered.map(t => t.id.slice(0, 16) + "...").slice(0, 5),
      });
    } else {
      this.logger.debug({
        msg: "✅ Deduplication complete - no new trades",
        beforeFilter: trades.length,
        afterFilter: filtered.length,
        excluded: trades.length - filtered.length,
      });
    }
    
    return filtered;
  }

  private async execute(trade: Trade | WsTrade) {
    const intent: CopyIntent = {
      trade,
      notionalUsd: this.config.copyNotionalUsd,
      maxSlippageBps: this.config.maxSlippageBps,
    };
    await this.executor.executeCopy(intent);
  }
}
