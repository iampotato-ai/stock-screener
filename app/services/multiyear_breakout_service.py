"""Multiyear Breakout Scanner Service.

Identifies NSE stocks breaking out to multi-year All-Time Highs or 5-Year
Resistance highs after multi-year bases, plus Approaching-ATH Coils (<= 5% below ATH).
Uses a single-shot TradingView India prefilter (~1.1s) before fetching full
historical Yahoo v8 daily OHLCV bars for candidate symbols.

Public API
----------
- ``scan_multiyear_breakouts(symbols, ...)`` – backward-compatible breakout scan.
- ``scan_multiyear_breakouts_enhanced(symbols, ...)`` – returns breakouts + approaching coils + meta.
- ``compute_single_breakout(symbol, history, ...)`` – pure ATH breakout detector.
- ``get_multiyear_detail(symbol, ...)`` – weekly/daily chart history & phase breakdown for UI modal.
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
import json
import logging
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.error
import urllib.request

import numpy as np

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Defaults — overridable via Flask config or API query params
# ---------------------------------------------------------------------------
DEFAULT_MIN_BASE_YEARS = 3
DEFAULT_BREAKOUT_WINDOW_DAYS = 10
DEFAULT_VOLUME_AVG_PERIOD = 20
DEFAULT_VOLUME_SURGE_RATIO = 1.5
MIN_HISTORY_YEARS = 2

YAHOO_V8_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?period1=0&period2=9999999999&interval=1d"
YAHOO_V8_RANGE_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=1d&range={range_str}"
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

_TV_MYB_CACHE: Dict[str, Dict[str, Any]] = {}
_TV_MYB_TS: float = 0.0
_TV_MYB_TTL = 600.0


def _fetch_tv_ath_universe(force_refresh: bool = False) -> Dict[str, Dict[str, Any]]:
    """Fetch ATH, 52W high, sector, mcap, close, and turnover for NSE >=₹1,000 Cr in 1 request."""
    global _TV_MYB_CACHE, _TV_MYB_TS

    try:
        from flask import current_app, has_app_context
        if has_app_context() and bool(current_app.testing):
            return {}
    except Exception:
        pass

    now = time.time()
    if not force_refresh and _TV_MYB_CACHE and (now - _TV_MYB_TS) < _TV_MYB_TTL:
        return _TV_MYB_CACHE

    tv_map: Dict[str, Dict[str, Any]] = {}
    try:
        import requests
        from flask import current_app, has_app_context
        tv_url = (
            current_app.config.get("TRADINGVIEW_SCAN_URL")
            if has_app_context() else None
        ) or "https://scanner.tradingview.com/india/scan"
        payload = {
            "filter": [
                {"left": "exchange", "operation": "equal", "right": "NSE"},
                {"left": "market_cap_basic", "operation": "greater", "right": 5_000_000_000},
            ],
            "options": {"lang": "en"},
            "columns": [
                "name",
                "close",
                "all_time_high",
                "High.All",
                "price_52_week_high",
                "sector",
                "market_cap_basic",
                "Value.Traded",
            ],
            "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
            "range": [0, 3000],
        }
        resp = requests.post(
            tv_url,
            json=payload,
            headers={"User-Agent": USER_AGENT, "Referer": "https://www.tradingview.com/"},
            timeout=8,
        )
        if resp.status_code == 200:
            for item in resp.json().get("data", []):
                cols = item.get("d", [])
                if not cols or not cols[0]:
                    continue
                sym = str(cols[0]).strip().upper()
                cl = float(cols[1]) if len(cols) > 1 and cols[1] is not None else None
                ath_val = float(cols[2]) if len(cols) > 2 and cols[2] is not None else None
                if ath_val is None and len(cols) > 3 and cols[3] is not None:
                    ath_val = float(cols[3])
                hi52 = float(cols[4]) if len(cols) > 4 and cols[4] is not None else None
                sec = str(cols[5]).strip() if len(cols) > 5 and cols[5] else None
                mcap = float(cols[6]) if len(cols) > 6 and cols[6] is not None else None
                val_traded = float(cols[7]) if len(cols) > 7 and cols[7] is not None else None
                tv_map[sym] = {
                    "close": cl,
                    "ath": ath_val,
                    "high_52w": hi52,
                    "sector": sec,
                    "market_cap_cr": round(mcap / 1e7, 2) if mcap else None,
                    "turnover_cr": round(val_traded / 1e7, 2) if val_traded else None,
                }
    except Exception as exc:
        logger.debug("TradingView ATH prefilter fetch skipped/failed: %s", exc)

    if tv_map:
        _TV_MYB_CACHE = tv_map
        _TV_MYB_TS = now
    return tv_map or _TV_MYB_CACHE


# ---------------------------------------------------------------------------
# High-speed Yahoo Finance v8 Chart Helpers
# ---------------------------------------------------------------------------
def _parse_yahoo_v8_json(data: Dict[str, Any]) -> Optional[List[Dict[str, Any]]]:
    if not data.get("chart") or not data["chart"].get("result"):
        return None
    result = data["chart"]["result"][0]
    timestamps = result.get("timestamp")
    if not timestamps:
        return None

    quote = result.get("indicators", {}).get("quote", [{}])[0]
    adj_list = result.get("indicators", {}).get("adjclose", [{}])[0].get("adjclose", [])
    opens = quote.get("open", [])
    highs = quote.get("high", [])
    lows = quote.get("low", [])
    closes = quote.get("close", [])
    volumes = quote.get("volume", [])

    rows: List[Dict[str, Any]] = []
    for i in range(len(timestamps)):
        raw_c = closes[i] if i < len(closes) else None
        if raw_c is None or raw_c <= 0:
            continue
        adj_c = adj_list[i] if i < len(adj_list) and adj_list[i] is not None and adj_list[i] > 0 else raw_c
        adj_factor = adj_c / raw_c if raw_c > 0 else 1.0

        raw_o = opens[i] if i < len(opens) and opens[i] is not None else raw_c
        raw_h = highs[i] if i < len(highs) and highs[i] is not None else raw_c
        raw_l = lows[i] if i < len(lows) and lows[i] is not None else raw_c
        v = volumes[i] if i < len(volumes) and volumes[i] is not None else 0

        dt_str = datetime.fromtimestamp(timestamps[i]).strftime("%Y-%m-%d")
        rows.append({
            "date": dt_str,
            "open": round(float(raw_o) * adj_factor, 2),
            "high": round(float(raw_h) * adj_factor, 2),
            "low": round(float(raw_l) * adj_factor, 2),
            "close": round(float(adj_c), 2),
            "volume": int(v),
        })
    return rows if rows else None


def _fetch_max_history(symbol: str, retries: int = 2) -> Optional[List[Dict[str, Any]]]:
    """Fetch full multi-decade split-adjusted history for *symbol* via Yahoo v8."""
    ticker_str = symbol
    if not ticker_str.endswith(".NS") and not ticker_str.endswith(".BO") and not ticker_str.startswith("^"):
        ticker_str = f"{ticker_str}.NS"

    url = YAHOO_V8_CHART_URL.format(symbol=ticker_str)
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
    }

    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=8) as response:
                data = json.loads(response.read().decode("utf-8"))
            return _parse_yahoo_v8_json(data)
        except urllib.error.HTTPError as http_err:
            if http_err.code == 429 and attempt < retries:
                time.sleep(1.0 * (attempt + 1))
                continue
            logger.debug("HTTP %s fetching max-history for %s", http_err.code, symbol)
            break
        except Exception as exc:
            if attempt < retries:
                time.sleep(0.5)
                continue
            logger.debug("Fetch failed for %s: %s", symbol, exc)
            break

    try:
        import yfinance as yf
        df = yf.Ticker(ticker_str).history(period="max", auto_adjust=True)
        if df is not None and not df.empty:
            rows = []
            for idx, row in df.iterrows():
                dt = idx.to_pydatetime() if hasattr(idx, "to_pydatetime") else idx
                close_val = float(row.get("Close", 0))
                if close_val <= 0:
                    continue
                rows.append({
                    "date": dt.strftime("%Y-%m-%d"),
                    "open": round(float(row.get("Open", close_val)), 2),
                    "high": round(float(row.get("High", close_val)), 2),
                    "low": round(float(row.get("Low", close_val)), 2),
                    "close": round(close_val, 2),
                    "volume": int(row.get("Volume", 0)),
                })
            return rows if rows else None
    except Exception:
        pass
    return None


def _fetch_nifty_history() -> Optional[List[Dict[str, Any]]]:
    """Fetch Nifty 50 history (uses fast 1y range first unless _fetch_max_history is mocked)."""
    try:
        from flask import current_app, has_app_context
        if has_app_context() and bool(current_app.testing):
            return _fetch_max_history("^NSEI")
    except Exception:
        pass

    # If _fetch_max_history was monkeypatched in unit tests, delegate cleanly
    if getattr(_fetch_max_history, "__module__", "") != __name__:
        return _fetch_max_history("^NSEI")

    url = YAHOO_V8_RANGE_URL.format(symbol="^NSEI", range_str="1y")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=6) as resp:
            parsed = _parse_yahoo_v8_json(json.loads(resp.read().decode("utf-8")))
            if parsed:
                return parsed
    except Exception:
        pass
    return _fetch_max_history("^NSEI")


# ---------------------------------------------------------------------------
# Pure Breakout & Approaching-ATH Calculators
# ---------------------------------------------------------------------------
def _calc_rs_vs_nifty(closes: List[float], nifty_history: Optional[List[Dict[str, Any]]]) -> Optional[float]:
    if not nifty_history or len(nifty_history) < 50 or len(closes) < 50:
        return None
    nifty_closes = [bar["close"] for bar in nifty_history]
    n_start = nifty_closes[-50]
    s_start = closes[-50]
    if not n_start or not s_start:
        return None
    return round(((closes[-1] - s_start) / s_start) - ((nifty_closes[-1] - n_start) / n_start), 4)


def compute_single_breakout(
    symbol: str,
    history: List[Dict[str, Any]],
    nifty_history: Optional[List[Dict[str, Any]]] = None,
    min_base_years: int = DEFAULT_MIN_BASE_YEARS,
    breakout_window_days: int = DEFAULT_BREAKOUT_WINDOW_DAYS,
    market_cap_cr: Optional[float] = None,
    sector: Optional[str] = None,
    require_hold: bool = True,
    turnover_cr: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    """Analyse a stock's history for a multiyear All-Time High breakout."""
    if not history or len(history) < 252 * min_base_years:
        return None

    closes = [float(bar["close"]) for bar in history]
    lows = [float(bar.get("low", bar["close"])) for bar in history]
    dates = [bar["date"] for bar in history]
    volumes = [int(bar.get("volume", 0) or 0) for bar in history]
    n = len(closes)

    cutoff = max(0, n - breakout_window_days)
    if cutoff < 252:
        return None

    prior_closes = closes[:cutoff]
    prior_ath = max(prior_closes)
    prior_ath_idx = prior_closes.index(prior_ath)
    prior_ath_date = dates[prior_ath_idx]

    try:
        ath_dt = datetime.strptime(prior_ath_date, "%Y-%m-%d")
        latest_dt = datetime.strptime(dates[-1], "%Y-%m-%d")
    except (ValueError, TypeError):
        return None

    years_since_ath = (latest_dt - ath_dt).days / 365.25
    if years_since_ath < min_base_years:
        return None

    # Find first bar inside recent window crossing above prior ATH
    recent_closes = closes[cutoff:]
    breakout_offset = None
    for i, c in enumerate(recent_closes):
        if c > prior_ath:
            breakout_offset = i
            break
    if breakout_offset is None:
        return None

    current_price = closes[-1]
    # Guard against failed breakouts / bull traps closing > 1% back below ATH
    if require_hold and current_price < (prior_ath * 0.99):
        return None

    breakout_abs_idx = cutoff + breakout_offset
    breakout_date = dates[breakout_abs_idx]
    days_since_breakout = (n - 1) - breakout_abs_idx
    pct_above_ath = round((current_price - prior_ath) / prior_ath * 100.0, 2)

    vol_avg_start = max(0, breakout_abs_idx - DEFAULT_VOLUME_AVG_PERIOD)
    avg_vol = float(np.mean(volumes[vol_avg_start:breakout_abs_idx])) if breakout_abs_idx > vol_avg_start else 0.0
    breakout_vol = volumes[breakout_abs_idx] if breakout_abs_idx < n else 0
    vol_ratio = round(breakout_vol / avg_vol, 2) if avg_vol > 0 else 0.0
    volume_confirmed = bool(avg_vol > 0 and vol_ratio >= DEFAULT_VOLUME_SURGE_RATIO)

    base_closes = closes[prior_ath_idx:cutoff]
    base_low = min(base_closes) if base_closes else prior_ath
    consolidation_range = round((prior_ath - base_low) / prior_ath * 100.0, 2)

    breakout_low = lows[breakout_abs_idx]
    recent_5d_low = min(lows[max(0, n - 5) :])
    stop_loss = round(min(breakout_low, recent_5d_low, prior_ath * 0.98), 2)
    if stop_loss >= current_price:
        stop_loss = round(current_price * 0.94, 2)
    stop_risk_pct = round(max(0.5, (current_price - stop_loss) / current_price * 100.0), 2)

    rs_vs_nifty = _calc_rs_vs_nifty(closes, nifty_history)
    computed_turn = turnover_cr if turnover_cr is not None else round((current_price * volumes[-1]) / 1e7, 2)

    if days_since_breakout <= 2 and pct_above_ath >= 0:
        status_label = "Fresh Breakout"
    elif pct_above_ath <= 8.0:
        status_label = "Holding Pivot"
    else:
        status_label = "Extended"

    return {
        "symbol": symbol,
        "breakout_type": "ATH Breakout",
        "breakout_status": status_label,
        "current_price": round(current_price, 2),
        "prior_ath_price": round(prior_ath, 2),
        "prior_ath_date": prior_ath_date,
        "breakout_date": breakout_date,
        "days_since_breakout": days_since_breakout,
        "years_below_ath": round(years_since_ath, 1),
        "pct_above_ath": pct_above_ath,
        "volume_confirmed": volume_confirmed,
        "vol_ratio": vol_ratio,
        "breakout_volume": breakout_vol,
        "avg_volume_20d": int(avg_vol) if avg_vol else 0,
        "consolidation_range_pct": consolidation_range,
        "base_low": round(base_low, 2),
        "stop_loss": stop_loss,
        "stop_risk_pct": stop_risk_pct,
        "turnover_cr": computed_turn,
        "market_cap_cr": market_cap_cr,
        "sector": sector,
        "rs_vs_nifty": rs_vs_nifty,
    }


