import { db, createNotification, getRiskSettings } from './db.ts';
import { marketData } from './marketData.ts';
import type { AccountState, Holding, TradingPair } from '../shared/types.ts';

function roundUsd(val: number): number {
  return Math.round(val * 10000) / 10000;
}

export function getAccountSnapshot(): {
  account: AccountState;
  holdings: Holding[];
} {
  const row = db.prepare('SELECT * FROM account_state WHERE id = 1').get() as Record<string, unknown>;
  const holdingRows = db.prepare('SELECT * FROM holdings WHERE quantity > 0').all() as Array<
    Record<string, unknown>
  >;

  const today = new Date().toISOString().slice(0, 10);
  let dailyStartEquity = Number(row.daily_start_equity);
  let dailyResetDate = String(row.daily_reset_date);

  let holdingsValue = 0;
  let totalCostBasis = 0;

  const rawHoldings = holdingRows.map((h) => {
    const symbol = String(h.symbol) as TradingPair;
    const quantity = Number(h.quantity);
    const avgEntryPrice = Number(h.avg_entry_price);
    const costBasis = Number(h.cost_basis);
    const ticker = marketData.getTicker(symbol);
    const currentPrice = ticker.price;
    const marketValue = roundUsd(quantity * currentPrice);
    const unrealizedPnl = roundUsd(marketValue - costBasis);
    const unrealizedPnlPct = costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0;

    holdingsValue += marketValue;
    totalCostBasis += costBasis;

    return {
      symbol,
      quantity,
      avgEntryPrice,
      costBasis,
      currentPrice,
      marketValue,
      unrealizedPnl,
      unrealizedPnlPct,
      allocationPct: 0,
      stopLoss: h.stop_loss !== null ? Number(h.stop_loss) : null,
      takeProfit: h.take_profit !== null ? Number(h.take_profit) : null,
      updatedAt: String(h.updated_at),
    };
  });

  const availableCash = Number(row.available_cash);
  const initialCapital = Number(row.initial_capital);
  const realizedPnl = Number(row.realized_pnl);
  const totalEquity = roundUsd(availableCash + holdingsValue);
  const unrealizedPnl = roundUsd(holdingsValue - totalCostBasis);

  // Roll daily baseline on UTC day boundary
  if (dailyResetDate !== today) {
    dailyStartEquity = totalEquity;
    dailyResetDate = today;
    db.prepare(
      'UPDATE account_state SET daily_start_equity = ?, daily_reset_date = ? WHERE id = 1'
    ).run(dailyStartEquity, dailyResetDate);
  }

  let peakEquity = Math.max(Number(row.peak_equity), totalEquity);
  const currentDrawdownPct =
    peakEquity > 0 ? Math.max(0, ((peakEquity - totalEquity) / peakEquity) * 100) : 0;
  const maxDrawdownPct = Math.max(Number(row.max_drawdown_pct), currentDrawdownPct);

  if (peakEquity > Number(row.peak_equity) || maxDrawdownPct > Number(row.max_drawdown_pct)) {
    db.prepare(
      'UPDATE account_state SET peak_equity = ?, max_drawdown_pct = ? WHERE id = 1'
    ).run(peakEquity, maxDrawdownPct);
  }

  const todaysPnl = roundUsd(totalEquity - dailyStartEquity);
  const dailyPnlPct = dailyStartEquity > 0 ? (todaysPnl / dailyStartEquity) * 100 : 0;
  const totalReturnPct = initialCapital > 0 ? ((totalEquity - initialCapital) / initialCapital) * 100 : 0;

  const closedTrades = db
    .prepare("SELECT realized_pnl FROM trade_journal WHERE status = 'CLOSED'")
    .all() as Array<{ realized_pnl: number }>;
  const wins = closedTrades.filter((t) => Number(t.realized_pnl) > 0).length;
  const winRatePct = closedTrades.length > 0 ? (wins / closedTrades.length) * 100 : 0;

  const holdings: Holding[] = rawHoldings.map((h) => ({
    ...h,
    allocationPct: totalEquity > 0 ? Number(((h.marketValue / totalEquity) * 100).toFixed(2)) : 0,
  }));

  const account: AccountState = {
    initialCapital,
    availableCash: roundUsd(availableCash),
    holdingsValue: roundUsd(holdingsValue),
    totalEquity,
    unrealizedPnl,
    realizedPnl: roundUsd(realizedPnl),
    todaysPnl,
    totalReturnPct: Number(totalReturnPct.toFixed(2)),
    winRatePct: Number(winRatePct.toFixed(2)),
    activePositionsCount: holdings.length,
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    currentDrawdownPct: Number(currentDrawdownPct.toFixed(2)),
    dailyPnlPct: Number(dailyPnlPct.toFixed(2)),
    dailyStartEquity,
    peakEquity,
    tradingHalted: Number(row.trading_halted) === 1,
    haltReason: row.halt_reason ? String(row.halt_reason) : null,
    updatedAt: String(row.updated_at),
  };

  return { account, holdings };
}

export interface RiskCheckResult {
  allowed: boolean;
  reason?: string;
}

