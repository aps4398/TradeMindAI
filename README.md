# TradeMind AI — Complete AI Trading OS

**TradeMind AI** is an institutional-grade cryptocurrency paper trading terminal, quantitative strategy laboratory, historical backtesting engine, portfolio manager, and risk management platform powered by live Binance public market data, SQLite persistence, and the Gemini AI Market Analyst.

> **Simulation Notice:** All trading in TradeMind AI executes strictly in a **DEMO / PAPER TRADING** environment initialized with **$100,000.00 virtual USD**. No real-money transactions or live exchange orders are ever transmitted.

---

## Core Architecture

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, TradingView Lightweight Charts v5, Lucide React
- **Backend:** Express + WebSocket (`ws`) server (`server.ts`)
- **Database:** SQLite (`better-sqlite3` with WAL mode and parameterized queries, PostgreSQL-ready relational schema)
- **Market Data:** Binance public REST & WebSocket streams (`data-api.binance.vision` / `api.binance.com`) with automatic deterministic fallback clearly tagged `BINANCE_LIVE` vs `SIMULATED`
- **AI Engine:** Server-side `@google/genai` SDK (`gemini-4-hydrogen`) grounded in real-time prices, technical indicators, and portfolio telemetry

---

## Modules

1. **Overview Dashboard:** 10 core metrics ($100,000 initial capital, cash, total equity, unrealized/realized/today's P&L, return %, win rate, active positions, max drawdown), equity curve, asset allocation donut, risk exposure indicator, AI market summary, top trading opportunities, and recent trades.
2. **Live Markets:** 9 supported crypto pairs (`BTC/USDT`, `ETH/USDT`, `SOL/USDT`, `BNB/USDT`, `XRP/USDT`, `DOGE/USDT`, `ADA/USDT`, `LINK/USDT`, `AVAX/USDT`), interactive candlestick charts (`1m` to `1w`), Volume, EMA `20/50/200`, Bollinger Bands, VWAP, RSI(14), MACD(12,26,9), support/resistance detection, and price alerts.
3. **AI Market Analyst (Gemini):** 10-point structured market report + conversational analyst chat with portfolio-aware Q&A. Never fabricates prices or guarantees outcomes.
4. **Trading Terminal:** Live candlestick chart, real-time order book depth, market & limit order execution, position sizing shortcuts, optional Stop-Loss / Take-Profit brackets, fee & slippage preview, two-step confirmation, open limit order cancellation, and instant position closing.
5. **Strategy Lab & Paper Bot:** 8 built-in deterministic strategies + custom strategy builder + AI strategy validation + automated paper trading bot engine with Start/Pause/Stop controls and signal audit logs.
6. **Backtesting Engine:** Zero-look-ahead historical simulation (next-bar open execution, conservative SL-before-TP intrabar resolution, fees & slippage), Sharpe ratio, profit factor, max drawdown, equity curve, and saved run history.
7. **Portfolio Management:** Average-cost accounting, open holdings valuation, cost basis, allocation breakdown, and complete order execution log.
8. **Risk Management:** Server-enforced rules (Max Risk/Trade 1%, Max Daily Loss 3%, Max Drawdown 10%, Max Position Exposure 20%, Max Simultaneous Positions 5), automatic trading halt on limit breach, and interactive Position Size & Risk/Reward calculator.
9. **Trade Journal:** Filterable, sortable execution ledger with CSV export.
10. **Settings:** Configurable fee & slippage rates, Dark/Light theme, trader profile, and confirmed `$100,000` Demo Account Reset.

---

## Financial Accounting Formulas

- **Account Equity** = `Available Cash + Current Market Value of Holdings`
- **Unrealized P&L** = `Current Holding Value - Cost Basis of Open Holdings`
- **Realized P&L** = `Gross Proceeds - Allocated Average Cost Basis - Exit Fees`
- **Net Return (%)** = `((Current Equity - Initial Equity) / Initial Equity) × 100`

---

## Environment Variables

Copy `.env.example` to `.env` for local runs (AI Studio injects secrets automatically in preview):

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
APP_URL="http://localhost:3000"
PORT=3000
DATABASE_PATH="./data/trademind.db"
```

Never expose `GEMINI_API_KEY` in client-side code (`VITE_*`). All Gemini SDK calls execute exclusively on the Express backend.

---

## Setup & Running Locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### Production Build & Start

```bash
npm run build
NODE_ENV=production npm start
```
