import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import type {
  AISignalRecord,
  AuditLogEntry,
  BrokerConnectionEnvironment,
  BrokerConnectionStatus,
  BrokerProviderId,
  Candle,
  DataSource,
  MarketAnomaly,
  MarketSentimentSnapshot,
  ModelRegistryEntry,
  MonteCarloResult,
  PricePredictionRecord,
  StrategyExperimentResult,
  Timeframe,
  TradingPair,
} from '../shared/types.ts';

export interface PostgresVaultRecord {
  id: string;
  uid: string;
  provider: BrokerProviderId;
  environment: BrokerConnectionEnvironment;
  label: string;
  maskedKeyLast4: string;
  encryptedPayload: string;
  permissions: string[];
  withdrawalEnabled: boolean;
  tradingEnabled: boolean;
  status: BrokerConnectionStatus;
  realTradingActive: boolean;
  lastVerifiedAt: string | null;
  lastHealthLatencyMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

class QuantPersistenceStore {
  private pool: Pool | null = null;
  private pgReady = false;

  public async init(): Promise<void> {
    const dbUrl = process.env.DATABASE_URL?.trim();
    if (!dbUrl) {
      return;
    }

    try {
      this.pool = new Pool({
        connectionString: dbUrl,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
      });
      const schemaPath = path.resolve(process.cwd(), 'db', 'schema.sql');
      if (fs.existsSync(schemaPath)) {
        const sql = fs.readFileSync(schemaPath, 'utf8');
        await this.pool.query(sql);
      }
      this.pgReady = true;
      console.log('[QUANT_DB] Connected to PostgreSQL and verified schema.');
    } catch (err) {
      console.error(
        '[QUANT_DB] PostgreSQL unavailable, using Firestore + runtime cache:',
        err instanceof Error ? err.message : err
      );
      this.pgReady = false;
    }
  }

  public isPostgresActive(): boolean {
    return this.pgReady && this.pool !== null;
  }

  public async saveCandles(
    symbol: TradingPair,
    timeframe: Timeframe,
    candles: Candle[],
    dataSource: DataSource
  ): Promise<void> {
    if (!this.isPostgresActive() || !this.pool || candles.length === 0) return;
    try {
      const recent = candles.slice(-120);
      for (const c of recent) {
        await this.pool.query(
          `INSERT INTO market_candles (symbol, timeframe, candle_time, open_price, high_price, low_price, close_price, volume, data_source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (symbol, timeframe, candle_time) DO UPDATE SET
             open_price = EXCLUDED.open_price,
             high_price = EXCLUDED.high_price,
             low_price = EXCLUDED.low_price,
             close_price = EXCLUDED.close_price,
             volume = EXCLUDED.volume,
             data_source = EXCLUDED.data_source`,
          [symbol, timeframe, c.time, c.open, c.high, c.low, c.close, c.volume, dataSource]
        );
      }
    } catch {
      // Non-fatal persistence safeguard
    }
  }

  public async saveModelRegistry(
    symbol: TradingPair,
    horizon: string,
    entries: ModelRegistryEntry[]
  ): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    try {
      for (const m of entries) {
        await this.pool.query(
          `INSERT INTO model_registry (model_id, symbol, horizon, version, family, engine_backend, training_period, dataset_info, deterministic_seed, status, drift_status, validation_metrics, baseline_comparison_pct, last_trained_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14)
           ON CONFLICT (model_id, symbol, horizon) DO UPDATE SET
             version = EXCLUDED.version,
             engine_backend = EXCLUDED.engine_backend,
             validation_metrics = EXCLUDED.validation_metrics,
             drift_status = EXCLUDED.drift_status,
             baseline_comparison_pct = EXCLUDED.baseline_comparison_pct,
             last_trained_at = EXCLUDED.last_trained_at`,
          [
            m.id,
            symbol,
            horizon,
            m.version,
            m.family,
            m.engineBackend,
            m.trainingPeriod,
            m.datasetInfo,
            m.deterministicSeed,
            m.status,
            m.driftStatus,
            JSON.stringify(m.validationMetrics),
            m.baselineComparisonPct,
            m.lastTrainingDate,
          ]
        );
      }
    } catch {
      // Non-fatal
    }
  }

