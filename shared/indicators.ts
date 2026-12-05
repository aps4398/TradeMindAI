import type {
  AdvancedTechnicalReport,
  Candle,
  DetectedTechnicalSignal,
  IndicatorSummary,
  MarketRegime,
  Timeframe,
  TradingPair,
} from './types.ts';

export interface TimeValuePoint {
  time: number;
  value: number;
}

export interface BollingerPoint {
  time: number;
  upper: number;
  middle: number;
  lower: number;
}

export interface MacdPoint {
  time: number;
  macd: number;
  signal: number;
  histogram: number;
}

export function calculateEMA(candles: Candle[], period: number): TimeValuePoint[] {
  if (candles.length < period || period <= 0) return [];
  const k = 2 / (period + 1);
  const result: TimeValuePoint[] = [];

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += candles[i].close;
  }
  let ema = sum / period;
  result.push({ time: candles[period - 1].time, value: ema });

  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    result.push({ time: candles[i].time, value: ema });
  }
  return result;
}

export function calculateEMAArr(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function calculateRSI(candles: Candle[], period = 14): TimeValuePoint[] {
  if (candles.length <= period) return [];
  const result: TimeValuePoint[] = [];
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;

  const firstRs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + firstRs);
  result.push({ time: candles[period].time, value: firstRsi });

  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + rs);
    result.push({ time: candles[i].time, value: rsi });
  }
  return result;
}

export function calculateMACD(
  candles: Candle[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): MacdPoint[] {
  if (candles.length < slowPeriod + signalPeriod) return [];
  const closes = candles.map((c) => c.close);
  const fastEma = calculateEMAArr(closes, fastPeriod);
  const slowEma = calculateEMAArr(closes, slowPeriod);

  const macdRaw: number[] = [];
  const macdIndices: number[] = [];

  for (let i = 0; i < candles.length; i++) {
    if (fastEma[i] !== null && slowEma[i] !== null) {
      macdRaw.push((fastEma[i] as number) - (slowEma[i] as number));
      macdIndices.push(i);
    }
  }

  const signalArr = calculateEMAArr(macdRaw, signalPeriod);
  const points: MacdPoint[] = [];

  for (let j = 0; j < macdRaw.length; j++) {
    if (signalArr[j] !== null) {
      const macdVal = macdRaw[j];
      const sigVal = signalArr[j] as number;
      points.push({
        time: candles[macdIndices[j]].time,
        macd: macdVal,
        signal: sigVal,
        histogram: macdVal - sigVal,
      });
    }
  }
  return points;
}

export function calculateBollingerBands(
  candles: Candle[],
  period = 20,
  stdDevMult = 2
): BollingerPoint[] {
  if (candles.length < period) return [];
  const result: BollingerPoint[] = [];

  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += candles[j].close;
    }
    const mean = sum / period;
    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      sqSum += diff * diff;
    }
    const std = Math.sqrt(sqSum / period);
    result.push({
      time: candles[i].time,
      upper: mean + stdDevMult * std,
      middle: mean,
      lower: mean - stdDevMult * std,
    });
  }
  return result;
}

export function calculateRollingVWAP(candles: Candle[], window = 24): TimeValuePoint[] {
  if (candles.length === 0) return [];
  const result: TimeValuePoint[] = [];
  for (let i = 0; i < candles.length; i++) {
    const start = Math.max(0, i - window + 1);
    let pvSum = 0;
    let volSum = 0;
    for (let j = start; j <= i; j++) {
      const typicalPrice = (candles[j].high + candles[j].low + candles[j].close) / 3;
      const vol = Math.max(candles[j].volume, 1e-9);
      pvSum += typicalPrice * vol;
      volSum += vol;
    }
    result.push({
      time: candles[i].time,
      value: volSum > 0 ? pvSum / volSum : candles[i].close,
    });
  }
  return result;
}

