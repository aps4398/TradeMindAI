import { useEffect, useRef } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  type Time,
} from 'lightweight-charts';
import {
  calculateBollingerBands,
  calculateEMA,
  calculateMACD,
  calculateRollingVWAP,
  calculateRSI,
} from '../../shared/indicators.ts';
import type { Candle, EquityPoint, Holding } from '../../shared/types.ts';

interface CandlestickChartProps {
  candles: Candle[];
  theme: 'dark' | 'light';
  showEma20?: boolean;
  showEma50?: boolean;
  showEma200?: boolean;
  showBollinger?: boolean;
  showVwap?: boolean;
  showRsi?: boolean;
  showMacd?: boolean;
  height?: number;
}

export function CandlestickTerminalChart({
  candles,
  theme,
  showEma20 = true,
  showEma50 = true,
  showEma200 = false,
  showBollinger = false,
  showVwap = false,
  showRsi = true,
  showMacd = false,
  height = 420,
}: CandlestickChartProps) {
  const mainRef = useRef<HTMLDivElement | null>(null);
  const rsiRef = useRef<HTMLDivElement | null>(null);
  const macdRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = mainRef.current;
    if (!container || candles.length === 0) return;

    const isDark = theme === 'dark';
    const bgColor = isDark ? '#10141C' : '#FFFFFF';
    const textColor = isDark ? '#94A3B8' : '#475569';
    const gridColor = isDark ? 'rgba(30, 37, 51, 0.7)' : 'rgba(226, 232, 240, 0.8)';

    const chart = createChart(container, {
      width: container.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: bgColor },
        textColor,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      rightPriceScale: {
        borderColor: gridColor,
      },
      timeScale: {
        borderColor: gridColor,
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: 1,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#16A34A',
      downColor: '#DC2626',
      borderVisible: false,
      wickUpColor: '#16A34A',
      wickDownColor: '#DC2626',
    });

    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    volSeries.setData(
      candles.map((c) => ({
        time: c.time as Time,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(22, 163, 74, 0.25)' : 'rgba(220, 38, 38, 0.25)',
      }))
    );

    if (showEma20) {
      const ema20 = calculateEMA(candles, 20);
      if (ema20.length > 0) {
        const s = chart.addSeries(LineSeries, { color: '#3B82F6', lineWidth: 1, priceLineVisible: false });
        s.setData(ema20.map((p) => ({ time: p.time as Time, value: p.value })));
      }
    }

    if (showEma50) {
      const ema50 = calculateEMA(candles, 50);
      if (ema50.length > 0) {
        const s = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 1, priceLineVisible: false });
        s.setData(ema50.map((p) => ({ time: p.time as Time, value: p.value })));
      }
    }

    if (showEma200) {
      const ema200 = calculateEMA(candles, 200);
      if (ema200.length > 0) {
        const s = chart.addSeries(LineSeries, { color: '#A855F7', lineWidth: 2, priceLineVisible: false });
        s.setData(ema200.map((p) => ({ time: p.time as Time, value: p.value })));
      }
    }

    if (showVwap) {
      const vwap = calculateRollingVWAP(candles, 24);
      if (vwap.length > 0) {
        const s = chart.addSeries(LineSeries, {
          color: '#06B6D4',
          lineWidth: 1,
          lineStyle: 2,
          priceLineVisible: false,
        });
        s.setData(vwap.map((p) => ({ time: p.time as Time, value: p.value })));
      }
    }

    if (showBollinger) {
      const bb = calculateBollingerBands(candles, 20, 2);
      if (bb.length > 0) {
        const upper = chart.addSeries(LineSeries, { color: 'rgba(148, 163, 184, 0.55)', lineWidth: 1, priceLineVisible: false });
        const lower = chart.addSeries(LineSeries, { color: 'rgba(148, 163, 184, 0.55)', lineWidth: 1, priceLineVisible: false });
        upper.setData(bb.map((p) => ({ time: p.time as Time, value: p.upper })));
        lower.setData(bb.map((p) => ({ time: p.time as Time, value: p.lower })));
      }
    }

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (mainRef.current) {
        chart.applyOptions({ width: mainRef.current.clientWidth });
      }
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [candles, theme, showEma20, showEma50, showEma200, showBollinger, showVwap, height]);

  // RSI Subchart
  useEffect(() => {
    const container = rsiRef.current;
    if (!showRsi || !container || candles.length < 20) return;
    const isDark = theme === 'dark';
    const bgColor = isDark ? '#10141C' : '#FFFFFF';
    const textColor = isDark ? '#94A3B8' : '#475569';
    const gridColor = isDark ? 'rgba(30, 37, 51, 0.7)' : 'rgba(226, 232, 240, 0.8)';

    const chart = createChart(container, {
      width: container.clientWidth,
      height: 110,
      layout: {
        background: { type: ColorType.Solid, color: bgColor },
        textColor,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 10,
      },
      grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
      rightPriceScale: { borderColor: gridColor },
      timeScale: { borderColor: gridColor, timeVisible: true },
    });

    const rsiData = calculateRSI(candles, 14);
    const rsiSeries = chart.addSeries(LineSeries, {
      color: '#3B82F6',
      lineWidth: 2,
      priceLineVisible: false,
    });
    rsiSeries.setData(rsiData.map((p) => ({ time: p.time as Time, value: p.value })));
    rsiSeries.createPriceLine({ price: 70, color: 'rgba(220, 38, 38, 0.45)', lineWidth: 1, lineStyle: 2 });
    rsiSeries.createPriceLine({ price: 30, color: 'rgba(22, 163, 74, 0.45)', lineWidth: 1, lineStyle: 2 });

    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (rsiRef.current) chart.applyOptions({ width: rsiRef.current.clientWidth });
    });
    ro.observe(container);
    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [candles, theme, showRsi]);

  // MACD Subchart
  useEffect(() => {
    const container = macdRef.current;
    if (!showMacd || !container || candles.length < 40) return;
    const isDark = theme === 'dark';
    const bgColor = isDark ? '#10141C' : '#FFFFFF';
    const textColor = isDark ? '#94A3B8' : '#475569';
    const gridColor = isDark ? 'rgba(30, 37, 51, 0.7)' : 'rgba(226, 232, 240, 0.8)';

    const chart = createChart(container, {
      width: container.clientWidth,
      height: 120,
      layout: {
        background: { type: ColorType.Solid, color: bgColor },
        textColor,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 10,
      },
      grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
      rightPriceScale: { borderColor: gridColor },
      timeScale: { borderColor: gridColor, timeVisible: true },
    });

    const macdPts = calculateMACD(candles, 12, 26, 9);
    const histSeries = chart.addSeries(HistogramSeries, { priceLineVisible: false });
    histSeries.setData(
      macdPts.map((p) => ({
        time: p.time as Time,
        value: p.histogram,
        color: p.histogram >= 0 ? 'rgba(22, 163, 74, 0.55)' : 'rgba(220, 38, 38, 0.55)',
      }))
    );
    const macdLine = chart.addSeries(LineSeries, { color: '#3B82F6', lineWidth: 1, priceLineVisible: false });
    const sigLine = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 1, priceLineVisible: false });
    macdLine.setData(macdPts.map((p) => ({ time: p.time as Time, value: p.macd })));
    sigLine.setData(macdPts.map((p) => ({ time: p.time as Time, value: p.signal })));

    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (macdRef.current) chart.applyOptions({ width: macdRef.current.clientWidth });
    });
    ro.observe(container);
    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [candles, theme, showMacd]);

  return (
    <div className="w-full space-y-2">
      <div ref={mainRef} className="w-full overflow-hidden rounded-md" />
      {showRsi && (
        <div className="border-t border-slate-200 pt-1 dark:border-[#1E2533]">
          <div className="mb-1 flex items-center justify-between px-1 text-[11px] text-slate-500">
            <span>RSI (14)</span>
            <span className="font-mono">OB 70 · OS 30</span>
          </div>
          <div ref={rsiRef} className="w-full overflow-hidden" />
        </div>
      )}
      {showMacd && (
        <div className="border-t border-slate-200 pt-1 dark:border-[#1E2533]">
          <div className="mb-1 flex items-center justify-between px-1 text-[11px] text-slate-500">
            <span>MACD (12, 26, 9)</span>
            <span className="font-mono">Blue Line · Amber Signal</span>
          </div>
          <div ref={macdRef} className="w-full overflow-hidden" />
        </div>
      )}
    </div>
  );
}

