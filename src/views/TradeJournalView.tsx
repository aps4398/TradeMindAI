import { useMemo, useState } from 'react';
import { ArrowUpDown, Download, Search } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  type AccountMode,
  type AuditLogEntry,
  type TradeJournalEntry,
} from '../../shared/types.ts';
import {
  exportJournalToCsv,
  formatDateTime,
  formatPrice,
  formatQty,
  formatUsd,
} from '../utils/format.ts';

interface TradeJournalViewProps {
  journal: TradeJournalEntry[];
  auditLogs?: AuditLogEntry[];
}

type SortField = 'entryDate' | 'realizedPnl' | 'symbol' | 'fees';

export function TradeJournalView({ journal, auditLogs = [] }: TradeJournalViewProps) {
  const [activeTab, setActiveTab] = useState<'JOURNAL' | 'AUDIT'>('JOURNAL');
  const [auditModeFilter, setAuditModeFilter] = useState<'ALL' | AccountMode>('ALL');
  const [search, setSearch] = useState('');
  const [symbolFilter, setSymbolFilter] = useState<string>('ALL');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'LONG' | 'SHORT'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'CLOSED' | 'WIN' | 'LOSS'>('ALL');
  const [sortField, setSortField] = useState<SortField>('entryDate');
  const [sortAsc, setSortAsc] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return journal
      .filter((entry) => {
        const dir = entry.positionSide || (entry.side === 'SELL' ? 'SHORT' : 'LONG');
        if (symbolFilter !== 'ALL' && entry.symbol !== symbolFilter) return false;
        if (directionFilter !== 'ALL' && dir !== directionFilter) return false;
        if (statusFilter === 'OPEN' && entry.status !== 'OPEN') return false;
        if (statusFilter === 'CLOSED' && entry.status !== 'CLOSED') return false;
        if (statusFilter === 'WIN' && (entry.status !== 'CLOSED' || entry.realizedPnl <= 0)) return false;
        if (statusFilter === 'LOSS' && (entry.status !== 'CLOSED' || entry.realizedPnl >= 0)) return false;
        if (q) {
          const hay = `${entry.id} ${entry.symbol} ${dir} ${entry.strategy} ${entry.entryReason} ${entry.exitReason || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === 'entryDate') {
          cmp = a.entryDate.localeCompare(b.entryDate);
        } else if (sortField === 'realizedPnl') {
          cmp = a.realizedPnl - b.realizedPnl;
        } else if (sortField === 'fees') {
          cmp = a.fees - b.fees;
        } else {
          cmp = a.symbol.localeCompare(b.symbol);
        }
        return sortAsc ? cmp : -cmp;
      });
  }, [journal, search, symbolFilter, directionFilter, statusFilter, sortField, sortAsc]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortAsc((v) => !v);
    else {
      setSortField(field);
      setSortAsc(false);
    }
  };

  const filteredAudits = useMemo(
    () => auditLogs.filter((a) => auditModeFilter === 'ALL' || a.mode === auditModeFilter),
    [auditLogs, auditModeFilter]
  );

  return (
    <div className="space-y-4">
      {/* View Switcher & Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 text-xs dark:bg-[#161B26]">
            <button
              type="button"
              onClick={() => setActiveTab('JOURNAL')}
              className={`rounded px-3 py-1.5 font-semibold ${
                activeTab === 'JOURNAL'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                  : 'text-slate-500'
              }`}
            >
              Demo Trade Journal ({journal.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('AUDIT')}
              className={`rounded px-3 py-1.5 font-semibold ${
                activeTab === 'AUDIT'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                  : 'text-slate-500'
              }`}
            >
              Audit Trail ({auditLogs.length})
            </button>
          </div>

          {activeTab === 'JOURNAL' ? (
            <>
              <div className="flex items-center rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-[#1E2533] dark:bg-[#161B26]">
                <Search className="h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search ID, strategy, reason..."
                  className="ml-2 w-48 bg-transparent text-xs focus:outline-none"
                />
              </div>

              <select
                value={symbolFilter}
                onChange={(e) => setSymbolFilter(e.target.value)}
                className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
              >
                <option value="ALL">All Pairs</option>
                {SUPPORTED_PAIRS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 text-xs dark:bg-[#161B26]">
                {(['ALL', 'LONG', 'SHORT'] as const).map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() => setDirectionFilter(dir)}
                    className={`rounded px-2.5 py-1 font-medium ${
                      directionFilter === dir
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                        : 'text-slate-500'
                    }`}
                  >
                    {dir}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 text-xs dark:bg-[#161B26]">
                {(['ALL', 'OPEN', 'CLOSED', 'WIN', 'LOSS'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded px-2.5 py-1 font-medium ${
                      statusFilter === st
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                        : 'text-slate-500'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 text-xs dark:bg-[#161B26]">
              {(['ALL', 'DEMO', 'REAL'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setAuditModeFilter(m)}
                  className={`rounded px-2.5 py-1 font-medium ${
                    auditModeFilter === m
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                      : 'text-slate-500'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          )}
        </div>

        {activeTab === 'JOURNAL' && (
          <button
            type="button"
            onClick={() => exportJournalToCsv(filtered)}
            className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV ({filtered.length})</span>
          </button>
        )}
      </div>

      {activeTab === 'AUDIT' ? (
        <div className="rounded-md border border-slate-200 bg-white dark:border-[#1E2533] dark:bg-[#10141C]">
          {filteredAudits.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No audit events recorded for the selected mode filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                    <th className="px-4 py-3 font-medium">Timestamp</th>
                    <th className="px-3 py-3 font-medium">Mode</th>
                    <th className="px-3 py-3 font-medium">Event</th>
                    <th className="px-3 py-3 font-medium">Symbol</th>
                    <th className="px-3 py-3 font-medium">Summary</th>
                    <th className="px-4 py-3 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                  {filteredAudits.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-[#161B26]">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {formatDateTime(log.createdAt)}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                            log.mode === 'REAL'
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : 'bg-amber-500/15 text-amber-500'
                          }`}
                        >
                          {log.mode}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {log.eventType}
                      </td>
                      <td className="px-3 py-2.5 font-semibold">{log.symbol || '—'}</td>
                      <td className="px-3 py-2.5 font-medium text-slate-900 dark:text-white">
                        {log.summary}
                      </td>
                      <td className="px-4 py-2.5 text-[11px] text-slate-500">{log.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <>

      {/* Journal Table */}
      <div className="rounded-md border border-slate-200 bg-white dark:border-[#1E2533] dark:bg-[#10141C]">
        {filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No matching trade journal entries found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                  <th className="px-4 py-3 font-medium">Trade ID</th>
                  <th className="px-3 py-3 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('symbol')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                    >
                      <span>Asset / Dir</span>
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3 text-right font-medium">Entry $</th>
                  <th className="px-3 py-3 text-right font-medium">Exit $</th>
                  <th className="px-3 py-3 text-right font-medium">Qty</th>
                  <th className="px-3 py-3 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('fees')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                    >
                      <span>Fees / Carry</span>
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('realizedPnl')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                    >
                      <span>Profit/Loss</span>
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('entryDate')}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                    >
                      <span>Entry / Exit Date</span>
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-3 py-3 font-medium">Strategy</th>
                  <th className="px-4 py-3 font-medium">Entry / Exit Rationale</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                {filtered.map((t) => {
                  const dir = t.positionSide || (t.side === 'SELL' ? 'SHORT' : 'LONG');
                  return (
                    <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-[#161B26]">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                        {t.id.slice(0, 14)}
                      </td>
                      <td className="px-3 py-2.5 font-semibold whitespace-nowrap">
                        <span>{t.symbol}</span>{' '}
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                            dir === 'LONG'
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : 'bg-red-500/15 text-red-500'
                          }`}
                        >
                          {dir}
                          {t.leverage && t.leverage > 1 ? ` ${t.leverage}x` : ''}
                        </span>{' '}
                        <span className="font-normal text-slate-500">{t.status}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatPrice(t.entryPrice)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {t.exitPrice ? formatPrice(t.exitPrice) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatQty(t.quantity)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        <div>{formatUsd(t.fees)}</div>
                        {(t.fundingCost || 0) > 0 && (
                          <div className="text-[10px] text-amber-500">
                            Carry {formatUsd(t.fundingCost || 0)}
                          </div>
                        )}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono tabular-nums font-semibold ${
                          t.status === 'OPEN'
                            ? 'text-slate-400'
                            : t.realizedPnl >= 0
                              ? 'text-emerald-500'
                              : 'text-red-500'
                        }`}
                      >
                        {t.status === 'OPEN' ? 'Open' : formatUsd(t.realizedPnl, true)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        <div>In: {formatDateTime(t.entryDate)}</div>
                        <div>Out: {formatDateTime(t.exitDate)}</div>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">{t.strategy}</td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                        <div>In: {t.entryReason}</div>
                        {t.exitReason && (
                          <div className="text-[11px] text-slate-500">Out: {t.exitReason}</div>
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
        </>
      )}
    </div>
  );
}
