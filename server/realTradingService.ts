import crypto from 'node:crypto';
import type {
  AuditEventType,
  AuditLogEntry,
  BrokerConnectionEnvironment,
  BrokerConnectionSummary,
  BrokerProviderId,
  OrderIntent,
  OrderType,
  PositionSide,
  RealAccountSnapshot,
  RealOrderRecord,
  RiskSettings,
  TradingPair,
} from '../shared/types.ts';
import {
  deriveExchangeSideFromIntent,
  derivePositionSideFromIntent,
  getInstrumentCapability,
  validateInstrumentCapability,
} from '../shared/instrumentRegistry.ts';
import {
  cancelBrokerOrder,
  fetchBrokerAccountSnapshot,
  submitBrokerOrder,
  verifyBrokerConnection,
} from './brokerAdapters.ts';
import {
  encryptBrokerSecrets,
  getActiveUserConnectionWithSecrets,
  getUserConnectionWithSecrets,
  listUserConnections,
  revokeConnectionRecord,
  saveNewConnection,
  updateConnectionRecord,
} from './credentialVault.ts';
import { marketData } from './marketData.ts';
import { quantStore } from './quantStore.ts';

const processedRealClientOrderIds = new Map<
  string,
  { at: number; order: RealOrderRecord; auditEntry: AuditLogEntry }
>();

setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [k, v] of processedRealClientOrderIds.entries()) {
    if (v.at < cutoff) processedRealClientOrderIds.delete(k);
  }
}, 60 * 1000).unref();

