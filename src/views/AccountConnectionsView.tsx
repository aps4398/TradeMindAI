import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Link2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AccountMode,
  AuditLogEntry,
  BrokerConnectionEnvironment,
  BrokerConnectionSummary,
  BrokerProviderId,
  RealAccountSnapshot,
} from '../../shared/types.ts';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface AccountConnectionsViewProps {
  connections: BrokerConnectionSummary[];
  vaultConfiguredViaEnv: boolean;
  postgresActive: boolean;
  realSnapshot: RealAccountSnapshot | null;
  auditLogs: AuditLogEntry[];
  onConnectionsChanged: () => Promise<void>;
  onRecordAudit: (entry: AuditLogEntry) => Promise<void>;
}

const PROVIDERS: Array<{ id: BrokerProviderId; name: string; note: string }> = [
  {
    id: 'BINANCE_SPOT',
    name: 'Binance Spot',
    note: 'HMAC-SHA256 signed Spot REST. Withdrawal permissions are automatically audited and rejected in LIVE mode.',
  },
  {
    id: 'COINBASE_ADVANCED',
    name: 'Coinbase Advanced Trade',
    note: 'CDP ECDSA ES256 key authentication. Transfer-capable keys are automatically rejected.',
  },
  {
    id: 'ALPACA_CRYPTO',
    name: 'Alpaca Crypto',
    note: 'Supports both Alpaca Paper Sandbox and Live Crypto trading keys.',
  },
];

