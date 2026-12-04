import { marketData } from './marketData.ts';
import type {
  AccountState,
  Holding,
  OrderRecord,
  RiskSettings,
  TradingPair,
} from '../shared/types.ts';

function roundUsd(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function roundQty(v: number): number {
  return Math.round(v * 100000000) / 100000000;
}

export interface ServerOrderPayload {
  clientOrderId: string;
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  quantity: number;
  limitPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  strategyName?: string;
  reason?: string;
  accountSnapshot: {
    availableCash: number;
    realizedPnl: number;
    dailyStartEquity: number;
    peakEquity: number;
    maxDrawdownPct: number;
    tradingHalted: boolean;
    haltReason: string | null;
  };
  holdings: Array<{
    symbol: TradingPair;
    quantity: number;
    avgEntryPrice: number;
    costBasis: number;
    stopLoss: number | null;
    takeProfit: number | null;
  }>;
  riskSettings: RiskSettings;
}

export interface ComputedOrderExecution {
  order: OrderRecord;
  nextAccountFields: {
    availableCash: number;
    realizedPnl: number;
    peakEquity: number;
    maxDrawdownPct: number;
    tradingHalted: boolean;
    haltReason: string | null;
  };
  holdingMutation:
    | {
        action: 'UPSERT';
        symbol: TradingPair;
        quantity: number;
        avgEntryPrice: number;
        costBasis: number;
        stopLoss: number | null;
        takeProfit: number | null;
      }
    | {
        action: 'DELETE';
        symbol: TradingPair;
      }
    | null;
  journalMutation:
    | {
        action: 'CREATE_OPEN';
        id: string;
        symbol: TradingPair;
        entryPrice: number;
        quantity: number;
        fees: number;
        strategy: string;
        entryReason: string;
        entryDate: string;
      }
    | {
        action: 'SETTLE_SELL';
        symbol: TradingPair;
        exitPrice: number;
        quantity: number;
        exitFee: number;
        realizedPnl: number;
        exitDate: string;
        exitReason: string;
        strategyName: string;
        allocatedAvgEntry: number;
      }
    | null;
  equitySnapshot: {
    timestamp: string;
    equity: number;
    cash: number;
    holdingsValue: number;
    unrealizedPnl: number;
    realizedPnl: number;
  } | null;
  notification: {
    type: 'SIGNAL' | 'ORDER_FILLED' | 'RISK_HALT';
    title: string;
    message: string;
    symbol: string | null;
    severity: 'info' | 'success' | 'warning' | 'error';
  };
}

// Per-user idempotency cache (TTL 10 minutes) preventing duplicate order execution from retries/double-clicks
const processedClientOrderIds = new Map<string, { at: number; result: ComputedOrderExecution }>();

setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, v] of processedClientOrderIds.entries()) {
    if (v.at < cutoff) processedClientOrderIds.delete(k);
  }
}, 60 * 1000);

