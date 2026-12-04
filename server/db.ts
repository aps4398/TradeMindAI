import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppNotification,
  BotConfig,
  RiskSettings,
  StrategyConfig,
  TradingPair,
} from '../shared/types.ts';

const INITIAL_CAPITAL = 100000;

const DB_PATH = path.resolve(
  process.cwd(),
  process.env.DATABASE_PATH || './data/trademind.db'
);

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      initial_capital REAL NOT NULL DEFAULT 100000,
      available_cash REAL NOT NULL DEFAULT 100000,
      realized_pnl REAL NOT NULL DEFAULT 0,
      daily_start_equity REAL NOT NULL DEFAULT 100000,
      daily_reset_date TEXT NOT NULL,
      peak_equity REAL NOT NULL DEFAULT 100000,
      max_drawdown_pct REAL NOT NULL DEFAULT 0,
      trading_halted INTEGER NOT NULL DEFAULT 0,
      halt_reason TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS holdings (
      symbol TEXT PRIMARY KEY,
      quantity REAL NOT NULL,
      avg_entry_price REAL NOT NULL,
      cost_basis REAL NOT NULL,
      stop_loss REAL,
      take_profit REAL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      quantity REAL NOT NULL,
      requested_price REAL NOT NULL,
      limit_price REAL,
      filled_price REAL,
      fee REAL NOT NULL DEFAULT 0,
      slippage_cost REAL NOT NULL DEFAULT 0,
      stop_loss REAL,
      take_profit REAL,
      strategy_name TEXT NOT NULL,
      reason TEXT NOT NULL,
      rejection_reason TEXT,
      created_at TEXT NOT NULL,
      filled_at TEXT
    );

    CREATE TABLE IF NOT EXISTS trade_journal (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL,
      quantity REAL NOT NULL,
      fees REAL NOT NULL DEFAULT 0,
      realized_pnl REAL NOT NULL DEFAULT 0,
      entry_date TEXT NOT NULL,
      exit_date TEXT,
      strategy TEXT NOT NULL,
      entry_reason TEXT NOT NULL,
      exit_reason TEXT,
      status TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS equity_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      equity REAL NOT NULL,
      cash REAL NOT NULL,
      holdings_value REAL NOT NULL,
      unrealized_pnl REAL NOT NULL,
      realized_pnl REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risk_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      max_risk_per_trade_pct REAL NOT NULL DEFAULT 1.0,
      max_daily_loss_pct REAL NOT NULL DEFAULT 3.0,
      max_drawdown_pct REAL NOT NULL DEFAULT 10.0,
      max_position_exposure_pct REAL NOT NULL DEFAULT 20.0,
      max_simultaneous_positions INTEGER NOT NULL DEFAULT 5,
      default_fee_pct REAL NOT NULL DEFAULT 0.1,
      default_slippage_pct REAL NOT NULL DEFAULT 0.05,
      theme TEXT NOT NULL DEFAULT 'dark',
      trader_name TEXT NOT NULL DEFAULT 'Alex Mercer',
      price_alerts_enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS strategies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      description TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      params_json TEXT NOT NULL,
      entry_rule_summary TEXT NOT NULL,
      exit_rule_summary TEXT NOT NULL,
      stop_loss_pct REAL NOT NULL,
      take_profit_pct REAL NOT NULL,
      position_size_pct REAL NOT NULL,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backtest_runs (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      strategy_name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      initial_capital REAL NOT NULL,
      fee_pct REAL NOT NULL,
      slippage_pct REAL NOT NULL,
      total_return_pct REAL NOT NULL,
      net_profit REAL NOT NULL,
      win_rate_pct REAL NOT NULL,
      num_trades INTEGER NOT NULL,
      max_drawdown_pct REAL NOT NULL,
      profit_factor REAL NOT NULL,
      sharpe_ratio REAL NOT NULL,
      avg_winning_trade REAL NOT NULL,
      avg_losing_trade REAL NOT NULL,
      data_source TEXT NOT NULL,
      equity_curve_json TEXT NOT NULL,
      trades_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL DEFAULT 'STOPPED',
      strategy_id TEXT NOT NULL,
      strategy_name TEXT NOT NULL,
      pairs_json TEXT NOT NULL,
      interval_sec INTEGER NOT NULL DEFAULT 30,
      max_position_pct REAL NOT NULL DEFAULT 10,
      stop_loss_pct REAL NOT NULL DEFAULT 2.0,
      take_profit_pct REAL NOT NULL DEFAULT 4.0,
      total_trades INTEGER NOT NULL DEFAULT 0,
      bot_pnl REAL NOT NULL DEFAULT 0,
      started_at TEXT,
      last_tick_at TEXT
    );

    CREATE TABLE IF NOT EXISTS bot_logs (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      symbol TEXT NOT NULL,
      signal TEXT NOT NULL,
      price REAL NOT NULL,
      reason TEXT NOT NULL,
      action_taken TEXT NOT NULL,
      order_id TEXT
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      symbol TEXT,
      severity TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS price_alerts (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      condition TEXT NOT NULL,
      target_price REAL NOT NULL,
      triggered INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      symbol TEXT,
      created_at TEXT NOT NULL
    );
  `);

  seedInitialData();
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function seedInitialData(): void {
  const now = new Date().toISOString();

  const existingAccount = db
    .prepare('SELECT id FROM account_state WHERE id = 1')
    .get();
  if (!existingAccount) {
    db.prepare(
      `INSERT INTO account_state (
        id, initial_capital, available_cash, realized_pnl, daily_start_equity,
        daily_reset_date, peak_equity, max_drawdown_pct, trading_halted, halt_reason, updated_at
      ) VALUES (1, ?, ?, 0, ?, ?, ?, 0, 0, NULL, ?)`
    ).run(INITIAL_CAPITAL, INITIAL_CAPITAL, INITIAL_CAPITAL, todayUtc(), INITIAL_CAPITAL, now);
  }

  const existingRisk = db
    .prepare('SELECT id FROM risk_settings WHERE id = 1')
    .get();
  if (!existingRisk) {
    db.prepare(
      `INSERT INTO risk_settings (
        id, max_risk_per_trade_pct, max_daily_loss_pct, max_drawdown_pct,
        max_position_exposure_pct, max_simultaneous_positions, default_fee_pct,
        default_slippage_pct, theme, trader_name, price_alerts_enabled
      ) VALUES (1, 1.0, 3.0, 10.0, 20.0, 5, 0.1, 0.05, 'dark', 'Alex Mercer', 1)`
    ).run();
  }

  const equityCount = db
    .prepare('SELECT COUNT(*) as cnt FROM equity_history')
    .get() as { cnt: number };
  if (equityCount.cnt === 0) {
    db.prepare(
      `INSERT INTO equity_history (timestamp, equity, cash, holdings_value, unrealized_pnl, realized_pnl)
       VALUES (?, ?, ?, 0, 0, 0)`
    ).run(now, INITIAL_CAPITAL, INITIAL_CAPITAL);
  }

  seedBuiltinStrategies(now);

  const existingBot = db
    .prepare('SELECT id FROM bot_config WHERE id = 1')
    .get();
  if (!existingBot) {
    db.prepare(
      `INSERT INTO bot_config (
        id, status, strategy_id, strategy_name, pairs_json, interval_sec,
        max_position_pct, stop_loss_pct, take_profit_pct, total_trades, bot_pnl, started_at, last_tick_at
      ) VALUES (1, 'STOPPED', 'strat_ema_cross', 'EMA 20/50 Crossover', ?, 30, 10, 2.0, 4.0, 0, 0, NULL, NULL)`
    ).run(JSON.stringify(['BTC/USDT', 'ETH/USDT', 'SOL/USDT']));
  }

  const notifCount = db
    .prepare('SELECT COUNT(*) as cnt FROM notifications')
    .get() as { cnt: number };
  if (notifCount.cnt === 0) {
    createNotification({
      type: 'SIGNAL',
      title: 'Demo Account Initialized',
      message: 'Paper trading account funded with $100,000.00 virtual USD capital. Risk guards active.',
      symbol: null,
      severity: 'info',
    });
  }
}

function seedBuiltinStrategies(now: string): void {
  const builtins: StrategyConfig[] = [
    {
      id: 'strat_ema_cross',
      name: 'EMA 20/50 Crossover',
      type: 'EMA_CROSSOVER',
      description: 'Captures medium-term trend reversals when fast EMA crosses above or below slow EMA.',
      symbol: 'BTC/USDT',
      timeframe: '1h',
      params: { fastPeriod: 20, slowPeriod: 50 },
      entryRuleSummary: 'EMA(20) crosses above EMA(50) on closed candle',
      exitRuleSummary: 'EMA(20) crosses below EMA(50) or SL/TP triggered',
      stopLossPct: 2.0,
      takeProfitPct: 4.5,
      positionSizePct: 12,
      isBuiltin: true,
      createdAt: now,
    },
    {
      id: 'strat_rsi_rev',
      name: 'RSI Reversal',
      type: 'RSI_REVERSAL',
      description: 'Mean-reversion strategy entering oversold bounces and exiting overbought exhaustion.',
      symbol: 'ETH/USDT',
      timeframe: '15m',
      params: { period: 14, oversold: 30, overbought: 70 },
      entryRuleSummary: 'RSI(14) crosses up through oversold threshold (30)',
      exitRuleSummary: 'RSI(14) reaches overbought (70) or SL/TP hit',
      stopLossPct: 1.8,
      takeProfitPct: 3.6,
      positionSizePct: 10,
      isBuiltin: true,
      createdAt: now,
    },
    {
      id: 'strat_macd_cross',
      name: 'MACD Crossover',
      type: 'MACD_CROSSOVER',
      description: 'Momentum trend-following using MACD line and Signal line crossovers with positive histogram.',
      symbol: 'SOL/USDT',
      timeframe: '1h',
      params: { fast: 12, slow: 26, signal: 9 },
      entryRuleSummary: 'MACD line crosses above Signal line with expanding histogram',
      exitRuleSummary: 'MACD line crosses below Signal line or SL/TP hit',
      stopLossPct: 2.5,
      takeProfitPct: 5.0,
      positionSizePct: 10,
      isBuiltin: true,
      createdAt: now,
    },
    {
      id: 'strat_bb_rev',
      name: 'Bollinger Band Reversal',
      type: 'BOLLINGER_REVERSAL',
      description: 'Volatility envelope mean-reversion buying lower band re-entries and trimming at upper band.',
      symbol: 'BNB/USDT',
      timeframe: '1h',
      params: { period: 20, stdDev: 2 },
      entryRuleSummary: 'Price closes back inside Lower Bollinger Band after touch',
      exitRuleSummary: 'Price reaches Upper Bollinger Band or SL/TP hit',
      stopLossPct: 2.0,
      takeProfitPct: 4.0,
      positionSizePct: 10,
      isBuiltin: true,
      createdAt: now,
    },
    {
      id: 'strat_vwap',
      name: 'VWAP Institutional Pullback',
      type: 'VWAP_STRATEGY',
      description: 'Buys disciplined reclaims above rolling VWAP and exits when price breaks below VWAP support.',
      symbol: 'BTC/USDT',
      timeframe: '15m',
      params: { lookback: 24, deviationPct: 0.3 },
      entryRuleSummary: 'Close crosses above rolling VWAP + 0.3% buffer with positive candle',
      exitRuleSummary: 'Close breaks below rolling VWAP or SL/TP hit',
      stopLossPct: 1.5,
      takeProfitPct: 3.5,
      positionSizePct: 12,
      isBuiltin: true,
      createdAt: now,
    },
    {
      id: 'strat_momentum',
      name: 'Momentum Breakout',
      type: 'MOMENTUM_BREAKOUT',
      description: 'Captures range expansion breakouts above N-period highs backed by above-average volume.',
      symbol: 'AVAX/USDT',
      timeframe: '4h',
      params: { lookback: 20, volumeMult: 1.3 },
      entryRuleSummary: 'Close > 20-bar high with volume >= 1.3x 20-bar average',
      exitRuleSummary: 'Close < 10-bar low or SL/TP hit',
      stopLossPct: 2.5,
      takeProfitPct: 6.0,
      positionSizePct: 10,
      isBuiltin: true,
      createdAt: now,
    },
    {
      id: 'strat_multi_conf',
      name: 'Multi-Indicator Confirmation',
      type: 'MULTI_INDICATOR',
      description: 'High-conviction confluence requiring EMA trend alignment, healthy RSI, and bullish MACD.',
      symbol: 'ETH/USDT',
      timeframe: '1h',
      params: { emaFast: 20, emaSlow: 50, rsiMin: 45, rsiMax: 68 },
      entryRuleSummary: 'Price > EMA(20) > EMA(50), RSI between 45–68, and MACD > Signal',
      exitRuleSummary: 'EMA(20) < EMA(50) or MACD bearish cross with RSI > 72',
      stopLossPct: 2.0,
      takeProfitPct: 5.0,
      positionSizePct: 15,
      isBuiltin: true,
      createdAt: now,
    },
    {
      id: 'strat_ai_assisted',
      name: 'AI-Assisted Strategy Analysis',
      type: 'AI_ASSISTED',
      description: 'Combines deterministic multi-factor scoring (EMA + VWAP + RSI + ATR volatility filter) with Gemini AI validation.',
      symbol: 'BTC/USDT',
      timeframe: '1h',
      params: { emaFast: 20, emaSlow: 50, rsiPeriod: 14, atrFilterMult: 1.0 },
      entryRuleSummary: 'Composite quant score >= +2 with Price > VWAP & EMA(20) > EMA(50)',
      exitRuleSummary: 'Composite quant score <= -2 or SL/TP triggered',
      stopLossPct: 2.0,
      takeProfitPct: 4.5,
      positionSizePct: 10,
      isBuiltin: true,
      createdAt: now,
    },
  ];

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO strategies (
      id, name, type, description, symbol, timeframe, params_json,
      entry_rule_summary, exit_rule_summary, stop_loss_pct, take_profit_pct,
      position_size_pct, is_builtin, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const s of builtins) {
    insertStmt.run(
      s.id,
      s.name,
      s.type,
      s.description,
      s.symbol,
      s.timeframe,
      JSON.stringify(s.params),
      s.entryRuleSummary,
      s.exitRuleSummary,
      s.stopLossPct,
      s.takeProfitPct,
      s.positionSizePct,
      1,
      s.createdAt
    );
  }
}

export function createNotification(input: {
  type: AppNotification['type'];
  title: string;
  message: string;
  symbol: string | null;
  severity: AppNotification['severity'];
}): AppNotification {
  const id = `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO notifications (id, type, title, message, symbol, severity, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(id, input.type, input.title, input.message, input.symbol, input.severity, createdAt);

  return {
    id,
    type: input.type,
    title: input.title,
    message: input.message,
    symbol: input.symbol,
    severity: input.severity,
    isRead: false,
    createdAt,
  };
}

export function getRiskSettings(): RiskSettings {
  const row = db.prepare('SELECT * FROM risk_settings WHERE id = 1').get() as Record<string, unknown>;
  return {
    maxRiskPerTradePct: Number(row.max_risk_per_trade_pct),
    maxDailyLossPct: Number(row.max_daily_loss_pct),
    maxDrawdownPct: Number(row.max_drawdown_pct),
    maxPositionExposurePct: Number(row.max_position_exposure_pct),
    maxSimultaneousPositions: Number(row.max_simultaneous_positions),
    defaultFeePct: Number(row.default_fee_pct),
    defaultSlippagePct: Number(row.default_slippage_pct),
    theme: row.theme === 'light' ? 'light' : 'dark',
    traderName: String(row.trader_name || 'Alex Mercer'),
    priceAlertsEnabled: Number(row.price_alerts_enabled) === 1,
  };
}

export function updateRiskSettings(patch: Partial<RiskSettings>): RiskSettings {
  const current = getRiskSettings();
  const next: RiskSettings = { ...current, ...patch };
  db.prepare(
    `UPDATE risk_settings SET
      max_risk_per_trade_pct = ?,
      max_daily_loss_pct = ?,
      max_drawdown_pct = ?,
      max_position_exposure_pct = ?,
      max_simultaneous_positions = ?,
      default_fee_pct = ?,
      default_slippage_pct = ?,
      theme = ?,
      trader_name = ?,
      price_alerts_enabled = ?
    WHERE id = 1`
  ).run(
    next.maxRiskPerTradePct,
    next.maxDailyLossPct,
    next.maxDrawdownPct,
    next.maxPositionExposurePct,
    next.maxSimultaneousPositions,
    next.defaultFeePct,
    next.defaultSlippagePct,
    next.theme,
    next.traderName,
    next.priceAlertsEnabled ? 1 : 0
  );
  return getRiskSettings();
}

export function getBotConfig(): BotConfig {
  const row = db.prepare('SELECT * FROM bot_config WHERE id = 1').get() as Record<string, unknown>;
  return {
    status: (row.status as BotConfig['status']) || 'STOPPED',
    strategyId: String(row.strategy_id),
    strategyName: String(row.strategy_name),
    pairs: JSON.parse(String(row.pairs_json)) as TradingPair[],
    intervalSec: Number(row.interval_sec),
    maxPositionPct: Number(row.max_position_pct),
    stopLossPct: Number(row.stop_loss_pct),
    takeProfitPct: Number(row.take_profit_pct),
    totalTrades: Number(row.total_trades),
    botPnl: Number(row.bot_pnl),
    startedAt: row.started_at ? String(row.started_at) : null,
    lastTickAt: row.last_tick_at ? String(row.last_tick_at) : null,
  };
}

export function resetDemoAccount(): void {
  const now = new Date().toISOString();
  const txn = db.transaction(() => {
    db.prepare('DELETE FROM holdings').run();
    db.prepare('DELETE FROM orders').run();
    db.prepare('DELETE FROM trade_journal').run();
    db.prepare('DELETE FROM equity_history').run();
    db.prepare('DELETE FROM bot_logs').run();
    db.prepare('DELETE FROM notifications').run();
    db.prepare('DELETE FROM price_alerts').run();
    db.prepare('DELETE FROM ai_messages').run();
    db.prepare('DELETE FROM backtest_runs').run();

    db.prepare(
      `UPDATE account_state SET
        initial_capital = ?,
        available_cash = ?,
        realized_pnl = 0,
        daily_start_equity = ?,
        daily_reset_date = ?,
        peak_equity = ?,
        max_drawdown_pct = 0,
        trading_halted = 0,
        halt_reason = NULL,
        updated_at = ?
      WHERE id = 1`
    ).run(INITIAL_CAPITAL, INITIAL_CAPITAL, INITIAL_CAPITAL, todayUtc(), INITIAL_CAPITAL, now);

    db.prepare(
      `UPDATE bot_config SET
        status = 'STOPPED',
        total_trades = 0,
        bot_pnl = 0,
        started_at = NULL,
        last_tick_at = NULL
      WHERE id = 1`
    ).run();

    db.prepare(
      `INSERT INTO equity_history (timestamp, equity, cash, holdings_value, unrealized_pnl, realized_pnl)
       VALUES (?, ?, ?, 0, 0, 0)`
    ).run(now, INITIAL_CAPITAL, INITIAL_CAPITAL);

    createNotification({
      type: 'SIGNAL',
      title: 'Demo Account Reset',
      message: 'Virtual balance restored to $100,000.00 USD. All demo orders, holdings, and logs cleared.',
      symbol: null,
      severity: 'info',
    });
  });

  txn();
}
