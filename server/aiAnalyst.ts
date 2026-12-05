import { GoogleGenAI, Type } from '@google/genai';
import { computeIndicatorSummary } from '../shared/indicators.ts';
import type {
  AccountState,
  Holding,
  StrategyConfig,
  StructuredAIAnalysis,
  Timeframe,
  TradeJournalEntry,
  TradingPair,
} from '../shared/types.ts';
import { marketData } from './marketData.ts';

export interface PortfolioAIContext {
  account?: Partial<AccountState>;
  holdings?: Holding[];
  recentTrades?: TradeJournalEntry[];
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function mapGeminiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GEMINI_API_KEY is not configured')) {
    return { status: 503, message: msg };
  }
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID') || msg.includes('400')) {
    return {
      status: 403,
      message: 'Gemini API key is invalid or unauthorized. Please verify GEMINI_API_KEY in server secrets.',
    };
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Gemini API rate limit or quota exceeded. Please retry shortly.',
    };
  }
  if (msg.includes('404') || msg.includes('NOT_FOUND')) {
    return {
      status: 404,
      message: 'Requested Gemini model was unavailable.',
    };
  }
  return { status: 500, message: 'AI Analyst encountered an upstream error.' };
}

async function buildGroundedContext(
  focusSymbol?: TradingPair,
  timeframe: Timeframe = '1h',
  portfolioCtx?: PortfolioAIContext
): Promise<{
  contextText: string;
  dataSource: 'BINANCE_LIVE' | 'SIMULATED';
}> {
  const tickers = marketData.getAllTickers();
  const targetSym = focusSymbol || 'BTC/USDT';
  const { candles, dataSource } = await marketData.getCandles(targetSym, timeframe, 220);
  const indicators = computeIndicatorSummary(candles);

  const multiPairSummaries = await Promise.all(
    (['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT'] as TradingPair[]).map(async (p) => {
      const { candles: c } = await marketData.getCandles(p, '1h', 120);
      const ind = computeIndicatorSummary(c);
      const t = marketData.getTicker(p);
      return {
        symbol: p,
        price: t.price,
        change24hPct: t.change24hPct,
        rsi14: ind.rsi14 !== null ? Number(ind.rsi14.toFixed(2)) : null,
        ema20: ind.ema20 !== null ? Number(ind.ema20.toFixed(2)) : null,
        ema50: ind.ema50 !== null ? Number(ind.ema50.toFixed(2)) : null,
        trendBias: ind.trendBias,
      };
    })
  );

  const payload = {
    timestampUtc: new Date().toISOString(),
    marketDataSource: dataSource,
    allMarketTickers: tickers.map((t) => ({
      symbol: t.symbol,
      price: t.price,
      change24hPct: t.change24hPct,
      high24h: t.high24h,
      low24h: t.low24h,
      volume24h: t.volume24h,
      source: t.dataSource,
    })),
    focusAssetTechnicals: {
      symbol: targetSym,
      timeframe,
      ...indicators,
    },
    majorPairsOverview1h: multiPairSummaries,
    demoAccountPortfolio: {
      accountType: 'DEMO / PAPER TRADING ($100,000 initial)',
      ...(portfolioCtx?.account || {}),
      openPositions: (portfolioCtx?.holdings || []).slice(0, 15),
      recentTrades: (portfolioCtx?.recentTrades || []).slice(0, 10),
    },
  };

  return {
    contextText: JSON.stringify(payload, null, 2),
    dataSource,
  };
}

const SYSTEM_INSTRUCTION = `You are TradeMind AI Market Analyst, an institutional-grade quantitative crypto market analyst embedded inside a paper-trading terminal.

STRICT RULES:
1. NEVER invent, guess, or fabricate prices, percentages, indicator numbers, or portfolio values. ONLY cite numerical facts explicitly present in the provided JSON market and portfolio context.
2. Clearly distinguish between live exchange data (BINANCE_LIVE) and simulated fallback data (SIMULATED) as reported in the context.
3. NEVER present forecasts or scenarios as guaranteed outcomes. Use probabilistic, analytical language.
4. Always note key risks, invalidation levels, and limitations of technical analysis.
5. Keep language sharp, objective, institutional, and concise.`;