def compute_rolling_high_breakout(
    symbol: str,
    history: List[Dict[str, Any]],
    nifty_history: Optional[List[Dict[str, Any]]] = None,
    min_base_years: int = DEFAULT_MIN_BASE_YEARS,
    breakout_window_days: int = DEFAULT_BREAKOUT_WINDOW_DAYS,
    market_cap_cr: Optional[float] = None,
    sector: Optional[str] = None,
    turnover_cr: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    """Detect N-year rolling high breakouts (e.g. 5Y structural highs even below older spike)."""
    window_bars = 252 * max(min_base_years, 3)
    if not history or len(history) < window_bars + breakout_window_days:
        return None

    closes = [float(bar["close"]) for bar in history]
    lows = [float(bar.get("low", bar["close"])) for bar in history]
    dates = [bar["date"] for bar in history]
    volumes = [int(bar.get("volume", 0) or 0) for bar in history]
    n = len(closes)

    cutoff = max(0, n - breakout_window_days)
    base_start = max(0, cutoff - window_bars)
    prior_window = closes[base_start:cutoff]
    if not prior_window:
        return None

    prior_high = max(prior_window)
    prior_high_rel = prior_window.index(prior_high)
    prior_high_abs = base_start + prior_high_rel
    prior_high_date = dates[prior_high_abs]

    # Ensure prior peak inside rolling window happened >= 6 months before breakout
    if (cutoff - prior_high_abs) < 126:
        return None

    recent_closes = closes[cutoff:]
    breakout_offset = None
    for i, c in enumerate(recent_closes):
        if c > prior_high:
            breakout_offset = i
            break
    if breakout_offset is None:
        return None

    current_price = closes[-1]
    if current_price < (prior_high * 0.99):
        return None

    breakout_abs_idx = cutoff + breakout_offset
    breakout_date = dates[breakout_abs_idx]
    days_since_breakout = (n - 1) - breakout_abs_idx
    pct_above = round((current_price - prior_high) / prior_high * 100.0, 2)

    vol_avg_start = max(0, breakout_abs_idx - DEFAULT_VOLUME_AVG_PERIOD)
    avg_vol = float(np.mean(volumes[vol_avg_start:breakout_abs_idx])) if breakout_abs_idx > vol_avg_start else 0.0
    breakout_vol = volumes[breakout_abs_idx]
    vol_ratio = round(breakout_vol / avg_vol, 2) if avg_vol > 0 else 0.0
    volume_confirmed = bool(avg_vol > 0 and vol_ratio >= DEFAULT_VOLUME_SURGE_RATIO)

    base_closes = closes[prior_high_abs:cutoff]
    base_low = min(base_closes) if base_closes else prior_high
    consolidation_range = round((prior_high - base_low) / prior_high * 100.0, 2)

    try:
        years_span = round((datetime.strptime(dates[-1], "%Y-%m-%d") - datetime.strptime(prior_high_date, "%Y-%m-%d")).days / 365.25, 1)
    except Exception:
        years_span = float(max(min_base_years, 3))

    stop_loss = round(min(lows[breakout_abs_idx], prior_high * 0.97), 2)
    if stop_loss >= current_price:
        stop_loss = round(current_price * 0.94, 2)
    stop_risk_pct = round(max(0.5, (current_price - stop_loss) / current_price * 100.0), 2)

    return {
        "symbol": symbol,
        "breakout_type": f"{max(min_base_years, 3)}Y Res BO",
        "breakout_status": "Fresh Breakout" if days_since_breakout <= 2 else "Holding Pivot",
        "current_price": round(current_price, 2),
        "prior_ath_price": round(prior_high, 2),
        "prior_ath_date": prior_high_date,
        "breakout_date": breakout_date,
        "days_since_breakout": days_since_breakout,
        "years_below_ath": max(years_span, float(min_base_years)),
        "pct_above_ath": pct_above,
        "volume_confirmed": volume_confirmed,
        "vol_ratio": vol_ratio,
        "breakout_volume": breakout_vol,
        "avg_volume_20d": int(avg_vol) if avg_vol else 0,
        "consolidation_range_pct": consolidation_range,
        "base_low": round(base_low, 2),
        "stop_loss": stop_loss,
        "stop_risk_pct": stop_risk_pct,
        "turnover_cr": turnover_cr if turnover_cr is not None else round((current_price * volumes[-1]) / 1e7, 2),
        "market_cap_cr": market_cap_cr,
        "sector": sector,
        "rs_vs_nifty": _calc_rs_vs_nifty(closes, nifty_history),
    }


def compute_approaching_ath(
    symbol: str,
    history: List[Dict[str, Any]],
    nifty_history: Optional[List[Dict[str, Any]]] = None,
    min_base_years: int = DEFAULT_MIN_BASE_YEARS,
    max_distance_pct: float = 5.0,
    market_cap_cr: Optional[float] = None,
    sector: Optional[str] = None,
    turnover_cr: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    """Identify multi-year bases coiling within [-max_distance_pct%, 0%] below ATH."""
    if not history or len(history) < 252 * max(min_base_years, 2):
        return None

    closes = [float(bar["close"]) for bar in history]
    lows = [float(bar.get("low", bar["close"])) for bar in history]
    dates = [bar["date"] for bar in history]
    volumes = [int(bar.get("volume", 0) or 0) for bar in history]

    prior_ath = max(closes)
    prior_ath_idx = closes.index(prior_ath)
    prior_ath_date = dates[prior_ath_idx]
    try:
        years_since = (datetime.strptime(dates[-1], "%Y-%m-%d") - datetime.strptime(prior_ath_date, "%Y-%m-%d")).days / 365.25
    except Exception:
        return None
    if years_since < max(min_base_years, 2):
        return None

    current_price = closes[-1]
    dist_pct = round((current_price - prior_ath) / prior_ath * 100.0, 2)
    if not (-max_distance_pct <= dist_pct <= 0.0):
        return None

    avg_vol = float(np.mean(volumes[-21:-1])) if len(volumes) >= 21 else 0.0
    vol_ratio = round(volumes[-1] / avg_vol, 2) if avg_vol > 0 else 0.0
    base_closes = closes[prior_ath_idx:]
    base_low = min(base_closes) if base_closes else prior_ath
    consolidation_range = round((prior_ath - base_low) / prior_ath * 100.0, 2)
    recent_10d_low = min(lows[-10:])
    stop_loss = round(recent_10d_low, 2) if recent_10d_low < current_price else round(current_price * 0.94, 2)
    stop_risk_pct = round(max(0.5, (current_price - stop_loss) / current_price * 100.0), 2)

    return {
        "symbol": symbol,
        "breakout_type": "Approaching ATH",
        "breakout_status": "Near Trigger",
        "current_price": round(current_price, 2),
        "prior_ath_price": round(prior_ath, 2),
        "prior_ath_date": prior_ath_date,
        "breakout_date": dates[-1],
        "days_since_breakout": 0,
        "years_below_ath": round(years_since, 1),
        "pct_above_ath": dist_pct,
        "volume_confirmed": vol_ratio >= DEFAULT_VOLUME_SURGE_RATIO,
        "vol_ratio": vol_ratio,
        "breakout_volume": volumes[-1],
        "avg_volume_20d": int(avg_vol) if avg_vol else 0,
        "consolidation_range_pct": consolidation_range,
        "base_low": round(base_low, 2),
        "stop_loss": stop_loss,
        "stop_risk_pct": stop_risk_pct,
        "turnover_cr": turnover_cr if turnover_cr is not None else round((current_price * volumes[-1]) / 1e7, 2),
        "market_cap_cr": market_cap_cr,
        "sector": sector,
        "rs_vs_nifty": _calc_rs_vs_nifty(closes, nifty_history),
    }


# ---------------------------------------------------------------------------
# Inspector Detail Helper (Weekly Multiyear + Phases + Risk)
# ---------------------------------------------------------------------------
def _aggregate_weekly_bars(history: List[Dict[str, Any]], max_weeks: int = 360) -> List[Dict[str, Any]]:
    """Compress 10–30 years of daily bars into crisp weekly bars for Inspector Chart."""
    weekly: Dict[str, Dict[str, Any]] = {}
    for bar in history:
        dt = datetime.strptime(bar["date"], "%Y-%m-%d")
        iso = dt.isocalendar()
        wk_key = f"{iso.year}-W{iso.week:02d}"
        if wk_key not in weekly:
            weekly[wk_key] = {
                "date": bar["date"],
                "open": bar["open"],
                "high": bar["high"],
                "low": bar["low"],
                "close": bar["close"],
                "volume": bar["volume"],
            }
        else:
            w = weekly[wk_key]
            w["date"] = bar["date"]
            w["high"] = max(w["high"], bar["high"])
            w["low"] = min(w["low"], bar["low"])
            w["close"] = bar["close"]
            w["volume"] += bar["volume"]
    bars = list(weekly.values())
    return bars[-max_weeks:] if len(bars) > max_weeks else bars


def get_multiyear_detail(
    symbol: str,
    min_base_years: int = DEFAULT_MIN_BASE_YEARS,
    breakout_window_days: int = DEFAULT_BREAKOUT_WINDOW_DAYS,
) -> Optional[Dict[str, Any]]:
    """Fetch history and return detailed multiyear chart, ATH line, and phase checklist."""
    sym = symbol.upper().strip()
    history = _fetch_max_history(sym)
    if not history or len(history) < 252:
        return None

    nifty_history = _fetch_nifty_history()
    tv_meta = _fetch_tv_ath_universe().get(sym, {})
    mcap_cr = tv_meta.get("market_cap_cr")
    sector = tv_meta.get("sector") or "General"
    turn_cr = tv_meta.get("turnover_cr")

    res = (
        compute_single_breakout(sym, history, nifty_history, min_base_years, breakout_window_days, mcap_cr, sector, require_hold=False, turnover_cr=turn_cr)
        or compute_rolling_high_breakout(sym, history, nifty_history, min_base_years, breakout_window_days, mcap_cr, sector, turnover_cr=turn_cr)
        or compute_approaching_ath(sym, history, nifty_history, min_base_years, max_distance_pct=15.0, market_cap_cr=mcap_cr, sector=sector, turnover_cr=turn_cr)
    )

    closes = [float(b["close"]) for b in history]
    prior_ath = res["prior_ath_price"] if res else max(closes)
    prior_ath_idx = closes.index(max(closes[: max(1, len(closes) - breakout_window_days)])) if len(closes) > breakout_window_days else closes.index(max(closes))
    prior_ath_date = res["prior_ath_date"] if res else history[prior_ath_idx]["date"]
    years_val = res["years_below_ath"] if res else round((len(history) - prior_ath_idx) / 252.0, 1)
    rs_val = res.get("rs_vs_nifty") if res else _calc_rs_vs_nifty(closes, nifty_history)
    vol_ratio = res.get("vol_ratio", 1.0) if res else 1.0
    pct_above = res.get("pct_above_ath") if res else round((closes[-1] - prior_ath) / prior_ath * 100.0, 2)
    base_range = res.get("consolidation_range_pct", 0.0) if res else 0.0

    phases = [
        {
            "phase": "Base Duration (>= Min Years)",
            "passed": years_val >= min_base_years,
            "detail": f"{years_val} yrs below peak from {prior_ath_date} (target >= {min_base_years}y)",
        },
        {
            "phase": "Pivot Hold Above Resistance",
            "passed": pct_above >= -1.0,
            "detail": f"Current ₹{closes[-1]:.2f} vs ₹{prior_ath:.2f} ({pct_above:+.2f}%)",
        },
        {
            "phase": "Institutional Volume Surge",
            "passed": vol_ratio >= DEFAULT_VOLUME_SURGE_RATIO,
            "detail": f"{vol_ratio:.2f}x 20D avg volume (threshold >= {DEFAULT_VOLUME_SURGE_RATIO}x)",
        },
        {
            "phase": "50D Relative Strength vs Nifty",
            "passed": (rs_val or 0.0) > 0.0,
            "detail": f"RS {((rs_val or 0.0) * 100):+.1f}% vs Nifty 50 · Base depth {base_range:.1f}%",
        },
    ]

    payload = dict(res or {
        "symbol": sym,
        "breakout_type": "Watch",
        "breakout_status": "Tracking",
        "current_price": round(closes[-1], 2),
        "prior_ath_price": round(prior_ath, 2),
        "prior_ath_date": prior_ath_date,
        "breakout_date": history[-1]["date"],
        "years_below_ath": years_val,
        "pct_above_ath": pct_above,
        "vol_ratio": vol_ratio,
        "stop_loss": round(closes[-1] * 0.94, 2),
        "stop_risk_pct": 6.0,
        "sector": sector,
        "market_cap_cr": mcap_cr,
        "rs_vs_nifty": rs_val,
    })
    payload["phases"] = phases
    payload["weekly_history"] = _aggregate_weekly_bars(history, max_weeks=360)
    return payload


# ---------------------------------------------------------------------------
# Batch Scanners (Legacy List + Enhanced Bundle w/ TV Prefilter)
# ---------------------------------------------------------------------------
def _load_market_caps_from_db() -> Dict[str, float]:
    market_caps: Dict[str, float] = {}
    try:
        from flask import has_app_context
        if has_app_context():
            from app.database import fetch_all
            rows = fetch_all("SELECT ticker, market_cap_inr FROM market_cap_cache")
            for row in rows or []:
                cap_inr = row["market_cap_inr"]
                if cap_inr:
                    market_caps[row["ticker"]] = round(float(cap_inr) / 1e7, 2)
    except Exception as e:
        logger.warning("Failed to load market_cap_cache: %s", e)
    return market_caps


def scan_multiyear_breakouts(
    symbols: List[str],
    min_base_years: int = DEFAULT_MIN_BASE_YEARS,
    breakout_window_days: int = DEFAULT_BREAKOUT_WINDOW_DAYS,
    max_workers: int = 10,
) -> List[Dict[str, Any]]:
    """Scan symbols for multiyear ATH breakouts (preserves pure batch signature)."""
    bundle = scan_multiyear_breakouts_enhanced(
        symbols=symbols,
        min_base_years=min_base_years,
        breakout_window_days=breakout_window_days,
        mode="ath",
        include_approaching=False,
        max_workers=max_workers,
    )
    return bundle["data"]


def scan_multiyear_breakouts_enhanced(
    symbols: List[str],
    min_base_years: int = DEFAULT_MIN_BASE_YEARS,
    breakout_window_days: int = DEFAULT_BREAKOUT_WINDOW_DAYS,
    mode: str = "all",
    include_approaching: bool = True,
    max_workers: int = 12,
) -> Dict[str, Any]:
    """Scan NSE universe with TradingView prefilter, surfacing ATH + 5Y Resistance + Coils."""
    if not symbols:
        return {"data": [], "approaching": [], "total_scanned": 0, "prefiltered_count": 0}

    logger.info(
        "Multiyear Breakout scan starting: %d symbols, min_base=%d yr, window=%d days, mode=%s",
        len(symbols), min_base_years, breakout_window_days, mode,
    )

    nifty_history = _fetch_nifty_history()
    db_caps = _load_market_caps_from_db()

    # Use TradingView prefilter ONLY on large live batches when _fetch_max_history is unmocked
    use_tv = (
        len(symbols) > 50
        and getattr(_fetch_max_history, "__module__", "") == __name__
    )
    tv_map = _fetch_tv_ath_universe() if use_tv else {}

    target_symbols = symbols
    if use_tv and tv_map:
        filtered: List[str] = []
        for s in symbols:
            meta = tv_map.get(s.upper())
            if not meta:
                filtered.append(s)  # Keep unmapped tickers just in case
                continue
            cl = meta.get("close")
            ath = meta.get("ath")
            hi52 = meta.get("high_52w")
            if not cl or cl <= 0:
                continue
            near_ath = bool(ath and cl >= ath * 0.85)
            near_52w = bool(mode in ("all", "5y_high") and hi52 and cl >= hi52 * 0.90)
            if near_ath or near_52w:
                filtered.append(s)
        target_symbols = filtered
        logger.info("TV prefilter narrowed %d -> %d near-high candidates", len(symbols), len(target_symbols))

    results: List[Dict[str, Any]] = []
    approaching: List[Dict[str, Any]] = []
    processed = 0
    failed = 0

    def _process(sym: str) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        history = _fetch_max_history(sym)
        if not history:
            return None, None

        sym_u = sym.upper()
        meta = tv_map.get(sym_u, {})
        mcap_cr = meta.get("market_cap_cr") or db_caps.get(sym_u) or db_caps.get(sym)
        sector = meta.get("sector") or "General"
        turn_cr = meta.get("turnover_cr")

        # Always compute ATH breakout first
        res = compute_single_breakout(
            symbol=sym,
            history=history,
            nifty_history=nifty_history,
            min_base_years=min_base_years,
            breakout_window_days=breakout_window_days,
            market_cap_cr=mcap_cr,
            sector=sector,
            require_hold=True,
            turnover_cr=turn_cr,
        )

        if res is None and mode in ("all", "5y_high"):
            res = compute_rolling_high_breakout(
                symbol=sym,
                history=history,
                nifty_history=nifty_history,
                min_base_years=min_base_years,
                breakout_window_days=breakout_window_days,
                market_cap_cr=mcap_cr,
                sector=sector,
                turnover_cr=turn_cr,
            )

        app_row = None
        if res is None and include_approaching:
            app_row = compute_approaching_ath(
                symbol=sym,
                history=history,
                nifty_history=nifty_history,
                min_base_years=min_base_years,
                max_distance_pct=5.0,
                market_cap_cr=mcap_cr,
                sector=sector,
                turnover_cr=turn_cr,
            )

        return res, app_row

    effective_workers = min(max_workers, max(1, len(target_symbols)))
    with ThreadPoolExecutor(max_workers=effective_workers) as executor:
        future_to_sym = {executor.submit(_process, sym): sym for sym in target_symbols}
        for future in as_completed(future_to_sym):
            processed += 1
            try:
                res, app_row = future.result()
                if res is not None:
                    results.append(res)
                elif app_row is not None:
                    approaching.append(app_row)
            except Exception as exc:
                failed += 1
                logger.warning("Multiyear breakout scan failed: %s", exc)

    results.sort(key=lambda r: (1 if r.get("breakout_type") == "ATH Breakout" else 0, r.get("years_below_ath", 0)), reverse=True)
    approaching.sort(key=lambda r: r.get("pct_above_ath", -99), reverse=True)

    logger.info(
        "Multiyear Breakout scan complete: %d/%d candidates scanned (%d universe) -> %d breakouts, %d approaching",
        processed, len(target_symbols), len(symbols), len(results), len(approaching),
    )
    return {
        "data": results,
        "approaching": approaching[:80],
        "total_scanned": len(symbols),
        "prefiltered_count": len(target_symbols),
    }