export function AccountConnectionsView({
  connections,
  vaultConfiguredViaEnv,
  postgresActive,
  realSnapshot,
  auditLogs,
  onConnectionsChanged,
  onRecordAudit,
}: AccountConnectionsViewProps) {
  const [provider, setProvider] = useState<BrokerProviderId>('ALPACA_CRYPTO');
  const [environment, setEnvironment] = useState<BrokerConnectionEnvironment>('SANDBOX');
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Rotate inline drawer
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [rotKey, setRotKey] = useState('');
  const [rotSecret, setRotSecret] = useState('');

  // Enable live gate modal
  const [liveGateTarget, setLiveGateTarget] = useState<BrokerConnectionSummary | null>(null);
  const [livePhrase, setLivePhrase] = useState('');

  // Audit filter
  const [auditFilter, setAuditFilter] = useState<'ALL' | AccountMode>('ALL');
  const [testingId, setTestingId] = useState<string | null>(null);

  const handleAddConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    setFeedback(null);
    try {
      const res = await authedFetch('/api/connections', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          environment,
          label: label.trim() || `${provider} ${environment}`,
          apiKey,
          apiSecret,
          passphrase: passphrase.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        connection?: BrokerConnectionSummary;
        auditEntry?: AuditLogEntry;
        error?: string;
      };
      if (data.auditEntry) {
        await onRecordAudit(data.auditEntry);
      }
      if (!res.ok || !data.connection) {
        setFeedback({ ok: false, msg: data.error || 'Broker verification failed.' });
        return;
      }
      // Immediately scrub sensitive inputs from client memory
      setApiKey('');
      setApiSecret('');
      setPassphrase('');
      setLabel('');
      setFeedback({
        ok: true,
        msg: `Verified & encrypted ${data.connection.provider} (${data.connection.maskedKeyLast4}). Real trading stays OFF until explicitly activated.`,
      });
      await onConnectionsChanged();
    } catch (err) {
      setFeedback({ ok: false, msg: err instanceof Error ? err.message : 'Connection failed.' });
    } finally {
      setConnecting(false);
    }
  };

  const handleTestHealth = async (id: string) => {
    setTestingId(id);
    setFeedback(null);
    try {
      const res = await authedFetch(`/api/connections/${id}/test`, { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        auditEntry?: AuditLogEntry;
        error?: string;
      };
      if (data.auditEntry) await onRecordAudit(data.auditEntry);
      setFeedback({
        ok: Boolean(res.ok && data.ok),
        msg: res.ok && data.ok ? 'Broker health check passed.' : data.error || 'Health check failed.',
      });
      await onConnectionsChanged();
    } finally {
      setTestingId(null);
    }
  };

  const handleRotate = async (id: string) => {
    setFeedback(null);
    const res = await authedFetch(`/api/connections/${id}/rotate`, {
      method: 'POST',
      body: JSON.stringify({ apiKey: rotKey, apiSecret: rotSecret }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      auditEntry?: AuditLogEntry;
      error?: string;
    };
    if (data.auditEntry) await onRecordAudit(data.auditEntry);
    if (res.ok && data.ok) {
      setRotKey('');
      setRotSecret('');
      setRotatingId(null);
      setFeedback({ ok: true, msg: 'Credentials rotated and encrypted.' });
      await onConnectionsChanged();
    } else {
      setFeedback({ ok: false, msg: data.error || 'Credential rotation rejected.' });
    }
  };

  const handleToggleLive = async (
    conn: BrokerConnectionSummary,
    enabled: boolean,
    phrase?: string
  ) => {
    setFeedback(null);
    const res = await authedFetch(`/api/connections/${conn.id}/toggle-live`, {
      method: 'POST',
      body: JSON.stringify({ enabled, confirmationPhrase: phrase }),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      auditEntry?: AuditLogEntry;
      error?: string;
    };
    if (data.auditEntry) await onRecordAudit(data.auditEntry);
    if (res.ok && data.ok) {
      setLiveGateTarget(null);
      setLivePhrase('');
      setFeedback({
        ok: true,
        msg: enabled
          ? `Real execution ENABLED on ${conn.provider} (${conn.environment}).`
          : `Real execution DISABLED on ${conn.provider}.`,
      });
      await onConnectionsChanged();
    } else {
      setFeedback({ ok: false, msg: data.error || 'Unable to toggle live mode.' });
    }
  };

  const handleRevoke = async (id: string) => {
    const res = await authedFetch(`/api/connections/${id}`, { method: 'DELETE' });
    const data = (await res.json()) as { auditEntry?: AuditLogEntry };
    if (data.auditEntry) await onRecordAudit(data.auditEntry);
    setFeedback({ ok: true, msg: 'Connection revoked and encrypted key scrubbed.' });
    await onConnectionsChanged();
  };

  const filteredAudits = auditLogs.filter(
    (l) => auditFilter === 'ALL' || l.mode === auditFilter
  );

  return (
    <div className="space-y-6">
      {/* Security & Vault Notice */}
      {!vaultConfiguredViaEnv && (
        <section className="flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-500">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>Production Deployment Notice:</strong> Set <code className="font-mono">VAULT_MASTER_KEY</code> (32+ chars) and{' '}
            <code className="font-mono">DATABASE_URL</code> in Cloud Run environment secrets so encrypted broker credentials persist across container restarts.
            {postgresActive ? ' PostgreSQL vault active.' : ' Currently using local AES-256-GCM fallback.'}
          </div>
        </section>
      )}

      {/* Connect New Exchange / Broker */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <form
          onSubmit={(e) => void handleAddConnection(e)}
          className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-5"
        >
          <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
            <Link2 className="h-4 w-4 text-blue-500" />
            <span>Connect Broker / Exchange Account</span>
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Keys are verified server-side, checked for withdrawal-disabled permissions, and stored with AES-256-GCM authenticated encryption. Plaintext secrets are never sent back to the browser.
          </p>

          <div className="mt-4 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-slate-500">Broker / Exchange</label>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as BrokerProviderId)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
                >
                  {PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Environment</label>
                <select
                  value={environment}
                  onChange={(e) => setEnvironment(e.target.value as BrokerConnectionEnvironment)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
                >
                  <option value="SANDBOX">SANDBOX / PAPER</option>
                  <option value="LIVE">LIVE PRODUCTION</option>
                </select>
              </div>
            </div>

            <div className="rounded border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-500 dark:border-[#1E2533] dark:bg-[#131822]">
              {PROVIDERS.find((p) => p.id === provider)?.note}
            </div>

            <div>
              <label className="mb-1 block text-slate-500">Connection Label</label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Primary Spot Execution Key"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>

            <div>
              <label className="mb-1 block text-slate-500">API Key</label>
              <input
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                required
                placeholder="Enter exchange API key"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>

            <div>
              <label className="mb-1 block text-slate-500">
                {provider === 'COINBASE_ADVANCED' ? 'EC Private Key (PEM)' : 'API Secret'}
              </label>
              <textarea
                rows={provider === 'COINBASE_ADVANCED' ? 3 : 2}
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
                required
                placeholder="Stored encrypted at rest server-side only"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>

            {feedback && (
              <div
                className={`flex items-start gap-2 rounded border p-2.5 text-[11px] ${
                  feedback.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                    : 'border-red-500/40 bg-red-500/10 text-red-400'
                }`}
              >
                {feedback.ok ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span>{feedback.msg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={connecting}
              className="w-full rounded bg-blue-600 py-2.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {connecting ? 'Auditing Permissions & Verifying...' : 'Verify & Encrypt Connection'}
            </button>
          </div>
        </form>

        {/* Connected Accounts & Live Balances */}
        <div className="space-y-6 xl:col-span-7">
          <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Configured Connections ({connections.length})
              </h3>
              <span className="text-[11px] text-slate-500">
                Withdrawal-capable keys are blocked from live execution
              </span>
            </div>

            {connections.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No broker/exchange API keys connected. Your $100,000 Demo Virtual Account works independently without any exchange connection.
              </div>
            ) : (
              <div className="space-y-3">
                {connections.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-md border border-slate-200 p-4 text-xs dark:border-[#1E2533]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900 dark:text-white">{c.label}</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {c.provider} · {c.environment} · {c.maskedKeyLast4}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              c.status === 'CONNECTED'
                                ? 'bg-emerald-500/15 text-emerald-500'
                                : 'bg-red-500/15 text-red-500'
                            }`}
                          >
                            {c.status}
                          </span>
                          {!c.withdrawalEnabled ? (
                            <span className="inline-flex items-center gap-1 rounded bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-blue-500">
                              <ShieldCheck className="h-3 w-3" /> Withdrawals Blocked
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-500">
                              <ShieldAlert className="h-3 w-3" /> Withdrawal Flagged
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500">
                          Permissions: {c.permissions.join(', ') || 'READ'} · Verified{' '}
                          {formatDateTime(c.lastVerifiedAt)}
                          {c.lastHealthLatencyMs !== null ? ` (${c.lastHealthLatencyMs}ms)` : ''}
                        </div>
                        {c.lastError && (
                          <div className="mt-1 text-[11px] text-red-400">{c.lastError}</div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={testingId === c.id}
                          onClick={() => void handleTestHealth(c.id)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] hover:bg-slate-50 dark:border-[#1E2533] dark:hover:bg-[#161B26]"
                        >
                          <RefreshCw className={`h-3 w-3 ${testingId === c.id ? 'animate-spin' : ''}`} />
                          <span>Test</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRotatingId(rotatingId === c.id ? null : c.id)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-[11px] hover:bg-slate-50 dark:border-[#1E2533] dark:hover:bg-[#161B26]"
                        >
                          <KeyRound className="h-3 w-3" />
                          <span>Rotate</span>
                        </button>
                        {c.realTradingActive ? (
                          <button
                            type="button"
                            onClick={() => void handleToggleLive(c, false)}
                            className="rounded bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
                          >
                            Disable Live
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setLiveGateTarget(c);
                              setLivePhrase('');
                            }}
                            className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                          >
                            Enable Live
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleRevoke(c.id)}
                          className="rounded border border-red-500/40 p-1 text-red-500 hover:bg-red-500/10"
                          aria-label="Revoke connection"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {rotatingId === c.id && (
                      <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-200 pt-3 dark:border-[#1E2533] sm:grid-cols-3">
                        <input
                          type="password"
                          value={rotKey}
                          onChange={(e) => setRotKey(e.target.value)}
                          placeholder="New API Key"
                          className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] dark:border-[#1E2533] dark:bg-[#161B26]"
                        />
                        <input
                          type="password"
                          value={rotSecret}
                          onChange={(e) => setRotSecret(e.target.value)}
                          placeholder="New API Secret"
                          className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] dark:border-[#1E2533] dark:bg-[#161B26]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleRotate(c.id)}
                          className="rounded bg-blue-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-700"
                        >
                          Save Rotated Keys
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Live Broker Account Snapshot */}
          <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Real Broker Balances (Live Sync)
              </h3>
              {realSnapshot?.totalEstimatedUsd !== null && realSnapshot?.totalEstimatedUsd !== undefined && (
                <span className="font-mono text-sm font-bold text-emerald-500">
                  Est. Total: {formatUsd(realSnapshot.totalEstimatedUsd)}
                </span>
              )}
            </div>

            {!realSnapshot?.connected ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {realSnapshot?.error || 'No verified broker connection available to query live balances.'}
              </p>
            ) : realSnapshot.balances.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                Connected to {realSnapshot.provider}. No non-zero asset balances reported.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                      <th className="py-2">Asset</th>
                      <th className="py-2 text-right">Free</th>
                      <th className="py-2 text-right">Locked</th>
                      <th className="py-2 text-right">Total</th>
                      <th className="py-2 text-right">Est. USD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums dark:divide-[#1E2533]">
                    {realSnapshot.balances.map((b) => (
                      <tr key={b.asset}>
                        <td className="py-2 font-sans font-semibold">{b.asset}</td>
                        <td className="py-2 text-right">{formatQty(b.free)}</td>
                        <td className="py-2 text-right text-slate-500">{formatQty(b.locked)}</td>
                        <td className="py-2 text-right">{formatQty(b.total)}</td>
                        <td className="py-2 text-right">
                          {b.usdValue !== null ? formatPrice(b.usdValue) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Immutable Audit Log */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Immutable Security &amp; Execution Audit Trail ({filteredAudits.length})
            </h3>
            <p className="text-[11px] text-slate-500">
              Append-only log segregating DEMO simulation events from REAL broker actions
            </p>
          </div>
          <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 text-xs dark:bg-[#161B26]">
            {(['ALL', 'DEMO', 'REAL'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setAuditFilter(m)}
                className={`rounded px-2.5 py-1 font-medium ${
                  auditFilter === m
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {filteredAudits.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">No audit events recorded yet.</div>
        ) : (
          <div className="max-h-80 overflow-y-auto overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                  <th className="py-2">Time</th>
                  <th className="py-2">Mode</th>
                  <th className="py-2">Event</th>
                  <th className="py-2">Summary</th>
                  <th className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                {filteredAudits.slice(0, 60).map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {formatDateTime(log.createdAt)}
                    </td>
                    <td className="py-2">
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
                    <td className="py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {log.eventType}
                    </td>
                    <td className="py-2 font-medium text-slate-900 dark:text-white">{log.summary}</td>
                    <td className="py-2 text-[11px] text-slate-500">{log.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Enable Real Trading Explicit Confirmation Modal */}
      {liveGateTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-md border border-slate-200 bg-white p-6 shadow-2xl dark:border-[#1E2533] dark:bg-[#10141C]">
            <h4 className="font-display text-base font-bold text-slate-900 dark:text-white">
              Activate Real Broker Execution
            </h4>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
              You are enabling live order routing on <strong>{liveGateTarget.provider}</strong> ({liveGateTarget.environment} · {liveGateTarget.maskedKeyLast4}). Every real order still requires pre-trade risk verification and explicit confirmation.
            </p>
            <div className="mt-4">
              <label className="mb-1 block text-xs text-slate-500">
                Type <strong className="text-emerald-500">ENABLE REAL TRADING</strong> to activate:
              </label>
              <input
                type="text"
                value={livePhrase}
                onChange={(e) => setLivePhrase(e.target.value)}
                placeholder="ENABLE REAL TRADING"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLiveGateTarget(null)}
                className="rounded border border-slate-200 px-4 py-2 text-xs font-medium dark:border-[#1E2533]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={livePhrase.trim() !== 'ENABLE REAL TRADING'}
                onClick={() => void handleToggleLive(liveGateTarget, true, livePhrase.trim())}
                className="rounded bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
              >
                Activate Live Gate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
