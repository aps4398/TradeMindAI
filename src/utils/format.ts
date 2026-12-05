import type { TradeJournalEntry } from '../../shared/types.ts';

export function formatUsd(value: number, showSign = false): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return `-$${formatted}`;
  if (showSign && value > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return '$0.00';
  if (price >= 1000) {
    return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (price >= 10) {
    return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
  }
  if (price >= 1) {
    return `$${price.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
  }
  return `$${price.toLocaleString('en-US', { minimumFractionDigits: 5, maximumFractionDigits: 5 })}`;
}

export function formatQty(qty: number): string {
  if (!Number.isFinite(qty)) return '0';
  if (qty >= 1000) return qty.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (qty >= 1) return qty.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return qty.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export function formatPct(val: number, showSign = true): string {
  if (!Number.isFinite(val)) return '0.00%';
  const prefix = showSign && val > 0 ? '+' : '';
  return `${prefix}${val.toFixed(2)}%`;
}

export function formatDateTime(iso: string | number | null): string {
  if (!iso) return '—';
  const d = typeof iso === 'number' ? new Date(iso * 1000) : new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function exportJournalToCsv(entries: TradeJournalEntry[]): void {
  const headers = [
    'Trade ID',
    'Asset',
    'Side',
    'Status',
    'Entry Price',
    'Exit Price',
    'Quantity',
    'Fees (USD)',
    'Realized P&L (USD)',
    'Entry Date',
    'Exit Date',
    'Strategy',
    'Entry Reason',
    'Exit Reason',
  ];

  const escapeCsv = (val: unknown) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = entries.map((e) =>
    [
      e.id,
      e.symbol,
      e.side,
      e.status,
      e.entryPrice,
      e.exitPrice ?? '',
      e.quantity,
      e.fees,
      e.realizedPnl,
      e.entryDate,
      e.exitDate ?? '',
      e.strategy,
      e.entryReason,
      e.exitReason ?? '',
    ]
      .map(escapeCsv)
      .join(',')
  );

  const csvContent = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `trademind_journal_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const CUSTOMER_MODEL_DISPLAY_NAMES: Record<string, string> = {
  ensemble: 'Hybrid Ensemble',
  xgboost: 'Gradient-Boosted Engine A',
  lightgbm: 'Gradient-Boosted Engine B',
  random_forest: 'Random Subspace Tree Engine',
  lstm: 'Temporal Sequence Model A',
  gru: 'Temporal Sequence Model B',
  statistical_baseline: 'Statistical Baseline',
  technical_indicator: 'Technical Factor Engine',
};

export function formatModelDisplayName(modelIdOrRawName: string): string {
  const key = modelIdOrRawName.trim().toLowerCase();
  if (CUSTOMER_MODEL_DISPLAY_NAMES[key]) {
    return CUSTOMER_MODEL_DISPLAY_NAMES[key];
  }
  if (key.includes('xgboost')) return CUSTOMER_MODEL_DISPLAY_NAMES.xgboost;
  if (key.includes('lightgbm') || key.includes('lgbm')) return CUSTOMER_MODEL_DISPLAY_NAMES.lightgbm;
  if (key.includes('random forest') || key.includes('random_forest')) return CUSTOMER_MODEL_DISPLAY_NAMES.random_forest;
  if (key.includes('lstm')) return CUSTOMER_MODEL_DISPLAY_NAMES.lstm;
  if (key.includes('gru')) return CUSTOMER_MODEL_DISPLAY_NAMES.gru;
  if (key.includes('ar(') || key.includes('statistical')) return CUSTOMER_MODEL_DISPLAY_NAMES.statistical_baseline;
  if (key.includes('technical')) return CUSTOMER_MODEL_DISPLAY_NAMES.technical_indicator;
  if (key.includes('ensemble')) return CUSTOMER_MODEL_DISPLAY_NAMES.ensemble;
  return modelIdOrRawName.replace(/python\s*\d*(\.\d+)?/gi, 'Quantitative Engine');
}

export function computeTrendStrength(tech: {
  adx14: number | null;
  compositeScore: number;
} | null): { score: number; label: 'Strong' | 'Moderate' | 'Weak' } {
  if (!tech) return { score: 0, label: 'Weak' };
  const adxPart = tech.adx14 !== null ? Math.min(60, Math.max(0, tech.adx14 * 1.4)) : 20;
  const compPart = Math.min(40, Math.abs(tech.compositeScore) * 0.4);
  const score = Math.round(Math.min(100, adxPart + compPart));
  const label = score >= 65 ? 'Strong' : score >= 38 ? 'Moderate' : 'Weak';
  return { score, label };
}

