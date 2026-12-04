export const SUPPORTED_PAIRS = [
  'BTC/USDT',
  'ETH/USDT',
  'SOL/USDT',
  'BNB/USDT',
  'XRP/USDT',
  'DOGE/USDT',
  'ADA/USDT',
  'LINK/USDT',
  'AVAX/USDT',
] as const;

export type TradingPair = (typeof SUPPORTED_PAIRS)[number];

export const PAIR_NAMES: Record<TradingPair, string> = {
  'BTC/USDT': 'Bitcoin',
  'ETH/USDT': 'Ethereum',
  'SOL/USDT': 'Solana',
  'BNB/USDT': 'BNB',
  'XRP/USDT': 'XRP',
  'DOGE/USDT': 'Dogecoin',
  'ADA/USDT': 'Cardano',
  'LINK/USDT': 'Chainlink',
  'AVAX/USDT': 'Avalanche',
};

export const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export type DataSource = 'BINANCE_LIVE' | 'SIMULATED';

export interface TickerSnapshot {
  symbol: TradingPair;
  binanceSymbol: string;
  name: string;
  price: number;
  change24hPct: number;
  change24hAbs: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  quoteVolume24h: number;
  bid: number;
  ask: number;
  dataSource: DataSource;
  lastUpdated: string;
}