export function calculateATR(candles: Candle[], period = 14): number | null {
  if (candles.length <= period) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

export function detectSupportResistance(candles: Candle[], lookback = 60): {
  supportLevels: number[];
  resistanceLevels: number[];
} {
  const slice = candles.slice(-Math.min(lookback, candles.length));
  if (slice.length < 7) return { supportLevels: [], resistanceLevels: [] };

  const supports: number[] = [];
  const resistances: number[] = [];

  for (let i = 2; i < slice.length - 2; i++) {
    const curr = slice[i];
    if (
      curr.low < slice[i - 1].low &&
      curr.low < slice[i - 2].low &&
      curr.low < slice[i + 1].low &&
      curr.low < slice[i + 2].low
    ) {
      supports.push(curr.low);
    }
    if (
      curr.high > slice[i - 1].high &&
      curr.high > slice[i - 2].high &&
      curr.high > slice[i + 1].high &&
      curr.high > slice[i + 2].high
    ) {
      resistances.push(curr.high);
    }
  }

  const lastClose = slice[slice.length - 1].close;
  const filteredSupports = supports
    .filter((s) => s < lastClose)
    .sort((a, b) => b - a)
    .slice(0, 3);
  const filteredResistances = resistances
    .filter((r) => r > lastClose)
    .sort((a, b) => a - b)
    .slice(0, 3);

  return {
    supportLevels: filteredSupports,
    resistanceLevels: filteredResistances,
  };
}

export function computeIndicatorSummary(candles: Candle[]): IndicatorSummary {
  if (candles.length === 0) {
    return {
      ema20: null,
      ema50: null,
      ema200: null,
      rsi14: null,
      macd: null,
      macdSignal: null,
      macdHist: null,
      bbUpper: null,
      bbMiddle: null,
      bbLower: null,
      vwap: null,
      atr14: null,
      supportLevels: [],
      resistanceLevels: [],
      trendBias: 'NEUTRAL',
    };
  }

  const ema20Arr = calculateEMA(candles, 20);
  const ema50Arr = calculateEMA(candles, 50);
  const ema200Arr = calculateEMA(candles, 200);
  const rsiArr = calculateRSI(candles, 14);
  const macdArr = calculateMACD(candles, 12, 26, 9);
  const bbArr = calculateBollingerBands(candles, 20, 2);
  const vwapArr = calculateRollingVWAP(candles, 24);
  const atr14 = calculateATR(candles, 14);
  const { supportLevels, resistanceLevels } = detectSupportResistance(candles);

  const ema20 = ema20Arr.at(-1)?.value ?? null;
  const ema50 = ema50Arr.at(-1)?.value ?? null;
  const ema200 = ema200Arr.at(-1)?.value ?? null;
  const rsi14 = rsiArr.at(-1)?.value ?? null;
  const latestMacd = macdArr.at(-1) ?? null;
  const latestBb = bbArr.at(-1) ?? null;
  const vwap = vwapArr.at(-1)?.value ?? null;
  const price = candles[candles.length - 1].close;

  let score = 0;
  if (ema20 !== null && ema50 !== null) {
    score += ema20 > ema50 ? 1 : -1;
  }
  if (ema20 !== null) {
    score += price > ema20 ? 1 : -1;
  }
  if (latestMacd !== null) {
    score += latestMacd.histogram > 0 ? 1 : -1;
  }
  if (rsi14 !== null) {
    if (rsi14 > 55 && rsi14 < 75) score += 1;
    else if (rsi14 < 45 && rsi14 > 25) score -= 1;
  }

  const trendBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    score >= 2 ? 'BULLISH' : score <= -2 ? 'BEARISH' : 'NEUTRAL';

  return {
    ema20,
    ema50,
    ema200,
    rsi14,
    macd: latestMacd?.macd ?? null,
    macdSignal: latestMacd?.signal ?? null,
    macdHist: latestMacd?.histogram ?? null,
    bbUpper: latestBb?.upper ?? null,
    bbMiddle: latestBb?.middle ?? null,
    bbLower: latestBb?.lower ?? null,
    vwap,
    atr14,
    supportLevels,
    resistanceLevels,
    trendBias,
  };
}

export function calculateSMA(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period || period <= 0) return out;
  let running = 0;
  for (let i = 0; i < values.length; i++) {
    running += values[i];
    if (i >= period) running -= values[i - period];
    if (i >= period - 1) out[i] = running / period;
  }
  return out;
}

