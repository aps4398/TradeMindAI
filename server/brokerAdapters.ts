import crypto from 'node:crypto';
import type {
  BrokerConnectionEnvironment,
  BrokerProviderId,
  OrderIntent,
  OrderType,
  PositionSide,
  RealAccountSnapshot,
  RealAssetBalance,
  RealOrderRecord,
  RealPositionRecord,
  TradingPair,
} from '../shared/types.ts';
import type { DecryptedBrokerSecret } from './credentialVault.ts';
import { marketData } from './marketData.ts';

export interface BrokerVerificationResult {
  ok: boolean;
  permissions: string[];
  withdrawalEnabled: boolean;
  tradingEnabled: boolean;
  latencyMs: number;
  error: string | null;
}

export interface PlaceRealOrderInput {
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  positionSide?: PositionSide;
  intent?: OrderIntent;
  leverage?: number;
  type: OrderType;
  quantity: number;
  limitPrice?: number | null;
  triggerPrice?: number | null;
  ocoTargetPrice?: number | null;
  ocoStopPrice?: number | null;
  clientOrderId: string;
}

const PAIR_TO_BINANCE: Record<TradingPair, string> = {
  'BTC/USDT': 'BTCUSDT',
  'ETH/USDT': 'ETHUSDT',
  'SOL/USDT': 'SOLUSDT',
  'BNB/USDT': 'BNBUSDT',
  'XRP/USDT': 'XRPUSDT',
  'DOGE/USDT': 'DOGEUSDT',
  'ADA/USDT': 'ADAUSDT',
  'LINK/USDT': 'LINKUSDT',
  'AVAX/USDT': 'AVAXUSDT',
};

const BINANCE_TO_PAIR: Record<string, string> = Object.fromEntries(
  Object.entries(PAIR_TO_BINANCE).map(([k, v]) => [v, k])
);

const PAIR_TO_COINBASE: Record<TradingPair, string> = {
  'BTC/USDT': 'BTC-USD',
  'ETH/USDT': 'ETH-USD',
  'SOL/USDT': 'SOL-USD',
  'BNB/USDT': 'BNB-USD',
  'XRP/USDT': 'XRP-USD',
  'DOGE/USDT': 'DOGE-USD',
  'ADA/USDT': 'ADA-USD',
  'LINK/USDT': 'LINK-USD',
  'AVAX/USDT': 'AVAX-USD',
};

const PAIR_TO_ALPACA: Record<TradingPair, string> = {
  'BTC/USDT': 'BTC/USD',
  'ETH/USDT': 'ETH/USD',
  'SOL/USDT': 'SOL/USD',
  'BNB/USDT': 'BNB/USD',
  'XRP/USDT': 'XRP/USD',
  'DOGE/USDT': 'DOGE/USD',
  'ADA/USDT': 'ADA/USD',
  'LINK/USDT': 'LINK/USD',
  'AVAX/USDT': 'AVAX/USD',
};

function estimateAssetUsdValue(asset: string, qty: number): number | null {
  const upper = asset.toUpperCase();
  if (upper === 'USD' || upper === 'USDT' || upper === 'USDC' || upper === 'BUSD' || upper === 'FDUSD') {
    return Number(qty.toFixed(2));
  }
  const pair = `${upper}/USDT` as TradingPair;
  const tickers = marketData.getAllTickers();
  const match = tickers.find((t) => t.symbol === pair);
  if (match) {
    return Number((qty * match.price).toFixed(2));
  }
  return null;
}

async function fetchBrokerJson(
  url: string,
  init: RequestInit = {},
  timeoutMs = 7000
): Promise<{ ok: boolean; status: number; data: unknown; rawText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const rawText = await res.text();
    let data: unknown = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, rawText };
  } finally {
    clearTimeout(timer);
  }
}

function extractProviderError(status: number, data: unknown, rawText: string, provider: string): string {
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const msg = obj.msg || obj.message || obj.error_details || obj.error;
    if (typeof msg === 'string' && msg.trim()) {
      return `${provider} rejected request (${status}): ${msg}`;
    }
  }
  if (status === 451) {
    return `${provider} blocked API access from this server region (HTTP 451). Configure an eligible region or use Alpaca/Coinbase.`;
  }
  return `${provider} returned HTTP ${status}: ${rawText.slice(0, 180) || 'Upstream failure'}`;
}

// ---------------------------------------------------------------------------
// 1. Binance Spot Adapter (LIVE & SANDBOX Testnet)
// ---------------------------------------------------------------------------

function binanceBaseUrl(env: BrokerConnectionEnvironment): string {
  return env === 'SANDBOX' ? 'https://testnet.binance.vision' : 'https://api.binance.com';
}

function signBinanceQuery(query: string, apiSecret: string): string {
  const sig = crypto.createHmac('sha256', apiSecret).update(query).digest('hex');
  return `${query}&signature=${sig}`;
}