interface EquityCurveProps {
  points: Array<{ time: number | string; equity: number }>;
  theme: 'dark' | 'light';
  height?: number;
  baseline?: number;
}

export function EquityCurveChart({
  points,
  theme,
  height = 240,
  baseline = 100000,
}: EquityCurveProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isDark = theme === 'dark';
    const bgColor = isDark ? '#10141C' : '#FFFFFF';
    const textColor = isDark ? '#94A3B8' : '#475569';
    const gridColor = isDark ? 'rgba(30, 37, 51, 0.7)' : 'rgba(226, 232, 240, 0.8)';

    const chart = createChart(container, {
      width: container.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: bgColor },
        textColor,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
      rightPriceScale: { borderColor: gridColor },
      timeScale: { borderColor: gridColor, timeVisible: true },
    });

    const lastVal = points.at(-1)?.equity ?? baseline;
    const isUp = lastVal >= baseline;

    const series = chart.addSeries(AreaSeries, {
      lineColor: isUp ? '#16A34A' : '#DC2626',
      topColor: isUp ? 'rgba(22, 163, 74, 0.28)' : 'rgba(220, 38, 38, 0.28)',
      bottomColor: isUp ? 'rgba(22, 163, 74, 0.02)' : 'rgba(220, 38, 38, 0.02)',
      lineWidth: 2,
    });

    // Deduplicate & enforce strictly ascending timestamps for Lightweight Charts
    const normalized: Array<{ time: Time; value: number }> = [];
    let lastTs = 0;
    const src =
      points.length > 0
        ? points
        : [{ time: Math.floor(Date.now() / 1000), equity: baseline }];

    for (const pt of src) {
      let ts =
        typeof pt.time === 'number'
          ? pt.time
          : Math.floor(new Date(pt.time).getTime() / 1000);
      if (!Number.isFinite(ts) || ts <= 0) ts = Math.floor(Date.now() / 1000);
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;
      normalized.push({ time: ts as Time, value: pt.equity });
    }

    series.setData(normalized);
    series.createPriceLine({
      price: baseline,
      color: 'rgba(148, 163, 184, 0.45)',
      lineWidth: 1,
      lineStyle: 2,
    });

    chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => {
      if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth });
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [points, theme, height, baseline]);

  return <div ref={containerRef} className="w-full overflow-hidden" />;
}

