import { Wallet } from "ethers";
import { Trade as RestTrade } from "./polymarketApi.js";
import { Trade as WsTrade } from "./polymarketWs.js";
import { Config } from "./config.js";
import { retry, createLogger } from "./utils.js";
import type { Logger } from "pino";

// Common trade type that works with both REST and WebSocket trades
export type Trade = RestTrade | WsTrade;

export type CopyIntent = {
  trade: Trade;
  notionalUsd: number;
  maxSlippageBps: number;
};

export interface OrderExecutor {
  executeCopy(intent: CopyIntent): Promise<void>;
}

export class LoggingExecutor implements OrderExecutor {
  private readonly logger: Logger;
  private tradeCount = 0;

  constructor(copyNotionalUsd: number = 1.10) {
    this.logger = createLogger();
  }

  async executeCopy(intent: CopyIntent): Promise<void> {
    const { trade, maxSlippageBps, notionalUsd } = intent;
    const slippage = maxSlippageBps / 10_000;
    const limitPrice =
      trade.side === "buy" ? trade.price * (1 + slippage) : trade.price * (1 - slippage);
    
    // Calculate size from fixed notional amount
    let size = notionalUsd / limitPrice;
    size = Number(size.toFixed(2));
    
    const finalValue = size * limitPrice;
    const targetSize = trade.amount;
    const targetValue = targetSize * trade.price;
    
    this.tradeCount++;

    const sideEmoji = trade.side === "buy" ? "🟢" : "🔴";
    const sideLabel = trade.side.toUpperCase();
    
    this.logger.info({
      msg: `📋 ${sideEmoji} ${sideLabel} ORDER ${this.tradeCount}`,
      trade: {
        id: trade.id.slice(0, 8) + "...",
        side: sideLabel,
        price: `$${trade.price.toFixed(4)}`,
      },
      target: {
        size: `${targetSize.toFixed(2)} shares`,
        value: `$${targetValue.toFixed(2)}`,
      },
      ourOrder: {
        size: `${size.toFixed(2)} shares`,
        limitPrice: `$${limitPrice.toFixed(4)}`,
        value: `$${finalValue.toFixed(2)}`,
        notionalUsd: `$${notionalUsd.toFixed(2)}`,
      },
    });
  }
}

export class ClobExecutor implements OrderExecutor {
  private readonly wallet: Wallet;
  private readonly chainId: number;
  private readonly clobApi: string;
  private readonly walletAddress: string;
  private client: any;
  private readonly logger: Logger;

  constructor(private readonly config: Config, chainId = 137) {
    this.chainId = chainId;
    this.clobApi = config.clobApi;
    this.logger = createLogger(config.logLevel);
    const privateKey = config.privateKey.startsWith("0x")
      ? config.privateKey
      : `0x${config.privateKey}`;
    this.wallet = new Wallet(privateKey);
    this.walletAddress = config.publicAddress.toLowerCase();
    
    // Safety check: verify private key matches public address
    const walletAddressFromKey = this.wallet.address.toLowerCase();
    if (walletAddressFromKey !== this.walletAddress) {
      throw new Error(
        `Private key does not match public address. Expected ${this.walletAddress}, got ${walletAddressFromKey}`,
      );
    }
  }

