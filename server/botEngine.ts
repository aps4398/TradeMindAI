import type { BotConfig, BotLogEntry, TradingPair } from '../shared/types.ts';
import { createNotification, db, getBotConfig } from './db.ts';
import { marketData } from './marketData.ts';
import { getAccountSnapshot } from './riskEngine.ts';
import { evaluateStrategySignal, getStrategyById } from './strategyEngine.ts';
import { placeOrder } from './tradingEngine.ts';

type BotUpdateListener = () => void;

class PaperBotEngine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isTicking = false;
  private listeners = new Set<BotUpdateListener>();

  public onUpdate(listener: BotUpdateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitUpdate(): void {
    for (const l of this.listeners) {
      try {
        l();
      } catch {
        // ignore
      }
    }
  }

  public startFromPersistedState(): void {
    const cfg = getBotConfig();
    if (cfg.status === 'RUNNING') {
      this.scheduleTimer(cfg.intervalSec);
    }
  }

  private scheduleTimer(intervalSec: number): void {
    if (this.timer) clearInterval(this.timer);
    const ms = Math.max(10, intervalSec) * 1000;
    this.timer = setInterval(() => {
      void this.runTick();
    }, ms);
  }

  public updateConfig(patch: {
    strategyId?: string;
    pairs?: TradingPair[];
    intervalSec?: number;
    maxPositionPct?: number;
    stopLossPct?: number;
    takeProfitPct?: number;
  }): BotConfig {
    const cur = getBotConfig();
    const strategy = patch.strategyId ? getStrategyById(patch.strategyId) : getStrategyById(cur.strategyId);
    const nextStrategyId = strategy ? strategy.id : cur.strategyId;
    const nextStrategyName = strategy ? strategy.name : cur.strategyName;
    const nextPairs = patch.pairs && patch.pairs.length > 0 ? patch.pairs : cur.pairs;
    const nextInterval = Math.max(10, Math.min(3600, Number(patch.intervalSec ?? cur.intervalSec)));
    const nextMaxPos = Math.max(1, Math.min(20, Number(patch.maxPositionPct ?? cur.maxPositionPct)));
    const nextSl = Math.max(0.2, Math.min(25, Number(patch.stopLossPct ?? cur.stopLossPct)));
    const nextTp = Math.max(0.5, Math.min(50, Number(patch.takeProfitPct ?? cur.takeProfitPct)));

    db.prepare(
      `UPDATE bot_config SET
        strategy_id = ?, strategy_name = ?, pairs_json = ?, interval_sec = ?,
        max_position_pct = ?, stop_loss_pct = ?, take_profit_pct = ?
       WHERE id = 1`
    ).run(
      nextStrategyId,
      nextStrategyName,
      JSON.stringify(nextPairs),
      nextInterval,
      nextMaxPos,
      nextSl,
      nextTp
    );

    if (cur.status === 'RUNNING') {
      this.scheduleTimer(nextInterval);
    }
    this.emitUpdate();
    return getBotConfig();
  }

  public async setStatus(status: 'RUNNING' | 'PAUSED' | 'STOPPED'): Promise<BotConfig> {
    const cur = getBotConfig();
    const now = new Date().toISOString();
    const startedAt = status === 'RUNNING' ? cur.startedAt || now : status === 'STOPPED' ? null : cur.startedAt;

    db.prepare('UPDATE bot_config SET status = ?, started_at = ? WHERE id = 1').run(
      status,
      startedAt
    );

    if (status === 'RUNNING') {
      this.scheduleTimer(cur.intervalSec);
      createNotification({
        type: 'SIGNAL',
        title: 'Paper Trading Bot Started',
        message: `Running ${cur.strategyName} on ${cur.pairs.join(', ')} (Demo Mode Only).`,
        symbol: null,
        severity: 'info',
      });
      await this.runTick();
    } else {
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      createNotification({
        type: 'SIGNAL',
        title: status === 'PAUSED' ? 'Paper Trading Bot Paused' : 'Paper Trading Bot Stopped',
        message: `Automated demo execution ${status.toLowerCase()}.`,
        symbol: null,
        severity: 'info',
      });
    }

    this.emitUpdate();
    return getBotConfig();
  }

  public async runTick(forceSingleScan = false): Promise<BotLogEntry[]> {
    if (this.isTicking) return [];
    const cfg = getBotConfig();
    if (!forceSingleScan && cfg.status !== 'RUNNING') return [];

    this.isTicking = true;
    const newLogs: BotLogEntry[] = [];
    try {
      const strategy = getStrategyById(cfg.strategyId);
      if (!strategy) return [];

      const now = new Date().toISOString();
      db.prepare('UPDATE bot_config SET last_tick_at = ? WHERE id = 1').run(now);

      for (const pair of cfg.pairs) {
        const { candles } = await marketData.getCandles(pair, strategy.timeframe, 150);
        const evaluation = evaluateStrategySignal(strategy, candles);
        const ticker = marketData.getTicker(pair);
        const { account, holdings } = getAccountSnapshot();
        const existing = holdings.find((h) => h.symbol === pair);

        let actionTaken = 'HOLD — No order placed';
        let orderId: string | null = null;

        if (evaluation.signal === 'BUY' && !existing) {
          const targetUsd = account.totalEquity * (cfg.maxPositionPct / 100);
          const qty = Number((targetUsd / ticker.price).toFixed(6));
          const sl = Number((ticker.price * (1 - cfg.stopLossPct / 100)).toFixed(4));
          const tp = Number((ticker.price * (1 + cfg.takeProfitPct / 100)).toFixed(4));

          const res = placeOrder({
            symbol: pair,
            side: 'BUY',
            type: 'MARKET',
            quantity: qty,
            stopLoss: sl,
            takeProfit: tp,
            strategyName: `Bot: ${strategy.name}`,
            reason: evaluation.reason,
          });
          orderId = res.order.id;
          if (res.success) {
            actionTaken = `Executed DEMO BUY ${qty} ${pair} @ $${res.order.filledPrice?.toFixed(2)}`;
            db.prepare('UPDATE bot_config SET total_trades = total_trades + 1 WHERE id = 1').run();
          } else {
            actionTaken = `Blocked by Risk Engine: ${res.error}`;
          }
        } else if (evaluation.signal === 'SELL' && existing) {
          const res = placeOrder({
            symbol: pair,
            side: 'SELL',
            type: 'MARKET',
            quantity: existing.quantity,
            strategyName: `Bot: ${strategy.name}`,
            reason: evaluation.reason,
          });
          orderId = res.order.id;
          if (res.success) {
            const tradePnl =
              (res.order.filledPrice! - existing.avgEntryPrice) * existing.quantity - res.order.fee;
            actionTaken = `Executed DEMO SELL ${existing.quantity} ${pair} @ $${res.order.filledPrice?.toFixed(2)}`;
            db.prepare(
              'UPDATE bot_config SET total_trades = total_trades + 1, bot_pnl = bot_pnl + ? WHERE id = 1'
            ).run(Number(tradePnl.toFixed(2)));
          } else {
            actionTaken = `Sell skipped: ${res.error}`;
          }
        }

        const entry: BotLogEntry = {
          id: `blog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: now,
          symbol: pair,
          signal: evaluation.signal,
          price: ticker.price,
          reason: evaluation.reason,
          actionTaken,
          orderId,
        };
        db.prepare(
          `INSERT INTO bot_logs (id, timestamp, symbol, signal, price, reason, action_taken, order_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          entry.id,
          entry.timestamp,
          entry.symbol,
          entry.signal,
          entry.price,
          entry.reason,
          entry.actionTaken,
          entry.orderId
        );
        newLogs.push(entry);
      }
      this.emitUpdate();
    } finally {
      this.isTicking = false;
    }
    return newLogs;
  }

  public getLogs(limit = 50): BotLogEntry[] {
    const rows = db
      .prepare('SELECT * FROM bot_logs ORDER BY timestamp DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      timestamp: String(r.timestamp),
      symbol: String(r.symbol) as TradingPair,
      signal: String(r.signal) as BotLogEntry['signal'],
      price: Number(r.price),
      reason: String(r.reason),
      actionTaken: String(r.action_taken),
      orderId: r.order_id ? String(r.order_id) : null,
    }));
  }
}

export const botEngine = new PaperBotEngine();