async function recordServerAudit(
  uid: string,
  mode: 'DEMO' | 'REAL',
  eventType: AuditEventType,
  symbol: string | null,
  summary: string,
  details: string
): Promise<AuditLogEntry> {
  const entry: AuditLogEntry = {
    id: `aud_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    uid,
    mode,
    eventType,
    symbol,
    summary: summary.slice(0, 180),
    details: details.slice(0, 600),
    createdAt: new Date().toISOString(),
  };
  await quantStore.saveAuditLog(uid, entry);
  return entry;
}

export async function addAndVerifyBrokerConnection(params: {
  uid: string;
  provider: BrokerProviderId;
  environment: BrokerConnectionEnvironment;
  label: string;
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
}): Promise<{
  ok: boolean;
  connection?: BrokerConnectionSummary;
  auditEntry: AuditLogEntry;
  error?: string;
}> {
  const secrets = {
    apiKey: params.apiKey.trim(),
    apiSecret: params.apiSecret.trim(),
    ...(params.passphrase?.trim() ? { passphrase: params.passphrase.trim() } : {}),
  };

  const verification = await verifyBrokerConnection(params.provider, params.environment, secrets);
  if (!verification.ok) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'CONNECTION_ADDED',
      null,
      `Rejected ${params.provider} (${params.environment}) connection`,
      verification.error || 'Credential verification failed.'
    );
    return {
      ok: false,
      auditEntry,
      error: verification.error || 'Broker verification failed.',
    };
  }

  const connection = await saveNewConnection({
    uid: params.uid,
    provider: params.provider,
    environment: params.environment,
    label: params.label.trim() || `${params.provider} ${params.environment}`,
    secrets,
    permissions: verification.permissions,
    withdrawalEnabled: verification.withdrawalEnabled,
    tradingEnabled: verification.tradingEnabled,
    status: 'CONNECTED',
    lastHealthLatencyMs: verification.latencyMs,
    lastError: null,
  });

  const auditEntry = await recordServerAudit(
    params.uid,
    'REAL',
    'CONNECTION_ADDED',
    null,
    `Verified ${params.provider} (${params.environment}) key ${connection.maskedKeyLast4}`,
    `Permissions: ${connection.permissions.join(', ') || 'SPOT_READ'} · Withdrawals blocked: true · Real execution toggle remains OFF until explicitly enabled.`
  );

  return { ok: true, connection, auditEntry };
}

export async function testBrokerConnectionHealth(
  uid: string,
  connectionId: string
): Promise<{
  ok: boolean;
  connection: BrokerConnectionSummary | null;
  auditEntry: AuditLogEntry;
  error?: string;
}> {
  const found = await getUserConnectionWithSecrets(uid, connectionId);
  if (!found) {
    const auditEntry = await recordServerAudit(
      uid,
      'REAL',
      'CONNECTION_TESTED',
      null,
      'Connection health test failed: not found',
      `Connection ${connectionId} does not exist for user.`
    );
    return { ok: false, connection: null, auditEntry, error: 'Connection not found.' };
  }

  const verification = await verifyBrokerConnection(
    found.summary.provider,
    found.summary.environment,
    found.secrets
  );

  const updated = await updateConnectionRecord(uid, connectionId, {
    permissions: verification.permissions.length > 0 ? verification.permissions : found.summary.permissions,
    withdrawalEnabled: verification.withdrawalEnabled,
    tradingEnabled: verification.tradingEnabled,
    status: verification.ok
      ? 'CONNECTED'
      : verification.withdrawalEnabled
        ? 'PERMISSION_REJECTED'
        : 'ERROR',
    realTradingActive: verification.ok ? found.summary.realTradingActive : false,
    lastVerifiedAt: new Date().toISOString(),
    lastHealthLatencyMs: verification.latencyMs,
    lastError: verification.error,
  });

  const auditEntry = await recordServerAudit(
    uid,
    'REAL',
    'CONNECTION_TESTED',
    null,
    `Health test ${verification.ok ? 'PASSED' : 'FAILED'} for ${found.summary.provider}`,
    verification.ok
      ? `Latency ${verification.latencyMs}ms · Withdrawal-safe: ${!verification.withdrawalEnabled}`
      : verification.error || 'Health test failed'
  );

  return {
    ok: verification.ok,
    connection: updated,
    auditEntry,
    error: verification.error || undefined,
  };
}

export async function rotateBrokerCredentials(params: {
  uid: string;
  connectionId: string;
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
}): Promise<{
  ok: boolean;
  connection?: BrokerConnectionSummary | null;
  auditEntry: AuditLogEntry;
  error?: string;
}> {
  const found = await getUserConnectionWithSecrets(params.uid, params.connectionId);
  if (!found) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'CONNECTION_ROTATED',
      null,
      'Credential rotation failed: connection not found',
      params.connectionId
    );
    return { ok: false, auditEntry, error: 'Connection not found.' };
  }

  const nextSecrets = {
    apiKey: params.apiKey.trim(),
    apiSecret: params.apiSecret.trim(),
    ...(params.passphrase?.trim() ? { passphrase: params.passphrase.trim() } : {}),
  };

  const verification = await verifyBrokerConnection(
    found.summary.provider,
    found.summary.environment,
    nextSecrets
  );

  if (!verification.ok) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'CONNECTION_ROTATED',
      null,
      `Rejected credential rotation for ${found.summary.provider}`,
      verification.error || 'New credentials failed verification.'
    );
    return { ok: false, auditEntry, error: verification.error || 'New credentials failed verification.' };
  }

  const trimmedKey = nextSecrets.apiKey;
  const maskedKeyLast4 = trimmedKey.length <= 4 ? '••••' : `••••${trimmedKey.slice(-4)}`;
  const updated = await updateConnectionRecord(params.uid, params.connectionId, {
    maskedKeyLast4,
    encryptedPayload: encryptBrokerSecrets(nextSecrets),
    permissions: verification.permissions,
    withdrawalEnabled: verification.withdrawalEnabled,
    tradingEnabled: verification.tradingEnabled,
    status: 'CONNECTED',
    lastVerifiedAt: new Date().toISOString(),
    lastHealthLatencyMs: verification.latencyMs,
    lastError: null,
  });

  const auditEntry = await recordServerAudit(
    params.uid,
    'REAL',
    'CONNECTION_ROTATED',
    null,
    `Rotated API credentials for ${found.summary.provider} (${maskedKeyLast4})`,
    `Re-verified permissions (${verification.permissions.join(', ')}) in ${verification.latencyMs}ms.`
  );

  return { ok: true, connection: updated, auditEntry };
}

export async function toggleLiveRealTrading(params: {
  uid: string;
  connectionId: string;
  enabled: boolean;
}): Promise<{
  ok: boolean;
  connection?: BrokerConnectionSummary | null;
  auditEntry: AuditLogEntry;
  error?: string;
}> {
  const found = await getUserConnectionWithSecrets(params.uid, params.connectionId);
  if (!found) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'REAL_MODE_TOGGLED',
      null,
      'Real trading toggle failed: connection not found',
      params.connectionId
    );
    return { ok: false, auditEntry, error: 'Connection not found.' };
  }

  if (params.enabled) {
    if (found.summary.status !== 'CONNECTED' || found.summary.withdrawalEnabled || !found.summary.tradingEnabled) {
      const reason =
        found.summary.withdrawalEnabled
          ? 'Cannot activate live trading: withdrawal permission detected on API key.'
          : !found.summary.tradingEnabled
            ? 'Cannot activate live trading: API key lacks spot trading permission.'
            : 'Cannot activate live trading: connection is not in CONNECTED state.';
      const auditEntry = await recordServerAudit(
        params.uid,
        'REAL',
        'RISK_BLOCKED',
        null,
        'Blocked Real Trading activation',
        reason
      );
      return { ok: false, auditEntry, error: reason };
    }
    // Enforce single active live connection at a time for clarity
    const all = await listUserConnections(params.uid);
    for (const c of all) {
      if (c.id !== params.connectionId && c.realTradingActive) {
        await updateConnectionRecord(params.uid, c.id, { realTradingActive: false });
      }
    }
  }

  const updated = await updateConnectionRecord(params.uid, params.connectionId, {
    realTradingActive: params.enabled,
  });

  const auditEntry = await recordServerAudit(
    params.uid,
    'REAL',
    'REAL_MODE_TOGGLED',
    null,
    `Real broker execution ${params.enabled ? 'ENABLED' : 'DISABLED'} on ${found.summary.provider} (${found.summary.environment})`,
    `Connection ${found.summary.label} (${found.summary.maskedKeyLast4}) set realTradingActive=${params.enabled}.`
  );

  return { ok: true, connection: updated, auditEntry };
}

export async function revokeBrokerConnection(
  uid: string,
  connectionId: string
): Promise<{ ok: boolean; auditEntry: AuditLogEntry }> {
  const found = await getUserConnectionWithSecrets(uid, connectionId);
  const removed = await revokeConnectionRecord(uid, connectionId);
  const auditEntry = await recordServerAudit(
    uid,
    'REAL',
    'CONNECTION_REVOKED',
    null,
    `Revoked broker connection ${found?.summary.provider || connectionId}`,
    removed
      ? `Encrypted credentials permanently scrubbed for ${found?.summary.maskedKeyLast4 || connectionId}.`
      : 'Connection record not found.'
  );
  return { ok: removed, auditEntry };
}

export async function getRealAccountSnapshotForUser(
  uid: string,
  connectionId?: string
): Promise<RealAccountSnapshot> {
  const conn = connectionId
    ? await getUserConnectionWithSecrets(uid, connectionId)
    : await getActiveUserConnectionWithSecrets(uid);

  if (!conn) {
    return {
      connected: false,
      connectionId: null,
      provider: null,
      environment: null,
      realTradingActive: false,
      tradingAllowed: false,
      withdrawalSafe: false,
      shortingEnabled: false,
      marginEnabled: false,
      totalEstimatedUsd: null,
      buyingPowerUsd: null,
      balances: [],
      positions: [],
      openOrders: [],
      recentOrders: [],
      fetchedAt: new Date().toISOString(),
      error: 'No verified broker/exchange connection configured for this account.',
    };
  }

  const snap = await fetchBrokerAccountSnapshot(
    conn.summary.id,
    conn.summary.provider,
    conn.summary.environment,
    conn.summary.realTradingActive,
    conn.secrets
  );

  if (snap.error) {
    await updateConnectionRecord(uid, conn.summary.id, {
      lastError: snap.error,
      status: snap.error.includes('401') || snap.error.includes('403') ? 'ERROR' : conn.summary.status,
    });
  } else {
    await updateConnectionRecord(uid, conn.summary.id, {
      lastError: null,
      lastVerifiedAt: snap.fetchedAt,
      status: 'CONNECTED',
    });
  }

  return snap;
}

function resolveRealOrderIntent(params: {
  side: 'BUY' | 'SELL';
  positionSide?: PositionSide;
  intent?: OrderIntent;
}): { ok: true; intent: OrderIntent; positionSide: PositionSide; exchangeSide: 'BUY' | 'SELL' } | { ok: false; error: string } {
  if (params.intent) {
    const derivedSide = derivePositionSideFromIntent(params.intent);
    const derivedExchange = deriveExchangeSideFromIntent(params.intent);
    if (params.positionSide && params.positionSide !== derivedSide) {
      return {
        ok: false,
        error: `Intent ${params.intent} conflicts with position direction ${params.positionSide}.`,
      };
    }
    if (params.side !== derivedExchange) {
      return {
        ok: false,
        error: `Intent ${params.intent} requires order side ${derivedExchange}, received ${params.side}.`,
      };
    }
    return { ok: true, intent: params.intent, positionSide: derivedSide, exchangeSide: derivedExchange };
  }

  const posSide: PositionSide = params.positionSide || 'LONG';
  if (posSide === 'SHORT') {
    return {
      ok: true,
      intent: params.side === 'SELL' ? 'OPEN_SHORT' : 'CLOSE_SHORT',
      positionSide: 'SHORT',
      exchangeSide: params.side,
    };
  }
  return {
    ok: true,
    intent: params.side === 'BUY' ? 'OPEN_LONG' : 'CLOSE_LONG',
    positionSide: 'LONG',
    exchangeSide: params.side,
  };
}

export async function validateRealTradePrecheck(params: {
  uid: string;
  connectionId?: string;
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  positionSide?: PositionSide;
  intent?: OrderIntent;
  leverage?: number;
  type: OrderType;
  quantity: number;
  limitPrice?: number | null;
  triggerPrice?: number | null;
  ocoTargetPrice?: number | null;
  ocoStopPrice?: number | null;
  riskSettings?: RiskSettings;
}): Promise<{
  ok: boolean;
  error?: string;
  warnings: string[];
  estimatedNotionalUsd: number;
  estimatedPrice: number;
  connection?: BrokerConnectionSummary;
  accountSnapshot?: RealAccountSnapshot;
}> {
  const warnings: string[] = [];
  if (!Number.isFinite(params.quantity) || params.quantity <= 0) {
    return { ok: false, error: 'Order quantity must be positive.', warnings, estimatedNotionalUsd: 0, estimatedPrice: 0 };
  }

  const resolved = resolveRealOrderIntent({
    side: params.side,
    positionSide: params.positionSide,
    intent: params.intent,
  });
  if (!resolved.ok) {
    return { ok: false, error: resolved.error, warnings, estimatedNotionalUsd: 0, estimatedPrice: 0 };
  }
  const { intent, positionSide } = resolved;
  const requestedLeverage = params.leverage !== undefined ? Number(params.leverage) : 1;

  const conn = params.connectionId
    ? await getUserConnectionWithSecrets(params.uid, params.connectionId)
    : await getActiveUserConnectionWithSecrets(params.uid);

  if (!conn) {
    return {
      ok: false,
      error: 'No connected broker/exchange account found. Connect and verify an API key in Account Connections first.',
      warnings,
      estimatedNotionalUsd: 0,
      estimatedPrice: 0,
    };
  }

  if (conn.summary.withdrawalEnabled) {
    return {
      ok: false,
      error: 'Execution blocked: withdrawal permission is enabled on the connected API key.',
      warnings,
      estimatedNotionalUsd: 0,
      estimatedPrice: 0,
      connection: conn.summary,
    };
  }

  if (!conn.summary.tradingEnabled || conn.summary.status !== 'CONNECTED') {
    return {
      ok: false,
      error: 'Execution blocked: broker connection does not have active verified trading permission.',
      warnings,
      estimatedNotionalUsd: 0,
      estimatedPrice: 0,
      connection: conn.summary,
    };
  }

  if (!conn.summary.realTradingActive) {
    return {
      ok: false,
      error: 'Real Trading is currently turned OFF for safety. Enable Live Execution in Account Connections first.',
      warnings,
      estimatedNotionalUsd: 0,
      estimatedPrice: 0,
      connection: conn.summary,
    };
  }

  const feedHealth = marketData.getFeedHealth();
  if (feedHealth.isStale) {
    warnings.push(`Market data feed last updated ${feedHealth.staleAgeSec}s ago.`);
  }

  const ticker = marketData.getTicker(params.symbol);
  if (!ticker || ticker.price <= 0) {
    return {
      ok: false,
      error: 'Live market reference price is unavailable for selected pair.',
      warnings,
      estimatedNotionalUsd: 0,
      estimatedPrice: 0,
      connection: conn.summary,
    };
  }

  const estPrice =
    (params.type === 'LIMIT' || params.type === 'STOP_LIMIT') && params.limitPrice
      ? params.limitPrice
      : (params.type === 'STOP_MARKET' || params.type === 'TAKE_PROFIT') && params.triggerPrice
        ? params.triggerPrice
        : params.type === 'OCO' && params.ocoTargetPrice
          ? params.ocoTargetPrice
          : ticker.price;

  const estimatedNotionalUsd = Number((params.quantity * estPrice).toFixed(2));

  // Verify instrument, shorting, margin, leverage, and order-type capability BEFORE calling broker snapshot/order
  const capability = getInstrumentCapability(conn.summary.provider, params.symbol);
  const capCheck = validateInstrumentCapability({
    capability,
    intent,
    orderType: params.type,
    quantity: params.quantity,
    price: estPrice,
    leverage: requestedLeverage,
  });
  if (!capCheck.ok) {
    return {
      ok: false,
      error: capCheck.error,
      warnings,
      estimatedNotionalUsd,
      estimatedPrice: estPrice,
      connection: conn.summary,
    };
  }

  if (params.riskSettings) {
    const maxCap = Math.min(capability.maxLeverage, params.riskSettings.maxLeverage ?? 5);
    if (requestedLeverage > maxCap) {
      return {
        ok: false,
        error: `Requested leverage (${requestedLeverage}x) exceeds configured Risk Management limit (${maxCap}x).`,
        warnings,
        estimatedNotionalUsd,
        estimatedPrice: estPrice,
        connection: conn.summary,
      };
    }
  }

  const snap = await fetchBrokerAccountSnapshot(
    conn.summary.id,
    conn.summary.provider,
    conn.summary.environment,
    conn.summary.realTradingActive,
    conn.secrets
  );

  if (!snap.connected || snap.error) {
    return {
      ok: false,
      error: snap.error || 'Unable to fetch live broker balances for pre-trade validation.',
      warnings,
      estimatedNotionalUsd,
      estimatedPrice: estPrice,
      connection: conn.summary,
    };
  }

  if (!snap.tradingAllowed) {
    return {
      ok: false,
      error: `Broker account ${conn.summary.provider} currently blocks order placement (tradingAllowed=false).`,
      warnings,
      estimatedNotionalUsd,
      estimatedPrice: estPrice,
      connection: conn.summary,
      accountSnapshot: snap,
    };
  }

  if (positionSide === 'SHORT' && (intent === 'OPEN_SHORT' || intent === 'ADD_SHORT')) {
    if (!snap.shortingEnabled) {
      return {
        ok: false,
        error: `${conn.summary.provider} account snapshot reports short selling disabled (shortingEnabled=false).`,
        warnings,
        estimatedNotionalUsd,
        estimatedPrice: estPrice,
        connection: conn.summary,
        accountSnapshot: snap,
      };
    }
  }

  // Verify live broker buying power / held inventory
  const baseSymbol = params.symbol.split('/')[0].toUpperCase();
  const basePairCompact = params.symbol.replace('/', '').toUpperCase();
  if (intent === 'OPEN_LONG' || intent === 'ADD_LONG') {
    const quoteFree =
      snap.buyingPowerUsd ??
      snap.balances
        .filter((b) => ['USD', 'USDT', 'USDC', 'BUSD', 'FDUSD'].includes(b.asset.toUpperCase()))
        .reduce((acc, b) => acc + b.free, 0);
    if (quoteFree + 1e-6 < estimatedNotionalUsd / Math.max(1, requestedLeverage)) {
      return {
        ok: false,
        error: `Insufficient ${conn.summary.provider} available balance ($${quoteFree.toFixed(2)}) for order notional $${estimatedNotionalUsd.toFixed(2)}.`,
        warnings,
        estimatedNotionalUsd,
        estimatedPrice: estPrice,
        connection: conn.summary,
        accountSnapshot: snap,
      };
    }
  } else if (intent === 'REDUCE_LONG' || intent === 'CLOSE_LONG') {
    const matchingBal = snap.balances.find(
      (b) =>
        b.asset.toUpperCase() === baseSymbol ||
        b.asset.toUpperCase() === basePairCompact ||
        b.asset.toUpperCase() === `${baseSymbol}/USD`
    );
    const matchingPos = snap.positions.find(
      (p) =>
        p.side === 'LONG' &&
        (p.symbol.toUpperCase() === baseSymbol ||
          p.symbol.toUpperCase() === basePairCompact ||
          p.symbol.toUpperCase() === `${baseSymbol}/USD` ||
          p.symbol.toUpperCase() === params.symbol.toUpperCase())
    );
    const freeQty = Math.max(matchingBal?.free ?? 0, matchingPos?.quantity ?? 0);
    if (freeQty + 1e-8 < params.quantity) {
      return {
        ok: false,
        error: `Insufficient ${baseSymbol} spot/long inventory on ${conn.summary.provider} (available ${freeQty.toFixed(6)}, requested ${params.quantity}). Cannot open naked short via spot close.`,
        warnings,
        estimatedNotionalUsd,
        estimatedPrice: estPrice,
        connection: conn.summary,
        accountSnapshot: snap,
      };
    }
  } else if (intent === 'REDUCE_SHORT' || intent === 'CLOSE_SHORT') {
    const shortPos = snap.positions.find(
      (p) =>
        p.side === 'SHORT' &&
        (p.symbol.toUpperCase() === baseSymbol ||
          p.symbol.toUpperCase() === basePairCompact ||
          p.symbol.toUpperCase() === `${baseSymbol}/USD` ||
          p.symbol.toUpperCase() === params.symbol.toUpperCase())
    );
    const heldShort = shortPos?.quantity ?? 0;
    if (heldShort + 1e-8 < params.quantity) {
      return {
        ok: false,
        error: `No matching ${params.symbol} SHORT position on ${conn.summary.provider} sufficient to cover ${params.quantity} (held ${heldShort.toFixed(6)}).`,
        warnings,
        estimatedNotionalUsd,
        estimatedPrice: estPrice,
        connection: conn.summary,
        accountSnapshot: snap,
      };
    }
  }

  if (params.riskSettings && snap.totalEstimatedUsd && snap.totalEstimatedUsd > 0) {
    const exposurePct = (estimatedNotionalUsd / snap.totalEstimatedUsd) * 100;
    if (exposurePct > params.riskSettings.maxPositionExposurePct + 0.01) {
      return {
        ok: false,
        error: `Risk guardrail blocked real order: Order notional ($${estimatedNotionalUsd.toLocaleString()} = ${exposurePct.toFixed(1)}% of connected equity) exceeds max position exposure (${params.riskSettings.maxPositionExposurePct}%).`,
        warnings,
        estimatedNotionalUsd,
        estimatedPrice: estPrice,
        connection: conn.summary,
        accountSnapshot: snap,
      };
    }
  }

  if (conn.summary.environment === 'LIVE') {
    warnings.push(`Submitting LIVE order to ${conn.summary.provider} using real account capital.`);
  }

  return {
    ok: true,
    warnings,
    estimatedNotionalUsd,
    estimatedPrice: estPrice,
    connection: conn.summary,
    accountSnapshot: snap,
  };
}

export async function executeRealBrokerOrder(params: {
  uid: string;
  connectionId?: string;
  clientOrderId: string;
  symbol: TradingPair;
  side: 'BUY' | 'SELL';
  positionSide?: PositionSide;
  intent?: OrderIntent;
  leverage?: number;
  type: OrderType;
  quantity: number;
  limitPrice?: number | null;
  triggerPrice?: number | null;
  ocoTargetPrice?: number | null;
  ocoStopPrice?: number | null;
  confirmedRealMoney: boolean;
  riskSettings?: RiskSettings;
}): Promise<{
  ok: boolean;
  cached?: boolean;
  order?: RealOrderRecord;
  auditEntry: AuditLogEntry;
  error?: string;
}> {
  const idempKey = `${params.uid}:${params.clientOrderId}`;
  const existing = processedRealClientOrderIds.get(idempKey);
  if (existing) {
    return { ok: true, cached: true, order: existing.order, auditEntry: existing.auditEntry };
  }

  if (!params.confirmedRealMoney) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'RISK_BLOCKED',
      params.symbol,
      `Blocked unconfirmed real ${params.side} order`,
      'Explicit real-money order confirmation flag was not supplied.'
    );
    return { ok: false, auditEntry, error: 'Explicit real-money execution confirmation is required.' };
  }

  const precheck = await validateRealTradePrecheck(params);
  if (!precheck.ok || !precheck.connection) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'RISK_BLOCKED',
      params.symbol,
      `Pre-trade guardrail blocked real ${params.intent || params.side} ${params.symbol}`,
      precheck.error || 'Pre-trade validation failed.'
    );
    return { ok: false, auditEntry, error: precheck.error };
  }

  const conn = await getUserConnectionWithSecrets(params.uid, precheck.connection.id);
  if (!conn) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'ORDER_REJECTED',
      params.symbol,
      'Broker connection unavailable during execution',
      precheck.connection.id
    );
    return { ok: false, auditEntry, error: 'Broker connection unavailable.' };
  }

  try {
    const order = await submitBrokerOrder(conn.summary.provider, conn.summary.environment, conn.secrets, {
      symbol: params.symbol,
      side: params.side,
      positionSide: params.positionSide,
      intent: params.intent,
      leverage: params.leverage,
      type: params.type,
      quantity: params.quantity,
      limitPrice: params.limitPrice,
      triggerPrice: params.triggerPrice,
      ocoTargetPrice: params.ocoTargetPrice,
      ocoStopPrice: params.ocoStopPrice,
      clientOrderId: params.clientOrderId,
    });

    if (order.status === 'REJECTED') {
      const msg = order.rejectionReason || 'Broker rejected order execution.';
      const auditEntry = await recordServerAudit(
        params.uid,
        'REAL',
        'ORDER_REJECTED',
        params.symbol,
        `${conn.summary.provider} rejected ${params.intent || params.side} ${params.symbol}`,
        msg
      );
      return { ok: false, order, auditEntry, error: msg };
    }

    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      order.status === 'FILLED' ? 'ORDER_FILLED' : 'ORDER_SUBMITTED',
      params.symbol,
      `${conn.summary.provider} ${params.intent || params.side} ${params.quantity} ${params.symbol} (${params.type}) -> ${order.status}`,
      `OrderId=${order.orderId} · Filled=${order.filledQty}/${order.quantity} · ClientOrderId=${order.clientOrderId} · Env=${conn.summary.environment}`
    );

    processedRealClientOrderIds.set(idempKey, { at: Date.now(), order, auditEntry });
    return { ok: true, order, auditEntry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Broker order rejected.';
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'ORDER_REJECTED',
      params.symbol,
      `Broker rejected real ${params.intent || params.side} ${params.symbol}`,
      msg
    );
    return { ok: false, auditEntry, error: msg };
  }
}

export async function cancelRealBrokerOrder(params: {
  uid: string;
  connectionId?: string;
  orderId: string;
  symbol?: string;
}): Promise<{ ok: boolean; auditEntry: AuditLogEntry; error?: string }> {
  const conn = params.connectionId
    ? await getUserConnectionWithSecrets(params.uid, params.connectionId)
    : await getActiveUserConnectionWithSecrets(params.uid);
  if (!conn) {
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'ORDER_REJECTED',
      params.symbol || null,
      'Real order cancel failed: no active connection',
      params.orderId
    );
    return { ok: false, auditEntry, error: 'No active broker connection found.' };
  }

  try {
    await cancelBrokerOrder(
      conn.summary.provider,
      conn.summary.environment,
      conn.secrets,
      params.orderId,
      params.symbol
    );
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'ORDER_CANCELLED',
      params.symbol || null,
      `Cancelled real order ${params.orderId} on ${conn.summary.provider}`,
      `Symbol=${params.symbol || 'N/A'}`
    );
    return { ok: true, auditEntry };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to cancel real order.';
    const auditEntry = await recordServerAudit(
      params.uid,
      'REAL',
      'ORDER_REJECTED',
      params.symbol || null,
      `Real cancel failed for ${params.orderId}`,
      msg
    );
    return { ok: false, auditEntry, error: msg };
  }
}
