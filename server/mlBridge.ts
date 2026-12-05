import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { analyzeTechnicalStructure } from '../shared/indicators.ts';
import type {
  Candle,
  DataSource,
  MLModelId,
  ModelForecastBreakdown,
  ModelRegistryEntry,
  PredictionAccuracyMetrics,
  PredictionHorizon,
  PricePredictionRecord,
  Timeframe,
  TradingPair,
} from '../shared/types.ts';
import { marketData } from './marketData.ts';

const execFileAsync = promisify(execFile);
const PYTHON_SCRIPT = path.resolve(process.cwd(), 'python_ml', 'ml_engine.py');

export const HORIZON_TIMEFRAME_MAP: Record<PredictionHorizon, { tf: Timeframe; tfSec: number; horizonSec: number }> = {
  '15m': { tf: '15m', tfSec: 900, horizonSec: 900 },
  '1h': { tf: '1h', tfSec: 3600, horizonSec: 3600 },
  '4h': { tf: '1h', tfSec: 3600, horizonSec: 14400 },
  '12h': { tf: '1h', tfSec: 3600, horizonSec: 43200 },
  '24h': { tf: '1h', tfSec: 3600, horizonSec: 86400 },
  '3d': { tf: '4h', tfSec: 14400, horizonSec: 259200 },
  '7d': { tf: '4h', tfSec: 14400, horizonSec: 604800 },
};

const PUBLIC_MODEL_NAMES: Record<MLModelId, string> = {
  ensemble: 'Hybrid Ensemble',
  xgboost: 'Gradient-Boosted Engine A',
  lightgbm: 'Gradient-Boosted Engine B',
  random_forest: 'Random Subspace Tree Engine',
  lstm: 'Temporal Sequence Model A',
  gru: 'Temporal Sequence Model B',
  statistical_baseline: 'Statistical Baseline',
  technical_indicator: 'Technical Factor Engine',
};

const PUBLIC_FAMILY_NAMES: Record<MLModelId, string> = {
  ensemble: 'Inverse-RMSE Hybrid Calibrator',
  xgboost: 'Boosted Tree Factor Engine',
  lightgbm: 'Histogram Boosted Engine',
  random_forest: 'Bagged Decision Subspace',
  lstm: 'Recurrent Sequence Architecture A',
  gru: 'Recurrent Sequence Architecture B',
  statistical_baseline: 'Autoregressive Benchmark',
  technical_indicator: 'Technical Factor Quantitative',
};

interface PythonMlOutput {
  symbol: TradingPair;
  horizon: PredictionHorizon;
  horizonSeconds: number;
  modelId: MLModelId;
  modelVersion: string;
  seed: number;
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
  modelBreakdown: ModelForecastBreakdown[];
  forecastPath: Array<{ time: number; central: number; lower: number; upper: number }>;
  registry: ModelRegistryEntry[];
}

const registryCache = new Map<string, ModelRegistryEntry[]>();
const predictionCache = new Map<string, { record: PricePredictionRecord; registry: ModelRegistryEntry[]; cachedAt: number }>();

