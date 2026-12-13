# bull_snort_service.py
"""Service module implementing the Bull Snort institutional accumulation & breakout filter.

Provides:
- compute_bull_snort(symbol, ...) -> dict | None
- screen_bull_snort(symbols, ...) -> list[dict]
- screen_bull_snort_enhanced(symbols, ...) -> dict (setups, coils, freshness meta)
- get_bull_snort_detail(symbol, ...) -> dict | None (Phase 1-4 audit + chart history)
- sync_daily_bars_delta(symbols=None) -> dict (fast incremental TV + yfinance delta sync)
- Helper functions for scoring base accumulation and final score.

Feature gated via ENABLE_BULL_SNORT flag.
"""

from datetime import datetime, timedelta
import logging
import time
from typing import Any, Dict, List, Optional, Tuple
import numpy as np
import pandas as pd
from flask import current_app, has_app_context

from app.utils.technical import fetch_historical_prices

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Thresholds — tune via backtesting
# ---------------------------------------------------------------------------
DEFAULT_VOL_AVG_PERIOD = 20          # rolling avg period for Bull Snort candle volume
DEFAULT_VOL_SURGE_MIN = 3.0          # Bull Snort candle: min vol ratio
DEFAULT_CLOSE_POSITION_MIN = 0.65    # Bull Snort candle: min close position (top 35%)
DEFAULT_MIN_GAP_HISTORY = 10.0       # Phase 1: price must have been 10%+ below DMA
DEFAULT_MAX_CURRENT_GAP = 5.0        # Phase 2: price must be within 5% of DMA
DEFAULT_MAX_DMA_SLOPE = 0.15         # Enhanced Stage 1B->2: allow declining or newly flattening DMA (%/day)
BASE_LOOKBACK_DAYS = 126             # 6 months of trading days
BASE_NO_NEW_LOW_WINDOW = 10          # Phase 2: no new low in last N sessions
MIN_ROWS_REQUIRED = 230              # Minimum rows of historical data required

_TV_UNIVERSE_CACHE: Dict[str, Dict[str, Any]] = {}
_TV_UNIVERSE_TS: float = 0.0
_TV_CACHE_TTL = 600.0


def _get_tv_universe_map(force_refresh: bool = False) -> Dict[str, Dict[str, Any]]:
    """Fetch sector, market cap (Cr), close, and turnover map via one TradingView India scan."""
    global _TV_UNIVERSE_CACHE, _TV_UNIVERSE_TS

    try:
        if has_app_context() and bool(current_app.testing):
            return {}
    except Exception:
        pass

    now = time.time()
    if not force_refresh and _TV_UNIVERSE_CACHE and (now - _TV_UNIVERSE_TS) < _TV_CACHE_TTL:
        return _TV_UNIVERSE_CACHE

    tv_map: Dict[str, Dict[str, Any]] = {}
    try:
        import requests
        tv_url = (
            current_app.config.get("TRADINGVIEW_SCAN_URL")
            if has_app_context() else None
        ) or "https://scanner.tradingview.com/india/scan"
        payload = {
            "filter": [{"left": "exchange", "operation": "equal", "right": "NSE"}],
            "options": {"lang": "en"},
            "symbols": {"query": {"types": []}, "tickers": []},
            "columns": ["name", "sector", "market_cap_basic", "close", "volume", "Value.Traded"],
            "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
            "range": [0, 5000],
        }
        resp = requests.post(
            tv_url,
            json=payload,
            headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.tradingview.com/"},
            timeout=6,
        )
        if resp.status_code == 200:
            for item in resp.json().get("data", []):
                cols = item.get("d", [])
                if not cols or not cols[0]:
                    continue
                sym = str(cols[0]).strip().upper()
                sec = str(cols[1]).strip() if len(cols) > 1 and cols[1] else None
                mcap_inr = float(cols[2]) if len(cols) > 2 and cols[2] is not None else None
                tv_close = float(cols[3]) if len(cols) > 3 and cols[3] is not None else None
                tv_vol = int(cols[4]) if len(cols) > 4 and cols[4] is not None else None
                tv_val = float(cols[5]) if len(cols) > 5 and cols[5] is not None else None
                tv_map[sym] = {
                    "sector": sec,
                    "market_cap_inr": mcap_inr,
                    "market_cap_cr": round(mcap_inr / 1e7, 1) if mcap_inr else None,
                    "tv_close": tv_close,
                    "tv_volume": tv_vol,
                    "tv_turnover_cr": round(tv_val / 1e7, 2) if tv_val else None,
                }
    except Exception as exc:
        logger.debug(f"TradingView universe metadata fetch skipped/failed: {exc}")

    if tv_map:
        _TV_UNIVERSE_CACHE = tv_map
        _TV_UNIVERSE_TS = now
    return tv_map or _TV_UNIVERSE_CACHE


def _fetch_local_prices(
    symbol: str,
    latest_global_date=None,
    local_bars=None,
    max_stale_days: int = 0,
) -> List[Dict[str, Any]] | None:
    """Attempt to fetch historical prices from the local daily_bars database table first."""
    try:
        bars = local_bars
        if bars is None:
            if not has_app_context():
                return None
            from app.models import DailyBar
            from app.extensions import db
            bars = (
                db.session.query(
                    DailyBar.trade_date,
                    DailyBar.open,
                    DailyBar.high,
                    DailyBar.low,
                    DailyBar.close,
                    DailyBar.volume,
                )
                .filter(DailyBar.symbol == symbol)
                .order_by(DailyBar.trade_date.asc())
                .all()
            )

        if latest_global_date is None and has_app_context():
            from app.models import DailyBar
            from app.extensions import db
            latest_global_date = db.session.query(db.func.max(DailyBar.trade_date)).scalar()

        if bars:
            last_row = bars[-1]
            latest_bar_date = last_row.trade_date if hasattr(last_row, "trade_date") else last_row[0]
            if latest_global_date:
                latest_bar_str = (
                    latest_bar_date.strftime("%Y-%m-%d")
                    if hasattr(latest_bar_date, "strftime")
                    else str(latest_bar_date)
                )
                latest_global_str = (
                    latest_global_date.strftime("%Y-%m-%d")
                    if hasattr(latest_global_date, "strftime")
                    else str(latest_global_date)
                )
                try:
                    bar_dt = datetime.strptime(latest_bar_str, "%Y-%m-%d").date()
                    global_dt = datetime.strptime(latest_global_str, "%Y-%m-%d").date()
                    if (global_dt - bar_dt).days > max_stale_days:
                        logger.debug(
                            f"Local daily_bars for {symbol} are stale "
                            f"(latest: {latest_bar_str}, global: {latest_global_str})"
                        )
                        return None
                except Exception:
                    if max_stale_days == 0 and latest_bar_str < latest_global_str:
                        return None

            out = []
            for bar in bars:
                if hasattr(bar, "trade_date"):
                    dt_val, op, hi, lo, cl, vol = bar.trade_date, bar.open, bar.high, bar.low, bar.close, bar.volume
                else:
                    dt_val, op, hi, lo, cl, vol = bar
                out.append({
                    "date": dt_val.strftime("%Y-%m-%d") if hasattr(dt_val, "strftime") else str(dt_val),
                    "open": float(op or 0.0),
                    "high": float(hi or 0.0),
                    "low": float(lo or 0.0),
                    "close": float(cl or 0.0),
                    "volume": int(vol or 0),
                })
            return out
    except Exception as e:
        logger.error(f"Error reading local daily_bars for {symbol}: {e}")
    return None