export interface Candle {
  time: number; // Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IndicatorSummary {
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHist: number | null;
  bbUpper: number | null;
  bbMiddle: number | null;
  bbLower: number | null;
  vwap: number | null;
  atr14: number | null;
  supportLevels: number[];
  resistanceLevels: number[];
  trendBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface OrderBookLevel {
  price: number;
  size: number;
  total: number;
}

export interface OrderBookSnapshot {
  symbol: TradingPair;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  spread: number;
  spreadPct: number;
  dataSource: DataSource;
}

export interface AccountState {
  initialCapital: number;
  availableCash: number;
  holdingsValue: number;
  totalEquity: number;
  unrealizedPnl: number;
  realizedPnl: number;
  todaysPnl: number;
  totalReturnPct: number;
  winRatePct: number;
  activePositionsCount: number;
  maxDrawdownPct: number;
  currentDrawdownPct: number;
  dailyPnlPct: number;
  dailyStartEquity: number;
  peakEquity: number;
  tradingHalted: boolean;
  haltReason: string | null;
  updatedAt: string;
}

export interface Holding {
  symbol: TradingPair;
  quantity: number;
  avgEntryPrice: number;
  costBasis: number;
  currentPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  allocationPct: number;
  stopLoss: number | null;
  takeProfit: number | null;
  updatedAt: string;
}

export interface OrderRecord {
  id: string;
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  status: 'PENDING' | 'FILLED' | 'CANCELLED' | 'REJECTED';
  quantity: number;
  requestedPrice: number;
  limitPrice: number | null;
  filledPrice: number | null;
  fee: number;
  slippageCost: number;
  stopLoss: number | null;
  takeProfit: number | null;
  strategyName: string;
  reason: string;
  rejectionReason: string | null;
  createdAt: string;
  filledAt: string | null;
}

export interface TradeJournalEntry {
  id: string;
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice: number | null;
  quantity: number;
  fees: number;
  realizedPnl: number;
  entryDate: string;
  exitDate: string | null;
  strategy: string;
  entryReason: string;
  exitReason: string | null;
  status: 'OPEN' | 'CLOSED';
}

export interface EquityPoint {
  timestamp: string;
  equity: number;
  cash: number;
  holdingsValue: number;
  unrealizedPnl: number;
  realizedPnl: number;
}

export interface RiskSettings {
  maxRiskPerTradePct: number;
  maxDailyLossPct: number;
  maxDrawdownPct: number;
  maxPositionExposurePct: number;
  maxSimultaneousPositions: number;
  defaultFeePct: number;
  defaultSlippagePct: number;
  theme: 'dark' | 'light';
  traderName: string;
  priceAlertsEnabled: boolean;
}

export type StrategyType =
  | 'EMA_CROSSOVER'
  | 'RSI_REVERSAL'
  | 'MACD_CROSSOVER'
  | 'BOLLINGER_REVERSAL'
  | 'VWAP_STRATEGY'
  | 'MOMENTUM_BREAKOUT'
  | 'MULTI_INDICATOR'
  | 'AI_ASSISTED';

export interface StrategyConfig {
  id: string;
  name: string;
  type: StrategyType;
  description: string;
  symbol: TradingPair;
  timeframe: Timeframe;
  params: Record<string, number>;
  entryRuleSummary: string;
  exitRuleSummary: string;
  stopLossPct: number;
  takeProfitPct: number;
  positionSizePct: number;
  isBuiltin: boolean;
  createdAt: string;
}

export interface BacktestTrade {
  tradeNumber: number;
  side: 'LONG';
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  fees: number;
  pnl: number;
  returnPct: number;
  exitReason: string;
}

export interface BacktestEquityPoint {
  time: number;
  equity: number;
  drawdownPct: number;
}

export interface BacktestResult {
  id: string;
  symbol: TradingPair;
  timeframe: Timeframe;
  strategyId: string;
  strategyName: string;
  startDate: string;
  endDate: string;
  initialCapital: number;
  feePct: number;
  slippagePct: number;
  totalReturnPct: number;
  netProfit: number;
  winRatePct: number;
  numTrades: number;
  maxDrawdownPct: number;
  profitFactor: number;
  sharpeRatio: number;
  avgWinningTrade: number;
  avgLosingTrade: number;
  dataSource: DataSource;
  equityCurve: BacktestEquityPoint[];
  trades: BacktestTrade[];
  createdAt: string;
}

export interface BotConfig {
  status: 'STOPPED' | 'RUNNING' | 'PAUSED';
  strategyId: string;
  strategyName: string;
  pairs: TradingPair[];
  intervalSec: number;
  maxPositionPct: number;
  stopLossPct: number;
  takeProfitPct: number;
  totalTrades: number;
  botPnl: number;
  startedAt: string | null;
  lastTickAt: string | null;
}

export interface BotLogEntry {
  id: string;
  timestamp: string;
  symbol: TradingPair;
  signal: 'BUY' | 'SELL' | 'HOLD';
  price: number;
  reason: string;
  actionTaken: string;
  orderId: string | null;
}

export interface AppNotification {
  id: string;
  type:
    | 'PRICE_ALERT'
    | 'SIGNAL'
    | 'ORDER_FILLED'
    | 'STOP_LOSS'
    | 'TAKE_PROFIT'
    | 'RISK_WARNING'
    | 'RISK_HALT'
    | 'AI_REPORT';
  title: string;
  message: string;
  symbol: string | null;
  severity: 'info' | 'success' | 'warning' | 'error';
  isRead: boolean;
  createdAt: string;
}

export interface PriceAlert {
  id: string;
  symbol: TradingPair;
  condition: 'ABOVE' | 'BELOW';
  targetPrice: number;
  triggered: boolean;
  createdAt: string;
}

export interface StructuredAIAnalysis {
  symbol: TradingPair;
  generatedAt: string;
  dataSource: DataSource;
  marketTrend: string;
  technicalAnalysis: string;
  bullishScenario: string;
  bearishScenario: string;
  riskLevel: string;
  potentialEntryZone: string;
  stopLossConsideration: string;
  takeProfitScenarios: string;
  confidenceEstimate: string;
  reasoningAndLimitations: string;
}

export interface AIChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  symbol: string | null;
  createdAt: string;
}

export interface TradingOpportunity {
  symbol: TradingPair;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  setup: string;
  price: number;
  rsi14: number | null;
  change24hPct: number;
  confidenceLabel: string;
}
