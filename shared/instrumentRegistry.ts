import {
  SUPPORTED_PAIRS,
  type BrokerProviderId,
  type MarketAssetClass,
  type OrderIntent,
  type OrderType,
  type PositionSide,
  type TradingPair,
} from './types.ts';

export interface InstrumentCapability {
  provider: BrokerProviderId | 'DEMO_PERP_MARGIN' | 'ALPACA_EQUITIES' | 'NSE_INDIA';
  symbol: string;
  assetClass: MarketAssetClass;
  marketLabel: string;
  longSupported: boolean;
  shortSupported: boolean;
  marginSupported: boolean;
  borrowingRequiredForShort: boolean;
  maxLeverage: number;
  maintenanceMarginRate: number; // e.g., 0.005 = 0.5%
  fundingRate8hPct: number; // e.g., 0.01 = 0.01% per 8h
  minOrderQty: number;
  minOrderNotionalUsd: number;
  settlementRules: string;
  tradingHours: string;
  supportedOrderTypes: OrderType[];
  regulatoryRestrictions: string[];
  isReferenceProfile?: boolean;
}

const MIN_QTY_BY_PAIR: Record<TradingPair, number> = {
  'BTC/USDT': 0.0001,
  'ETH/USDT': 0.001,
  'SOL/USDT': 0.01,
  'BNB/USDT': 0.01,
  'XRP/USDT': 1,
  'DOGE/USDT': 10,
  'ADA/USDT': 1,
  'LINK/USDT': 0.1,
  'AVAX/USDT': 0.1,
};

const ALL_SIX_ORDER_TYPES: OrderType[] = [
  'MARKET',
  'LIMIT',
  'STOP_MARKET',
  'STOP_LIMIT',
  'TAKE_PROFIT',
  'OCO',
];

const NO_OCO_ORDER_TYPES: OrderType[] = [
  'MARKET',
  'LIMIT',
  'STOP_MARKET',
  'STOP_LIMIT',
  'TAKE_PROFIT',
];

export const REFERENCE_MARKET_CAPABILITIES: InstrumentCapability[] = [
  {
    provider: 'ALPACA_EQUITIES',
    symbol: 'AAPL',
    assetClass: 'US_EQUITY',
    marketLabel: 'US Equities Margin (SEC / Reg-T)',
    longSupported: true,
    shortSupported: true,
    marginSupported: true,
    borrowingRequiredForShort: true,
    maxLeverage: 2,
    maintenanceMarginRate: 0.25,
    fundingRate8hPct: 0.003,
    minOrderQty: 0.01,
    minOrderNotionalUsd: 1,
    settlementRules: 'T+1 US equity clearing; Reg-T initial margin 50% (2x overnight), 25% maintenance.',
    tradingHours: '09:30–16:00 ET (Extended: 04:00–20:00 ET)',
    supportedOrderTypes: ['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT', 'TAKE_PROFIT'],
    regulatoryRestrictions: [
      'Short selling permitted only when broker confirms margin enabled, Easy-To-Borrow (ETB) locate, and Regulation SHO uptick/SSR compliance.',
      'Pattern Day Trader ($25,000 minimum equity) rule applies above 3 day trades in 5 rolling business days.',
    ],
    isReferenceProfile: true,
  },
  {
    provider: 'NSE_INDIA',
    symbol: 'RELIANCE.NSE (CNC Delivery)',
    assetClass: 'INDIA_NSE_EQUITY',
    marketLabel: 'India NSE Equity Delivery (CNC · SEBI Regulated)',
    longSupported: true,
    shortSupported: false,
    marginSupported: false,
    borrowingRequiredForShort: false,
    maxLeverage: 1,
    maintenanceMarginRate: 1.0,
    fundingRate8hPct: 0,
    minOrderQty: 1,
    minOrderNotionalUsd: 5,
    settlementRules: 'T+1 NSE/BSE rolling demat delivery settlement. 100% upfront cash required.',
    tradingHours: '09:15–15:30 IST (Mon–Fri, excluding NSE holidays)',
    supportedOrderTypes: ['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT'],
    regulatoryRestrictions: [
      'SEBI Prohibition: Naked short selling in Cash/Delivery (CNC) equities is strictly prohibited for retail and institutional accounts.',
      'Carry-forward equity shorting requires SEBI SLBM (Securities Lending & Borrowing Mechanism) borrow contract.',
    ],
    isReferenceProfile: true,
  },
  {
    provider: 'NSE_INDIA',
    symbol: 'TCS.NSE (MIS Intraday)',
    assetClass: 'INDIA_NSE_EQUITY',
    marketLabel: 'India NSE Equity Intraday (MIS · SEBI Regulated)',
    longSupported: true,
    shortSupported: true,
    marginSupported: true,
    borrowingRequiredForShort: false,
    maxLeverage: 5,
    maintenanceMarginRate: 0.2,
    fundingRate8hPct: 0,
    minOrderQty: 1,
    minOrderNotionalUsd: 5,
    settlementRules: 'Intraday only: all open MIS Long and Short positions must be squared off prior to 15:20 IST (SEBI peak-margin rules).',
    tradingHours: '09:15–15:20 IST MIS window (Market closes 15:30 IST)',
    supportedOrderTypes: ['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT'],
    regulatoryRestrictions: [
      'Intraday short positions cannot be converted to CNC overnight delivery without SLBM securities borrow.',
      'SEBI upfront VAR + ELM peak-margin penalty applies on margin shortfall.',
    ],
    isReferenceProfile: true,
  },
  {
    provider: 'NSE_INDIA',
    symbol: 'NIFTY_FUT.NSE (F&O)',
    assetClass: 'INDIA_NSE_FNO',
    marketLabel: 'India NSE Index Futures (NRML / MIS · SEBI Regulated)',
    longSupported: true,
    shortSupported: true,
    marginSupported: true,
    borrowingRequiredForShort: false,
    maxLeverage: 5,
    maintenanceMarginRate: 0.12,
    fundingRate8hPct: 0,
    minOrderQty: 25,
    minOrderNotionalUsd: 500,
    settlementRules: 'Daily MTM cash settlement with monthly contract expiry on last Thursday; NRML requires full SPAN + Exposure margin.',
    tradingHours: '09:15–15:30 IST (Mon–Fri)',
    supportedOrderTypes: ['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT'],
    regulatoryRestrictions: [
      'Orders must be placed in exchange-defined contract lot multiples (e.g., NIFTY lot size 25/75).',
      'Two-way Long/Short permitted natively via NSE derivatives clearing corporation.',
    ],
    isReferenceProfile: true,
  },
];