def _load_recent_bars_batch(lookback_days_calendar: int = 460) -> Tuple[Optional[str], Optional[str], Dict[str, List[Tuple]]]:
    """Load bounded daily_bars tuples (~15mo) in a single SQL query instead of 1.34M ORM objects."""
    if not has_app_context():
        return None, None, {}

    try:
        from sqlalchemy import text
        from app.extensions import db

        latest_global_date = db.session.execute(text("SELECT MAX(trade_date) FROM daily_bars")).scalar()
        if not latest_global_date:
            return None, None, {}

        latest_str = (
            latest_global_date.strftime("%Y-%m-%d")
            if hasattr(latest_global_date, "strftime")
            else str(latest_global_date)
        )
        try:
            ref_dt = datetime.strptime(latest_str, "%Y-%m-%d").date()
            cutoff_str = (ref_dt - timedelta(days=lookback_days_calendar)).strftime("%Y-%m-%d")
        except Exception:
            cutoff_str = "1900-01-01"

        rows = db.session.execute(
            text(
                "SELECT symbol, trade_date, open, high, low, close, volume "
                "FROM daily_bars "
                "WHERE trade_date >= :cutoff "
                "ORDER BY symbol ASC, trade_date ASC"
            ),
            {"cutoff": cutoff_str},
        ).fetchall()

        bars_dict: Dict[str, List[Tuple]] = {}
        max_dates: Dict[str, str] = {}
        for sym, t_dt, op, hi, lo, cl, vol in rows:
            dt_str = t_dt.strftime("%Y-%m-%d") if hasattr(t_dt, "strftime") else str(t_dt)
            bars_dict.setdefault(sym, []).append((dt_str, op, hi, lo, cl, vol))
            max_dates[sym] = dt_str

        date_counts: Dict[str, int] = {}
        for dt_s in max_dates.values():
            date_counts[dt_s] = date_counts.get(dt_s, 0) + 1
        majority_ref = latest_str
        if max_dates:
            threshold = max(1, int(len(max_dates) * 0.15))
            dense_dates = [d for d, cnt in date_counts.items() if cnt >= threshold]
            if dense_dates:
                majority_ref = max(dense_dates)

        return latest_str, majority_ref, bars_dict
    except Exception as e:
        logger.warning(f"Failed to batch-load daily_bars in Bull Snort: {e}")
        return None, None, {}


def _has_sufficient_history(symbol: str, data=None) -> bool:
    """Return True iff the symbol has at least MIN_ROWS_REQUIRED rows of history."""
    if data is not None:
        return len(data) >= MIN_ROWS_REQUIRED

    local_data = _fetch_local_prices(symbol)
    if local_data is not None:
        return len(local_data) >= MIN_ROWS_REQUIRED

    hist = fetch_historical_prices(symbol, range_str="2y")
    return hist is not None and len(hist) >= MIN_ROWS_REQUIRED


# ---------------------------------------------------------------------------
# Helpers: Base volume accumulation & final score composition
# ---------------------------------------------------------------------------
def _detect_volume_pivots(series: pd.Series, lookback: int = 2) -> List[int]:
    pivots = []
    n = len(series)
    if n < (2 * lookback + 1):
        return pivots
    vals = series.values
    for i in range(lookback, n - lookback):
        window = vals[i - lookback : i + lookback + 1]
        if vals[i] > 0 and vals[i] == window.max():
            pivots.append(i)
    return pivots


def _score_base_accumulation_detailed(
    close: pd.Series,
    open_series: Optional[pd.Series],
    high: Optional[pd.Series],
    low: Optional[pd.Series],
    volume: pd.Series,
    dma200: pd.Series,
    lookback: int,
) -> Dict[str, Any]:
    """Contiguous rolling baseline & bullish vs distribution surge split inside base below DMA200."""
    n = len(close)
    ext_lookback = min(n, lookback + 20)
    full_vol = volume.iloc[-ext_lookback:]
    avg_vol_full = full_vol.rolling(20, min_periods=min(10, len(full_vol))).mean()

    base_close = close.iloc[-lookback:]
    base_prev_close = close.shift(1).iloc[-lookback:].fillna(base_close)
    base_vol = volume.iloc[-lookback:]
    base_avg_vol = avg_vol_full.iloc[-lookback:]
    base_dma = dma200.iloc[-lookback:]

    if high is not None and low is not None:
        rng = (high.iloc[-lookback:] - low.iloc[-lookback:]).replace(0, np.nan)
        close_pos = ((base_close - low.iloc[-lookback:]) / rng).fillna(0.5)
    elif open_series is not None:
        close_pos = (base_close >= open_series.iloc[-lookback:]).astype(float)
    else:
        close_pos = pd.Series(0.5, index=base_close.index)

    below_mask = base_close < base_dma
    bullish_mask = (base_close >= base_prev_close) | (close_pos >= 0.55)

    vol_below_bullish = base_vol[below_mask & bullish_mask]
    n_pivots = len(_detect_volume_pivots(vol_below_bullish))

    surge_cond = base_vol >= (base_avg_vol * 2.0)
    up_surges = int((below_mask & surge_cond & bullish_mask).sum())
    dist_surges = int((below_mask & surge_cond & (~bullish_mask)).sum())
    n_surges = up_surges

    pivot_score = min(n_pivots / 5.0, 1.0) * 100.0
    surge_score = min(up_surges / 3.0, 1.0) * 100.0

    # Reward net accumulation > distribution; mild penalty if heavy distribution accompanies base
    net_penalty = min(dist_surges * 5.0, 20.0) if dist_surges > up_surges else 0.0
    accumulation_score = max(0.0, min(100.0, (pivot_score * 0.5) + (surge_score * 0.5) - net_penalty))

    return {
        "n_pivots": n_pivots,
        "n_surges": n_surges,
        "up_surges": up_surges,
        "dist_surges": dist_surges,
        "pivot_score": round(pivot_score, 2),
        "surge_score": round(surge_score, 2),
        "accumulation_score": round(accumulation_score, 2),
    }