async function binanceSignedRequest(
  env: BrokerConnectionEnvironment,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  params: Record<string, string | number>,
  secrets: DecryptedBrokerSecret
) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    qs.set(k, String(v));
  }
  qs.set('timestamp', String(Date.now()));
  qs.set('recvWindow', '5000');
  const signed = signBinanceQuery(qs.toString(), secrets.apiSecret);
  const url = `${binanceBaseUrl(env)}${path}?${signed}`;
  return fetchBrokerJson(url, {
    method,
    headers: {
      'X-MBX-APIKEY': secrets.apiKey,
      'Content-Type': 'application/json',
    },
  });
}

async function verifyBinance(
  env: BrokerConnectionEnvironment,
  secrets: DecryptedBrokerSecret
): Promise<BrokerVerificationResult> {
  const t0 = Date.now();
  const acctRes = await binanceSignedRequest(env, 'GET', '/api/v3/account', {}, secrets);
  const latencyMs = Date.now() - t0;

  if (!acctRes.ok) {
    return {
      ok: false,
      permissions: [],
      withdrawalEnabled: false,
      tradingEnabled: false,
      latencyMs,
      error: extractProviderError(acctRes.status, acctRes.data, acctRes.rawText, 'Binance'),
    };
  }

  const acct = acctRes.data as {
    canTrade?: boolean;
    canWithdraw?: boolean;
    permissions?: string[];
  };

  let withdrawalEnabled = false;
  let tradingEnabled = Boolean(acct.canTrade);
  const permissions: string[] = Array.isArray(acct.permissions) ? [...acct.permissions] : ['SPOT'];

  // On Binance Live, inspect explicit API key restrictions to detect withdrawal permissions
  if (env === 'LIVE') {
    const restrRes = await binanceSignedRequest(env, 'GET', '/sapi/v1/account/apiRestrictions', {}, secrets);
    if (restrRes.ok && restrRes.data && typeof restrRes.data === 'object') {
      const r = restrRes.data as {
        enableWithdrawals?: boolean;
        enableSpotAndMarginTrading?: boolean;
        enableReading?: boolean;
        enableInternalTransfer?: boolean;
      };
      withdrawalEnabled = Boolean(r.enableWithdrawals || r.enableInternalTransfer);
      tradingEnabled = Boolean(r.enableSpotAndMarginTrading ?? acct.canTrade);
      if (r.enableReading) permissions.push('READ');
      if (r.enableSpotAndMarginTrading) permissions.push('SPOT_TRADE');
      if (r.enableWithdrawals) permissions.push('WITHDRAWALS_ENABLED');
    }
  }

  if (withdrawalEnabled) {
    return {
      ok: false,
      permissions: Array.from(new Set(permissions)),
      withdrawalEnabled: true,
      tradingEnabled,
      latencyMs,
      error:
        'Security gate rejected key: Withdrawal/Transfer permission is enabled on this API key. Disable withdrawals and retry.',
    };
  }

  return {
    ok: true,
    permissions: Array.from(new Set(permissions)),
    withdrawalEnabled: false,
    tradingEnabled,
    latencyMs,
    error: null,
  };
}

async function fetchBinanceSnapshot(
  connectionId: string,
  env: BrokerConnectionEnvironment,
  realTradingActive: boolean,
  secrets: DecryptedBrokerSecret
): Promise<RealAccountSnapshot> {
  const nowIso = new Date().toISOString();
  const [acctRes, openRes] = await Promise.all([
    binanceSignedRequest(env, 'GET', '/api/v3/account', { omitZeroBalances: 'true' }, secrets),
    binanceSignedRequest(env, 'GET', '/api/v3/openOrders', {}, secrets),
  ]);

  if (!acctRes.ok) {
    return {
      connected: false,
      connectionId,
      provider: 'BINANCE_SPOT',
      environment: env,
      realTradingActive,
      tradingAllowed: false,
      withdrawalSafe: false,
      shortingEnabled: false,
      marginEnabled: false,
      totalEstimatedUsd: null,
      buyingPowerUsd: null,
      balances: [],
      positions: [],
      openOrders: [],
      recentOrders: [],
      fetchedAt: nowIso,
      error: extractProviderError(acctRes.status, acctRes.data, acctRes.rawText, 'Binance'),
    };
  }

  const acct = acctRes.data as {
    canTrade?: boolean;
    balances?: Array<{ asset: string; free: string; locked: string }>;
  };

  const balances: RealAssetBalance[] = (acct.balances || [])
    .map((b) => {
      const free = parseFloat(b.free) || 0;
      const locked = parseFloat(b.locked) || 0;
      const total = free + locked;
      return {
        asset: b.asset,
        free,
        locked,
        total,
        usdValue: estimateAssetUsdValue(b.asset, total),
      };
    })
    .filter((b) => b.total > 1e-8)
    .sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));

  const totalEstimatedUsd = balances.reduce((acc, b) => acc + (b.usdValue ?? 0), 0);

  const mapBinanceOrder = (o: Record<string, unknown>): RealOrderRecord => {
    const rawSym = String(o.symbol || '');
    const sym = BINANCE_TO_PAIR[rawSym] || rawSym;
    const rawStatus = String(o.status || 'NEW');
    const status: RealOrderRecord['status'] =
      rawStatus === 'FILLED'
        ? 'FILLED'
        : rawStatus === 'PARTIALLY_FILLED'
          ? 'PARTIALLY_FILLED'
          : rawStatus === 'CANCELED' || rawStatus === 'EXPIRED'
            ? 'CANCELLED'
            : rawStatus === 'REJECTED'
              ? 'REJECTED'
              : 'PENDING';
    return {
      orderId: String(o.orderId || ''),
      clientOrderId: String(o.clientOrderId || ''),
      provider: 'BINANCE_SPOT',
      symbol: sym,
      side: String(o.side) === 'SELL' ? 'SELL' : 'BUY',
      type: (String(o.type || 'MARKET') as OrderType),
      status,
      quantity: parseFloat(String(o.origQty || '0')) || 0,
      filledQty: parseFloat(String(o.executedQty || '0')) || 0,
      price: parseFloat(String(o.price || '0')) || null,
      stopPrice: parseFloat(String(o.stopPrice || '0')) || null,
      fee: 0,
      feeAsset: 'USDT',
      rejectionReason: null,
      createdAt: o.time ? new Date(Number(o.time)).toISOString() : nowIso,
      updatedAt: o.updateTime ? new Date(Number(o.updateTime)).toISOString() : nowIso,
    };
  };

  const openOrders: RealOrderRecord[] = Array.isArray(openRes.data)
    ? (openRes.data as Array<Record<string, unknown>>).map(mapBinanceOrder)
    : [];

  const quoteBuyingPower = balances
    .filter((b) => ['USD', 'USDT', 'USDC', 'BUSD', 'FDUSD'].includes(b.asset.toUpperCase()))
    .reduce((acc, b) => acc + b.free, 0);

  return {
    connected: true,
    connectionId,
    provider: 'BINANCE_SPOT',
    environment: env,
    realTradingActive,
    tradingAllowed: Boolean(acct.canTrade),
    withdrawalSafe: true,
    shortingEnabled: false,
    marginEnabled: false,
    totalEstimatedUsd: Number(totalEstimatedUsd.toFixed(2)),
    buyingPowerUsd: Number(quoteBuyingPower.toFixed(2)),
    balances,
    positions: [],
    openOrders,
    recentOrders: openOrders,
    fetchedAt: nowIso,
    error: null,
  };
}

