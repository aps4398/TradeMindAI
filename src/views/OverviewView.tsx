import { useState } from 'react';
import { ArrowUpRight, BrainCircuit, RefreshCw, ShieldAlert } from 'lucide-react';
import type {
  AccountState,
  DataSource,
  EquityPoint,
  Holding,
  RiskSettings,
  TickerSnapshot,
  TradeJournalEntry,
  TradingOpportunity,
  TradingPair,
} from '../../shared/types.ts';
import type { NavSection } from '../components/Sidebar.tsx';
import { AssetAllocationDonut, EquityCurveChart } from '../components/TradingCharts.tsx';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime, formatPct, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface OverviewViewProps {
  account: AccountState;
  holdings: Holding[];
  tickers: TickerSnapshot[];
  dataSource: DataSource;
  equityHistory: EquityPoint[];
  journal: TradeJournalEntry[];
  opportunities: TradingOpportunity[];
  riskSettings: RiskSettings;
  onNavigate: (section: NavSection) => void;
  onOpenPairInTerminal: (symbol: TradingPair) => void;
}

export function OverviewView({
  account,
  holdings,
  tickers,
  dataSource,
  equityHistory,
  journal,
  opportunities,
  riskSettings,
  onNavigate,
  onOpenPairInTerminal,
}: OverviewViewProps) {
  const [aiBrief, setAiBrief] = useState<string | null>(null);
  const [aiBriefTime, setAiBriefTime] = useState<string | null>(null);
  const [aiBriefLoading, setAiBriefLoading] = useState(false);
  const [aiBriefError, setAiBriefError] = useState<string | null>(null);

  const handleGenerateBrief = async () => {
    setAiBriefLoading(true);
    setAiBriefError(null);
    try {
      const res = await authedFetch('/api/ai/market-summary', {
        method: 'POST',
        body: JSON.stringify({
          portfolioContext: {
            account,
            holdings,
            recentTrades: journal.slice(0, 10),
          },
        }),
      });
      const data = (await res.json()) as { summary?: string; generatedAt?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to generate AI brief.');
      setAiBrief(data.summary || '');
      setAiBriefTime(data.generatedAt || new Date().toISOString());
    } catch (err) {
      setAiBriefError(err instanceof Error ? err.message : 'Unable to reach AI Analyst.');
    } finally {
      setAiBriefLoading(false);
    }
  };

  const exposurePct =
    account.totalEquity > 0 ? (account.holdingsValue / account.totalEquity) * 100 : 0;

  const kpis = [
    { label: 'Virtual Account Balance', value: formatUsd(account.initialCapital), tone: 'neutral' },
    { label: 'Available Cash', value: formatUsd(account.availableCash), tone: 'neutral' },
    { label: 'Total Portfolio Value', value: formatUsd(account.totalEquity), tone: 'neutral' },
    {
      label: 'Unrealized P&L',
      value: formatUsd(account.unrealizedPnl, true),
      tone: account.unrealizedPnl >= 0 ? 'pos' : 'neg',
    },
    {
      label: 'Realized P&L',
      value: formatUsd(account.realizedPnl, true),
      tone: account.realizedPnl >= 0 ? 'pos' : 'neg',
    },
    {
      label: "Today's P&L",
      value: `${formatUsd(account.todaysPnl, true)} (${formatPct(account.dailyPnlPct)})`,
      tone: account.todaysPnl >= 0 ? 'pos' : 'neg',
    },
    {
      label: 'Total Return',
      value: formatPct(account.totalReturnPct),
      tone: account.totalReturnPct >= 0 ? 'pos' : 'neg',
    },
    {
      label: 'Win Rate',
      value: `${account.winRatePct.toFixed(1)}%`,
      tone: 'neutral',
    },
    {
      label: 'Active Positions',
      value: `${account.activePositionsCount} / ${riskSettings.maxSimultaneousPositions}`,
      tone: 'neutral',
    },
    {
      label: 'Maximum Drawdown',
      value: `-${account.maxDrawdownPct.toFixed(2)}%`,
      tone: account.maxDrawdownPct > 0 ? 'neg' : 'neutral',
    },
  ];

  return (
    <div className="space-y-6">
      {account.tradingHalted && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-400">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              <strong className="font-semibold">Risk Trading Halt Active:</strong>{' '}
              {account.haltReason}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('risk')}
            className="rounded border border-red-400/50 px-3 py-1 font-medium hover:bg-red-500/20"
          >
            Review Risk Engine
          </button>
        </div>
      )}

      {/* 10 Core Metrics Grid */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C]"
          >
            <div className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</div>
            <div
              className={`mt-1.5 font-mono text-base font-semibold tabular-nums sm:text-lg ${
                kpi.tone === 'pos'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : kpi.tone === 'neg'
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-slate-900 dark:text-white'
              }`}
            >
              {kpi.value}
            </div>
          </div>
        ))}
      </section>

      {/* Equity Curve & Asset Allocation */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-2">
          <div className="mb-4 flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Portfolio Equity Curve
              </h2>
              <p className="text-xs text-slate-500">
                Simulated USD valuation over time · Baseline {formatUsd(account.initialCapital)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('portfolio')}
              className="text-xs font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400 whitespace-nowrap"
            >
              Full Ledger
            </button>
          </div>
          <EquityCurveChart
            points={equityHistory.map((p) => ({ time: p.timestamp, equity: p.equity }))}
            theme={riskSettings.theme}
            baseline={account.initialCapital}
            height={250}
          />
        </div>

        <div className="flex flex-col justify-between rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Asset Allocation
            </h2>
            <p className="mb-4 text-xs text-slate-500">
              Cash vs. active digital asset exposure
            </p>
            <AssetAllocationDonut
              availableCash={account.availableCash}
              holdings={holdings}
              totalEquity={account.totalEquity}
            />
          </div>

          <div className="mt-6 border-t border-slate-200 pt-4 dark:border-[#1E2533]">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">
                Margin &amp; Two-Way Exposure
              </span>
              <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                {exposurePct.toFixed(1)}% Gross
              </span>
            </div>
            <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-slate-500">
              <span>Used Margin: {formatUsd(account.usedMargin)}</span>
              <span>
                L {formatUsd(account.longExposureUsd)} / S {formatUsd(account.shortExposureUsd)}
              </span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-[#1A202C]">
              <div
                className={`h-full transition-all ${
                  exposurePct > 80
                    ? 'bg-amber-500'
                    : exposurePct > 0
                      ? 'bg-blue-600'
                      : 'bg-slate-400'
                }`}
                style={{ width: `${Math.min(100, exposurePct)}%` }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
              <span>
                Drawdown: -{account.currentDrawdownPct.toFixed(2)}% / -{riskSettings.maxDrawdownPct}% limit
              </span>
              <button
                type="button"
                onClick={() => onNavigate('risk')}
                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                Risk Guard
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* AI Market Summary + Top Trading Opportunities */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <BrainCircuit className="h-4 w-4 text-blue-500" />
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Gemini AI Market Summary
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleGenerateBrief()}
                disabled={aiBriefLoading}
                className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${aiBriefLoading ? 'animate-spin' : ''}`} />
                <span>{aiBriefLoading ? 'Analyzing...' : aiBrief ? 'Refresh Brief' : 'Generate Live Brief'}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('analyst')}
                className="rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                Open Analyst
              </button>
            </div>
          </div>

          <div className="mt-4 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {aiBriefError ? (
              <div className="rounded border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
                {aiBriefError}
              </div>
            ) : aiBrief ? (
              <div className="space-y-2">
                <p>{aiBrief}</p>
                {aiBriefTime && (
                  <p className="text-[11px] text-slate-500">
                    Grounded in {dataSource === 'BINANCE_LIVE' ? 'Binance live' : 'simulated'} telemetry · Updated {formatDateTime(aiBriefTime)}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Generate a real-time Gemini brief grounded in live exchange prices, technical indicators, and your current $100,000 paper portfolio state.
              </p>
            )}
          </div>
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Top Trading Opportunities
              </h2>
              <p className="text-xs text-slate-500">
                Multi-pair 1h EMA, RSI, and MACD alignment scan
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('markets')}
              className="text-xs font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400"
            >
              View All Pairs
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-[#1E2533]">
            {opportunities.slice(0, 5).map((opp) => (
              <div
                key={opp.symbol}
                className="flex items-center justify-between gap-3 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {opp.symbol}
                    </span>
                    <span
                      className={`font-medium ${
                        opp.bias === 'BULLISH'
                          ? 'text-emerald-500'
                          : opp.bias === 'BEARISH'
                            ? 'text-red-500'
                            : 'text-slate-400'
                      }`}
                    >
                      {opp.bias}
                    </span>
                    <span className="text-slate-500">· {opp.confidenceLabel}</span>
                  </div>
                  <p className="truncate text-slate-500 dark:text-slate-400">{opp.setup}</p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right font-mono tabular-nums">
                    <div className="text-slate-900 dark:text-white">{formatPrice(opp.price)}</div>
                    <div className={opp.change24hPct >= 0 ? 'text-emerald-500' : 'text-red-500'}>
                      {formatPct(opp.change24hPct)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenPairInTerminal(opp.symbol)}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
                  >
                    <span>Trade</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Market Overview + Recent Trades */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Market Overview
            </h2>
            <span className="text-xs text-slate-500">
              Source: {dataSource === 'BINANCE_LIVE' ? 'Binance Public Feed' : 'Simulated Fallback'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                  <th className="py-2 font-medium">Pair</th>
                  <th className="py-2 text-right font-medium">Last Price</th>
                  <th className="py-2 text-right font-medium">24h Change</th>
                  <th className="py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                {tickers.map((t) => (
                  <tr
                    key={t.symbol}
                    className="hover:bg-slate-50 dark:hover:bg-[#161B26]"
                  >
                    <td className="py-2.5 font-medium text-slate-900 dark:text-white">
                      {t.symbol} <span className="text-slate-500">· {t.name}</span>
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatPrice(t.price)}
                    </td>
                    <td
                      className={`py-2.5 text-right font-mono tabular-nums ${
                        t.change24hPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                      }`}
                    >
                      {formatPct(t.change24hPct)}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenPairInTerminal(t.symbol)}
                        className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        Terminal
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Recent Trades
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('journal')}
              className="text-xs font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400"
            >
              Trade Journal
            </button>
          </div>
          {journal.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <p className="text-xs text-slate-500">
                No simulated trades executed yet. Place your first paper order in the Trading Terminal.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('terminal')}
                className="mt-3 rounded bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Open Trading Terminal
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                    <th className="py-2 font-medium">Asset</th>
                    <th className="py-2 font-medium">Status</th>
                    <th className="py-2 text-right font-medium">Qty</th>
                    <th className="py-2 text-right font-medium">Entry</th>
                    <th className="py-2 text-right font-medium">P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                  {journal.slice(0, 8).map((j) => {
                    const dir = j.positionSide || (j.side === 'SELL' ? 'SHORT' : 'LONG');
                    return (
                      <tr key={j.id} className="hover:bg-slate-50 dark:hover:bg-[#161B26]">
                        <td className="py-2.5 font-medium text-slate-900 dark:text-white">
                          <span>{j.symbol}</span>{' '}
                          <span
                            className={`rounded px-1 py-0.5 font-mono text-[10px] font-bold ${
                              dir === 'LONG'
                                ? 'bg-emerald-500/15 text-emerald-500'
                                : 'bg-red-500/15 text-red-500'
                            }`}
                          >
                            {dir}
                          </span>
                        </td>
                        <td className="py-2.5 text-slate-500">
                          {j.status} · {j.strategy}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          {formatQty(j.quantity)}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          {formatPrice(j.entryPrice)}
                        </td>
                        <td
                          className={`py-2.5 text-right font-mono tabular-nums ${
                            j.status === 'OPEN'
                              ? 'text-slate-400'
                              : j.realizedPnl >= 0
                                ? 'text-emerald-500'
                                : 'text-red-500'
                          }`}
                        >
                          {j.status === 'OPEN' ? 'Open' : formatUsd(j.realizedPnl, true)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