export function calculateADX(
  candles: Candle[],
  period = 14
): { adx: number | null; plusDi: number | null; minusDi: number | null } {
  if (candles.length < period * 2 + 2) {
    return { adx: null, plusDi: null, minusDi: null };
  }
  const tr: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }

  let smTr = tr.slice(0, period).reduce((a, b) => a + b, 0);
  let smPlus = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let smMinus = minusDm.slice(0, period).reduce((a, b) => a + b, 0);
  const dxList: number[] = [];

  const pushDx = () => {
    const pdi = smTr > 0 ? (100 * smPlus) / smTr : 0;
    const mdi = smTr > 0 ? (100 * smMinus) / smTr : 0;
    const sumDi = pdi + mdi;
    const dx = sumDi > 0 ? (100 * Math.abs(pdi - mdi)) / sumDi : 0;
    dxList.push(dx);
    return { pdi, mdi };
  };

  let lastDi = pushDx();
  for (let i = period; i < tr.length; i++) {
    smTr = smTr - smTr / period + tr[i];
    smPlus = smPlus - smPlus / period + plusDm[i];
    smMinus = smMinus - smMinus / period + minusDm[i];
    lastDi = pushDx();
  }

  if (dxList.length < period) {
    return { adx: null, plusDi: lastDi.pdi, minusDi: lastDi.mdi };
  }

  let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxList.length; i++) {
    adx = (adx * (period - 1) + dxList[i]) / period;
  }

  return {
    adx: Number(adx.toFixed(2)),
    plusDi: Number(lastDi.pdi.toFixed(2)),
    minusDi: Number(lastDi.mdi.toFixed(2)),
  };
}

export function calculateStochRSI(
  candles: Candle[],
  rsiPeriod = 14,
  stochPeriod = 14,
  smoothK = 3,
  smoothD = 3
): { k: number | null; d: number | null } {
  const rsiSeries = calculateRSI(candles, rsiPeriod);
  if (rsiSeries.length < stochPeriod + smoothK + smoothD) {
    return { k: null, d: null };
  }
  const rsiVals = rsiSeries.map((r) => r.value);
  const rawK: number[] = [];
  for (let i = stochPeriod - 1; i < rsiVals.length; i++) {
    const window = rsiVals.slice(i - stochPeriod + 1, i + 1);
    const minR = Math.min(...window);
    const maxR = Math.max(...window);
    const span = maxR - minR;
    rawK.push(span > 1e-9 ? ((rsiVals[i] - minR) / span) * 100 : 50);
  }
  const kSma = calculateSMA(rawK, smoothK).filter((v): v is number => v !== null);
  const dSma = calculateSMA(kSma, smoothD).filter((v): v is number => v !== null);
  return {
    k: kSma.length > 0 ? Number(kSma[kSma.length - 1].toFixed(2)) : null,
    d: dSma.length > 0 ? Number(dSma[dSma.length - 1].toFixed(2)) : null,
  };
}

export function calculateOBV(candles: Candle[]): {
  obv: number | null;
  obvSlopePct: number | null;
} {
  if (candles.length < 22) return { obv: null, obvSlopePct: null };
  const obvSeries: number[] = [0];
  for (let i = 1; i < candles.length; i++) {
    const prev = obvSeries[i - 1];
    if (candles[i].close > candles[i - 1].close) {
      obvSeries.push(prev + candles[i].volume);
    } else if (candles[i].close < candles[i - 1].close) {
      obvSeries.push(prev - candles[i].volume);
    } else {
      obvSeries.push(prev);
    }
  }
  const latest = obvSeries[obvSeries.length - 1];
  const past = obvSeries[obvSeries.length - 15];
  const denom = Math.max(Math.abs(past), candles.slice(-15).reduce((a, c) => a + c.volume, 0) * 0.25, 1);
  const slopePct = ((latest - past) / denom) * 100;
  return {
    obv: Number(latest.toFixed(2)),
    obvSlopePct: Number(slopePct.toFixed(2)),
  };
}