def _score_base_accumulation(close, volume, dma200, lookback) -> Dict[str, Any]:
    """Score institutional volume accumulation during the base period.

    Preserves the exact 5-key return schema verified by unit tests.
    """
    detailed = _score_base_accumulation_detailed(
        close=close,
        open_series=None,
        high=None,
        low=None,
        volume=volume,
        dma200=dma200,
        lookback=lookback,
    )
    return {
        "n_pivots": detailed["n_pivots"],
        "n_surges": detailed["n_surges"],
        "pivot_score": detailed["pivot_score"],
        "surge_score": detailed["surge_score"],
        "accumulation_score": detailed["accumulation_score"],
    }


def _compute_final_score(
    vol_ratio: float,
    vol_surge_min: float,
    pct_change: float,
    close_position: float,
    accum_score: float,
    current_gap: float,
    max_gap_6mo: float,
    max_current_gap: float = DEFAULT_MAX_CURRENT_GAP,
) -> float:
    """Combine phase-4 breakout quality with base accumulation into a final score (0-100)."""
    weights = {
        "vol_ratio": 0.20,
        "pct_change": 0.15,
        "close_position": 0.15,
        "accum_score": 0.30,
        "gap": 0.10,
        "max_gap_6mo": 0.10,
    }
    vol_norm = max(0.0, min(vol_ratio / max(vol_surge_min, 0.1), 1.0))
    pct_norm = max(0.0, min(pct_change / 5.0, 1.0))
    close_norm = max(0.0, min(close_position, 1.0))

    gap_cap = max(max_current_gap or DEFAULT_MAX_CURRENT_GAP, 1.0)
    # Closest to 200-DMA (or slight reclaim up to +2% above) scores highest
    abs_gap = abs(min(current_gap, gap_cap)) if current_gap >= 0 else min(abs(current_gap), gap_cap)
    gap_norm = max(0.0, min(1.0 - (abs_gap / gap_cap), 1.0))
    if current_gap < 0 and current_gap >= -3.0:
        gap_norm = min(1.0, gap_norm + 0.15)  # Reward decisive DMA reclaim

    max_gap_norm = max(0.0, min(max_gap_6mo / max(DEFAULT_MIN_GAP_HISTORY, 1.0), 1.0))

    score = (
        weights["vol_ratio"] * vol_norm
        + weights["pct_change"] * pct_norm
        + weights["close_position"] * close_norm
        + weights["accum_score"] * (accum_score / 100.0)
        + weights["gap"] * gap_norm
        + weights["max_gap_6mo"] * max_gap_norm
    )
    return round(max(0.0, min(100.0, score * 100.0)), 2)


# ---------------------------------------------------------------------------
# Internal DF prep & phase evaluator
# ---------------------------------------------------------------------------
def _prepare_ohlcv_df(data: List[Dict[str, Any]]) -> pd.DataFrame:
    df = pd.DataFrame(data)
    df.columns = df.columns.str.lower()
    df["date"] = pd.to_datetime(df["date"])
    df = df.set_index("date").sort_index()
    return df


