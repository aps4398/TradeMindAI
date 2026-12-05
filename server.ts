import 'dotenv/config';
import express from 'express';
import rateLimit from 'express-rate-limit';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { analyzeTechnicalStructure, computeIndicatorSummary } from './shared/indicators.ts';
import { getInstrumentCapability, listCapabilitiesForMode } from './shared/instrumentRegistry.ts';
import {
  PREDICTION_HORIZONS,
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type BrokerConnectionEnvironment,
  type BrokerProviderId,
  type MLModelId,
  type OrderIntent,
  type OrderType,
  type PositionSide,
  type PredictionHorizon,
  type PricePredictionRecord,
  type RiskSettings,
  type StrategyConfig,
  type StrategyType,
  type Timeframe,
  type TradingPair,
} from './shared/types.ts';
import {
  getFirebaseProjectId,
  requireFirebaseAuth,
  type AuthenticatedRequest,
} from './server/authMiddleware.ts';
import { marketData } from './server/marketData.ts';
import {
  validateAndComputeOrder,
  type ServerOrderPayload,
} from './server/orderValidator.ts';
import {
  evaluateStrategySignal,
  findBuiltinStrategy,
  scanTopOpportunities,
} from './server/strategyEngine.ts';
import { runHistoricalBacktest } from './server/backtester.ts';
import {
  analyzePortfolioRiskWithAI,
  compareAssetsWithAI,
  explainPredictionWithAI,
  generateDashboardMarketBrief,
  generateStructuredAnalysis,
  reviewStrategyWithAI,
  runAnalystChat,
  type PortfolioAIContext,
} from './server/aiAnalyst.ts';
import { quantStore } from './server/quantStore.ts';
import {
  computePredictionAccuracyMetrics,
  evaluateSinglePredictionOutcome,
  generatePricePrediction,
  getModelRegistry,
} from './server/mlBridge.ts';
import { getMarketSentimentSnapshot } from './server/sentimentService.ts';
import { scanMarketAnomalies } from './server/anomalyDetector.ts';
import { runStrategyOptimization } from './server/optimizerEngine.ts';
import { runMonteCarloSimulation } from './server/monteCarlo.ts';
import { generateAISignalForPair, generateSignalMatrix } from './server/signalEngine.ts';
import { isVaultKeyConfiguredViaEnv, listUserConnections } from './server/credentialVault.ts';
import {
  addAndVerifyBrokerConnection,
  cancelRealBrokerOrder,
  executeRealBrokerOrder,
  getRealAccountSnapshotForUser,
  revokeBrokerConnection,
  rotateBrokerCredentials,
  testBrokerConnectionHealth,
  toggleLiveRealTrading,
  validateRealTradePrecheck,
} from './server/realTradingService.ts';

const PORT = Number(process.env.PORT || 3000);

const VALID_ORDER_TYPES: readonly OrderType[] = [
  'MARKET',
  'LIMIT',
  'STOP_MARKET',
  'STOP_LIMIT',
  'TAKE_PROFIT',
  'OCO',
];

const VALID_PROVIDERS: readonly BrokerProviderId[] = [
  'BINANCE_SPOT',
  'COINBASE_ADVANCED',
  'ALPACA_CRYPTO',
];

const VALID_INTENTS: readonly OrderIntent[] = [
  'OPEN_LONG',
  'ADD_LONG',
  'REDUCE_LONG',
  'CLOSE_LONG',
  'OPEN_SHORT',
  'ADD_SHORT',
  'REDUCE_SHORT',
  'CLOSE_SHORT',
];

function isValidIntent(val: unknown): val is OrderIntent {
  return typeof val === 'string' && (VALID_INTENTS as readonly string[]).includes(val);
}

function isValidPositionSide(val: unknown): val is PositionSide {
  return val === 'LONG' || val === 'SHORT';
}

function isValidPair(val: unknown): val is TradingPair {
  return typeof val === 'string' && (SUPPORTED_PAIRS as readonly string[]).includes(val);
}

function isValidTimeframe(val: unknown): val is Timeframe {
  return typeof val === 'string' && (TIMEFRAMES as readonly string[]).includes(val);
}

function isValidHorizon(val: unknown): val is PredictionHorizon {
  return typeof val === 'string' && (PREDICTION_HORIZONS as readonly string[]).includes(val);
}

