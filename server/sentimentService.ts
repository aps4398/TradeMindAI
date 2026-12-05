import {
  PAIR_NAMES,
  SUPPORTED_PAIRS,
  type AssetSentimentScore,
  type FearGreedPoint,
  type MarketSentimentSnapshot,
  type SentimentHeadline,
  type SentimentLabel,
  type TradingPair,
} from '../shared/types.ts';
import { marketData } from './marketData.ts';
import { quantStore } from './quantStore.ts';

const BULLISH_WORDS = [
  'surge',
  'rally',
  'breakout',
  'bullish',
  'inflow',
  'inflows',
  'etf',
  'approval',
  'adoption',
  'record',
  'soar',
  'gain',
  'gains',
  'accumulation',
  'upgrade',
  'institutional',
  'partnership',
  'recover',
  'rebound',
  'growth',
  'buy',
  'support',
];

const BEARISH_WORDS = [
  'crash',
  'plunge',
  'dump',
  'bearish',
  'outflow',
  'outflows',
  'hack',
  'exploit',
  'lawsuit',
  'sec',
  'ban',
  'crackdown',
  'liquidation',
  'liquidations',
  'slump',
  'drop',
  'selloff',
  'warning',
  'risk',
  'delay',
  'insolvency',
  'decline',
  'fear',
];

const PAIR_KEYWORDS: Record<TradingPair, string[]> = {
  'BTC/USDT': ['btc', 'bitcoin', 'satoshi'],
  'ETH/USDT': ['eth', 'ethereum', 'ether', 'vitalik'],
  'SOL/USDT': ['sol', 'solana'],
  'BNB/USDT': ['bnb', 'binance'],
  'XRP/USDT': ['xrp', 'ripple'],
  'DOGE/USDT': ['doge', 'dogecoin'],
  'ADA/USDT': ['ada', 'cardano'],
  'LINK/USDT': ['link', 'chainlink'],
  'AVAX/USDT': ['avax', 'avalanche'],
};

let cachedSentiment: { snapshot: MarketSentimentSnapshot; fetchedAtMs: number } | null = null;

function toSentimentLabel(score100: number): SentimentLabel {
  if (score100 >= 40) return 'Very Bullish';
  if (score100 >= 12) return 'Bullish';
  if (score100 <= -40) return 'Very Bearish';
  if (score100 <= -12) return 'Bearish';
  return 'Neutral';
}

function scoreHeadlineText(text: string): { score: number; label: SentimentLabel; impact: 'HIGH' | 'MEDIUM' | 'LOW' } {
  const lower = text.toLowerCase();
  let pos = 0;
  let neg = 0;
  for (const w of BULLISH_WORDS) {
    if (lower.includes(w)) pos += 1;
  }
  for (const w of BEARISH_WORDS) {
    if (lower.includes(w)) neg += 1;
  }
  const total = pos + neg;
  const score = total === 0 ? 0 : Math.max(-1, Math.min(1, (pos - neg) / Math.max(2, total)));
  const impact: 'HIGH' | 'MEDIUM' | 'LOW' = total >= 3 ? 'HIGH' : total >= 1 ? 'MEDIUM' : 'LOW';
  return {
    score: Number(score.toFixed(2)),
    label: toSentimentLabel(score * 100),
    impact,
  };
}

function extractRelatedAssets(text: string): TradingPair[] {
  const lower = text.toLowerCase();
  const matched: TradingPair[] = [];
  for (const pair of SUPPORTED_PAIRS) {
    if (PAIR_KEYWORDS[pair].some((kw) => lower.includes(kw))) {
      matched.push(pair);
    }
  }
  return matched;
}

