import type {
  BacktestEquityPoint,
  BacktestResult,
  BacktestTrade,
  StrategyConfig,
  Timeframe,
  TradingPair,
} from '../shared/types.ts';
import { db } from './db.ts';
import { marketData } from './marketData.ts';
import { evaluateStrategySignal, getStrategyById } from './strategyEngine.ts';

export interface RunBacktestInput {
  symbol: TradingPair;
  timeframe: Timeframe;
  strategyId: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  initialCapital: number;
  feePct: number;
  slippagePct: number;
}

export async function runHistoricalBacktest(
  input: RunBacktestInput
): Promise<BacktestResult> {
  const strategy: StrategyConfig | null = getStrategyById(input.strategyId);
  if (!strategy) {
    throw new Error('Selected strategy was not found.');
  }

  const startMs = new Date(`${input.startDate}T00:00:00Z`).getTime();
  const endMs = new Date(`${input.endDate}T23:59:59Z`).getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    throw new Error('Invalid historical date range.');
  }

  const initialCapital = Math.max(100, Number(input.initialCapital) || 100000);
  const feePct = Math.max(0, Number(input.feePct));
  const slippagePct = Math.max(0, Number(input.slippagePct));

  const { candles, dataSource } = await marketData.getCandles(
    input.symbol,
    input.timeframe,
    500,
    startMs,
    endMs
  );

  if (candles.length < 40) {
    throw new Error(
      `Insufficient historical candles (${candles.length}) for this timeframe & date range. Try a wider date range or shorter timeframe.`
    );
  }

  let cash = initialCapital;
  let positionQty = 0;
  let positionCostBasis = 0;
  let entryPrice = 0;
  let entryTime = 0;
  let entryFee = 0;
  let stopLossPrice = 0;
  let takeProfitPrice = 0;
  let peakEquity = initialCapital;
  let maxDrawdownPct = 0;

  const trades: BacktestTrade[] = [];
  const equityCurve: BacktestEquityPoint[] = [];
  const barReturns: number[] = [];
  let prevEquity = initialCapital;

  const warmup = 35;

  for (let i = warmup; i < candles.length - 1; i++) {
    const bar = candles[i];
    const nextBar = candles[i + 1];

    // 1. Check intrabar Stop-Loss / Take-Profit on current bar if holding
    if (positionQty > 0) {
      let exitTriggered = false;
      let rawExitPrice = 0;
      let exitReason = '';

      // Conservative institutional rule: check stop-loss before take-profit if both could occur in same bar
      if (stopLossPrice > 0 && bar.low <= stopLossPrice) {
        exitTriggered = true;
        rawExitPrice = stopLossPrice * (1 - slippagePct / 100);
        exitReason = 'Stop-Loss';
      } else if (takeProfitPrice > 0 && bar.high >= takeProfitPrice) {
        exitTriggered = true;
        rawExitPrice = takeProfitPrice * (1 - slippagePct / 100);
        exitReason = 'Take-Profit';
      }

      if (exitTriggered) {
        const proceeds = positionQty * rawExitPrice;
        const exitFee = proceeds * (feePct / 100);
        const netProceeds = proceeds - exitFee;
        const pnl = proceeds - positionCostBasis - exitFee;
        const returnPct = positionCostBasis > 0 ? (pnl / positionCostBasis) * 100 : 0;

        cash += netProceeds;
        trades.push({
          tradeNumber: trades.length + 1,
          side: 'LONG',
          entryTime,
          exitTime: bar.time,
          entryPrice,
          exitPrice: rawExitPrice,
          quantity: positionQty,
          fees: Number((entryFee + exitFee).toFixed(4)),
          pnl: Number(pnl.toFixed(2)),
          returnPct: Number(returnPct.toFixed(2)),
          exitReason,
        });

        positionQty = 0;
        positionCostBasis = 0;
      }
    }

    // 2. Evaluate strategy strictly on closed candles [0..i] (zero look-ahead bias)
    const slice = candles.slice(0, i + 1);
    const evalRes = evaluateStrategySignal(strategy, slice);

    // Execute any signal at NEXT bar's open (prevents look-ahead bias)
    if (positionQty === 0 && evalRes.signal === 'BUY') {
      const allocPct = Math.min(Math.max(strategy.positionSizePct, 1), 95) / 100;
      const targetSpend = cash * allocPct;
      const execPrice = nextBar.open * (1 + slippagePct / 100);
      const fee = targetSpend * (feePct / 100);
      const notional = targetSpend - fee;
      if (notional > 10 && execPrice > 0) {
        positionQty = notional / execPrice;
        positionCostBasis = notional + fee;
        entryPrice = execPrice;
        entryTime = nextBar.time;
        entryFee = fee;
        cash -= notional + fee;
        stopLossPrice = execPrice * (1 - strategy.stopLossPct / 100);
        takeProfitPrice = execPrice * (1 + strategy.takeProfitPct / 100);
      }
    } else if (positionQty > 0 && evalRes.signal === 'SELL') {
      const execPrice = nextBar.open * (1 - slippagePct / 100);
      const proceeds = positionQty * execPrice;
      const exitFee = proceeds * (feePct / 100);
      const pnl = proceeds - positionCostBasis - exitFee;
      const returnPct = positionCostBasis > 0 ? (pnl / positionCostBasis) * 100 : 0;

      cash += proceeds - exitFee;
      trades.push({
        tradeNumber: trades.length + 1,
        side: 'LONG',
        entryTime,
        exitTime: nextBar.time,
        entryPrice,
        exitPrice: execPrice,
        quantity: positionQty,
        fees: Number((entryFee + exitFee).toFixed(4)),
        pnl: Number(pnl.toFixed(2)),
        returnPct: Number(returnPct.toFixed(2)),
        exitReason: evalRes.reason,
      });

      positionQty = 0;
      positionCostBasis = 0;
    }

    const markEquity = cash + positionQty * bar.close;
    peakEquity = Math.max(peakEquity, markEquity);
    const ddPct = peakEquity > 0 ? ((peakEquity - markEquity) / peakEquity) * 100 : 0;
    maxDrawdownPct = Math.max(maxDrawdownPct, ddPct);

    if (prevEquity > 0) {
      barReturns.push((markEquity - prevEquity) / prevEquity);
    }
    prevEquity = markEquity;

    equityCurve.push({
      time: bar.time,
      equity: Number(markEquity.toFixed(2)),
      drawdownPct: Number(ddPct.toFixed(2)),
    });
  }

  // Close any open position on final bar close for accurate accounting
  const finalBar = candles[candles.length - 1];
  if (positionQty > 0) {
    const execPrice = finalBar.close * (1 - slippagePct / 100);
    const proceeds = positionQty * execPrice;
    const exitFee = proceeds * (feePct / 100);
    const pnl = proceeds - positionCostBasis - exitFee;
    const returnPct = positionCostBasis > 0 ? (pnl / positionCostBasis) * 100 : 0;
    cash += proceeds - exitFee;
    trades.push({
      tradeNumber: trades.length + 1,
      side: 'LONG',
      entryTime,
      exitTime: finalBar.time,
      entryPrice,
      exitPrice: execPrice,
      quantity: positionQty,
      fees: Number((entryFee + exitFee).toFixed(4)),
      pnl: Number(pnl.toFixed(2)),
      returnPct: Number(returnPct.toFixed(2)),
      exitReason: 'End of Backtest Window',
    });
    positionQty = 0;
  }

  const finalEquity = cash;
  const netProfit = Number((finalEquity - initialCapital).toFixed(2));
  const totalReturnPct = Number((((finalEquity - initialCapital) / initialCapital) * 100).toFixed(2));
  const winningTrades = trades.filter((t) => t.pnl > 0);
  const losingTrades = trades.filter((t) => t.pnl <= 0);
  const winRatePct = trades.length > 0 ? Number(((winningTrades.length / trades.length) * 100).toFixed(2)) : 0;

  const grossProfit = winningTrades.reduce((a, b) => a + b.pnl, 0);
  const grossLoss = Math.abs(losingTrades.reduce((a, b) => a + b.pnl, 0));
  const profitFactor =
    grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : grossProfit > 0 ? 99.9 : 0;

  const avgWinningTrade =
    winningTrades.length > 0 ? Number((grossProfit / winningTrades.length).toFixed(2)) : 0;
  const avgLosingTrade =
    losingTrades.length > 0 ? Number((-grossLoss / losingTrades.length).toFixed(2)) : 0;

  // Sharpe Ratio (annualized from bar returns)
  let sharpeRatio = 0;
  if (barReturns.length > 2) {
    const mean = barReturns.reduce((a, b) => a + b, 0) / barReturns.length;
    const variance =
      barReturns.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / barReturns.length;
    const std = Math.sqrt(variance);
    const periodsPerYear =
      input.timeframe === '1d'
        ? 365
        : input.timeframe === '4h'
          ? 2190
          : input.timeframe === '1h'
            ? 8760
            : 252;
    sharpeRatio = std > 0 ? Number(((mean / std) * Math.sqrt(periodsPerYear)).toFixed(2)) : 0;
  }

  const id = `bt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = new Date().toISOString();

  const result: BacktestResult = {
    id,
    symbol: input.symbol,
    timeframe: input.timeframe,
    strategyId: strategy.id,
    strategyName: strategy.name,
    startDate: input.startDate,
    endDate: input.endDate,
    initialCapital,
    feePct,
    slippagePct,
    totalReturnPct,
    netProfit,
    winRatePct,
    numTrades: trades.length,
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    profitFactor,
    sharpeRatio,
    avgWinningTrade,
    avgLosingTrade,
    dataSource,
    equityCurve,
    trades,
    createdAt,
  };

  db.prepare(
    `INSERT INTO backtest_runs (
      id, symbol, timeframe, strategy_id, strategy_name, start_date, end_date,
      initial_capital, fee_pct, slippage_pct, total_return_pct, net_profit,
      win_rate_pct, num_trades, max_drawdown_pct, profit_factor, sharpe_ratio,
      avg_winning_trade, avg_losing_trade, data_source, equity_curve_json, trades_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    result.id,
    result.symbol,
    result.timeframe,
    result.strategyId,
    result.strategyName,
    result.startDate,
    result.endDate,
    result.initialCapital,
    result.feePct,
    result.slippagePct,
    result.totalReturnPct,
    result.netProfit,
    result.winRatePct,
    result.numTrades,
    result.maxDrawdownPct,
    result.profitFactor,
    result.sharpeRatio,
    result.avgWinningTrade,
    result.avgLosingTrade,
    result.dataSource,
    JSON.stringify(result.equityCurve),
    JSON.stringify(result.trades),
    result.createdAt
  );

  return result;
}