async function placeBinanceOrder(
  env: BrokerConnectionEnvironment,
  secrets: DecryptedBrokerSecret,
  input: PlaceRealOrderInput
): Promise<RealOrderRecord> {
  const sym = PAIR_TO_BINANCE[input.symbol];
  const nowIso = new Date().toISOString();

  if (input.type === 'OCO') {
    if (!input.ocoTargetPrice || !input.ocoStopPrice) {
      throw new Error('OCO order requires both target price and stop trigger price.');
    }
    const res = await binanceSignedRequest(
      env,
      'POST',
      '/api/v3/order/oco',
      {
        symbol: sym,
        side: input.side,
        quantity: input.quantity,
        price: input.ocoTargetPrice,
        stopPrice: input.ocoStopPrice,
        stopLimitPrice: Number((input.ocoStopPrice * (input.side === 'SELL' ? 0.998 : 1.002)).toFixed(4)),
        stopLimitTimeInForce: 'GTC',
        listClientOrderId: input.clientOrderId.slice(0, 32),
      },
      secrets
    );
    if (!res.ok) {
      throw new Error(extractProviderError(res.status, res.data, res.rawText, 'Binance OCO'));
    }
    const d = res.data as Record<string, unknown>;
    return {
      orderId: String(d.orderListId || input.clientOrderId),
      clientOrderId: input.clientOrderId,
      provider: 'BINANCE_SPOT',
      symbol: input.symbol,
      side: input.side,
      type: 'OCO',
      status: 'PENDING',
      quantity: input.quantity,
      filledQty: 0,
      price: input.ocoTargetPrice,
      stopPrice: input.ocoStopPrice,
      fee: 0,
      feeAsset: 'USDT',
      rejectionReason: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const params: Record<string, string | number> = {
    symbol: sym,
    side: input.side,
    quantity: input.quantity,
    newClientOrderId: input.clientOrderId.slice(0, 32),
  };

  if (input.type === 'MARKET') {
    params.type = 'MARKET';
  } else if (input.type === 'LIMIT') {
    params.type = 'LIMIT';
    params.timeInForce = 'GTC';
    params.price = input.limitPrice || 0;
  } else if (input.type === 'STOP_MARKET') {
    params.type = 'STOP_LOSS';
    params.stopPrice = input.triggerPrice || 0;
  } else if (input.type === 'STOP_LIMIT') {
    params.type = 'STOP_LOSS_LIMIT';
    params.timeInForce = 'GTC';
    params.stopPrice = input.triggerPrice || 0;
    params.price = input.limitPrice || 0;
  } else if (input.type === 'TAKE_PROFIT') {
    params.type = input.limitPrice ? 'TAKE_PROFIT_LIMIT' : 'TAKE_PROFIT';
    params.stopPrice = input.triggerPrice || 0;
    if (input.limitPrice) {
      params.timeInForce = 'GTC';
      params.price = input.limitPrice;
    }
  }

  const res = await binanceSignedRequest(env, 'POST', '/api/v3/order', params, secrets);
  if (!res.ok) {
    throw new Error(extractProviderError(res.status, res.data, res.rawText, 'Binance'));
  }

  const o = res.data as Record<string, unknown>;
  const rawStatus = String(o.status || 'NEW');
  return {
    orderId: String(o.orderId || ''),
    clientOrderId: String(o.clientOrderId || input.clientOrderId),
    provider: 'BINANCE_SPOT',
    symbol: input.symbol,
    side: input.side,
    type: input.type,
    status: rawStatus === 'FILLED' ? 'FILLED' : rawStatus === 'PARTIALLY_FILLED' ? 'PARTIALLY_FILLED' : 'PENDING',
    quantity: parseFloat(String(o.origQty || input.quantity)),
    filledQty: parseFloat(String(o.executedQty || '0')),
    price: parseFloat(String(o.price || input.limitPrice || '0')) || null,
    stopPrice: input.triggerPrice ?? null,
    fee: 0,
    feeAsset: 'USDT',
    rejectionReason: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

// ---------------------------------------------------------------------------
// 2. Alpaca Crypto Adapter (LIVE & SANDBOX Paper)
// ---------------------------------------------------------------------------

function alpacaBaseUrl(env: BrokerConnectionEnvironment): string {
  return env === 'SANDBOX' ? 'https://paper-api.alpaca.markets' : 'https://api.alpaca.markets';
}

function alpacaHeaders(secrets: DecryptedBrokerSecret): Record<string, string> {
  return {
    'APCA-API-KEY-ID': secrets.apiKey,
    'APCA-API-SECRET-KEY': secrets.apiSecret,
    'Content-Type': 'application/json',
  };
}

async function verifyAlpaca(
  env: BrokerConnectionEnvironment,
  secrets: DecryptedBrokerSecret
): Promise<BrokerVerificationResult> {
  const t0 = Date.now();
  const res = await fetchBrokerJson(`${alpacaBaseUrl(env)}/v2/account`, {
    method: 'GET',
    headers: alpacaHeaders(secrets),
  });
  const latencyMs = Date.now() - t0;

  if (!res.ok) {
    return {
      ok: false,
      permissions: [],
      withdrawalEnabled: false,
      tradingEnabled: false,
      latencyMs,
      error: extractProviderError(res.status, res.data, res.rawText, 'Alpaca'),
    };
  }

  const acct = res.data as { status?: string; trading_blocked?: boolean; crypto_status?: string };
  const tradingEnabled = acct.status === 'ACTIVE' && !acct.trading_blocked;
  return {
    ok: true,
    permissions: ['CRYPTO_TRADING', 'READ', `STATUS_${acct.status || 'UNKNOWN'}`],
    withdrawalEnabled: false,
    tradingEnabled,
    latencyMs,
    error: null,
  };
}

async function fetchAlpacaSnapshot(
  connectionId: string,
  env: BrokerConnectionEnvironment,
  realTradingActive: boolean,
  secrets: DecryptedBrokerSecret
): Promise<RealAccountSnapshot> {
  const nowIso = new Date().toISOString();
  const base = alpacaBaseUrl(env);
  const headers = alpacaHeaders(secrets);

  const [acctRes, posRes, ordRes] = await Promise.all([
    fetchBrokerJson(`${base}/v2/account`, { headers }),
    fetchBrokerJson(`${base}/v2/positions`, { headers }),
    fetchBrokerJson(`${base}/v2/orders?status=all&limit=25`, { headers }),
  ]);

  if (!acctRes.ok) {
    return {
      connected: false,
      connectionId,
      provider: 'ALPACA_CRYPTO',
      environment: env,
      realTradingActive,
      tradingAllowed: false,
      withdrawalSafe: false,
      shortingEnabled: false,
      marginEnabled: false,
      totalEstimatedUsd: null,
      buyingPowerUsd: null,
      balances: [],
      positions: [],
      openOrders: [],
      recentOrders: [],
      fetchedAt: nowIso,
      error: extractProviderError(acctRes.status, acctRes.data, acctRes.rawText, 'Alpaca'),
    };
  }

  const acct = acctRes.data as {
    cash?: string;
    equity?: string;
    buying_power?: string;
    multiplier?: string;
    shorting_enabled?: boolean;
    trading_blocked?: boolean;
  };
  const usdFree = parseFloat(acct.cash || '0') || 0;
  const balances: RealAssetBalance[] = [
    {
      asset: 'USD',
      free: usdFree,
      locked: 0,
      total: usdFree,
      usdValue: usdFree,
    },
  ];
  const positions: RealPositionRecord[] = [];

  if (Array.isArray(posRes.data)) {
    for (const p of posRes.data as Array<{
      symbol: string;
      side?: string;
      qty: string;
      avg_entry_price?: string;
      current_price?: string;
      market_value: string;
      unrealized_pl?: string;
      unrealized_plpc?: string;
    }>) {
      const rawQty = parseFloat(p.qty || '0') || 0;
      const qty = Math.abs(rawQty);
      const mv = parseFloat(p.market_value || '0') || 0;
      const side: PositionSide =
        String(p.side || '').toLowerCase() === 'short' || rawQty < 0 ? 'SHORT' : 'LONG';
      const avgEntryPrice = parseFloat(p.avg_entry_price || '0') || 0;
      const currentPrice = parseFloat(p.current_price || '0') || (qty > 0 ? Math.abs(mv) / qty : 0);
      const unrealizedPnl = parseFloat(p.unrealized_pl || '0') || 0;
      const unrealizedPnlPct = (parseFloat(p.unrealized_plpc || '0') || 0) * 100;

      balances.push({
        asset: p.symbol,
        free: qty,
        locked: 0,
        total: qty,
        usdValue: Math.abs(mv),
      });
      if (qty > 1e-8) {
        positions.push({
          symbol: p.symbol,
          side,
          quantity: qty,
          avgEntryPrice,
          currentPrice,
          marketValue: Math.abs(mv),
          unrealizedPnl,
          unrealizedPnlPct,
          marginUsed: null,
          liquidationPrice: null,
          status: 'OPEN',
        });
      }
    }
  }

  const mapAlpacaOrder = (o: Record<string, unknown>): RealOrderRecord => {
    const rawStatus = String(o.status || 'new').toLowerCase();
    const status: RealOrderRecord['status'] =
      rawStatus === 'filled'
        ? 'FILLED'
        : rawStatus === 'partially_filled'
          ? 'PARTIALLY_FILLED'
          : rawStatus === 'canceled' || rawStatus === 'expired'
            ? 'CANCELLED'
            : rawStatus === 'rejected'
              ? 'REJECTED'
              : 'PENDING';
    return {
      orderId: String(o.id || ''),
      clientOrderId: String(o.client_order_id || ''),
      provider: 'ALPACA_CRYPTO',
      symbol: String(o.symbol || ''),
      side: String(o.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
      type: (String(o.type || 'market').toUpperCase() as OrderType),
      status,
      quantity: parseFloat(String(o.qty || '0')) || 0,
      filledQty: parseFloat(String(o.filled_qty || '0')) || 0,
      price: parseFloat(String(o.filled_avg_price || o.limit_price || '0')) || null,
      stopPrice: parseFloat(String(o.stop_price || '0')) || null,
      fee: 0,
      feeAsset: 'USD',
      rejectionReason: null,
      createdAt: String(o.created_at || nowIso),
      updatedAt: String(o.updated_at || nowIso),
    };
  };

  const allOrders = Array.isArray(ordRes.data)
    ? (ordRes.data as Array<Record<string, unknown>>).map(mapAlpacaOrder)
    : [];

  return {
    connected: true,
    connectionId,
    provider: 'ALPACA_CRYPTO',
    environment: env,
    realTradingActive,
    tradingAllowed: !acct.trading_blocked,
    withdrawalSafe: true,
    shortingEnabled: Boolean(acct.shorting_enabled),
    marginEnabled: (parseFloat(acct.multiplier || '1') || 1) > 1,
    totalEstimatedUsd: parseFloat(acct.equity || '0') || 0,
    buyingPowerUsd: parseFloat(acct.buying_power || acct.cash || '0') || 0,
    balances,
    positions,
    openOrders: allOrders.filter((o) => o.status === 'PENDING' || o.status === 'PARTIALLY_FILLED'),
    recentOrders: allOrders,
    fetchedAt: nowIso,
    error: null,
  };
}

async function placeAlpacaOrder(
  env: BrokerConnectionEnvironment,
  secrets: DecryptedBrokerSecret,
  input: PlaceRealOrderInput
): Promise<RealOrderRecord> {
  if (input.type === 'OCO') {
    throw new Error('Alpaca Crypto spot does not support OCO orders directly. Use Limit, Stop-Limit, or Take-Profit.');
  }

  const typeMap: Record<OrderType, string> = {
    MARKET: 'market',
    LIMIT: 'limit',
    STOP_MARKET: 'stop',
    STOP_LIMIT: 'stop_limit',
    TAKE_PROFIT: 'limit',
    OCO: 'limit',
  };

  const payload: Record<string, unknown> = {
    symbol: PAIR_TO_ALPACA[input.symbol],
    qty: String(input.quantity),
    side: input.side.toLowerCase(),
    type: typeMap[input.type],
    time_in_force: 'gtc',
    client_order_id: input.clientOrderId.slice(0, 48),
  };

  if (input.type === 'LIMIT' || input.type === 'STOP_LIMIT') {
    payload.limit_price = String(input.limitPrice || 0);
  }
  if (input.type === 'STOP_MARKET' || input.type === 'STOP_LIMIT') {
    payload.stop_price = String(input.triggerPrice || 0);
  }
  if (input.type === 'TAKE_PROFIT') {
    payload.limit_price = String(input.limitPrice || input.triggerPrice || 0);
  }

  const res = await fetchBrokerJson(`${alpacaBaseUrl(env)}/v2/orders`, {
    method: 'POST',
    headers: alpacaHeaders(secrets),
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw new Error(extractProviderError(res.status, res.data, res.rawText, 'Alpaca'));
  }

  const o = res.data as Record<string, unknown>;
  const nowIso = new Date().toISOString();
  const rawOrdStatus = String(o.status || 'new').toLowerCase();
  const mappedStatus: RealOrderRecord['status'] =
    rawOrdStatus === 'filled'
      ? 'FILLED'
      : rawOrdStatus === 'partially_filled'
        ? 'PARTIALLY_FILLED'
        : rawOrdStatus === 'rejected'
          ? 'REJECTED'
          : rawOrdStatus === 'canceled' || rawOrdStatus === 'expired'
            ? 'CANCELLED'
            : 'PENDING';
  return {
    orderId: String(o.id || ''),
    clientOrderId: String(o.client_order_id || input.clientOrderId),
    provider: 'ALPACA_CRYPTO',
    symbol: input.symbol,
    side: input.side,
    type: input.type,
    status: mappedStatus,
    quantity: parseFloat(String(o.qty || input.quantity)),
    filledQty: parseFloat(String(o.filled_qty || '0')),
    price: parseFloat(String(o.filled_avg_price || o.limit_price || '0')) || null,
    stopPrice: parseFloat(String(o.stop_price || '0')) || null,
    fee: 0,
    feeAsset: 'USD',
    rejectionReason: null,
    createdAt: String(o.created_at || nowIso),
    updatedAt: String(o.updated_at || nowIso),
  };
}

// ---------------------------------------------------------------------------
// 3. Coinbase Advanced Trade Adapter (CDP EC JWT signing)
// ---------------------------------------------------------------------------

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildCoinbaseJwt(apiKey: string, apiSecretPem: string, method: string, reqPath: string): string {
  if (!apiSecretPem.includes('BEGIN') || !apiSecretPem.includes('PRIVATE KEY')) {
    throw new Error(
      'Coinbase Advanced Trade requires a Cloud CDP EC Private Key PEM (-----BEGIN EC PRIVATE KEY-----).'
    );
  }
  const cleanPem = apiSecretPem.replace(/\\n/g, '\n');
  const nowSec = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(16).toString('hex');
  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: apiKey, nonce, typ: 'JWT' }));
  const uri = `${method.toUpperCase()} api.coinbase.com${reqPath.split('?')[0]}`;
  const payload = base64Url(
    JSON.stringify({
      sub: apiKey,
      iss: 'cdp',
      nbf: nowSec,
      exp: nowSec + 120,
      uri,
    })
  );
  const signingInput = `${header}.${payload}`;
  const sign = crypto.createSign('SHA256');
  sign.update(signingInput);
  sign.end();
  const derSig = sign.sign({ key: cleanPem, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${base64Url(derSig)}`;
}

async function verifyCoinbase(secrets: DecryptedBrokerSecret): Promise<BrokerVerificationResult> {
  const t0 = Date.now();
  try {
    const reqPath = '/api/v3/brokerage/key_permissions';
    const jwt = buildCoinbaseJwt(secrets.apiKey, secrets.apiSecret, 'GET', reqPath);
    const res = await fetchBrokerJson(`https://api.coinbase.com${reqPath}`, {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      return {
        ok: false,
        permissions: [],
        withdrawalEnabled: false,
        tradingEnabled: false,
        latencyMs,
        error: extractProviderError(res.status, res.data, res.rawText, 'Coinbase'),
      };
    }
    const perm = res.data as { can_view?: boolean; can_trade?: boolean; can_transfer?: boolean };
    const perms: string[] = [];
    if (perm.can_view) perms.push('READ');
    if (perm.can_trade) perms.push('SPOT_TRADE');
    if (perm.can_transfer) perms.push('TRANSFER_WITHDRAW_ENABLED');
    if (perm.can_transfer) {
      return {
        ok: false,
        permissions: perms,
        withdrawalEnabled: true,
        tradingEnabled: Boolean(perm.can_trade),
        latencyMs,
        error:
          'Security gate rejected key: Coinbase Transfer/Withdraw permission is enabled. Create a Trade-only key without transfer rights.',
      };
    }
    return {
      ok: true,
      permissions: perms,
      withdrawalEnabled: false,
      tradingEnabled: Boolean(perm.can_trade),
      latencyMs,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      permissions: [],
      withdrawalEnabled: false,
      tradingEnabled: false,
      latencyMs: Date.now() - t0,
      error: err instanceof Error ? err.message : 'Coinbase key verification failed.',
    };
  }
}

async function fetchCoinbaseSnapshot(
  connectionId: string,
  env: BrokerConnectionEnvironment,
  realTradingActive: boolean,
  secrets: DecryptedBrokerSecret
): Promise<RealAccountSnapshot> {
  const nowIso = new Date().toISOString();
  try {
    const acctPath = '/api/v3/brokerage/accounts';
    const ordPath = '/api/v3/brokerage/orders/historical/batch';
    const [acctRes, ordRes] = await Promise.all([
      fetchBrokerJson(`https://api.coinbase.com${acctPath}`, {
        headers: { Authorization: `Bearer ${buildCoinbaseJwt(secrets.apiKey, secrets.apiSecret, 'GET', acctPath)}` },
      }),
      fetchBrokerJson(`https://api.coinbase.com${ordPath}?limit=20`, {
        headers: { Authorization: `Bearer ${buildCoinbaseJwt(secrets.apiKey, secrets.apiSecret, 'GET', ordPath)}` },
      }),
    ]);

    if (!acctRes.ok) {
      return {
        connected: false,
        connectionId,
        provider: 'COINBASE_ADVANCED',
        environment: env,
        realTradingActive,
        tradingAllowed: false,
        withdrawalSafe: false,
        shortingEnabled: false,
        marginEnabled: false,
        totalEstimatedUsd: null,
        buyingPowerUsd: null,
        balances: [],
        positions: [],
        openOrders: [],
        recentOrders: [],
        fetchedAt: nowIso,
        error: extractProviderError(acctRes.status, acctRes.data, acctRes.rawText, 'Coinbase'),
      };
    }

    const acctData = acctRes.data as {
      accounts?: Array<{
        currency: string;
        available_balance?: { value: string };
        hold?: { value: string };
      }>;
    };

    const balances: RealAssetBalance[] = (acctData.accounts || [])
      .map((a) => {
        const free = parseFloat(a.available_balance?.value || '0') || 0;
        const locked = parseFloat(a.hold?.value || '0') || 0;
        const total = free + locked;
        return {
          asset: a.currency,
          free,
          locked,
          total,
          usdValue: estimateAssetUsdValue(a.currency, total),
        };
      })
      .filter((b) => b.total > 1e-8);

    const totalEstimatedUsd = balances.reduce((acc, b) => acc + (b.usdValue ?? 0), 0);
    const quoteBuyingPower = balances
      .filter((b) => ['USD', 'USDT', 'USDC'].includes(b.asset.toUpperCase()))
      .reduce((acc, b) => acc + b.free, 0);
    const ordList = ((ordRes.data as { orders?: Array<Record<string, unknown>> })?.orders || []).map(
      (o): RealOrderRecord => {
        const filledQty = parseFloat(String(o.filled_size || '0')) || 0;
        const rawStatus = String(o.status || 'OPEN');
        const status: RealOrderRecord['status'] =
          rawStatus === 'FILLED'
            ? 'FILLED'
            : rawStatus === 'CANCELLED' || rawStatus === 'EXPIRED'
              ? 'CANCELLED'
              : filledQty > 0
                ? 'PARTIALLY_FILLED'
                : 'PENDING';
        return {
          orderId: String(o.order_id || ''),
          clientOrderId: String(o.client_order_id || ''),
          provider: 'COINBASE_ADVANCED',
          symbol: String(o.product_id || ''),
          side: String(o.side) === 'SELL' ? 'SELL' : 'BUY',
          type: 'MARKET',
          status,
          quantity: filledQty,
          filledQty,
          price: parseFloat(String(o.average_filled_price || '0')) || null,
          stopPrice: null,
          fee: parseFloat(String(o.total_fees || '0')) || 0,
          feeAsset: 'USD',
          rejectionReason: null,
          createdAt: String(o.created_time || nowIso),
          updatedAt: String(o.last_fill_time || o.created_time || nowIso),
        };
      }
    );

    return {
      connected: true,
      connectionId,
      provider: 'COINBASE_ADVANCED',
      environment: env,
      realTradingActive,
      tradingAllowed: true,
      withdrawalSafe: true,
      shortingEnabled: false,
      marginEnabled: false,
      totalEstimatedUsd: Number(totalEstimatedUsd.toFixed(2)),
      buyingPowerUsd: Number(quoteBuyingPower.toFixed(2)),
      balances,
      positions: [],
      openOrders: ordList.filter((o) => o.status === 'PENDING' || o.status === 'PARTIALLY_FILLED'),
      recentOrders: ordList,
      fetchedAt: nowIso,
      error: null,
    };
  } catch (err) {
    return {
      connected: false,
      connectionId,
      provider: 'COINBASE_ADVANCED',
      environment: env,
      realTradingActive,
      tradingAllowed: false,
      withdrawalSafe: false,
      shortingEnabled: false,
      marginEnabled: false,
      totalEstimatedUsd: null,
      buyingPowerUsd: null,
      balances: [],
      positions: [],
      openOrders: [],
      recentOrders: [],
      fetchedAt: nowIso,
      error: err instanceof Error ? err.message : 'Coinbase account fetch failed.',
    };
  }
}

async function placeCoinbaseOrder(
  secrets: DecryptedBrokerSecret,
  input: PlaceRealOrderInput
): Promise<RealOrderRecord> {
  if (input.type === 'OCO') {
    throw new Error('Coinbase Advanced Trade requires separate TP/SL brackets rather than OCO in spot orders.');
  }
  const path = '/api/v3/brokerage/orders';
  const jwt = buildCoinbaseJwt(secrets.apiKey, secrets.apiSecret, 'POST', path);
  const orderConfig =
    input.type === 'MARKET'
      ? { market_market_ioc: { base_size: String(input.quantity) } }
      : input.type === 'STOP_LIMIT' || input.type === 'STOP_MARKET'
        ? {
            stop_limit_stop_limit_gtc: {
              base_size: String(input.quantity),
              limit_price: String(input.limitPrice || input.triggerPrice || 0),
              stop_price: String(input.triggerPrice || 0),
              stop_direction: input.side === 'SELL' ? 'STOP_DIRECTION_STOP_DOWN' : 'STOP_DIRECTION_STOP_UP',
            },
          }
        : {
            limit_limit_gtc: {
              base_size: String(input.quantity),
              limit_price: String(input.limitPrice || input.triggerPrice || 0),
            },
          };

  const res = await fetchBrokerJson(`https://api.coinbase.com${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_order_id: input.clientOrderId,
      product_id: PAIR_TO_COINBASE[input.symbol],
      side: input.side,
      order_configuration: orderConfig,
    }),
  });

  if (!res.ok) {
    throw new Error(extractProviderError(res.status, res.data, res.rawText, 'Coinbase'));
  }

  const d = res.data as { success?: boolean; order_id?: string; error_response?: { message?: string } };
  if (d.success === false) {
    throw new Error(d.error_response?.message || 'Coinbase order rejected.');
  }
  const nowIso = new Date().toISOString();
  return {
    orderId: String(d.order_id || input.clientOrderId),
    clientOrderId: input.clientOrderId,
    provider: 'COINBASE_ADVANCED',
    symbol: input.symbol,
    side: input.side,
    type: input.type,
    status: input.type === 'MARKET' ? 'FILLED' : 'PENDING',
    quantity: input.quantity,
    filledQty: input.type === 'MARKET' ? input.quantity : 0,
    price: input.limitPrice ?? null,
    stopPrice: input.triggerPrice ?? null,
    fee: 0,
    feeAsset: 'USD',
    rejectionReason: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

// ---------------------------------------------------------------------------
// Unified Broker Dispatchers
// ---------------------------------------------------------------------------

export async function verifyBrokerConnection(
  provider: BrokerProviderId,
  env: BrokerConnectionEnvironment,
  secrets: DecryptedBrokerSecret
): Promise<BrokerVerificationResult> {
  if (provider === 'BINANCE_SPOT') return verifyBinance(env, secrets);
  if (provider === 'ALPACA_CRYPTO') return verifyAlpaca(env, secrets);
  return verifyCoinbase(secrets);
}

export async function fetchBrokerAccountSnapshot(
  connectionId: string,
  provider: BrokerProviderId,
  env: BrokerConnectionEnvironment,
  realTradingActive: boolean,
  secrets: DecryptedBrokerSecret
): Promise<RealAccountSnapshot> {
  if (provider === 'BINANCE_SPOT') {
    return fetchBinanceSnapshot(connectionId, env, realTradingActive, secrets);
  }
  if (provider === 'ALPACA_CRYPTO') {
    return fetchAlpacaSnapshot(connectionId, env, realTradingActive, secrets);
  }
  return fetchCoinbaseSnapshot(connectionId, env, realTradingActive, secrets);
}

export async function submitBrokerOrder(
  provider: BrokerProviderId,
  env: BrokerConnectionEnvironment,
  secrets: DecryptedBrokerSecret,
  input: PlaceRealOrderInput
): Promise<RealOrderRecord> {
  if (provider === 'BINANCE_SPOT') return placeBinanceOrder(env, secrets, input);
  if (provider === 'ALPACA_CRYPTO') return placeAlpacaOrder(env, secrets, input);
  return placeCoinbaseOrder(secrets, input);
}

export async function cancelBrokerOrder(
  provider: BrokerProviderId,
  env: BrokerConnectionEnvironment,
  secrets: DecryptedBrokerSecret,
  orderId: string,
  symbol?: string
): Promise<void> {
  if (provider === 'BINANCE_SPOT') {
    const rawSym = symbol && PAIR_TO_BINANCE[symbol as TradingPair] ? PAIR_TO_BINANCE[symbol as TradingPair] : symbol || 'BTCUSDT';
    const res = await binanceSignedRequest(
      env,
      'DELETE',
      '/api/v3/order',
      { symbol: rawSym, orderId },
      secrets
    );
    if (!res.ok) {
      throw new Error(extractProviderError(res.status, res.data, res.rawText, 'Binance cancel'));
    }
    return;
  }

  if (provider === 'ALPACA_CRYPTO') {
    const res = await fetchBrokerJson(`${alpacaBaseUrl(env)}/v2/orders/${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
      headers: alpacaHeaders(secrets),
    });
    if (!res.ok && res.status !== 204) {
      throw new Error(extractProviderError(res.status, res.data, res.rawText, 'Alpaca cancel'));
    }
    return;
  }

  const path = '/api/v3/brokerage/orders/batch_cancel';
  const jwt = buildCoinbaseJwt(secrets.apiKey, secrets.apiSecret, 'POST', path);
  const res = await fetchBrokerJson(`https://api.coinbase.com${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ order_ids: [orderId] }),
  });
  if (!res.ok) {
    throw new Error(extractProviderError(res.status, res.data, res.rawText, 'Coinbase cancel'));
  }
}
