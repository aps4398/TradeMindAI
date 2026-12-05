import WebSocket from 'ws';
import {
  PAIR_NAMES,
  SUPPORTED_PAIRS,
  type Candle,
  type DataSource,
  type OrderBookLevel,
  type OrderBookSnapshot,
  type TickerSnapshot,
  type Timeframe,
  type TradingPair,
} from '../shared/types.ts';

const PAIR_TO_BINANCE: Record<TradingPair, string> = {
  'BTC/USDT': 'BTCUSDT',
  'ETH/USDT': 'ETHUSDT',
  'SOL/USDT': 'SOLUSDT',
  'BNB/USDT': 'BNBUSDT',
  'XRP/USDT': 'XRPUSDT',
  'DOGE/USDT': 'DOGEUSDT',
  'ADA/USDT': 'ADAUSDT',
  'LINK/USDT': 'LINKUSDT',
  'AVAX/USDT': 'AVAXUSDT',
};

const BINANCE_TO_PAIR: Record<string, TradingPair> = Object.fromEntries(
  Object.entries(PAIR_TO_BINANCE).map(([k, v]) => [v, k as TradingPair])
) as Record<string, TradingPair>;

const BASE_PRICES: Record<TradingPair, number> = {
  'BTC/USDT': 96420.0,
  'ETH/USDT': 3415.0,
  'SOL/USDT': 214.5,
  'BNB/USDT': 642.0,
  'XRP/USDT': 2.34,
  'DOGE/USDT': 0.385,
  'ADA/USDT': 1.04,
  'LINK/USDT': 23.4,
  'AVAX/USDT': 44.8,
};

const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
  '1w': 604800,
};

const BINANCE_REST_HOSTS = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
];

const BINANCE_WS_HOSTS = [
  'wss://data-stream.binance.vision/stream',
  'wss://stream.binance.com:9443/stream',
];

type PriceListener = (tickers: TickerSnapshot[]) => void;

class MarketDataService {
  private tickers = new Map<TradingPair, TickerSnapshot>();
  private candleCache = new Map<string, { candles: Candle[]; dataSource: DataSource; fetchedAt: number }>();
  private orderBookCache = new Map<TradingPair, { book: OrderBookSnapshot; fetchedAt: number }>();
  private ws: WebSocket | null = null;
  private wsHostIdx = 0;
  private restPollTimer: ReturnType<typeof setInterval> | null = null;
  private simTickTimer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<PriceListener>();
  private binanceLiveConnected = false;
  private lastLiveSuccessMs = 0;

  constructor() {
    this.initBaselineTickers();
  }

  private initBaselineTickers(): void {
    const now = new Date().toISOString();
    for (const pair of SUPPORTED_PAIRS) {
      const base = BASE_PRICES[pair];
      const spread = base * 0.0003;
      this.tickers.set(pair, {
        symbol: pair,
        binanceSymbol: PAIR_TO_BINANCE[pair],
        name: PAIR_NAMES[pair],
        price: base,
        change24hPct: 0,
        change24hAbs: 0,
        high24h: base * 1.022,
        low24h: base * 0.978,
        volume24h: 125000,
        quoteVolume24h: 125000 * base,
        bid: base - spread / 2,
        ask: base + spread / 2,
        dataSource: 'SIMULATED',
        lastUpdated: now,
      });
    }
  }