export async function invokePythonMlEngine(params: {
  symbol: TradingPair;
  horizon: PredictionHorizon;
  modelId: MLModelId;
  candles: Candle[];
  timeframeSeconds: number;
}): Promise<PythonMlOutput> {
  if (!Array.isArray(params.candles) || params.candles.length < 90) {
    throw new Error('Insufficient historical market candles to run ML forecasting.');
  }

  const payload = JSON.stringify({
    symbol: params.symbol,
    horizon: params.horizon,
    modelId: params.modelId,
    candles: params.candles,
    timeframeSeconds: params.timeframeSeconds,
  });

  const child = execFileAsync('python3', [PYTHON_SCRIPT, '--mode', 'predict'], {
    timeout: 20000,
    maxBuffer: 8 * 1024 * 1024,
  });

  // Write input JSON via stdin safely
  const rawPromise = new Promise<PythonMlOutput>((resolve, reject) => {
    const proc = (child as unknown as { child: import('node:child_process').ChildProcess }).child;
    if (proc && proc.stdin) {
      proc.stdin.write(payload);
      proc.stdin.end();
    }
    child
      .then(({ stdout }) => {
        try {
          const parsed = JSON.parse(stdout) as PythonMlOutput;
          if (
            !Number.isFinite(parsed.forecastPrice) ||
            parsed.forecastPrice <= 0 ||
            !Number.isFinite(parsed.forecastLow) ||
            !Number.isFinite(parsed.forecastHigh)
          ) {
            reject(new Error('Quantitative forecast engine produced an invalid forecast range.'));
            return;
          }
          resolve(parsed);
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Failed to parse quantitative forecast output.'));
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : 'Quantitative forecast execution failed.';
        reject(new Error(msg));
      });
  });

  return rawPromise;
}

export async function generatePricePrediction(
  symbol: TradingPair,
  horizon: PredictionHorizon,
  modelId: MLModelId = 'ensemble',
  bypassCache = false
): Promise<{
  prediction: PricePredictionRecord;
  registry: ModelRegistryEntry[];
  dataSource: DataSource;
}> {
  const cacheKey = `${symbol}|${horizon}|${modelId}`;
  const cached = predictionCache.get(cacheKey);
  if (!bypassCache && cached && Date.now() - cached.cachedAt < 30000) {
    return {
      prediction: {
        ...cached.record,
        id: `pred_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      },
      registry: cached.registry,
      dataSource: cached.record.dataSource,
    };
  }

  const cfg = HORIZON_TIMEFRAME_MAP[horizon];
  const { candles, dataSource } = await marketData.getCandles(symbol, cfg.tf, 260);
  if (candles.length < 90) {
    throw new Error(`Insufficient candles (${candles.length}) for ${symbol} ${horizon}.`);
  }

  const tech = analyzeTechnicalStructure(candles, symbol, cfg.tf);
  const mlOut = await invokePythonMlEngine({
    symbol,
    horizon,
    modelId,
    candles,
    timeframeSeconds: cfg.tfSec,
  });

  const nowMs = Date.now();
  const expiresIso = new Date(nowMs + cfg.horizonSec * 1000).toISOString();
  const id = `pred_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;

  const sanitizedBreakdown: ModelForecastBreakdown[] = mlOut.modelBreakdown.map((b) => ({
    ...b,
    modelName: PUBLIC_MODEL_NAMES[b.modelId] || b.modelName,
  }));

  const sanitizedRegistry: ModelRegistryEntry[] = mlOut.registry.map((r) => ({
    ...r,
    name: PUBLIC_MODEL_NAMES[r.id] || r.name,
    family: PUBLIC_FAMILY_NAMES[r.id] || r.family,
    engineBackend:
      r.id === 'ensemble' ? 'TradeMind Hybrid Calibration Engine' : 'Quantitative Walk-Forward Engine',
  }));

  const record: PricePredictionRecord = {
    id,
    symbol,
    horizon,
    horizonSeconds: cfg.horizonSec,
    modelId,
    modelVersion: mlOut.modelVersion,
    seed: mlOut.seed,
    dataSource,
    marketRegime: tech.marketRegime,
    currentPrice: mlOut.currentPrice,
    forecastPrice: mlOut.forecastPrice,
    forecastLow: mlOut.forecastLow,
    forecastHigh: mlOut.forecastHigh,
    expectedChangePct: mlOut.expectedChangePct,
    bullishProb: mlOut.bullishProb,
    bearishProb: mlOut.bearishProb,
    neutralProb: mlOut.neutralProb,
    modelUncertaintyPct: mlOut.modelUncertaintyPct,
    volatilityAnnualizedPct: mlOut.volatilityAnnualizedPct,
    forecastTimestamp: mlOut.forecastTimestamp,
    expiresAt: expiresIso,
    status: 'PENDING',
    actualPrice: null,
    actualChangePct: null,
    absErrorUsd: null,
    pctError: null,
    directionCorrect: null,
    withinInterval: null,
    brierScore: null,
    evaluatedAt: null,
    modelBreakdown: sanitizedBreakdown,
    forecastPath: mlOut.forecastPath,
  };

  registryCache.set(`${symbol}|${horizon}`, sanitizedRegistry);
  predictionCache.set(cacheKey, {
    record,
    registry: sanitizedRegistry,
    cachedAt: nowMs,
  });

  return { prediction: record, registry: sanitizedRegistry, dataSource };
}

export async function getModelRegistry(
  symbol: TradingPair = 'BTC/USDT',
  horizon: PredictionHorizon = '24h'
): Promise<ModelRegistryEntry[]> {
  const key = `${symbol}|${horizon}`;
  if (registryCache.has(key)) {
    return registryCache.get(key)!;
  }
  const { registry } = await generatePricePrediction(symbol, horizon, 'ensemble');
  return registry;
}

export function evaluateSinglePredictionOutcome(
  pred: PricePredictionRecord,
  actualPrice: number
): PricePredictionRecord {
  if (!Number.isFinite(actualPrice) || actualPrice <= 0) {
    throw new Error('Valid market price required to evaluate prediction outcome.');
  }
  const actualChangePct =
    pred.currentPrice > 0 ? ((actualPrice - pred.currentPrice) / pred.currentPrice) * 100 : 0;
  const absErrorUsd = Math.abs(actualPrice - pred.forecastPrice);
  const pctError =
    actualPrice > 0 ? (absErrorUsd / actualPrice) * 100 : 0;

  const predDir = pred.expectedChangePct >= 0.05 ? 1 : pred.expectedChangePct <= -0.05 ? -1 : 0;
  const actualDir = actualChangePct >= 0.05 ? 1 : actualChangePct <= -0.05 ? -1 : 0;
  const directionCorrect =
    predDir === 0 ? Math.abs(actualChangePct) < 0.35 : predDir === actualDir;

  const withinInterval = actualPrice >= pred.forecastLow && actualPrice <= pred.forecastHigh;

  // Multi-class Brier score over [bullish, bearish, neutral]
  const yBull = actualChangePct > 0.1 ? 1 : 0;
  const yBear = actualChangePct < -0.1 ? 1 : 0;
  const yNeut = yBull === 0 && yBear === 0 ? 1 : 0;
  const pBull = pred.bullishProb / 100;
  const pBear = pred.bearishProb / 100;
  const pNeut = pred.neutralProb / 100;
  const brierScore =
    ((pBull - yBull) ** 2 + (pBear - yBear) ** 2 + (pNeut - yNeut) ** 2) / 3;

  return {
    ...pred,
    status: 'EVALUATED',
    actualPrice,
    actualChangePct: Number(actualChangePct.toFixed(3)),
    absErrorUsd: Number(absErrorUsd.toFixed(4)),
    pctError: Number(pctError.toFixed(4)),
    directionCorrect,
    withinInterval,
    brierScore: Number(brierScore.toFixed(4)),
    evaluatedAt: new Date().toISOString(),
  };
}

export function computePredictionAccuracyMetrics(
  predictions: PricePredictionRecord[],
  baselineValidationRmsePct = 2.5
): PredictionAccuracyMetrics {
  const evaluated = predictions.filter((p) => p.status === 'EVALUATED' && p.actualPrice !== null);
  const pendingCount = predictions.length - evaluated.length;

  if (evaluated.length === 0) {
    return {
      totalPredictions: predictions.length,
      evaluatedCount: 0,
      pendingCount,
      maePct: 0,
      rmsePct: 0,
      mapePct: null,
      directionalAccuracyPct: 0,
      brierScore: 0,
      intervalCoveragePct: 0,
      calibrationErrorPct: 0,
      driftStatus: 'NOMINAL',
      driftNote: 'Awaiting expired predictions for realized out-of-sample evaluation.',
    };
  }

  const pctErrors = evaluated.map((p) => Number(p.pctError ?? 0));
  const maePct = pctErrors.reduce((a, b) => a + b, 0) / evaluated.length;
  const rmsePct = Math.sqrt(pctErrors.reduce((a, b) => a + b * b, 0) / evaluated.length);

  const validMapeItems = evaluated.filter((p) => (p.actualPrice ?? 0) > 0);
  const mapePct =
    validMapeItems.length > 0
      ? validMapeItems.reduce((a, p) => a + (Number(p.absErrorUsd ?? 0) / (p.actualPrice as number)) * 100, 0) /
        validMapeItems.length
      : null;

  const dirHits = evaluated.filter((p) => p.directionCorrect === true).length;
  const directionalAccuracyPct = (dirHits / evaluated.length) * 100;

  const brierScore =
    evaluated.reduce((a, p) => a + Number(p.brierScore ?? 0.25), 0) / evaluated.length;

  const insideCount = evaluated.filter((p) => p.withinInterval === true).length;
  const intervalCoveragePct = (insideCount / evaluated.length) * 100;

  // Calibration error: |mean top-class predicted confidence - empirical directional accuracy|
  const avgTopProb =
    evaluated.reduce((a, p) => a + Math.max(p.bullishProb, p.bearishProb), 0) / evaluated.length;
  const calibrationErrorPct = Math.abs(avgTopProb - directionalAccuracyPct);

  // Drift & degradation monitor
  let driftStatus: 'NOMINAL' | 'DRIFT_WARNING' | 'DEGRADED' = 'NOMINAL';
  let driftNote = 'Realized prediction errors align within validation bounds.';
  if (evaluated.length >= 4) {
    if (rmsePct > baselineValidationRmsePct * 1.8 || directionalAccuracyPct < 42) {
      driftStatus = 'DEGRADED';
      driftNote = `Realized RMSE (${rmsePct.toFixed(2)}%) or directional accuracy (${directionalAccuracyPct.toFixed(1)}%) degraded vs baseline (${baselineValidationRmsePct.toFixed(2)}%). Retraining recommended.`;
    } else if (rmsePct > baselineValidationRmsePct * 1.3 || calibrationErrorPct > 20) {
      driftStatus = 'DRIFT_WARNING';
      driftNote = `Mild distribution shift detected: calibration gap ${calibrationErrorPct.toFixed(1)}%. Monitor regime transitions closely.`;
    }
  }

  return {
    totalPredictions: predictions.length,
    evaluatedCount: evaluated.length,
    pendingCount,
    maePct: Number(maePct.toFixed(3)),
    rmsePct: Number(rmsePct.toFixed(3)),
    mapePct: mapePct !== null ? Number(mapePct.toFixed(3)) : null,
    directionalAccuracyPct: Number(directionalAccuracyPct.toFixed(1)),
    brierScore: Number(brierScore.toFixed(4)),
    intervalCoveragePct: Number(intervalCoveragePct.toFixed(1)),
    calibrationErrorPct: Number(calibrationErrorPct.toFixed(1)),
    driftStatus,
    driftNote,
  };
}
