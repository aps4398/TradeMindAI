-- TradeMind AI Quantitative Intelligence Platform - PostgreSQL Schema
-- Compatible with PostgreSQL 15+ (Cloud SQL / RDS / Supabase / Local Postgres)

CREATE TABLE IF NOT EXISTS market_candles (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  candle_time BIGINT NOT NULL,
  open_price DOUBLE PRECISION NOT NULL,
  high_price DOUBLE PRECISION NOT NULL,
  low_price DOUBLE PRECISION NOT NULL,
  close_price DOUBLE PRECISION NOT NULL,
  volume DOUBLE PRECISION NOT NULL,
  data_source TEXT NOT NULL,
  PRIMARY KEY (symbol, timeframe, candle_time)
);

CREATE INDEX IF NOT EXISTS idx_market_candles_lookup
  ON market_candles (symbol, timeframe, candle_time DESC);

CREATE TABLE IF NOT EXISTS model_registry (
  model_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  horizon TEXT NOT NULL,
  version TEXT NOT NULL,
  family TEXT NOT NULL,
  engine_backend TEXT NOT NULL,
  training_period TEXT NOT NULL,
  dataset_info TEXT NOT NULL,
  deterministic_seed BIGINT NOT NULL,
  status TEXT NOT NULL,
  drift_status TEXT NOT NULL,
  validation_metrics JSONB NOT NULL,
  baseline_comparison_pct DOUBLE PRECISION NOT NULL,
  last_trained_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (model_id, symbol, horizon)
);

CREATE TABLE IF NOT EXISTS ml_predictions (
  id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  symbol TEXT NOT NULL,
  horizon TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  seed BIGINT NOT NULL,
  data_source TEXT NOT NULL,
  market_regime TEXT NOT NULL,
  current_price DOUBLE PRECISION NOT NULL,
  forecast_price DOUBLE PRECISION NOT NULL,
  forecast_low DOUBLE PRECISION NOT NULL,
  forecast_high DOUBLE PRECISION NOT NULL,
  expected_change_pct DOUBLE PRECISION NOT NULL,
  bullish_prob DOUBLE PRECISION NOT NULL,
  bearish_prob DOUBLE PRECISION NOT NULL,
  neutral_prob DOUBLE PRECISION NOT NULL,
  model_uncertainty_pct DOUBLE PRECISION NOT NULL,
  volatility_annualized_pct DOUBLE PRECISION NOT NULL,
  forecast_timestamp TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ml_predictions_user
  ON ml_predictions (user_uid, forecast_timestamp DESC);

CREATE TABLE IF NOT EXISTS prediction_outcomes (
  prediction_id TEXT PRIMARY KEY REFERENCES ml_predictions(id) ON DELETE RESTRICT,
  actual_price DOUBLE PRECISION NOT NULL,
  actual_change_pct DOUBLE PRECISION NOT NULL,
  abs_error_usd DOUBLE PRECISION NOT NULL,
  pct_error DOUBLE PRECISION NOT NULL,
  direction_correct BOOLEAN NOT NULL,
  within_interval BOOLEAN NOT NULL,
  brier_score DOUBLE PRECISION NOT NULL,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sentiment_observations (
  id TEXT PRIMARY KEY,
  overall_score DOUBLE PRECISION NOT NULL,
  overall_label TEXT NOT NULL,
  fear_greed_value INTEGER,
  fear_greed_classification TEXT,
  payload JSONB NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS market_anomalies (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  direction TEXT NOT NULL,
  current_price DOUBLE PRECISION NOT NULL,
  metric_label TEXT NOT NULL,
  metric_value DOUBLE PRECISION NOT NULL,
  baseline_value DOUBLE PRECISION NOT NULL,
  z_score DOUBLE PRECISION NOT NULL,
  explanation TEXT NOT NULL,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_market_anomalies_recent
  ON market_anomalies (detected_at DESC, symbol);

CREATE TABLE IF NOT EXISTS ai_signals (
  id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  symbol TEXT NOT NULL,
  horizon TEXT NOT NULL,
  tier TEXT NOT NULL,
  direction TEXT NOT NULL,
  calibrated_confidence_pct DOUBLE PRECISION NOT NULL,
  model_version TEXT NOT NULL,
  paper_execution_status TEXT NOT NULL DEFAULT 'NONE',
  executed_order_id TEXT,
  payload JSONB NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS strategy_experiments (
  id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  strategy_type TEXT NOT NULL,
  objective TEXT NOT NULL,
  out_of_sample_sharpe DOUBLE PRECISION NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS monte_carlo_simulations (
  id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  symbol TEXT NOT NULL,
  num_simulations INTEGER NOT NULL,
  horizon_days INTEGER NOT NULL,
  median_final_value DOUBLE PRECISION NOT NULL,
  p5_final_value DOUBLE PRECISION NOT NULL,
  p95_final_value DOUBLE PRECISION NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS broker_connections (
  id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  provider TEXT NOT NULL,
  environment TEXT NOT NULL,
  label TEXT NOT NULL,
  masked_key_last4 TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  permissions JSONB NOT NULL,
  withdrawal_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  trading_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL,
  real_trading_active BOOLEAN NOT NULL DEFAULT FALSE,
  last_verified_at TIMESTAMPTZ,
  last_health_latency_ms INTEGER,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_broker_connections_user
  ON broker_connections (user_uid, updated_at DESC);

CREATE TABLE IF NOT EXISTS trading_audit_logs (
  id TEXT PRIMARY KEY,
  user_uid TEXT NOT NULL,
  mode TEXT NOT NULL,
  event_type TEXT NOT NULL,
  symbol TEXT,
  summary TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trading_audit_logs_user
  ON trading_audit_logs (user_uid, created_at DESC);

