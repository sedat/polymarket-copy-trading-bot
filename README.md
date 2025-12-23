# Polymarket Copy Trading Bot

A configurable copy trading bot for Polymarket that mirrors trades from a target trader's wallet. The bot polls the Polymarket API for new trades and automatically places equivalent orders with your account using a fixed USD notional amount.

## Features

- 🔄 **Automatic Trade Detection**: Polls Polymarket's gamma API for new trades from a target trader
- 💰 **Fixed Notional Copying**: Always invests a fixed USD amount per trade (e.g., $1.50 per trade)
- 🛡️ **Duplicate Prevention**: Tracks processed trades to avoid duplicate executions
- 📊 **State Persistence**: Remembers last seen trades across restarts
- ⚡ **Configurable Polling**: Adjustable polling interval (default: 10 seconds)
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
# Fixed USD amount to invest per trade (default: 1.50)
COPY_NOTIONAL_USD=1.50

# Polling interval in milliseconds (default: 10000 = 10 seconds)
POLL_INTERVAL_MS=3000

# Maximum slippage in basis points (default: 50 = 0.5%)
MAX_SLIPPAGE_BPS=50

# Enable dry run mode - set to false to place real orders (default: true)
DRY_RUN=true

# Maximum number of trades to execute (leave empty for unlimited)
MAX_TRADES=

# Log level: debug, info, warn, error (default: info)
LOG_LEVEL=info

# Minimum interval between API requests in ms (default: 200)
MIN_REQUEST_INTERVAL_MS=200

# Maximum retry attempts for failed requests (default: 3)
MAX_RETRIES=3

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

1. **Polling**: The bot polls Polymarket's gamma API every `POLL_INTERVAL_MS` milliseconds
2. **Filtering**: New trades are filtered by:
   - Timestamp (only trades newer than last seen)
   - Trade ID (prevents duplicate processing)
   - Price per share (skips trades < $0.35)
3. **Execution**: For each new trade:
   - Calculates order size based on `COPY_NOTIONAL_USD`
   - Applies slippage tolerance (`MAX_SLIPPAGE_BPS`)
   - Places order via Polymarket CLOB API
   - Updates state to track processed trades
4. **State Management**: Saves state after processing trades to `data/state.json`

## Architecture

- `src/config.ts` - Loads and validates environment configuration
- `src/state.ts` - Persists last seen trade ID/timestamp to disk
- `src/polymarketApi.ts` - Client for Polymarket gamma API (trade feed)
- `src/orderExecutor.ts` - Order execution logic (dry-run logger + CLOB executor)
- `src/bot.ts` - Main bot logic (polling, deduplication, trade execution)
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

⚠️ **API Limitations**:
- The Polymarket API doesn't support server-side timestamp filtering
- The bot fetches recent trades and filters client-side
- Rate limiting is enforced to avoid API throttling

## Troubleshooting

**Bot not detecting trades?**
- Check that `TARGET_TRADER` is correct and has recent trades
- Verify `POLL_INTERVAL_MS` is set appropriately (lower = faster detection)
- Check logs for API errors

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
