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

export const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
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

export type PositionSide = 'LONG' | 'SHORT';

export type OrderIntent =
  | 'OPEN_LONG'
  | 'ADD_LONG'
  | 'REDUCE_LONG'
  | 'CLOSE_LONG'
  | 'OPEN_SHORT'
  | 'ADD_SHORT'
  | 'REDUCE_SHORT'
  | 'CLOSE_SHORT';

export type MarketAssetClass = 'CRYPTO_SPOT' | 'CRYPTO_MARGIN_PERP' | 'US_EQUITY' | 'INDIA_NSE_EQUITY' | 'INDIA_NSE_FNO';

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
  usedMargin: number;
  freeMargin: number;
  longExposureUsd: number;
  shortExposureUsd: number;
  totalFundingPaid: number;
  updatedAt: string;
}

export interface Holding {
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
  currentPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  allocationPct: number;
  stopLoss: number | null;
  takeProfit: number | null;
  openedAt: string;
  lastFundingAt?: string;
  status: 'OPEN' | 'LIQUIDATED';
  updatedAt: string;
}

export type OrderType =
  | 'MARKET'
  | 'LIMIT'
  | 'STOP_MARKET'
  | 'STOP_LIMIT'
  | 'TAKE_PROFIT'
  | 'OCO';

export type AccountMode = 'DEMO' | 'REAL';