async function fetchWithTimeout(url: string, timeoutMs = 4500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function getMarketSentimentSnapshot(forceRefresh = false): Promise<MarketSentimentSnapshot> {
  if (!forceRefresh && cachedSentiment && Date.now() - cachedSentiment.fetchedAtMs < 8 * 60 * 1000) {
    return cachedSentiment.snapshot;
  }

  let fearGreedCurrent: FearGreedPoint | null = null;
  let fearGreedHistory: FearGreedPoint[] = [];
  let fearGreedStatus: 'LIVE' | 'UNAVAILABLE' = 'UNAVAILABLE';

  try {
    const fngRaw = (await fetchWithTimeout('https://api.alternative.me/fng/?limit=10')) as {
      data?: Array<{ value: string; value_classification: string; timestamp: string }>;
    };
    if (Array.isArray(fngRaw?.data) && fngRaw.data.length > 0) {
      fearGreedHistory = fngRaw.data.map((pt) => ({
        value: Number(pt.value),
        classification: pt.value_classification,
        timestamp: new Date(Number(pt.timestamp) * 1000).toISOString(),
      }));
      fearGreedCurrent = fearGreedHistory[0];
      fearGreedStatus = 'LIVE';
    }
  } catch {
    fearGreedStatus = 'UNAVAILABLE';
  }

  let headlines: SentimentHeadline[] = [];
  let newsFeedStatus: 'LIVE' | 'UNAVAILABLE' = 'UNAVAILABLE';
  let newsFeedNote = 'Live crypto news API unreachable from this runtime; no fabricated headlines are shown.';

  try {
    const newsRaw = (await fetchWithTimeout(
      'https://min-api.cryptocompare.com/data/v2/news/?lang=EN'
    )) as {
      Data?: Array<{
        id: string;
        title: string;
        url: string;
        published_on: number;
        source_info?: { name?: string };
        source?: string;
        categories?: string;
      }>;
    };

    if (Array.isArray(newsRaw?.Data) && newsRaw.Data.length > 0) {
      headlines = newsRaw.Data.slice(0, 24).map((item) => {
        const scored = scoreHeadlineText(item.title);
        const related = extractRelatedAssets(`${item.title} ${item.categories || ''}`);
        return {
          id: String(item.id || `${item.published_on}_${item.title.slice(0, 12)}`),
          title: item.title,
          source: item.source_info?.name || item.source || 'Crypto News Wire',
          url: item.url,
          publishedAt: new Date(item.published_on * 1000).toISOString(),
          relatedAssets: related,
          sentimentScore: scored.score,
          sentimentLabel: scored.label,
          impactLevel: scored.impact,
        };
      });
      newsFeedStatus = 'LIVE';
      newsFeedNote = `Verified ${headlines.length} live headlines from CryptoCompare News API.`;
    }
  } catch {
    newsFeedStatus = 'UNAVAILABLE';
  }

  // Per-asset sentiment combining live news mentions + 24h market breadth momentum (never fabricated news)
  const tickers = marketData.getAllTickers();
  const assetSentiments: AssetSentimentScore[] = SUPPORTED_PAIRS.map((pair) => {
    const ticker = tickers.find((t) => t.symbol === pair);
    const mom24h = ticker?.change24hPct ?? 0;
    const relatedNews = headlines.filter((h) => h.relatedAssets.includes(pair));
    const bullishMentions = relatedNews.filter((h) => h.sentimentScore > 0.1).length;
    const bearishMentions = relatedNews.filter((h) => h.sentimentScore < -0.1).length;

    const newsComponent =
      relatedNews.length > 0
        ? (relatedNews.reduce((a, b) => a + b.sentimentScore, 0) / relatedNews.length) * 60
        : 0;
    const marketComponent = Math.max(-40, Math.min(40, mom24h * 4.5));
    const fgComponent = fearGreedCurrent ? ((fearGreedCurrent.value - 50) / 50) * 20 : 0;

    const score = Math.max(
      -100,
      Math.min(100, Math.round(newsComponent + marketComponent * 0.65 + fgComponent * 0.35))
    );

    return {
      symbol: pair,
      score,
      label: toSentimentLabel(score),
      headlineCount: relatedNews.length,
      bullishMentions,
      bearishMentions,
      momentum24hPct: Number(mom24h.toFixed(2)),
    };
  });

  // Volatility events derived strictly from real 24h ticker spreads & swings
  const volatilityEvents: string[] = [];
  for (const t of tickers) {
    const rangePct = t.low24h > 0 ? ((t.high24h - t.low24h) / t.low24h) * 100 : 0;
    if (rangePct >= 5.5) {
      volatilityEvents.push(
        `${PAIR_NAMES[t.symbol]} (${t.symbol}) recorded a ${rangePct.toFixed(2)}% 24h high-low trading range (${t.change24hPct >= 0 ? '+' : ''}${t.change24hPct.toFixed(2)}%).`
      );
    }
  }
  if (fearGreedCurrent && (fearGreedCurrent.value <= 25 || fearGreedCurrent.value >= 75)) {
    volatilityEvents.unshift(
      `Fear & Greed Index is at ${fearGreedCurrent.value} (${fearGreedCurrent.classification}), signaling extreme positioning.`
    );
  }

  const avgAssetScore =
    assetSentiments.reduce((a, b) => a + b.score, 0) / Math.max(assetSentiments.length, 1);
  const fgBias = fearGreedCurrent ? (fearGreedCurrent.value - 50) * 1.4 : avgAssetScore;
  const overallScore = Math.max(
    -100,
    Math.min(100, Math.round(avgAssetScore * 0.6 + fgBias * 0.4))
  );

  const snapshot: MarketSentimentSnapshot = {
    overallScore,
    overallLabel: toSentimentLabel(overallScore),
    fearGreedCurrent,
    fearGreedHistory,
    fearGreedStatus,
    newsFeedStatus,
    newsFeedNote,
    headlines,
    assetSentiments,
    volatilityEvents,
    fetchedAt: new Date().toISOString(),
  };

  cachedSentiment = { snapshot, fetchedAtMs: Date.now() };
  void quantStore.saveSentiment(snapshot);
  return snapshot;
}
