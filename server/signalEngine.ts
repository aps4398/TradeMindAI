import { analyzeTechnicalStructure } from '../shared/indicators.ts';
import {
  SUPPORTED_PAIRS,
  type AIOpportunityType,
  type AISignalRecord,
  type AISignalTier,
  type PredictionHorizon,
  type TradingPair,
} from '../shared/types.ts';
import { marketData } from './marketData.ts';
import { generatePricePrediction, HORIZON_TIMEFRAME_MAP } from './mlBridge.ts';
import { getMarketSentimentSnapshot } from './sentimentService.ts';

export async function generateAISignalForPair(
  symbol: TradingPair,
  horizon: PredictionHorizon = '4h'
): Promise<AISignalRecord> {
  const cfg = HORIZON_TIMEFRAME_MAP[horizon];
  const [{ candles }, { prediction }, sentimentSnap] = await Promise.all([
    marketData.getCandles(symbol, cfg.tf, 240),
    generatePricePrediction(symbol, horizon, 'ensemble'),
    getMarketSentimentSnapshot(),
  ]);

  const tech = analyzeTechnicalStructure(candles, symbol, cfg.tf);
  const assetSent = sentimentSnap.assetSentiments.find((s) => s.symbol === symbol);
  const sentScore = assetSent?.score ?? sentimentSnap.overallScore;

  // Weighted fusion: ML Ensemble (45%) + Technical Structure (35%) + Sentiment (20%)
  const mlScore = prediction.bullishProb - prediction.bearishProb; // -100..+100
  const techScore = tech.compositeScore; // -100..+100
  const fused = mlScore * 0.45 + techScore * 0.35 + sentScore * 0.2;

  let tier: AISignalTier = 'Neutral';
  let direction: 'BUY' | 'SELL' | 'HOLD' = 'HOLD';
  if (fused >= 28) {
    tier = 'Strong bullish';
    direction = 'BUY';
  } else if (fused >= 10) {
    tier = 'Bullish';
    direction = 'BUY';
  } else if (fused <= -28) {
    tier = 'Strong bearish';
    direction = 'SELL';
  } else if (fused <= -10) {
    tier = 'Bearish';
    direction = 'SELL';
  }

  const supportingEvidence: string[] = [];
  const conflictingEvidence: string[] = [];

  // Quantitative forecast evidence
  if (prediction.expectedChangePct > 0.1) {
    const line = `Quantitative Forecast Engine projects ${prediction.expectedChangePct >= 0 ? '+' : ''}${prediction.expectedChangePct.toFixed(2)}% (${prediction.bullishProb}% bullish prob) over ${horizon}.`;
    if (direction === 'SELL') conflictingEvidence.push(line);
    else supportingEvidence.push(line);
  } else if (prediction.expectedChangePct < -0.1) {
    const line = `Quantitative Forecast Engine projects ${prediction.expectedChangePct.toFixed(2)}% downside (${prediction.bearishProb}% bearish prob) over ${horizon}.`;
    if (direction === 'BUY') conflictingEvidence.push(line);
    else supportingEvidence.push(line);
  } else {
    conflictingEvidence.push(`Quantitative Forecast Engine directional probabilities are closely balanced (${prediction.bullishProb}% bull / ${prediction.bearishProb}% bear).`);
  }

  // Technical evidence
  if (tech.ema20 !== null && tech.ema50 !== null) {
    const aligned = tech.ema20 > tech.ema50;
    const msg = aligned
      ? `EMA 20 ($${tech.ema20.toFixed(2)}) above EMA 50 ($${tech.ema50.toFixed(2)}) trend alignment.`
      : `EMA 20 ($${tech.ema20.toFixed(2)}) below EMA 50 ($${tech.ema50.toFixed(2)}) downward trend.`;
    if ((direction === 'BUY' && !aligned) || (direction === 'SELL' && aligned)) {
      conflictingEvidence.push(msg);
    } else {
      supportingEvidence.push(msg);
    }
  }
  if (tech.rsi14 !== null) {
    if (tech.rsi14 > 70) {
      const msg = `RSI(14) at ${tech.rsi14} signals stretched overbought conditions.`;
      if (direction === 'BUY') conflictingEvidence.push(msg);
      else supportingEvidence.push(msg);
    } else if (tech.rsi14 < 30) {
      const msg = `RSI(14) at ${tech.rsi14} indicates oversold compression.`;
      if (direction === 'SELL') conflictingEvidence.push(msg);
      else supportingEvidence.push(msg);
    }
  }
  for (const sig of tech.detectedSignals.slice(0, 2)) {
    if ((direction === 'BUY' && sig.bias === 'BEARISH') || (direction === 'SELL' && sig.bias === 'BULLISH')) {
      conflictingEvidence.push(sig.label + ': ' + sig.explanation);
    } else {
      supportingEvidence.push(sig.label + ': ' + sig.explanation);
    }
  }

  // Sentiment & Volatility checks
  if (Math.abs(sentScore) >= 15) {
    const msg = `Market sentiment for ${symbol} is ${assetSent?.label || sentimentSnap.overallLabel} (score ${sentScore}/100).`;
    if ((direction === 'BUY' && sentScore < 0) || (direction === 'SELL' && sentScore > 0)) {
      conflictingEvidence.push(msg);
    } else {
      supportingEvidence.push(msg);
    }
  }
  if (prediction.modelUncertaintyPct >= 55) {
    conflictingEvidence.push(`Elevated model dispersion & uncertainty (${prediction.modelUncertaintyPct}%).`);
  }

  // ATR-scaled SL and TP levels
  const px = prediction.currentPrice;
  const atr = tech.atr14 && tech.atr14 > 0 ? tech.atr14 : px * 0.015;
  const stopDist = Math.max(atr * 1.5, px * 0.012);
  const stopLossPrice =
    direction === 'SELL'
      ? marketData.roundPrice(symbol, px + stopDist)
      : marketData.roundPrice(symbol, Math.max(0.0001, px - stopDist));
  const takeProfit1Price =
    direction === 'SELL'
      ? marketData.roundPrice(symbol, Math.max(0.0001, px - stopDist * 1.8))
      : marketData.roundPrice(symbol, px + stopDist * 1.8);
  const takeProfit2Price =
    direction === 'SELL'
      ? marketData.roundPrice(symbol, Math.max(0.0001, px - stopDist * 3.0))
      : marketData.roundPrice(symbol, px + stopDist * 3.0);

  const riskRewardRatio = 1.8;
  const riskLevel: AISignalRecord['riskLevel'] =
    prediction.volatilityAnnualizedPct > 95 || prediction.modelUncertaintyPct > 68
      ? 'EXTREME'
      : prediction.volatilityAnnualizedPct > 65
        ? 'HIGH'
        : prediction.volatilityAnnualizedPct > 35
          ? 'MODERATE'
          : 'LOW';

  const disagreementPenalty = conflictingEvidence.length * 4.5;
  const calibratedConfidencePct = Number(
    Math.max(25, Math.min(84, Math.abs(fused) * 0.9 + 38 - disagreementPenalty)).toFixed(1)
  );

  const opportunityType: AIOpportunityType =
    direction === 'BUY'
      ? 'LONG_OPPORTUNITY'
      : direction === 'SELL'
        ? 'SHORT_OPPORTUNITY'
        : 'WAIT_NEUTRAL';

  const entryZoneLow = marketData.roundPrice(
    symbol,
    direction === 'SELL' ? px - atr * 0.25 : px - atr * 0.6
  );
  const entryZoneHigh = marketData.roundPrice(
    symbol,
    direction === 'SELL' ? px + atr * 0.6 : px + atr * 0.25
  );
  const invalidationPrice = stopLossPrice;

  const trendDirection =
    tech.ema20 !== null && tech.ema50 !== null
      ? `${tech.trendBias} (EMA20 $${tech.ema20.toFixed(2)} ${tech.ema20 >= tech.ema50 ? '>' : '<'} EMA50 $${tech.ema50.toFixed(2)})`
      : tech.trendBias;
  const momentumSummary =
    tech.rsi14 !== null
      ? `RSI(14) ${tech.rsi14.toFixed(1)} · MACD Hist ${tech.macdHist !== null ? tech.macdHist.toFixed(4) : 'N/A'}`
      : 'Momentum baseline calibrating';
  const volumeConfirmation =
    tech.volumeRatio !== null
      ? `${tech.volumeRatio.toFixed(2)}x vs 20-bar MA (${tech.volumeRatio >= 1.2 ? 'Above-avg participation' : 'Moderate flow'})`
      : 'Volume baseline neutral';
  const volatilitySummary = `${prediction.volatilityAnnualizedPct.toFixed(1)}% ann. vol · ATR ${tech.atrPct !== null ? `${tech.atrPct.toFixed(2)}%` : 'N/A'} (${tech.marketRegime.replace(/_/g, ' ')})`;
  const supportLevel = tech.supportLevels[0] ?? prediction.forecastLow;
  const resistanceLevel = tech.resistanceLevels[0] ?? prediction.forecastHigh;
  const generatedMs = Date.now();
  const expiresAt = new Date(generatedMs + cfg.horizonSec * 1000).toISOString();

  return {
    id: `sig_${symbol.replace('/', '_')}_${horizon}_${generatedMs}`,
    symbol,
    horizon,
    tier,
    direction,
    opportunityType,
    currentPrice: px,
    forecastRangeLow: prediction.forecastLow,
    forecastRangeHigh: prediction.forecastHigh,
    expectedChangePct: prediction.expectedChangePct,
    entryZoneLow,
    entryZoneHigh,
    invalidationPrice,
    stopLossPrice,
    takeProfit1Price,
    takeProfit2Price,
    riskRewardRatio,
    riskLevel,
    calibratedConfidencePct,
    modelVersion: prediction.modelVersion,
    supportingEvidence: supportingEvidence.length > 0 ? supportingEvidence : ['Neutral consolidation across momentum and trend factors.'],
    conflictingEvidence,
    technicalScore: techScore,
    mlBullishProb: prediction.bullishProb,
    sentimentScore: sentScore,
    trendDirection,
    momentumSummary,
    volumeConfirmation,
    volatilitySummary,
    uncertaintyPct: prediction.modelUncertaintyPct,
    supportLevel,
    resistanceLevel,
    expiresAt,
    paperExecutionStatus: 'NONE',
    executedOrderId: null,
    generatedAt: new Date(generatedMs).toISOString(),
  };
}

export async function generateSignalMatrix(
  pairs: readonly TradingPair[] = SUPPORTED_PAIRS.slice(0, 6),
  horizon: PredictionHorizon = '4h'
): Promise<AISignalRecord[]> {
  const signals = await Promise.all(
    pairs.map((p) => generateAISignalForPair(p, horizon))
  );
  return signals.sort((a, b) => b.calibratedConfidencePct - a.calibratedConfidencePct);
}
