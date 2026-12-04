import 'dotenv/config';
import express from 'express';
import rateLimit from 'express-rate-limit';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { computeIndicatorSummary } from './shared/indicators.ts';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type StrategyConfig,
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
  generateDashboardMarketBrief,
  generateStructuredAnalysis,
  reviewStrategyWithAI,
  runAnalystChat,
  type PortfolioAIContext,
} from './server/aiAnalyst.ts';

const PORT = Number(process.env.PORT || 3000);

function isValidPair(val: unknown): val is TradingPair {
  return typeof val === 'string' && (SUPPORTED_PAIRS as readonly string[]).includes(val);
}

function isValidTimeframe(val: unknown): val is Timeframe {
  return typeof val === 'string' && (TIMEFRAMES as readonly string[]).includes(val);
}

async function startServer() {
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
        if (body.side !== 'BUY' && body.side !== 'SELL') {
          return res.status(400).json({ error: 'Order side must be BUY or SELL.' });
        }
        if (body.type !== 'MARKET' && body.type !== 'LIMIT') {
          return res.status(400).json({ error: 'Order type must be MARKET or LIMIT.' });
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
