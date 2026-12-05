import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Cpu, Radar, RefreshCw } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  type AnomalyCategory,
  type MarketAnomaly,
  type TradingPair,
} from '../../shared/types.ts';
import type { NavSection } from '../components/Sidebar.tsx';
import { formatDateTime, formatPrice } from '../utils/format.ts';

interface AnomalyScannerViewProps {
  onSelectSymbolAndNavigate: (symbol: TradingPair, section: NavSection) => void;
}

const CATEGORY_LABELS: Record<AnomalyCategory, string> = {
  VOLUME_SPIKE: 'Volume Spike',
  PRICE_SHOCK: 'Price Shock',
  VOLATILITY_EXPANSION: 'Volatility Expansion',
  UNUSUAL_ACTIVITY: 'Unusual Activity',
  MOMENTUM_ACCELERATION: 'Momentum Acceleration',
  BREAKOUT_SETUP: 'Breakout Setup',
};

export function AnomalyScannerView({ onSelectSymbolAndNavigate }: AnomalyScannerViewProps) {
  const [anomalies, setAnomalies] = useState<MarketAnomaly[]>([]);
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'HIGH' | 'MEDIUM' | 'LOW'>('ALL');
  const [assetFilter, setAssetFilter] = useState<'ALL' | TradingPair>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | AnomalyCategory>('ALL');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'UP' | 'DOWN' | 'NEUTRAL'>('ALL');
  const [minZScore, setMinZScore] = useState<number>(0);

  const scanAnomalies = async () => {
    setLoading(true);
    setError(null);
    try {
      const url =
        assetFilter === 'ALL'
          ? '/api/quant/anomalies'
          : `/api/quant/anomalies?symbol=${encodeURIComponent(assetFilter)}`;
      const res = await fetch(url);
      const data = (await res.json()) as {
        anomalies?: MarketAnomaly[];
        scannedAt?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Market anomaly scan failed.');
      setAnomalies(data.anomalies || []);
      setScannedAt(data.scannedAt || new Date().toISOString());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to scan market anomalies.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void scanAnomalies();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetFilter]);

  const filtered = useMemo(() => {
    return anomalies.filter((a) => {
      if (severityFilter !== 'ALL' && a.severity !== severityFilter) return false;
      if (categoryFilter !== 'ALL' && a.category !== categoryFilter) return false;
      if (directionFilter !== 'ALL' && a.direction !== directionFilter) return false;
      if (Math.abs(a.zScore) < minZScore) return false;
      return true;
    });
  }, [anomalies, severityFilter, categoryFilter, directionFilter, minZScore]);

  const summaryCounts = useMemo(() => {
    let high = 0;
    let medium = 0;
    let low = 0;
    for (const a of anomalies) {
      if (a.severity === 'HIGH') high += 1;
      else if (a.severity === 'MEDIUM') medium += 1;
      else low += 1;
    }
    return { total: anomalies.length, high, medium, low };
  }, [anomalies]);

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
              <Radar className="h-4 w-4 text-blue-500" />
              <span>Multi-Asset Market Scanner</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Statistical z-score and volatility scanner across 9 crypto markets with asset, direction, category, and threshold filters.
            </p>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void scanAnomalies()}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Scanning...' : 'Scan 9 Markets'}</span>
          </button>
        </div>

        {/* Summary Strip & Filters */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-200 pt-4 dark:border-[#1E2533] sm:grid-cols-4">
          <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
            <div className="text-[11px] text-slate-500">Active Detections</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-white">
              {summaryCounts.total}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
            <div className="text-[11px] text-slate-500">High Severity (&ge; 2.5σ)</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-red-500">
              {summaryCounts.high}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
            <div className="text-[11px] text-slate-500">Medium Severity</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-amber-500">
              {summaryCounts.medium}
            </div>
          </div>
          <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
            <div className="text-[11px] text-slate-500">Last Scan</div>
            <div className="mt-1 font-mono text-xs font-semibold text-slate-700 dark:text-slate-200">
              {scannedAt ? formatDateTime(scannedAt) : '—'}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <select
            value={assetFilter}
            onChange={(e) => setAssetFilter(e.target.value as 'ALL' | TradingPair)}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All 9 Pairs</option>
            {SUPPORTED_PAIRS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as 'ALL' | 'HIGH' | 'MEDIUM' | 'LOW')}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All Severities</option>
            <option value="HIGH">HIGH Only</option>
            <option value="MEDIUM">MEDIUM Only</option>
            <option value="LOW">LOW Only</option>
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | AnomalyCategory)}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All Signal Categories</option>
            {(Object.keys(CATEGORY_LABELS) as AnomalyCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>

          <select
            value={directionFilter}
            onChange={(e) => setDirectionFilter(e.target.value as 'ALL' | 'UP' | 'DOWN' | 'NEUTRAL')}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All Directions</option>
            <option value="UP">Bullish / UP</option>
            <option value="DOWN">Bearish / DOWN</option>
            <option value="NEUTRAL">Neutral</option>
          </select>

          <select
            value={minZScore}
            onChange={(e) => setMinZScore(Number(e.target.value))}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value={0}>Min |Z|: Any</option>
            <option value={1.5}>Min |Z|: 1.5σ</option>
            <option value={2}>Min |Z|: 2.0σ</option>
            <option value={2.5}>Min |Z|: 2.5σ</option>
            <option value={3}>Min |Z|: 3.0σ</option>
          </select>
        </div>

        {error && (
          <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {error}
          </div>
        )}
      </section>

      {/* Anomaly Feed Table / Cards */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Detected Structural &amp; Statistical Anomalies ({filtered.length})
          </h3>
          <span className="text-[11px] text-slate-500">
            Sorted by severity &amp; absolute z-score
          </span>
        </div>

        {loading && filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            Computing rolling z-scores and volatility baselines across 9 crypto markets...
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No statistical anomalies exceed threshold criteria for the selected filter. Market microstructure is within normal variance.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-[#1E2533]">
            {filtered.map((a) => (
              <div
                key={a.id}
                className="flex flex-col justify-between gap-4 py-4 lg:flex-row lg:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2.5 text-xs">
                    <span className="font-semibold text-slate-900 dark:text-white">{a.symbol}</span>
                    <span className="font-mono text-slate-500">
                      {formatPrice(a.currentPrice)}
                    </span>
                    <span className="font-medium text-blue-500">
                      {CATEGORY_LABELS[a.category]}
                    </span>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        a.severity === 'HIGH'
                          ? 'text-red-500'
                          : a.severity === 'MEDIUM'
                            ? 'text-amber-500'
                            : 'text-slate-400'
                      }`}
                    >
                      {a.severity}
                    </span>
                    <span
                      className={`font-mono text-[11px] ${
                        a.direction === 'UP'
                          ? 'text-emerald-500'
                          : a.direction === 'DOWN'
                            ? 'text-red-500'
                            : 'text-slate-400'
                      }`}
                    >
                      {a.direction}
                    </span>
                  </div>

                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {a.explanation}
                  </p>

                  <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] tabular-nums text-slate-500">
                    <span>
                      {a.metricLabel}: <strong className="text-slate-800 dark:text-slate-200">{a.metricValue.toFixed(2)}</strong>
                    </span>
                    <span>Baseline: {a.baselineValue.toFixed(2)}</span>
                    <span>Z-Score: {a.zScore >= 0 ? '+' : ''}{a.zScore.toFixed(2)}σ</span>
                    <span>{a.dataSource === 'BINANCE_LIVE' ? 'Binance Live' : 'Simulated Feed'}</span>
                    <span>{formatDateTime(a.detectedAt)}</span>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectSymbolAndNavigate(a.symbol, 'charts')}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
                  >
                    <span>Open Chart</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectSymbolAndNavigate(a.symbol, 'predictions')}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
                  >
                    <Cpu className="h-3.5 w-3.5 text-blue-500" />
                    <span>Inspect Forecast</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectSymbolAndNavigate(a.symbol, 'terminal')}
                    className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    <span>Open Terminal</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
