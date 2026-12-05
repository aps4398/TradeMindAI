import type {
  AccountState,
  EquityPoint,
  Holding,
  OrderRecord,
  PositionSide,
  RealAccountSnapshot,
  TradingPair,
} from '../../shared/types.ts';
import { PositionManagementTable } from '../components/PositionManagementTable.tsx';
import { AssetAllocationDonut, EquityCurveChart } from '../components/TradingCharts.tsx';
import { formatDateTime, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface PortfolioViewProps {
  account: AccountState;
  holdings: Holding[];
  realSnapshot?: RealAccountSnapshot | null;
  orders: OrderRecord[];
  equityHistory: EquityPoint[];
  theme: 'dark' | 'light';
  onQuickCloseDemo?: (params: {
    symbol: TradingPair;
    side: PositionSide;
    quantity: number;
    isFull: boolean;
  }) => Promise<void>;
  onUpdateBrackets?: (
    symbol: TradingPair,
    stopLoss: number | null,
    takeProfit: number | null,
    side?: PositionSide
  ) => Promise<void>;
  onOpenInTerminal: (symbol: TradingPair) => void;
}

export function PortfolioView({
  account,
  holdings,
  realSnapshot = null,
  orders,
  equityHistory,
  theme,
  onQuickCloseDemo,
  onUpdateBrackets,
  onOpenInTerminal,
}: PortfolioViewProps) {
  return (
    <div className="space-y-6">
      {/* Portfolio Summary KPIs */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        {[
          { label: 'Total Account Equity', val: formatUsd(account.totalEquity), tone: 'neutral' },
          { label: 'Free Margin / Cash', val: formatUsd(account.availableCash), tone: 'neutral' },
          { label: 'Used Margin', val: formatUsd(account.usedMargin), tone: 'neutral' },
          { label: 'Long Exposure', val: formatUsd(account.longExposureUsd), tone: 'pos' },
          { label: 'Short Exposure', val: formatUsd(account.shortExposureUsd), tone: 'neg' },
          {
            label: 'Unrealized P&L',
            val: formatUsd(account.unrealizedPnl, true),
            tone: account.unrealizedPnl >= 0 ? 'pos' : 'neg',
          },
          {
            label: 'Realized P&L',
            val: formatUsd(account.realizedPnl, true),
            tone: account.realizedPnl >= 0 ? 'pos' : 'neg',
          },
          {
            label: 'Funding / Carry Paid',
            val: formatUsd(account.totalFundingPaid),
            tone: 'neutral',
          },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C]"
          >
            <div className="text-[11px] text-slate-500">{k.label}</div>
            <div
              className={`mt-1.5 font-mono text-sm font-semibold tabular-nums ${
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
            Account Equity = Free Cash + Used Margin + Net Unrealized Long/Short P&amp;L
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

      {/* Segregated Two-Way Position Management Table */}
      <PositionManagementTable
        demoHoldings={holdings}
        realPositions={realSnapshot?.positions || []}
        realProvider={realSnapshot?.provider || null}
        modeFilterDefault="ALL"
        onQuickCloseDemo={onQuickCloseDemo}
        onUpdateBrackets={onUpdateBrackets}
        onSelectSymbol={onOpenInTerminal}
      />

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
                  <th className="py-2 font-medium">Intent / Type</th>
                  <th className="py-2 font-medium">Status</th>
                  <th className="py-2 text-right font-medium">Qty</th>
                  <th className="py-2 text-right font-medium">Fill Price</th>
                  <th className="py-2 text-right font-medium">Fee</th>
                  <th className="py-2 pl-3 font-medium">Notes</th>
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
                      <span
                        className={`font-semibold ${
                          (o.positionSide || (o.side === 'BUY' ? 'LONG' : 'SHORT')) === 'LONG'
                            ? 'text-emerald-500'
                            : 'text-red-500'
                        }`}
                      >
                        {o.intent ? o.intent.replace(/_/g, ' ') : o.side}
                      </span>{' '}
                      <span className="font-mono text-[11px] text-slate-500">
                        {o.type}
                        {o.leverage && o.leverage > 1 ? ` · ${o.leverage}x` : ''}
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
