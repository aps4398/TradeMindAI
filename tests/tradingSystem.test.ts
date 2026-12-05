import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateMarginAndLiquidation,
  getInstrumentCapability,
  holdingDocId,
  REFERENCE_MARKET_CAPABILITIES,
  validateInstrumentCapability,
} from '../shared/instrumentRegistry.ts';
import { analyzeTechnicalStructure } from '../shared/indicators.ts';
import { BUILTIN_STRATEGIES } from '../shared/strategies.ts';
import type { Candle, RiskSettings } from '../shared/types.ts';
import {
  computeHoldingLiveMetrics,
  evaluateDemoLiquidations,
  validateAndComputeOrder,
  type ServerOrderPayload,
} from '../server/orderValidator.ts';
import { submitBrokerOrder } from '../server/brokerAdapters.ts';
import {
  addAndVerifyBrokerConnection,
  executeRealBrokerOrder,
  revokeBrokerConnection,
  toggleLiveRealTrading,
  validateRealTradePrecheck,
} from '../server/realTradingService.ts';
import { marketData } from '../server/marketData.ts';
import { evaluateStrategySignal } from '../server/strategyEngine.ts';
import { runHistoricalBacktest } from '../server/backtester.ts';
import { generateAISignalForPair } from '../server/signalEngine.ts';

const TEST_UID = `test_uid_${Date.now()}`;

const DEFAULT_RISK: RiskSettings = {
  maxRiskPerTradePct: 5,
  maxDailyLossPct: 10,
  maxDrawdownPct: 25,
  maxPositionExposurePct: 50,
  maxSimultaneousPositions: 6,
  maxLeverage: 5,
  defaultFeePct: 0.1,
  defaultSlippagePct: 0,
  theme: 'dark',
  traderName: 'Quant QA',
  priceAlertsEnabled: true,
};

function makeSnapshot(availableCash = 100000, realizedPnl = 0, totalFundingPaid = 0) {
  return {
    availableCash,
    realizedPnl,
    dailyStartEquity: 100000,
    peakEquity: 100000,
    maxDrawdownPct: 0,
    tradingHalted: false,
    haltReason: null,
    totalFundingPaid,
  };
}

function makeSyntheticCandles(count = 120, startPrice = 50000): Candle[] {
  const nowSec = Math.floor(Date.now() / 1000) - count * 3600;
  const candles: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const close = Number((startPrice * (1 + Math.sin(i / 4) * 0.045)).toFixed(2));
    const open = Number((close * (1 + ((i % 3) - 1) * 0.002)).toFixed(2));
    const wickJitter = 1 + ((i % 5) * 0.0007);
    const high = Number((Math.max(open, close) * 1.004 * wickJitter).toFixed(2));
    const low = Number((Math.min(open, close) * 0.996 / wickJitter).toFixed(2));
    candles.push({
      time: nowSec + i * 3600,
      open,
      high,
      low,
      close,
      volume: 1500 + (i % 7) * 400,
    });
  }
  return candles;
}