  public async savePrediction(uid: string, pred: PricePredictionRecord): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    try {
      await this.pool.query(
        `INSERT INTO ml_predictions (id, user_uid, symbol, horizon, model_id, model_version, seed, data_source, market_regime, current_price, forecast_price, forecast_low, forecast_high, expected_change_pct, bullish_prob, bearish_prob, neutral_prob, model_uncertainty_pct, volatility_annualized_pct, forecast_timestamp, expires_at, status, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [
          pred.id,
          uid,
          pred.symbol,
          pred.horizon,
          pred.modelId,
          pred.modelVersion,
          pred.seed,
          pred.dataSource,
          pred.marketRegime,
          pred.currentPrice,
          pred.forecastPrice,
          pred.forecastLow,
          pred.forecastHigh,
          pred.expectedChangePct,
          pred.bullishProb,
          pred.bearishProb,
          pred.neutralProb,
          pred.modelUncertaintyPct,
          pred.volatilityAnnualizedPct,
          pred.forecastTimestamp,
          pred.expiresAt,
          pred.status,
          JSON.stringify(pred),
        ]
      );
    } catch {
      // Non-fatal
    }
  }

  public async savePredictionOutcome(pred: PricePredictionRecord): Promise<void> {
    if (!this.isPostgresActive() || !this.pool || pred.status !== 'EVALUATED') return;
    try {
      await this.pool.query(
        `UPDATE ml_predictions SET status = 'EVALUATED' WHERE id = $1`,
        [pred.id]
      );
      await this.pool.query(
        `INSERT INTO prediction_outcomes (prediction_id, actual_price, actual_change_pct, abs_error_usd, pct_error, direction_correct, within_interval, brier_score, evaluated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (prediction_id) DO NOTHING`,
        [
          pred.id,
          pred.actualPrice,
          pred.actualChangePct,
          pred.absErrorUsd,
          pred.pctError,
          pred.directionCorrect,
          pred.withinInterval,
          pred.brierScore,
          pred.evaluatedAt,
        ]
      );
    } catch {
      // Non-fatal
    }
  }

  public async saveSentiment(snapshot: MarketSentimentSnapshot): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    try {
      const id = `sent_${Date.now()}`;
      await this.pool.query(
        `INSERT INTO sentiment_observations (id, overall_score, overall_label, fear_greed_value, fear_greed_classification, payload, fetched_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [
          id,
          snapshot.overallScore,
          snapshot.overallLabel,
          snapshot.fearGreedCurrent?.value ?? null,
          snapshot.fearGreedCurrent?.classification ?? null,
          JSON.stringify(snapshot),
          snapshot.fetchedAt,
        ]
      );
    } catch {
      // Non-fatal
    }
  }

  public async saveAnomalies(anomalies: MarketAnomaly[]): Promise<void> {
    if (!this.isPostgresActive() || !this.pool || anomalies.length === 0) return;
    try {
      for (const a of anomalies.slice(0, 12)) {
        await this.pool.query(
          `INSERT INTO market_anomalies (id, symbol, category, severity, direction, current_price, metric_label, metric_value, baseline_value, z_score, explanation, detected_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (id) DO NOTHING`,
          [
            a.id,
            a.symbol,
            a.category,
            a.severity,
            a.direction,
            a.currentPrice,
            a.metricLabel,
            a.metricValue,
            a.baselineValue,
            a.zScore,
            a.explanation,
            a.detectedAt,
          ]
        );
      }
    } catch {
      // Non-fatal
    }
  }

  public async saveSignal(uid: string, signal: AISignalRecord): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    try {
      await this.pool.query(
        `INSERT INTO ai_signals (id, user_uid, symbol, horizon, tier, direction, calibrated_confidence_pct, model_version, paper_execution_status, executed_order_id, payload, generated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
         ON CONFLICT (id) DO UPDATE SET
           paper_execution_status = EXCLUDED.paper_execution_status,
           executed_order_id = EXCLUDED.executed_order_id`,
        [
          signal.id,
          uid,
          signal.symbol,
          signal.horizon,
          signal.tier,
          signal.direction,
          signal.calibratedConfidencePct,
          signal.modelVersion,
          signal.paperExecutionStatus,
          signal.executedOrderId,
          JSON.stringify(signal),
          signal.generatedAt,
        ]
      );
    } catch {
      // Non-fatal
    }
  }

