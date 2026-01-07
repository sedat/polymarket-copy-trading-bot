# Polymarket Copy Trading Bot

A configurable copy trading bot for Polymarket that mirrors trades from a target trader's wallet. The bot connects to Polymarket's WebSocket API for real-time trade detection and automatically places equivalent orders with your account using a fixed USD notional amount.

## Features

- 📡 **Real-Time WebSocket**: Connects to Polymarket's RTDS WebSocket for instant trade detection (default)
- 🔄 **REST Polling Fallback**: Optional REST API polling mode available
- 💰 **Fixed Notional Copying**: Always invests a fixed USD amount per trade (e.g., $1.50 per trade)
- 🛡️ **Duplicate Prevention**: Tracks processed trades to avoid duplicate executions
- 📊 **State Persistence**: Remembers last seen trades across restarts
- 🔁 **Auto-Reconnection**: WebSocket automatically reconnects on disconnection
- 🧪 **Dry Run Mode**: Test without placing real orders
- 🚫 **Price Filtering**: Automatically skips trades with price per share < $0.35
- 📈 **Metrics Tracking**: Logs trade execution statistics and success rates
- 🔐 **Proxy Wallet Support**: Uses Gnosis Safe proxy wallet for order execution

## Requirements

- Node.js 18+ 
- TypeScript 5.3+
- A Polymarket account with a funded wallet
- A Gnosis Safe proxy wallet address (for order execution)

## Installation

1. Clone the repository:
   ```bash
   git clone <your-repo-url>
   cd polymarket-copy-trading-bot
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Build the project:
   ```bash
   npm run build
   ```

## Configuration

Create a `.env` file in the project root with the following variables:

### Required Variables

```env
# Target trader address to copy (must be a valid Ethereum address)
TARGET_TRADER=0x...

# Your wallet private key (used for signing orders)
PRIVATE_KEY=0x...

# Your wallet public address (must match the private key)
PUBLIC_ADDRESS=0x...

# Gnosis Safe proxy wallet address (for order execution)
PROXY_WALLET_ADDRESS=0x...
```

### Optional Variables

```env
# Connection mode: true for WebSocket (default), false for REST polling
USE_WEBSOCKET=true

# Fixed USD amount to invest per trade (default: 1.50)
COPY_NOTIONAL_USD=1.50

# Maximum slippage in basis points (default: 50 = 0.5%)
MAX_SLIPPAGE_BPS=50

# Enable dry run mode - set to false to place real orders (default: true)
DRY_RUN=true

# Maximum number of trades to execute (leave empty for unlimited)
MAX_TRADES=

# Log level: debug, info, warn, error (default: info)
LOG_LEVEL=info

# === REST Polling Mode Settings (only used when USE_WEBSOCKET=false) ===

# Polling interval in milliseconds (default: 10000 = 10 seconds)
POLL_INTERVAL_MS=3000

# Minimum interval between API requests in ms (default: 200)
MIN_REQUEST_INTERVAL_MS=200

# Maximum retry attempts for failed requests (default: 3)
MAX_RETRIES=3

# === Other Settings ===

# State file path (default: ./data/state.json)
STATE_FILE=./data/state.json

# Polymarket API endpoints (usually don't need to change)
GAMMA_API=https://gamma-api.polymarket.com
CLOB_API=https://clob.polymarket.com
```

## Running

### Development Mode (with auto-reload)

```bash
npm run dev
```

### Production Mode

```bash
npm run build
npm start
```

### Stop the Bot

Press `Ctrl+C` to gracefully stop the bot. The bot will save its state before exiting.

## How It Works

### WebSocket Mode (Default)

1. **Connection**: The bot connects to Polymarket's RTDS (Real-Time Data Streaming) WebSocket
2. **Subscription**: Subscribes to the `activity/trades` topic to receive all trades in real-time
3. **Filtering**: Incoming trades are filtered by:
   - Proxy wallet address (only processes trades from target trader)
   - Trade ID (prevents duplicate processing)
   - Price per share (skips trades < $0.35)
4. **Execution**: For each matching trade:
   - Calculates order size based on `COPY_NOTIONAL_USD`
   - Applies slippage tolerance (`MAX_SLIPPAGE_BPS`)
   - Places order via Polymarket CLOB API
   - Updates state to track processed trades
5. **Reconnection**: Automatically reconnects on disconnection with exponential backoff

### REST Polling Mode (Fallback)

Set `USE_WEBSOCKET=false` to use REST polling instead:

1. **Polling**: The bot polls Polymarket's gamma API every `POLL_INTERVAL_MS` milliseconds
2. **Filtering**: New trades are filtered by:
   - Timestamp (only trades newer than last seen)
   - Trade ID (prevents duplicate processing)
   - Price per share (skips trades < $0.35)
3. **Execution**: Same as WebSocket mode
4. **State Management**: Saves state after processing trades to `data/state.json`

## Architecture

- `src/config.ts` - Loads and validates environment configuration
- `src/state.ts` - Persists last seen trade ID/timestamp to disk
- `src/polymarketWs.ts` - WebSocket client for Polymarket RTDS (real-time trades)
- `src/polymarketApi.ts` - REST client for Polymarket gamma API (polling fallback)
- `src/orderExecutor.ts` - Order execution logic (dry-run logger + CLOB executor)
- `src/bot.ts` - Main bot logic (WebSocket/polling modes, deduplication, trade execution)
- `src/utils.ts` - Utility functions (retry, rate limiting, logging)
- `src/index.ts` - Entry point and graceful shutdown handling

## Important Notes

⚠️ **Security Warning**:
- Never commit your `.env` file or private keys to version control
- Use a dedicated trading wallet, not your main wallet
- Start with `DRY_RUN=true` to test without real orders
- Verify all orders in dry-run mode before enabling live trading

⚠️ **Trading Risks**:
- This bot executes trades automatically - use at your own risk
- Always verify the target trader's strategy before copying
- Monitor the bot regularly, especially when first starting
- Set `MAX_TRADES` to limit exposure during testing

⚠️ **API Notes**:
- WebSocket mode receives all trades and filters client-side by wallet address
- REST polling mode fetches recent trades and filters by timestamp client-side
- Rate limiting is enforced in REST mode to avoid API throttling

## Troubleshooting

**Bot not detecting trades?**
- Check that `TARGET_TRADER` is the correct proxy wallet address (not EOA)
- In WebSocket mode, ensure the bot shows "WebSocket connected and listening"
- In REST mode, verify `POLL_INTERVAL_MS` is set appropriately
- Check logs for connection errors or API issues

**Orders failing?**
- Verify `PRIVATE_KEY` matches `PUBLIC_ADDRESS`
- Ensure `PROXY_WALLET_ADDRESS` is correct
- Check wallet has sufficient funds
- Review `MAX_SLIPPAGE_BPS` - may be too tight for volatile markets

**State file issues?**
- If state gets corrupted, delete `data/state.json` and restart
- The bot will start fresh from the most recent trades

## Disclaimer

This software is provided as-is for educational purposes. Trading cryptocurrencies and prediction markets involves substantial risk. Use at your own risk.
