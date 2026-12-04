import { GoogleGenAI, Type } from '@google/genai';
import { computeIndicatorSummary } from '../shared/indicators.ts';
import type {
  AIChatMessage,
  StrategyConfig,
  StructuredAIAnalysis,
  Timeframe,
  TradingPair,
} from '../shared/types.ts';
import { createNotification, db } from './db.ts';
import { marketData } from './marketData.ts';
import { getAccountSnapshot } from './riskEngine.ts';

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
      message: 'Gemini API key is invalid or unauthorized. Please verify GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Gemini API rate limit or quota exceeded. Wait briefly or upgrade your billing tier in Settings > Secrets.',
    };
  }
  if (msg.includes('404') || msg.includes('NOT_FOUND')) {
    return {
      status: 404,
      message: 'Requested Gemini model was unavailable. Please verify model configuration.',
    };
  }
  return { status: 500, message: `AI Analyst error: ${msg}` };
}

async function buildGroundedContext(focusSymbol?: TradingPair, timeframe: Timeframe = '1h'): Promise<{
  contextText: string;
  dataSource: 'BINANCE_LIVE' | 'SIMULATED';
}> {
  const tickers = marketData.getAllTickers();
  const { account, holdings } = getAccountSnapshot();

  const recentJournal = db
    .prepare('SELECT symbol, side, entry_price, exit_price, quantity, realized_pnl, strategy, status, entry_date FROM trade_journal ORDER BY entry_date DESC LIMIT 10')
    .all();

  const targetSym = focusSymbol || 'BTC/USDT';
  const { candles, dataSource } = await marketData.getCandles(targetSym, timeframe, 220);
  const indicators = computeIndicatorSummary(candles);

  // Also grab light indicator summaries for top pairs so comparative questions work accurately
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
      totalEquity: account.totalEquity,
      availableCash: account.availableCash,
      holdingsValue: account.holdingsValue,
      unrealizedPnl: account.unrealizedPnl,
      realizedPnl: account.realizedPnl,
      todaysPnl: account.todaysPnl,
      totalReturnPct: account.totalReturnPct,
      currentDrawdownPct: account.currentDrawdownPct,
      maxDrawdownPct: account.maxDrawdownPct,
      tradingHalted: account.tradingHalted,
      openPositions: holdings,
      recentTrades: recentJournal,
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
3. NEVER present forecasts or scenarios as guaranteed outcomes. Use probabilistic, analytical language ("if price holds above...", "historical resistance near...").
4. Always note key risks, invalidation levels, and limitations of technical analysis.
5. Keep language sharp, objective, institutional, and directly actionable for a simulated trading desk.`;

export async function generateStructuredAnalysis(
  symbol: TradingPair,
  timeframe: Timeframe = '1h'
): Promise<StructuredAIAnalysis> {
  try {
    const ai = getGeminiClient();
    const { contextText, dataSource } = await buildGroundedContext(symbol, timeframe);

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Perform a complete 10-part structured technical & risk analysis for ${symbol} on the ${timeframe} timeframe using ONLY the following real application data:\n\n${contextText}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            marketTrend: {
              type: Type.STRING,
              description: 'Current directional trend based on price, 24h change, and EMA alignment.',
            },
            technicalAnalysis: {
              type: Type.STRING,
              description: 'Interpretation of EMA 20/50/200, RSI(14), MACD, Bollinger Bands, VWAP, and ATR.',
            },
            bullishScenario: {
              type: Type.STRING,
              description: 'Conditions, breakout levels, and upside structure required for a bullish continuation.',
            },
            bearishScenario: {
              type: Type.STRING,
              description: 'Conditions, breakdown levels, and downside risks for a bearish scenario.',
            },
            riskLevel: {
              type: Type.STRING,
              description: 'Assessed volatility and portfolio risk level (Low / Moderate / High / Extreme) with ATR justification.',
            },
            potentialEntryZone: {
              type: Type.STRING,
              description: 'Objective technical zone of interest anchored to support, VWAP, or EMA levels.',
            },
            stopLossConsideration: {
              type: Type.STRING,
              description: 'Invalidation level and ATR-based stop distance considerations.',
            },
            takeProfitScenarios: {
              type: Type.STRING,
              description: 'Scaled resistance targets and risk-to-reward framing.',
            },
            confidenceEstimate: {
              type: Type.STRING,
              description: 'Qualitative/percentage confidence estimate with explicit uncertainty framing.',
            },
            reasoningAndLimitations: {
              type: Type.STRING,
              description: 'Summary of signal confluence, data source note, and limitations (non-guaranteed educational simulation).',
            },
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

    const result: StructuredAIAnalysis = {
      symbol,
      generatedAt: new Date().toISOString(),
      dataSource,
      ...parsed,
    };

    createNotification({
      type: 'AI_REPORT',
      title: `AI Report Ready: ${symbol}`,
      message: `Structured ${timeframe} technical analysis generated (${result.riskLevel}).`,
      symbol,
      severity: 'info',
    });

    return result;
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function runAnalystChat(
  userMessage: string,
  symbol: TradingPair = 'BTC/USDT'
): Promise<{ userMsg: AIChatMessage; assistantMsg: AIChatMessage }> {
  try {
    const ai = getGeminiClient();
    const { contextText } = await buildGroundedContext(symbol, '1h');

    const historyRows = db
      .prepare('SELECT role, content FROM ai_messages ORDER BY created_at DESC LIMIT 8')
      .all() as Array<{ role: string; content: string }>;
    const recentHistory = historyRows
      .reverse()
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

    const nowUser = new Date().toISOString();
    const nowBot = new Date(Date.now() + 1).toISOString();
    const userMsg: AIChatMessage = {
      id: `aim_${Date.now()}_u`,
      role: 'user',
      content: userMessage,
      symbol,
      createdAt: nowUser,
    };
    const assistantMsg: AIChatMessage = {
      id: `aim_${Date.now()}_a`,
      role: 'assistant',
      content: replyText,
      symbol,
      createdAt: nowBot,
    };

    const insert = db.prepare(
      'INSERT INTO ai_messages (id, role, content, symbol, created_at) VALUES (?, ?, ?, ?, ?)'
    );
    insert.run(userMsg.id, userMsg.role, userMsg.content, userMsg.symbol, userMsg.createdAt);
    insert.run(
      assistantMsg.id,
      assistantMsg.role,
      assistantMsg.content,
      assistantMsg.symbol,
      assistantMsg.createdAt
    );

    return { userMsg, assistantMsg };
  } catch (err) {
    const mapped = mapGeminiError(err);
    const error = new Error(mapped.message) as Error & { statusCode?: number };
    error.statusCode = mapped.status;
    throw error;
  }
}

export async function generateDashboardMarketBrief(): Promise<{
  summary: string;
  generatedAt: string;
}> {
  try {
    const ai = getGeminiClient();
    const { contextText } = await buildGroundedContext('BTC/USDT', '1h');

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

export async function reviewStrategyWithAI(strategy: StrategyConfig): Promise<{
  review: string;
  generatedAt: string;
}> {
  try {
    const ai = getGeminiClient();
    const { contextText } = await buildGroundedContext(strategy.symbol, strategy.timeframe);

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