export async function generateStructuredAnalysis(
  symbol: TradingPair,
  timeframe: Timeframe = '1h',
  portfolioCtx?: PortfolioAIContext
): Promise<StructuredAIAnalysis> {
  try {
    const ai = getGeminiClient();
    const { contextText, dataSource } = await buildGroundedContext(symbol, timeframe, portfolioCtx);

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Perform a complete 10-part structured technical & risk analysis for ${symbol} on the ${timeframe} timeframe using ONLY the following real application data:\n\n${contextText}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            marketTrend: { type: Type.STRING },
            technicalAnalysis: { type: Type.STRING },
            bullishScenario: { type: Type.STRING },
            bearishScenario: { type: Type.STRING },
            riskLevel: { type: Type.STRING },
            potentialEntryZone: { type: Type.STRING },
            stopLossConsideration: { type: Type.STRING },
            takeProfitScenarios: { type: Type.STRING },
            confidenceEstimate: { type: Type.STRING },
            reasoningAndLimitations: { type: Type.STRING },
          },
          required: [
            'marketTrend',
            'technicalAnalysis',
            'bullishScenario',
            'bearishScenario',
            'riskLevel',
            'potentialEntryZone',
            'stopLossConsideration',
            'takeProfitScenarios',
            'confidenceEstimate',
            'reasoningAndLimitations',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as Omit<
      StructuredAIAnalysis,
      'symbol' | 'generatedAt' | 'dataSource'
    >;

    return {
      symbol,
      generatedAt: new Date().toISOString(),
      dataSource,
      ...parsed,
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function runAnalystChat(
  userMessage: string,
  symbol: TradingPair = 'BTC/USDT',
  recentMessages: Array<{ role: string; content: string }> = [],
  portfolioCtx?: PortfolioAIContext
): Promise<{ replyText: string }> {
  try {
    const ai = getGeminiClient();
    const { contextText } = await buildGroundedContext(symbol, '1h', portfolioCtx);

    const recentHistory = recentMessages
      .slice(-8)
      .map((m) => `${m.role === 'user' ? 'Trader' : 'Analyst'}: ${m.content}`)
      .join('\n');

    const prompt = `Recent conversation:\n${recentHistory || '(New session)'}\n\nCurrent live market & portfolio telemetry JSON:\n${contextText}\n\nTrader question: ${userMessage}`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction:
          SYSTEM_INSTRUCTION +
          '\nRespond concisely with clear sections or bullet points. Cite exact figures from the JSON context. Never claim to execute orders yourself.',
      },
    });

    const replyText = (response.text ?? '').trim();
    if (!replyText) {
      throw new Error('Empty response received from Gemini API.');
    }
    return { replyText };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function generateDashboardMarketBrief(
  portfolioCtx?: PortfolioAIContext
): Promise<{
  summary: string;
  generatedAt: string;
}> {
  try {
    const ai = getGeminiClient();
    const { contextText } = await buildGroundedContext('BTC/USDT', '1h', portfolioCtx);

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Write a crisp 3-sentence institutional morning market brief summarizing overall crypto market breadth, BTC/ETH momentum, and portfolio risk posture using ONLY this JSON telemetry:\n\n${contextText}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
    });

    return {
      summary: (response.text ?? '').trim(),
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function reviewStrategyWithAI(
  strategy: StrategyConfig,
  portfolioCtx?: PortfolioAIContext
): Promise<{
  review: string;
  generatedAt: string;
}> {
  try {
    const ai = getGeminiClient();
    const { contextText } = await buildGroundedContext(
      strategy.symbol,
      strategy.timeframe,
      portfolioCtx
    );

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Audit this deterministic algorithmic strategy configuration for robustness, overfitting risk, stop-loss/take-profit asymmetry, and suitability for current market conditions:\n\nStrategy JSON:\n${JSON.stringify(strategy, null, 2)}\n\nMarket Context:\n${contextText}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
    });

    return {
      review: (response.text ?? '').trim(),
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function explainPredictionWithAI(params: {
  prediction: Record<string, unknown>;
  technicals: Record<string, unknown>;
  sentimentSummary?: Record<string, unknown>;
  previousPrediction?: Record<string, unknown> | null;
  portfolioCtx?: PortfolioAIContext;
}): Promise<{
  explanation: string;
  generatedAt: string;
}> {
  try {
    const ai = getGeminiClient();
    const symbol = (params.prediction.symbol as TradingPair) || 'BTC/USDT';
    const { contextText } = await buildGroundedContext(symbol, '1h', params.portfolioCtx);

    const prompt = `Analyze this quantitative ML forecast and explain to a trader in clear, structured sections:
1. Why the ensemble and sub-models arrived at this forecasted range and directional probabilities.
2. Which technical indicators & patterns support the forecast, and which conflicting signals or divergence exist.
3. Bullish vs Bearish scenarios with invalidation levels and why model uncertainty is at its current level.
4. ${params.previousPrediction ? 'Explain specifically why the prediction shifted compared to the prior forecast provided.' : 'Explain what market changes would cause this forecast to shift.'}

Prediction Telemetry JSON:
${JSON.stringify(params.prediction, null, 2)}

${params.previousPrediction ? `Prior Prediction JSON:\n${JSON.stringify(params.previousPrediction, null, 2)}\n` : ''}
Technical Structure JSON:
${JSON.stringify(params.technicals, null, 2)}

${params.sentimentSummary ? `Market Sentiment JSON:\n${JSON.stringify(params.sentimentSummary, null, 2)}\n` : ''}
Market & Portfolio Telemetry:
${contextText}`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
    });

    return {
      explanation: (response.text ?? '').trim(),
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function compareAssetsWithAI(params: {
  symbols: TradingPair[];
  portfolioCtx?: PortfolioAIContext;
}): Promise<{
  comparison: string;
  generatedAt: string;
}> {
  try {
    const ai = getGeminiClient();
    const pairs = params.symbols.slice(0, 4);
    const { contextText } = await buildGroundedContext(pairs[0] || 'BTC/USDT', '1h', params.portfolioCtx);

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Compare these crypto assets strictly on relative momentum, trend alignment, RSI/EMA posture, volatility, and portfolio diversification fit: ${pairs.join(', ')}.\n\nTelemetry:\n${contextText}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
    });

    return {
      comparison: (response.text ?? '').trim(),
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function analyzePortfolioRiskWithAI(
  portfolioCtx: PortfolioAIContext
): Promise<{
  report: string;
  generatedAt: string;
}> {
  try {
    const ai = getGeminiClient();
    const { contextText } = await buildGroundedContext('BTC/USDT', '1h', portfolioCtx);

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Analyze this $100,000 paper portfolio's asset concentration, unrealized P&L drivers, cash buffer, drawdown exposure, and key market correlations using ONLY the verified telemetry JSON:\n\n${contextText}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
      },
    });

    return {
      report: (response.text ?? '').trim(),
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}