const VALID_ML_MODELS: readonly MLModelId[] = [
  'xgboost',
  'lightgbm',
  'random_forest',
  'lstm',
  'gru',
  'statistical_baseline',
  'technical_indicator',
  'ensemble',
];

function isValidModelId(val: unknown): val is MLModelId {
  return typeof val === 'string' && (VALID_ML_MODELS as readonly string[]).includes(val);
}

async function startServer() {
  await quantStore.init();
  await marketData.start();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Hardened HTTP response headers (iframe-compatible for AI Studio preview & Cloud Run)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Rate limiters
  const apiGeneralLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many API requests. Please slow down.' },
  });

  const tradingAndAiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 45,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => (req as AuthenticatedRequest).user?.uid || req.ip || 'anon',
    message: { error: 'Rate limit exceeded for trading/AI operations. Wait 60 seconds.' },
  });

  app.use('/api', apiGeneralLimiter);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  function broadcastWs(event: string, data: unknown) {
    const payload = JSON.stringify({ event, data });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  marketData.onTickersUpdate((tickers) => {
    broadcastWs('TICKERS', {
      tickers,
      dataSource: marketData.getGlobalDataSource(),
    });
  });

  // Public Health Checks (Cloud Run readiness & liveness probes)
  const healthHandler = (_req: express.Request, res: express.Response) => {
    res.status(200).json({
      ok: true,
      status: 'healthy',
      timestamp: new Date().toISOString(),
      dataSource: marketData.getGlobalDataSource(),
      firebaseProjectId: getFirebaseProjectId(),
      postgresActive: quantStore.isPostgresActive(),
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ),
    });
  };

  app.get('/api/health', healthHandler);
  app.get('/healthz', healthHandler);

  // Public Market Data Endpoints (read-only public Binance proxy + fallback)
  app.get('/api/markets', (_req, res) => {
    res.json({
      tickers: marketData.getAllTickers(),
      dataSource: marketData.getGlobalDataSource(),
      feedHealth: marketData.getFeedHealth(),
    });
  });

  app.get('/api/markets/health', (_req, res) => {
    res.json(marketData.getFeedHealth());
  });

  app.get('/api/instruments/capabilities', (req, res) => {
    const rawProvider = typeof req.query.provider === 'string' ? req.query.provider : 'DEMO';
    const provider: BrokerProviderId | 'DEMO' =
      rawProvider === 'BINANCE_SPOT' || rawProvider === 'COINBASE_ADVANCED' || rawProvider === 'ALPACA_CRYPTO'
        ? rawProvider
        : 'DEMO';
    const symbol = req.query.symbol;
    if (isValidPair(symbol)) {
      return res.json({
        provider,
        capability: getInstrumentCapability(provider, symbol),
      });
    }
    return res.json({
      provider,
      ...listCapabilitiesForMode(provider),
    });
  });

  app.get('/api/markets/opportunities', async (_req, res) => {
    try {
      const opportunities = await scanTopOpportunities();
      res.json({ opportunities });
    } catch (err) {
      console.error('[MARKETS] Opportunities scan error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to scan market opportunities.' });
    }
  });

  app.get('/api/markets/candles', async (req, res) => {
    const symbol = req.query.symbol;
    const timeframe = req.query.timeframe || '1h';
    const limit = Math.min(Math.max(Number(req.query.limit || 250), 10), 1000);
    if (!isValidPair(symbol)) {
      return res.status(400).json({ error: 'Invalid trading pair.' });
    }
    if (!isValidTimeframe(timeframe)) {
      return res.status(400).json({ error: 'Invalid timeframe.' });
    }
    const { candles, dataSource } = await marketData.getCandles(symbol, timeframe, limit);
    const indicators = computeIndicatorSummary(candles);
    res.json({ symbol, timeframe, candles, indicators, dataSource });
  });

  app.get('/api/markets/orderbook', async (req, res) => {
    const symbol = req.query.symbol;
    if (!isValidPair(symbol)) {
      return res.status(400).json({ error: 'Invalid trading pair.' });
    }
    const book = await marketData.getOrderBook(symbol);
    res.json(book);
  });

  // Authenticated Trading Execution Validation & Accounting Engine
  app.post(
    '/api/orders/execute',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as Partial<ServerOrderPayload>;
        if (!req.user?.uid) {
          return res.status(401).json({ error: 'Unauthorized.' });
        }
        if (!body.clientOrderId || typeof body.clientOrderId !== 'string' || body.clientOrderId.length > 128) {
          return res.status(400).json({ error: 'Valid clientOrderId is required for idempotent execution.' });
        }
        if (!isValidPair(body.symbol)) {
          return res.status(400).json({ error: 'Unsupported trading pair.' });
        }
        if (body.side !== undefined && body.side !== 'BUY' && body.side !== 'SELL') {
          return res.status(400).json({ error: 'Order side must be BUY or SELL.' });
        }
        if (body.intent !== undefined && !isValidIntent(body.intent)) {
          return res.status(400).json({ error: 'Invalid order intent.' });
        }
        if (body.positionSide !== undefined && !isValidPositionSide(body.positionSide)) {
          return res.status(400).json({ error: 'Invalid positionSide.' });
        }
        if (!body.side && !body.intent) {
          return res.status(400).json({ error: 'Order side or intent is required.' });
        }
        if (!body.type || !(VALID_ORDER_TYPES as readonly string[]).includes(body.type)) {
          return res.status(400).json({ error: 'Unsupported order type.' });
        }
        if (!body.accountSnapshot || !body.riskSettings || !Array.isArray(body.holdings)) {
          return res.status(400).json({ error: 'Account snapshot, holdings, and risk settings are required.' });
        }

        const result = validateAndComputeOrder(req.user.uid, body as ServerOrderPayload);
        if (!result.ok) {
          return res.status(400).json({ success: false, error: result.error });
        }

        res.json({
          success: true,
          cached: Boolean(result.cached),
          execution: result.execution,
        });
      } catch (err) {
        console.error(`[ORDER_ERR] uid=${req.user?.uid}:`, err instanceof Error ? err.message : err);
        res.status(500).json({ success: false, error: 'Order validation engine failure.' });
      }
    }
  );

  // Authenticated Historical Backtesting
  app.post(
    '/api/backtest',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as Record<string, unknown>;
        if (!isValidPair(body.symbol)) {
          return res.status(400).json({ error: 'Invalid trading pair.' });
        }
        if (!isValidTimeframe(body.timeframe)) {
          return res.status(400).json({ error: 'Invalid timeframe.' });
        }
        const result = await runHistoricalBacktest({
          symbol: body.symbol,
          timeframe: body.timeframe,
          strategyId: String(body.strategyId || ''),
          strategy: body.strategy as StrategyConfig | undefined,
          startDate: String(body.startDate || ''),
          endDate: String(body.endDate || ''),
          initialCapital: Number(body.initialCapital || 100000),
          feePct: Number(body.feePct ?? 0.1),
          slippagePct: Number(body.slippagePct ?? 0.05),
        });
        res.json({ result });
      } catch (err) {
        console.error(`[BACKTEST_ERR] uid=${req.user?.uid}:`, err instanceof Error ? err.message : err);
        res.status(400).json({ error: err instanceof Error ? err.message : 'Backtest failed.' });
      }
    }
  );

  // Authenticated Paper Bot Strategy Evaluator
  app.post(
    '/api/bot/evaluate',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as {
          strategy?: StrategyConfig;
          strategyId?: string;
          pairs?: TradingPair[];
        };
        const strategy =
          body.strategy || (body.strategyId ? findBuiltinStrategy(body.strategyId) : null);
        if (!strategy) {
          return res.status(400).json({ error: 'Strategy configuration is required.' });
        }
        const pairs = Array.isArray(body.pairs)
          ? body.pairs.filter((p): p is TradingPair => isValidPair(p)).slice(0, 9)
          : [strategy.symbol];

        const evaluations = await Promise.all(
          pairs.map(async (pair) => {
            const { candles } = await marketData.getCandles(pair, strategy.timeframe, 150);
            const ev = evaluateStrategySignal(strategy, candles);
            const ticker = marketData.getTicker(pair);
            return {
              symbol: pair,
              signal: ev.signal,
              reason: ev.reason,
              price: ticker.price,
            };
          })
        );

        res.json({ evaluations, timestamp: new Date().toISOString() });
      } catch (err) {
        console.error(`[BOT_EVAL_ERR] uid=${req.user?.uid}:`, err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Strategy evaluation failed.' });
      }
    }
  );

  // Authenticated Gemini AI Market Analyst Endpoints
  app.post(
    '/api/ai/structured-analysis',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as Record<string, unknown>;
        const symbol: TradingPair = isValidPair(body.symbol) ? body.symbol : 'BTC/USDT';
        const timeframe: Timeframe = isValidTimeframe(body.timeframe) ? body.timeframe : '1h';
        const portfolioCtx = body.portfolioContext as PortfolioAIContext | undefined;
        const analysis = await generateStructuredAnalysis(symbol, timeframe, portfolioCtx);
        res.json({ analysis });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        console.error(`[AI_STRUCT_ERR] uid=${req.user?.uid}:`, err instanceof Error ? err.message : err);
        res.status(status).json({ error: err instanceof Error ? err.message : 'AI analysis failed.' });
      }
    }
  );

  app.post(
    '/api/ai/chat',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as Record<string, unknown>;
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!message || message.length > 2000) {
          return res.status(400).json({ error: 'Message must be 1–2000 characters.' });
        }
        const symbol: TradingPair = isValidPair(body.symbol) ? body.symbol : 'BTC/USDT';
        const recentMessages = Array.isArray(body.recentMessages)
          ? (body.recentMessages as Array<{ role: string; content: string }>)
          : [];
        const portfolioCtx = body.portfolioContext as PortfolioAIContext | undefined;
        const result = await runAnalystChat(message, symbol, recentMessages, portfolioCtx);
        res.json(result);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        console.error(`[AI_CHAT_ERR] uid=${req.user?.uid}:`, err instanceof Error ? err.message : err);
        res.status(status).json({ error: err instanceof Error ? err.message : 'AI chat failed.' });
      }
    }
  );

  app.post(
    '/api/ai/market-summary',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as { portfolioContext?: PortfolioAIContext };
        const brief = await generateDashboardMarketBrief(body?.portfolioContext);
        res.json(brief);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        console.error(`[AI_BRIEF_ERR] uid=${req.user?.uid}:`, err instanceof Error ? err.message : err);
        res.status(status).json({ error: err instanceof Error ? err.message : 'AI market brief failed.' });
      }
    }
  );

  app.post(
    '/api/ai/strategy-review',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as {
          strategy?: StrategyConfig;
          strategyId?: string;
          portfolioContext?: PortfolioAIContext;
        };
        const strategy =
          body.strategy || (body.strategyId ? findBuiltinStrategy(body.strategyId) : null);
        if (!strategy) {
          return res.status(404).json({ error: 'Strategy not found.' });
        }
        const review = await reviewStrategyWithAI(strategy, body.portfolioContext);
        res.json(review);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        console.error(`[AI_STRAT_ERR] uid=${req.user?.uid}:`, err instanceof Error ? err.message : err);
        res.status(status).json({ error: err instanceof Error ? err.message : 'Strategy review failed.' });
      }
    }
  );

  // Extended Gemini Quantitative Research Endpoints
  app.post(
    '/api/ai/explain-prediction',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as {
          prediction?: Record<string, unknown>;
          technicals?: Record<string, unknown>;
          sentimentSummary?: Record<string, unknown>;
          previousPrediction?: Record<string, unknown> | null;
          portfolioContext?: PortfolioAIContext;
        };
        if (!body.prediction || !body.technicals) {
          return res.status(400).json({ error: 'Prediction and technicals payloads are required.' });
        }
        const out = await explainPredictionWithAI({
          prediction: body.prediction,
          technicals: body.technicals,
          sentimentSummary: body.sentimentSummary,
          previousPrediction: body.previousPrediction,
          portfolioCtx: body.portfolioContext,
        });
        res.json(out);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        res.status(status).json({ error: err instanceof Error ? err.message : 'Prediction explanation failed.' });
      }
    }
  );

  app.post(
    '/api/ai/compare-assets',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as { symbols?: unknown[]; portfolioContext?: PortfolioAIContext };
        const symbols = Array.isArray(body.symbols)
          ? body.symbols.filter((s): s is TradingPair => isValidPair(s)).slice(0, 4)
          : (['BTC/USDT', 'ETH/USDT', 'SOL/USDT'] as TradingPair[]);
        if (symbols.length < 2) {
          return res.status(400).json({ error: 'At least 2 supported pairs are required for comparison.' });
        }
        const out = await compareAssetsWithAI({ symbols, portfolioCtx: body.portfolioContext });
        res.json(out);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        res.status(status).json({ error: err instanceof Error ? err.message : 'Asset comparison failed.' });
      }
    }
  );

  app.post(
    '/api/ai/explain-portfolio-risk',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as { portfolioContext?: PortfolioAIContext };
        if (!body.portfolioContext) {
          return res.status(400).json({ error: 'Portfolio context is required.' });
        }
        const out = await analyzePortfolioRiskWithAI(body.portfolioContext);
        res.json(out);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        res.status(status).json({ error: err instanceof Error ? err.message : 'Portfolio risk review failed.' });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Quantitative Intelligence Platform Endpoints (Modules 1 - 14)
  // -------------------------------------------------------------------------
  app.get('/api/quant/technicals', async (req, res) => {
    const symbol = isValidPair(req.query.symbol) ? req.query.symbol : 'BTC/USDT';
    const timeframe = isValidTimeframe(req.query.timeframe) ? req.query.timeframe : '1h';
    try {
      const { candles, dataSource } = await marketData.getCandles(symbol, timeframe, 260);
      void quantStore.saveCandles(symbol, timeframe, candles, dataSource);
      const report = analyzeTechnicalStructure(candles, symbol, timeframe);
      res.json({ report, dataSource });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Technical scan failed.' });
    }
  });

  app.get('/api/quant/sentiment', async (req, res) => {
    try {
      const refresh = req.query.refresh === '1';
      const snapshot = await getMarketSentimentSnapshot(refresh);
      res.json({ snapshot });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Sentiment feed error.' });
    }
  });

  app.get('/api/quant/anomalies', async (req, res) => {
    try {
      const symbolParam = req.query.symbol;
      const pairs = isValidPair(symbolParam) ? [symbolParam] : SUPPORTED_PAIRS;
      const anomalies = await scanMarketAnomalies(pairs);
      res.json({ anomalies, scannedAt: new Date().toISOString() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Anomaly scan failed.' });
    }
  });

  app.get('/api/quant/models', async (req, res) => {
    try {
      const symbol = isValidPair(req.query.symbol) ? req.query.symbol : 'BTC/USDT';
      const horizon = isValidHorizon(req.query.horizon) ? req.query.horizon : '24h';
      const registry = await getModelRegistry(symbol, horizon);
      void quantStore.saveModelRegistry(symbol, horizon, registry);
      res.json({ symbol, horizon, registry });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Model registry error.' });
    }
  });

  app.post(
    '/api/quant/predict',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as Record<string, unknown>;
        if (!isValidPair(body.symbol)) {
          return res.status(400).json({ error: 'Invalid trading pair.' });
        }
        const horizon: PredictionHorizon = isValidHorizon(body.horizon) ? body.horizon : '24h';
        const modelId: MLModelId = isValidModelId(body.modelId) ? body.modelId : 'ensemble';
        const bypassCache = Boolean(body.forceRefresh);
        const { prediction, registry } = await generatePricePrediction(
          body.symbol,
          horizon,
          modelId,
          bypassCache
        );
        if (req.user?.uid) {
          void quantStore.savePrediction(req.user.uid, prediction);
          void quantStore.saveModelRegistry(body.symbol, horizon, registry);
        }
        res.json({ prediction, registry });
      } catch (err) {
        console.error('[QUANT_PRED_ERR]', err instanceof Error ? err.message : err);
        res.status(400).json({ error: err instanceof Error ? err.message : 'Prediction failed.' });
      }
    }
  );

  app.post(
    '/api/quant/accuracy/evaluate',
    requireFirebaseAuth,
    (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as { predictions?: PricePredictionRecord[]; baselineRmsePct?: number };
        if (!Array.isArray(body.predictions)) {
          return res.status(400).json({ error: 'predictions array is required.' });
        }
        const nowMs = Date.now();
        const newlyEvaluated: PricePredictionRecord[] = [];
        const allEvaluatedOrPending = body.predictions.map((p) => {
          if (p.status === 'PENDING' && new Date(p.expiresAt).getTime() <= nowMs) {
            const ticker = marketData.getTicker(p.symbol);
            const evaluated = evaluateSinglePredictionOutcome(p, ticker.price);
            newlyEvaluated.push(evaluated);
            void quantStore.savePredictionOutcome(evaluated);
            return evaluated;
          }
          return p;
        });

        const metrics = computePredictionAccuracyMetrics(
          allEvaluatedOrPending,
          Number(body.baselineRmsePct ?? 2.5)
        );
        res.json({ newlyEvaluated, metrics });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Accuracy evaluation failed.' });
      }
    }
  );

  app.post(
    '/api/quant/optimize',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as Record<string, unknown>;
        if (!isValidPair(body.symbol)) {
          return res.status(400).json({ error: 'Invalid trading pair.' });
        }
        if (!isValidTimeframe(body.timeframe)) {
          return res.status(400).json({ error: 'Invalid timeframe.' });
        }
        const validTypes: StrategyType[] = [
          'EMA_CROSSOVER',
          'RSI_REVERSAL',
          'MACD_CROSSOVER',
          'BOLLINGER_REVERSAL',
          'VWAP_STRATEGY',
          'MOMENTUM_BREAKOUT',
          'MULTI_INDICATOR',
          'AI_ASSISTED',
          'GRID',
        ];
        const strategyType = validTypes.includes(body.strategyType as StrategyType)
          ? (body.strategyType as StrategyType)
          : 'EMA_CROSSOVER';
        const validObj = ['SHARPE', 'SORTINO', 'CALMAR', 'RETURN_OVER_DD'] as const;
        const objective = validObj.includes(body.objective as (typeof validObj)[number])
          ? (body.objective as (typeof validObj)[number])
          : 'SHARPE';

        const experiment = await runStrategyOptimization({
          symbol: body.symbol,
          timeframe: body.timeframe,
          strategyType,
          objective,
          trainSplitPct: Number(body.trainSplitPct ?? 65),
          feePct: Number(body.feePct ?? 0.1),
          slippagePct: Number(body.slippagePct ?? 0.05),
        });
        if (req.user?.uid) {
          void quantStore.saveStrategyExperiment(req.user.uid, experiment);
        }
        res.json({ experiment });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Optimization failed.' });
      }
    }
  );

  app.post(
    '/api/quant/montecarlo',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as {
          symbol?: unknown;
          startingCapital?: number;
          numSimulations?: number;
          horizonDays?: number;
          portfolioHoldings?: Array<{ symbol: TradingPair; weightPct: number }>;
          seed?: number;
        };
        const symbol: TradingPair | 'PORTFOLIO' =
          body.symbol === 'PORTFOLIO'
            ? 'PORTFOLIO'
            : isValidPair(body.symbol)
              ? body.symbol
              : 'BTC/USDT';
        const result = await runMonteCarloSimulation({
          symbol,
          startingCapital: Number(body.startingCapital ?? 100000),
          numSimulations: Number(body.numSimulations ?? 2000),
          horizonDays: Number(body.horizonDays ?? 30),
          portfolioHoldings: body.portfolioHoldings,
          seed: body.seed !== undefined ? Number(body.seed) : undefined,
        });
        if (req.user?.uid) {
          void quantStore.saveMonteCarlo(req.user.uid, result);
        }
        res.json({ result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Monte Carlo failed.' });
      }
    }
  );

  app.post(
    '/api/quant/signals',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as { symbol?: unknown; pairs?: unknown[]; horizon?: unknown };
        const horizon: PredictionHorizon = isValidHorizon(body.horizon) ? body.horizon : '4h';
        let signals;
        if (isValidPair(body.symbol)) {
          signals = [await generateAISignalForPair(body.symbol, horizon)];
        } else {
          const pairs = Array.isArray(body.pairs)
            ? body.pairs.filter((p): p is TradingPair => isValidPair(p)).slice(0, 9)
            : SUPPORTED_PAIRS.slice(0, 6);
          signals = await generateSignalMatrix(pairs, horizon);
        }
        if (req.user?.uid) {
          for (const s of signals) {
            void quantStore.saveSignal(req.user.uid, s);
          }
        }
        res.json({ signals, generatedAt: new Date().toISOString() });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Signal generation failed.' });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Real Broker / Exchange Connections, Live Execution & Audit Endpoints
  // -------------------------------------------------------------------------
  app.get(
    '/api/connections',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const connections = await listUserConnections(req.user.uid);
        res.json({
          connections,
          vaultConfiguredViaEnv: isVaultKeyConfiguredViaEnv(),
          postgresActive: quantStore.isPostgresActive(),
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list connections.' });
      }
    }
  );

  app.post(
    '/api/connections',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const body = req.body as Record<string, unknown>;
        const provider = body.provider as BrokerProviderId;
        const environment: BrokerConnectionEnvironment =
          body.environment === 'SANDBOX' ? 'SANDBOX' : 'LIVE';
        const label = typeof body.label === 'string' ? body.label : '';
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey : '';
        const apiSecret = typeof body.apiSecret === 'string' ? body.apiSecret : '';
        const passphrase = typeof body.passphrase === 'string' ? body.passphrase : undefined;

        if (!(VALID_PROVIDERS as readonly string[]).includes(provider)) {
          return res.status(400).json({ error: 'Unsupported broker provider.' });
        }
        if (apiKey.trim().length < 6 || apiSecret.trim().length < 8) {
          return res.status(400).json({ error: 'Valid API key and API secret are required.' });
        }

        const result = await addAndVerifyBrokerConnection({
          uid: req.user.uid,
          provider,
          environment,
          label,
          apiKey,
          apiSecret,
          passphrase,
        });

        if (!result.ok) {
          return res.status(400).json({ error: result.error, auditEntry: result.auditEntry });
        }
        res.json({ connection: result.connection, auditEntry: result.auditEntry });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to verify broker connection.' });
      }
    }
  );

  app.post(
    '/api/connections/:id/test',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const out = await testBrokerConnectionHealth(req.user.uid, String(req.params.id));
        if (!out.ok) {
          return res.status(400).json({ error: out.error, connection: out.connection, auditEntry: out.auditEntry });
        }
        res.json(out);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Health test failed.' });
      }
    }
  );

  app.post(
    '/api/connections/:id/rotate',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const body = req.body as Record<string, unknown>;
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey : '';
        const apiSecret = typeof body.apiSecret === 'string' ? body.apiSecret : '';
        const passphrase = typeof body.passphrase === 'string' ? body.passphrase : undefined;
        if (apiKey.trim().length < 6 || apiSecret.trim().length < 8) {
          return res.status(400).json({ error: 'New API key and secret are required for rotation.' });
        }
        const out = await rotateBrokerCredentials({
          uid: req.user.uid,
          connectionId: String(req.params.id),
          apiKey,
          apiSecret,
          passphrase,
        });
        if (!out.ok) return res.status(400).json({ error: out.error, auditEntry: out.auditEntry });
        res.json(out);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Credential rotation failed.' });
      }
    }
  );

  app.post(
    '/api/connections/:id/toggle-live',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const body = req.body as { enabled?: boolean; confirmationPhrase?: string };
        const enabled = Boolean(body.enabled);
        if (enabled && body.confirmationPhrase !== 'ENABLE REAL TRADING') {
          return res.status(400).json({
            error: 'To enable live broker execution, confirm by typing ENABLE REAL TRADING.',
          });
        }
        const out = await toggleLiveRealTrading({
          uid: req.user.uid,
          connectionId: String(req.params.id),
          enabled,
        });
        if (!out.ok) return res.status(403).json({ error: out.error, auditEntry: out.auditEntry });
        res.json(out);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update real trading state.' });
      }
    }
  );

  app.delete(
    '/api/connections/:id',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const out = await revokeBrokerConnection(req.user.uid, String(req.params.id));
        res.json(out);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to revoke connection.' });
      }
    }
  );

  app.get(
    '/api/real/account',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const connId = typeof req.query.connectionId === 'string' ? req.query.connectionId : undefined;
        const snapshot = await getRealAccountSnapshotForUser(req.user.uid, connId);
        res.json({ snapshot });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to fetch broker account.' });
      }
    }
  );

  app.post(
    '/api/real/orders/preview',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const body = req.body as Record<string, unknown>;
        if (!isValidPair(body.symbol)) return res.status(400).json({ error: 'Unsupported trading pair.' });
        if (body.side !== 'BUY' && body.side !== 'SELL') return res.status(400).json({ error: 'Invalid side.' });
        if (!body.type || !(VALID_ORDER_TYPES as readonly string[]).includes(String(body.type))) {
          return res.status(400).json({ error: 'Unsupported order type.' });
        }
        const check = await validateRealTradePrecheck({
          uid: req.user.uid,
          connectionId: typeof body.connectionId === 'string' ? body.connectionId : undefined,
          symbol: body.symbol,
          side: body.side,
          positionSide: isValidPositionSide(body.positionSide) ? body.positionSide : undefined,
          intent: isValidIntent(body.intent) ? body.intent : undefined,
          leverage: body.leverage !== undefined ? Number(body.leverage) : undefined,
          type: body.type as OrderType,
          quantity: Number(body.quantity),
          limitPrice: body.limitPrice ? Number(body.limitPrice) : null,
          triggerPrice: body.triggerPrice ? Number(body.triggerPrice) : null,
          ocoTargetPrice: body.ocoTargetPrice ? Number(body.ocoTargetPrice) : null,
          ocoStopPrice: body.ocoStopPrice ? Number(body.ocoStopPrice) : null,
          riskSettings: body.riskSettings as RiskSettings | undefined,
        });
        if (!check.ok) return res.status(400).json(check);
        res.json(check);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Pre-trade preview failed.' });
      }
    }
  );

  app.post(
    '/api/real/orders',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const body = req.body as Record<string, unknown>;
        if (!body.clientOrderId || typeof body.clientOrderId !== 'string') {
          return res.status(400).json({ error: 'clientOrderId is required for idempotent execution.' });
        }
        if (!isValidPair(body.symbol)) return res.status(400).json({ error: 'Unsupported trading pair.' });
        if (body.side !== 'BUY' && body.side !== 'SELL') return res.status(400).json({ error: 'Invalid side.' });
        if (!body.type || !(VALID_ORDER_TYPES as readonly string[]).includes(String(body.type))) {
          return res.status(400).json({ error: 'Unsupported order type.' });
        }

        const out = await executeRealBrokerOrder({
          uid: req.user.uid,
          connectionId: typeof body.connectionId === 'string' ? body.connectionId : undefined,
          clientOrderId: body.clientOrderId,
          symbol: body.symbol,
          side: body.side,
          positionSide: isValidPositionSide(body.positionSide) ? body.positionSide : undefined,
          intent: isValidIntent(body.intent) ? body.intent : undefined,
          leverage: body.leverage !== undefined ? Number(body.leverage) : undefined,
          type: body.type as OrderType,
          quantity: Number(body.quantity),
          limitPrice: body.limitPrice ? Number(body.limitPrice) : null,
          triggerPrice: body.triggerPrice ? Number(body.triggerPrice) : null,
          ocoTargetPrice: body.ocoTargetPrice ? Number(body.ocoTargetPrice) : null,
          ocoStopPrice: body.ocoStopPrice ? Number(body.ocoStopPrice) : null,
          confirmedRealMoney: Boolean(body.confirmedRealMoney),
          riskSettings: body.riskSettings as RiskSettings | undefined,
        });
        if (!out.ok) {
          return res.status(400).json({ success: false, error: out.error, auditEntry: out.auditEntry });
        }
        res.json({ success: true, cached: Boolean(out.cached), order: out.order, auditEntry: out.auditEntry });
      } catch (err) {
        res.status(500).json({ success: false, error: err instanceof Error ? err.message : 'Real execution failed.' });
      }
    }
  );

  app.delete(
    '/api/real/orders/:orderId',
    requireFirebaseAuth,
    tradingAndAiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : undefined;
        const connectionId = typeof req.query.connectionId === 'string' ? req.query.connectionId : undefined;
        const out = await cancelRealBrokerOrder({
          uid: req.user.uid,
          connectionId,
          orderId: String(req.params.orderId),
          symbol,
        });
        if (!out.ok) return res.status(400).json(out);
        res.json(out);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Order cancellation failed.' });
      }
    }
  );

  app.post(
    '/api/real/orders/reconcile',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const body = req.body as { connectionId?: string };
        const snapshot = await getRealAccountSnapshotForUser(req.user.uid, body?.connectionId);
        res.json({ snapshot });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Order reconciliation failed.' });
      }
    }
  );

  app.get(
    '/api/audit',
    requireFirebaseAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized.' });
        const logs = await quantStore.listAuditLogs(req.user.uid, 100);
        res.json({ logs });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load audit logs.' });
      }
    }
  );

  // Frontend serving: Vite middleware in dev, static dist/ in production
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`TradeMind AI server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
