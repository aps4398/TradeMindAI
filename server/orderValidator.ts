import { marketData } from './marketData.ts';
import {
  calculateMarginAndLiquidation,
  deriveExchangeSideFromIntent,
  derivePositionSideFromIntent,
  getInstrumentCapability,
  isClosingOrReducingIntent,
  isOpeningOrAddingIntent,
  validateInstrumentCapability,
} from '../shared/instrumentRegistry.ts';
import type {
  AccountState,
  Holding,
  OrderIntent,
  OrderRecord,
  OrderType,
  PositionSide,
  RiskSettings,
  TradingPair,
} from '../shared/types.ts';

function roundUsd(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function roundQty(v: number): number {
  return Math.round(v * 100000000) / 100000000;
}

export interface ServerOrderHoldingInput {
  symbol: TradingPair;
  side?: PositionSide;
  quantity: number;
  avgEntryPrice: number;
  costBasis: number;
  leverage?: number;
  marginUsed?: number;
  liquidationPrice?: number | null;
  realizedPnl?: number;
  accumulatedFunding?: number;
  stopLoss: number | null;
  takeProfit: number | null;
  openedAt?: string;
  lastFundingAt?: string;
  status?: 'OPEN' | 'LIQUIDATED';
}

export interface ServerOrderPayload {
  clientOrderId: string;
  symbol: TradingPair;
  side?: 'BUY' | 'SELL';
  positionSide?: PositionSide;
  intent?: OrderIntent;
  leverage?: number;
  type: OrderType;
  quantity: number;
  limitPrice?: number | null;
  triggerPrice?: number | null;
  ocoTargetPrice?: number | null;
  ocoStopPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  strategyName?: string;
  reason?: string;
  isLiquidation?: boolean;
  overrideTickerPrice?: number; // For deterministic server-side / unit-test verification if needed
  accountSnapshot: {
    availableCash: number;
    realizedPnl: number;
    dailyStartEquity: number;
    peakEquity: number;
    maxDrawdownPct: number;
    tradingHalted: boolean;
    haltReason: string | null;
    totalFundingPaid?: number;
  };
  holdings: ServerOrderHoldingInput[];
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
    usedMargin: number;
    freeMargin: number;
    longExposureUsd: number;
    shortExposureUsd: number;
    totalFundingPaid: number;
  };
  holdingMutation:
    | {
        action: 'UPSERT';
        symbol: TradingPair;
        side: PositionSide;
        quantity: number;
        avgEntryPrice: number;
        costBasis: number;
        leverage: number;
        marginUsed: number;
        liquidationPrice: number | null;
        realizedPnl: number;
        accumulatedFunding: number;
        stopLoss: number | null;
        takeProfit: number | null;
        openedAt: string;
        lastFundingAt: string;
        status: 'OPEN';
      }
    | {
        action: 'DELETE';
        symbol: TradingPair;
        side: PositionSide;
      }
    | null;
  journalMutation:
    | {
        action: 'CREATE_OPEN';
        id: string;
        symbol: TradingPair;
        side: 'BUY' | 'SELL';
        positionSide: PositionSide;
        intent: OrderIntent;
        leverage: number;
        entryPrice: number;
        quantity: number;
        fees: number;
        strategy: string;
        entryReason: string;
        entryDate: string;
      }
    | {
        action: 'SETTLE_CLOSE';
        symbol: TradingPair;
        positionSide: PositionSide;
        intent: OrderIntent;
        leverage: number;
        exitPrice: number;
        quantity: number;
        exitFee: number;
        fundingCost: number;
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
    type: 'SIGNAL' | 'ORDER_FILLED' | 'RISK_HALT' | 'RISK_WARNING';
    title: string;
    message: string;
    symbol: string | null;
    severity: 'info' | 'success' | 'warning' | 'error';
  };
}

// Per-user idempotency cache (TTL 10 minutes)
const processedClientOrderIds = new Map<string, { at: number; result: ComputedOrderExecution }>();

setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, v] of processedClientOrderIds.entries()) {
    if (v.at < cutoff) processedClientOrderIds.delete(k);
  }
}, 60 * 1000).unref();