export function getInstrumentCapability(
  provider: BrokerProviderId | 'DEMO',
  symbol: TradingPair
): InstrumentCapability {
  const minQty = MIN_QTY_BY_PAIR[symbol] ?? 0.001;

  if (provider === 'DEMO') {
    return {
      provider: 'DEMO_PERP_MARGIN',
      symbol,
      assetClass: 'CRYPTO_MARGIN_PERP',
      marketLabel: 'Demo Two-Way Margin & Perpetuals ($100K Virtual)',
      longSupported: true,
      shortSupported: true,
      marginSupported: true,
      borrowingRequiredForShort: false,
      maxLeverage: 10,
      maintenanceMarginRate: 0.005, // 0.5% MMR
      fundingRate8hPct: 0.01, // 0.01% per 8h simulated carry
      minOrderQty: minQty,
      minOrderNotionalUsd: 10,
      settlementRules: 'Continuous virtual MTM margin settlement; funding/borrow accrued on open leveraged & short positions.',
      tradingHours: '24/7 Continuous Digital Asset Market',
      supportedOrderTypes: [...ALL_SIX_ORDER_TYPES],
      regulatoryRestrictions: [
        'Paper simulation only using $100,000 virtual capital; no real exchange funds at risk.',
      ],
    };
  }

  if (provider === 'BINANCE_SPOT') {
    return {
      provider: 'BINANCE_SPOT',
      symbol,
      assetClass: 'CRYPTO_SPOT',
      marketLabel: 'Binance Spot Exchange (Cash Settlement)',
      longSupported: true,
      shortSupported: false,
      marginSupported: false,
      borrowingRequiredForShort: true,
      maxLeverage: 1,
      maintenanceMarginRate: 1.0,
      fundingRate8hPct: 0,
      minOrderQty: minQty,
      minOrderNotionalUsd: 10,
      settlementRules: 'Immediate spot asset delivery; SELL orders require existing free base-asset balance.',
      tradingHours: '24/7 Continuous Spot Market',
      supportedOrderTypes: [...ALL_SIX_ORDER_TYPES],
      regulatoryRestrictions: [
        'Spot-only adapter: Short selling is blocked because naked shorting is unsupported without verified Cross/Isolated Margin borrow or Futures account permissions.',
      ],
    };
  }

  if (provider === 'COINBASE_ADVANCED') {
    return {
      provider: 'COINBASE_ADVANCED',
      symbol,
      assetClass: 'CRYPTO_SPOT',
      marketLabel: 'Coinbase Advanced Trade Spot (Cash Settlement)',
      longSupported: true,
      shortSupported: false,
      marginSupported: false,
      borrowingRequiredForShort: true,
      maxLeverage: 1,
      maintenanceMarginRate: 1.0,
      fundingRate8hPct: 0,
      minOrderQty: minQty,
      minOrderNotionalUsd: 10,
      settlementRules: 'Immediate spot cash settlement; SELL requires existing held base-asset inventory.',
      tradingHours: '24/7 Continuous Spot Market',
      supportedOrderTypes: [...NO_OCO_ORDER_TYPES],
      regulatoryRestrictions: [
        'Spot-only adapter: Short selling and OCO spot routing are unsupported; use separate limit/stop orders to exit existing spot holdings.',
      ],
    };
  }

  // ALPACA_CRYPTO
  return {
    provider: 'ALPACA_CRYPTO',
    symbol,
    assetClass: 'CRYPTO_SPOT',
    marketLabel: 'Alpaca Crypto Spot (Non-Marginable Asset)',
    longSupported: true,
    shortSupported: false,
    marginSupported: false,
    borrowingRequiredForShort: true,
    maxLeverage: 1,
    maintenanceMarginRate: 1.0,
    fundingRate8hPct: 0,
    minOrderQty: minQty,
    minOrderNotionalUsd: 10,
    settlementRules: 'Non-marginable crypto spot settlement; crypto pairs on Alpaca cannot be shorted or purchased on margin.',
    tradingHours: '24/7 Continuous Spot Market',
    supportedOrderTypes: [...NO_OCO_ORDER_TYPES],
    regulatoryRestrictions: [
      'Alpaca Crypto spot pairs are non-marginable and cannot be sold short; OCO bracket legs are unsupported on Alpaca Crypto.',
      'Note: Margin shorting on Alpaca applies only to verified marginable US Equities with Easy-To-Borrow status.',
    ],
  };
}