const ALLOCATION_COLORS = [
  '#3B82F6',
  '#16A34A',
  '#F59E0B',
  '#8B5CF6',
  '#06B6D4',
  '#EC4899',
  '#EF4444',
  '#14B8A6',
];

export function AssetAllocationDonut({
  availableCash,
  holdings,
  totalEquity,
}: {
  availableCash: number;
  holdings: Holding[];
  totalEquity: number;
}) {
  const safeTotal = Math.max(totalEquity, 1);
  const slices = [
    {
      label: 'USD Cash',
      value: availableCash,
      pct: (availableCash / safeTotal) * 100,
      color: '#475569',
    },
    ...holdings.map((h, i) => ({
      label: h.symbol.replace('/USDT', ''),
      value: h.marketValue,
      pct: (h.marketValue / safeTotal) * 100,
      color: ALLOCATION_COLORS[i % ALLOCATION_COLORS.length],
    })),
  ].filter((s) => s.value > 0.01);

  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  let cumulative = 0;

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row">
      <div className="relative h-32 w-32 shrink-0">
        <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90">
          <circle
            cx="56"
            cy="56"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="12"
            className="text-slate-200 dark:text-[#1E2533]"
          />
          {slices.map((s) => {
            const dash = (s.pct / 100) * circumference;
            const offset = -cumulative;
            cumulative += dash;
            return (
              <circle
                key={s.label}
                cx="56"
                cy="56"
                r={radius}
                fill="none"
                stroke={s.color}
                strokeWidth="12"
                strokeDasharray={`${dash} ${circumference - dash}`}
                strokeDashoffset={offset}
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-[11px] text-slate-500">Assets</span>
          <span className="font-mono text-sm font-semibold tabular-nums">
            {holdings.length + 1}
          </span>
        </div>
      </div>

      <div className="w-full flex-1 space-y-2">
        {slices.map((s) => (
          <div key={s.label} className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 rounded-xs shrink-0"
                style={{ backgroundColor: s.color }}
              />
              <span className="font-medium text-slate-700 dark:text-slate-200">{s.label}</span>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums">
              <span className="text-slate-500">
                ${s.value.toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </span>
              <span className="w-12 text-right font-semibold text-slate-900 dark:text-slate-100">
                {s.pct.toFixed(1)}%
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export type { EquityPoint };
