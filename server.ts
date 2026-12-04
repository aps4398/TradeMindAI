import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { computeIndicatorSummary } from './shared/indicators.ts';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type Timeframe,
  type TradingPair,
} from './shared/types.ts';
import {
  createNotification,
  db,
  getBotConfig,
  getRiskSettings,
  initDatabase,
  resetDemoAccount,
  updateRiskSettings,
} from './server/db.ts';
import { marketData } from './server/marketData.ts';
import { getAccountSnapshot, setTradingHalt } from './server/riskEngine.ts';
import {
  cancelPendingOrder,
  placeOrder,
  processMarketTick,
  updateHoldingBrackets,
} from './server/tradingEngine.ts';
import {
  deleteCustomStrategy,
  listStrategies,
  saveCustomStrategy,
  scanTopOpportunities,
} from './server/strategyEngine.ts';
import { listBacktestRuns, runHistoricalBacktest } from './server/backtester.ts';
import { botEngine } from './server/botEngine.ts';
import {
  generateDashboardMarketBrief,
  generateStructuredAnalysis,
  reviewStrategyWithAI,
  runAnalystChat,
} from './server/aiAnalyst.ts';

const PORT = Number(process.env.PORT || 3000);

function isValidPair(val: unknown): val is TradingPair {
  return typeof val === 'string' && (SUPPORTED_PAIRS as readonly string[]).includes(val);
}

function isValidTimeframe(val: unknown): val is Timeframe {
  return typeof val === 'string' && (TIMEFRAMES as readonly string[]).includes(val);
}

function queryOrders() {
  const rows = db
    .prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 100')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    symbol: String(r.symbol),
    side: String(r.side),
    type: String(r.type),
    status: String(r.status),
    quantity: Number(r.quantity),
    requestedPrice: Number(r.requested_price),
    limitPrice: r.limit_price !== null ? Number(r.limit_price) : null,
    filledPrice: r.filled_price !== null ? Number(r.filled_price) : null,
    fee: Number(r.fee),
    slippageCost: Number(r.slippage_cost),
    stopLoss: r.stop_loss !== null ? Number(r.stop_loss) : null,
    takeProfit: r.take_profit !== null ? Number(r.take_profit) : null,
    strategyName: String(r.strategy_name),
    reason: String(r.reason),
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
    createdAt: String(r.created_at),
    filledAt: r.filled_at ? String(r.filled_at) : null,
  }));
}

function queryJournal() {
  const rows = db
    .prepare('SELECT * FROM trade_journal ORDER BY entry_date DESC LIMIT 250')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    symbol: String(r.symbol),
    side: String(r.side),
    entryPrice: Number(r.entry_price),
    exitPrice: r.exit_price !== null ? Number(r.exit_price) : null,
    quantity: Number(r.quantity),
    fees: Number(r.fees),
    realizedPnl: Number(r.realized_pnl),
    entryDate: String(r.entry_date),
    exitDate: r.exit_date ? String(r.exit_date) : null,
    strategy: String(r.strategy),
    entryReason: String(r.entry_reason),
    exitReason: r.exit_reason ? String(r.exit_reason) : null,
    status: String(r.status),
  }));
}

function queryEquityHistory() {
  const rows = db
    .prepare('SELECT timestamp, equity, cash, holdings_value, unrealized_pnl, realized_pnl FROM equity_history ORDER BY id ASC LIMIT 500')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    timestamp: String(r.timestamp),
    equity: Number(r.equity),
    cash: Number(r.cash),
    holdingsValue: Number(r.holdings_value),
    unrealizedPnl: Number(r.unrealized_pnl),
    realizedPnl: Number(r.realized_pnl),
  }));
}

function queryNotifications() {
  const rows = db
    .prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 60')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    type: String(r.type),
    title: String(r.title),
    message: String(r.message),
    symbol: r.symbol ? String(r.symbol) : null,
    severity: String(r.severity),
    isRead: Number(r.is_read) === 1,
    createdAt: String(r.created_at),
  }));
}