export function listCapabilitiesForMode(
  provider: BrokerProviderId | 'DEMO'
): {
  instruments: InstrumentCapability[];
  referenceMarkets: InstrumentCapability[];
} {
  return {
    instruments: SUPPORTED_PAIRS.map((sym) => getInstrumentCapability(provider, sym)),
    referenceMarkets: REFERENCE_MARKET_CAPABILITIES,
  };
}

export function derivePositionSideFromIntent(intent: OrderIntent): PositionSide {
  return intent.endsWith('_SHORT') ? 'SHORT' : 'LONG';
}

export function deriveExchangeSideFromIntent(intent: OrderIntent): 'BUY' | 'SELL' {
  if (
    intent === 'OPEN_LONG' ||
    intent === 'ADD_LONG' ||
    intent === 'REDUCE_SHORT' ||
    intent === 'CLOSE_SHORT'
  ) {
    return 'BUY';
  }
  return 'SELL';
}

export function isOpeningOrAddingIntent(intent: OrderIntent): boolean {
  return (
    intent === 'OPEN_LONG' ||
    intent === 'ADD_LONG' ||
    intent === 'OPEN_SHORT' ||
    intent === 'ADD_SHORT'
  );
}

export function isClosingOrReducingIntent(intent: OrderIntent): boolean {
  return !isOpeningOrAddingIntent(intent);
}

export function validateInstrumentCapability(params: {
  capability: InstrumentCapability;
  intent: OrderIntent;
  orderType: OrderType;
  quantity: number;
  price: number;
  leverage: number;
}): { ok: true } | { ok: false; error: string } {
  const { capability, intent, orderType, quantity, price, leverage } = params;

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ok: false, error: 'Order quantity must be greater than zero.' };
  }
  if (quantity < capability.minOrderQty) {
    return {
      ok: false,
      error: `Minimum order quantity for ${capability.symbol} on ${capability.provider} is ${capability.minOrderQty}.`,
    };
  }
  if (price > 0 && quantity * price < capability.minOrderNotionalUsd) {
    return {
      ok: false,
      error: `Minimum order value for ${capability.symbol} on ${capability.provider} is $${capability.minOrderNotionalUsd.toFixed(2)}.`,
    };
  }

  if (!capability.supportedOrderTypes.includes(orderType)) {
    return {
      ok: false,
      error: `Order type ${orderType} is not supported for ${capability.symbol} on ${capability.provider}. Supported: ${capability.supportedOrderTypes.join(', ')}.`,
    };
  }

  const posSide = derivePositionSideFromIntent(intent);
  if (posSide === 'LONG' && !capability.longSupported) {
    return { ok: false, error: `Long positions are not supported on ${capability.provider} for ${capability.symbol}.` };
  }
  if (posSide === 'SHORT' && !capability.shortSupported) {
    return {
      ok: false,
      error: `Short selling is unsupported for ${capability.symbol} on ${capability.provider} (${capability.marketLabel}). Spot/CNC accounts cannot open naked short positions without verified margin borrowing or derivatives.`,
    };
  }

  if (!Number.isFinite(leverage) || leverage < 1) {
    return { ok: false, error: 'Leverage must be at least 1x.' };
  }
  if (leverage > capability.maxLeverage) {
    return {
      ok: false,
      error: `Requested leverage (${leverage}x) exceeds ${capability.provider} maximum (${capability.maxLeverage}x) for ${capability.symbol}.`,
    };
  }
  if (leverage > 1 && !capability.marginSupported) {
    return {
      ok: false,
      error: `Margin leverage (${leverage}x) is not supported for ${capability.symbol} on ${capability.provider} (1x cash settlement only).`,
    };
  }

  return { ok: true };
}