def _evaluate_df_at_index(
    symbol: str,
    df: pd.DataFrame,
    eval_idx: int,
    vol_avg_period: int = DEFAULT_VOL_AVG_PERIOD,
    vol_surge_min: float = DEFAULT_VOL_SURGE_MIN,
    close_position_min: float = DEFAULT_CLOSE_POSITION_MIN,
    min_gap_history: float = DEFAULT_MIN_GAP_HISTORY,
    max_current_gap: float = DEFAULT_MAX_CURRENT_GAP,
    allow_reclaim: bool = False,
    max_dma_slope: float = 0.0,
    debug_counter: Optional[Dict[str, int]] = None,
    dma200_series: Optional[pd.Series] = None,
) -> Optional[Dict[str, Any]]:
    """Evaluate 4 Bull Snort phases ending cleanly at integer row index `eval_idx`."""
    if eval_idx < MIN_ROWS_REQUIRED - 1 or eval_idx >= len(df):
        return None

    sub_df = df.iloc[: eval_idx + 1]
    close = sub_df["close"]
    volume = sub_df["volume"]
    high = sub_df["high"]
    low = sub_df["low"]
    open_s = sub_df["open"]

    dma200 = dma200_series.iloc[: eval_idx + 1] if dma200_series is not None else close.rolling(200).mean()
    if len(dma200) < 21 or np.isnan(dma200.iloc[-1]) or np.isnan(dma200.iloc[-21]):
        return None

    today_close = float(close.iloc[-1])
    prev_close = float(close.iloc[-2])
    dma_now = float(dma200.iloc[-1])
    if today_close <= 0 or prev_close <= 0 or dma_now <= 0:
        return None

    # Phase 1 – prior deep downtrend (>=10% below 200-DMA) & DMA declining / flattening
    gap_series = (dma200 - close) / close.replace(0, np.nan) * 100.0
    max_gap_6mo = float(gap_series.iloc[-BASE_LOOKBACK_DAYS:].max())
    if np.isnan(max_gap_6mo) or max_gap_6mo < min_gap_history:
        if debug_counter is not None:
            debug_counter["p1_gap"] = debug_counter.get("p1_gap", 0) + 1
        return None

    dma_slope = (dma_now - float(dma200.iloc[-21])) / 20.0
    norm_slope = (dma_slope / dma_now) * 100.0
    if (norm_slope >= 0.0) if max_dma_slope <= 0.0 else (norm_slope > max_dma_slope):
        if debug_counter is not None:
            debug_counter["p1_slope"] = debug_counter.get("p1_slope", 0) + 1
        return None

    dma_trend = "Declining" if norm_slope < -0.04 else ("Flattening" if norm_slope <= 0.05 else "Turning Up")

    # Phase 2 – floor formation (no 10D closing low) & DMA proximity / reclaim
    recent_lows = close.iloc[-(BASE_NO_NEW_LOW_WINDOW + 1) : -1]
    if today_close < float(recent_lows.min()):
        if debug_counter is not None:
            debug_counter["p2_gap"] = debug_counter.get("p2_gap", 0) + 1
        return None

    current_gap = (dma_now - today_close) / today_close * 100.0
    dist_from_dma_pct = (today_close - dma_now) / dma_now * 100.0

    if allow_reclaim:
        if not (-max_current_gap <= dist_from_dma_pct <= max_current_gap):
            if debug_counter is not None:
                debug_counter["p2_gap"] = debug_counter.get("p2_gap", 0) + 1
            return None
        # For above-DMA candles, ensure breakout started near/below DMA (prev bar not already extended >2% above)
        dma_prev = float(dma200.iloc[-2]) if not np.isnan(dma200.iloc[-2]) else dma_now
        if dist_from_dma_pct > 0 and prev_close > (dma_prev * 1.025):
            if debug_counter is not None:
                debug_counter["p2_gap"] = debug_counter.get("p2_gap", 0) + 1
            return None
        setup_stage = "DMA Reclaim" if dist_from_dma_pct >= 0 else "Below-DMA Surge"
    else:
        if not (0.0 <= current_gap <= max_current_gap):
            if debug_counter is not None:
                debug_counter["p2_gap"] = debug_counter.get("p2_gap", 0) + 1
            return None
        setup_stage = "Below-DMA Surge"

    # Phase 3 – institutional base accumulation quality
    accum_result = _score_base_accumulation_detailed(
        close=close,
        open_series=open_s,
        high=high,
        low=low,
        volume=volume,
        dma200=dma200,
        lookback=BASE_LOOKBACK_DAYS,
    )

    # Phase 4 – expansion candle breakout
    today_high = float(high.iloc[-1])
    today_low = float(low.iloc[-1])
    today_vol = int(volume.iloc[-1])
    avg_vol = float(volume.iloc[-(vol_avg_period + 1) : -1].mean())
    vol_ratio = today_vol / avg_vol if avg_vol > 0 else 0.0
    is_vol_surge = vol_ratio >= vol_surge_min
    is_positive = today_close > prev_close
    candle_range = today_high - today_low
    if candle_range <= 0:
        if debug_counter is not None:
            debug_counter["p4_candle"] = debug_counter.get("p4_candle", 0) + 1
        return None
    close_position = (today_close - today_low) / candle_range
    is_strong_close = close_position >= close_position_min
    if not (is_vol_surge and is_positive and is_strong_close):
        if debug_counter is not None:
            debug_counter["p4_candle"] = debug_counter.get("p4_candle", 0) + 1
        return None

    pct_change = (today_close - prev_close) / prev_close * 100.0
    final_score = _compute_final_score(
        vol_ratio=vol_ratio,
        vol_surge_min=vol_surge_min,
        pct_change=pct_change,
        close_position=close_position,
        accum_score=accum_result["accumulation_score"],
        current_gap=current_gap,
        max_gap_6mo=max_gap_6mo,
        max_current_gap=max_current_gap,
    )

    stop_loss = round(today_low if today_low < today_close else today_close * 0.95, 2)
    stop_risk_pct = round(max(0.5, (today_close - stop_loss) / today_close * 100.0), 2)
    turnover_cr = round((today_close * today_vol) / 1e7, 2)
    latest_close_end = float(df["close"].iloc[-1])
    follow_through_pct = round((latest_close_end - today_close) / today_close * 100.0, 2)
    days_ago = int((len(df) - 1) - eval_idx)

    return {
        "symbol": symbol,
        "date": str(sub_df.index[-1].date()),
        "days_ago": days_ago,
        "setup_stage": setup_stage,
        "dma_trend": dma_trend,
        # Candle
        "open": round(float(open_s.iloc[-1]), 2),
        "high": round(today_high, 2),
        "low": round(today_low, 2),
        "close": round(today_close, 2),
        "latest_close": round(latest_close_end, 2),
        "follow_through_pct": follow_through_pct,
        "prev_close": round(prev_close, 2),
        "pct_change": round(pct_change, 2),
        # Volume & Liquidity
        "volume": int(today_vol),
        "avg_volume": int(avg_vol),
        "vol_ratio": round(vol_ratio, 3),
        "turnover_cr": turnover_cr,
        # Candle strength & Stop risk
        "close_position": round(close_position, 3),
        "candle_range": round(candle_range, 2),
        "stop_loss": stop_loss,
        "stop_risk_pct": stop_risk_pct,
        # DMA context
        "dma200": round(dma_now, 2),
        "current_gap_pct": round(current_gap, 2),
        "dist_from_dma_pct": round(dist_from_dma_pct, 2),
        "max_gap_6mo_pct": round(max_gap_6mo, 2),
        "dma_slope_norm": round(norm_slope, 4),
        # Base accumulation
        "n_vol_pivots": accum_result["n_pivots"],
        "n_vol_surges": accum_result["n_surges"],
        "up_vol_surges": accum_result["up_surges"],
        "dist_vol_surges": accum_result["dist_surges"],
        "accumulation_score": round(accum_result["accumulation_score"], 2),
        # Final score
        "final_score": final_score,
    }


