import { createNotification, db, getRiskSettings } from './db.ts';
import { marketData } from './marketData.ts';
import { evaluateAndEnforcePortfolioRisk, getAccountSnapshot, validateOrderRisk } from './riskEngine.ts';
import type {
  OrderRecord,
  TickerSnapshot,
  TradingPair,
} from '../shared/types.ts';

function roundUsd(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function roundQty(v: number): number {
  return Math.round(v * 100000000) / 100000000;
}

export interface PlaceOrderInput {
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  quantity: number;
  limitPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  strategyName?: string;
  reason?: string;
}

export interface PlaceOrderResult {
  success: boolean;
  order: OrderRecord;
  error?: string;
}

export function placeOrder(input: PlaceOrderInput): PlaceOrderResult {
  const settings = getRiskSettings();
  const ticker = marketData.getTicker(input.symbol);
  const now = new Date().toISOString();
  const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const quantity = roundQty(Number(input.quantity));
  const limitPrice = input.limitPrice ? Number(input.limitPrice) : null;
  const stopLoss = input.stopLoss ? Number(input.stopLoss) : null;
  const takeProfit = input.takeProfit ? Number(input.takeProfit) : null;
  const strategyName = input.strategyName || 'Manual Discretionary';
  const reason = input.reason || `${input.type} ${input.side} order`;

  if (input.type === 'LIMIT' && (!limitPrice || limitPrice <= 0)) {
    const rejected: OrderRecord = {
      id: orderId,
      symbol: input.symbol,
      side: input.side,
      type: input.type,
      status: 'REJECTED',
      quantity,
      requestedPrice: ticker.price,
      limitPrice: null,
      filledPrice: null,
      fee: 0,
      slippageCost: 0,
      stopLoss,
      takeProfit,
      strategyName,
      reason,
      rejectionReason: 'Limit orders require a positive limit price.',
      createdAt: now,
      filledAt: null,
    };
    saveOrder(rejected);
    return { success: false, order: rejected, error: rejected.rejectionReason! };
  }

  if (takeProfit !== null && input.side === 'BUY') {
    const refPrice = input.type === 'LIMIT' && limitPrice ? limitPrice : ticker.price;
    if (takeProfit <= refPrice) {
      const rejected: OrderRecord = {
        id: orderId,
        symbol: input.symbol,
        side: input.side,
        type: input.type,
        status: 'REJECTED',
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
        rejectionReason: `Take-profit ($${takeProfit}) must be above entry price ($${refPrice.toFixed(2)}).`,
        createdAt: now,
        filledAt: null,
      };
      saveOrder(rejected);
      return { success: false, order: rejected, error: rejected.rejectionReason! };
    }
  }

  const slippagePct = input.type === 'MARKET' ? settings.defaultSlippagePct : 0;
  const estimatedExecPrice =
    input.type === 'LIMIT' && limitPrice
      ? limitPrice
      : input.side === 'BUY'
        ? ticker.price * (1 + slippagePct / 100)
        : ticker.price * (1 - slippagePct / 100);

  const riskCheck = validateOrderRisk({
    symbol: input.symbol,
    side: input.side,
    quantity,
    estimatedExecPrice,
    feePct: settings.defaultFeePct,
    stopLoss,
  });

  if (!riskCheck.allowed) {
    const rejected: OrderRecord = {
      id: orderId,
      symbol: input.symbol,
      side: input.side,
      type: input.type,
      status: 'REJECTED',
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
      rejectionReason: riskCheck.reason || 'Order rejected by risk engine.',
      createdAt: now,
      filledAt: null,
    };
    saveOrder(rejected);
    return { success: false, order: rejected, error: rejected.rejectionReason! };
  }

  // Check if LIMIT order should fill immediately or stay PENDING
  const limitImmediatelyExecutable =
    input.type === 'LIMIT' &&
    limitPrice !== null &&
    ((input.side === 'BUY' && ticker.price <= limitPrice) ||
      (input.side === 'SELL' && ticker.price >= limitPrice));

  if (input.type === 'LIMIT' && !limitImmediatelyExecutable) {
    const pending: OrderRecord = {
      id: orderId,
      symbol: input.symbol,
      side: input.side,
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
    saveOrder(pending);
    createNotification({
      type: 'SIGNAL',
      title: `Limit ${input.side} Placed: ${input.symbol}`,
      message: `Pending ${quantity} ${input.symbol} @ $${limitPrice!.toLocaleString()}. Will execute when price reaches target.`,
      symbol: input.symbol,
      severity: 'info',
    });
    return { success: true, order: pending };
  }

  // Execute fill immediately
  const execPrice =
    input.type === 'LIMIT' && limitPrice
      ? limitPrice
      : input.side === 'BUY'
        ? ticker.price * (1 + slippagePct / 100)
        : ticker.price * (1 - slippagePct / 100);

  const filledOrder = executeFill({
    orderId,
    symbol: input.symbol,
    side: input.side,
    type: input.type,
    quantity,
    requestedPrice: ticker.price,
    limitPrice,
    execPrice,
    feePct: settings.defaultFeePct,
    slippageCost: roundUsd(Math.abs(execPrice - ticker.price) * quantity),
    stopLoss,
    takeProfit,
    strategyName,
    reason,
    createdAt: now,
  });

  return { success: true, order: filledOrder };
}

function executeFill(params: {
  orderId: string;
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  quantity: number;
  requestedPrice: number;
  limitPrice: number | null;
  execPrice: number;
  feePct: number;
  slippageCost: number;
  stopLoss: number | null;
  takeProfit: number | null;
  strategyName: string;
  reason: string;
  createdAt: string;
}): OrderRecord {
  const now = new Date().toISOString();
  const notional = roundUsd(params.quantity * params.execPrice);
  const fee = roundUsd(notional * (params.feePct / 100));

  const txn = db.transaction(() => {
    const accountRow = db
      .prepare('SELECT * FROM account_state WHERE id = 1')
      .get() as Record<string, unknown>;
    let availableCash = Number(accountRow.available_cash);
    let accountRealizedPnl = Number(accountRow.realized_pnl);

    const existingHolding = db
      .prepare('SELECT * FROM holdings WHERE symbol = ?')
      .get(params.symbol) as Record<string, unknown> | undefined;

    if (params.side === 'BUY') {
      const totalDebit = roundUsd(notional + fee);
      if (totalDebit > availableCash + 1e-6) {
        throw new Error('Insufficient virtual funds during settlement.');
      }
      availableCash = roundUsd(availableCash - totalDebit);

      if (existingHolding) {
        const oldQty = Number(existingHolding.quantity);
        const oldCostBasis = Number(existingHolding.cost_basis);
        const newQty = roundQty(oldQty + params.quantity);
        // Average cost basis includes entry fee so Equity === Initial + Realized + Unrealized holds identically
        const newCostBasis = roundUsd(oldCostBasis + totalDebit);
        const newAvgPrice = roundUsd(newCostBasis / newQty);

        db.prepare(
          `UPDATE holdings SET
            quantity = ?, avg_entry_price = ?, cost_basis = ?,
            stop_loss = COALESCE(?, stop_loss),
            take_profit = COALESCE(?, take_profit),
            updated_at = ?
           WHERE symbol = ?`
        ).run(
          newQty,
          newAvgPrice,
          newCostBasis,
          params.stopLoss,
          params.takeProfit,
          now,
          params.symbol
        );
      } else {
        const avgEntryPrice = roundUsd(totalDebit / params.quantity);
        db.prepare(
          `INSERT INTO holdings (symbol, quantity, avg_entry_price, cost_basis, stop_loss, take_profit, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          params.symbol,
          params.quantity,
          avgEntryPrice,
          totalDebit,
          params.stopLoss,
          params.takeProfit,
          now
        );
      }

      // Open entry in trade journal
      const journalId = `trd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      db.prepare(
        `INSERT INTO trade_journal (
          id, symbol, side, entry_price, exit_price, quantity, fees, realized_pnl,
          entry_date, exit_date, strategy, entry_reason, exit_reason, status
        ) VALUES (?, ?, 'BUY', ?, NULL, ?, ?, 0, ?, NULL, ?, ?, NULL, 'OPEN')`
      ).run(
        journalId,
        params.symbol,
        params.execPrice,
        params.quantity,
        fee,
        now,
        params.strategyName,
        params.reason
      );
    } else {
      // SELL
      if (!existingHolding || Number(existingHolding.quantity) + 1e-10 < params.quantity) {
        throw new Error('Insufficient holdings during settlement.');
      }
      const oldQty = Number(existingHolding.quantity);
      const oldCostBasis = Number(existingHolding.cost_basis);
      const sellQty = Math.min(params.quantity, oldQty);
      const sellFraction = oldQty > 0 ? sellQty / oldQty : 1;
      const allocatedCostBasis = roundUsd(oldCostBasis * sellFraction);
      const netProceeds = roundUsd(notional - fee);
      const tradeRealizedPnl = roundUsd(notional - allocatedCostBasis - fee);

      availableCash = roundUsd(availableCash + netProceeds);
      accountRealizedPnl = roundUsd(accountRealizedPnl + tradeRealizedPnl);

      const remainingQty = roundQty(oldQty - sellQty);
      if (remainingQty <= 1e-8) {
        db.prepare('DELETE FROM holdings WHERE symbol = ?').run(params.symbol);
      } else {
        const remainingCostBasis = roundUsd(oldCostBasis - allocatedCostBasis);
        const remainingAvg = roundUsd(remainingCostBasis / remainingQty);
        db.prepare(
          `UPDATE holdings SET quantity = ?, avg_entry_price = ?, cost_basis = ?, updated_at = ?
           WHERE symbol = ?`
        ).run(remainingQty, remainingAvg, remainingCostBasis, now, params.symbol);
      }

      // Close matching OPEN journal entries or log closed realization
      const openEntry = db
        .prepare(
          "SELECT * FROM trade_journal WHERE symbol = ? AND status = 'OPEN' ORDER BY entry_date ASC LIMIT 1"
        )
        .get(params.symbol) as Record<string, unknown> | undefined;

      if (openEntry) {
        const entryDate = String(openEntry.entry_date);
        const entryStrategy = String(openEntry.strategy);
        const entryReason = String(openEntry.entry_reason);
        const entryAvg = allocatedCostBasis / sellQty;
        const entryFees = Number(openEntry.fees) * Math.min(1, sellQty / Number(openEntry.quantity));

        if (sellQty >= Number(openEntry.quantity) - 1e-8) {
          db.prepare(
            `UPDATE trade_journal SET
              exit_price = ?, realized_pnl = ?, exit_date = ?, exit_reason = ?,
              fees = ?, status = 'CLOSED'
             WHERE id = ?`
          ).run(
            params.execPrice,
            tradeRealizedPnl,
            now,
            params.reason,
            roundUsd(Number(openEntry.fees) + fee),
            String(openEntry.id)
          );
        } else {
          // Partial close: keep open remainder and create a closed slice
          const remOpenQty = roundQty(Number(openEntry.quantity) - sellQty);
          db.prepare('UPDATE trade_journal SET quantity = ?, fees = ? WHERE id = ?').run(
            remOpenQty,
            roundUsd(Number(openEntry.fees) - entryFees),
            String(openEntry.id)
          );
          const closedId = `trd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          db.prepare(
            `INSERT INTO trade_journal (
              id, symbol, side, entry_price, exit_price, quantity, fees, realized_pnl,
              entry_date, exit_date, strategy, entry_reason, exit_reason, status
            ) VALUES (?, ?, 'BUY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CLOSED')`
          ).run(
            closedId,
            params.symbol,
            roundUsd(entryAvg),
            params.execPrice,
            sellQty,
            roundUsd(entryFees + fee),
            tradeRealizedPnl,
            entryDate,
            now,
            entryStrategy,
            entryReason,
            params.reason
          );
        }
      } else {
        const closedId = `trd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        db.prepare(
          `INSERT INTO trade_journal (
            id, symbol, side, entry_price, exit_price, quantity, fees, realized_pnl,
            entry_date, exit_date, strategy, entry_reason, exit_reason, status
          ) VALUES (?, ?, 'SELL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CLOSED')`
        ).run(
          closedId,
          params.symbol,
          roundUsd(allocatedCostBasis / sellQty),
          params.execPrice,
          sellQty,
          fee,
          tradeRealizedPnl,
          now,
          now,
          params.strategyName,
          'Existing Position',
          params.reason
        );
      }
    }

    db.prepare(
      'UPDATE account_state SET available_cash = ?, realized_pnl = ?, updated_at = ? WHERE id = 1'
    ).run(availableCash, accountRealizedPnl, now);
  });

  txn();

  const filledOrder: OrderRecord = {
    id: params.orderId,
    symbol: params.symbol,
    side: params.side,
    type: params.type,
    status: 'FILLED',
    quantity: params.quantity,
    requestedPrice: params.requestedPrice,
    limitPrice: params.limitPrice,
    filledPrice: roundUsd(params.execPrice),
    fee,
    slippageCost: params.slippageCost,
    stopLoss: params.stopLoss,
    takeProfit: params.takeProfit,
    strategyName: params.strategyName,
    reason: params.reason,
    rejectionReason: null,
    createdAt: params.createdAt,
    filledAt: now,
  };

  saveOrder(filledOrder);
  recordEquityPoint();
  evaluateAndEnforcePortfolioRisk();

  createNotification({
    type: 'ORDER_FILLED',
    title: `${params.side} Filled: ${params.symbol}`,
    message: `${params.side} ${params.quantity} ${params.symbol} @ $${params.execPrice.toLocaleString(undefined, { maximumFractionDigits: 4 })} (Fee: $${fee.toFixed(2)})`,
    symbol: params.symbol,
    severity: 'success',
  });

  return filledOrder;
}

function saveOrder(order: OrderRecord): void {
  db.prepare(
    `INSERT OR REPLACE INTO orders (
      id, symbol, side, type, status, quantity, requested_price, limit_price,
      filled_price, fee, slippage_cost, stop_loss, take_profit,
      strategy_name, reason, rejection_reason, created_at, filled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    order.id,
    order.symbol,
    order.side,
    order.type,
    order.status,
    order.quantity,
    order.requestedPrice,
    order.limitPrice,
    order.filledPrice,
    order.fee,
    order.slippageCost,
    order.stopLoss,
    order.takeProfit,
    order.strategyName,
    order.reason,
    order.rejectionReason,
    order.createdAt,
    order.filledAt
  );
}

export function cancelPendingOrder(orderId: string): boolean {
  const row = db
    .prepare("SELECT id FROM orders WHERE id = ? AND status = 'PENDING'")
    .get(orderId);
  if (!row) return false;
  db.prepare("UPDATE orders SET status = 'CANCELLED' WHERE id = ?").run(orderId);
  return true;
}

export function updateHoldingBrackets(
  symbol: TradingPair,
  stopLoss: number | null,
  takeProfit: number | null
): boolean {
  const res = db
    .prepare('UPDATE holdings SET stop_loss = ?, take_profit = ?, updated_at = ? WHERE symbol = ?')
    .run(stopLoss, takeProfit, new Date().toISOString(), symbol);
  return res.changes > 0;
}

export function recordEquityPoint(): void {
  const { account } = getAccountSnapshot();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO equity_history (timestamp, equity, cash, holdings_value, unrealized_pnl, realized_pnl)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    now,
    account.totalEquity,
    account.availableCash,
    account.holdingsValue,
    account.unrealizedPnl,
    account.realizedPnl
  );
}

export function processMarketTick(tickers: TickerSnapshot[]): boolean {
  let stateChanged = false;
  const settings = getRiskSettings();
  const priceMap = new Map(tickers.map((t) => [t.symbol, t.price]));

  // 1. Check pending LIMIT orders
  const pendingOrders = db
    .prepare("SELECT * FROM orders WHERE status = 'PENDING'")
    .all() as Array<Record<string, unknown>>;

  for (const row of pendingOrders) {
    const symbol = String(row.symbol) as TradingPair;
    const price = priceMap.get(symbol);
    if (!price) continue;
    const side = String(row.side) as 'BUY' | 'SELL';
    const limitPrice = Number(row.limit_price);
    const shouldTrigger =
      (side === 'BUY' && price <= limitPrice) || (side === 'SELL' && price >= limitPrice);

    if (shouldTrigger) {
      const riskCheck = validateOrderRisk({
        symbol,
        side,
        quantity: Number(row.quantity),
        estimatedExecPrice: limitPrice,
        feePct: settings.defaultFeePct,
        stopLoss: row.stop_loss !== null ? Number(row.stop_loss) : null,
      });

      if (!riskCheck.allowed) {
        db.prepare("UPDATE orders SET status = 'REJECTED', rejection_reason = ? WHERE id = ?").run(
          riskCheck.reason || 'Risk limit failed on limit trigger.',
          String(row.id)
        );
        stateChanged = true;
        continue;
      }

      executeFill({
        orderId: String(row.id),
        symbol,
        side,
        type: 'LIMIT',
        quantity: Number(row.quantity),
        requestedPrice: price,
        limitPrice,
        execPrice: limitPrice,
        feePct: settings.defaultFeePct,
        slippageCost: 0,
        stopLoss: row.stop_loss !== null ? Number(row.stop_loss) : null,
        takeProfit: row.take_profit !== null ? Number(row.take_profit) : null,
        strategyName: String(row.strategy_name),
        reason: `Limit ${side} filled @ $${limitPrice}`,
        createdAt: String(row.created_at),
      });
      stateChanged = true;
    }
  }

  // 2. Check Stop-Loss and Take-Profit on open holdings
  const holdings = db.prepare('SELECT * FROM holdings WHERE quantity > 0').all() as Array<
    Record<string, unknown>
  >;

  for (const h of holdings) {
    const symbol = String(h.symbol) as TradingPair;
    const price = priceMap.get(symbol);
    if (!price) continue;
    const qty = Number(h.quantity);
    const sl = h.stop_loss !== null ? Number(h.stop_loss) : null;
    const tp = h.take_profit !== null ? Number(h.take_profit) : null;

    if (sl !== null && price <= sl) {
      const res = placeOrder({
        symbol,
        side: 'SELL',
        type: 'MARKET',
        quantity: qty,
        strategyName: 'Risk Bracket',
        reason: `Stop-Loss triggered @ $${price.toFixed(4)} (SL: $${sl})`,
      });
      if (res.success) {
        createNotification({
          type: 'STOP_LOSS',
          title: `Stop-Loss Activated: ${symbol}`,
          message: `Closed ${qty} ${symbol} at $${res.order.filledPrice?.toFixed(2)} (Stop target: $${sl}).`,
          symbol,
          severity: 'warning',
        });
        stateChanged = true;
      }
    } else if (tp !== null && price >= tp) {
      const res = placeOrder({
        symbol,
        side: 'SELL',
        type: 'MARKET',
        quantity: qty,
        strategyName: 'Profit Bracket',
        reason: `Take-Profit triggered @ $${price.toFixed(4)} (TP: $${tp})`,
      });
      if (res.success) {
        createNotification({
          type: 'TAKE_PROFIT',
          title: `Take-Profit Activated: ${symbol}`,
          message: `Closed ${qty} ${symbol} at $${res.order.filledPrice?.toFixed(2)} (TP target: $${tp}).`,
          symbol,
          severity: 'success',
        });
        stateChanged = true;
      }
    }
  }

  // 3. Check user price alerts
  if (settings.priceAlertsEnabled) {
    const activeAlerts = db
      .prepare('SELECT * FROM price_alerts WHERE triggered = 0')
      .all() as Array<Record<string, unknown>>;

    for (const a of activeAlerts) {
      const symbol = String(a.symbol) as TradingPair;
      const price = priceMap.get(symbol);
      if (!price) continue;
      const cond = String(a.condition);
      const target = Number(a.target_price);
      const hit = (cond === 'ABOVE' && price >= target) || (cond === 'BELOW' && price <= target);
      if (hit) {
        db.prepare('UPDATE price_alerts SET triggered = 1 WHERE id = ?').run(String(a.id));
        createNotification({
          type: 'PRICE_ALERT',
          title: `Price Alert: ${symbol}`,
          message: `${symbol} moved ${cond.toLowerCase()} $${target.toLocaleString()} (Current: $${price.toLocaleString()}).`,
          symbol,
          severity: 'info',
        });
        stateChanged = true;
      }
    }
  }

  return stateChanged;
}