function queryPriceAlerts() {
  const rows = db
    .prepare('SELECT * FROM price_alerts ORDER BY created_at DESC LIMIT 50')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    symbol: String(r.symbol),
    condition: String(r.condition),
    targetPrice: Number(r.target_price),
    triggered: Number(r.triggered) === 1,
    createdAt: String(r.created_at),
  }));
}

function queryAIMessages() {
  const rows = db
    .prepare('SELECT * FROM ai_messages ORDER BY created_at ASC LIMIT 80')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    role: String(r.role),
    content: String(r.content),
    symbol: r.symbol ? String(r.symbol) : null,
    createdAt: String(r.created_at),
  }));
}

async function startServer() {
  initDatabase();
  await marketData.start();
  botEngine.startFromPersistedState();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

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

  // React to live market ticks: process pending limit orders / SL / TP / alerts and broadcast
  marketData.onTickersUpdate((tickers) => {
    const stateChanged = processMarketTick(tickers);
    broadcastWs('TICKERS', {
      tickers,
      dataSource: marketData.getGlobalDataSource(),
    });
    if (stateChanged) {
      const { account, holdings } = getAccountSnapshot();
      broadcastWs('STATE_SYNC', {
        account,
        holdings,
        orders: queryOrders(),
        journal: queryJournal(),
        equityHistory: queryEquityHistory(),
        notifications: queryNotifications(),
        priceAlerts: queryPriceAlerts(),
      });
    }
  });

  botEngine.onUpdate(() => {
    const { account, holdings } = getAccountSnapshot();
    broadcastWs('STATE_SYNC', {
      account,
      holdings,
      orders: queryOrders(),
      journal: queryJournal(),
      equityHistory: queryEquityHistory(),
      botConfig: getBotConfig(),
      botLogs: botEngine.getLogs(),
      notifications: queryNotifications(),
    });
  });

  // Periodic equity snapshot every 60s if holdings are active
  setInterval(() => {
    const { account, holdings } = getAccountSnapshot();
    if (holdings.length > 0) {
      db.prepare(
        `INSERT INTO equity_history (timestamp, equity, cash, holdings_value, unrealized_pnl, realized_pnl)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        new Date().toISOString(),
        account.totalEquity,
        account.availableCash,
        account.holdingsValue,
        account.unrealizedPnl,
        account.realizedPnl
      );
    }
  }, 60000);

  // API Routes
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      dataSource: marketData.getGlobalDataSource(),
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ),
    });
  });

  app.get('/api/bootstrap', async (_req, res) => {
    try {
      const tickers = marketData.getAllTickers();
      const { account, holdings } = getAccountSnapshot();
      const opportunities = await scanTopOpportunities();
      res.json({
        tickers,
        dataSource: marketData.getGlobalDataSource(),
        account,
        holdings,
        orders: queryOrders(),
        journal: queryJournal(),
        equityHistory: queryEquityHistory(),
        riskSettings: getRiskSettings(),
        strategies: listStrategies(),
        backtestRuns: listBacktestRuns(),
        botConfig: getBotConfig(),
        botLogs: botEngine.getLogs(),
        notifications: queryNotifications(),
        priceAlerts: queryPriceAlerts(),
        aiMessages: queryAIMessages(),
        opportunities,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bootstrap failed' });
    }
  });

  app.get('/api/markets', (_req, res) => {
    res.json({
      tickers: marketData.getAllTickers(),
      dataSource: marketData.getGlobalDataSource(),
    });
  });

  app.get('/api/markets/candles', async (req, res) => {
    const symbol = req.query.symbol;
    const timeframe = req.query.timeframe || '1h';
    const limit = Math.min(Number(req.query.limit || 250), 1000);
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

  app.post('/api/orders', (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!isValidPair(body.symbol)) {
      return res.status(400).json({ error: 'Unsupported trading pair.' });
    }
    const side = body.side === 'BUY' || body.side === 'SELL' ? body.side : null;
    const type = body.type === 'MARKET' || body.type === 'LIMIT' ? body.type : null;
    if (!side || !type) {
      return res.status(400).json({ error: 'Order side and type are required.' });
    }

    const result = placeOrder({
      symbol: body.symbol,
      side,
      type,
      quantity: Number(body.quantity),
      limitPrice: body.limitPrice ? Number(body.limitPrice) : null,
      stopLoss: body.stopLoss ? Number(body.stopLoss) : null,
      takeProfit: body.takeProfit ? Number(body.takeProfit) : null,
      strategyName: typeof body.strategyName === 'string' ? body.strategyName : 'Manual Discretionary',
      reason: typeof body.reason === 'string' ? body.reason : `${type} ${side} execution`,
    });

    const { account, holdings } = getAccountSnapshot();
    const payload = {
      ...result,
      account,
      holdings,
      orders: queryOrders(),
      journal: queryJournal(),
      equityHistory: queryEquityHistory(),
      notifications: queryNotifications(),
    };

    if (!result.success) {
      return res.status(400).json(payload);
    }
    res.json(payload);
  });

  app.delete('/api/orders/:id', (req, res) => {
    const cancelled = cancelPendingOrder(req.params.id);
    if (!cancelled) {
      return res.status(404).json({ error: 'Pending order not found.' });
    }
    res.json({ success: true, orders: queryOrders() });
  });

  app.patch('/api/holdings/brackets', (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!isValidPair(body.symbol)) {
      return res.status(400).json({ error: 'Invalid symbol.' });
    }
    const sl = body.stopLoss !== null && body.stopLoss !== '' && body.stopLoss !== undefined ? Number(body.stopLoss) : null;
    const tp = body.takeProfit !== null && body.takeProfit !== '' && body.takeProfit !== undefined ? Number(body.takeProfit) : null;
    const ok = updateHoldingBrackets(body.symbol, sl, tp);
    if (!ok) {
      return res.status(404).json({ error: 'Open holding not found.' });
    }
    const { account, holdings } = getAccountSnapshot();
    res.json({ success: true, account, holdings });
  });

  app.post('/api/risk/settings', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const updated = updateRiskSettings({
      ...(body.maxRiskPerTradePct !== undefined ? { maxRiskPerTradePct: Number(body.maxRiskPerTradePct) } : {}),
      ...(body.maxDailyLossPct !== undefined ? { maxDailyLossPct: Number(body.maxDailyLossPct) } : {}),
      ...(body.maxDrawdownPct !== undefined ? { maxDrawdownPct: Number(body.maxDrawdownPct) } : {}),
      ...(body.maxPositionExposurePct !== undefined ? { maxPositionExposurePct: Number(body.maxPositionExposurePct) } : {}),
      ...(body.maxSimultaneousPositions !== undefined ? { maxSimultaneousPositions: Number(body.maxSimultaneousPositions) } : {}),
      ...(body.defaultFeePct !== undefined ? { defaultFeePct: Number(body.defaultFeePct) } : {}),
      ...(body.defaultSlippagePct !== undefined ? { defaultSlippagePct: Number(body.defaultSlippagePct) } : {}),
      ...(body.theme === 'dark' || body.theme === 'light' ? { theme: body.theme } : {}),
      ...(typeof body.traderName === 'string' && body.traderName.trim() ? { traderName: body.traderName.trim() } : {}),
      ...(typeof body.priceAlertsEnabled === 'boolean' ? { priceAlertsEnabled: body.priceAlertsEnabled } : {}),
    });
    res.json({ riskSettings: updated, notifications: queryNotifications() });
  });

  app.post('/api/risk/halt', (req, res) => {
    const body = req.body as { halted?: boolean; reason?: string };
    const account = setTradingHalt(Boolean(body.halted), body.reason || null);
    res.json({ account, notifications: queryNotifications() });
  });

  app.get('/api/strategies', (_req, res) => {
    res.json({ strategies: listStrategies() });
  });

  app.post('/api/strategies', (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return res.status(400).json({ error: 'Strategy name is required.' });
    }
    if (!isValidPair(body.symbol)) {
      return res.status(400).json({ error: 'Invalid strategy symbol.' });
    }
    if (!isValidTimeframe(body.timeframe)) {
      return res.status(400).json({ error: 'Invalid strategy timeframe.' });
    }
    const saved = saveCustomStrategy({
      name: body.name,
      type: (body.type as StrategyTypeParam) || 'EMA_CROSSOVER',
      description: String(body.description || 'Custom quantitative rule strategy.'),
      symbol: body.symbol,
      timeframe: body.timeframe,
      params: (body.params as Record<string, number>) || {},
      entryRuleSummary: String(body.entryRuleSummary || 'Custom entry rule'),
      exitRuleSummary: String(body.exitRuleSummary || 'Custom exit rule'),
      stopLossPct: Number(body.stopLossPct || 2),
      takeProfitPct: Number(body.takeProfitPct || 4),
      positionSizePct: Number(body.positionSizePct || 10),
    });
    res.json({ strategy: saved, strategies: listStrategies() });
  });

  app.delete('/api/strategies/:id', (req, res) => {
    const deleted = deleteCustomStrategy(req.params.id);
    if (!deleted) {
      return res.status(400).json({ error: 'Cannot delete built-in strategy or strategy not found.' });
    }
    res.json({ success: true, strategies: listStrategies() });
  });

  app.post('/api/backtest', async (req, res) => {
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
        strategyId: String(body.strategyId),
        startDate: String(body.startDate),
        endDate: String(body.endDate),
        initialCapital: Number(body.initialCapital || 100000),
        feePct: Number(body.feePct ?? 0.1),
        slippagePct: Number(body.slippagePct ?? 0.05),
      });
      res.json({ result, backtestRuns: listBacktestRuns() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backtest failed.' });
    }
  });

  app.post('/api/bot/config', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const pairs = Array.isArray(body.pairs)
      ? body.pairs.filter((p): p is TradingPair => isValidPair(p))
      : undefined;
    const updated = botEngine.updateConfig({
      ...(typeof body.strategyId === 'string' ? { strategyId: body.strategyId } : {}),
      ...(pairs && pairs.length > 0 ? { pairs } : {}),
      ...(body.intervalSec !== undefined ? { intervalSec: Number(body.intervalSec) } : {}),
      ...(body.maxPositionPct !== undefined ? { maxPositionPct: Number(body.maxPositionPct) } : {}),
      ...(body.stopLossPct !== undefined ? { stopLossPct: Number(body.stopLossPct) } : {}),
      ...(body.takeProfitPct !== undefined ? { takeProfitPct: Number(body.takeProfitPct) } : {}),
    });
    res.json({ botConfig: updated });
  });

  app.post('/api/bot/status', async (req, res) => {
    const status = (req.body as { status?: string }).status;
    if (status !== 'RUNNING' && status !== 'PAUSED' && status !== 'STOPPED') {
      return res.status(400).json({ error: 'Invalid bot status.' });
    }
    const botConfig = await botEngine.setStatus(status);
    const { account, holdings } = getAccountSnapshot();
    res.json({
      botConfig,
      botLogs: botEngine.getLogs(),
      account,
      holdings,
      orders: queryOrders(),
      journal: queryJournal(),
      notifications: queryNotifications(),
    });
  });

  app.post('/api/bot/tick', async (_req, res) => {
    const logs = await botEngine.runTick(true);
    const { account, holdings } = getAccountSnapshot();
    res.json({
      newLogs: logs,
      botConfig: getBotConfig(),
      botLogs: botEngine.getLogs(),
      account,
      holdings,
      orders: queryOrders(),
      journal: queryJournal(),
      notifications: queryNotifications(),
    });
  });

  app.post('/api/alerts', (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!isValidPair(body.symbol)) {
      return res.status(400).json({ error: 'Invalid symbol.' });
    }
    const cond = body.condition === 'ABOVE' || body.condition === 'BELOW' ? body.condition : null;
    const targetPrice = Number(body.targetPrice);
    if (!cond || !Number.isFinite(targetPrice) || targetPrice <= 0) {
      return res.status(400).json({ error: 'Valid condition and target price are required.' });
    }
    const id = `alt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    db.prepare(
      'INSERT INTO price_alerts (id, symbol, condition, target_price, triggered, created_at) VALUES (?, ?, ?, ?, 0, ?)'
    ).run(id, body.symbol, cond, targetPrice, new Date().toISOString());

    createNotification({
      type: 'PRICE_ALERT',
      title: `Alert Set: ${body.symbol}`,
      message: `Will alert when ${body.symbol} trades ${cond.toLowerCase()} $${targetPrice.toLocaleString()}.`,
      symbol: body.symbol,
      severity: 'info',
    });

    res.json({ priceAlerts: queryPriceAlerts(), notifications: queryNotifications() });
  });

  app.delete('/api/alerts/:id', (req, res) => {
    db.prepare('DELETE FROM price_alerts WHERE id = ?').run(req.params.id);
    res.json({ priceAlerts: queryPriceAlerts() });
  });

  app.post('/api/notifications/read-all', (_req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1').run();
    res.json({ notifications: queryNotifications() });
  });

  app.post('/api/account/reset', (_req, res) => {
    resetDemoAccount();
    const { account, holdings } = getAccountSnapshot();
    res.json({
      account,
      holdings,
      orders: queryOrders(),
      journal: queryJournal(),
      equityHistory: queryEquityHistory(),
      botConfig: getBotConfig(),
      botLogs: botEngine.getLogs(),
      notifications: queryNotifications(),
      priceAlerts: queryPriceAlerts(),
      aiMessages: queryAIMessages(),
      backtestRuns: listBacktestRuns(),
    });
  });

  // Gemini AI Endpoints
  app.post('/api/ai/structured-analysis', async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const symbol: TradingPair = isValidPair(body.symbol) ? body.symbol : 'BTC/USDT';
      const timeframe: Timeframe = isValidTimeframe(body.timeframe) ? body.timeframe : '1h';
      const analysis = await generateStructuredAnalysis(symbol, timeframe);
      res.json({ analysis, notifications: queryNotifications() });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode || 500;
      res.status(status).json({ error: err instanceof Error ? err.message : 'AI analysis failed.' });
    }
  });

  app.post('/api/ai/chat', async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) {
        return res.status(400).json({ error: 'Message cannot be empty.' });
      }
      const symbol: TradingPair = isValidPair(body.symbol) ? body.symbol : 'BTC/USDT';
      const result = await runAnalystChat(message, symbol);
      res.json({ ...result, aiMessages: queryAIMessages() });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode || 500;
      res.status(status).json({ error: err instanceof Error ? err.message : 'AI chat failed.' });
    }
  });

  app.delete('/api/ai/chat', (_req, res) => {
    db.prepare('DELETE FROM ai_messages').run();
    res.json({ aiMessages: [] });
  });

  app.post('/api/ai/market-summary', async (_req, res) => {
    try {
      const brief = await generateDashboardMarketBrief();
      res.json(brief);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode || 500;
      res.status(status).json({ error: err instanceof Error ? err.message : 'AI market brief failed.' });
    }
  });

  app.post('/api/ai/strategy-review', async (req, res) => {
    try {
      const body = req.body as { strategyId?: string };
      const strategy = listStrategies().find((s) => s.id === body.strategyId);
      if (!strategy) {
        return res.status(404).json({ error: 'Strategy not found.' });
      }
      const review = await reviewStrategyWithAI(strategy);
      res.json(review);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode || 500;
      res.status(status).json({ error: err instanceof Error ? err.message : 'Strategy review failed.' });
    }
  });

  // Frontend serving: Vite middleware in dev, static dist/ in production
  if (process.env.NODE_ENV !== 'production') {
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

type StrategyTypeParam =
  | 'EMA_CROSSOVER'
  | 'RSI_REVERSAL'
  | 'MACD_CROSSOVER'
  | 'BOLLINGER_REVERSAL'
  | 'VWAP_STRATEGY'
  | 'MOMENTUM_BREAKOUT'
  | 'MULTI_INDICATOR'
  | 'AI_ASSISTED';

void startServer();