def _evaluate_coil_candidate(
    symbol: str,
    df: pd.DataFrame,
    vol_avg_period: int = DEFAULT_VOL_AVG_PERIOD,
    min_gap_history: float = DEFAULT_MIN_GAP_HISTORY,
    max_current_gap: float = DEFAULT_MAX_CURRENT_GAP,
    max_dma_slope: float = DEFAULT_MAX_DMA_SLOPE,
    dma200_series: Optional[pd.Series] = None,
) -> Optional[Dict[str, Any]]:
    """Identify Near-Trigger 'Coiling Near 200-DMA' bases waiting for breakout volume surge."""
    if len(df) < MIN_ROWS_REQUIRED:
        return None
    close = df["close"]
    volume = df["volume"]
    high = df["high"]
    low = df["low"]
    open_s = df["open"]
    dma200 = dma200_series if dma200_series is not None else close.rolling(200).mean()
    if len(dma200) < 21 or np.isnan(dma200.iloc[-1]) or np.isnan(dma200.iloc[-21]):
        return None

    today_close = float(close.iloc[-1])
    prev_close = float(close.iloc[-2])
    dma_now = float(dma200.iloc[-1])
    if today_close <= 0 or prev_close <= 0 or dma_now <= 0:
        return None

    gap_series = (dma200 - close) / close.replace(0, np.nan) * 100.0
    max_gap_6mo = float(gap_series.iloc[-BASE_LOOKBACK_DAYS:].max())
    if np.isnan(max_gap_6mo) or max_gap_6mo < min_gap_history:
        return None

    norm_slope = ((dma_now - float(dma200.iloc[-21])) / 20.0) / dma_now * 100.0
    if norm_slope > max_dma_slope:
        return None

    if today_close < float(close.iloc[-(BASE_NO_NEW_LOW_WINDOW + 1) : -1].min()):
        return None

    current_gap = (dma_now - today_close) / today_close * 100.0
    dist_from_dma_pct = (today_close - dma_now) / dma_now * 100.0
    if not (-max_current_gap <= dist_from_dma_pct <= 1.5):
        return None

    avg_vol = float(volume.iloc[-(vol_avg_period + 1) : -1].mean())
    today_vol = int(volume.iloc[-1])
    vol_ratio = today_vol / avg_vol if avg_vol > 0 else 0.0

    # Tightness: 5-day high-low spread relative to close, plus positive/quiet curl or 1.1x+ early vol
    h5 = float(high.iloc[-5:].max())
    l5 = float(low.iloc[-5:].min())
    range_5d_pct = ((h5 - l5) / today_close) * 100.0
    if not ((today_close >= prev_close and vol_ratio >= 1.1) or range_5d_pct <= 8.5):
        return None

    accum = _score_base_accumulation_detailed(close, open_s, high, low, volume, dma200, BASE_LOOKBACK_DAYS)
    if accum["accumulation_score"] < 20.0:
        return None

    tightness_score = max(0.0, min(1.0, (12.0 - range_5d_pct) / 10.0)) * 100.0
    proximity_score = max(0.0, min(1.0, 1.0 - (abs(dist_from_dma_pct) / max(max_current_gap, 1.0)))) * 100.0
    coil_score = round(0.45 * accum["accumulation_score"] + 0.35 * proximity_score + 0.20 * tightness_score, 1)

    today_low = float(low.iloc[-1])
    stop_loss = round(min(today_low, l5), 2)
    stop_risk_pct = round(max(0.5, (today_close - stop_loss) / today_close * 100.0), 2)
    rng = float(high.iloc[-1]) - today_low
    close_position = (today_close - today_low) / rng if rng > 0 else 0.5

    return {
        "symbol": symbol,
        "date": str(df.index[-1].date()),
        "setup_stage": "Coiling",
        "dma_trend": "Declining" if norm_slope < -0.04 else ("Flattening" if norm_slope <= 0.05 else "Turning Up"),
        "close": round(today_close, 2),
        "pct_change": round((today_close - prev_close) / prev_close * 100.0, 2),
        "volume": today_vol,
        "vol_ratio": round(vol_ratio, 2),
        "close_position": round(close_position, 3),
        "turnover_cr": round((today_close * today_vol) / 1e7, 2),
        "dma200": round(dma_now, 2),
        "current_gap_pct": round(current_gap, 2),
        "dist_from_dma_pct": round(dist_from_dma_pct, 2),
        "max_gap_6mo_pct": round(max_gap_6mo, 2),
        "range_5d_pct": round(range_5d_pct, 2),
        "stop_loss": stop_loss,
        "stop_risk_pct": stop_risk_pct,
        "n_vol_pivots": accum["n_pivots"],
        "n_vol_surges": accum["n_surges"],
        "up_vol_surges": accum["up_surges"],
        "dist_vol_surges": accum["dist_surges"],
        "accumulation_score": accum["accumulation_score"],
        "coil_score": coil_score,
        "final_score": coil_score,
    }


# ---------------------------------------------------------------------------
# Public API: Single symbol & Detail Inspector
# ---------------------------------------------------------------------------
def compute_bull_snort(
    symbol: str,
    vol_avg_period: int = DEFAULT_VOL_AVG_PERIOD,
    vol_surge_min: float = DEFAULT_VOL_SURGE_MIN,
    close_position_min: float = DEFAULT_CLOSE_POSITION_MIN,
    min_gap_history: float = DEFAULT_MIN_GAP_HISTORY,
    max_current_gap: float = DEFAULT_MAX_CURRENT_GAP,
    data=None,
    debug_counter=None,
    allow_reclaim: bool = False,
    max_dma_slope: float = 0.0,
) -> Dict[str, Any] | None:
    """Run the 4-phase Bull Snort evaluation on the latest bar for *symbol*."""
    try:
        if data is None:
            data = fetch_historical_prices(symbol, range_str="2y")
        if data is None or len(data) < MIN_ROWS_REQUIRED:
            logger.warning("%s: insufficient data", symbol)
            return None

        df = _prepare_ohlcv_df(data)
        return _evaluate_df_at_index(
            symbol=symbol,
            df=df,
            eval_idx=len(df) - 1,
            vol_avg_period=vol_avg_period,
            vol_surge_min=vol_surge_min,
            close_position_min=close_position_min,
            min_gap_history=min_gap_history,
            max_current_gap=max_current_gap,
            allow_reclaim=allow_reclaim,
            max_dma_slope=max_dma_slope,
            debug_counter=debug_counter,
        )
    except Exception:
        logger.exception("Error computing Bull Snort for %s", symbol)
        return None