export function resolveOrderIntent(
  payload: Pick<ServerOrderPayload, 'symbol' | 'side' | 'positionSide' | 'intent' | 'quantity'>,
  holdings: ServerOrderHoldingInput[]
): { ok: true; intent: OrderIntent; positionSide: PositionSide; exchangeSide: 'BUY' | 'SELL' } | { ok: false; error: string } {
  if (payload.intent) {
    const positionSide = derivePositionSideFromIntent(payload.intent);
    const exchangeSide = deriveExchangeSideFromIntent(payload.intent);
    if (payload.positionSide && payload.positionSide !== positionSide) {
      return {
        ok: false,
        error: `Intent ${payload.intent} conflicts with positionSide ${payload.positionSide}.`,
      };
    }
    if (payload.side && payload.side !== exchangeSide) {
      return {
        ok: false,
        error: `Intent ${payload.intent} requires exchange side ${exchangeSide}, got ${payload.side}.`,
      };
    }
    return { ok: true, intent: payload.intent, positionSide, exchangeSide };
  }

  // Backward-compatible legacy resolution when only side ('BUY' | 'SELL') or positionSide is supplied
  const posSide: PositionSide = payload.positionSide || 'LONG';
  const existing = holdings.find(
    (h) => h.symbol === payload.symbol && (h.side || 'LONG') === posSide && h.quantity > 0
  );
  const exSide = payload.side || (posSide === 'LONG' ? 'BUY' : 'SELL');

  if (posSide === 'LONG') {
    if (exSide === 'BUY') {
      return {
        ok: true,
        intent: existing ? 'ADD_LONG' : 'OPEN_LONG',
        positionSide: 'LONG',
        exchangeSide: 'BUY',
      };
    }
    if (!existing) {
      return {
        ok: false,
        error: `No open LONG position in ${payload.symbol} to reduce or close. Select SHORT direction to open a short position.`,
      };
    }
    const qty = Number(payload.quantity) || 0;
    return {
      ok: true,
      intent: qty >= existing.quantity - 1e-8 ? 'CLOSE_LONG' : 'REDUCE_LONG',
      positionSide: 'LONG',
      exchangeSide: 'SELL',
    };
  }

  // posSide === 'SHORT'
  if (exSide === 'SELL') {
    return {
      ok: true,
      intent: existing ? 'ADD_SHORT' : 'OPEN_SHORT',
      positionSide: 'SHORT',
      exchangeSide: 'SELL',
    };
  }
  if (!existing) {
    return {
      ok: false,
      error: `No open SHORT position in ${payload.symbol} to reduce or cover.`,
    };
  }
  const qty = Number(payload.quantity) || 0;
  return {
    ok: true,
    intent: qty >= existing.quantity - 1e-8 ? 'CLOSE_SHORT' : 'REDUCE_SHORT',
    positionSide: 'SHORT',
    exchangeSide: 'BUY',
  };
}

