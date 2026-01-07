import { RealTimeDataClient, ConnectionStatus, Message } from "@polymarket/real-time-data-client";
import { createLogger } from "./utils.js";
import type { Logger } from "pino";

export type Trade = {
  id: string;
  marketId: string;
  outcomeId: string;
  side: "buy" | "sell";
  price: number;
  amount: number;
  timestamp: number;
  proxyWallet?: string;
};

export type WsTradePayload = {
  asset: string;
  conditionId: string;
  eventSlug: string;
  outcome: string;
  outcomeIndex: number;
  price: number;
  side: string;
  size: number;
  timestamp: number;
  transactionHash: string;
  proxyWallet: string;
  name?: string;
  pseudonym?: string;
  profileImage?: string;
  bio?: string;
};

export type TradeHandler = (trade: Trade) => void;
export type ErrorHandler = (error: Error) => void;
export type ConnectionHandler = () => void;

export interface PolymarketWsOptions {
  targetTrader: string;
  logLevel?: string;
  onTrade: TradeHandler;
  onError?: ErrorHandler;
  onConnect?: ConnectionHandler;
  onDisconnect?: ConnectionHandler;
}

function normalizeWsTrade(payload: WsTradePayload): Trade {
  return {
    id: payload.transactionHash || `${payload.conditionId}-${payload.timestamp}`,
    marketId: payload.conditionId || "",
    outcomeId: payload.asset || "",
    side: payload.side?.toUpperCase() === "SELL" ? "sell" : "buy",
    price: Number(payload.price) || 0,
    amount: Number(payload.size) || 0,
    timestamp: Number(payload.timestamp) < 1e12
      ? Number(payload.timestamp) * 1000
      : Number(payload.timestamp),
    proxyWallet: payload.proxyWallet?.toLowerCase(),
  };
}

export class PolymarketWs {
  private readonly logger: Logger;
  private readonly targetTrader: string;
  private client: RealTimeDataClient | null = null;
  private isConnected: boolean = false;
  private shouldReconnect: boolean = true;
  private reconnectAttempts: number = 0;
  private readonly maxReconnectAttempts: number = 10;
  private readonly baseReconnectDelayMs: number = 1000;
  private readonly maxReconnectDelayMs: number = 60000;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private connectResolve: (() => void) | null = null;

  private readonly onTrade: TradeHandler;
  private readonly onError?: ErrorHandler;
  private readonly onConnect?: ConnectionHandler;
  private readonly onDisconnect?: ConnectionHandler;

  constructor(options: PolymarketWsOptions) {
    this.logger = createLogger(options.logLevel);
    this.targetTrader = options.targetTrader.toLowerCase();
    this.onTrade = options.onTrade;
    this.onError = options.onError;
    this.onConnect = options.onConnect;
    this.onDisconnect = options.onDisconnect;
  }

  async connect(): Promise<void> {
    if (this.client) {
      this.logger.warn({ msg: "⚠️ WebSocket client already exists, disconnecting first" });
      await this.disconnect();
    }

    this.shouldReconnect = true;

    return new Promise((resolve, reject) => {
      try {
        this.connectResolve = resolve;

        this.client = new RealTimeDataClient({
          onMessage: (client: RealTimeDataClient, message: Message) => this.handleMessage(message),
          onConnect: (client: RealTimeDataClient) => this.handleConnect(client),
          onStatusChange: (status: ConnectionStatus) => this.handleStatusChange(status),
          autoReconnect: true,
        });

        this.logger.info({
          msg: "🔌 Connecting to Polymarket WebSocket...",
          targetTrader: this.targetTrader.slice(0, 10) + "..." + this.targetTrader.slice(-8),
        });

        this.client.connect();
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        this.logger.error({
          msg: "❌ Failed to create WebSocket client",
          error: error.message,
        });
        reject(error);
      }
    });
  }

  private handleConnect(client: RealTimeDataClient): void {
    this.isConnected = true;
    this.reconnectAttempts = 0;

    this.logger.info({
      msg: "✅ WebSocket connected, subscribing to trades...",
    });

    // Subscribe to all trades - we'll filter by target trader client-side
    client.subscribe({
      subscriptions: [
        {
          topic: "activity",
          type: "trades",
        },
      ],
    });

    this.logger.info({
      msg: "📡 Subscribed to activity/trades",
      filteringBy: this.targetTrader.slice(0, 10) + "..." + this.targetTrader.slice(-8),
    });

    this.onConnect?.();

    // Resolve the connect promise
    if (this.connectResolve) {
      this.connectResolve();
      this.connectResolve = null;
    }
  }

  private handleStatusChange(status: ConnectionStatus): void {
    this.logger.debug({
      msg: "📶 WebSocket status changed",
      status,
    });

    if (status === ConnectionStatus.DISCONNECTED) {
      this.handleDisconnect();
    } else if (status === ConnectionStatus.CONNECTED) {
      this.isConnected = true;
    } else if (status === ConnectionStatus.CONNECTING) {
      this.logger.info({ msg: "🔄 WebSocket reconnecting..." });
    }
  }

  private handleMessage(message: Message): void {
    if (message.topic !== "activity" || message.type !== "trades") {
      return;
    }

    const payload = message.payload as WsTradePayload;

    // Filter by target trader's proxy wallet
    const traderWallet = payload.proxyWallet?.toLowerCase();
    if (traderWallet !== this.targetTrader) {
      // Not from our target trader, ignore silently (too noisy for debug)
      return;
    }

    const trade = normalizeWsTrade(payload);

    this.logger.info({
      msg: "🎯 Trade detected from target trader!",
      trade: {
        id: trade.id.slice(0, 16) + "...",
        side: trade.side.toUpperCase(),
        price: `$${trade.price.toFixed(4)}`,
        amount: `${trade.amount.toFixed(2)} shares`,
        market: payload.eventSlug || trade.marketId.slice(0, 16),
      },
    });

    this.onTrade(trade);
  }

  private handleDisconnect(): void {
    const wasConnected = this.isConnected;
    this.isConnected = false;

    if (wasConnected) {
      this.logger.warn({ msg: "🔌 WebSocket disconnected" });
      this.onDisconnect?.();
    }

    if (this.shouldReconnect && !this.client) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect) {
      return;
    }

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.logger.error({
        msg: "❌ Max reconnection attempts reached, giving up",
        attempts: this.reconnectAttempts,
      });
      this.onError?.(new Error("Max reconnection attempts reached"));
      return;
    }

    const delay = Math.min(
      this.baseReconnectDelayMs * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelayMs
    );

    this.reconnectAttempts++;

    this.logger.info({
      msg: "🔄 Scheduling reconnection...",
      attempt: this.reconnectAttempts,
      delayMs: delay,
    });

    this.reconnectTimeout = setTimeout(async () => {
      try {
        await this.connect();
      } catch (err) {
        this.logger.error({
          msg: "❌ Reconnection failed",
          error: err instanceof Error ? err.message : String(err),
        });
        // Schedule another reconnect
        this.scheduleReconnect();
      }
    }, delay);
  }

  async disconnect(): Promise<void> {
    this.shouldReconnect = false;

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    if (this.client) {
      try {
        this.client.disconnect();
      } catch (err) {
        this.logger.warn({
          msg: "⚠️ Error during WebSocket disconnect",
          error: err instanceof Error ? err.message : String(err),
        });
      }
      this.client = null;
    }

    this.isConnected = false;
    this.logger.info({ msg: "🔌 WebSocket disconnected" });
  }

  isActive(): boolean {
    return this.isConnected;
  }
}
