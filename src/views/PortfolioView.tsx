import type {
  AccountState,
  EquityPoint,
  Holding,
  OrderRecord,
  TradingPair,
} from '../../shared/types.ts';
import { AssetAllocationDonut, EquityCurveChart } from '../components/TradingCharts.tsx';
import { formatDateTime, formatPct, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface PortfolioViewProps {
  account: AccountState;
  holdings: Holding[];
  orders: OrderRecord[];
  equityHistory: EquityPoint[];
  theme: 'dark' | 'light';
  onOpenInTerminal: (symbol: TradingPair) => void;
}

export function PortfolioView({
  account,
  holdings,
  orders,
  equityHistory,
  theme,
  onOpenInTerminal,
}: PortfolioViewProps) {
  const investedAmount = holdings.reduce((acc, h) => acc + h.costBasis, 0);

  return (
    <div className="space-y-6">
      {/* Portfolio Summary KPIs */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {[
          { label: 'Total Account Value', val: formatUsd(account.totalEquity), tone: 'neutral' },
          { label: 'Available Cash', val: formatUsd(account.availableCash), tone: 'neutral' },
          { label: 'Invested Cost Basis', val: formatUsd(investedAmount), tone: 'neutral' },
          { label: 'Holdings Market Value', val: formatUsd(account.holdingsValue), tone: 'neutral' },
          {
            label: 'Unrealized P&L',
            val: formatUsd(account.unrealizedPnl, true),
            tone: account.unrealizedPnl >= 0 ? 'pos' : 'neg',
          },
          {
            label: 'Realized P&L (Avg Cost)',
            val: formatUsd(account.realizedPnl, true),
            tone: account.realizedPnl >= 0 ? 'pos' : 'neg',
          },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C]"
          >
            <div className="text-xs text-slate-500">{k.label}</div>
            <div
              className={`mt-1.5 font-mono text-base font-semibold tabular-nums ${
                k.tone === 'pos'
                  ? 'text-emerald-500'
                  : k.tone === 'neg'
                    ? 'text-red-500'
                    : 'text-slate-900 dark:text-white'
              }`}
            >
              {k.val}
            </div>
          </div>
        ))}
      </section>

      {/* Performance Chart + Allocation */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-2">
          <h2 className="mb-1 font-display text-sm font-semibold text-slate-900 dark:text-white">
            Portfolio Performance
          </h2>
          <p className="mb-4 text-xs text-slate-500">
            Account Equity = Available Cash + Current Market Value of Holdings
          </p>
          <EquityCurveChart
            points={equityHistory.map((p) => ({ time: p.timestamp, equity: p.equity }))}
            theme={theme}
            baseline={account.initialCapital}
            height={230}
          />
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <h2 className="mb-4 font-display text-sm font-semibold text-slate-900 dark:text-white">
            Asset Allocation
          </h2>
          <AssetAllocationDonut
            availableCash={account.availableCash}
            holdings={holdings}
            totalEquity={account.totalEquity}
          />
        </div>
      </section>

      {/* Asset Holdings Table */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <h2 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
          Asset Holdings ({holdings.length})
        </h2>
        {holdings.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            100% in virtual USD cash ({formatUsd(account.availableCash)}). No open crypto holdings.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                  <th className="py-2 font-medium">Asset</th>
                  <th className="py-2 text-right font-medium">Quantity</th>
                  <th className="py-2 text-right font-medium">Avg Purchase Price</th>
                  <th className="py-2 text-right font-medium">Current Price</th>
                  <th className="py-2 text-right font-medium">Cost Basis</th>
                  <th className="py-2 text-right font-medium">Market Value</th>
                  <th className="py-2 text-right font-medium">Unrealized P&amp;L</th>
                  <th className="py-2 text-right font-medium">Allocation</th>
                  <th className="py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                {holdings.map((h) => (
                  <tr key={h.symbol} className="hover:bg-slate-50 dark:hover:bg-[#161B26]">
                    <td className="py-2.5 font-semibold text-slate-900 dark:text-white">
                      {h.symbol}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {formatQty(h.quantity)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {formatPrice(h.avgEntryPrice)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {formatPrice(h.currentPrice)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-slate-500">
                      {formatUsd(h.costBasis)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums font-semibold">
                      {formatUsd(h.marketValue)}
                    </td>
                    <td
                      className={`py-2.5 text-right font-mono tabular-nums ${
                        h.unrealizedPnl >= 0 ? 'text-emerald-500' : 'text-red-500'
                      }`}
                    >
                      {formatUsd(h.unrealizedPnl, true)} ({formatPct(h.unrealizedPnlPct)})
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {h.allocationPct.toFixed(1)}%
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenInTerminal(h.symbol)}
                        className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                      >
                        Manage
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Order & Transaction History */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <h2 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
          Order &amp; Execution Audit Log ({orders.length})
        </h2>
        {orders.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No orders submitted yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                  <th className="py-2 font-medium">Time</th>
                  <th className="py-2 font-medium">Pair</th>
                  <th className="py-2 font-medium">Type / Side</th>
                  <th className="py-2 font-medium">Status</th>
                  <th className="py-2 text-right font-medium">Qty</th>
                  <th className="py-2 text-right font-medium">Fill Price</th>
                  <th className="py-2 text-right font-medium">Fee</th>
                  <th className="py-2 font-medium pl-3">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                {orders.slice(0, 40).map((o) => (
                  <tr key={o.id}>
                    <td className="py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {formatDateTime(o.createdAt)}
                    </td>
                    <td className="py-2 font-semibold">{o.symbol}</td>
                    <td className="py-2">
                      {o.type}{' '}
                      <span className={o.side === 'BUY' ? 'text-emerald-500' : 'text-red-500'}>
                        {o.side}
                      </span>
                    </td>
                    <td
                      className={`py-2 font-medium ${
                        o.status === 'FILLED'
                          ? 'text-emerald-500'
                          : o.status === 'REJECTED'
                            ? 'text-red-500'
                            : o.status === 'PENDING'
                              ? 'text-amber-500'
                              : 'text-slate-500'
                      }`}
                    >
                      {o.status}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {formatQty(o.quantity)}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {o.filledPrice ? formatPrice(o.filledPrice) : o.limitPrice ? formatPrice(o.limitPrice) : '—'}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums text-slate-500">
                      {formatUsd(o.fee)}
                    </td>
                    <td className="py-2 pl-3 text-slate-500">
                      {o.rejectionReason || `${o.strategyName} · ${o.reason}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