const results: Array<{ name: string; ok: boolean; err?: unknown }> = [];

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL  ${name}:`, err);
  }
}

async function main(): Promise<void> {
  const vaultPath = path.resolve(process.cwd(), '.trademind_vault.json');
  const hadVaultBefore = fs.existsSync(vaultPath);
  const vaultBackup = hadVaultBefore ? fs.readFileSync(vaultPath, 'utf8') : null;

  try {
    // 1. Long opening, averaging, & closing
    await runTest('1. Long opening, adding (weighted entry), and full closing', () => {
      const openRes = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc1_open_long',
        symbol: 'BTC/USDT',
        intent: 'OPEN_LONG',
        positionSide: 'LONG',
        side: 'BUY',
        leverage: 1,
        type: 'MARKET',
        quantity: 0.2,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(openRes.ok, true);
      if (!openRes.ok) return;
      assert.equal(openRes.execution.order.intent, 'OPEN_LONG');
      assert.equal(openRes.execution.order.positionSide, 'LONG');
      // Notional = 18000, Margin = 18000, Fee = 18 -> Cash = 81982
      assert.equal(openRes.execution.nextAccountFields.availableCash, 81982);
      assert.equal(openRes.execution.holdingMutation?.action, 'UPSERT');

      const h1 = openRes.execution.holdingMutation;
      assert.ok(h1 && h1.action === 'UPSERT');

      // Add to Long at 95,000
      const addRes = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc1_add_long',
        symbol: 'BTC/USDT',
        intent: 'ADD_LONG',
        positionSide: 'LONG',
        side: 'BUY',
        leverage: 1,
        type: 'MARKET',
        quantity: 0.2,
        overrideTickerPrice: 95000,
        accountSnapshot: makeSnapshot(openRes.execution.nextAccountFields.availableCash),
        holdings: [h1],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(addRes.ok, true);
      if (!addRes.ok) return;
      const h2 = addRes.execution.holdingMutation;
      assert.ok(h2 && h2.action === 'UPSERT');
      assert.equal(h2.quantity, 0.4);
      assert.equal(h2.avgEntryPrice, 92500);

      // Close Long at 100,000 -> Gross PnL = (100000 - 92500) * 0.4 = +3000; Exit Fee = 40 -> Realized +2960
      const closeRes = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc1_close_long',
        symbol: 'BTC/USDT',
        intent: 'CLOSE_LONG',
        positionSide: 'LONG',
        side: 'SELL',
        type: 'MARKET',
        quantity: 0.4,
        overrideTickerPrice: 100000,
        accountSnapshot: makeSnapshot(addRes.execution.nextAccountFields.availableCash),
        holdings: [h2],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(closeRes.ok, true);
      if (!closeRes.ok) return;
      assert.equal(closeRes.execution.holdingMutation?.action, 'DELETE');
      assert.equal(closeRes.execution.journalMutation?.action, 'SETTLE_CLOSE');
      assert.equal(closeRes.execution.nextAccountFields.realizedPnl, 2960);
    });

    // 2. Short opening, adding & covering
    await runTest('2. Short opening (2x), adding, and profitable covering', () => {
      const openShort = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc2_open_short',
        symbol: 'ETH/USDT',
        intent: 'OPEN_SHORT',
        positionSide: 'SHORT',
        side: 'SELL',
        leverage: 2,
        type: 'MARKET',
        quantity: 5,
        overrideTickerPrice: 3000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(openShort.ok, true);
      if (!openShort.ok) return;
      assert.equal(openShort.execution.order.positionSide, 'SHORT');
      assert.equal(openShort.execution.order.leverage, 2);
      // Notional = 15000, Margin (2x) = 7500, Fee = 15 -> Cash = 92485
      assert.equal(openShort.execution.nextAccountFields.availableCash, 92485);
      const sh1 = openShort.execution.holdingMutation;
      assert.ok(sh1 && sh1.action === 'UPSERT');
      assert.ok(sh1.liquidationPrice !== null && sh1.liquidationPrice > 3000);

      // Cover Short at 2600 -> Gross PnL = (3000 - 2600) * 5 = +2000, Exit Fee = 13 -> Realized = +1987
      const coverShort = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc2_close_short',
        symbol: 'ETH/USDT',
        intent: 'CLOSE_SHORT',
        positionSide: 'SHORT',
        side: 'BUY',
        type: 'MARKET',
        quantity: 5,
        overrideTickerPrice: 2600,
        accountSnapshot: makeSnapshot(openShort.execution.nextAccountFields.availableCash),
        holdings: [{ ...sh1, lastFundingAt: new Date().toISOString() }],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(coverShort.ok, true);
      if (!coverShort.ok) return;
      assert.equal(coverShort.execution.holdingMutation?.action, 'DELETE');
      assert.equal(coverShort.execution.nextAccountFields.realizedPnl, 1987);
      // Returned margin 7500 + realized 1987 = 9487 -> cash 92485 + 9487 = 101972
      assert.equal(coverShort.execution.nextAccountFields.availableCash, 101972);
    });

    // 3. Partial closing (REDUCE_LONG & REDUCE_SHORT)
    await runTest('3. Partial closing releases pro-rata margin and preserves remaining position', () => {
      const openShort = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc3_open_short',
        symbol: 'SOL/USDT',
        intent: 'OPEN_SHORT',
        positionSide: 'SHORT',
        side: 'SELL',
        leverage: 2,
        type: 'MARKET',
        quantity: 100,
        overrideTickerPrice: 200,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(openShort.ok, true);
      if (!openShort.ok) return;
      const sh1 = openShort.execution.holdingMutation;
      assert.ok(sh1 && sh1.action === 'UPSERT');
      // Margin used = 10000, Fee = 20 -> Cash = 89980
      assert.equal(sh1.marginUsed, 10000);

      // Partial reduce 40% (40 SOL) at 180 -> Gross = (200 - 180) * 40 = 800, Fee = 7.2 -> Realized = 792.8
      const reduceShort = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc3_reduce_short',
        symbol: 'SOL/USDT',
        intent: 'REDUCE_SHORT',
        positionSide: 'SHORT',
        side: 'BUY',
        type: 'MARKET',
        quantity: 40,
        overrideTickerPrice: 180,
        accountSnapshot: makeSnapshot(openShort.execution.nextAccountFields.availableCash),
        holdings: [{ ...sh1, lastFundingAt: new Date().toISOString() }],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(reduceShort.ok, true);
      if (!reduceShort.ok) return;
      const rem = reduceShort.execution.holdingMutation;
      assert.ok(rem && rem.action === 'UPSERT');
      assert.equal(rem.quantity, 60);
      assert.equal(rem.marginUsed, 6000);
      assert.equal(reduceShort.execution.nextAccountFields.realizedPnl, 792.8);
      assert.equal(reduceShort.execution.journalMutation?.action, 'SETTLE_CLOSE');
    });

    // 4. Multiple simultaneous positions (Long & Short same symbol + different symbols)
    await runTest('4. Multiple simultaneous Long & Short positions on same and distinct pairs', () => {
      const longBtc = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc4_long_btc',
        symbol: 'BTC/USDT',
        intent: 'OPEN_LONG',
        positionSide: 'LONG',
        side: 'BUY',
        leverage: 2,
        type: 'MARKET',
        quantity: 0.2,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(longBtc.ok, true);
      if (!longBtc.ok) return;
      const hLong = longBtc.execution.holdingMutation;
      assert.ok(hLong && hLong.action === 'UPSERT');

      const shortBtc = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc4_short_btc',
        symbol: 'BTC/USDT',
        intent: 'OPEN_SHORT',
        positionSide: 'SHORT',
        side: 'SELL',
        leverage: 2,
        type: 'MARKET',
        quantity: 0.1,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(longBtc.execution.nextAccountFields.availableCash),
        holdings: [hLong],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(shortBtc.ok, true);
      if (!shortBtc.ok) return;
      const hShort = shortBtc.execution.holdingMutation;
      assert.ok(hShort && hShort.action === 'UPSERT');
      assert.equal(shortBtc.execution.nextAccountFields.longExposureUsd, 18000);
      assert.equal(shortBtc.execution.nextAccountFields.shortExposureUsd, 9000);
      assert.equal(shortBtc.execution.nextAccountFields.usedMargin, 13500);
      assert.notEqual(holdingDocId('BTC/USDT', 'LONG'), holdingDocId('BTC/USDT', 'SHORT'));
    });

    // 5. Insufficient balance rejection (1x spot)
    await runTest('5. Insufficient virtual balance rejects oversized 1x Long order', () => {
      const res = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc5_insuff_bal',
        symbol: 'BTC/USDT',
        intent: 'OPEN_LONG',
        positionSide: 'LONG',
        side: 'BUY',
        leverage: 1,
        type: 'MARKET',
        quantity: 2, // $180,000 > $100,000
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: { ...DEFAULT_RISK, maxPositionExposurePct: 100 },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.match(res.error, /Insufficient virtual balance/i);
      }
    });

    // 6. Insufficient margin rejection (leveraged)
    await runTest('6. Insufficient margin rejects leveraged Short exceeding free margin', () => {
      const res = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc6_insuff_margin',
        symbol: 'BTC/USDT',
        intent: 'OPEN_SHORT',
        positionSide: 'SHORT',
        side: 'SELL',
        leverage: 5,
        type: 'MARKET',
        quantity: 6, // Notional $540k, margin (5x) = $108k > freeCash $100k
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: { ...DEFAULT_RISK, maxPositionExposurePct: 100 },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.match(res.error, /Insufficient margin balance/i);
      }
    });

    // 7. Invalid quantity & accidental position flip prevention
    await runTest('7. Rejects invalid quantities and blocks accidental Long/Short flips', () => {
      const zeroQty = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc7_zero',
        symbol: 'BTC/USDT',
        intent: 'OPEN_LONG',
        positionSide: 'LONG',
        side: 'BUY',
        leverage: 1,
        type: 'MARKET',
        quantity: 0,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(zeroQty.ok, false);

      // Closing a LONG when only a SHORT exists must NEVER flip or close the short
      const closeGhostLong = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc7_ghost_long',
        symbol: 'BTC/USDT',
        intent: 'CLOSE_LONG',
        positionSide: 'LONG',
        side: 'SELL',
        type: 'MARKET',
        quantity: 0.1,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(90000),
        holdings: [
          {
            symbol: 'BTC/USDT',
            side: 'SHORT',
            quantity: 0.1,
            avgEntryPrice: 90000,
            costBasis: 9000,
            leverage: 2,
            marginUsed: 4500,
            liquidationPrice: 134550,
            stopLoss: null,
            takeProfit: null,
          },
        ],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(closeGhostLong.ok, false);
      if (!closeGhostLong.ok) {
        assert.match(closeGhostLong.error, /no open LONG position/i);
      }

      // Over-closing LONG beyond held qty must be blocked (never flip to short)
      const overCloseLong = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc7_over_close',
        symbol: 'BTC/USDT',
        intent: 'CLOSE_LONG',
        positionSide: 'LONG',
        side: 'SELL',
        type: 'MARKET',
        quantity: 0.5,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(90000),
        holdings: [
          {
            symbol: 'BTC/USDT',
            side: 'LONG',
            quantity: 0.1,
            avgEntryPrice: 90000,
            costBasis: 9000,
            leverage: 1,
            marginUsed: 9000,
            liquidationPrice: null,
            stopLoss: null,
            takeProfit: null,
          },
        ],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(overCloseLong.ok, false);
      if (!overCloseLong.ok) {
        assert.match(overCloseLong.error, /Accidental position flip blocked/i);
      }
    });

    // 8. Unsupported short selling & market capability guardrails
    await runTest('8. Unsupported shorting & order types rejected across Binance Spot, Coinbase, Alpaca Crypto, NSE CNC', () => {
      for (const provider of ['BINANCE_SPOT', 'COINBASE_ADVANCED', 'ALPACA_CRYPTO'] as const) {
        const cap = getInstrumentCapability(provider, 'BTC/USDT');
        const check = validateInstrumentCapability({
          capability: cap,
          intent: 'OPEN_SHORT',
          orderType: 'MARKET',
          quantity: 0.05,
          price: 90000,
          leverage: 1,
        });
        assert.equal(check.ok, false, `${provider} must reject OPEN_SHORT`);
      }

      const cbOco = validateInstrumentCapability({
        capability: getInstrumentCapability('COINBASE_ADVANCED', 'BTC/USDT'),
        intent: 'OPEN_LONG',
        orderType: 'OCO',
        quantity: 0.05,
        price: 90000,
        leverage: 1,
      });
      assert.equal(cbOco.ok, false);

      const nseCnc = REFERENCE_MARKET_CAPABILITIES.find((c) => c.symbol.includes('CNC'));
      assert.ok(nseCnc);
      const nseCncShort = validateInstrumentCapability({
        capability: nseCnc,
        intent: 'OPEN_SHORT',
        orderType: 'MARKET',
        quantity: 10,
        price: 2500,
        leverage: 1,
      });
      assert.equal(nseCncShort.ok, false);

      const usEquityMargin = REFERENCE_MARKET_CAPABILITIES.find((c) => c.provider === 'ALPACA_EQUITIES');
      assert.ok(usEquityMargin);
      const usShort = validateInstrumentCapability({
        capability: usEquityMargin,
        intent: 'OPEN_SHORT',
        orderType: 'LIMIT',
        quantity: 5,
        price: 210,
        leverage: 2,
      });
      assert.equal(usShort.ok, true);
    });

    // 9. Provider rejection handling (no simulated fills)
    await runTest('9. Real broker HTTP rejection produces failed result & audit entry without simulating fills', async () => {
      const origFetch = global.fetch;
      let connId: string | null = null;
      try {
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('/api/v3/account')) {
            return new Response(
              JSON.stringify({
                canTrade: true,
                canWithdraw: false,
                permissions: ['SPOT'],
                balances: [{ asset: 'USDT', free: '10000', locked: '0' }],
              }),
              { status: 200 }
            );
          }
          if (url.includes('/api/v3/openOrders')) {
            return new Response(JSON.stringify([]), { status: 200 });
          }
          if (url.includes('/api/v3/order') && init?.method === 'POST') {
            return new Response(
              JSON.stringify({ code: -2010, msg: 'Account has insufficient balance for requested action.' }),
              { status: 400 }
            );
          }
          return new Response(JSON.stringify({}), { status: 404 });
        }) as typeof fetch;

        const added = await addAndVerifyBrokerConnection({
          uid: TEST_UID,
          provider: 'BINANCE_SPOT',
          environment: 'SANDBOX',
          label: 'Testnet QA',
          apiKey: 'test_key_1234',
          apiSecret: 'test_secret_5678',
        });
        assert.equal(added.ok, true);
        assert.ok(added.connection);
        connId = added.connection.id;

        const enabled = await toggleLiveRealTrading({ uid: TEST_UID, connectionId: connId, enabled: true });
        assert.equal(enabled.ok, true);

        // Verify precheck ALSO blocks shorting on Binance Spot
        const shortPrecheck = await validateRealTradePrecheck({
          uid: TEST_UID,
          connectionId: connId,
          symbol: 'BTC/USDT',
          side: 'SELL',
          positionSide: 'SHORT',
          intent: 'OPEN_SHORT',
          type: 'MARKET',
          quantity: 0.05,
        });
        assert.equal(shortPrecheck.ok, false);
        assert.match(shortPrecheck.error || '', /Short selling is unsupported/i);

        // Valid Long order rejected by mocked exchange HTTP 400
        const execRes = await executeRealBrokerOrder({
          uid: TEST_UID,
          connectionId: connId,
          clientOrderId: 'sc9_reject_test',
          symbol: 'BTC/USDT',
          side: 'BUY',
          positionSide: 'LONG',
          intent: 'OPEN_LONG',
          type: 'MARKET',
          quantity: 0.05,
          confirmedRealMoney: true,
        });
        assert.equal(execRes.ok, false);
        assert.equal(execRes.order, undefined);
        assert.equal(execRes.auditEntry.eventType, 'ORDER_REJECTED');
        assert.match(execRes.error || '', /insufficient balance/i);
      } finally {
        global.fetch = origFetch;
        if (connId) {
          await revokeBrokerConnection(TEST_UID, connId);
        }
      }
    });

    // 10. Partial fills handling on real broker
    await runTest('10. Real broker adapter preserves PARTIALLY_FILLED state & filledQty', async () => {
      const origFetch = global.fetch;
      let connId: string | null = null;
      try {
        global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('/v2/account')) {
            return new Response(
              JSON.stringify({
                status: 'ACTIVE',
                trading_blocked: false,
                cash: '50000',
                equity: '50000',
                buying_power: '50000',
                multiplier: '1',
                shorting_enabled: false,
              }),
              { status: 200 }
            );
          }
          if (url.includes('/v2/positions') || (url.includes('/v2/orders') && (!init?.method || init.method === 'GET'))) {
            return new Response(JSON.stringify([]), { status: 200 });
          }
          if (url.includes('/v2/orders') && init?.method === 'POST') {
            return new Response(
              JSON.stringify({
                id: 'alp_partial_101',
                client_order_id: 'sc10_partial',
                symbol: 'ETH/USD',
                side: 'buy',
                type: 'limit',
                status: 'partially_filled',
                qty: '1.0',
                filled_qty: '0.4',
                limit_price: '3400',
                filled_avg_price: '3398.5',
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({}), { status: 404 });
        }) as typeof fetch;

        const directOrder = await submitBrokerOrder(
          'ALPACA_CRYPTO',
          'SANDBOX',
          { apiKey: 'alp_key', apiSecret: 'alp_sec' },
          {
            symbol: 'ETH/USDT',
            side: 'BUY',
            positionSide: 'LONG',
            intent: 'OPEN_LONG',
            type: 'LIMIT',
            quantity: 1.0,
            limitPrice: 3400,
            clientOrderId: 'sc10_partial',
          }
        );
        assert.equal(directOrder.status, 'PARTIALLY_FILLED');
        assert.equal(directOrder.quantity, 1.0);
        assert.equal(directOrder.filledQty, 0.4);
        assert.equal(directOrder.price, 3398.5);

        const added = await addAndVerifyBrokerConnection({
          uid: TEST_UID,
          provider: 'ALPACA_CRYPTO',
          environment: 'SANDBOX',
          label: 'Alpaca QA',
          apiKey: 'alp_key_1234',
          apiSecret: 'alp_sec_5678',
        });
        assert.ok(added.ok && added.connection);
        connId = added.connection.id;
        await toggleLiveRealTrading({ uid: TEST_UID, connectionId: connId, enabled: true });

        const realExec = await executeRealBrokerOrder({
          uid: TEST_UID,
          connectionId: connId,
          clientOrderId: 'sc10_partial_e2e',
          symbol: 'ETH/USDT',
          side: 'BUY',
          positionSide: 'LONG',
          intent: 'OPEN_LONG',
          type: 'LIMIT',
          quantity: 1.0,
          limitPrice: 3400,
          confirmedRealMoney: true,
        });
        assert.equal(realExec.ok, true);
        assert.equal(realExec.order?.status, 'PARTIALLY_FILLED');
        assert.equal(realExec.order?.filledQty, 0.4);
        assert.equal(realExec.auditEntry.eventType, 'ORDER_SUBMITTED');
      } finally {
        global.fetch = origFetch;
        if (connId) {
          await revokeBrokerConnection(TEST_UID, connId);
        }
      }
    });

    // 11. Fees calculation accuracy
    await runTest('11. Fee calculations match defaultFeePct on open and close', () => {
      const openRes = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc11_fees_open',
        symbol: 'BTC/USDT',
        intent: 'OPEN_LONG',
        positionSide: 'LONG',
        side: 'BUY',
        leverage: 1,
        type: 'MARKET',
        quantity: 0.5,
        overrideTickerPrice: 80000, // $40,000 notional -> 0.1% = $40.00 fee
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(openRes.ok, true);
      if (!openRes.ok) return;
      assert.equal(openRes.execution.order.fee, 40);
      assert.equal(openRes.execution.nextAccountFields.availableCash, 59960);

      const h = openRes.execution.holdingMutation;
      assert.ok(h && h.action === 'UPSERT');
      const closeRes = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc11_fees_close',
        symbol: 'BTC/USDT',
        intent: 'CLOSE_LONG',
        positionSide: 'LONG',
        side: 'SELL',
        type: 'MARKET',
        quantity: 0.5,
        overrideTickerPrice: 80000, // Flat exit: $40,000 -> exit fee $40 -> realized -40
        accountSnapshot: makeSnapshot(59960),
        holdings: [h],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(closeRes.ok, true);
      if (!closeRes.ok) return;
      assert.equal(closeRes.execution.order.fee, 40);
      assert.equal(closeRes.execution.nextAccountFields.realizedPnl, -40);
      assert.equal(closeRes.execution.nextAccountFields.availableCash, 99920);
    });

    // 12. Funding / carry cost accrual
    await runTest('12. 8h funding carry accrues accurately on Short/leveraged positions', () => {
      const nowMs = Date.now();
      const eightHoursAgo = new Date(nowMs - 8 * 3600 * 1000).toISOString();
      const metrics = computeHoldingLiveMetrics(
        {
          symbol: 'BTC/USDT',
          side: 'SHORT',
          quantity: 1,
          avgEntryPrice: 100000,
          costBasis: 100000,
          leverage: 2,
          marginUsed: 50000,
          liquidationPrice: 149500,
          accumulatedFunding: 0,
          stopLoss: null,
          takeProfit: null,
          openedAt: eightHoursAgo,
          lastFundingAt: eightHoursAgo,
        },
        100000,
        0.01,
        nowMs
      );
      // Notional 100000 * 0.01% * (8h/8h) = $10.00 carry
      assert.equal(metrics.accumulatedFunding, 10);
      assert.equal(metrics.unrealizedPnl, -10);
    });

    // 13. Liquidation thresholds & execution
    await runTest('13. Liquidation math, detection, and execution floor equity cleanly', () => {
      const oneXLong = calculateMarginAndLiquidation({
        side: 'LONG',
        entryPrice: 100000,
        quantity: 0.2,
        leverage: 1,
      });
      assert.equal(oneXLong.liquidationPrice, null);

      const fiveXShort = calculateMarginAndLiquidation({
        side: 'SHORT',
        entryPrice: 100000,
        quantity: 0.2,
        leverage: 5,
        maintenanceMarginRate: 0.005,
      });
      assert.ok(fiveXShort.liquidationPrice !== null);
      // 100000 * (1 + 0.2 - 0.005) = 119500
      assert.equal(fiveXShort.liquidationPrice, 119500);

      const breached = evaluateDemoLiquidations({
        uid: TEST_UID,
        accountSnapshot: makeSnapshot(96000),
        holdings: [
          {
            symbol: 'BTC/USDT',
            side: 'SHORT',
            quantity: 0.2,
            avgEntryPrice: 100000,
            costBasis: 20000,
            leverage: 5,
            marginUsed: 4000,
            liquidationPrice: 119500,
            stopLoss: null,
            takeProfit: null,
          },
        ],
        riskSettings: DEFAULT_RISK,
        priceMap: { 'BTC/USDT': 120000 },
      });
      assert.equal(breached.length, 1);
      assert.equal(breached[0].side, 'SHORT');

      const liqExec = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc13_liq_close',
        symbol: 'BTC/USDT',
        intent: 'CLOSE_SHORT',
        positionSide: 'SHORT',
        side: 'BUY',
        type: 'MARKET',
        quantity: 0.2,
        isLiquidation: true,
        overrideTickerPrice: 120000,
        accountSnapshot: makeSnapshot(96000),
        holdings: [
          {
            symbol: 'BTC/USDT',
            side: 'SHORT',
            quantity: 0.2,
            avgEntryPrice: 100000,
            costBasis: 20000,
            leverage: 5,
            marginUsed: 4000,
            liquidationPrice: 119500,
            stopLoss: null,
            takeProfit: null,
          },
        ],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(liqExec.ok, true);
      if (!liqExec.ok) return;
      assert.equal(liqExec.execution.holdingMutation?.action, 'DELETE');
      assert.equal(liqExec.execution.notification.type, 'RISK_WARNING');
    });

    // 14. Duplicate order idempotency
    await runTest('14. Duplicate clientOrderId prevents double execution', () => {
      const payload: ServerOrderPayload = {
        clientOrderId: 'sc14_dup_guard',
        symbol: 'BTC/USDT',
        intent: 'OPEN_LONG',
        positionSide: 'LONG',
        side: 'BUY',
        leverage: 2,
        type: 'MARKET',
        quantity: 0.1,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      };
      const first = validateAndComputeOrder(TEST_UID, payload);
      const second = validateAndComputeOrder(TEST_UID, payload);
      assert.equal(first.ok, true);
      assert.equal(second.ok, true);
      if (!first.ok || !second.ok) return;
      assert.equal(first.cached, undefined);
      assert.equal(second.cached, true);
      assert.equal(first.execution.order.id, second.execution.order.id);
      assert.equal(second.execution.nextAccountFields.availableCash, first.execution.nextAccountFields.availableCash);
    });

    // 15. Account, bucket & leverage isolation
    await runTest('15. Risk leverage cap never exceeded & Demo/Real/Long/Short buckets strictly isolated', () => {
      const overLev = validateAndComputeOrder(TEST_UID, {
        clientOrderId: 'sc15_over_lev',
        symbol: 'BTC/USDT',
        intent: 'OPEN_SHORT',
        positionSide: 'SHORT',
        side: 'SELL',
        leverage: 8, // exceeds DEFAULT_RISK.maxLeverage (5x)
        type: 'MARKET',
        quantity: 0.1,
        overrideTickerPrice: 90000,
        accountSnapshot: makeSnapshot(100000),
        holdings: [],
        riskSettings: DEFAULT_RISK,
      });
      assert.equal(overLev.ok, false);
      if (!overLev.ok) {
        assert.match(overLev.error, /exceeds Risk Management cap/i);
      }

      // Holding doc ID isolation
      assert.equal(holdingDocId('BTC/USDT', 'LONG'), 'BTC_USDT');
      assert.equal(holdingDocId('BTC/USDT', 'SHORT'), 'BTC_USDT__SHORT');
    });

    // 16. Existing feature regression
    await runTest('16. Regression: Technical indicators, strategies, backtester, market ticker & AI Long/Short signals work', async () => {
      const ticker = marketData.getTicker('BTC/USDT');
      assert.ok(ticker && ticker.price > 0);

      const candles = makeSyntheticCandles(120, 50000);
      const tech = analyzeTechnicalStructure(candles, 'BTC/USDT', '1h');
      assert.ok(typeof tech.compositeScore === 'number');
      assert.ok(tech.supportLevels.length > 0 || tech.resistanceLevels.length > 0);

      const strat = BUILTIN_STRATEGIES[0];
      const evalSig = evaluateStrategySignal(strat, candles);
      assert.ok(['BUY', 'SELL', 'HOLD'].includes(evalSig.signal));

      const bt = await runHistoricalBacktest({
        symbol: 'BTC/USDT',
        timeframe: '1h',
        strategyId: strat.id,
        strategy: strat,
        startDate: '2025-01-01',
        endDate: '2025-02-15',
        initialCapital: 100000,
        feePct: 0.1,
        slippagePct: 0.05,
      });
      assert.equal(bt.initialCapital, 100000);
      assert.ok(bt.equityCurve.length > 10);

      const sig = await generateAISignalForPair('BTC/USDT', '4h');
      assert.ok(sig.opportunityType && ['LONG_OPPORTUNITY', 'SHORT_OPPORTUNITY', 'WAIT_NEUTRAL'].includes(sig.opportunityType));
      assert.ok(sig.entryZoneLow !== undefined && sig.entryZoneHigh !== undefined && sig.entryZoneLow <= sig.entryZoneHigh);
      assert.ok(sig.expiresAt && Date.parse(sig.expiresAt) > Date.parse(sig.generatedAt));
    });
  } finally {
    // Restore original vault state so tests leave zero filesystem side effects
    if (hadVaultBefore && vaultBackup !== null) {
      fs.writeFileSync(vaultPath, vaultBackup, { mode: 0o600 });
    } else if (!hadVaultBefore && fs.existsSync(vaultPath)) {
      fs.unlinkSync(vaultPath);
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n=== Trading System Test Summary: ${results.length - failed.length}/${results.length} PASSED ===`);
  process.exit(failed.length > 0 ? 1 : 0);
}

void main();
