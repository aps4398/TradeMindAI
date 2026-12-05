import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BrokerConnectionEnvironment,
  BrokerConnectionStatus,
  BrokerConnectionSummary,
  BrokerProviderId,
} from '../shared/types.ts';
import { quantStore } from './quantStore.ts';

export interface DecryptedBrokerSecret {
  apiKey: string;
  apiSecret: string;
  passphrase?: string;
}

interface StoredVaultRecord extends BrokerConnectionSummary {
  encryptedPayload: string;
}

const VAULT_FILE_PATH = path.resolve(process.cwd(), '.trademind_vault.json');
const RUNTIME_KEY_PATH = path.resolve(process.cwd(), '.trademind_vault_key');

let cachedKeyBuffer: Buffer | null = null;
let keyConfiguredViaEnv = false;

function getMasterKey(): { key: Buffer; configuredViaEnv: boolean } {
  const envRaw = process.env.VAULT_MASTER_KEY?.trim();
  if (envRaw && envRaw.length >= 16) {
    keyConfiguredViaEnv = true;
    cachedKeyBuffer = crypto.createHash('sha256').update(envRaw, 'utf8').digest();
    return { key: cachedKeyBuffer, configuredViaEnv: true };
  }

  keyConfiguredViaEnv = false;
  if (cachedKeyBuffer) {
    return { key: cachedKeyBuffer, configuredViaEnv: false };
  }

  // Persist a local 0600 dev key so dev server restarts keep existing dev vault entries readable
  try {
    if (fs.existsSync(RUNTIME_KEY_PATH)) {
      const hex = fs.readFileSync(RUNTIME_KEY_PATH, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedKeyBuffer = Buffer.from(hex, 'hex');
        return { key: cachedKeyBuffer, configuredViaEnv: false };
      }
    }
    const fresh = crypto.randomBytes(32);
    fs.writeFileSync(RUNTIME_KEY_PATH, fresh.toString('hex'), { mode: 0o600 });
    cachedKeyBuffer = fresh;
    return { key: fresh, configuredViaEnv: false };
  } catch {
    cachedKeyBuffer = crypto.randomBytes(32);
    return { key: cachedKeyBuffer, configuredViaEnv: false };
  }
}

export function isVaultKeyConfiguredViaEnv(): boolean {
  getMasterKey();
  return keyConfiguredViaEnv;
}