def get_bull_snort_detail(
    symbol: str,
    vol_avg_period: int = DEFAULT_VOL_AVG_PERIOD,
    vol_surge_min: float = DEFAULT_VOL_SURGE_MIN,
    close_position_min: float = DEFAULT_CLOSE_POSITION_MIN,
    min_gap_history: float = DEFAULT_MIN_GAP_HISTORY,
    max_current_gap: float = DEFAULT_MAX_CURRENT_GAP,
    allow_reclaim: bool = True,
    max_dma_slope: float = DEFAULT_MAX_DMA_SLOPE,
    lookback_days: int = 5,
) -> Optional[Dict[str, Any]]:
    """Return full Bull Snort phase audit, TV sector/mcap metadata, and 150-bar chart+DMA200 history."""
    sym_upper = symbol.upper().strip()
    data = None
    if has_app_context():
        try:
            from sqlalchemy import text
            from app.extensions import db
            cutoff = (datetime.now().date() - timedelta(days=520)).strftime("%Y-%m-%d")
            rows = db.session.execute(
                text(
                    "SELECT trade_date, open, high, low, close, volume FROM daily_bars "
                    "WHERE symbol = :sym AND trade_date >= :cutoff ORDER BY trade_date ASC"
                ),
                {"sym": sym_upper, "cutoff": cutoff},
            ).fetchall()
            if rows:
                data = [
                    {
                        "date": str(r[0]),
                        "open": float(r[1] or 0.0),
                        "high": float(r[2] or 0.0),
                        "low": float(r[3] or 0.0),
                        "close": float(r[4] or 0.0),
                        "volume": int(r[5] or 0),
                    }
                    for r in rows
                ]
        except Exception:
            data = None
    if not data or len(data) < MIN_ROWS_REQUIRED:
        data = _fetch_local_prices(sym_upper, max_stale_days=3650)
    if not data or len(data) < MIN_ROWS_REQUIRED:
        data = fetch_historical_prices(sym_upper, range_str="2y")
    if not data or len(data) < MIN_ROWS_REQUIRED:
        return None

    df = _prepare_ohlcv_df(data)
    dma200_full = df["close"].rolling(200).mean()

    matched = None
    for offset in range(max(1, lookback_days)):
        idx = (len(df) - 1) - offset
        if idx < MIN_ROWS_REQUIRED - 1:
            break
        res = _evaluate_df_at_index(
            symbol=sym_upper,
            df=df,
            eval_idx=idx,
            vol_avg_period=vol_avg_period,
            vol_surge_min=vol_surge_min,
            close_position_min=close_position_min,
            min_gap_history=min_gap_history,
            max_current_gap=max_current_gap,
            allow_reclaim=allow_reclaim,
            max_dma_slope=max_dma_slope,
            dma200_series=dma200_full,
        )
        if res:
            matched = res
            break

    if not matched:
        matched = _evaluate_coil_candidate(
            sym_upper,
            df,
            vol_avg_period=vol_avg_period,
            min_gap_history=min_gap_history,
            max_current_gap=max_current_gap,
            max_dma_slope=max_dma_slope,
            dma200_series=dma200_full,
        )

    close = df["close"]
    volume = df["volume"]
    high = df["high"]
    low = df["low"]
    open_s = df["open"]
    latest_close = float(close.iloc[-1])
    prev_close = float(close.iloc[-2])
    dma_now = float(dma200_full.iloc[-1]) if not np.isnan(dma200_full.iloc[-1]) else latest_close
    gap_series = (dma200_full - close) / close.replace(0, np.nan) * 100.0
    max_gap_6mo = float(gap_series.iloc[-BASE_LOOKBACK_DAYS:].max())
    norm_slope = (
        ((dma_now - float(dma200_full.iloc[-21])) / 20.0) / dma_now * 100.0
        if len(dma200_full) >= 21 and not np.isnan(dma200_full.iloc[-21]) and dma_now > 0
        else 0.0
    )
    avg_vol = float(volume.iloc[-(vol_avg_period + 1) : -1].mean())
    vol_ratio = float(volume.iloc[-1]) / avg_vol if avg_vol > 0 else 0.0
    rng = float(high.iloc[-1]) - float(low.iloc[-1])
    close_pos = (latest_close - float(low.iloc[-1])) / rng if rng > 0 else 0.5
    accum = _score_base_accumulation_detailed(close, open_s, high, low, volume, dma200_full, BASE_LOOKBACK_DAYS)
    no_new_low = latest_close >= float(close.iloc[-(BASE_NO_NEW_LOW_WINDOW + 1) : -1].min())
    dist_pct = (latest_close - dma_now) / dma_now * 100.0 if dma_now else 0.0

    tv_meta = _get_tv_universe_map().get(sym_upper, {})
    tail = df.iloc[-150:]
    tail_dma = dma200_full.iloc[-150:]
    history = []
    for dt_idx, row in tail.iterrows():
        d_val = tail_dma.loc[dt_idx]
        history.append({
            "date": str(dt_idx.date()),
            "open": round(float(row["open"]), 2),
            "high": round(float(row["high"]), 2),
            "low": round(float(row["low"]), 2),
            "close": round(float(row["close"]), 2),
            "volume": int(row["volume"]),
            "dma200": round(float(d_val), 2) if not np.isnan(d_val) else None,
        })

    base_payload = matched or {
        "symbol": sym_upper,
        "date": str(df.index[-1].date()),
        "setup_stage": "Watch",
        "dma_trend": "Declining" if norm_slope < -0.04 else ("Flattening" if norm_slope <= 0.05 else "Turning Up"),
        "close": round(latest_close, 2),
        "pct_change": round((latest_close - prev_close) / prev_close * 100.0, 2),
        "vol_ratio": round(vol_ratio, 2),
        "close_position": round(close_pos, 3),
        "turnover_cr": round((latest_close * float(volume.iloc[-1])) / 1e7, 2),
        "dma200": round(dma_now, 2),
        "dist_from_dma_pct": round(dist_pct, 2),
        "max_gap_6mo_pct": round(max_gap_6mo, 2),
        "stop_loss": round(float(low.iloc[-1]), 2),
        "stop_risk_pct": round(max(0.5, (latest_close - float(low.iloc[-1])) / latest_close * 100.0), 2),
        "accumulation_score": accum["accumulation_score"],
        "n_vol_pivots": accum["n_pivots"],
        "n_vol_surges": accum["n_surges"],
        "up_vol_surges": accum["up_surges"],
        "dist_vol_surges": accum["dist_surges"],
        "final_score": 0.0,
    }
    base_payload["sector"] = tv_meta.get("sector") or base_payload.get("sector") or "Unknown"
    base_payload["market_cap_cr"] = tv_meta.get("market_cap_cr") or base_payload.get("market_cap_cr")
    base_payload["phases"] = [
        {
            "phase": "Phase 1 · Deep Base & DMA Slope",
            "passed": (max_gap_6mo >= min_gap_history) and (norm_slope <= max_dma_slope),
            "detail": f"6M max depth {max_gap_6mo:.1f}% (>= {min_gap_history:.0f}%), DMA slope {norm_slope:+.3f}%/d",
        },
        {
            "phase": "Phase 2 · Floor & 200-DMA Proximity",
            "passed": no_new_low and abs(dist_pct) <= max_current_gap,
            "detail": f"{'No' if no_new_low else 'Made'} 10D closing low; {dist_pct:+.2f}% vs 200-DMA",
        },
        {
            "phase": "Phase 3 · Institutional Accumulation",
            "passed": accum["accumulation_score"] >= 30.0,
            "detail": f"Score {accum['accumulation_score']:.1f} · {accum['n_pivots']} pivots · {accum['up_surges']} up / {accum['dist_surges']} down surges",
        },
        {
            "phase": "Phase 4 · Volume Breakout Candle",
            "passed": bool(matched and matched.get("setup_stage") in ("DMA Reclaim", "Below-DMA Surge")),
            "detail": f"Signal {base_payload.get('date')}: Vol {base_payload.get('vol_ratio', vol_ratio):.2f}x, Close Pos {(base_payload.get('close_position', close_pos) * 100):.0f}%",
        },
    ]
    base_payload["history"] = history
    return base_payload


# ---------------------------------------------------------------------------
# Public API: Screen a list of symbols (backwards-compat + enhanced bundle)
# ---------------------------------------------------------------------------
def screen_bull_snort(
    symbols: List[str],
    vol_avg_period: int = DEFAULT_VOL_AVG_PERIOD,
    vol_surge_min: float = DEFAULT_VOL_SURGE_MIN,
    close_position_min: float = DEFAULT_CLOSE_POSITION_MIN,
    min_gap_history: float = DEFAULT_MIN_GAP_HISTORY,
    max_current_gap: float = DEFAULT_MAX_CURRENT_GAP,
    allow_yfinance: bool = False,
) -> List[Dict[str, Any]]:
    """Run ``compute_bull_snort`` for each symbol in *symbols* and return qualifying results."""
    bundle = screen_bull_snort_enhanced(
        symbols=symbols,
        vol_avg_period=vol_avg_period,
        vol_surge_min=vol_surge_min,
        close_position_min=close_position_min,
        min_gap_history=min_gap_history,
        max_current_gap=max_current_gap,
        allow_yfinance=allow_yfinance,
        lookback_days=1,
        allow_reclaim=False,
        max_dma_slope=0.0,
        include_coils=False,
        call_compute_fn=True,
    )
    return bundle["data"]