export function listBacktestRuns(): BacktestResult[] {
  const rows = db
    .prepare('SELECT * FROM backtest_runs ORDER BY created_at DESC LIMIT 20')
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    symbol: String(r.symbol) as TradingPair,
    timeframe: String(r.timeframe) as Timeframe,
    strategyId: String(r.strategy_id),
    strategyName: String(r.strategy_name),
    startDate: String(r.start_date),
    endDate: String(r.end_date),
    initialCapital: Number(r.initial_capital),
    feePct: Number(r.fee_pct),
    slippagePct: Number(r.slippage_pct),
    totalReturnPct: Number(r.total_return_pct),
    netProfit: Number(r.net_profit),
    winRatePct: Number(r.win_rate_pct),
    numTrades: Number(r.num_trades),
    maxDrawdownPct: Number(r.max_drawdown_pct),
    profitFactor: Number(r.profit_factor),
    sharpeRatio: Number(r.sharpe_ratio),
    avgWinningTrade: Number(r.avg_winning_trade),
    avgLosingTrade: Number(r.avg_losing_trade),
    dataSource: String(r.data_source) as BacktestResult['dataSource'],
    equityCurve: JSON.parse(String(r.equity_curve_json)) as BacktestEquityPoint[],
    trades: JSON.parse(String(r.trades_json)) as BacktestTrade[],
    createdAt: String(r.created_at),
  }));
}