  public onTickersUpdate(listener: PriceListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    const snapshot = this.getAllTickers();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore downstream listener errors
      }
    }
  }

  public async start(): Promise<void> {
    await this.pollBinanceRestTickers();
    this.connectBinanceWs();

    this.restPollTimer = setInterval(() => {
      void this.pollBinanceRestTickers();
    }, 10000);

    // Fallback gentle tick only when Binance live feed has been unreachable > 15s
    this.simTickTimer = setInterval(() => {
      if (Date.now() - this.lastLiveSuccessMs > 15000) {
        this.stepSimulatedTickers();
      }
    }, 2500);
  }

  public stop(): void {
    if (this.restPollTimer) clearInterval(this.restPollTimer);
    if (this.simTickTimer) clearInterval(this.simTickTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private async fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  private async pollBinanceRestTickers(): Promise<void> {
    const symbolsParam = encodeURIComponent(
      JSON.stringify(SUPPORTED_PAIRS.map((p) => PAIR_TO_BINANCE[p]))
    );

    for (const host of BINANCE_REST_HOSTS) {
      try {
        const data = (await this.fetchJsonWithTimeout(
          `${host}/api/v3/ticker/24hr?symbols=${symbolsParam}`
        )) as Array<{
          symbol: string;
          lastPrice: string;
          priceChangePercent: string;
          priceChange: string;
          highPrice: string;
          lowPrice: string;
          volume: string;
          quoteVolume: string;
          bidPrice: string;
          askPrice: string;
        }>;

        if (Array.isArray(data) && data.length > 0) {
          const now = new Date().toISOString();
          for (const item of data) {
            const pair = BINANCE_TO_PAIR[item.symbol];
            if (!pair) continue;
            const price = parseFloat(item.lastPrice);
            if (!Number.isFinite(price) || price <= 0) continue;
            const bid = parseFloat(item.bidPrice) || price * 0.9998;
            const ask = parseFloat(item.askPrice) || price * 1.0002;
            this.tickers.set(pair, {
              symbol: pair,
              binanceSymbol: item.symbol,
              name: PAIR_NAMES[pair],
              price,
              change24hPct: parseFloat(item.priceChangePercent) || 0,
              change24hAbs: parseFloat(item.priceChange) || 0,
              high24h: parseFloat(item.highPrice) || price * 1.02,
              low24h: parseFloat(item.lowPrice) || price * 0.98,
              volume24h: parseFloat(item.volume) || 0,
              quoteVolume24h: parseFloat(item.quoteVolume) || 0,
              bid,
              ask,
              dataSource: 'BINANCE_LIVE',
              lastUpdated: now,
            });
          }
          this.lastLiveSuccessMs = Date.now();
          this.notifyListeners();
          return;
        }
      } catch {
        // Try next host
      }
    }

    // Mark as simulated if live feed stale > 20s
    if (Date.now() - this.lastLiveSuccessMs > 20000) {
      for (const pair of SUPPORTED_PAIRS) {
        const cur = this.tickers.get(pair);
        if (cur && cur.dataSource !== 'SIMULATED') {
          this.tickers.set(pair, { ...cur, dataSource: 'SIMULATED' });
        }
      }
    }
  }

  private connectBinanceWs(): void {
    const streams = SUPPORTED_PAIRS.map(
      (p) => `${PAIR_TO_BINANCE[p].toLowerCase()}@ticker`
    ).join('/');
    const wsBase = BINANCE_WS_HOSTS[this.wsHostIdx % BINANCE_WS_HOSTS.length];
    const url = `${wsBase}?streams=${streams}`;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.on('open', () => {
        this.binanceLiveConnected = true;
        this.lastLiveSuccessMs = Date.now();
      });

      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString()) as {
            data?: {
              s?: string;
              c?: string;
              P?: string;
              p?: string;
              h?: string;
              l?: string;
              v?: string;
              q?: string;
              b?: string;
              a?: string;
            };
          };
          const d = parsed.data;
          if (!d?.s || !d?.c) return;
          const pair = BINANCE_TO_PAIR[d.s];
          if (!pair) return;
          const price = parseFloat(d.c);
          if (!Number.isFinite(price) || price <= 0) return;

          this.lastLiveSuccessMs = Date.now();
          const now = new Date().toISOString();
          const prev = this.tickers.get(pair);
          this.tickers.set(pair, {
            symbol: pair,
            binanceSymbol: d.s,
            name: PAIR_NAMES[pair],
            price,
            change24hPct: parseFloat(d.P || '0'),
            change24hAbs: parseFloat(d.p || '0'),
            high24h: parseFloat(d.h || String(price)),
            low24h: parseFloat(d.l || String(price)),
            volume24h: parseFloat(d.v || '0'),
            quoteVolume24h: parseFloat(d.q || '0'),
            bid: parseFloat(d.b || String(price * 0.9998)) || price * 0.9998,
            ask: parseFloat(d.a || String(price * 1.0002)) || price * 1.0002,
            dataSource: 'BINANCE_LIVE',
            lastUpdated: now,
          });
          if (!prev || prev.price !== price) {
            this.notifyListeners();
          }
        } catch {
          // ignore malformed ws message
        }
      });

      ws.on('error', () => {
        this.binanceLiveConnected = false;
      });

      ws.on('close', () => {
        this.binanceLiveConnected = false;
        this.wsHostIdx += 1;
        setTimeout(() => {
          this.connectBinanceWs();
        }, 12000);
      });
    } catch {
      this.binanceLiveConnected = false;
    }
  }

  private stepSimulatedTickers(): void {
    const now = new Date().toISOString();
    for (const pair of SUPPORTED_PAIRS) {
      const cur = this.tickers.get(pair);
      if (!cur) continue;
      // Gentle realistic micro-tick (±0.06%)
      const pctMove = (Math.random() - 0.498) * 0.0012;
      const nextPrice = Math.max(0.0001, cur.price * (1 + pctMove));
      const baseRef = BASE_PRICES[pair];
      const changeAbs = nextPrice - baseRef;
      const changePct = (changeAbs / baseRef) * 100;
      const spread = nextPrice * 0.0004;
      this.tickers.set(pair, {
        ...cur,
        price: this.roundPrice(pair, nextPrice),
        change24hAbs: this.roundPrice(pair, changeAbs),
        change24hPct: Number(changePct.toFixed(2)),
        high24h: Math.max(cur.high24h, nextPrice),
        low24h: Math.min(cur.low24h, nextPrice),
        bid: this.roundPrice(pair, nextPrice - spread / 2),
        ask: this.roundPrice(pair, nextPrice + spread / 2),
        dataSource: 'SIMULATED',
        lastUpdated: now,
      });
    }
    this.notifyListeners();
  }

  public roundPrice(pair: TradingPair, price: number): number {
    if (price >= 1000) return Number(price.toFixed(2));
    if (price >= 10) return Number(price.toFixed(3));
    if (price >= 1) return Number(price.toFixed(4));
    return Number(price.toFixed(5));
  }

  public getAllTickers(): TickerSnapshot[] {
    return SUPPORTED_PAIRS.map((p) => this.tickers.get(p)!).filter(Boolean);
  }

  public getTicker(pair: TradingPair): TickerSnapshot {
    return this.tickers.get(pair) || this.tickers.get('BTC/USDT')!;
  }

  public getGlobalDataSource(): DataSource {
    if (this.binanceLiveConnected || Date.now() - this.lastLiveSuccessMs < 20000) {
      return 'BINANCE_LIVE';
    }
    return 'SIMULATED';
  }

  public getFeedHealth() {
    const now = Date.now();
    const staleAgeSec =
      this.lastLiveSuccessMs > 0 ? Math.max(0, Math.round((now - this.lastLiveSuccessMs) / 1000)) : 0;
    const isStale = this.lastLiveSuccessMs > 0 && now - this.lastLiveSuccessMs > 45000;
    return {
      dataSource: this.getGlobalDataSource(),
      binanceLiveConnected: this.binanceLiveConnected,
      lastLiveUpdateAt: this.lastLiveSuccessMs > 0 ? new Date(this.lastLiveSuccessMs).toISOString() : null,
      staleAgeSec,
      isStale,
    };
  }

  public async getCandles(
    pair: TradingPair,
    timeframe: Timeframe,
    limit = 250,
    startTimeMs?: number,
    endTimeMs?: number
  ): Promise<{ candles: Candle[]; dataSource: DataSource }> {
    const cacheKey = `${pair}_${timeframe}_${limit}_${startTimeMs || 0}_${endTimeMs || 0}`;
    const cached = this.candleCache.get(cacheKey);
    const cacheTtl = timeframe === '1m' ? 8000 : 25000;
    if (cached && Date.now() - cached.fetchedAt < cacheTtl) {
      return { candles: cached.candles, dataSource: cached.dataSource };
    }

    const binanceSymbol = PAIR_TO_BINANCE[pair];
    const params = new URLSearchParams({
      symbol: binanceSymbol,
      interval: timeframe,
      limit: String(Math.min(limit, 1000)),
    });
    if (startTimeMs) params.set('startTime', String(startTimeMs));
    if (endTimeMs) params.set('endTime', String(endTimeMs));

    for (const host of BINANCE_REST_HOSTS) {
      try {
        const raw = (await this.fetchJsonWithTimeout(
          `${host}/api/v3/klines?${params.toString()}`,
          5000
        )) as Array<[number, string, string, string, string, string]>;

        if (Array.isArray(raw) && raw.length > 0) {
          const candles: Candle[] = raw.map((k) => ({
            time: Math.floor(k[0] / 1000),
            open: parseFloat(k[1]),
            high: parseFloat(k[2]),
            low: parseFloat(k[3]),
            close: parseFloat(k[4]),
            volume: parseFloat(k[5]),
          }));
          this.candleCache.set(cacheKey, {
            candles,
            dataSource: 'BINANCE_LIVE',
            fetchedAt: Date.now(),
          });
          return { candles, dataSource: 'BINANCE_LIVE' };
        }
      } catch {
        // try next host
      }
    }

    // Deterministic simulated fallback candles anchored to current ticker price
    const candles = this.generateSimulatedCandles(
      pair,
      timeframe,
      limit,
      startTimeMs,
      endTimeMs
    );
    this.candleCache.set(cacheKey, {
      candles,
      dataSource: 'SIMULATED',
      fetchedAt: Date.now(),
    });
    return { candles, dataSource: 'SIMULATED' };
  }

  private generateSimulatedCandles(
    pair: TradingPair,
    timeframe: Timeframe,
    limit: number,
    startTimeMs?: number,
    endTimeMs?: number
  ): Candle[] {
    const tfSec = TIMEFRAME_SECONDS[timeframe];
    const endSec = endTimeMs
      ? Math.floor(endTimeMs / 1000)
      : Math.floor(Date.now() / 1000);
    const startSec = startTimeMs
      ? Math.floor(startTimeMs / 1000)
      : endSec - limit * tfSec;

    const count = Math.min(Math.max(Math.floor((endSec - startSec) / tfSec), 30), limit);
    const currentPrice = this.getTicker(pair).price;

    // Seeded deterministic PRNG per pair + timeframe bucket
    let seed = pair.split('').reduce((acc, ch) => acc + ch.charCodeAt(0) * 31, 7) + tfSec;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    const volScale = Math.sqrt(tfSec / 3600) * 0.008;
    const rawCloses: number[] = [1.0];
    for (let i = 1; i < count; i++) {
      const shock = (rand() + rand() + rand() - 1.5) * 2 * volScale;
      const cycle = Math.sin(i / 14) * volScale * 0.35;
      rawCloses.push(Math.max(0.2, rawCloses[i - 1] * (1 + shock + cycle)));
    }

    // Scale series so final close matches currentPrice cleanly
    const finalRaw = rawCloses[rawCloses.length - 1];
    const scaleFactor = currentPrice / finalRaw;

    const candles: Candle[] = [];
    for (let i = 0; i < count; i++) {
      const t = startSec + i * tfSec;
      const close = this.roundPrice(pair, rawCloses[i] * scaleFactor);
      const open =
        i === 0
          ? this.roundPrice(pair, close * (1 + (rand() - 0.5) * volScale))
          : candles[i - 1].close;
      const wickUp = Math.abs(rand() * volScale * 0.9) * Math.max(open, close);
      const wickDown = Math.abs(rand() * volScale * 0.9) * Math.max(open, close);
      const high = this.roundPrice(pair, Math.max(open, close) + wickUp);
      const low = this.roundPrice(pair, Math.max(0.0001, Math.min(open, close) - wickDown));
      const volume = Number((1000 + rand() * 8500 * (Math.abs(close - open) / close * 120 + 0.5)).toFixed(2));
      candles.push({ time: t, open, high, low, close, volume });
    }
    return candles;
  }

  public async getOrderBook(pair: TradingPair): Promise<OrderBookSnapshot> {
    const cached = this.orderBookCache.get(pair);
    if (cached && Date.now() - cached.fetchedAt < 4000) {
      return cached.book;
    }

    const binanceSymbol = PAIR_TO_BINANCE[pair];
    for (const host of BINANCE_REST_HOSTS) {
      try {
        const raw = (await this.fetchJsonWithTimeout(
          `${host}/api/v3/depth?symbol=${binanceSymbol}&limit=10`,
          3500
        )) as { bids: [string, string][]; asks: [string, string][] };

        if (raw?.bids?.length && raw?.asks?.length) {
          let bidCum = 0;
          const bids: OrderBookLevel[] = raw.bids.slice(0, 8).map(([p, q]) => {
            const price = parseFloat(p);
            const size = parseFloat(q);
            bidCum += size;
            return { price, size, total: Number(bidCum.toFixed(4)) };
          });
          let askCum = 0;
          const asks: OrderBookLevel[] = raw.asks.slice(0, 8).map(([p, q]) => {
            const price = parseFloat(p);
            const size = parseFloat(q);
            askCum += size;
            return { price, size, total: Number(askCum.toFixed(4)) };
          });
          const bestBid = bids[0]?.price || 0;
          const bestAsk = asks[0]?.price || 0;
          const spread = Math.max(0, bestAsk - bestBid);
          const spreadPct = bestAsk > 0 ? (spread / bestAsk) * 100 : 0;

          const book: OrderBookSnapshot = {
            symbol: pair,
            bids,
            asks,
            spread,
            spreadPct,
            dataSource: 'BINANCE_LIVE',
          };
          this.orderBookCache.set(pair, { book, fetchedAt: Date.now() });
          return book;
        }
      } catch {
        // try next host
      }
    }

    // Simulated order book fallback around current ticker
    const ticker = this.getTicker(pair);
    const step = ticker.price * 0.00025;
    let bidCum = 0;
    const bids: OrderBookLevel[] = Array.from({ length: 8 }, (_, idx) => {
      const price = this.roundPrice(pair, ticker.bid - idx * step);
      const size = Number((0.4 + ((idx + 1) * 0.35)).toFixed(4));
      bidCum += size;
      return { price, size, total: Number(bidCum.toFixed(4)) };
    });
    let askCum = 0;
    const asks: OrderBookLevel[] = Array.from({ length: 8 }, (_, idx) => {
      const price = this.roundPrice(pair, ticker.ask + idx * step);
      const size = Number((0.35 + ((idx + 1) * 0.32)).toFixed(4));
      askCum += size;
      return { price, size, total: Number(askCum.toFixed(4)) };
    });
    const spread = Math.max(0, asks[0].price - bids[0].price);
    const book: OrderBookSnapshot = {
      symbol: pair,
      bids,
      asks,
      spread,
      spreadPct: asks[0].price > 0 ? (spread / asks[0].price) * 100 : 0,
      dataSource: 'SIMULATED',
    };
    this.orderBookCache.set(pair, { book, fetchedAt: Date.now() });
    return book;
  }
}

export const marketData = new MarketDataService();
