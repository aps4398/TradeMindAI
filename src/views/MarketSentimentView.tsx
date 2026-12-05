import { useEffect, useState } from 'react';
import { ExternalLink, Newspaper, RefreshCw } from 'lucide-react';
import type { MarketSentimentSnapshot } from '../../shared/types.ts';
import { formatDateTime, formatPct } from '../utils/format.ts';

function sentimentColor(label: string): string {
  if (label === 'Very Bullish' || label === 'Bullish') return 'text-emerald-500';
  if (label === 'Very Bearish' || label === 'Bearish') return 'text-red-500';
  return 'text-slate-400';
}

export function MarketSentimentView() {
  const [snapshot, setSnapshot] = useState<MarketSentimentSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSentiment = async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/quant/sentiment${refresh ? '?refresh=1' : ''}`);
      const data = (await res.json()) as { snapshot?: MarketSentimentSnapshot; error?: string };
      if (!res.ok || !data.snapshot) throw new Error(data.error || 'Unable to load sentiment feed.');
      setSnapshot(data.snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sentiment feed error.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSentiment(false);
  }, []);

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
              <Newspaper className="h-4 w-4 text-blue-500" />
              <span>AI Market Sentiment &amp; Fear/Greed Intelligence</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Verified public Fear &amp; Greed Index, live crypto headlines with timestamps &amp; sources, and per-asset sentiment scores.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSentiment(true)}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Feeds</span>
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {error}
          </div>
        )}

        {snapshot && (
          <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded border border-slate-200 p-4 dark:border-[#1E2533]">
              <div className="text-[11px] text-slate-500">Composite Market Sentiment</div>
              <div className={`mt-1 font-mono text-2xl font-bold tabular-nums ${sentimentColor(snapshot.overallLabel)}`}>
                {snapshot.overallScore > 0 ? '+' : ''}
                {snapshot.overallScore} / 100
              </div>
              <div className="mt-1 text-xs font-semibold text-slate-700 dark:text-slate-200">
                {snapshot.overallLabel}
              </div>
              <div className="mt-2 text-[11px] text-slate-500">
                Updated {formatDateTime(snapshot.fetchedAt)}
              </div>
            </div>

            <div className="rounded border border-slate-200 p-4 dark:border-[#1E2533]">
              <div className="text-[11px] text-slate-500">
                Crypto Fear &amp; Greed Index ({snapshot.fearGreedStatus})
              </div>
              {snapshot.fearGreedCurrent ? (
                <>
                  <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                    {snapshot.fearGreedCurrent.value} / 100
                  </div>
                  <div className="mt-1 text-xs font-semibold text-amber-500">
                    {snapshot.fearGreedCurrent.classification}
                  </div>
                  <div className="mt-2 flex gap-1.5">
                    {snapshot.fearGreedHistory.slice(0, 7).map((pt, i) => (
                      <div key={i} className="flex-1 text-center font-mono text-[10px] text-slate-500">
                        <div className="font-semibold text-slate-700 dark:text-slate-300">{pt.value}</div>
                        <div>D-{i}</div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="mt-2 text-xs text-slate-500">
                  Alternative.me Fear &amp; Greed API unavailable.
                </div>
              )}
            </div>

            <div className="rounded border border-slate-200 p-4 dark:border-[#1E2533]">
              <div className="text-[11px] text-slate-500">Major Volatility &amp; Positioning Events</div>
              {snapshot.volatilityEvents.length === 0 ? (
                <div className="mt-2 text-xs text-slate-500">
                  No extreme 24h range expansion (&ge; 5.5%) across tracked pairs.
                </div>
              ) : (
                <ul className="mt-2 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                  {snapshot.volatilityEvents.slice(0, 3).map((ev, i) => (
                    <li key={i}>• {ev}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Asset Sentiment Breakdown */}
      {snapshot && (
        <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
            Per-Asset Sentiment Matrix (9 Pairs)
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-3">
            {snapshot.assetSentiments.map((a) => (
              <div
                key={a.symbol}
                className="flex items-center justify-between rounded border border-slate-200 p-3 dark:border-[#1E2533]"
              >
                <div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">{a.symbol}</div>
                  <div className="text-[11px] text-slate-500">
                    {a.headlineCount} news · 24h {formatPct(a.momentum24hPct)}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className={`text-sm font-bold ${sentimentColor(a.label)}`}>
                    {a.score > 0 ? '+' : ''}
                    {a.score}
                  </div>
                  <div className="text-[10px] text-slate-500">{a.label}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Live News Headlines */}
      {snapshot && (
        <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Verified Crypto News Feed ({snapshot.newsFeedStatus})
            </h3>
            <span className="text-[11px] text-slate-500">{snapshot.newsFeedNote}</span>
          </div>

          {snapshot.headlines.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {snapshot.newsFeedNote}
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1E2533]">
              {snapshot.headlines.map((h) => (
                <div key={h.id} className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <a
                      href={h.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-900 hover:text-blue-500 dark:text-slate-100"
                    >
                      <span>{h.title}</span>
                      <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                    </a>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span>{h.source}</span>
                      <span>·</span>
                      <span className="font-mono">{formatDateTime(h.publishedAt)}</span>
                      {h.relatedAssets.length > 0 && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-slate-400">
                            {h.relatedAssets.join(', ')}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono text-xs tabular-nums">
                    <span className={`font-semibold ${sentimentColor(h.sentimentLabel)}`}>
                      {h.sentimentLabel} ({h.sentimentScore > 0 ? '+' : ''}
                      {h.sentimentScore.toFixed(2)})
                    </span>
                    <div className="text-[10px] text-slate-500">Impact: {h.impactLevel}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
