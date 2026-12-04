import type { Candle, IndicatorSummary } from './types.ts';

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