export function evaluateAndEnforcePortfolioRisk(): AccountState {
  const { account } = getAccountSnapshot();
  const settings = getRiskSettings();

  if (!account.tradingHalted) {
    if (account.dailyPnlPct <= -settings.maxDailyLossPct) {
      const reason = `Daily loss limit breached (${account.dailyPnlPct.toFixed(2)}% <= -${settings.maxDailyLossPct}%). New entries halted.`;
      db.prepare('UPDATE account_state SET trading_halted = 1, halt_reason = ? WHERE id = 1').run(reason);
      createNotification({
        type: 'RISK_HALT',
        title: 'Trading Halted: Daily Loss Limit',
        message: reason,
        symbol: null,
        severity: 'error',
      });
      return { ...account, tradingHalted: true, haltReason: reason };
    }

    if (account.currentDrawdownPct >= settings.maxDrawdownPct) {
      const reason = `Maximum portfolio drawdown breached (${account.currentDrawdownPct.toFixed(2)}% >= ${settings.maxDrawdownPct}%). New entries halted.`;
      db.prepare('UPDATE account_state SET trading_halted = 1, halt_reason = ? WHERE id = 1').run(reason);
      createNotification({
        type: 'RISK_HALT',
        title: 'Trading Halted: Max Drawdown',
        message: reason,
        symbol: null,
        severity: 'error',
      });
      return { ...account, tradingHalted: true, haltReason: reason };
    }
  }

  return account;
}

export function validateOrderRisk(params: {
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  quantity: number;
  estimatedExecPrice: number;
  feePct: number;
  stopLoss: number | null;
}): RiskCheckResult {
  if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
    return { allowed: false, reason: 'Order quantity must be greater than zero.' };
  }
  if (!Number.isFinite(params.estimatedExecPrice) || params.estimatedExecPrice <= 0) {
    return { allowed: false, reason: 'Order execution price must be greater than zero.' };
  }

  const account = evaluateAndEnforcePortfolioRisk();
  const { holdings } = getAccountSnapshot();
  const settings = getRiskSettings();
  const existingHolding = holdings.find((h) => h.symbol === params.symbol);

  if (params.side === 'SELL') {
    if (!existingHolding || existingHolding.quantity + 1e-10 < params.quantity) {
      return {
        allowed: false,
        reason: `Insufficient ${params.symbol} holdings. Available: ${existingHolding ? existingHolding.quantity.toFixed(6) : '0'}, Requested: ${params.quantity}.`,
      };
    }
    return { allowed: true };
  }

  // BUY validations
  if (account.tradingHalted) {
    return {
      allowed: false,
      reason: account.haltReason || 'Trading is currently halted by Risk Management.',
    };
  }

  const notional = params.quantity * params.estimatedExecPrice;
  const estimatedFee = notional * (params.feePct / 100);
  const totalCashNeeded = notional + estimatedFee;

  if (totalCashNeeded > account.availableCash + 1e-6) {
    return {
      allowed: false,
      reason: `Insufficient virtual cash. Required $${totalCashNeeded.toFixed(2)} (incl. $${estimatedFee.toFixed(2)} fee), available $${account.availableCash.toFixed(2)}.`,
    };
  }

  // Simultaneous positions limit
  if (!existingHolding && holdings.length >= settings.maxSimultaneousPositions) {
    return {
      allowed: false,
      reason: `Maximum simultaneous positions limit (${settings.maxSimultaneousPositions}) reached. Close a position first.`,
    };
  }

  // Max position exposure check
  const existingValue = existingHolding ? existingHolding.marketValue : 0;
  const projectedExposurePct =
    account.totalEquity > 0 ? ((existingValue + notional) / account.totalEquity) * 100 : 100;

  if (projectedExposurePct > settings.maxPositionExposurePct + 0.01) {
    const maxUsd = (settings.maxPositionExposurePct / 100) * account.totalEquity - existingValue;
    return {
      allowed: false,
      reason: `Position exposure (${projectedExposurePct.toFixed(1)}%) exceeds ${settings.maxPositionExposurePct}% limit. Max additional allocation: $${Math.max(0, maxUsd).toFixed(2)}.`,
    };
  }

  // Stop-loss validation & max risk per trade check
  if (params.stopLoss !== null) {
    if (params.stopLoss <= 0 || params.stopLoss >= params.estimatedExecPrice) {
      return {
        allowed: false,
        reason: `Invalid stop-loss ($${params.stopLoss}). For a BUY order, stop-loss must be below entry price ($${params.estimatedExecPrice.toFixed(2)}).`,
      };
    }
    const riskUsd = params.quantity * (params.estimatedExecPrice - params.stopLoss);
    const riskPct = account.totalEquity > 0 ? (riskUsd / account.totalEquity) * 100 : 100;
    if (riskPct > settings.maxRiskPerTradePct + 0.01) {
      const maxRiskUsd = (settings.maxRiskPerTradePct / 100) * account.totalEquity;
      return {
        allowed: false,
        reason: `Trade risk ($${riskUsd.toFixed(2)} / ${riskPct.toFixed(2)}%) exceeds max risk per trade (${settings.maxRiskPerTradePct}% = $${maxRiskUsd.toFixed(2)}). Reduce size or tighten stop-loss.`,
      };
    }
  }

  return { allowed: true };
}

export function setTradingHalt(halted: boolean, reason: string | null): AccountState {
  db.prepare('UPDATE account_state SET trading_halted = ?, halt_reason = ? WHERE id = 1').run(
    halted ? 1 : 0,
    halted ? reason || 'Manual emergency halt enabled by trader.' : null
  );
  createNotification({
    type: halted ? 'RISK_HALT' : 'RISK_WARNING',
    title: halted ? 'Manual Trading Halt Activated' : 'Trading Resumed',
    message: halted
      ? reason || 'New BUY orders are suspended until risk halt is lifted.'
      : 'Risk halt lifted. Demo order execution is re-enabled.',
    symbol: null,
    severity: halted ? 'warning' : 'info',
  });
  return getAccountSnapshot().account;
}