  public async saveStrategyExperiment(
    uid: string,
    exp: StrategyExperimentResult
  ): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    try {
      await this.pool.query(
        `INSERT INTO strategy_experiments (id, user_uid, symbol, timeframe, strategy_type, objective, out_of_sample_sharpe, payload, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          exp.id,
          uid,
          exp.symbol,
          exp.timeframe,
          exp.strategyType,
          exp.objective,
          exp.bestCandidate.outOfSampleSharpe,
          JSON.stringify(exp),
          exp.createdAt,
        ]
      );
    } catch {
      // Non-fatal
    }
  }

  public async saveMonteCarlo(uid: string, sim: MonteCarloResult): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    try {
      await this.pool.query(
        `INSERT INTO monte_carlo_simulations (id, user_uid, symbol, num_simulations, horizon_days, median_final_value, p5_final_value, p95_final_value, payload, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
         ON CONFLICT (id) DO NOTHING`,
        [
          sim.id,
          uid,
          sim.symbol,
          sim.numSimulations,
          sim.horizonDays,
          sim.medianFinalValue,
          sim.p5FinalValue,
          sim.p95FinalValue,
          JSON.stringify(sim),
          sim.createdAt,
        ]
      );
    } catch {
      // Non-fatal
    }
  }

  public async upsertBrokerConnection(rec: PostgresVaultRecord): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    await this.pool.query(
      `INSERT INTO broker_connections (
        id, user_uid, provider, environment, label, masked_key_last4, encrypted_payload,
        permissions, withdrawal_enabled, trading_enabled, status, real_trading_active,
        last_verified_at, last_health_latency_ms, last_error, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      ON CONFLICT (id) DO UPDATE SET
        label = EXCLUDED.label,
        masked_key_last4 = EXCLUDED.masked_key_last4,
        encrypted_payload = EXCLUDED.encrypted_payload,
        permissions = EXCLUDED.permissions,
        withdrawal_enabled = EXCLUDED.withdrawal_enabled,
        trading_enabled = EXCLUDED.trading_enabled,
        status = EXCLUDED.status,
        real_trading_active = EXCLUDED.real_trading_active,
        last_verified_at = EXCLUDED.last_verified_at,
        last_health_latency_ms = EXCLUDED.last_health_latency_ms,
        last_error = EXCLUDED.last_error,
        updated_at = EXCLUDED.updated_at`,
      [
        rec.id,
        rec.uid,
        rec.provider,
        rec.environment,
        rec.label,
        rec.maskedKeyLast4,
        rec.encryptedPayload,
        JSON.stringify(rec.permissions),
        rec.withdrawalEnabled,
        rec.tradingEnabled,
        rec.status,
        rec.realTradingActive,
        rec.lastVerifiedAt,
        rec.lastHealthLatencyMs,
        rec.lastError,
        rec.createdAt,
        rec.updatedAt,
      ]
    );
  }

  public async listBrokerConnections(uid: string): Promise<PostgresVaultRecord[]> {
    if (!this.isPostgresActive() || !this.pool) return [];
    const { rows } = await this.pool.query(
      `SELECT * FROM broker_connections WHERE user_uid = $1 AND status <> 'REVOKED' ORDER BY updated_at DESC`,
      [uid]
    );
    return rows.map((r) => ({
      id: String(r.id),
      uid: String(r.user_uid),
      provider: r.provider as BrokerProviderId,
      environment: r.environment as BrokerConnectionEnvironment,
      label: String(r.label),
      maskedKeyLast4: String(r.masked_key_last4),
      encryptedPayload: String(r.encrypted_payload),
      permissions: Array.isArray(r.permissions) ? (r.permissions as string[]) : [],
      withdrawalEnabled: Boolean(r.withdrawal_enabled),
      tradingEnabled: Boolean(r.trading_enabled),
      status: r.status as BrokerConnectionStatus,
      realTradingActive: Boolean(r.real_trading_active),
      lastVerifiedAt: r.last_verified_at ? new Date(String(r.last_verified_at)).toISOString() : null,
      lastHealthLatencyMs: r.last_health_latency_ms !== null ? Number(r.last_health_latency_ms) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    }));
  }

  public async getBrokerConnection(uid: string, id: string): Promise<PostgresVaultRecord | null> {
    const all = await this.listBrokerConnections(uid);
    return all.find((c) => c.id === id) || null;
  }

  public async deleteBrokerConnection(uid: string, id: string): Promise<boolean> {
    if (!this.isPostgresActive() || !this.pool) return false;
    const res = await this.pool.query(
      `DELETE FROM broker_connections WHERE id = $1 AND user_uid = $2`,
      [id, uid]
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async saveAuditLog(uid: string, entry: AuditLogEntry): Promise<void> {
    if (!this.isPostgresActive() || !this.pool) return;
    try {
      await this.pool.query(
        `INSERT INTO trading_audit_logs (id, user_uid, mode, event_type, symbol, summary, details, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO NOTHING`,
        [entry.id, uid, entry.mode, entry.eventType, entry.symbol, entry.summary, entry.details, entry.createdAt]
      );
    } catch {
      // Non-fatal
    }
  }

  public async listAuditLogs(uid: string, limitCount = 80): Promise<AuditLogEntry[]> {
    if (!this.isPostgresActive() || !this.pool) return [];
    try {
      const { rows } = await this.pool.query(
        `SELECT * FROM trading_audit_logs WHERE user_uid = $1 ORDER BY created_at DESC LIMIT $2`,
        [uid, limitCount]
      );
      return rows.map((r) => ({
        id: String(r.id),
        uid: String(r.user_uid),
        mode: r.mode === 'REAL' ? 'REAL' : 'DEMO',
        eventType: r.event_type as AuditLogEntry['eventType'],
        symbol: r.symbol ? String(r.symbol) : null,
        summary: String(r.summary),
        details: String(r.details),
        createdAt: new Date(String(r.created_at)).toISOString(),
      }));
    } catch {
      return [];
    }
  }
}

export const quantStore = new QuantPersistenceStore();