export function validateAndComputeOrder(
  uid: string,
  payload: ServerOrderPayload
): { ok: true; cached?: boolean; execution: ComputedOrderExecution } | { ok: false; error: string } {
  const idempKey = `${uid}:${payload.clientOrderId}`;
  const cached = processedClientOrderIds.get(idempKey);
  if (cached) {
    return { ok: true, cached: true, execution: cached.result };
  }

  const quantity = roundQty(Number(payload.quantity));
  const limitPrice = payload.limitPrice ? Number(payload.limitPrice) : null;
  const stopLoss = payload.stopLoss ? Number(payload.stopLoss) : null;
  const takeProfit = payload.takeProfit ? Number(payload.takeProfit) : null;
  const strategyName = (payload.strategyName || 'Manual Discretionary').slice(0, 120);
  const reason = (payload.reason || `${payload.type} ${payload.side} order`).slice(0, 400);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, error: 'Order quantity must be greater than zero.' };
  }
  if (payload.type === 'LIMIT' && (!limitPrice || !Number.isFinite(limitPrice) || limitPrice <= 0)) {
    return { ok: false, error: 'Limit orders require a positive limit price.' };
  }

  const ticker = marketData.getTicker(payload.symbol);
  if (!ticker || ticker.price <= 0) {
    return { ok: false, error: 'Market price unavailable for selected symbol.' };
  }

  // Re-evaluate live holdings & equity server-side
  let holdingsValue = 0;
  let totalCostBasis = 0;
  const liveHoldings: Holding[] = payload.holdings.map((h) => {
    const t = marketData.getTicker(h.symbol);
    const mv = roundUsd(h.quantity * t.price);
    const unrl = roundUsd(mv - h.costBasis);
    holdingsValue += mv;
    totalCostBasis += h.costBasis;
    return {
      symbol: h.symbol,
      quantity: h.quantity,
      avgEntryPrice: h.avgEntryPrice,
      costBasis: h.costBasis,
      currentPrice: t.price,
      marketValue: mv,
      unrealizedPnl: unrl,
      unrealizedPnlPct: h.costBasis > 0 ? (unrl / h.costBasis) * 100 : 0,
      allocationPct: 0,
      stopLoss: h.stopLoss,
      takeProfit: h.takeProfit,
      updatedAt: new Date().toISOString(),
    };
  });

  const availableCash = Math.max(0, Number(payload.accountSnapshot.availableCash));
  const totalEquity = roundUsd(availableCash + holdingsValue);
  const dailyStartEquity = Math.max(1, Number(payload.accountSnapshot.dailyStartEquity || 100000));
  const peakEquity = Math.max(Number(payload.accountSnapshot.peakEquity || 100000), totalEquity);
  const currentDrawdownPct = peakEquity > 0 ? Math.max(0, ((peakEquity - totalEquity) / peakEquity) * 100) : 0;
  const maxDrawdownPct = Math.max(Number(payload.accountSnapshot.maxDrawdownPct || 0), currentDrawdownPct);
  const dailyPnlPct = ((totalEquity - dailyStartEquity) / dailyStartEquity) * 100;

  let tradingHalted = Boolean(payload.accountSnapshot.tradingHalted);
  let haltReason = payload.accountSnapshot.haltReason;
  const rs = payload.riskSettings;

  // Enforce automatic daily loss and max drawdown halts
  if (!tradingHalted) {
    if (dailyPnlPct <= -rs.maxDailyLossPct) {
      tradingHalted = true;
      haltReason = `Daily loss limit breached (${dailyPnlPct.toFixed(2)}% <= -${rs.maxDailyLossPct}%). New entries halted.`;
    } else if (currentDrawdownPct >= rs.maxDrawdownPct) {
      tradingHalted = true;
      haltReason = `Maximum drawdown breached (${currentDrawdownPct.toFixed(2)}% >= ${rs.maxDrawdownPct}%). New entries halted.`;
    }
  }

  const existingHolding = liveHoldings.find((h) => h.symbol === payload.symbol);
  const slippagePct = payload.type === 'MARKET' ? rs.defaultSlippagePct : 0;
  const estimatedExecPrice =
    payload.type === 'LIMIT' && limitPrice
      ? limitPrice
      : payload.side === 'BUY'
        ? ticker.price * (1 + slippagePct / 100)
        : ticker.price * (1 - slippagePct / 100);

  if (payload.side === 'SELL') {
    if (!existingHolding || existingHolding.quantity + 1e-10 < quantity) {
      return {
        ok: false,
        error: `Insufficient ${payload.symbol} holdings. Available: ${existingHolding ? existingHolding.quantity.toFixed(6) : '0'}, Requested: ${quantity}.`,
      };
    }
  } else {
    if (tradingHalted) {
      return {
        ok: false,
        error: haltReason || 'Trading is halted by Risk Management.',
      };
    }
    if (takeProfit !== null && takeProfit <= estimatedExecPrice) {
      return {
        ok: false,
        error: `Take-profit ($${takeProfit}) must be above entry price ($${estimatedExecPrice.toFixed(2)}).`,
      };
    }
    const notional = quantity * estimatedExecPrice;
    const estFee = notional * (rs.defaultFeePct / 100);
    if (notional + estFee > availableCash + 1e-6) {
      return {
        ok: false,
        error: `Insufficient virtual cash. Required $${(notional + estFee).toFixed(2)}, available $${availableCash.toFixed(2)}.`,
      };
    }
    if (!existingHolding && liveHoldings.length >= rs.maxSimultaneousPositions) {
      return {
        ok: false,
        error: `Maximum simultaneous positions (${rs.maxSimultaneousPositions}) reached.`,
      };
    }
    const existingVal = existingHolding ? existingHolding.marketValue : 0;
    const projectedExposurePct = totalEquity > 0 ? ((existingVal + notional) / totalEquity) * 100 : 100;
    if (projectedExposurePct > rs.maxPositionExposurePct + 0.01) {
      return {
        ok: false,
        error: `Position exposure (${projectedExposurePct.toFixed(1)}%) exceeds ${rs.maxPositionExposurePct}% limit.`,
      };
    }
    if (stopLoss !== null) {
      if (stopLoss <= 0 || stopLoss >= estimatedExecPrice) {
        return {
          ok: false,
          error: `Invalid stop-loss ($${stopLoss}). Must be below entry price ($${estimatedExecPrice.toFixed(2)}).`,
        };
      }
      const riskUsd = quantity * (estimatedExecPrice - stopLoss);
      const riskPct = totalEquity > 0 ? (riskUsd / totalEquity) * 100 : 100;
      if (riskPct > rs.maxRiskPerTradePct + 0.01) {
        return {
          ok: false,
          error: `Trade stop risk (${riskPct.toFixed(2)}%) exceeds max risk per trade (${rs.maxRiskPerTradePct}%).`,
        };
      }
    }
  }

  const now = new Date().toISOString();
  const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const limitImmediatelyExecutable =
    payload.type === 'LIMIT' &&
    limitPrice !== null &&
    ((payload.side === 'BUY' && ticker.price <= limitPrice) ||
      (payload.side === 'SELL' && ticker.price >= limitPrice));

  // Pending limit order
  if (payload.type === 'LIMIT' && !limitImmediatelyExecutable) {
    const pendingOrder: OrderRecord = {
      id: orderId,
      symbol: payload.symbol,
      side: payload.side,
      type: 'LIMIT',
      status: 'PENDING',
      quantity,
      requestedPrice: ticker.price,
      limitPrice,
      filledPrice: null,
      fee: 0,
      slippageCost: 0,
      stopLoss,
      takeProfit,
      strategyName,
      reason,
      rejectionReason: null,
      createdAt: now,
      filledAt: null,
    };
    const execution: ComputedOrderExecution = {
      order: pendingOrder,
      nextAccountFields: {
        availableCash,
        realizedPnl: payload.accountSnapshot.realizedPnl,
        peakEquity,
        maxDrawdownPct,
        tradingHalted,
        haltReason,
      },
      holdingMutation: null,
      journalMutation: null,
      equitySnapshot: null,
      notification: {
        type: 'SIGNAL',
        title: `Limit ${payload.side} Placed: ${payload.symbol}`,
        message: `Pending ${quantity} ${payload.symbol} @ $${limitPrice!.toLocaleString()}.`,
        symbol: payload.symbol,
        severity: 'info',
      },
    };
    processedClientOrderIds.set(idempKey, { at: Date.now(), result: execution });
    return { ok: true, execution };
  }

  // Immediate fill calculation
  const execPrice = roundUsd(estimatedExecPrice);
  const notional = roundUsd(quantity * execPrice);
  const fee = roundUsd(notional * (rs.defaultFeePct / 100));
  const slippageCost = roundUsd(Math.abs(execPrice - ticker.price) * quantity);

  const filledOrder: OrderRecord = {
    id: orderId,
    symbol: payload.symbol,
    side: payload.side,
    type: payload.type,
    status: 'FILLED',
    quantity,
    requestedPrice: ticker.price,
    limitPrice,
    filledPrice: execPrice,
    fee,
    slippageCost,
    stopLoss,
    takeProfit,
    strategyName,
    reason,
    rejectionReason: null,
    createdAt: now,
    filledAt: now,
  };

  let nextCash = availableCash;
  let nextRealizedPnl = payload.accountSnapshot.realizedPnl;
  let nextHoldingsVal = holdingsValue;
  let nextCostBasisTotal = totalCostBasis;
  let holdingMutation: ComputedOrderExecution['holdingMutation'] = null;
  let journalMutation: ComputedOrderExecution['journalMutation'] = null;

  if (payload.side === 'BUY') {
    const totalDebit = roundUsd(notional + fee);
    nextCash = roundUsd(availableCash - totalDebit);
    const oldQty = existingHolding?.quantity || 0;
    const oldCb = existingHolding?.costBasis || 0;
    const newQty = roundQty(oldQty + quantity);
    const newCb = roundUsd(oldCb + totalDebit);
    const newAvg = roundUsd(newCb / newQty);

    nextHoldingsVal = roundUsd(holdingsValue + quantity * ticker.price);
    nextCostBasisTotal = roundUsd(totalCostBasis + totalDebit);

    holdingMutation = {
      action: 'UPSERT',
      symbol: payload.symbol,
      quantity: newQty,
      avgEntryPrice: newAvg,
      costBasis: newCb,
      stopLoss: stopLoss ?? existingHolding?.stopLoss ?? null,
      takeProfit: takeProfit ?? existingHolding?.takeProfit ?? null,
    };

    journalMutation = {
      action: 'CREATE_OPEN',
      id: `trd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: payload.symbol,
      entryPrice: execPrice,
      quantity,
      fees: fee,
      strategy: strategyName,
      entryReason: reason,
      entryDate: now,
    };
  } else {
    const oldQty = existingHolding!.quantity;
    const oldCb = existingHolding!.costBasis;
    const sellQty = Math.min(quantity, oldQty);
    const fraction = oldQty > 0 ? sellQty / oldQty : 1;
    const allocatedCb = roundUsd(oldCb * fraction);
    const netProceeds = roundUsd(notional - fee);
    const tradeRealized = roundUsd(notional - allocatedCb - fee);

    nextCash = roundUsd(availableCash + netProceeds);
    nextRealizedPnl = roundUsd(nextRealizedPnl + tradeRealized);

    const remainingQty = roundQty(oldQty - sellQty);
    if (remainingQty <= 1e-8) {
      holdingMutation = { action: 'DELETE', symbol: payload.symbol };
    } else {
      const remCb = roundUsd(oldCb - allocatedCb);
      holdingMutation = {
        action: 'UPSERT',
        symbol: payload.symbol,
        quantity: remainingQty,
        avgEntryPrice: roundUsd(remCb / remainingQty),
        costBasis: remCb,
        stopLoss: existingHolding!.stopLoss,
        takeProfit: existingHolding!.takeProfit,
      };
    }

    nextHoldingsVal = roundUsd(Math.max(0, holdingsValue - sellQty * ticker.price));
    nextCostBasisTotal = roundUsd(Math.max(0, totalCostBasis - allocatedCb));

    journalMutation = {
      action: 'SETTLE_SELL',
      symbol: payload.symbol,
      exitPrice: execPrice,
      quantity: sellQty,
      exitFee: fee,
      realizedPnl: tradeRealized,
      exitDate: now,
      exitReason: reason,
      strategyName,
      allocatedAvgEntry: roundUsd(allocatedCb / sellQty),
    };
  }

  const nextEquity = roundUsd(nextCash + nextHoldingsVal);
  const nextUnrealized = roundUsd(nextHoldingsVal - nextCostBasisTotal);
  const nextPeak = Math.max(peakEquity, nextEquity);
  const nextDd = nextPeak > 0 ? Math.max(0, ((nextPeak - nextEquity) / nextPeak) * 100) : 0;

  const execution: ComputedOrderExecution = {
    order: filledOrder,
    nextAccountFields: {
      availableCash: nextCash,
      realizedPnl: nextRealizedPnl,
      peakEquity: nextPeak,
      maxDrawdownPct: Math.max(maxDrawdownPct, nextDd),
      tradingHalted,
      haltReason,
    },
    holdingMutation,
    journalMutation,
    equitySnapshot: {
      timestamp: now,
      equity: nextEquity,
      cash: nextCash,
      holdingsValue: nextHoldingsVal,
      unrealizedPnl: nextUnrealized,
      realizedPnl: nextRealizedPnl,
    },
    notification: {
      type: 'ORDER_FILLED',
      title: `${payload.side} Filled: ${payload.symbol}`,
      message: `${payload.side} ${quantity} ${payload.symbol} @ $${execPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })} (Fee: $${fee.toFixed(2)})`,
      symbol: payload.symbol,
      severity: 'success',
    },
  };

  processedClientOrderIds.set(idempKey, { at: Date.now(), result: execution });
  return { ok: true, execution };
}

export type { AccountState };