  private async getClient() {
    if (this.client) {
      return this.client;
    }

    const clobModule = await import("@polymarket/clob-client");
    const ClobClient = clobModule.ClobClient;

    this.logger.info({
      msg: "🔑 Initializing CLOB client and creating API key",
      wallet: this.walletAddress.slice(0, 10) + "..." + this.walletAddress.slice(-8),
      proxyWallet: this.config.proxyWalletAddress.slice(0, 10) + "..." + this.config.proxyWalletAddress.slice(-8),
    });

    try {
      // Create L1 client with proxy wallet config
      const l1Client = new ClobClient(
        this.clobApi,
        this.chainId,
        this.wallet,
        undefined, // no API creds yet
        2, // signatureType: 2 = Gnosis Safe proxy wallet
        this.config.proxyWalletAddress, // funder address
      );
      
      // Create or derive API credentials (L2 authentication) with retry
      let apiCreds;
      try {
        apiCreds = await retry(
          async () => {
            this.logger.debug("Attempting to create/derive API key");
            return await l1Client.createOrDeriveApiKey();
          },
          { maxRetries: 3, baseDelayMs: 2000, maxDelayMs: 10000 },
        );
        this.logger.info({ msg: "✅ API key created successfully" });
      } catch (err) {
        this.logger.error({
          msg: "❌ Failed to create API key after retries",
          error: err instanceof Error ? err.message : String(err),
        });
        throw new Error(`Failed to create CLOB API key: ${err instanceof Error ? err.message : String(err)}`);
      }
      
      // Create L2 client with same proxy wallet config
      this.client = new ClobClient(
        this.clobApi,
        this.chainId,
        this.wallet, // Still need signer for order signing
        apiCreds, // API credentials for L2 authentication
        2, // signatureType: 2 = Gnosis Safe proxy wallet
        this.config.proxyWalletAddress, // funder address
      );

      return this.client;
    } catch (err) {
      this.logger.error({
        msg: "❌ CLOB client initialization failed",
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async executeCopy(intent: CopyIntent): Promise<void> {
    const { trade, maxSlippageBps, notionalUsd } = intent;
    const slippage = maxSlippageBps / 10_000;
    
    // Calculate limit price with slippage
    const limitPrice =
      trade.side === "buy" 
        ? trade.price * (1 + slippage) 
        : trade.price * (1 - slippage);
    
    // Calculate size from fixed notional amount
    let size = notionalUsd / limitPrice;
    
    // Round to 2 decimals
    size = Number(size.toFixed(2));
    
    const orderValue = limitPrice * size;
    const targetSize = trade.amount;
    const targetValue = targetSize * trade.price;

    const sideEmoji = trade.side === "buy" ? "🟢" : "🔴";
    const sideLabel = trade.side.toUpperCase();

    // Import Side enum
    const clobModule = await import("@polymarket/clob-client");
    const Side = clobModule.Side;

    // Get client with L2 authentication (API credentials)
    const client = await this.getClient();

    // Build UserOrder object for createAndPostOrder
    // For GTC orders, expiration must be 0
    // Note: ClobClient should automatically use proxy wallet if available
    const userOrder = {
      tokenID: trade.outcomeId,
      price: limitPrice,
      size: size,
      side: trade.side === "buy" ? Side.BUY : Side.SELL,
      expiration: 0,
    };

    try {
      await retry(
        async () => {
          const response = await client.createAndPostOrder(userOrder);
          
          // Check for errors in response
          if (response && typeof response === "object") {
            // Check for explicit error field with content
            if ("error" in response && response.error) {
              const errorMsg = typeof response.error === "string" 
                ? response.error 
                : JSON.stringify(response.error);
              throw new Error(`CLOB rejected order: ${errorMsg}`);
            }
            
            // Check for explicit failure
            if ("success" in response && response.success === false) {
              throw new Error(`CLOB order failed: ${JSON.stringify(response)}`);
            }
          }
          
          // Check for order ID to confirm success
          const orderId = response?.orderID || response?.order_id || response?.id;
          if (!orderId) {
            // No order ID means the order wasn't placed
            throw new Error(`CLOB returned no order ID: ${JSON.stringify(response)}`);
          }
          
          // Order was successfully placed (either "live" on orderbook or "matched" immediately)
          
          this.logger.info({
            msg: `✅ ${sideEmoji} ${sideLabel} ORDER PLACED`,
            trade: {
              id: trade.id.slice(0, 8) + "...",
              side: sideLabel,
              price: `$${trade.price.toFixed(4)}`,
            },
            target: {
              size: `${targetSize.toFixed(2)} shares`,
              value: `$${targetValue.toFixed(2)}`,
            },
            ourOrder: {
              size: `${size.toFixed(2)} shares`,
              limitPrice: `$${limitPrice.toFixed(4)}`,
              value: `$${orderValue.toFixed(2)}`,
              notionalUsd: `$${notionalUsd.toFixed(2)}`,
            },
            orderId: orderId || "pending",
          });
        },
        { maxRetries: 2 },
      );
    } catch (err) {
      // Re-throw to be caught by bot's error handler
      throw err;
    }
  }
}