export function analyzeTechnicalStructure(
  candles: Candle[],
  symbol: TradingPair,
  timeframe: Timeframe = '1h'
): AdvancedTechnicalReport {
  const nowIso = new Date().toISOString();
  if (candles.length === 0) {
    return {
      symbol,
      timeframe,
      currentPrice: 0,
      rsi14: null,
      macd: null,
      macdSignal: null,
      macdHist: null,
      ema9: null,
      ema20: null,
      ema50: null,
      ema100: null,
      ema200: null,
      sma20: null,
      sma50: null,
      bbUpper: null,
      bbMiddle: null,
      bbLower: null,
      atr14: null,
      atrPct: null,
      adx14: null,
      plusDi: null,
      minusDi: null,
      vwap: null,
      stochRsiK: null,
      stochRsiD: null,
      obv: null,
      obvSlopePct: null,
      volumeMa20: null,
      volumeRatio: null,
      supportLevels: [],
      resistanceLevels: [],
      marketRegime: 'RANGING',
      trendBias: 'NEUTRAL',
      compositeScore: 0,
      detectedSignals: [],
      calculatedAt: nowIso,
    };
  }

  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);
  const price = closes[closes.length - 1];

  const ema9Arr = calculateEMAArr(closes, 9);
  const ema20Arr = calculateEMAArr(closes, 20);
  const ema50Arr = calculateEMAArr(closes, 50);
  const ema100Arr = calculateEMAArr(closes, 100);
  const ema200Arr = calculateEMAArr(closes, 200);
  const sma20Arr = calculateSMA(closes, 20);
  const sma50Arr = calculateSMA(closes, 50);
  const volMaArr = calculateSMA(volumes, 20);

  const ema9 = ema9Arr.at(-1) ?? null;
  const ema20 = ema20Arr.at(-1) ?? null;
  const ema50 = ema50Arr.at(-1) ?? null;
  const ema100 = ema100Arr.at(-1) ?? null;
  const ema200 = ema200Arr.at(-1) ?? null;
  const sma20 = sma20Arr.at(-1) ?? null;
  const sma50 = sma50Arr.at(-1) ?? null;
  const volumeMa20 = volMaArr.at(-1) ?? null;
  const latestVolume = volumes.at(-1) ?? 0;
  const volumeRatio = volumeMa20 && volumeMa20 > 0 ? Number((latestVolume / volumeMa20).toFixed(2)) : null;

  const rsiPts = calculateRSI(candles, 14);
  const rsi14 = rsiPts.at(-1)?.value ?? null;
  const macdPts = calculateMACD(candles, 12, 26, 9);
  const latestMacd = macdPts.at(-1) ?? null;
  const bbPts = calculateBollingerBands(candles, 20, 2);
  const latestBb = bbPts.at(-1) ?? null;
  const vwap = calculateRollingVWAP(candles, 24).at(-1)?.value ?? null;
  const atr14 = calculateATR(candles, 14);
  const atrPct = atr14 !== null && price > 0 ? Number(((atr14 / price) * 100).toFixed(2)) : null;
  const { adx: adx14, plusDi, minusDi } = calculateADX(candles, 14);
  const { k: stochRsiK, d: stochRsiD } = calculateStochRSI(candles, 14, 14, 3, 3);
  const { obv, obvSlopePct } = calculateOBV(candles);
  const { supportLevels, resistanceLevels } = detectSupportResistance(candles, 80);

  // Market regime detection
  let marketRegime: MarketRegime = 'RANGING';
  if (atrPct !== null && atrPct > 3.2) {
    marketRegime = 'HIGH_VOLATILITY';
  } else if (adx14 !== null && adx14 >= 22) {
    if (ema20 !== null && ema50 !== null && ema20 > ema50 && (plusDi ?? 0) >= (minusDi ?? 0)) {
      marketRegime = 'TRENDING_UP';
    } else if (ema20 !== null && ema50 !== null && ema20 < ema50 && (minusDi ?? 0) > (plusDi ?? 0)) {
      marketRegime = 'TRENDING_DOWN';
    }
  } else if (ema20 !== null && ema50 !== null) {
    if (price > ema20 && ema20 > ema50) marketRegime = 'TRENDING_UP';
    else if (price < ema20 && ema20 < ema50) marketRegime = 'TRENDING_DOWN';
  }

  // Pattern detection with clear explanations
  const detectedSignals: DetectedTechnicalSignal[] = [];

  // 1. Golden Cross / Death Cross (EMA 50 vs EMA 200, or fallback SMA 20/50)
  const crossCheckLookback = Math.min(8, candles.length - 1);
  if (ema50 !== null && ema200 !== null && candles.length > 205) {
    for (let k = candles.length - crossCheckLookback; k < candles.length; k++) {
      const fNow = ema50Arr[k];
      const fPrev = ema50Arr[k - 1];
      const sNow = ema200Arr[k];
      const sPrev = ema200Arr[k - 1];
      if (fNow !== null && fPrev !== null && sNow !== null && sPrev !== null) {
        if (fPrev <= sPrev && fNow > sNow) {
          detectedSignals.push({
            type: 'GOLDEN_CROSS',
            label: 'Golden Cross (EMA 50 > EMA 200)',
            bias: 'BULLISH',
            strength: 'HIGH',
            explanation: `EMA 50 ($${fNow.toFixed(2)}) crossed above EMA 200 ($${sNow.toFixed(2)}) within the last ${candles.length - k} bars, signaling medium-to-long-term bullish trend transition.`,
          });
          break;
        }
        if (fPrev >= sPrev && fNow < sNow) {
          detectedSignals.push({
            type: 'DEATH_CROSS',
            label: 'Death Cross (EMA 50 < EMA 200)',
            bias: 'BEARISH',
            strength: 'HIGH',
            explanation: `EMA 50 ($${fNow.toFixed(2)}) crossed below EMA 200 ($${sNow.toFixed(2)}) recently, indicating structural trend deterioration.`,
          });
          break;
        }
      }
    }
  } else if (sma20 !== null && sma50 !== null && candles.length > 55) {
    const s20Prev = sma20Arr[candles.length - 3];
    const s50Prev = sma50Arr[candles.length - 3];
    if (s20Prev !== null && s50Prev !== null) {
      if (s20Prev <= s50Prev && sma20 > sma50) {
        detectedSignals.push({
          type: 'GOLDEN_CROSS',
          label: 'Bullish SMA 20/50 Crossover',
          bias: 'BULLISH',
          strength: 'MODERATE',
          explanation: `SMA 20 ($${sma20.toFixed(2)}) crossed above SMA 50 ($${sma50.toFixed(2)}), showing short-term upward trend expansion.`,
        });
      } else if (s20Prev >= s50Prev && sma20 < sma50) {
        detectedSignals.push({
          type: 'DEATH_CROSS',
          label: 'Bearish SMA 20/50 Crossover',
          bias: 'BEARISH',
          strength: 'MODERATE',
          explanation: `SMA 20 ($${sma20.toFixed(2)}) crossed below SMA 50 ($${sma50.toFixed(2)}), reflecting downward momentum.`,
        });
      }
    }
  }

  // 2. RSI Bullish & Bearish Divergence (compare 2 halves of recent 24 bars)
  if (rsiPts.length >= 26 && candles.length >= 26) {
    const recentCloses = closes.slice(-24);
    const recentRsis = rsiPts.slice(-24).map((r) => r.value);
    const prevLowPrice = Math.min(...recentCloses.slice(0, 12));
    const currLowPrice = Math.min(...recentCloses.slice(12));
    const prevLowRsi = Math.min(...recentRsis.slice(0, 12));
    const currLowRsi = Math.min(...recentRsis.slice(12));

    if (currLowPrice < prevLowPrice * 0.996 && currLowRsi > prevLowRsi + 2.5 && currLowRsi < 48) {
      detectedSignals.push({
        type: 'BULLISH_DIVERGENCE',
        label: 'RSI Bullish Divergence',
        bias: 'BULLISH',
        strength: 'HIGH',
        explanation: `Price made a lower swing low ($${currLowPrice.toFixed(2)} vs $${prevLowPrice.toFixed(2)}) while RSI formed a higher low (${currLowRsi.toFixed(1)} vs ${prevLowRsi.toFixed(1)}), indicating selling exhaustion.`,
      });
    }

    const prevHighPrice = Math.max(...recentCloses.slice(0, 12));
    const currHighPrice = Math.max(...recentCloses.slice(12));
    const prevHighRsi = Math.max(...recentRsis.slice(0, 12));
    const currHighRsi = Math.max(...recentRsis.slice(12));

    if (currHighPrice > prevHighPrice * 1.004 && currHighRsi < prevHighRsi - 2.5 && currHighRsi > 52) {
      detectedSignals.push({
        type: 'BEARISH_DIVERGENCE',
        label: 'RSI Bearish Divergence',
        bias: 'BEARISH',
        strength: 'HIGH',
        explanation: `Price reached a higher high ($${currHighPrice.toFixed(2)} vs $${prevHighPrice.toFixed(2)}) while RSI posted a lower high (${currHighRsi.toFixed(1)} vs ${prevHighRsi.toFixed(1)}), warning of fading upside momentum.`,
      });
    }
  }

  // 3. Breakout / Breakdown vs 20-bar channel + Bollinger expansion
  if (candles.length >= 22) {
    const prior20 = candles.slice(-21, -1);
    const priorHigh = Math.max(...prior20.map((c) => c.high));
    const priorLow = Math.min(...prior20.map((c) => c.low));

    if (price > priorHigh) {
      detectedSignals.push({
        type: 'BREAKOUT',
        label: '20-Bar Range Breakout',
        bias: 'BULLISH',
        strength: volumeRatio && volumeRatio >= 1.3 ? 'HIGH' : 'MODERATE',
        explanation: `Close ($${price.toFixed(2)}) broke above prior 20-bar resistance ($${priorHigh.toFixed(2)})${volumeRatio ? ` on ${volumeRatio}x average volume` : ''}.`,
      });
    } else if (price < priorLow) {
      detectedSignals.push({
        type: 'BREAKDOWN',
        label: '20-Bar Support Breakdown',
        bias: 'BEARISH',
        strength: volumeRatio && volumeRatio >= 1.3 ? 'HIGH' : 'MODERATE',
        explanation: `Close ($${price.toFixed(2)}) broke below prior 20-bar support ($${priorLow.toFixed(2)})${volumeRatio ? ` with ${volumeRatio}x volume pressure` : ''}.`,
      });
    }
  }

  // 4. Trend Reversal (MACD histogram flip + EMA9/EMA20 cross + StochRSI extreme turn)
  if (macdPts.length >= 3 && ema9 !== null && ema20 !== null) {
    const mNow = macdPts[macdPts.length - 1];
    const mPrev = macdPts[macdPts.length - 2];
    if (mPrev.histogram < 0 && mNow.histogram > 0 && price > ema9 && (rsi14 === null || rsi14 < 65)) {
      detectedSignals.push({
        type: 'TREND_REVERSAL_BULL',
        label: 'Early Bullish Momentum Reversal',
        bias: 'BULLISH',
        strength: 'MODERATE',
        explanation: `MACD histogram flipped positive (+${mNow.histogram.toFixed(4)}) as price reclaimed EMA 9 ($${ema9.toFixed(2)}).`,
      });
    } else if (mPrev.histogram > 0 && mNow.histogram < 0 && price < ema9 && (rsi14 === null || rsi14 > 35)) {
      detectedSignals.push({
        type: 'TREND_REVERSAL_BEAR',
        label: 'Early Bearish Momentum Reversal',
        bias: 'BEARISH',
        strength: 'MODERATE',
        explanation: `MACD histogram crossed below zero (${mNow.histogram.toFixed(4)}) as price lost EMA 9 ($${ema9.toFixed(2)}).`,
      });
    }
  }

  // Composite Quantitative Technical Score (-100 to +100)
  let scorePts = 0;
  if (ema9 !== null && ema20 !== null) scorePts += ema9 > ema20 ? 14 : -14;
  if (ema20 !== null && ema50 !== null) scorePts += ema20 > ema50 ? 18 : -18;
  if (ema50 !== null && ema200 !== null) scorePts += ema50 > ema200 ? 14 : -14;
  if (vwap !== null) scorePts += price > vwap ? 12 : -12;
  if (latestMacd !== null) scorePts += latestMacd.histogram > 0 ? 14 : -14;
  if (rsi14 !== null) {
    if (rsi14 >= 55 && rsi14 <= 72) scorePts += 14;
    else if (rsi14 > 75) scorePts -= 8;
    else if (rsi14 <= 45 && rsi14 >= 28) scorePts -= 14;
    else if (rsi14 < 25) scorePts += 8;
  }
  if (obvSlopePct !== null) {
    scorePts += obvSlopePct > 1 ? 8 : obvSlopePct < -1 ? -8 : 0;
  }
  if (adx14 !== null && adx14 >= 20 && plusDi !== null && minusDi !== null) {
    scorePts += plusDi > minusDi ? 6 : -6;
  }

  const compositeScore = Math.max(-100, Math.min(100, Math.round(scorePts)));
  const trendBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    compositeScore >= 20 ? 'BULLISH' : compositeScore <= -20 ? 'BEARISH' : 'NEUTRAL';

  return {
    symbol,
    timeframe,
    currentPrice: price,
    rsi14: rsi14 !== null ? Number(rsi14.toFixed(2)) : null,
    macd: latestMacd ? Number(latestMacd.macd.toFixed(4)) : null,
    macdSignal: latestMacd ? Number(latestMacd.signal.toFixed(4)) : null,
    macdHist: latestMacd ? Number(latestMacd.histogram.toFixed(4)) : null,
    ema9: ema9 !== null ? Number(ema9.toFixed(4)) : null,
    ema20: ema20 !== null ? Number(ema20.toFixed(4)) : null,
    ema50: ema50 !== null ? Number(ema50.toFixed(4)) : null,
    ema100: ema100 !== null ? Number(ema100.toFixed(4)) : null,
    ema200: ema200 !== null ? Number(ema200.toFixed(4)) : null,
    sma20: sma20 !== null ? Number(sma20.toFixed(4)) : null,
    sma50: sma50 !== null ? Number(sma50.toFixed(4)) : null,
    bbUpper: latestBb ? Number(latestBb.upper.toFixed(4)) : null,
    bbMiddle: latestBb ? Number(latestBb.middle.toFixed(4)) : null,
    bbLower: latestBb ? Number(latestBb.lower.toFixed(4)) : null,
    atr14: atr14 !== null ? Number(atr14.toFixed(4)) : null,
    atrPct,
    adx14,
    plusDi,
    minusDi,
    vwap: vwap !== null ? Number(vwap.toFixed(4)) : null,
    stochRsiK,
    stochRsiD,
    obv,
    obvSlopePct,
    volumeMa20: volumeMa20 !== null ? Number(volumeMa20.toFixed(2)) : null,
    volumeRatio,
    supportLevels,
    resistanceLevels,
    marketRegime,
    trendBias,
    compositeScore,
    detectedSignals,
    calculatedAt: nowIso,
  };
}
