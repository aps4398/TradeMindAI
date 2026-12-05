import { useState } from 'react';
import { AlertTriangle, LogOut, RotateCcw } from 'lucide-react';
import type { RiskSettings } from '../../shared/types.ts';

interface SettingsViewProps {
  riskSettings: RiskSettings;
  userEmail: string | null;
  userId: string;
  onUpdateRiskSettings: (patch: Partial<RiskSettings>) => Promise<void>;
  onResetAccount: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function SettingsView({
  riskSettings,
  userEmail,
  userId,
  onUpdateRiskSettings,
  onResetAccount,
  onSignOut,
}: SettingsViewProps) {
  const [feePct, setFeePct] = useState(String(riskSettings.defaultFeePct));
  const [slippagePct, setSlippagePct] = useState(String(riskSettings.defaultSlippagePct));
  const [traderName, setTraderName] = useState(riskSettings.traderName);
  const [alertsEnabled, setAlertsEnabled] = useState(riskSettings.priceAlertsEnabled);
  const [savedMsg, setSavedMsg] = useState(false);

  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await onUpdateRiskSettings({
      defaultFeePct: Math.max(0, Number(feePct)),
      defaultSlippagePct: Math.max(0, Number(slippagePct)),
      traderName: traderName.trim() || 'Alex Mercer',
      priceAlertsEnabled: alertsEnabled,
    });
    setSavedMsg(true);
    setTimeout(() => setSavedMsg(false), 3000);
  };

  const handleConfirmReset = async () => {
    setResetting(true);
    try {
      await onResetAccount();
      setResetModalOpen(false);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      {/* Account Session */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-slate-200 bg-white p-6 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div>
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Authenticated Trader Account
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Signed in as <strong className="text-slate-700 dark:text-slate-200">{userEmail || traderName}</strong> · Isolated UID{' '}
            <code className="font-mono text-[11px]">{userId.slice(0, 12)}...</code>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onSignOut()}
          className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Sign Out</span>
        </button>
      </section>

      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-md border border-slate-200 bg-white p-6 dark:border-[#1E2533] dark:bg-[#10141C]"
      >
        <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
          Simulation &amp; Workspace Preferences
        </h2>
        <p className="mb-5 text-xs text-slate-500">
          Persisted in Cloud Firestore per authenticated user across sessions and devices
        </p>

        <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-slate-500">Trader Profile Name</label>
            <input
              type="text"
              value={traderName}
              onChange={(e) => setTraderName(e.target.value)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div>
            <label className="mb-1 block text-slate-500">Interface Theme</label>
            <div className="grid grid-cols-2 gap-1 rounded bg-slate-100 p-1 dark:bg-[#161B26]">
              {(['dark', 'light'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => void onUpdateRiskSettings({ theme: t })}
                  className={`rounded py-1.5 font-medium capitalize ${
                    riskSettings.theme === t
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                      : 'text-slate-500'
                  }`}
                >
                  {t} Mode
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-slate-500">Simulated Exchange Fee (%)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={feePct}
              onChange={(e) => setFeePct(e.target.value)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div>
            <label className="mb-1 block text-slate-500">Market Order Slippage (%)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={slippagePct}
              onChange={(e) => setSlippagePct(e.target.value)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div className="sm:col-span-2 flex items-center justify-between rounded border border-slate-200 px-4 py-3 dark:border-[#1E2533]">
            <div>
              <div className="font-medium text-slate-900 dark:text-white">
                Real-Time Price Alerts
              </div>
              <div className="text-slate-500">
                Evaluate custom price cross alerts on live market ticks
              </div>
            </div>
            <input
              type="checkbox"
              checked={alertsEnabled}
              onChange={(e) => setAlertsEnabled(e.target.checked)}
              className="h-4 w-4 accent-blue-600"
            />
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between">
          <span className="text-xs text-emerald-500">
            {savedMsg ? 'Preferences saved.' : ''}
          </span>
          <button
            type="submit"
            className="rounded bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            Save Settings
          </button>
        </div>
      </form>

      {/* Demo Account Reset */}
      <section className="rounded-md border border-red-500/30 bg-white p-6 dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-sm font-semibold text-red-500">
              Reset Demo Account ($100,000 Virtual Capital)
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              Restores DEMO virtual USD cash to $100,000.00, closes demo holdings, and clears demo orders and journal entries. Real broker connections and immutable audit logs are never affected.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setResetModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded border border-red-500/50 px-4 py-2 text-xs font-semibold text-red-500 hover:bg-red-500/10"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Demo Account</span>
          </button>
        </div>
      </section>

      {/* Architecture & Security Info */}
      <section className="rounded-md border border-slate-200 bg-white p-6 text-xs text-slate-600 dark:border-[#1E2533] dark:bg-[#10141C] dark:text-slate-300">
        <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
          System &amp; Security Architecture
        </h3>
        <ul className="mt-2 list-disc space-y-1.5 pl-4">
          <li>
            <strong>Market Data:</strong> Connects to live exchange REST &amp; WebSocket streams for the 9 supported pairs, automatically falling back to deterministic simulated feeds if upstream APIs are unreachable.
          </li>
          <li>
            <strong>Real Broker Integration:</strong> Exchange API keys are verified for withdrawal-disabled permissions, encrypted at rest server-side using AES-256-GCM, and never sent back to the browser.
          </li>
          <li>
            <strong>Cloud Persistence &amp; Isolation:</strong> Firebase Authentication and Cloud Firestore Security Rules enforce strict per-user account isolation, server-validated $100,000 demo balances, and immutable audit trails.
          </li>
        </ul>
      </section>

      {/* Confirmation Dialog */}
      {resetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-md border border-slate-200 bg-white p-6 shadow-2xl dark:border-[#1E2533] dark:bg-[#10141C]">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
              <div>
                <h4 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Confirm Demo Account Reset
                </h4>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                  This wipes only your DEMO simulation ledger (virtual orders, open demo holdings, trade journal, and demo backtests), restoring virtual cash to <strong>$100,000.00 USD</strong>. Your real broker connections and audit history remain untouched.
                </p>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setResetModalOpen(false)}
                className="rounded border border-slate-200 px-4 py-2 text-xs font-medium dark:border-[#1E2533]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resetting}
                onClick={() => void handleConfirmReset()}
                className="rounded bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {resetting ? 'Resetting...' : 'Yes, Reset to $100,000'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