def screen_bull_snort_enhanced(
    symbols: List[str],
    vol_avg_period: int = DEFAULT_VOL_AVG_PERIOD,
    vol_surge_min: float = DEFAULT_VOL_SURGE_MIN,
    close_position_min: float = DEFAULT_CLOSE_POSITION_MIN,
    min_gap_history: float = DEFAULT_MIN_GAP_HISTORY,
    max_current_gap: float = DEFAULT_MAX_CURRENT_GAP,
    allow_yfinance: bool = False,
    lookback_days: int = 5,
    allow_reclaim: bool = True,
    max_dma_slope: float = DEFAULT_MAX_DMA_SLOPE,
    min_turnover_cr: float = 0.0,
    include_coils: bool = True,
    max_stale_days: int = 5,
    call_compute_fn: bool = False,
) -> Dict[str, Any]:
    """Enhanced Stage 1B->2 Bull Snort scanner returning active setups, coils, and freshness metadata."""
    results: List[Dict[str, Any]] = []
    coils: List[Dict[str, Any]] = []
    skipped: List[str] = []
    phase_kills = {"p1_gap": 0, "p1_slope": 0, "p2_gap": 0, "p4_candle": 0}

    if not symbols:
        return {
            "data": [],
            "coils": [],
            "meta": {
                "universe_count": 0,
                "fresh_count": 0,
                "stale_count": 0,
                "latest_bar_date": None,
                "market_latest_date": None,
                "needs_sync": False,
            },
        }

    latest_global_str, majority_ref_str, bars_dict = _load_recent_bars_batch()
    tv_map = _get_tv_universe_map() if not call_compute_fn else {}

    stale_count = 0
    fresh_count = 0
    ref_date_cmp = majority_ref_str or latest_global_str

    from concurrent.futures import ThreadPoolExecutor

    def process_symbol(sym: str):
        nonlocal stale_count, fresh_count
        try:
            local_raw = bars_dict.get(sym)
            # In unit tests, tests mock fetch_historical_prices while bars_dict may be empty
            data = _fetch_local_prices(
                sym,
                latest_global_date=ref_date_cmp,
                local_bars=local_raw,
                max_stale_days=0 if call_compute_fn else max_stale_days,
            )
            if data is None:
                if call_compute_fn or allow_yfinance or len(symbols) <= 50:
                    data = fetch_historical_prices(sym, range_str="2y")
                elif local_raw and len(local_raw) >= MIN_ROWS_REQUIRED:
                    # Surface stale bar count cleanly without wasting HTTP calls on 2,000 tickers
                    return ("STALE", None)
                else:
                    return ("MISSING", None)
            elif len(data) < MIN_ROWS_REQUIRED and (allow_yfinance or call_compute_fn or len(symbols) <= 50):
                fetched = fetch_historical_prices(sym, range_str="2y")
                if fetched:
                    data = fetched

            if ref_date_cmp and data and call_compute_fn:
                latest_data_str = data[-1]["date"]
                if latest_data_str < ref_date_cmp:
                    return ("STALE", None)

            if not _has_sufficient_history(sym, data):
                return ("SKIP", None)

            if call_compute_fn:
                res = compute_bull_snort(
                    sym,
                    vol_avg_period=vol_avg_period,
                    vol_surge_min=vol_surge_min,
                    close_position_min=close_position_min,
                    min_gap_history=min_gap_history,
                    max_current_gap=max_current_gap,
                    data=data,
                    debug_counter=phase_kills,
                )
                return ("OK", (res, None))

            df = _prepare_ohlcv_df(data)
            dma200_full = df["close"].rolling(200).mean()
            matched = None
            for offset in range(max(1, int(lookback_days))):
                idx = (len(df) - 1) - offset
                if idx < MIN_ROWS_REQUIRED - 1:
                    break
                res = _evaluate_df_at_index(
                    symbol=sym,
                    df=df,
                    eval_idx=idx,
                    vol_avg_period=vol_avg_period,
                    vol_surge_min=vol_surge_min,
                    close_position_min=close_position_min,
                    min_gap_history=min_gap_history,
                    max_current_gap=max_current_gap,
                    allow_reclaim=allow_reclaim,
                    max_dma_slope=max_dma_slope,
                    debug_counter=phase_kills if offset == 0 else None,
                    dma200_series=dma200_full,
                )
                if res:
                    matched = res
                    break

            coil = None
            if matched is None and include_coils:
                coil = _evaluate_coil_candidate(
                    symbol=sym,
                    df=df,
                    vol_avg_period=vol_avg_period,
                    min_gap_history=min_gap_history,
                    max_current_gap=max_current_gap,
                    max_dma_slope=max_dma_slope,
                    dma200_series=dma200_full,
                )

            return ("OK", (matched, coil))
        except Exception as exc:
            logger.error(f"Error processing symbol {sym}: {exc}")
            return ("ERR", None)

    max_workers = 15 if (allow_yfinance or len(symbols) <= 50) else 6
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        outcomes = list(executor.map(process_symbol, symbols))

    for sym, (status, payload) in zip(symbols, outcomes):
        if status == "SKIP":
            skipped.append(sym)
            continue
        if status == "STALE":
            stale_count += 1
            continue
        if status != "OK" or not payload:
            continue
        fresh_count += 1
        res, coil = payload
        tv_meta = tv_map.get(sym.upper(), {})
        if res:
            if min_turnover_cr and (res.get("turnover_cr") or 0.0) < min_turnover_cr:
                continue
            if not call_compute_fn:
                res["sector"] = tv_meta.get("sector") or "Unknown"
                res["market_cap_cr"] = tv_meta.get("market_cap_cr")
            results.append(res)
        elif coil:
            if min_turnover_cr and (coil.get("turnover_cr") or 0.0) < min_turnover_cr:
                continue
            if not call_compute_fn:
                coil["sector"] = tv_meta.get("sector") or "Unknown"
                coil["market_cap_cr"] = tv_meta.get("market_cap_cr")
            coils.append(coil)

    if skipped:
        try:
            current_app.config.setdefault("BULL_SNORT_SKIPPED", set()).update(skipped)
        except RuntimeError:
            pass

    if any(phase_kills.values()):
        logger.info(f"Bull Snort phase rejection counts: {phase_kills}")

    results.sort(key=lambda x: (-(x.get("days_ago") or 0), x.get("final_score", 0)), reverse=True)
    coils.sort(key=lambda x: x.get("coil_score", 0), reverse=True)

    return {
        "data": results,
        "coils": coils[:60],
        "meta": {
            "universe_count": len(symbols),
            "fresh_count": fresh_count,
            "stale_count": stale_count,
            "latest_bar_date": majority_ref_str or latest_global_str,
            "global_max_date": latest_global_str,
            "needs_sync": stale_count > max(10, int(len(symbols) * 0.25)),
            "phase_kills": phase_kills,
        },
    }