export function computeHoldingLiveMetrics(
  h: ServerOrderHoldingInput,
  markPrice: number,
  fundingRate8hPct = 0.01,
  nowMs = Date.now()
): Holding {
  const side: PositionSide = h.side || 'LONG';
  const leverage = Math.max(1, Number(h.leverage || 1));
  const marginUsed = h.marginUsed !== undefined ? Number(h.marginUsed) : Number(h.costBasis);
  const prevFunding = Number(h.accumulatedFunding || 0);

  // Accrue simulated carry/funding for open SHORT or leveraged LONG positions
  let accrued = 0;
  if ((side === 'SHORT' || leverage > 1) && h.lastFundingAt) {
    const lastMs = Date.parse(h.lastFundingAt);
    if (Number.isFinite(lastMs) && nowMs > lastMs) {
      const elapsedHours = Math.min(720, (nowMs - lastMs) / (1000 * 60 * 60));
      if (elapsedHours >= 0.01) {
        const notional = h.quantity * markPrice;
        accrued = roundUsd(notional * (fundingRate8hPct / 100) * (elapsedHours / 8));
      }
    }
  }
  const totalFunding = roundUsd(prevFunding + accrued);

  const marketValue = roundUsd(h.quantity * markPrice);
  const pricePnl =
    side === 'LONG'
      ? (markPrice - h.avgEntryPrice) * h.quantity
      : (h.avgEntryPrice - markPrice) * h.quantity;
  const unrealizedPnl = roundUsd(pricePnl - totalFunding);
  const unrealizedPnlPct = marginUsed > 0 ? (unrealizedPnl / marginUsed) * 100 : 0;

  let liquidationPrice = h.liquidationPrice ?? null;
  if (liquidationPrice === null && (side === 'SHORT' || leverage > 1)) {
    liquidationPrice = calculateMarginAndLiquidation({
      side,
      entryPrice: h.avgEntryPrice,
      quantity: h.quantity,
      leverage,
    }).liquidationPrice;
  }

  return {
    symbol: h.symbol,
    side,
    quantity: h.quantity,
    avgEntryPrice: h.avgEntryPrice,
    costBasis: h.costBasis,
    leverage,
    marginUsed,
    liquidationPrice,
    realizedPnl: Number(h.realizedPnl || 0),
    accumulatedFunding: totalFunding,
    currentPrice: markPrice,
    marketValue,
    unrealizedPnl,
    unrealizedPnlPct,
    allocationPct: 0,
    stopLoss: h.stopLoss ?? null,
    takeProfit: h.takeProfit ?? null,
    openedAt: h.openedAt || new Date(nowMs).toISOString(),
    lastFundingAt: h.lastFundingAt || h.openedAt || new Date(nowMs).toISOString(),
    status: h.status || 'OPEN',
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function validateAndComputeOrder(
  uid: string,
  payload: ServerOrderPayload
): { ok: true; cached?: boolean; execution: ComputedOrderExecution } | { ok: false; error: string } {
  const idempKey = `${uid}:${payload.clientOrderId}`;
  const cached = processedClientOrderIds.get(idempKey);
  if (cached) {
    return { ok: true, cached: true, execution: cached.result };
  }

  const resolvedIntent = resolveOrderIntent(payload, payload.holdings);
  if (!resolvedIntent.ok) {
    return { ok: false, error: resolvedIntent.error };
  }
  const { intent, positionSide, exchangeSide } = resolvedIntent;
  const isClosing = isClosingOrReducingIntent(intent);
  const isOpening = isOpeningOrAddingIntent(intent);

  const quantity = roundQty(Number(payload.quantity));
  const limitPrice = payload.limitPrice ? Number(payload.limitPrice) : null;
  const triggerPrice = payload.triggerPrice ? Number(payload.triggerPrice) : null;
  const ocoTargetPrice = payload.ocoTargetPrice ? Number(payload.ocoTargetPrice) : null;
  const ocoStopPrice = payload.ocoStopPrice ? Number(payload.ocoStopPrice) : null;
  const stopLoss = payload.stopLoss ? Number(payload.stopLoss) : null;
  const takeProfit = payload.takeProfit ? Number(payload.takeProfit) : null;
  const strategyName = (payload.strategyName || 'Manual Discretionary').slice(0, 120);
  const reason = (payload.reason || `${payload.type} ${intent}`).slice(0, 400);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, error: 'Order quantity must be greater than zero.' };
  }
  if ((payload.type === 'LIMIT' || payload.type === 'STOP_LIMIT') && (!limitPrice || !Number.isFinite(limitPrice) || limitPrice <= 0)) {
    return { ok: false, error: `${payload.type} orders require a positive limit price.` };
  }
  if (
    (payload.type === 'STOP_MARKET' || payload.type === 'STOP_LIMIT' || payload.type === 'TAKE_PROFIT') &&
    (!triggerPrice || !Number.isFinite(triggerPrice) || triggerPrice <= 0)
  ) {
    return { ok: false, error: `${payload.type} orders require a positive trigger price.` };
  }
  if (
    payload.type === 'OCO' &&
    (!ocoTargetPrice || !ocoStopPrice || !Number.isFinite(ocoTargetPrice) || !Number.isFinite(ocoStopPrice) || ocoTargetPrice <= 0 || ocoStopPrice <= 0)
  ) {
    return { ok: false, error: 'OCO orders require positive Target Limit and Stop Trigger prices.' };
  }

  const liveTicker = marketData.getTicker(payload.symbol);
  const tickerPrice =
    payload.overrideTickerPrice && Number.isFinite(payload.overrideTickerPrice) && payload.overrideTickerPrice > 0
      ? payload.overrideTickerPrice
      : liveTicker?.price;

  if (!tickerPrice || tickerPrice <= 0) {
    return { ok: false, error: 'Market price unavailable for selected symbol.' };
  }

  // Evaluate live holdings & equity server-side across all Long and Short positions
  const capability = getInstrumentCapability('DEMO', payload.symbol);
  const liveHoldings: Holding[] = payload.holdings.map((h) => {
    const p =
      h.symbol === payload.symbol && payload.overrideTickerPrice
        ? payload.overrideTickerPrice
        : marketData.getTicker(h.symbol).price;
    return computeHoldingLiveMetrics(h, p, capability.fundingRate8hPct);
  });

  const existingHolding = liveHoldings.find(
    (h) => h.symbol === payload.symbol && h.side === positionSide
  );

  // Determine requested leverage (never silently increase!)
  const requestedLeverage =
    payload.leverage !== undefined
      ? Number(payload.leverage)
      : existingHolding
        ? existingHolding.leverage
        : 1;

  if (!Number.isFinite(requestedLeverage) || requestedLeverage < 1) {
    return { ok: false, error: 'Leverage must be at least 1x.' };
  }

  const rs = payload.riskSettings;
  const maxAllowedLeverage = Math.min(capability.maxLeverage, rs.maxLeverage ?? 5);

  if (isOpening && !payload.isLiquidation) {
    const capCheck = validateInstrumentCapability({
      capability,
      intent,
      orderType: payload.type,
      quantity,
      price: tickerPrice,
      leverage: requestedLeverage,
    });
    if (!capCheck.ok) {
      return { ok: false, error: capCheck.error };
    }

    if (requestedLeverage > maxAllowedLeverage) {
      return {
        ok: false,
        error: `Requested leverage (${requestedLeverage}x) exceeds Risk Management cap (${maxAllowedLeverage}x). Leverage is never raised automatically.`,
      };
    }
  }

  // Accidental position opening/over-closing protection
  if (intent === 'OPEN_LONG' && existingHolding && existingHolding.quantity > 0) {
    return {
      ok: false,
      error: `An open LONG position in ${payload.symbol} already exists (${existingHolding.quantity}). Use Add to Long or Reduce/Close Long instead.`,
    };
  }
  if (intent === 'OPEN_SHORT' && existingHolding && existingHolding.quantity > 0) {
    return {
      ok: false,
      error: `An open SHORT position in ${payload.symbol} already exists (${existingHolding.quantity}). Use Add to Short or Cover/Close Short instead.`,
    };
  }
  if ((intent === 'ADD_LONG' || intent === 'ADD_SHORT') && (!existingHolding || existingHolding.quantity <= 0)) {
    return {
      ok: false,
      error: `No existing ${positionSide} position in ${payload.symbol} to add to. Use Open ${positionSide} instead.`,
    };
  }
  if (isClosing) {
    if (!existingHolding || existingHolding.quantity <= 0) {
      return {
        ok: false,
        error: `Cannot ${intent}: no open ${positionSide} position exists for ${payload.symbol}. Closing orders never open opposite positions.`,
      };
    }
    if (quantity > existingHolding.quantity + 1e-8) {
      return {
        ok: false,
        error: `Close quantity (${quantity}) exceeds open ${positionSide} position (${existingHolding.quantity.toFixed(6)}) in ${payload.symbol}. Accidental position flip blocked.`,
      };
    }
  }

  // OCO orientation checks
  if (payload.type === 'OCO' && ocoTargetPrice && ocoStopPrice) {
    if (exchangeSide === 'SELL' && !(ocoTargetPrice > tickerPrice && ocoStopPrice < tickerPrice)) {
      return {
        ok: false,
        error: `OCO SELL requires Target ($${ocoTargetPrice}) above market ($${tickerPrice.toFixed(2)}) and Stop ($${ocoStopPrice}) below market.`,
      };
    }
    if (exchangeSide === 'BUY' && !(ocoTargetPrice < tickerPrice && ocoStopPrice > tickerPrice)) {
      return {
        ok: false,
        error: `OCO BUY requires Target ($${ocoTargetPrice}) below market ($${tickerPrice.toFixed(2)}) and Stop ($${ocoStopPrice}) above market.`,
      };
    }
  }

  // Compute total equity, margin, and exposure before this order
  const availableCash = Math.max(0, Number(payload.accountSnapshot.availableCash));
  const usedMargin = roundUsd(liveHoldings.reduce((acc, h) => acc + h.marginUsed, 0));
  const totalUnrealized = roundUsd(liveHoldings.reduce((acc, h) => acc + h.unrealizedPnl, 0));
  const longExposureUsd = roundUsd(
    liveHoldings.filter((h) => h.side === 'LONG').reduce((acc, h) => acc + h.marketValue, 0)
  );
  const shortExposureUsd = roundUsd(
    liveHoldings.filter((h) => h.side === 'SHORT').reduce((acc, h) => acc + h.marketValue, 0)
  );
  const totalEquity = roundUsd(availableCash + usedMargin + totalUnrealized);

  const dailyStartEquity = Math.max(1, Number(payload.accountSnapshot.dailyStartEquity || 100000));
  const peakEquity = Math.max(Number(payload.accountSnapshot.peakEquity || 100000), totalEquity);
  const currentDrawdownPct = peakEquity > 0 ? Math.max(0, ((peakEquity - totalEquity) / peakEquity) * 100) : 0;
  const maxDrawdownPct = Math.max(Number(payload.accountSnapshot.maxDrawdownPct || 0), currentDrawdownPct);
  const dailyPnlPct = ((totalEquity - dailyStartEquity) / dailyStartEquity) * 100;

  let tradingHalted = Boolean(payload.accountSnapshot.tradingHalted);
  let haltReason = payload.accountSnapshot.haltReason;

  if (!tradingHalted) {
    if (dailyPnlPct <= -rs.maxDailyLossPct) {
      tradingHalted = true;
      haltReason = `Daily loss limit breached (${dailyPnlPct.toFixed(2)}% <= -${rs.maxDailyLossPct}%). New entries halted.`;
    } else if (currentDrawdownPct >= rs.maxDrawdownPct) {
      tradingHalted = true;
      haltReason = `Maximum drawdown breached (${currentDrawdownPct.toFixed(2)}% >= ${rs.maxDrawdownPct}%). New entries halted.`;
    }
  }

  const slippagePct = payload.type === 'MARKET' || payload.type === 'STOP_MARKET' ? rs.defaultSlippagePct : 0;
  const estimatedExecPrice =
    (payload.type === 'LIMIT' || payload.type === 'STOP_LIMIT') && limitPrice
      ? limitPrice
      : (payload.type === 'STOP_MARKET' || payload.type === 'TAKE_PROFIT') && triggerPrice
        ? triggerPrice
        : payload.type === 'OCO' && ocoTargetPrice
          ? ocoTargetPrice
          : exchangeSide === 'BUY'
            ? tickerPrice * (1 + slippagePct / 100)
            : tickerPrice * (1 - slippagePct / 100);

  if (isOpening && !payload.isLiquidation) {
    if (tradingHalted) {
      return {
        ok: false,
        error: haltReason || 'Trading is halted by Risk Management.',
      };
    }

    const { notionalUsd, requiredMarginUsd, liquidationPrice } = calculateMarginAndLiquidation({
      side: positionSide,
      entryPrice: estimatedExecPrice,
      quantity,
      leverage: requestedLeverage,
      maintenanceMarginRate: capability.maintenanceMarginRate,
    });
    const estFee = notionalUsd * (rs.defaultFeePct / 100);

    if (requiredMarginUsd + estFee > availableCash + 1e-6) {
      return {
        ok: false,
        error:
          requestedLeverage > 1
            ? `Insufficient margin balance. Required initial margin + fee: $${(requiredMarginUsd + estFee).toFixed(2)}, free available balance: $${availableCash.toFixed(2)}.`
            : `Insufficient virtual balance. Required $${(requiredMarginUsd + estFee).toFixed(2)}, available $${availableCash.toFixed(2)}.`,
      };
    }

    if (!existingHolding && liveHoldings.length >= rs.maxSimultaneousPositions) {
      return {
        ok: false,
        error: `Maximum simultaneous positions (${rs.maxSimultaneousPositions}) reached.`,
      };
    }

    const existingVal = existingHolding ? existingHolding.marketValue : 0;
    const projectedMarginExposurePct =
      totalEquity > 0 ? ((existingHolding ? existingHolding.marginUsed : 0) + requiredMarginUsd) / totalEquity * 100 : 100;
    const projectedNotionalExposurePct =
      totalEquity > 0 ? ((existingVal + notionalUsd) / (totalEquity * requestedLeverage)) * 100 : 100;
    if (
      projectedMarginExposurePct > rs.maxPositionExposurePct + 0.01 ||
      projectedNotionalExposurePct > rs.maxPositionExposurePct * requestedLeverage + 0.01
    ) {
      return {
        ok: false,
        error: `Position exposure (${projectedMarginExposurePct.toFixed(1)}% of equity margin) exceeds ${rs.maxPositionExposurePct}% limit.`,
      };
    }

    if (positionSide === 'LONG') {
      if (takeProfit !== null && takeProfit <= estimatedExecPrice) {
        return {
          ok: false,
          error: `Long Take-Profit ($${takeProfit}) must be above entry price ($${estimatedExecPrice.toFixed(2)}).`,
        };
      }
      if (stopLoss !== null) {
        if (stopLoss <= 0 || stopLoss >= estimatedExecPrice) {
          return {
            ok: false,
            error: `Invalid Long Stop-Loss ($${stopLoss}). Must be below entry price ($${estimatedExecPrice.toFixed(2)}).`,
          };
        }
        if (liquidationPrice !== null && stopLoss <= liquidationPrice) {
          return {
            ok: false,
            error: `Stop-Loss ($${stopLoss}) is beyond estimated liquidation ($${liquidationPrice.toFixed(2)}). Place stop closer to entry or reduce leverage.`,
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
    } else {
      // SHORT stop/TP directionality: TP < entry < SL
      if (takeProfit !== null && (takeProfit <= 0 || takeProfit >= estimatedExecPrice)) {
        return {
          ok: false,
          error: `Short Take-Profit ($${takeProfit}) must be below entry price ($${estimatedExecPrice.toFixed(2)}).`,
        };
      }
      if (stopLoss !== null) {
        if (stopLoss <= estimatedExecPrice) {
          return {
            ok: false,
            error: `Invalid Short Stop-Loss ($${stopLoss}). Must be above entry price ($${estimatedExecPrice.toFixed(2)}).`,
          };
        }
        if (liquidationPrice !== null && stopLoss >= liquidationPrice) {
          return {
            ok: false,
            error: `Short Stop-Loss ($${stopLoss}) is beyond estimated liquidation ($${liquidationPrice.toFixed(2)}). Tighten stop or reduce leverage.`,
          };
        }
        const riskUsd = quantity * (stopLoss - estimatedExecPrice);
        const riskPct = totalEquity > 0 ? (riskUsd / totalEquity) * 100 : 100;
        if (riskPct > rs.maxRiskPerTradePct + 0.01) {
          return {
            ok: false,
            error: `Short stop risk (${riskPct.toFixed(2)}%) exceeds max risk per trade (${rs.maxRiskPerTradePct}%).`,
          };
        }
      }
    }
  }

  const now = new Date().toISOString();
  const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const limitImmediatelyExecutable =
    payload.type === 'LIMIT' &&
    limitPrice !== null &&
    ((exchangeSide === 'BUY' && tickerPrice <= limitPrice) ||
      (exchangeSide === 'SELL' && tickerPrice >= limitPrice));

  const stopImmediatelyTriggered =
    (payload.type === 'STOP_MARKET' || payload.type === 'STOP_LIMIT') &&
    triggerPrice !== null &&
    ((exchangeSide === 'BUY' && tickerPrice >= triggerPrice) ||
      (exchangeSide === 'SELL' && tickerPrice <= triggerPrice)) &&
    (payload.type === 'STOP_MARKET' ||
      (limitPrice !== null &&
        ((exchangeSide === 'BUY' && tickerPrice <= limitPrice) ||
          (exchangeSide === 'SELL' && tickerPrice >= limitPrice))));

  const tpImmediatelyTriggered =
    payload.type === 'TAKE_PROFIT' &&
    triggerPrice !== null &&
    ((exchangeSide === 'BUY' && tickerPrice <= triggerPrice) ||
      (exchangeSide === 'SELL' && tickerPrice >= triggerPrice));

  const shouldFillNow =
    payload.type === 'MARKET' ||
    limitImmediatelyExecutable ||
    stopImmediatelyTriggered ||
    tpImmediatelyTriggered;

  if (!shouldFillNow) {
    const pendingOrder: OrderRecord = {
      id: orderId,
      symbol: payload.symbol,
      side: exchangeSide,
      positionSide,
      intent,
      leverage: requestedLeverage,
      marginImpact: 0,
      fundingCost: 0,
      type: payload.type,
      status: 'PENDING',
      quantity,
      requestedPrice: tickerPrice,
      limitPrice,
      triggerPrice,
      ocoTargetPrice,
      ocoStopPrice,
      accountMode: 'DEMO',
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
    const labelPx =
      payload.type === 'OCO'
        ? `Target $${ocoTargetPrice?.toLocaleString()} / Stop $${ocoStopPrice?.toLocaleString()}`
        : triggerPrice
          ? `Trigger $${triggerPrice.toLocaleString()}${limitPrice ? ` -> Limit $${limitPrice.toLocaleString()}` : ''}`
          : `$${limitPrice?.toLocaleString()}`;
    const execution: ComputedOrderExecution = {
      order: pendingOrder,
      nextAccountFields: {
        availableCash,
        realizedPnl: payload.accountSnapshot.realizedPnl,
        peakEquity,
        maxDrawdownPct,
        tradingHalted,
        haltReason,
        usedMargin,
        freeMargin: availableCash,
        longExposureUsd,
        shortExposureUsd,
        totalFundingPaid: Number(payload.accountSnapshot.totalFundingPaid || 0),
      },
      holdingMutation: null,
      journalMutation: null,
      equitySnapshot: null,
      notification: {
        type: 'SIGNAL',
        title: `${payload.type.replace('_', '-')} ${intent} Placed: ${payload.symbol}`,
        message: `Pending ${quantity} ${payload.symbol} (${labelPx}).`,
        symbol: payload.symbol,
        severity: 'info',
      },
    };
    processedClientOrderIds.set(idempKey, { at: Date.now(), result: execution });
    return { ok: true, execution };
  }

  // Immediate execution math
  const execPrice = roundUsd(estimatedExecPrice);
  const notional = roundUsd(quantity * execPrice);
  const fee = roundUsd(notional * (rs.defaultFeePct / 100));
  const slippageCost = roundUsd(Math.abs(execPrice - tickerPrice) * quantity);

  let nextCash = availableCash;
  let nextRealizedPnl = payload.accountSnapshot.realizedPnl;
  let nextTotalFunding = Number(payload.accountSnapshot.totalFundingPaid || 0);
  let marginImpact = 0;
  let fundingSettled = 0;
  let holdingMutation: ComputedOrderExecution['holdingMutation'] = null;
  let journalMutation: ComputedOrderExecution['journalMutation'] = null;

  const updatedLiveHoldings = liveHoldings.map((h) => ({ ...h }));

  if (isOpening) {
    const { requiredMarginUsd } = calculateMarginAndLiquidation({
      side: positionSide,
      entryPrice: execPrice,
      quantity,
      leverage: requestedLeverage,
      maintenanceMarginRate: capability.maintenanceMarginRate,
    });
    marginImpact = requiredMarginUsd;
    const totalDebit = roundUsd(requiredMarginUsd + fee);
    nextCash = roundUsd(Math.max(0, availableCash - totalDebit));

    const oldQty = existingHolding?.quantity || 0;
    const oldAvg = existingHolding?.avgEntryPrice || execPrice;
    const oldMargin = existingHolding?.marginUsed || 0;
    const oldFunding = existingHolding?.accumulatedFunding || 0;
    const newQty = roundQty(oldQty + quantity);
    const newAvg =
      oldQty > 0
        ? roundUsd((oldQty * oldAvg + quantity * execPrice) / newQty)
        : execPrice;
    const newCostBasis = roundUsd(newQty * newAvg);
    const newMarginUsed = roundUsd(oldMargin + requiredMarginUsd);
    const effectiveLeverage =
      newMarginUsed > 0
        ? Math.max(1, Math.min(capability.maxLeverage, Math.round((newCostBasis / newMarginUsed) * 100) / 100))
        : requestedLeverage;
    const { liquidationPrice } = calculateMarginAndLiquidation({
      side: positionSide,
      entryPrice: newAvg,
      quantity: newQty,
      leverage: effectiveLeverage,
      maintenanceMarginRate: capability.maintenanceMarginRate,
    });

    const openedAt = existingHolding?.openedAt || now;
    const nextSl = stopLoss ?? existingHolding?.stopLoss ?? null;
    const nextTp = takeProfit ?? existingHolding?.takeProfit ?? null;

    holdingMutation = {
      action: 'UPSERT',
      symbol: payload.symbol,
      side: positionSide,
      quantity: newQty,
      avgEntryPrice: newAvg,
      costBasis: newCostBasis,
      leverage: effectiveLeverage,
      marginUsed: newMarginUsed,
      liquidationPrice,
      realizedPnl: existingHolding?.realizedPnl || 0,
      accumulatedFunding: oldFunding,
      stopLoss: nextSl,
      takeProfit: nextTp,
      openedAt,
      lastFundingAt: now,
      status: 'OPEN',
    };

    const idx = updatedLiveHoldings.findIndex(
      (h) => h.symbol === payload.symbol && h.side === positionSide
    );
    const nextHeldObj = computeHoldingLiveMetrics(
      {
        symbol: payload.symbol,
        side: positionSide,
        quantity: newQty,
        avgEntryPrice: newAvg,
        costBasis: newCostBasis,
        leverage: effectiveLeverage,
        marginUsed: newMarginUsed,
        liquidationPrice,
        realizedPnl: existingHolding?.realizedPnl || 0,
        accumulatedFunding: oldFunding,
        stopLoss: nextSl,
        takeProfit: nextTp,
        openedAt,
        lastFundingAt: now,
        status: 'OPEN',
      },
      tickerPrice,
      capability.fundingRate8hPct
    );
    if (idx >= 0) updatedLiveHoldings[idx] = nextHeldObj;
    else updatedLiveHoldings.push(nextHeldObj);

    journalMutation = {
      action: 'CREATE_OPEN',
      id: `trd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: payload.symbol,
      side: exchangeSide,
      positionSide,
      intent,
      leverage: requestedLeverage,
      entryPrice: execPrice,
      quantity,
      fees: fee,
      strategy: strategyName,
      entryReason: reason,
      entryDate: now,
    };
  } else {
    // REDUCE_LONG / CLOSE_LONG / REDUCE_SHORT / CLOSE_SHORT
    const held = existingHolding!;
    const closeQty = Math.min(quantity, held.quantity);
    const fraction = held.quantity > 0 ? closeQty / held.quantity : 1;
    const releasedMargin = roundUsd(held.marginUsed * fraction);
    const allocatedCostBasis = roundUsd(held.costBasis * fraction);
    fundingSettled = roundUsd(held.accumulatedFunding * fraction);
    const grossPnl =
      positionSide === 'LONG'
        ? (execPrice - held.avgEntryPrice) * closeQty
        : (held.avgEntryPrice - execPrice) * closeQty;
    const rawTradeRealized = roundUsd(grossPnl - fee - fundingSettled);
    const cashDelta = releasedMargin + rawTradeRealized;
    const settledCashReturn = Math.max(0, roundUsd(cashDelta));
    // If liquidated beyond margin + cash floor, bound cash at 0
    nextCash = roundUsd(Math.max(0, availableCash + cashDelta));
    const actualRealized =
      availableCash + cashDelta < 0
        ? roundUsd(rawTradeRealized - (availableCash + cashDelta))
        : rawTradeRealized;
    nextRealizedPnl = roundUsd(nextRealizedPnl + actualRealized);
    nextTotalFunding = roundUsd(nextTotalFunding + fundingSettled);
    marginImpact = -releasedMargin;

    const remainingQty = roundQty(held.quantity - closeQty);
    const idx = updatedLiveHoldings.findIndex(
      (h) => h.symbol === payload.symbol && h.side === positionSide
    );

    if (remainingQty <= 1e-8) {
      holdingMutation = {
        action: 'DELETE',
        symbol: payload.symbol,
        side: positionSide,
      };
      if (idx >= 0) updatedLiveHoldings.splice(idx, 1);
    } else {
      const remMargin = roundUsd(Math.max(0, held.marginUsed - releasedMargin));
      const remCb = roundUsd(Math.max(0, held.costBasis - allocatedCostBasis));
      const remFunding = roundUsd(Math.max(0, held.accumulatedFunding - fundingSettled));
      const nextLiq = calculateMarginAndLiquidation({
        side: positionSide,
        entryPrice: held.avgEntryPrice,
        quantity: remainingQty,
        leverage: held.leverage,
        maintenanceMarginRate: capability.maintenanceMarginRate,
      }).liquidationPrice;

      holdingMutation = {
        action: 'UPSERT',
        symbol: payload.symbol,
        side: positionSide,
        quantity: remainingQty,
        avgEntryPrice: held.avgEntryPrice,
        costBasis: remCb,
        leverage: held.leverage,
        marginUsed: remMargin,
        liquidationPrice: nextLiq,
        realizedPnl: roundUsd(held.realizedPnl + actualRealized),
        accumulatedFunding: remFunding,
        stopLoss: held.stopLoss,
        takeProfit: held.takeProfit,
        openedAt: held.openedAt,
        lastFundingAt: now,
        status: 'OPEN',
      };
      if (idx >= 0) {
        updatedLiveHoldings[idx] = computeHoldingLiveMetrics(
          {
            symbol: payload.symbol,
            side: positionSide,
            quantity: remainingQty,
            avgEntryPrice: held.avgEntryPrice,
            costBasis: remCb,
            leverage: held.leverage,
            marginUsed: remMargin,
            liquidationPrice: nextLiq,
            realizedPnl: roundUsd(held.realizedPnl + actualRealized),
            accumulatedFunding: remFunding,
            stopLoss: held.stopLoss,
            takeProfit: held.takeProfit,
            openedAt: held.openedAt,
            lastFundingAt: now,
            status: 'OPEN',
          },
          tickerPrice,
          capability.fundingRate8hPct
        );
      }
    }

    journalMutation = {
      action: 'SETTLE_CLOSE',
      symbol: payload.symbol,
      positionSide,
      intent,
      leverage: held.leverage,
      exitPrice: execPrice,
      quantity: closeQty,
      exitFee: fee,
      fundingCost: fundingSettled,
      realizedPnl: actualRealized,
      exitDate: now,
      exitReason: reason,
      strategyName,
      allocatedAvgEntry: held.avgEntryPrice,
    };

    void settledCashReturn;
  }

  const nextUsedMargin = roundUsd(updatedLiveHoldings.reduce((acc, h) => acc + h.marginUsed, 0));
  const nextUnrealized = roundUsd(updatedLiveHoldings.reduce((acc, h) => acc + h.unrealizedPnl, 0));
  const nextLongExposure = roundUsd(
    updatedLiveHoldings.filter((h) => h.side === 'LONG').reduce((acc, h) => acc + h.marketValue, 0)
  );
  const nextShortExposure = roundUsd(
    updatedLiveHoldings.filter((h) => h.side === 'SHORT').reduce((acc, h) => acc + h.marketValue, 0)
  );
  const nextEquity = roundUsd(nextCash + nextUsedMargin + nextUnrealized);
  const nextHoldingsMarketTotal = roundUsd(nextLongExposure + nextShortExposure);
  const nextPeak = Math.max(peakEquity, nextEquity);
  const nextDd = nextPeak > 0 ? Math.max(0, ((nextPeak - nextEquity) / nextPeak) * 100) : 0;

  const filledOrder: OrderRecord = {
    id: orderId,
    symbol: payload.symbol,
    side: exchangeSide,
    positionSide,
    intent,
    leverage: requestedLeverage,
    marginImpact: roundUsd(marginImpact),
    fundingCost: fundingSettled,
    type: payload.type,
    status: 'FILLED',
    quantity,
    requestedPrice: tickerPrice,
    limitPrice,
    triggerPrice,
    ocoTargetPrice,
    ocoStopPrice,
    accountMode: 'DEMO',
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

  const execution: ComputedOrderExecution = {
    order: filledOrder,
    nextAccountFields: {
      availableCash: nextCash,
      realizedPnl: nextRealizedPnl,
      peakEquity: nextPeak,
      maxDrawdownPct: Math.max(maxDrawdownPct, nextDd),
      tradingHalted,
      haltReason,
      usedMargin: nextUsedMargin,
      freeMargin: nextCash,
      longExposureUsd: nextLongExposure,
      shortExposureUsd: nextShortExposure,
      totalFundingPaid: nextTotalFunding,
    },
    holdingMutation,
    journalMutation,
    equitySnapshot: {
      timestamp: now,
      equity: nextEquity,
      cash: nextCash,
      holdingsValue: nextHoldingsMarketTotal,
      unrealizedPnl: nextUnrealized,
      realizedPnl: nextRealizedPnl,
    },
    notification: {
      type: payload.isLiquidation ? 'RISK_WARNING' : 'ORDER_FILLED',
      title: payload.isLiquidation
        ? `Liquidation Executed: ${payload.symbol} ${positionSide}`
        : `${intent.replace(/_/g, ' ')} Filled: ${payload.symbol}`,
      message: `${exchangeSide} ${quantity} ${payload.symbol} (${positionSide} ${requestedLeverage}x) @ $${execPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })} (Fee: $${fee.toFixed(2)})`,
      symbol: payload.symbol,
      severity: payload.isLiquidation ? 'error' : 'success',
    },
  };

  processedClientOrderIds.set(idempKey, { at: Date.now(), result: execution });
  return { ok: true, execution };
}

export function evaluateDemoLiquidations(params: {
  uid: string;
  accountSnapshot: ServerOrderPayload['accountSnapshot'];
  holdings: ServerOrderHoldingInput[];
  riskSettings: RiskSettings;
  priceMap: Record<string, number>;
}): Array<{ symbol: TradingPair; side: PositionSide; triggerPrice: number; liquidationPrice: number }> {
  const breached: Array<{
    symbol: TradingPair;
    side: PositionSide;
    triggerPrice: number;
    liquidationPrice: number;
  }> = [];

  for (const h of params.holdings) {
    if (h.quantity <= 0) continue;
    const mark = params.priceMap[h.symbol];
    if (!mark || mark <= 0) continue;
    const live = computeHoldingLiveMetrics(h, mark);
    if (live.liquidationPrice === null) continue;
    const isHit =
      live.side === 'LONG'
        ? mark <= live.liquidationPrice
        : mark >= live.liquidationPrice;
    if (isHit) {
      breached.push({
        symbol: live.symbol,
        side: live.side,
        triggerPrice: mark,
        liquidationPrice: live.liquidationPrice,
      });
    }
  }
  return breached;
}

export type { AccountState };