export function encryptBrokerSecrets(secret: DecryptedBrokerSecret): string {
  const { key } = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(secret);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptBrokerSecrets(encryptedPayload: string): DecryptedBrokerSecret {
  const parts = encryptedPayload.split('.');
  if (parts.length !== 3) {
    throw new Error('Corrupted encrypted credential payload.');
  }
  const { key } = getMasterKey();
  const iv = Buffer.from(parts[0], 'base64');
  const tag = Buffer.from(parts[1], 'base64');
  const data = Buffer.from(parts[2], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  return JSON.parse(decrypted) as DecryptedBrokerSecret;
}

function maskKeyLast4(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

function readLocalVaultRecords(): StoredVaultRecord[] {
  try {
    if (!fs.existsSync(VAULT_FILE_PATH)) return [];
    const raw = fs.readFileSync(VAULT_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as StoredVaultRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalVaultRecords(records: StoredVaultRecord[]): void {
  fs.writeFileSync(VAULT_FILE_PATH, JSON.stringify(records, null, 2), { mode: 0o600 });
}

function toSummary(rec: StoredVaultRecord): BrokerConnectionSummary {
  const { encryptedPayload: _hidden, ...summary } = rec;
  void _hidden;
  return summary;
}

export async function listUserConnections(uid: string): Promise<BrokerConnectionSummary[]> {
  if (quantStore.isPostgresActive()) {
    const rows = await quantStore.listBrokerConnections(uid);
    return rows.map(toSummary);
  }
  return readLocalVaultRecords()
    .filter((r) => r.uid === uid && r.status !== 'REVOKED')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(toSummary);
}

export async function getUserConnectionWithSecrets(
  uid: string,
  connectionId: string
): Promise<{ summary: BrokerConnectionSummary; secrets: DecryptedBrokerSecret } | null> {
  let rec: StoredVaultRecord | null = null;
  if (quantStore.isPostgresActive()) {
    rec = await quantStore.getBrokerConnection(uid, connectionId);
  } else {
    rec =
      readLocalVaultRecords().find(
        (r) => r.id === connectionId && r.uid === uid && r.status !== 'REVOKED'
      ) || null;
  }
  if (!rec || rec.status === 'REVOKED') return null;
  const secrets = decryptBrokerSecrets(rec.encryptedPayload);
  return { summary: toSummary(rec), secrets };
}

export async function getActiveUserConnectionWithSecrets(
  uid: string
): Promise<{ summary: BrokerConnectionSummary; secrets: DecryptedBrokerSecret } | null> {
  const all = await listUserConnections(uid);
  const preferred =
    all.find((c) => c.realTradingActive && c.status === 'CONNECTED' && !c.withdrawalEnabled) ||
    all.find((c) => c.status === 'CONNECTED' && !c.withdrawalEnabled) ||
    all[0];
  if (!preferred) return null;
  return getUserConnectionWithSecrets(uid, preferred.id);
}

export async function saveNewConnection(params: {
  uid: string;
  provider: BrokerProviderId;
  environment: BrokerConnectionEnvironment;
  label: string;
  secrets: DecryptedBrokerSecret;
  permissions: string[];
  withdrawalEnabled: boolean;
  tradingEnabled: boolean;
  status: BrokerConnectionStatus;
  lastHealthLatencyMs: number | null;
  lastError: string | null;
}): Promise<BrokerConnectionSummary> {
  const now = new Date().toISOString();
  const id = `conn_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const record: StoredVaultRecord = {
    id,
    uid: params.uid,
    provider: params.provider,
    environment: params.environment,
    label: params.label.slice(0, 64),
    maskedKeyLast4: maskKeyLast4(params.secrets.apiKey),
    encryptedPayload: encryptBrokerSecrets(params.secrets),
    permissions: params.permissions,
    withdrawalEnabled: params.withdrawalEnabled,
    tradingEnabled: params.tradingEnabled,
    status: params.status,
    realTradingActive: false, // Always disabled on creation until user explicitly toggles Real Trading
    lastVerifiedAt: now,
    lastHealthLatencyMs: params.lastHealthLatencyMs,
    lastError: params.lastError,
    createdAt: now,
    updatedAt: now,
  };

  if (quantStore.isPostgresActive()) {
    await quantStore.upsertBrokerConnection(record);
  } else {
    const records = readLocalVaultRecords();
    records.push(record);
    writeLocalVaultRecords(records);
  }

  return toSummary(record);
}

export async function updateConnectionRecord(
  uid: string,
  connectionId: string,
  patch: Partial<
    Pick<
      StoredVaultRecord,
      | 'permissions'
      | 'withdrawalEnabled'
      | 'tradingEnabled'
      | 'status'
      | 'realTradingActive'
      | 'lastVerifiedAt'
      | 'lastHealthLatencyMs'
      | 'lastError'
      | 'maskedKeyLast4'
      | 'encryptedPayload'
      | 'label'
    >
  >
): Promise<BrokerConnectionSummary | null> {
  const now = new Date().toISOString();
  if (quantStore.isPostgresActive()) {
    const existing = await quantStore.getBrokerConnection(uid, connectionId);
    if (!existing) return null;
    const next: StoredVaultRecord = {
      ...existing,
      ...patch,
      updatedAt: now,
    };
    await quantStore.upsertBrokerConnection(next);
    return toSummary(next);
  }

  const records = readLocalVaultRecords();
  const idx = records.findIndex((r) => r.id === connectionId && r.uid === uid);
  if (idx < 0) return null;
  const next: StoredVaultRecord = {
    ...records[idx],
    ...patch,
    updatedAt: now,
  };
  records[idx] = next;
  writeLocalVaultRecords(records);
  return toSummary(next);
}

export async function revokeConnectionRecord(uid: string, connectionId: string): Promise<boolean> {
  if (quantStore.isPostgresActive()) {
    return quantStore.deleteBrokerConnection(uid, connectionId);
  }
  const records = readLocalVaultRecords();
  const filtered = records.filter((r) => !(r.id === connectionId && r.uid === uid));
  if (filtered.length === records.length) return false;
  writeLocalVaultRecords(filtered);
  return true;
}
