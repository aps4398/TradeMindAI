import { useMemo, useState } from 'react';
import { Pencil, ShieldAlert } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  type BrokerProviderId,
  type Holding,
  type PositionSide,
  type RealPositionRecord,
  type TradingPair,
} from '../../shared/types.ts';
import { formatDateTime, formatPct, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

type BucketFilter = 'ALL' | 'DEMO_LONG' | 'DEMO_SHORT' | 'REAL_LONG' | 'REAL_SHORT';

interface PositionManagementTableProps {
  demoHoldings: Holding[];
  realPositions?: RealPositionRecord[];
  realProvider?: BrokerProviderId | null;
  modeFilterDefault?: 'ALL' | 'DEMO' | 'REAL';
  showModeTabs?: boolean;
  onQuickCloseDemo?: (params: {
    symbol: TradingPair;
    side: PositionSide;
    quantity: number;
    isFull: boolean;
  }) => Promise<void> | void;
  onQuickCloseReal?: (params: {
    symbol: TradingPair;
    side: PositionSide;
    quantity: number;
    isFull: boolean;
  }) => Promise<void> | void;
  onUpdateBrackets?: (
    symbol: TradingPair,
    stopLoss: number | null,
    takeProfit: number | null,
    side?: PositionSide
  ) => Promise<void>;
  onSelectSymbol?: (symbol: TradingPair) => void;
}

interface UnifiedRow {
  rowKey: string;
  bucket: 'DEMO_LONG' | 'DEMO_SHORT' | 'REAL_LONG' | 'REAL_SHORT';
  accountMode: 'DEMO' | 'REAL';
  providerLabel: string;
  symbol: string;
  tradingPair: TradingPair | null;
  side: PositionSide;
  leverage: number;
  quantity: number;
  avgEntryPrice: number;
  currentPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  realizedPnl: number;
  accumulatedFunding: number;
  stopLoss: number | null;
  takeProfit: number | null;
  marginUsed: number | null;
  liquidationPrice: number | null;
  openedAt: string | null;
  status: 'OPEN' | 'LIQUIDATED';
}

function normalizePair(raw: string): TradingPair | null {
  const upper = raw.toUpperCase();
  const exact = SUPPORTED_PAIRS.find((p) => p === upper);
  if (exact) return exact;
  const compact = upper.replace(/[-_/]/g, '');
  return SUPPORTED_PAIRS.find((p) => p.replace('/', '') === compact || p.replace('/USDT', 'USD') === compact) || null;
}

export function PositionManagementTable({
  demoHoldings,
  realPositions = [],
  realProvider = null,
  modeFilterDefault = 'ALL',
  showModeTabs = true,
  onQuickCloseDemo,
  onQuickCloseReal,
  onUpdateBrackets,
  onSelectSymbol,
}: PositionManagementTableProps) {
  const initialBucket: BucketFilter =
    modeFilterDefault === 'DEMO'
      ? 'DEMO_LONG'
      : modeFilterDefault === 'REAL'
        ? 'REAL_LONG'
        : 'ALL';
  const [bucketFilter, setBucketFilter] = useState<BucketFilter>(
    modeFilterDefault === 'ALL' ? 'ALL' : initialBucket
  );
  const [customOpenKey, setCustomOpenKey] = useState<string | null>(null);
  const [customQtyInput, setCustomQtyInput] = useState('');
  const [editingBracketKey, setEditingBracketKey] = useState<string | null>(null);
  const [editSl, setEditSl] = useState('');
  const [editTp, setEditTp] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const rows = useMemo<UnifiedRow[]>(() => {
    const demoRows: UnifiedRow[] = demoHoldings.map((h) => ({
      rowKey: `DEMO:${h.symbol}:${h.side}`,
      bucket: h.side === 'SHORT' ? 'DEMO_SHORT' : 'DEMO_LONG',
      accountMode: 'DEMO',
      providerLabel: 'Virtual $100K',
      symbol: h.symbol,
      tradingPair: h.symbol,
      side: h.side,
      leverage: h.leverage || 1,
      quantity: h.quantity,
      avgEntryPrice: h.avgEntryPrice,
      currentPrice: h.currentPrice,
      marketValue: h.marketValue,
      unrealizedPnl: h.unrealizedPnl,
      unrealizedPnlPct: h.unrealizedPnlPct,
      realizedPnl: h.realizedPnl || 0,
      accumulatedFunding: h.accumulatedFunding || 0,
      stopLoss: h.stopLoss,
      takeProfit: h.takeProfit,
      marginUsed: h.marginUsed ?? h.costBasis,
      liquidationPrice: h.liquidationPrice ?? null,
      openedAt: h.openedAt || h.updatedAt,
      status: h.status || 'OPEN',
    }));

    const realRows: UnifiedRow[] = realPositions.map((p) => ({
      rowKey: `REAL:${p.symbol}:${p.side}`,
      bucket: p.side === 'SHORT' ? 'REAL_SHORT' : 'REAL_LONG',
      accountMode: 'REAL',
      providerLabel: realProvider || 'Broker',
      symbol: p.symbol,
      tradingPair: normalizePair(p.symbol),
      side: p.side,
      leverage: 1,
      quantity: p.quantity,
      avgEntryPrice: p.avgEntryPrice,
      currentPrice: p.currentPrice,
      marketValue: p.marketValue,
      unrealizedPnl: p.unrealizedPnl,
      unrealizedPnlPct: p.unrealizedPnlPct,
      realizedPnl: 0,
      accumulatedFunding: 0,
      stopLoss: null,
      takeProfit: null,
      marginUsed: p.marginUsed,
      liquidationPrice: p.liquidationPrice,
      openedAt: null,
      status: p.status,
    }));

    if (modeFilterDefault === 'DEMO') return demoRows;
    if (modeFilterDefault === 'REAL') return realRows;
    return [...demoRows, ...realRows];
  }, [demoHoldings, realPositions, realProvider, modeFilterDefault]);

  const counts = useMemo(() => {
    return {
      ALL: rows.length,
      DEMO_LONG: rows.filter((r) => r.bucket === 'DEMO_LONG').length,
      DEMO_SHORT: rows.filter((r) => r.bucket === 'DEMO_SHORT').length,
      REAL_LONG: rows.filter((r) => r.bucket === 'REAL_LONG').length,
      REAL_SHORT: rows.filter((r) => r.bucket === 'REAL_SHORT').length,
    };
  }, [rows]);

  const visibleRows = useMemo(() => {
    if (bucketFilter === 'ALL') return rows;
    return rows.filter((r) => r.bucket === bucketFilter);
  }, [rows, bucketFilter]);

  const dispatchClose = async (row: UnifiedRow, qty: number, isFull: boolean) => {
    if (!row.tradingPair || qty <= 0) return;
    setBusyKey(row.rowKey);
    try {
      const clampedQty = Math.min(row.quantity, Math.round(qty * 100000000) / 100000000);
      if (row.accountMode === 'DEMO' && onQuickCloseDemo) {
        await onQuickCloseDemo({
          symbol: row.tradingPair,
          side: row.side,
          quantity: isFull ? row.quantity : clampedQty,
          isFull,
        });
      } else if (row.accountMode === 'REAL' && onQuickCloseReal) {
        await onQuickCloseReal({
          symbol: row.tradingPair,
          side: row.side,
          quantity: isFull ? row.quantity : clampedQty,
          isFull,
        });
      }
      setCustomOpenKey(null);
      setCustomQtyInput('');
    } finally {
      setBusyKey(null);
    }
  };

  const tabs: Array<{ id: BucketFilter; label: string; count: number }> = [
    { id: 'ALL', label: 'All Active', count: counts.ALL },
    ...(modeFilterDefault !== 'REAL'
      ? [
          { id: 'DEMO_LONG' as const, label: 'Demo Long', count: counts.DEMO_LONG },
          { id: 'DEMO_SHORT' as const, label: 'Demo Short', count: counts.DEMO_SHORT },
        ]
      : []),
    ...(modeFilterDefault !== 'DEMO'
      ? [
          { id: 'REAL_LONG' as const, label: 'Real Long', count: counts.REAL_LONG },
          { id: 'REAL_SHORT' as const, label: 'Real Short', count: counts.REAL_SHORT },
        ]
      : []),
  ];

  return (
    <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Two-Way Position Management ({rows.length})
          </h3>
          <p className="text-[11px] text-slate-500">
            Segregated Demo Long, Demo Short, Real Long &amp; Real Short exposure with instant partial/full close controls.
          </p>
        </div>

        {showModeTabs && (
          <div className="flex flex-wrap items-center gap-1 rounded bg-slate-100 p-1 text-xs dark:bg-[#161B26]">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setBucketFilter(tab.id)}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  bucketFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>
        )}
      </div>

      {visibleRows.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500">
          No open positions in the selected bucket.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-[#1E2533]">
                <th className="py-2 pr-3 font-medium">Account / Asset</th>
                <th className="py-2 px-2 font-medium">Dir / Lev</th>
                <th className="py-2 px-2 text-right font-medium">Qty</th>
                <th className="py-2 px-2 text-right font-medium">Avg Entry</th>
                <th className="py-2 px-2 text-right font-medium">Mark Price</th>
                <th className="py-2 px-2 text-right font-medium">Position Value</th>
                <th className="py-2 px-2 text-right font-medium">Unrealized P&amp;L</th>
                <th className="py-2 px-2 text-right font-medium">Realized / Carry</th>
                <th className="py-2 px-2 text-right font-medium">Margin Used</th>
                <th className="py-2 px-2 text-right font-medium">Est. Liq Price</th>
                <th className="py-2 px-2 text-right font-medium">SL / TP</th>
                <th className="py-2 px-2 font-medium">Opened / Status</th>
                <th className="py-2 pl-2 text-right font-medium">Quick Close</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
              {visibleRows.map((r) => {
                const nearLiq =
                  r.liquidationPrice !== null &&
                  r.currentPrice > 0 &&
                  Math.abs(r.currentPrice - r.liquidationPrice) / r.currentPrice < 0.05;
                const canClose =
                  r.status === 'OPEN' &&
                  r.tradingPair !== null &&
                  ((r.accountMode === 'DEMO' && Boolean(onQuickCloseDemo)) ||
                    (r.accountMode === 'REAL' && Boolean(onQuickCloseReal)));

                return (
                  <tr key={r.rowKey} className="hover:bg-slate-50 dark:hover:bg-[#161B26]">
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                            r.accountMode === 'REAL'
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : 'bg-amber-500/15 text-amber-500'
                          }`}
                        >
                          {r.accountMode}
                        </span>
                        {r.tradingPair && onSelectSymbol ? (
                          <button
                            type="button"
                            onClick={() => onSelectSymbol(r.tradingPair!)}
                            className="font-semibold text-slate-900 hover:text-blue-500 dark:text-white"
                          >
                            {r.symbol}
                          </button>
                        ) : (
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {r.symbol}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500">{r.providerLabel}</div>
                    </td>

                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          r.side === 'LONG'
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : 'bg-red-500/15 text-red-500'
                        }`}
                      >
                        {r.side}
                      </span>{' '}
                      <span className="font-mono text-[11px] text-slate-500">{r.leverage}x</span>
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      {formatQty(r.quantity)}
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      {formatPrice(r.avgEntryPrice)}
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                      {formatPrice(r.currentPrice)}
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono tabular-nums font-medium">
                      {formatUsd(r.marketValue)}
                    </td>

                    <td
                      className={`py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
                        r.unrealizedPnl >= 0 ? 'text-emerald-500' : 'text-red-500'
                      }`}
                    >
                      <div className="font-semibold">{formatUsd(r.unrealizedPnl, true)}</div>
                      <div className="text-[10px]">{formatPct(r.unrealizedPnlPct)}</div>
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                      <div
                        className={
                          r.realizedPnl > 0
                            ? 'text-emerald-500'
                            : r.realizedPnl < 0
                              ? 'text-red-500'
                              : 'text-slate-500'
                        }
                      >
                        {formatUsd(r.realizedPnl, true)}
                      </div>
                      {r.accumulatedFunding > 0 && (
                        <div className="text-[10px] text-amber-500">
                          Carry -{formatUsd(r.accumulatedFunding)}
                        </div>
                      )}
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {r.marginUsed !== null ? formatUsd(r.marginUsed) : 'Spot'}
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                      {r.liquidationPrice !== null ? (
                        <span
                          className={`inline-flex items-center gap-1 ${
                            nearLiq ? 'font-bold text-red-500' : 'text-amber-500'
                          }`}
                        >
                          {nearLiq && <ShieldAlert className="h-3 w-3" />}
                          {formatPrice(r.liquidationPrice)}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-400">None (1x)</span>
                      )}
                    </td>

                    <td className="py-2.5 px-2 text-right font-mono text-[11px] whitespace-nowrap">
                      {r.accountMode === 'DEMO' && onUpdateBrackets && r.tradingPair ? (
                        editingBracketKey === r.rowKey ? (
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="number"
                              step="any"
                              value={editSl}
                              onChange={(e) => setEditSl(e.target.value)}
                              placeholder="SL"
                              className="w-16 rounded border border-slate-300 px-1 py-0.5 dark:border-[#1E2533] dark:bg-[#161B26]"
                            />
                            <input
                              type="number"
                              step="any"
                              value={editTp}
                              onChange={(e) => setEditTp(e.target.value)}
                              placeholder="TP"
                              className="w-16 rounded border border-slate-300 px-1 py-0.5 dark:border-[#1E2533] dark:bg-[#161B26]"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                await onUpdateBrackets(
                                  r.tradingPair!,
                                  editSl ? Number(editSl) : null,
                                  editTp ? Number(editTp) : null,
                                  r.side
                                );
                                setEditingBracketKey(null);
                              }}
                              className="font-semibold text-blue-500"
                            >
                              Save
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingBracketKey(r.rowKey);
                              setEditSl(r.stopLoss ? String(r.stopLoss) : '');
                              setEditTp(r.takeProfit ? String(r.takeProfit) : '');
                            }}
                            className="inline-flex items-center gap-1 text-slate-500 hover:text-blue-500"
                          >
                            <span>
                              {r.stopLoss ? formatPrice(r.stopLoss) : '—'} /{' '}
                              {r.takeProfit ? formatPrice(r.takeProfit) : '—'}
                            </span>
                            <Pencil className="h-2.5 w-2.5" />
                          </button>
                        )
                      ) : (
                        <span className="text-slate-400">— / —</span>
                      )}
                    </td>

                    <td className="py-2.5 px-2 whitespace-nowrap text-[11px]">
                      <div className="font-mono text-slate-500">
                        {r.openedAt ? formatDateTime(r.openedAt) : 'Exchange Live'}
                      </div>
                      <div
                        className={`font-mono font-semibold ${
                          r.status === 'OPEN' ? 'text-emerald-500' : 'text-red-500'
                        }`}
                      >
                        {r.status}
                      </div>
                    </td>

                    <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                      {!canClose ? (
                        <span className="text-[11px] text-slate-400">Managed externally</span>
                      ) : customOpenKey === r.rowKey ? (
                        <div className="flex items-center justify-end gap-1">
                          <input
                            type="number"
                            step="any"
                            min={0}
                            max={r.quantity}
                            value={customQtyInput}
                            onChange={(e) => setCustomQtyInput(e.target.value)}
                            placeholder={String(r.quantity)}
                            className="w-20 rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[11px] dark:border-[#1E2533] dark:bg-[#161B26]"
                          />
                          <button
                            type="button"
                            disabled={busyKey === r.rowKey || !(Number(customQtyInput) > 0)}
                            onClick={() => {
                              const q = Number(customQtyInput);
                              if (q > 0) {
                                void dispatchClose(r, q, q >= r.quantity - 1e-8);
                              }
                            }}
                            className="rounded bg-blue-600 px-2 py-0.5 text-[11px] font-semibold text-white disabled:opacity-40"
                          >
                            Go
                          </button>
                          <button
                            type="button"
                            onClick={() => setCustomOpenKey(null)}
                            className="text-[11px] text-slate-500"
                          >
                            ×
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          {[25, 50, 75].map((pct) => (
                            <button
                              key={pct}
                              type="button"
                              disabled={busyKey === r.rowKey}
                              onClick={() => void dispatchClose(r, r.quantity * (pct / 100), false)}
                              className="rounded border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]"
                            >
                              {pct}%
                            </button>
                          ))}
                          <button
                            type="button"
                            disabled={busyKey === r.rowKey}
                            onClick={() => void dispatchClose(r, r.quantity, true)}
                            className="rounded border border-red-500/40 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-red-500 hover:bg-red-500/10 disabled:opacity-40"
                          >
                            100%
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCustomOpenKey(r.rowKey);
                              setCustomQtyInput(String(Number((r.quantity * 0.5).toFixed(6))));
                            }}
                            className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-500 hover:text-slate-900 dark:border-[#1E2533] dark:hover:text-white"
                          >
                            Custom
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
