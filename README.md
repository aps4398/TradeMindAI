# TradeMind AI — Complete AI Trading OS

**TradeMind AI** is a production-ready cryptocurrency paper trading terminal, quantitative strategy laboratory, historical backtesting engine, portfolio manager, and risk management platform powered by live Binance public market data, Firebase Authentication, Cloud Firestore, and the Gemini AI Market Analyst.

> **Simulation Notice:** All trading in TradeMind AI executes strictly in a **DEMO / PAPER TRADING** environment initialized with **$100,000.00 virtual USD** per authenticated user. No real-money transactions or live exchange orders are ever transmitted.

---

## Core Architecture

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, TradingView Lightweight Charts v5, Lucide React
- **Authentication:** Firebase Authentication (Email/Password registration & login + Google Sign-In)
- **Database & Security:** Cloud Firestore (named database) with strict per-user Security Rules (`firestore.rules`) isolating every user's independent `$100,000` demo ledger, holdings, orders, journal, strategies, backtests, alerts, notifications, immutable prediction logs (`allow delete: if false`), AI signals, strategy optimization experiments, Monte Carlo runs, and AI chat history. Optional PostgreSQL persistence (`db/schema.sql` + `server/quantStore.ts`) when `DATABASE_URL` is configured.
- **Python ML & Quant Engine:** Deterministic Python 3 pipeline (`python_ml/ml_engine.py` bridged via `server/mlBridge.ts`) supporting 8 models (`xgboost`, `lightgbm`, `random_forest`, `lstm`, `gru`, `statistical_baseline`, `technical_indicator`, `ensemble`) with strictly causal features and chronological train/val/test walk-forward splits, plus Technical Analysis (`shared/indicators.ts`), Sentiment & Fear/Greed (`server/sentimentService.ts`), Anomaly Scanner (`server/anomalyDetector.ts`), Strategy Optimizer (`server/optimizerEngine.ts`), Monte Carlo Simulator (`server/monteCarlo.ts`), and Fused AI Signal Engine (`server/signalEngine.ts`)
- **Backend:** Express + WebSocket (`ws`) server (`server.ts`) with Firebase ID token verification (`firebase-admin/auth`), server-authoritative order/risk validation (`server/orderValidator.ts`), duplicate-execution idempotency (`clientOrderId`), and `express-rate-limit`
- **Market Data:** Binance public REST & WebSocket streams (`data-api.binance.vision` / `api.binance.com`), Alternative.me Fear & Greed API, and CryptoCompare News API with clear feed-status labeling and zero fabricated predictions or headlines
- **AI Engine:** Server-side `@google/genai` SDK (`gemini-4-hydrogen`) grounded in live prices, technical indicators, ML forecasts, and portfolio telemetry

---

## Security & Trading Guardrails

- **Per-User Account Isolation:** Every Firestore path under `/users/{uid}/**` requires `request.auth.uid == userId` and passes strict schema + immutable-field checks. Prediction logs under `/users/{uid}/predictions/**` block deletion (`allow delete: if false`) and permit only a single `PENDING -> EVALUATED` settlement update.
- **Server-Side Token Verification:** All trading (`/api/orders/execute`), backtesting (`/api/backtest`), bot evaluation (`/api/bot/evaluate`), quant compute (`/api/quant/predict`, `/api/quant/optimize`, `/api/quant/montecarlo`, `/api/quant/signals`, `/api/quant/accuracy/evaluate`), and Gemini AI (`/api/ai/*`) routes enforce `Authorization: Bearer <firebase-id-token>`.
- **Duplicate Order Protection:** Orders carry a unique `clientOrderId` verified against a per-user server idempotency cache plus atomic Firestore transactions.
- **Zero Client Secrets:** `GEMINI_API_KEY` and `DATABASE_URL` stay strictly server-side (`process.env`), never exposed in client bundles.

---

## Environment Variables

Copy `.env.example` to `.env` for local runs (AI Studio injects secrets automatically in preview):

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
APP_URL="http://localhost:3000"
PORT=3000
FIREBASE_PROJECT_ID="gen-lang-client-0880323399"
# Optional PostgreSQL URL for quantitative telemetry tables (see db/schema.sql)
# DATABASE_URL="postgresql://user:password@127.0.0.1:5432/trademind"
```

---

## Local Development & Production Build

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

Verify TypeScript types and production bundle:

```bash
npm run lint
npm run build
NODE_ENV=production npm start
```

---

## Firebase Console Checklist

1. Open [Firebase Console](https://console.firebase.google.com/) for project `gen-lang-client-0880323399`.
2. Go to **Authentication > Sign-in method** and ensure **Email/Password** and **Google** providers are enabled.
3. Under **Authentication > Settings > Authorized domains**, add your deployed Google Cloud Run domain (e.g. `trademind-ai-xxxx.a.run.app`) alongside `localhost`.
4. Security rules live in `firestore.rules` and are validated via:
   ```bash
   npx eslint firestore.rules
   npx tsx firestore.rules.test.ts
   ```

---

## GitHub & Google Cloud Run Deployment

### 1. Push to GitHub

```bash
git init
git add .
git commit -m "Prepare TradeMind AI for Firebase & Cloud Run deployment"
git branch -M main
git remote add origin https://github.com/<your-org>/<your-repo>.git
git push -u origin main
```

### 2. Deploy to Google Cloud Run

Ensure the Google Cloud CLI (`gcloud`) is authenticated and your target project is selected:

```bash
gcloud config set project gen-lang-client-0880323399

# Store GEMINI_API_KEY in Secret Manager (recommended)
printf '%s' "YOUR_GEMINI_API_KEY" | gcloud secrets create GEMINI_API_KEY --data-file=-

# Build and deploy from source using Dockerfile
gcloud run deploy trademind-ai \
  --source . \
  --region us-central1 \
  --platform managed \
  --allow-unauthenticated \
  --port 8080 \
  --set-secrets GEMINI_API_KEY=GEMINI_API_KEY:latest \
  --set-env-vars NODE_ENV=production,FIREBASE_PROJECT_ID=gen-lang-client-0880323399
```

### 3. Post-Deploy Verification

- Check health endpoints: `GET https://<cloud-run-url>/healthz` and `GET https://<cloud-run-url>/api/health`
- Add `<cloud-run-url>` (hostname only) to Firebase Console **Authentication > Settings > Authorized domains**.
- Register two test accounts and verify each begins with an independent `$100,000.00` virtual ledger, executes simulated BTC/USDT buy/sell orders, persists across refresh/logout/login, and rejects unauthenticated `/api/orders/execute` requests (`HTTP 401`).
