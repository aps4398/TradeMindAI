import { useState } from 'react';
import { Calculator, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AccountState, Holding, RiskSettings } from '../../shared/types.ts';
import { RECOMMENDED_RISK_DEFAULTS } from '../lib/firestoreStore.ts';
import { formatPct, formatUsd } from '../utils/format.ts';

interface RiskManagementViewProps {
  account: AccountState;
  holdings: Holding[];
  riskSettings: RiskSettings;
  onUpdateRiskSettings: (patch: Partial<RiskSettings>) => Promise<void>;
  onToggleHalt: (halted: boolean, reason?: string) => Promise<void>;
}

export function RiskManagementView({
  account,
  holdings,
  riskSettings,
  onUpdateRiskSettings,
  onToggleHalt,
}: RiskManagementViewProps) {
  const [maxRiskPerTrade, setMaxRiskPerTrade] = useState(String(riskSettings.maxRiskPerTradePct));
  const [maxDailyLoss, setMaxDailyLoss] = useState(String(riskSettings.maxDailyLossPct));
  const [maxDrawdown, setMaxDrawdown] = useState(String(riskSettings.maxDrawdownPct));
  const [maxExposure, setMaxExposure] = useState(String(riskSettings.maxPositionExposurePct));
  const [maxPositions, setMaxPositions] = useState(String(riskSettings.maxSimultaneousPositions));
  const [maxLeverage, setMaxLeverage] = useState(String(riskSettings.maxLeverage ?? 5));
  const [savedNotice, setSavedNotice] = useState(false);

  // Position Size & Risk/Reward Calculator state
  const [calcEntry, setCalcEntry] = useState('96000');
  const [calcStop, setCalcStop] = useState('94000');
  const [calcTarget, setCalcTarget] = useState('102000');
  const [calcRiskPct, setCalcRiskPct] = useState(String(riskSettings.maxRiskPerTradePct));

  const entryNum = Number(calcEntry) || 0;
  const stopNum = Number(calcStop) || 0;
  const targetNum = Number(calcTarget) || 0;
  const riskPctNum = Number(calcRiskPct) || 0;

  const stopDist = Math.abs(entryNum - stopNum);
  const rewardDist = Math.abs(targetNum - entryNum);
  const maxRiskUsd = account.totalEquity * (riskPctNum / 100);
  const recommendedUnits = stopDist > 0 ? maxRiskUsd / stopDist : 0;
  const recommendedNotional = recommendedUnits * entryNum;
  const maxExposureUsd = account.totalEquity * (riskSettings.maxPositionExposurePct / 100);
  const cappedNotional = Math.min(recommendedNotional, maxExposureUsd);
  const cappedUnits = entryNum > 0 ? cappedNotional / entryNum : 0;
  const rrRatio = stopDist > 0 ? rewardDist / stopDist : 0;

  const largestExposurePct = holdings.reduce(
    (max, h) => Math.max(max, h.allocationPct),
    0
  );

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    await onUpdateRiskSettings({
      maxRiskPerTradePct: Math.max(0.1, Number(maxRiskPerTrade) || 1),
      maxDailyLossPct: Math.max(0.5, Number(maxDailyLoss) || 3),
      maxDrawdownPct: Math.max(1, Number(maxDrawdown) || 10),
      maxPositionExposurePct: Math.max(1, Number(maxExposure) || 20),
      maxSimultaneousPositions: Math.max(1, Math.round(Number(maxPositions) || 5)),
      maxLeverage: Math.min(10, Math.max(1, Math.round(Number(maxLeverage) || 5))),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  return (
    <div className="space-y-6">
      {/* Live Risk Status Banner */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex items-start gap-3">
          {account.tradingHalted ? (
            <ShieldAlert className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
          ) : (
            <ShieldCheck className="h-5 w-5 text-emerald-500 shrink-0 mt-0.5" />
          )}
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              {account.tradingHalted
                ? 'Risk Engine Status: Trading Halted'
                : 'Risk Engine Status: Active & Enforcing Server-Side'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {account.tradingHalted
                ? account.haltReason
                : 'All manual and automated Long/Short orders are validated against margin, leverage cap, liquidation distance, exposure, daily loss, and drawdown rules.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void onToggleHalt(!account.tradingHalted)}
          className={`rounded px-4 py-2 text-xs font-semibold text-white ${
            account.tradingHalted
              ? 'bg-emerald-600 hover:bg-emerald-700'
              : 'bg-red-600 hover:bg-red-700'
          }`}
        >
          {account.tradingHalted ? 'Lift Trading Halt' : 'Emergency Halt New Entries'}
        </button>
      </section>

      {/* Live Risk Threshold Monitors */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
        {[
          {
            label: 'Daily Loss Monitor',
            current: `${formatPct(account.dailyPnlPct)}`,
            limit: `-${riskSettings.maxDailyLossPct}% limit`,
            pct: Math.min(
              100,
              Math.max(0, (-account.dailyPnlPct / Math.max(riskSettings.maxDailyLossPct, 0.1)) * 100)
            ),
          },
          {
            label: 'Portfolio Drawdown',
            current: `-${account.currentDrawdownPct.toFixed(2)}%`,
            limit: `-${riskSettings.maxDrawdownPct}% limit`,
            pct: Math.min(
              100,
              (account.currentDrawdownPct / Math.max(riskSettings.maxDrawdownPct, 0.1)) * 100
            ),
          },
          {
            label: 'Max Position Exposure',
            current: `${largestExposurePct.toFixed(1)}%`,
            limit: `${riskSettings.maxPositionExposurePct}% limit`,
            pct: Math.min(
              100,
              (largestExposurePct / Math.max(riskSettings.maxPositionExposurePct, 0.1)) * 100
            ),
          },
          {
            label: 'Simultaneous Positions',
            current: `${holdings.length}`,
            limit: `${riskSettings.maxSimultaneousPositions} max`,
            pct: Math.min(
              100,
              (holdings.length / Math.max(riskSettings.maxSimultaneousPositions, 1)) * 100
            ),
          },
          {
            label: 'Used Margin / Free',
            current: formatUsd(account.usedMargin),
            limit: `Free ${formatUsd(account.freeMargin)}`,
            pct: Math.min(
              100,
              account.totalEquity > 0 ? (account.usedMargin / account.totalEquity) * 100 : 0
            ),
          },
          {
            label: 'Long / Short Exposure',
            current: formatUsd(account.longExposureUsd),
            limit: `Short ${formatUsd(account.shortExposureUsd)}`,
            pct: Math.min(
              100,
              account.totalEquity > 0
                ? ((account.longExposureUsd + account.shortExposureUsd) / account.totalEquity) * 50
                : 0
            ),
          },
        ].map((m) => (
          <div
            key={m.label}
            className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C]"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500">{m.label}</span>
              <span className="font-mono text-[10px] text-slate-400">{m.limit}</span>
            </div>
            <div className="mt-1.5 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
              {m.current}
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-[#1E2533]">
              <div
                className={`h-full ${
                  m.pct >= 80 ? 'bg-red-500' : m.pct >= 50 ? 'bg-amber-500' : 'bg-emerald-500'
                }`}
                style={{ width: `${m.pct}%` }}
              />
            </div>
          </div>
        ))}
      </section>

      {/* Rules Configurator + Position Size & R:R Calculator */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <form
          onSubmit={(e) => void handleSaveRules(e)}
          className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]"
        >
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Risk Guardrail Rules (Server-Enforced)
          </h3>
          <p className="mb-4 text-xs text-slate-500">
            Configure institutional capital preservation &amp; leverage thresholds
          </p>

          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between gap-4">
              <label className="text-slate-600 dark:text-slate-300">
                Max Risk per Trade (% of equity)
              </label>
              <input
                type="number"
                step="0.1"
                value={maxRiskPerTrade}
                onChange={(e) => setMaxRiskPerTrade(e.target.value)}
                className="w-28 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-right font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <label className="text-slate-600 dark:text-slate-300">
                Max Daily Loss (% of starting daily equity)
              </label>
              <input
                type="number"
                step="0.1"
                value={maxDailyLoss}
                onChange={(e) => setMaxDailyLoss(e.target.value)}
                className="w-28 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-right font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <label className="text-slate-600 dark:text-slate-300">
                Max Portfolio Drawdown (%)
              </label>
              <input
                type="number"
                step="0.5"
                value={maxDrawdown}
                onChange={(e) => setMaxDrawdown(e.target.value)}
                className="w-28 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-right font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <label className="text-slate-600 dark:text-slate-300">
                Max Position Exposure (% of equity)
              </label>
              <input
                type="number"
                step="1"
                value={maxExposure}
                onChange={(e) => setMaxExposure(e.target.value)}
                className="w-28 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-right font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <label className="text-slate-600 dark:text-slate-300">
                Max Simultaneous Open Positions
              </label>
              <input
                type="number"
                step="1"
                min="1"
                value={maxPositions}
                onChange={(e) => setMaxPositions(e.target.value)}
                className="w-28 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-right font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <label className="text-slate-600 dark:text-slate-300">
                Max Allowed Leverage (1x – 10x)
              </label>
              <input
                type="number"
                step="1"
                min="1"
                max="10"
                value={maxLeverage}
                onChange={(e) => setMaxLeverage(e.target.value)}
                className="w-28 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-right font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={async () => {
                setMaxRiskPerTrade(String(RECOMMENDED_RISK_DEFAULTS.maxRiskPerTradePct));
                setMaxDailyLoss(String(RECOMMENDED_RISK_DEFAULTS.maxDailyLossPct));
                setMaxDrawdown(String(RECOMMENDED_RISK_DEFAULTS.maxDrawdownPct));
                setMaxExposure(String(RECOMMENDED_RISK_DEFAULTS.maxPositionExposurePct));
                setMaxPositions(String(RECOMMENDED_RISK_DEFAULTS.maxSimultaneousPositions));
                setMaxLeverage(String(RECOMMENDED_RISK_DEFAULTS.maxLeverage ?? 5));
                await onUpdateRiskSettings({
                  maxRiskPerTradePct: RECOMMENDED_RISK_DEFAULTS.maxRiskPerTradePct,
                  maxDailyLossPct: RECOMMENDED_RISK_DEFAULTS.maxDailyLossPct,
                  maxDrawdownPct: RECOMMENDED_RISK_DEFAULTS.maxDrawdownPct,
                  maxPositionExposurePct: RECOMMENDED_RISK_DEFAULTS.maxPositionExposurePct,
                  maxSimultaneousPositions: RECOMMENDED_RISK_DEFAULTS.maxSimultaneousPositions,
                  maxLeverage: RECOMMENDED_RISK_DEFAULTS.maxLeverage ?? 5,
                });
                setSavedNotice(true);
                setTimeout(() => setSavedNotice(false), 3000);
              }}
              className="rounded border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]"
            >
              Apply Recommended (1% / 3% / 10% / 20% / 5 / 5x)
            </button>
            <div className="flex items-center gap-3">
              <span className="text-xs text-emerald-500">
                {savedNotice ? 'Risk rules saved and active.' : ''}
              </span>
              <button
                type="submit"
                className="rounded bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Save Risk Rules
              </button>
            </div>
          </div>
        </form>

        {/* Interactive Position Size & Risk/Reward Calculator */}
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
            <Calculator className="h-4 w-4 text-blue-500" />
            <span>Position Size &amp; Risk/Reward Calculator</span>
          </h3>
          <p className="mb-4 text-xs text-slate-500">
            Anchored to live account equity ({formatUsd(account.totalEquity)}) and max exposure ({riskSettings.maxPositionExposurePct}%)
          </p>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="mb-1 block text-slate-500">Planned Entry ($)</label>
              <input
                type="number"
                step="any"
                value={calcEntry}
                onChange={(e) => setCalcEntry(e.target.value)}
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-500">Stop-Loss ($)</label>
              <input
                type="number"
                step="any"
                value={calcStop}
                onChange={(e) => setCalcStop(e.target.value)}
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-500">Take-Profit Target ($)</label>
              <input
                type="number"
                step="any"
                value={calcTarget}
                onChange={(e) => setCalcTarget(e.target.value)}
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-500">Risk Budget (%)</label>
              <input
                type="number"
                step="0.1"
                value={calcRiskPct}
                onChange={(e) => setCalcRiskPct(e.target.value)}
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
          </div>

          <div className="mt-4 space-y-2 rounded border border-slate-200 bg-slate-50 p-4 text-xs dark:border-[#1E2533] dark:bg-[#131822]">
            <div className="flex justify-between">
              <span className="text-slate-500">Allowed Dollar Risk</span>
              <span className="font-mono font-semibold tabular-nums">{formatUsd(maxRiskUsd)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Stop Distance</span>
              <span className="font-mono tabular-nums">
                {formatUsd(stopDist)} ({entryNum > 0 ? ((stopDist / entryNum) * 100).toFixed(2) : '0.00'}%)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Optimal Position Units (Capped by Max Exposure)</span>
              <span className="font-mono font-semibold tabular-nums text-blue-500">
                {cappedUnits.toFixed(6)} units
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Position Notional Value</span>
              <span className="font-mono font-semibold tabular-nums">{formatUsd(cappedNotional)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Reward-to-Risk Ratio</span>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  rrRatio >= 2 ? 'text-emerald-500' : rrRatio >= 1 ? 'text-amber-500' : 'text-red-500'
                }`}
              >
                1 : {rrRatio.toFixed(2)}
              </span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