export interface OrderRecord {
  id: string;
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  positionSide?: PositionSide;
  intent?: OrderIntent;
  leverage?: number;
  marginImpact?: number;
  fundingCost?: number;
  type: OrderType;
  status: 'PENDING' | 'FILLED' | 'CANCELLED' | 'REJECTED';
  quantity: number;
  requestedPrice: number;
  limitPrice: number | null;
  triggerPrice?: number | null;
  ocoTargetPrice?: number | null;
  ocoStopPrice?: number | null;
  accountMode?: AccountMode;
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
  positionSide?: PositionSide;
  intent?: OrderIntent;
  leverage?: number;
  fundingCost?: number;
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
  maxLeverage?: number;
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
  | 'AI_ASSISTED'
  | 'GRID';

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

// ---------------------------------------------------------------------------
// Quant & AI Intelligence Platform Types (Modules 1 - 15)
// ---------------------------------------------------------------------------

export const PREDICTION_HORIZONS = ['15m', '1h', '4h', '12h', '24h', '3d', '7d'] as const;
export type PredictionHorizon = (typeof PREDICTION_HORIZONS)[number];

export type MLModelId =
  | 'xgboost'
  | 'lightgbm'
  | 'random_forest'
  | 'lstm'
  | 'gru'
  | 'statistical_baseline'
  | 'technical_indicator'
  | 'ensemble';

export type MarketRegime = 'TRENDING_UP' | 'TRENDING_DOWN' | 'RANGING' | 'HIGH_VOLATILITY';

export interface ModelValidationMetrics {
  maePct: number;
  rmsePct: number;
  directionalAccuracyPct: number;
  walkForwardSharpe: number;
  r2Score: number;
  outOfSampleSamples: number;
}

export interface ModelRegistryEntry {
  id: MLModelId;
  name: string;
  family: string;
  version: string;
  trainingPeriod: string;
  datasetInfo: string;
  engineBackend: string;
  supportedHorizons: PredictionHorizon[];
  deterministicSeed: number;
  lastTrainingDate: string;
  status: 'ACTIVE' | 'BASELINE' | 'EXPERIMENTAL';
  driftStatus: 'NOMINAL' | 'DRIFT_WARNING' | 'DEGRADED';
  validationMetrics: ModelValidationMetrics;
  baselineComparisonPct: number;
}

export interface ModelForecastBreakdown {
  modelId: MLModelId;
  modelName: string;
  version: string;
  predictedPrice: number;
  expectedChangePct: number;
  bullishProb: number;
  bearishProb: number;
  neutralProb: number;
  weight: number;
  validationRmsePct: number;
  directionalAccuracyPct: number;
}

export interface ForecastPathPoint {
  time: number; // Unix seconds
  central: number;
  lower: number;
  upper: number;
}

export interface PricePredictionRecord {
  id: string;
  uid?: string;
  symbol: TradingPair;
  horizon: PredictionHorizon;
  horizonSeconds: number;
  modelId: MLModelId;
  modelVersion: string;
  seed: number;
  dataSource: DataSource;
  marketRegime: MarketRegime;
  currentPrice: number;
  forecastPrice: number;
  forecastLow: number;
  forecastHigh: number;
  expectedChangePct: number;
  bullishProb: number;
  bearishProb: number;
  neutralProb: number;
  modelUncertaintyPct: number;
  volatilityAnnualizedPct: number;
  forecastTimestamp: string;
  expiresAt: string;
  status: 'PENDING' | 'EVALUATED';
  actualPrice: number | null;
  actualChangePct: number | null;
  absErrorUsd: number | null;
  pctError: number | null;
  directionCorrect: boolean | null;
  withinInterval: boolean | null;
  brierScore: number | null;
  evaluatedAt: string | null;
  modelBreakdown: ModelForecastBreakdown[];
  forecastPath: ForecastPathPoint[];
}

export interface PredictionAccuracyMetrics {
  totalPredictions: number;
  evaluatedCount: number;
  pendingCount: number;
  maePct: number;
  rmsePct: number;
  mapePct: number | null;
  directionalAccuracyPct: number;
  brierScore: number;
  intervalCoveragePct: number;
  calibrationErrorPct: number;
  driftStatus: 'NOMINAL' | 'DRIFT_WARNING' | 'DEGRADED';
  driftNote: string;
}

export type TechnicalPatternType =
  | 'GOLDEN_CROSS'
  | 'DEATH_CROSS'
  | 'BULLISH_DIVERGENCE'
  | 'BEARISH_DIVERGENCE'
  | 'BREAKOUT'
  | 'BREAKDOWN'
  | 'TREND_REVERSAL_BULL'
  | 'TREND_REVERSAL_BEAR';

export interface DetectedTechnicalSignal {
  type: TechnicalPatternType;
  label: string;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  strength: 'HIGH' | 'MODERATE' | 'LOW';
  explanation: string;
}

export interface AdvancedTechnicalReport {
  symbol: TradingPair;
  timeframe: Timeframe;
  currentPrice: number;
  rsi14: number | null;
  macd: number | null;
  macdSignal: number | null;
  macdHist: number | null;
  ema9: number | null;
  ema20: number | null;
  ema50: number | null;
  ema100: number | null;
  ema200: number | null;
  sma20: number | null;
  sma50: number | null;
  bbUpper: number | null;
  bbMiddle: number | null;
  bbLower: number | null;
  atr14: number | null;
  atrPct: number | null;
  adx14: number | null;
  plusDi: number | null;
  minusDi: number | null;
  vwap: number | null;
  stochRsiK: number | null;
  stochRsiD: number | null;
  obv: number | null;
  obvSlopePct: number | null;
  volumeMa20: number | null;
  volumeRatio: number | null;
  supportLevels: number[];
  resistanceLevels: number[];
  marketRegime: MarketRegime;
  trendBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  compositeScore: number;
  detectedSignals: DetectedTechnicalSignal[];
  calculatedAt: string;
}

export type SentimentLabel =
  | 'Very Bullish'
  | 'Bullish'
  | 'Neutral'
  | 'Bearish'
  | 'Very Bearish';

export interface FearGreedPoint {
  value: number;
  classification: string;
  timestamp: string;
}

export interface SentimentHeadline {
  id: string;
  title: string;
  source: string;
  url: string;
  publishedAt: string;
  relatedAssets: TradingPair[];
  sentimentScore: number; // -1 to +1
  sentimentLabel: SentimentLabel;
  impactLevel: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface AssetSentimentScore {
  symbol: TradingPair;
  score: number; // -100 to +100
  label: SentimentLabel;
  headlineCount: number;
  bullishMentions: number;
  bearishMentions: number;
  momentum24hPct: number;
}

export interface MarketSentimentSnapshot {
  overallScore: number; // -100 to +100
  overallLabel: SentimentLabel;
  fearGreedCurrent: FearGreedPoint | null;
  fearGreedHistory: FearGreedPoint[];
  fearGreedStatus: 'LIVE' | 'UNAVAILABLE';
  newsFeedStatus: 'LIVE' | 'UNAVAILABLE';
  newsFeedNote: string;
  headlines: SentimentHeadline[];
  assetSentiments: AssetSentimentScore[];
  volatilityEvents: string[];
  fetchedAt: string;
}

export type AnomalyCategory =
  | 'VOLUME_SPIKE'
  | 'PRICE_SHOCK'
  | 'VOLATILITY_EXPANSION'
  | 'UNUSUAL_ACTIVITY'
  | 'MOMENTUM_ACCELERATION'
  | 'BREAKOUT_SETUP';

export interface MarketAnomaly {
  id: string;
  symbol: TradingPair;
  category: AnomalyCategory;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  direction: 'UP' | 'DOWN' | 'NEUTRAL';
  currentPrice: number;
  metricLabel: string;
  metricValue: number;
  baselineValue: number;
  zScore: number;
  explanation: string;
  detectedAt: string;
  dataSource: DataSource;
}

export interface OptimizerCandidateResult {
  rank: number;
  params: Record<string, number>;
  stopLossPct: number;
  takeProfitPct: number;
  inSampleReturnPct: number;
  inSampleSharpe: number;
  outOfSampleReturnPct: number;
  outOfSampleSharpe: number;
  outOfSampleSortino: number;
  outOfSampleCalmar: number;
  maxDrawdownPct: number;
  winRatePct: number;
  totalTrades: number;
  overfitRatio: number;
  robustnessScore: number;
}

export interface StrategyExperimentResult {
  id: string;
  uid?: string;
  symbol: TradingPair;
  timeframe: Timeframe;
  strategyType: StrategyType;
  objective: 'SHARPE' | 'SORTINO' | 'CALMAR' | 'RETURN_OVER_DD';
  trainSplitPct: number;
  walkForwardFolds: number;
  feePct: number;
  slippagePct: number;
  candidatesEvaluated: number;
  dataSource: DataSource;
  bestCandidate: OptimizerCandidateResult;
  topCandidates: OptimizerCandidateResult[];
  overfittingWarning: string | null;
  createdAt: string;
}

export interface MonteCarloResult {
  id: string;
  uid?: string;
  symbol: TradingPair | 'PORTFOLIO';
  startingCapital: number;
  numSimulations: number;
  horizonDays: number;
  seed: number;
  annualizedDriftPct: number;
  annualizedVolPct: number;
  medianFinalValue: number;
  meanFinalValue: number;
  p5FinalValue: number;
  p25FinalValue: number;
  p75FinalValue: number;
  p95FinalValue: number;
  medianMaxDrawdownPct: number;
  p95MaxDrawdownPct: number;
  probabilityOfLossPct: number;
  expectedShortfall95Usd: number;
  samplePaths: number[][]; // ~24 representative paths for fan visualization
  returnHistogram: Array<{ bucketLabel: string; count: number; pct: number }>;
  disclaimer: string;
  createdAt: string;
}

export type AISignalTier =
  | 'Strong bullish'
  | 'Bullish'
  | 'Neutral'
  | 'Bearish'
  | 'Strong bearish';

export type AIOpportunityType = 'LONG_OPPORTUNITY' | 'SHORT_OPPORTUNITY' | 'WAIT_NEUTRAL';

export interface AISignalRecord {
  id: string;
  uid?: string;
  symbol: TradingPair;
  horizon: PredictionHorizon;
  tier: AISignalTier;
  direction: 'BUY' | 'SELL' | 'HOLD';
  opportunityType?: AIOpportunityType;
  currentPrice: number;
  forecastRangeLow: number;
  forecastRangeHigh: number;
  expectedChangePct: number;
  entryZoneLow?: number;
  entryZoneHigh?: number;
  invalidationPrice?: number;
  stopLossPrice: number;
  takeProfit1Price: number;
  takeProfit2Price: number;
  riskRewardRatio: number;
  riskLevel: 'LOW' | 'MODERATE' | 'HIGH' | 'EXTREME';
  calibratedConfidencePct: number;
  modelVersion: string;
  supportingEvidence: string[];
  conflictingEvidence: string[];
  technicalScore: number;
  mlBullishProb: number;
  sentimentScore: number;
  trendDirection?: string;
  momentumSummary?: string;
  volumeConfirmation?: string;
  volatilitySummary?: string;
  uncertaintyPct?: number;
  supportLevel?: number;
  resistanceLevel?: number;
  expiresAt?: string;
  paperExecutionStatus: 'NONE' | 'EXECUTED' | 'BLOCKED' | 'DISMISSED';
  executedOrderId: string | null;
  generatedAt: string;
}

// ---------------------------------------------------------------------------
// Real Broker / Exchange Connections & Dual-Mode Audit Types
// ---------------------------------------------------------------------------

export type BrokerProviderId = 'BINANCE_SPOT' | 'COINBASE_ADVANCED' | 'ALPACA_CRYPTO';
export type BrokerConnectionEnvironment = 'LIVE' | 'SANDBOX';
export type BrokerConnectionStatus = 'CONNECTED' | 'ERROR' | 'REVOKED' | 'PERMISSION_REJECTED';

export interface BrokerConnectionSummary {
  id: string;
  uid: string;
  provider: BrokerProviderId;
  environment: BrokerConnectionEnvironment;
  label: string;
  maskedKeyLast4: string;
  permissions: string[];
  withdrawalEnabled: boolean;
  tradingEnabled: boolean;
  status: BrokerConnectionStatus;
  realTradingActive: boolean;
  lastVerifiedAt: string | null;
  lastHealthLatencyMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RealAssetBalance {
  asset: string;
  free: number;
  locked: number;
  total: number;
  usdValue: number | null;
}

export interface RealOrderRecord {
  orderId: string;
  clientOrderId: string;
  provider: BrokerProviderId;
  symbol: string;
  side: 'BUY' | 'SELL';
  type: OrderType;
  status: 'PENDING' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELLED' | 'REJECTED';
  quantity: number;
  filledQty: number;
  price: number | null;
  stopPrice: number | null;
  fee: number;
  feeAsset: string;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RealPositionRecord {
  symbol: string;
  side: PositionSide;
  quantity: number;
  avgEntryPrice: number;
  currentPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  marginUsed: number | null;
  liquidationPrice: number | null;
  status: 'OPEN';
}

export interface RealAccountSnapshot {
  connected: boolean;
  connectionId: string | null;
  provider: BrokerProviderId | null;
  environment: BrokerConnectionEnvironment | null;
  realTradingActive: boolean;
  tradingAllowed: boolean;
  withdrawalSafe: boolean;
  shortingEnabled?: boolean;
  marginEnabled?: boolean;
  totalEstimatedUsd: number | null;
  buyingPowerUsd?: number | null;
  balances: RealAssetBalance[];
  positions: RealPositionRecord[];
  openOrders: RealOrderRecord[];
  recentOrders: RealOrderRecord[];
  fetchedAt: string;
  error: string | null;
}

export interface FeedHealthSnapshot {
  dataSource: DataSource;
  binanceLiveConnected: boolean;
  lastLiveUpdateAt: string | null;
  staleAgeSec: number;
  isStale: boolean;
}

export type AuditEventType =
  | 'ORDER_SUBMITTED'
  | 'ORDER_FILLED'
  | 'ORDER_CANCELLED'
  | 'ORDER_REJECTED'
  | 'POSITION_LIQUIDATED'
  | 'FUNDING_SETTLED'
  | 'RISK_BLOCKED'
  | 'RISK_HALT'
  | 'CONNECTION_ADDED'
  | 'CONNECTION_TESTED'
  | 'CONNECTION_ROTATED'
  | 'CONNECTION_REVOKED'
  | 'REAL_MODE_TOGGLED'
  | 'DEMO_RESET';

export interface AuditLogEntry {
  id: string;
  uid?: string;
  mode: AccountMode;
  eventType: AuditEventType;
  symbol: string | null;
  summary: string;
  details: string;
  createdAt: string;
}