export function calculateMarginAndLiquidation(params: {
  side: PositionSide;
  entryPrice: number;
  quantity: number;
  leverage: number;
  maintenanceMarginRate?: number;
}): {
  notionalUsd: number;
  requiredMarginUsd: number;
  liquidationPrice: number | null;
} {
  const { side, entryPrice, quantity } = params;
  const leverage = Math.max(1, Number(params.leverage) || 1);
  const mmr = params.maintenanceMarginRate ?? 0.005;
  const notionalUsd = Math.round(quantity * entryPrice * 10000) / 10000;
  const requiredMarginUsd = Math.round((notionalUsd / leverage) * 10000) / 10000;

  if (entryPrice <= 0 || quantity <= 0) {
    return { notionalUsd: 0, requiredMarginUsd: 0, liquidationPrice: null };
  }

  if (side === 'LONG') {
    if (leverage <= 1) {
      // Unlevered 1x Long spot/cash position cannot be liquidated
      return { notionalUsd, requiredMarginUsd, liquidationPrice: null };
    }
    const rawLiq = entryPrice * (1 - 1 / leverage + mmr);
    return {
      notionalUsd,
      requiredMarginUsd,
      liquidationPrice: Math.max(0.0001, Math.round(rawLiq * 10000) / 10000),
    };
  }

  // SHORT positions always carry finite upside liquidation threshold (even at 1x because short losses are unbounded above entry)
  const rawLiq = entryPrice * (1 + 1 / leverage - mmr);
  return {
    notionalUsd,
    requiredMarginUsd,
    liquidationPrice: Math.max(entryPrice * 1.01, Math.round(rawLiq * 10000) / 10000),
  };
}

export function computeClientHoldingMetrics<
  T extends {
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
    updatedAt?: string;
  },
>(
  h: T,
  markPrice: number,
  fundingRate8hPct = 0.01,
  nowMs = Date.now()
) {
  const side: PositionSide = h.side || 'LONG';
  const leverage = Math.max(1, Number(h.leverage || 1));
  const marginUsed = h.marginUsed !== undefined ? Number(h.marginUsed) : Number(h.costBasis);
  const prevFunding = Number(h.accumulatedFunding || 0);

  let accrued = 0;
  if ((side === 'SHORT' || leverage > 1) && h.lastFundingAt) {
    const lastMs = Date.parse(h.lastFundingAt);
    if (Number.isFinite(lastMs) && nowMs > lastMs) {
      const elapsedHours = Math.min(720, (nowMs - lastMs) / (1000 * 60 * 60));
      if (elapsedHours >= 0.01) {
        const notional = h.quantity * markPrice;
        accrued = Math.round(notional * (fundingRate8hPct / 100) * (elapsedHours / 8) * 10000) / 10000;
      }
    }
  }
  const accumulatedFunding = Math.round((prevFunding + accrued) * 10000) / 10000;
  const marketValue = Math.round(h.quantity * markPrice * 10000) / 10000;
  const pricePnl =
    side === 'LONG'
      ? (markPrice - h.avgEntryPrice) * h.quantity
      : (h.avgEntryPrice - markPrice) * h.quantity;
  const unrealizedPnl = Math.round((pricePnl - accumulatedFunding) * 10000) / 10000;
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
    ...h,
    side,
    leverage,
    marginUsed,
    liquidationPrice,
    realizedPnl: Number(h.realizedPnl || 0),
    accumulatedFunding,
    currentPrice: markPrice,
    marketValue,
    unrealizedPnl,
    unrealizedPnlPct,
    openedAt: h.openedAt || h.updatedAt || new Date(nowMs).toISOString(),
    lastFundingAt: h.lastFundingAt || h.openedAt || new Date(nowMs).toISOString(),
    status: h.status || ('OPEN' as const),
  };
}

export function holdingDocId(symbol: TradingPair, side: PositionSide = 'LONG'): string {
  const base = symbol.replace('/', '_');
  return side === 'SHORT' ? `${base}__SHORT` : base;
}


