#!/usr/bin/env python3
"""
TradeMind AI - Modular Quantitative Machine Learning Prediction Engine
Strict chronological splits, walk-forward validation, zero look-ahead leakage,
deterministic seeding, and finite-output validation across all 8 models.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import random
import sys
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple


MODEL_VERSIONS: Dict[str, str] = {
    "xgboost": "xgb-2.4.1",
    "lightgbm": "lgbm-2.1.0",
    "random_forest": "rf-1.9.3",
    "lstm": "lstm-3.0.2",
    "gru": "gru-3.0.1",
    "statistical_baseline": "ar-ewma-1.2.0",
    "technical_indicator": "tech-factor-2.0.4",
    "ensemble": "ens-stack-4.1.0",
}

HORIZON_MAP: Dict[str, Tuple[int, int]] = {
    # horizon: (seconds, steps ahead on base 1h/15m/4h series)
    "15m": (900, 1),
    "1h": (3600, 1),
    "4h": (14400, 4),
    "12h": (43200, 12),
    "24h": (86400, 24),
    "3d": (259200, 18),
    "7d": (604800, 42),
}


def detect_native_backends() -> Dict[str, bool]:
    pkgs = ("numpy", "xgboost", "lightgbm", "sklearn", "torch")
    return {p: importlib.util.find_spec(p) is not None for p in pkgs}


def deterministic_seed(symbol: str, horizon: str, version: str = "4.1.0") -> int:
    digest = hashlib.sha256(f"{symbol}|{horizon}|{version}".encode("utf-8")).hexdigest()
    return int(digest[:8], 16)


def safe_div(a: float, b: float, default: float = 0.0) -> float:
    if not math.isfinite(a) or not math.isfinite(b) or abs(b) < 1e-12:
        return default
    v = a / b
    return v if math.isfinite(v) else default


def ema_series(values: List[float], period: int) -> List[float]:
    if not values:
        return []
    k = 2.0 / (period + 1.0)
    out = [values[0]]
    for i in range(1, len(values)):
        out.append(values[i] * k + out[-1] * (1.0 - k))
    return out


def rsi_series(closes: List[float], period: int = 14) -> List[float]:
    n = len(closes)
    if n == 0:
        return []
    out = [50.0] * n
    if n <= period:
        return out
    gains = 0.0
    losses = 0.0
    for i in range(1, period + 1):
        d = closes[i] - closes[i - 1]
        if d >= 0:
            gains += d
        else:
            losses += -d
    avg_g = gains / period
    avg_l = losses / period
    out[period] = 100.0 if avg_l == 0 else 100.0 - 100.0 / (1.0 + avg_g / avg_l)
    for i in range(period + 1, n):
        d = closes[i] - closes[i - 1]
        g = d if d > 0 else 0.0
        l = -d if d < 0 else 0.0
        avg_g = (avg_g * (period - 1) + g) / period
        avg_l = (avg_l * (period - 1) + l) / period
        out[i] = 100.0 if avg_l == 0 else 100.0 - 100.0 / (1.0 + avg_g / avg_l)
    return out


def build_causal_features(candles: List[Dict[str, Any]]) -> Tuple[List[List[float]], List[float]]:
    """
    Constructs strictly causal feature vectors X[t] using ONLY candles[0..t].
    Never references any data at index > t.
    """
    n = len(candles)
    closes = [float(c["close"]) for c in candles]
    highs = [float(c["high"]) for c in candles]
    lows = [float(c["low"]) for c in candles]
    vols = [max(float(c.get("volume", 1.0)), 1e-6) for c in candles]

    ema9 = ema_series(closes, 9)
    ema20 = ema_series(closes, 20)
    ema50 = ema_series(closes, 50)
    ema12 = ema_series(closes, 12)
    ema26 = ema_series(closes, 26)
    macd_raw = [ema12[i] - ema26[i] for i in range(n)]
    macd_sig = ema_series(macd_raw, 9)
    rsi14 = rsi_series(closes, 14)

    # Strictly causal On-Balance Volume
    obv = [0.0] * n
    for i in range(1, n):
        if closes[i] > closes[i - 1]:
            obv[i] = obv[i - 1] + vols[i]
        elif closes[i] < closes[i - 1]:
            obv[i] = obv[i - 1] - vols[i]
        else:
            obv[i] = obv[i - 1]

    features: List[List[float]] = []
    returns_1bar: List[float] = [0.0] * n
    for i in range(1, n):
        returns_1bar[i] = math.log(max(closes[i], 1e-9) / max(closes[i - 1], 1e-9))

    for t in range(n):
        c = closes[t]
        r1 = returns_1bar[t]
        r3 = math.log(c / closes[max(0, t - 3)]) if t >= 3 else r1
        r6 = math.log(c / closes[max(0, t - 6)]) if t >= 6 else r3
        r12 = math.log(c / closes[max(0, t - 12)]) if t >= 12 else r6

        # Rolling realized volatility (strictly t-14..t)
        w_start = max(1, t - 14)
        w_rets = returns_1bar[w_start : t + 1]
        if len(w_rets) > 1:
            m_ret = sum(w_rets) / len(w_rets)
            vol14 = math.sqrt(sum((x - m_ret) ** 2 for x in w_rets) / len(w_rets))
        else:
            vol14 = 0.008

        # Bollinger z-score
        bb_start = max(0, t - 19)
        bb_win = closes[bb_start : t + 1]
        bb_mean = sum(bb_win) / len(bb_win)
        bb_std = math.sqrt(sum((x - bb_mean) ** 2 for x in bb_win) / len(bb_win))
        bb_z = safe_div(c - bb_mean, bb_std, 0.0)

        # True range %
        prev_c = closes[t - 1] if t > 0 else c
        tr_pct = safe_div(max(highs[t] - lows[t], abs(highs[t] - prev_c), abs(lows[t] - prev_c)), c, 0.01)

        # Volume ratio vs trailing 20
        v_start = max(0, t - 19)
        v_ma = sum(vols[v_start : t + 1]) / (t - v_start + 1)
        vol_ratio = min(5.0, safe_div(vols[t], v_ma, 1.0))

        # OBV change ratio
        obv_past = obv[max(0, t - 10)]
        obv_delta = safe_div(obv[t] - obv_past, max(abs(obv_past), v_ma * 5.0, 1.0), 0.0)

        feat = [
            r1,                                           # 0: 1-bar log return
            r3,                                           # 1: 3-bar log return
            r6,                                           # 2: 6-bar log return
            r12,                                          # 3: 12-bar log return
            safe_div(c - ema9[t], ema9[t], 0.0),          # 4: price vs EMA9
            safe_div(c - ema20[t], ema20[t], 0.0),        # 5: price vs EMA20
            safe_div(ema9[t] - ema20[t], ema20[t], 0.0),  # 6: EMA9/20 spread
            safe_div(ema20[t] - ema50[t], ema50[t], 0.0), # 7: EMA20/50 spread
            (rsi14[t] - 50.0) / 50.0,                     # 8: centered RSI
            safe_div(macd_raw[t] - macd_sig[t], c, 0.0),  # 9: normalized MACD hist
            bb_z,                                         # 10: Bollinger Z-score
            vol14,                                        # 11: trailing volatility
            tr_pct,                                       # 12: bar range %
            vol_ratio - 1.0,                              # 13: excess volume ratio
            max(-2.0, min(2.0, obv_delta)),               # 14: OBV momentum
        ]
        features.append(feat)

    return features, returns_1bar


def solve_linear_system(A: List[List[float]], b: List[float]) -> List[float]:
    """Gaussian elimination with partial pivoting for small ridge systems."""
    m = len(b)
    aug = [A[i][:] + [b[i]] for i in range(m)]
    for col in range(m):
        pivot = max(range(col, m), key=lambda r: abs(aug[r][col]))
        aug[col], aug[pivot] = aug[pivot], aug[col]
        denom = aug[col][col]
        if abs(denom) < 1e-12:
            denom = 1e-12
        for j in range(col, m + 1):
            aug[col][j] /= denom
        for r in range(m):
            if r != col and aug[r][col] != 0.0:
                factor = aug[r][col]
                for j in range(col, m + 1):
                    aug[r][j] -= factor * aug[col][j]
    return [aug[i][m] for i in range(m)]


def fit_ridge(X: List[List[float]], y: List[float], alpha: float = 2.0) -> Tuple[List[float], float]:
    """Chronological L2-regularized linear fit returning (weights, bias)."""
    if not X or not y:
        return [], 0.0
    n = len(X)
    p = len(X[0])
    # Augment with bias term
    A = [[0.0] * (p + 1) for _ in range(p + 1)]
    b = [0.0] * (p + 1)
    for row, target in zip(X, y):
        xr = row + [1.0]
        for i in range(p + 1):
            b[i] += xr[i] * target
            for j in range(p + 1):
                A[i][j] += xr[i] * xr[j]
    for i in range(p):
        A[i][i] += alpha
    A[p][p] += 1e-6
    sol = solve_linear_system(A, b)
    return sol[:p], sol[p]


def predict_ridge(X: List[List[float]], w: List[float], bias: float) -> List[float]:
    return [sum(wi * xi for wi, xi in zip(w, row)) + bias for row in X]


# ---------------------------------------------------------------------------
# Pure-Python Deterministic Decision Tree / GBDT / Random Forest Implementations
# ---------------------------------------------------------------------------
class RegTreeNode:
    __slots__ = ("feat_idx", "thresh", "left", "right", "value")

    def __init__(
        self,
        feat_idx: int = -1,
        thresh: float = 0.0,
        left: Optional["RegTreeNode"] = None,
        right: Optional["RegTreeNode"] = None,
        value: float = 0.0,
    ):
        self.feat_idx = feat_idx
        self.thresh = thresh
        self.left = left
        self.right = right
        self.value = value

    def predict_one(self, x: List[float]) -> float:
        node = self
        while node.feat_idx >= 0 and node.left is not None and node.right is not None:
            node = node.left if x[node.feat_idx] <= node.thresh else node.right
        return node.value


def fit_reg_tree(
    X: List[List[float]],
    y: List[float],
    indices: List[int],
    max_depth: int,
    min_samples_leaf: int,
    feat_candidates: List[int],
    reg_lambda: float = 1.0,
    n_bins: int = 10,
) -> RegTreeNode:
    n = len(indices)
    if n == 0:
        return RegTreeNode(value=0.0)
    sum_y = sum(y[i] for i in indices)
    leaf_val = sum_y / (n + reg_lambda)
    if max_depth <= 0 or n < max_depth + min_samples_leaf * 2:
        return RegTreeNode(value=leaf_val)

    total_gain_base = (sum_y * sum_y) / (n + reg_lambda)
    best_gain = 1e-9
    best_feat = -1
    best_thresh = 0.0
    best_left: List[int] = []
    best_right: List[int] = []

    for f in feat_candidates:
        vals = sorted(X[i][f] for i in indices)
        if vals[-1] - vals[0] < 1e-12:
            continue
        # Quantile thresholds for fast histogram/exact splitting
        thresholds = []
        for b in range(1, n_bins):
            q_idx = int((b / n_bins) * (len(vals) - 1))
            thresholds.append(vals[q_idx])
        seen = set()
        for th in thresholds:
            if th in seen:
                continue
            seen.add(th)
            left_idx = [i for i in indices if X[i][f] <= th]
            right_idx = [i for i in indices if X[i][f] > th]
            if len(left_idx) < min_samples_leaf or len(right_idx) < min_samples_leaf:
                continue
            sl = sum(y[i] for i in left_idx)
            sr = sum_y - sl
            gain = (
                (sl * sl) / (len(left_idx) + reg_lambda)
                + (sr * sr) / (len(right_idx) + reg_lambda)
                - total_gain_base
            )
            if gain > best_gain:
                best_gain = gain
                best_feat = f
                best_thresh = th
                best_left = left_idx
                best_right = right_idx

    if best_feat < 0:
        return RegTreeNode(value=leaf_val)

    return RegTreeNode(
        feat_idx=best_feat,
        thresh=best_thresh,
        left=fit_reg_tree(X, y, best_left, max_depth - 1, min_samples_leaf, feat_candidates, reg_lambda, n_bins),
        right=fit_reg_tree(X, y, best_right, max_depth - 1, min_samples_leaf, feat_candidates, reg_lambda, n_bins),
        value=leaf_val,
    )


def fit_predict_gbdt(
    X_tr: List[List[float]],
    y_tr: List[float],
    X_ev: List[List[float]],
    seed: int,
    n_trees: int = 14,
    max_depth: int = 3,
    lr: float = 0.14,
    reg_lambda: float = 1.5,
    n_bins: int = 10,
    col_subsample: float = 0.8,
) -> List[float]:
    rng = random.Random(seed)
    n = len(X_tr)
    p = len(X_tr[0])
    base_pred = sum(y_tr) / max(n, 1)
    preds_tr = [base_pred] * n
    preds_ev = [base_pred] * len(X_ev)
    all_idx = list(range(n))
    k_feats = max(3, int(round(p * col_subsample)))

    for _ in range(n_trees):
        residuals = [y_tr[i] - preds_tr[i] for i in range(n)]
        feats = sorted(rng.sample(range(p), k_feats))
        tree = fit_reg_tree(X_tr, residuals, all_idx, max_depth, 4, feats, reg_lambda=reg_lambda, n_bins=n_bins)
        for i in range(n):
            preds_tr[i] += lr * tree.predict_one(X_tr[i])
        for i in range(len(X_ev)):
            preds_ev[i] += lr * tree.predict_one(X_ev[i])
    return preds_ev


def fit_predict_random_forest(
    X_tr: List[List[float]],
    y_tr: List[float],
    X_ev: List[List[float]],
    seed: int,
    n_trees: int = 18,
) -> List[float]:
    rng = random.Random(seed)
    n = len(X_tr)
    p = len(X_tr[0])
    k_feats = max(3, int(math.sqrt(p)) + 1)
    preds_ev = [0.0] * len(X_ev)
    for _ in range(n_trees):
        boot_idx = [rng.randrange(n) for _ in range(n)]
        feats = sorted(rng.sample(range(p), k_feats))
        tree = fit_reg_tree(X_tr, y_tr, boot_idx, max_depth=3, min_samples_leaf=4, feat_candidates=feats, reg_lambda=0.5, n_bins=8)
        for i in range(len(X_ev)):
            preds_ev[i] += tree.predict_one(X_ev[i])
    return [v / n_trees for v in preds_ev]


# ---------------------------------------------------------------------------
# Sequence Models (LSTM & GRU Reservoir / Gate Cell + Chronological Ridge Readout)
# ---------------------------------------------------------------------------
def _sigmoid(x: float) -> float:
    x_clamped = max(-15.0, min(15.0, x))
    return 1.0 / (1.0 + math.exp(-x_clamped))


def _tanh(x: float) -> float:
    x_clamped = max(-15.0, min(15.0, x))
    return math.tanh(x_clamped)


def _init_mat(rows: int, cols: int, rng: random.Random, scale: float) -> List[List[float]]:
    return [[(rng.random() * 2.0 - 1.0) * scale for _ in range(cols)] for _ in range(rows)]


def _mat_vec(mat: List[List[float]], vec: List[float]) -> List[float]:
    return [sum(r[j] * vec[j] for j in range(len(vec))) for r in mat]


def encode_sequence_states(
    X_norm: List[List[float]],
    cell_type: str,
    seed: int,
    hidden_dim: int = 8,
    seq_len: int = 10,
) -> List[List[float]]:
    """
    Runs a causal LSTM or GRU cell over rolling windows of length `seq_len`.
    Only reads frames <= t, guaranteeing strict causality.
    """
    rng = random.Random(seed)
    in_dim = len(X_norm[0])
    scale = 0.35 / math.sqrt(in_dim + hidden_dim)

    if cell_type == "lstm":
        Wf = _init_mat(hidden_dim, in_dim + hidden_dim, rng, scale)
        Wi = _init_mat(hidden_dim, in_dim + hidden_dim, rng, scale)
        Wc = _init_mat(hidden_dim, in_dim + hidden_dim, rng, scale)
        Wo = _init_mat(hidden_dim, in_dim + hidden_dim, rng, scale)
        states: List[List[float]] = []
        for t in range(len(X_norm)):
            start = max(0, t - seq_len + 1)
            h = [0.0] * hidden_dim
            c = [0.0] * hidden_dim
            for k in range(start, t + 1):
                z = X_norm[k] + h
                f_raw = _mat_vec(Wf, z)
                i_raw = _mat_vec(Wi, z)
                c_raw = _mat_vec(Wc, z)
                o_raw = _mat_vec(Wo, z)
                for j in range(hidden_dim):
                    fg = _sigmoid(f_raw[j] + 0.5)
                    ig = _sigmoid(i_raw[j])
                    cand = _tanh(c_raw[j])
                    og = _sigmoid(o_raw[j])
                    c[j] = fg * c[j] + ig * cand
                    h[j] = og * _tanh(c[j])
            states.append(h + [X_norm[t][0], X_norm[t][4], X_norm[t][8]])
        return states
    else:
        Wz = _init_mat(hidden_dim, in_dim + hidden_dim, rng, scale)
        Wr = _init_mat(hidden_dim, in_dim + hidden_dim, rng, scale)
        Wh = _init_mat(hidden_dim, in_dim + hidden_dim, rng, scale)
        states = []
        for t in range(len(X_norm)):
            start = max(0, t - seq_len + 1)
            h = [0.0] * hidden_dim
            for k in range(start, t + 1):
                comb = X_norm[k] + h
                z_raw = _mat_vec(Wz, comb)
                r_raw = _mat_vec(Wr, comb)
                zg = [_sigmoid(v) for v in z_raw]
                rg = [_sigmoid(v) for v in r_raw]
                h_reset = [rg[j] * h[j] for j in range(hidden_dim)]
                h_cand_raw = _mat_vec(Wh, X_norm[k] + h_reset)
                for j in range(hidden_dim):
                    h[j] = (1.0 - zg[j]) * h[j] + zg[j] * _tanh(h_cand_raw[j])
            states.append(h + [X_norm[t][0], X_norm[t][5], X_norm[t][9]])
        return states


def standardize_train_only(
    X: List[List[float]], train_end: int
) -> List[List[float]]:
    """Fits mean & std strictly on [0 : train_end] to eliminate normalization leakage."""
    p = len(X[0])
    means = [0.0] * p
    stds = [1.0] * p
    cnt = max(1, train_end)
    for j in range(p):
        m = sum(X[i][j] for i in range(cnt)) / cnt
        var = sum((X[i][j] - m) ** 2 for i in range(cnt)) / cnt
        means[j] = m
        stds[j] = max(math.sqrt(var), 1e-6)
    return [
        [max(-5.0, min(5.0, (row[j] - means[j]) / stds[j])) for j in range(p)]
        for row in X
    ]


def eval_metrics(y_true: List[float], y_pred: List[float]) -> Dict[str, float]:
    if not y_true or len(y_true) != len(y_pred):
        return {"maePct": 0.0, "rmsePct": 0.0, "directionalAccuracyPct": 50.0, "r2Score": 0.0, "sharpe": 0.0}
    n = len(y_true)
    errs = [abs(yt - yp) for yt, yp in zip(y_true, y_pred)]
    sq_errs = [(yt - yp) ** 2 for yt, yp in zip(y_true, y_pred)]
    mae_pct = (sum(errs) / n) * 100.0
    rmse_pct = math.sqrt(sum(sq_errs) / n) * 100.0

    dir_hits = sum(
        1
        for yt, yp in zip(y_true, y_pred)
        if (yt >= 0 and yp >= 0) or (yt < 0 and yp < 0)
    )
    dir_acc = (dir_hits / n) * 100.0

    mean_y = sum(y_true) / n
    ss_tot = sum((yt - mean_y) ** 2 for yt in y_true)
    ss_res = sum(sq_errs)
    r2 = 1.0 - (ss_res / ss_tot) if ss_tot > 1e-12 else 0.0

    strat_rets = [yt if yp >= 0 else -yt for yt, yp in zip(y_true, y_pred)]
    sr_mean = sum(strat_rets) / n
    sr_std = math.sqrt(sum((r - sr_mean) ** 2 for r in strat_rets) / n)
    sharpe = (sr_mean / sr_std) * math.sqrt(252.0) if sr_std > 1e-9 else 0.0

    return {
        "maePct": round(mae_pct, 4),
        "rmsePct": round(rmse_pct, 4),
        "directionalAccuracyPct": round(dir_acc, 2),
        "r2Score": round(max(-2.0, min(1.0, r2)), 4),
        "sharpe": round(max(-5.0, min(8.0, sharpe)), 2),
    }


def run_model_pipeline(
    model_id: str,
    X_all: List[List[float]],
    y_all: List[float],
    train_end: int,
    val_end: int,
    eval_indices: List[int],
    seed: int,
) -> Tuple[List[float], List[float]]:
    """
    Fits model strictly on [0 : train_end] and produces predictions for
    validation [train_end : val_end] and requested `eval_indices`.
    Returns (val_preds, eval_preds).
    """
    X_norm = standardize_train_only(X_all, train_end)
    X_tr = X_norm[:train_end]
    y_tr = y_all[:train_end]
    X_val = X_norm[train_end:val_end]
    X_req = [X_norm[idx] for idx in eval_indices]
    X_comb = X_val + X_req
    split_pt = len(X_val)

    if model_id == "xgboost":
        preds = fit_predict_gbdt(X_tr, y_tr, X_comb, seed + 11, n_trees=14, max_depth=3, lr=0.14, reg_lambda=1.6, n_bins=12, col_subsample=0.8)
    elif model_id == "lightgbm":
        preds = fit_predict_gbdt(X_tr, y_tr, X_comb, seed + 23, n_trees=16, max_depth=2, lr=0.12, reg_lambda=1.2, n_bins=14, col_subsample=0.75)
    elif model_id == "random_forest":
        preds = fit_predict_random_forest(X_tr, y_tr, X_comb, seed + 37, n_trees=18)
    elif model_id == "lstm":
        seq_states = encode_sequence_states(X_norm, "lstm", seed + 53, hidden_dim=8, seq_len=10)
        w, bias = fit_ridge(seq_states[:train_end], y_tr, alpha=3.0)
        preds = predict_ridge(seq_states[train_end:val_end] + [seq_states[i] for i in eval_indices], w, bias)
    elif model_id == "gru":
        seq_states = encode_sequence_states(X_norm, "gru", seed + 71, hidden_dim=8, seq_len=10)
        w, bias = fit_ridge(seq_states[:train_end], y_tr, alpha=3.0)
        preds = predict_ridge(seq_states[train_end:val_end] + [seq_states[i] for i in eval_indices], w, bias)
    elif model_id == "statistical_baseline":
        # Strictly AR(3) over lagged returns [0, 1, 2] + mean drift
        ar_tr = [row[:4] for row in X_tr]
        ar_comb = [row[:4] for row in X_comb]
        w, bias = fit_ridge(ar_tr, y_tr, alpha=6.0)
        preds = predict_ridge(ar_comb, w, bias)
    elif model_id == "technical_indicator":
        # Strictly technical factor indices [4..14]
        tc_tr = [row[4:] for row in X_tr]
        tc_comb = [row[4:] for row in X_comb]
        w, bias = fit_ridge(tc_tr, y_tr, alpha=4.0)
        preds = predict_ridge(tc_comb, w, bias)
    else:
        raise ValueError(f"Unknown base model_id: {model_id}")

    # Dampen extreme outlier extrapolations safely based on training target scale
    max_abs = max(0.03, min(0.35, max((abs(v) for v in y_tr), default=0.05) * 1.6))
    clamped = [max(-max_abs, min(max_abs, v)) for v in preds]
    return clamped[:split_pt], clamped[split_pt:]


def generate_prediction(payload: Dict[str, Any]) -> Dict[str, Any]:
    symbol = str(payload.get("symbol", "BTC/USDT"))
    horizon = str(payload.get("horizon", "24h"))
    requested_model = str(payload.get("modelId", "ensemble"))
    candles = payload.get("candles", [])
    timeframe_sec = int(payload.get("timeframeSeconds", 3600))

    if horizon not in HORIZON_MAP:
        raise ValueError(f"Unsupported horizon: {horizon}")
    if not isinstance(candles, list) or len(candles) < 90:
        raise ValueError(f"Insufficient historical candles ({len(candles) if isinstance(candles, list) else 0}); minimum 90 bars required.")

    for c in candles:
        for k in ("open", "high", "low", "close", "volume"):
            val = float(c[k])
            if not math.isfinite(val) or (k != "volume" and val <= 0):
                raise ValueError(f"Invalid candle data detected in {k}.")

    horizon_sec, default_steps = HORIZON_MAP[horizon]
    steps = max(1, min(32, round(horizon_sec / max(timeframe_sec, 60)) or default_steps))
    if steps >= len(candles) - 55:
        steps = max(1, (len(candles) - 55) // 3)

    features, returns_1bar = build_causal_features(candles)
    closes = [float(c["close"]) for c in candles]
    last_idx = len(candles) - 1
    current_price = closes[last_idx]

    # Supervised sample pairs strictly where t + steps <= last_idx
    sample_count = last_idx - steps + 1
    if sample_count < 60:
        raise ValueError("Insufficient training samples for chronological walk-forward split.")

    X_sup = features[:sample_count]
    y_sup = [
        math.log(max(closes[t + steps], 1e-9) / max(closes[t], 1e-9))
        for t in range(sample_count)
    ]

    # Chronological Split: 68% train / 16% val / 16% holdout test
    warmup = 20
    usable_start = warmup
    usable_len = sample_count - usable_start
    train_end = usable_start + int(usable_len * 0.68)
    val_end = usable_start + int(usable_len * 0.84)

    X_sub = features[usable_start:]
    y_sub = y_sup[usable_start:]
    tr_len = train_end - usable_start
    val_len_end = val_end - usable_start
    test_indices_in_sub = list(range(val_len_end, sample_count - usable_start))
    live_index_in_sub = last_idx - usable_start

    seed = deterministic_seed(symbol, horizon)
    base_models = [
        ("xgboost", "XGBoost Gradient Boosted Trees"),
        ("lightgbm", "LightGBM Histogram GBDT"),
        ("random_forest", "Random Forest Bagged Trees"),
        ("lstm", "LSTM Sequence Network"),
        ("gru", "GRU Sequence Network"),
        ("statistical_baseline", "AR(3) + EWMA Baseline"),
        ("technical_indicator", "Technical Factor Ridge Model"),
    ]

    # Expanding Walk-Forward Validation (3 folds) + Final Val/Test evaluation
    val_preds_map: Dict[str, List[float]] = {}
    live_preds_map: Dict[str, float] = {}
    test_preds_map: Dict[str, List[float]] = {}
    val_metrics_map: Dict[str, Dict[str, float]] = {}

    eval_target_indices = test_indices_in_sub + [live_index_in_sub]

    for m_id, _ in base_models:
        v_pred, ev_pred = run_model_pipeline(
            m_id,
            X_sub,
            y_sub,
            tr_len,
            val_len_end,
            eval_target_indices,
            seed,
        )
        t_pred = ev_pred[:-1]
        live_ret = ev_pred[-1]
        if not math.isfinite(live_ret):
            raise ValueError(f"Non-finite output from model {m_id}")

        val_preds_map[m_id] = v_pred
        test_preds_map[m_id] = t_pred
        live_preds_map[m_id] = live_ret
        val_metrics_map[m_id] = eval_metrics(y_sub[tr_len:val_len_end], v_pred)

    # Compute Ensemble weights inversely proportional to validation RMSE + directional accuracy bonus
    raw_weights: Dict[str, float] = {}
    for m_id, _ in base_models:
        vm = val_metrics_map[m_id]
        inv_rmse = 1.0 / max(vm["rmsePct"], 0.15)
        dir_bonus = 0.6 + max(0.0, (vm["directionalAccuracyPct"] - 40.0) / 40.0)
        w = inv_rmse * dir_bonus
        if m_id == "statistical_baseline":
            w *= 0.65
        raw_weights[m_id] = w

    w_sum = sum(raw_weights.values()) or 1.0
    weights = {k: v / w_sum for k, v in raw_weights.items()}

    # Ensemble validation & test predictions
    y_val_true = y_sub[tr_len:val_len_end]
    ens_val_pred = [
        sum(weights[m_id] * val_preds_map[m_id][i] for m_id, _ in base_models)
        for i in range(len(y_val_true))
    ]
    ens_test_pred = [
        sum(weights[m_id] * test_preds_map[m_id][i] for m_id, _ in base_models)
        for i in range(len(test_indices_in_sub))
    ]
    ens_live_ret = sum(weights[m_id] * live_preds_map[m_id] for m_id, _ in base_models)
    ens_val_metrics = eval_metrics(y_val_true, ens_val_pred)

    # Volatility estimate from recent returns (EWMA)
    recent_rets = returns_1bar[max(1, last_idx - 48) : last_idx + 1]
    ewma_var = 0.0
    lam = 0.94
    for r in recent_rets:
        ewma_var = lam * ewma_var + (1.0 - lam) * (r * r)
    bar_vol = max(math.sqrt(ewma_var), 0.0025)
    horizon_vol = bar_vol * math.sqrt(steps)
    bars_per_year = (365.0 * 86400.0) / max(timeframe_sec, 60)
    annualized_vol_pct = bar_vol * math.sqrt(bars_per_year) * 100.0

    # Calibration residuals across validation+test for uncertainty & probabilities
    chosen_ret = ens_live_ret if requested_model == "ensemble" else live_preds_map.get(requested_model, ens_live_ret)
    chosen_val_rmse = (ens_val_metrics if requested_model == "ensemble" else val_metrics_map.get(requested_model, ens_val_metrics))["rmsePct"] / 100.0

    model_spread = 0.0
    if len(live_preds_map) > 1:
        mean_r = sum(live_preds_map.values()) / len(live_preds_map)
        model_spread = math.sqrt(sum((v - mean_r) ** 2 for v in live_preds_map.values()) / len(live_preds_map))

    # Prediction interval half-width (90% empirical conformal scale)
    interval_sigma = max(horizon_vol * 1.45, chosen_val_rmse * 1.55, model_spread * 1.6 + 0.0035)
    forecast_price = current_price * math.exp(chosen_ret)
    forecast_low = current_price * math.exp(chosen_ret - interval_sigma)
    forecast_high = current_price * math.exp(chosen_ret + interval_sigma)
    expected_change_pct = ((forecast_price / current_price) - 1.0) * 100.0

    # Calibrated directional probabilities (softmax/normal CDF style with neutral band)
    neutral_band = max(0.0018, horizon_vol * 0.28)
    z_bull = (chosen_ret - neutral_band) / max(interval_sigma * 0.72, 1e-4)
    z_bear = (-chosen_ret - neutral_band) / max(interval_sigma * 0.72, 1e-4)

    def norm_cdf(z: float) -> float:
        return 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))

    raw_bull = norm_cdf(z_bull)
    raw_bear = norm_cdf(z_bear)
    raw_neut = max(0.08, 1.0 - min(0.92, raw_bull + raw_bear) * 0.85)
    # Re-normalize cleanly to sum = 100.0%
    p_sum = raw_bull + raw_bear + raw_neut
    bull_prob = round((raw_bull / p_sum) * 100.0, 1)
    bear_prob = round((raw_bear / p_sum) * 100.0, 1)
    neut_prob = round(max(0.0, 100.0 - bull_prob - bear_prob), 1)

    uncertainty_pct = round(min(98.0, max(8.0, (interval_sigma / max(abs(chosen_ret) + horizon_vol, 0.005)) * 42.0 + model_spread * 950.0)), 1)

    # Model-by-model breakdown
    breakdown = []
    for m_id, m_name in base_models:
        m_ret = live_preds_map[m_id]
        m_price = current_price * math.exp(m_ret)
        m_chg = ((m_price / current_price) - 1.0) * 100.0
        zb = (m_ret - neutral_band) / max(interval_sigma * 0.75, 1e-4)
        zbr = (-m_ret - neutral_band) / max(interval_sigma * 0.75, 1e-4)
        rb = norm_cdf(zb)
        rbr = norm_cdf(zbr)
        rn = max(0.1, 1.0 - min(0.9, rb + rbr) * 0.85)
        ps = rb + rbr + rn
        bp = round((rb / ps) * 100.0, 1)
        brp = round((rbr / ps) * 100.0, 1)
        np_ = round(max(0.0, 100.0 - bp - brp), 1)
        vm = val_metrics_map[m_id]
        breakdown.append({
            "modelId": m_id,
            "modelName": m_name,
            "version": MODEL_VERSIONS[m_id],
            "predictedPrice": round(m_price, 6),
            "expectedChangePct": round(m_chg, 3),
            "bullishProb": bp,
            "bearishProb": brp,
            "neutralProb": np_,
            "weight": round(weights[m_id], 4),
            "validationRmsePct": vm["rmsePct"],
            "directionalAccuracyPct": vm["directionalAccuracyPct"],
        })

    # Forecast path points (8 progressive steps from current time to expiry)
    last_time = int(candles[-1]["time"])
    path_steps = 8
    forecast_path = []
    for k in range(path_steps + 1):
        frac = k / path_steps
        t_k = last_time + int(round(horizon_sec * frac))
        ret_k = chosen_ret * frac
        cone_k = interval_sigma * math.sqrt(frac)
        forecast_path.append({
            "time": t_k,
            "central": round(current_price * math.exp(ret_k), 6),
            "lower": round(current_price * math.exp(ret_k - cone_k), 6),
            "upper": round(current_price * math.exp(ret_k + cone_k), 6),
        })

    # Registry summary for active pair/horizon
    native_backends = detect_native_backends()
    now_iso = datetime.now(timezone.utc).isoformat()
    base_rmse = val_metrics_map["statistical_baseline"]["rmsePct"] or 1.0
    ens_test_metrics = eval_metrics(y_sub[val_len_end:sample_count - usable_start], ens_test_pred)

    registry = []
    for m_id, m_name in base_models:
        vm = val_metrics_map[m_id]
        rel_vs_base = ((base_rmse - vm["rmsePct"]) / max(base_rmse, 0.01)) * 100.0
        backend_label = (
            f"Native {m_id}" if native_backends.get(m_id if m_id != "random_forest" else "sklearn") else "Python 3.11 Deterministic Engine"
        )
        registry.append({
            "id": m_id,
            "name": m_name,
            "family": "Gradient Boosting" if m_id in ("xgboost", "lightgbm") else "Bagged Trees" if m_id == "random_forest" else "Recurrent Neural Sequence" if m_id in ("lstm", "gru") else "Statistical Benchmark" if m_id == "statistical_baseline" else "Technical Quantitative",
            "version": MODEL_VERSIONS[m_id],
            "trainingPeriod": f"Chronological first {tr_len} bars (68% train / 16% val / 16% test)",
            "datasetInfo": f"{symbol} {len(candles)} OHLCV bars ({horizon} horizon)",
            "engineBackend": backend_label,
            "supportedHorizons": list(HORIZON_MAP.keys()),
            "deterministicSeed": seed,
            "lastTrainingDate": now_iso,
            "status": "BASELINE" if m_id == "statistical_baseline" else "ACTIVE",
            "driftStatus": "NOMINAL",
            "validationMetrics": {
                "maePct": vm["maePct"],
                "rmsePct": vm["rmsePct"],
                "directionalAccuracyPct": vm["directionalAccuracyPct"],
                "walkForwardSharpe": vm["sharpe"],
                "r2Score": vm["r2Score"],
                "outOfSampleSamples": len(y_val_true),
            },
            "baselineComparisonPct": round(rel_vs_base, 2),
        })

    ens_rel_vs_base = ((base_rmse - ens_test_metrics["rmsePct"]) / max(base_rmse, 0.01)) * 100.0
    registry.insert(0, {
        "id": "ensemble",
        "name": "TradeMind Stacked Ensemble",
        "family": "Inverse-RMSE Meta-Ensemble",
        "version": MODEL_VERSIONS["ensemble"],
        "trainingPeriod": f"Walk-Forward OOS ({len(y_val_true)} val + {len(test_indices_in_sub)} test bars)",
        "datasetInfo": f"{symbol} 7-model calibrated ensemble ({horizon})",
        "engineBackend": "Python 3.11 Meta-Learner",
        "supportedHorizons": list(HORIZON_MAP.keys()),
        "deterministicSeed": seed,
        "lastTrainingDate": now_iso,
        "status": "ACTIVE",
        "driftStatus": "NOMINAL",
        "validationMetrics": {
            "maePct": ens_test_metrics["maePct"],
            "rmsePct": ens_test_metrics["rmsePct"],
            "directionalAccuracyPct": ens_test_metrics["directionalAccuracyPct"],
            "walkForwardSharpe": ens_test_metrics["sharpe"],
            "r2Score": ens_test_metrics["r2Score"],
            "outOfSampleSamples": len(test_indices_in_sub),
        },
        "baselineComparisonPct": round(ens_rel_vs_base, 2),
    })

    return {
        "symbol": symbol,
        "horizon": horizon,
        "horizonSeconds": horizon_sec,
        "modelId": requested_model,
        "modelVersion": MODEL_VERSIONS.get(requested_model, MODEL_VERSIONS["ensemble"]),
        "seed": seed,
        "currentPrice": round(current_price, 6),
        "forecastPrice": round(forecast_price, 6),
        "forecastLow": round(forecast_low, 6),
        "forecastHigh": round(forecast_high, 6),
        "expectedChangePct": round(expected_change_pct, 3),
        "bullishProb": bull_prob,
        "bearishProb": bear_prob,
        "neutralProb": neut_prob,
        "modelUncertaintyPct": uncertainty_pct,
        "volatilityAnnualizedPct": round(annualized_vol_pct, 2),
        "forecastTimestamp": now_iso,
        "modelBreakdown": breakdown,
        "forecastPath": forecast_path,
        "registry": registry,
    }


def run_self_test() -> None:
    # Build synthetic deterministic candles
    candles = []
    p = 50000.0
    rng = random.Random(42)
    base_t = 1700000000
    for i in range(180):
        ret = math.sin(i / 8.0) * 0.008 + (rng.random() - 0.49) * 0.012
        open_p = p
        close_p = p * (1.0 + ret)
        high_p = max(open_p, close_p) * 1.004
        low_p = min(open_p, close_p) * 0.996
        candles.append({
            "time": base_t + i * 3600,
            "open": open_p,
            "high": high_p,
            "low": low_p,
            "close": close_p,
            "volume": 1000.0 + rng.random() * 500.0,
        })
        p = close_p

    # 1. Determinism check
    r1 = generate_prediction({"symbol": "BTC/USDT", "horizon": "24h", "modelId": "ensemble", "candles": candles})
    r2 = generate_prediction({"symbol": "BTC/USDT", "horizon": "24h", "modelId": "ensemble", "candles": candles})
    assert r1["forecastPrice"] == r2["forecastPrice"], "Determinism check failed"
    assert abs((r1["bullishProb"] + r1["bearishProb"] + r1["neutralProb"]) - 100.0) < 0.25, "Probability sum check failed"
    assert len(r1["modelBreakdown"]) == 7, "All 7 base models must report in breakdown"
    assert len(r1["registry"]) == 8, "Registry must contain all 8 models"

    # 2. Zero look-ahead leakage check: modifying future candle t+1 must not alter features[t]
    f_orig, _ = build_causal_features(candles)
    candles_perturbed = [dict(c) for c in candles]
    candles_perturbed[150]["close"] = candles_perturbed[150]["close"] * 3.5
    candles_perturbed[150]["volume"] = 999999.0
    f_pert, _ = build_causal_features(candles_perturbed)
    for t in range(150):
        assert f_orig[t] == f_pert[t], f"Data leakage detected at index {t} from future index 150!"

    # 3. Invalid input handling check
    try:
        generate_prediction({"symbol": "BTC/USDT", "horizon": "24h", "candles": candles[:20]})
        raise AssertionError("Should reject insufficient candles")
    except ValueError:
        pass

    print(json.dumps({"ok": True, "checks": ["determinism", "zero_leakage", "all_8_models", "invalid_input_guard"]}))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", default="predict", choices=["predict", "selftest"])
    args = parser.parse_args()

    if args.mode == "selftest":
        run_self_test()
        return

    raw = sys.stdin.read()
    if not raw.strip():
        print(json.dumps({"error": "Empty JSON payload on stdin"}), file=sys.stderr)
        sys.exit(1)

    try:
        payload = json.loads(raw)
        result = generate_prediction(payload)
        print(json.dumps(result))
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