# ---------------------------------------------------------------------------
# Fast Incremental EOD Universe Delta Sync
# ---------------------------------------------------------------------------
def sync_daily_bars_delta(
    symbols: Optional[List[str]] = None,
    chunk_size: int = 100,
    max_chunks: Optional[int] = None,
) -> Dict[str, Any]:
    """Incrementally sync market_cap_cache (via 1 TradingView scan) and missing daily_bars tails."""
    import sqlite3
    import yfinance as yf
    from app.database import get_nse_symbols_by_marketcap

    t0 = time.time()
    tv_map = _get_tv_universe_map(force_refresh=True)

    conn = sqlite3.connect("scan_history.db", timeout=20.0)
    cur = conn.cursor()

    # 1. Refresh market_cap_cache cleanly from single TradingView India scan
    mcap_updated = 0
    if tv_map:
        mcap_rows = [
            (sym, int(meta["market_cap_inr"]))
            for sym, meta in tv_map.items()
            if meta.get("market_cap_inr")
        ]
        if mcap_rows:
            cur.executemany(
                "INSERT OR REPLACE INTO market_cap_cache (ticker, market_cap_inr, fetched_at) "
                "VALUES (?, ?, datetime('now'))",
                mcap_rows,
            )
            conn.commit()
            mcap_updated = len(mcap_rows)

    if symbols is None:
        conn.close()
        symbols = get_nse_symbols_by_marketcap()
        conn = sqlite3.connect("scan_history.db", timeout=20.0)
        cur = conn.cursor()

    # 2. Identify existing max trade_date per target symbol
    existing_max: Dict[str, str] = {}
    for sym, mx in cur.execute("SELECT symbol, MAX(trade_date) FROM daily_bars GROUP BY symbol").fetchall():
        existing_max[sym] = mx

    today_dt = datetime.now().date()
    today_str = today_dt.strftime("%Y-%m-%d")

    stale_syms: List[str] = []
    oldest_gap_dt = today_dt
    for sym in symbols:
        mx = existing_max.get(sym)
        if not mx:
            stale_syms.append(sym)
            oldest_gap_dt = min(oldest_gap_dt, today_dt - timedelta(days=365))
            continue
        try:
            mx_dt = datetime.strptime(mx, "%Y-%m-%d").date()
            # Consider behind if > 3 calendar days old (weekend buffer) or behind weekday close
            if (today_dt - mx_dt).days >= 1:
                stale_syms.append(sym)
                if mx_dt < oldest_gap_dt:
                    oldest_gap_dt = mx_dt
        except Exception:
            stale_syms.append(sym)

    conn.close()
    if not stale_syms:
        return {
            "synced_symbols": 0,
            "rows_upserted": 0,
            "mcap_updated": mcap_updated,
            "elapsed_sec": round(time.time() - t0, 2),
        }

    # Sort newest-stale first so nearly up-to-date chunks only download a short tail
    stale_syms.sort(key=lambda s: existing_max.get(s, "1900-01-01"), reverse=True)
    rows_upserted = 0
    synced_symbols = 0

    chunks = [stale_syms[i : i + chunk_size] for i in range(0, len(stale_syms), chunk_size)]
    if max_chunks is not None:
        chunks = chunks[:max_chunks]

    for chunk in chunks:
        chunk_oldest = today_dt - timedelta(days=10)
        for s in chunk:
            mx_s = existing_max.get(s)
            if not mx_s:
                chunk_oldest = today_dt - timedelta(days=365)
                break
            try:
                mx_dt = datetime.strptime(mx_s, "%Y-%m-%d").date()
                if mx_dt < chunk_oldest:
                    chunk_oldest = mx_dt
            except Exception:
                chunk_oldest = today_dt - timedelta(days=365)
                break
        start_str = max(chunk_oldest - timedelta(days=5), today_dt - timedelta(days=730)).strftime("%Y-%m-%d")
        yf_tickers = [f"{s}.NS" for s in chunk]
        try:
            df_bulk = yf.download(
                yf_tickers,
                start=start_str,
                end=(today_dt + timedelta(days=1)).strftime("%Y-%m-%d"),
                group_by="ticker",
                progress=False,
                threads=True,
                auto_adjust=False,
            )
        except Exception as exc:
            logger.warning(f"yf.download chunk failed: {exc}")
            continue

        if df_bulk is None or df_bulk.empty:
            continue

        is_multi = isinstance(df_bulk.columns, pd.MultiIndex)
        upsert_rows: List[Tuple] = []

        for sym in chunk:
            yf_key = f"{sym}.NS"
            try:
                sub = df_bulk[yf_key] if is_multi else df_bulk
            except KeyError:
                continue
            if sub is None or sub.empty:
                continue

            sub = sub.dropna(subset=["Close"])
            sym_cutoff = existing_max.get(sym, "1900-01-01")
            sym_added = 0
            for idx_dt, r in sub.iterrows():
                dt_str = idx_dt.strftime("%Y-%m-%d") if hasattr(idx_dt, "strftime") else str(idx_dt)[:10]
                if dt_str <= sym_cutoff or dt_str > today_str:
                    continue
                cl = r.get("Close")
                if pd.isna(cl) or float(cl) <= 0:
                    continue
                op = float(r.get("Open")) if not pd.isna(r.get("Open")) else float(cl)
                hi = float(r.get("High")) if not pd.isna(r.get("High")) else float(cl)
                lo = float(r.get("Low")) if not pd.isna(r.get("Low")) else float(cl)
                vol = int(r.get("Volume")) if not pd.isna(r.get("Volume")) else 0
                upsert_rows.append((sym, "NSE", dt_str, op, hi, lo, float(cl), vol))
                sym_added += 1
            if sym_added > 0:
                synced_symbols += 1

        if upsert_rows:
            conn_w = sqlite3.connect("scan_history.db", timeout=20.0)
            cur_w = conn_w.cursor()
            cur_w.executemany(
                "INSERT OR REPLACE INTO daily_bars (symbol, exchange, trade_date, open, high, low, close, volume) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                upsert_rows,
            )
            conn_w.commit()
            conn_w.close()
            rows_upserted += len(upsert_rows)

    return {
        "synced_symbols": synced_symbols,
        "rows_upserted": rows_upserted,
        "mcap_updated": mcap_updated,
        "elapsed_sec": round(time.time() - t0, 2),
    }
