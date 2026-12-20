"""
Chart data service — OHLCV aggregation, technical indicator calculation,
and multi-symbol comparison for the charting platform.
"""
import logging
import math
import re
import time
import threading
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

_INTRADAY_INTERVALS = {"1m", "5m", "15m", "1h"}
_INTRADAY_RANGE_CLAMP = {
    "1m": "5d",
    "5m": "1mo",
    "15m": "1mo",
    "1h": "3mo",
}
_INTRADAY_CACHE: OrderedDict = OrderedDict()
_INTRADAY_CACHE_TTL = 60  # seconds
_MAX_INTRADAY_CACHE = 100

_RESEARCH_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_RESEARCH_AI_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_RESEARCH_CACHE_LOCK = threading.Lock()
_RESEARCH_CACHE_TTL = 6 * 3600
_RESEARCH_AI_CACHE_TTL = 24 * 3600

BENCHMARK_CONFIG = {
    "CNXSMALLCAP": {
        "ticker": "NIFTYSMLCAP250.NS",
        "fallback_ticker": "^NSEI",
        "label": "CNXSMALLCAP · NSE",
        "short_label": "CNXSMALLCAP",
    },
    "NIFTY50": {
        "ticker": "^NSEI",
        "fallback_ticker": "^CRSLDX",
        "label": "NIFTY 50 · NSE",
        "short_label": "NIFTY 50",
    },
    "NIFTYMIDCAP": {
        "ticker": "^NSEMDCP50",
        "fallback_ticker": "^NSEI",
        "label": "NIFTY MIDCAP · NSE",
        "short_label": "MIDCAP 50",
    },
    "NIFTY500": {
        "ticker": "^CRSLDX",
        "fallback_ticker": "^NSEI",
        "label": "NIFTY 500 · NSE",
        "short_label": "NIFTY 500",
    },
}


# ---------------------------------------------------------------------------
# OHLCV helpers
# ---------------------------------------------------------------------------

def get_ohlcv(symbol: str, range_str: str = "6mo", interval: str = "1d") -> List[Dict[str, Any]]:
    """
    Fetch OHLCV data for *symbol* from Yahoo Finance and optionally
    aggregate to weekly or monthly bars, or return intraday bars.

    Args:
        symbol: NSE symbol (e.g. "RELIANCE"). The .NS suffix is added
                automatically by fetch_historical_prices.
        range_str: Yahoo range string — 5d, 1mo, 3mo, 6mo, 1y, 2y, 5y, max.
        interval: "1m", "5m", "15m", "1h", "1d" (default), "1wk", or "1mo".

    Returns:
        List of dicts with keys: time, open, high, low, close, volume.
        Daily/weekly/monthly use ISO-8601 date strings (YYYY-MM-DD);
        intraday intervals use UTC UNIX epoch seconds (int).
    """
    from app.utils.technical import fetch_historical_prices

    # Ensure .NS suffix for NSE symbols
    ticker = symbol if symbol.endswith((".NS", ".BO")) or symbol.startswith("^") else f"{symbol}.NS"

    if interval in _INTRADAY_INTERVALS:
        return _fetch_intraday_ohlcv(ticker, range_str=range_str, interval=interval)

    # Determine the right Yahoo range to fetch.
    # For weekly/monthly we still pull daily data and aggregate locally so we
    # get an accurate last-bar regardless of Yahoo's weekly/monthly alignment.
    fetch_range = range_str
    if interval in ("1wk", "1mo") and range_str in ("5d", "1mo"):
        # Need more history to make aggregation meaningful.
        fetch_range = "3mo" if interval == "1wk" else "1y"

    raw = fetch_historical_prices(ticker, range_str=fetch_range)

    if not raw:
        logger.warning("No OHLCV data for %s (range=%s)", symbol, range_str)
        return []

    # Normalise keys coming from fetch_historical_prices (already date/open/high/low/close/volume).
    daily = [
        {
            "time": bar["date"],
            "open": bar["open"],
            "high": bar["high"],
            "low": bar["low"],
            "close": bar["close"],
            "volume": bar["volume"],
        }
        for bar in raw
    ]

    if interval == "1d":
        return daily
    elif interval == "1wk":
        return _aggregate_bars(daily, "W")
    elif interval == "1mo":
        return _aggregate_bars(daily, "M")
    else:
        return daily


def _fetch_intraday_ohlcv(ticker: str, range_str: str = "5d", interval: str = "15m") -> List[Dict[str, Any]]:
    """Fetch intraday OHLCV bars from Yahoo Finance v8 API with range clamping."""
    import json
    import urllib.request

    # Clamp lookback range per Yahoo intraday API limits
    allowed_max = _INTRADAY_RANGE_CLAMP.get(interval, "1mo")
    if interval == "1m":
        fetch_range = "5d"
    elif interval in ("5m", "15m"):
        fetch_range = range_str if range_str in ("5d", "1mo") else allowed_max
    else:  # 1h
        fetch_range = range_str if range_str in ("5d", "1mo", "3mo", "6mo", "1y") else allowed_max

    cache_key = (ticker, fetch_range, interval)
    now = time.time()
    if cache_key in _INTRADAY_CACHE:
        ts, cached = _INTRADAY_CACHE[cache_key]
        if now - ts < _INTRADAY_CACHE_TTL:
            return cached

    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval={interval}&range={fetch_range}"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}

    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=6) as response:
            data = json.loads(response.read().decode("utf-8"))

        chart_res = (data.get("chart") or {}).get("result") or []
        if not chart_res:
            return []

        result = chart_res[0]
        timestamps = result.get("timestamp") or []
        quote = ((result.get("indicators") or {}).get("quote") or [{}])[0]
        opens = quote.get("open") or []
        highs = quote.get("high") or []
        lows = quote.get("low") or []
        closes = quote.get("close") or []
        volumes = quote.get("volume") or []

        bars: List[Dict[str, Any]] = []
        ist = timezone(timedelta(hours=5, minutes=30))
        for i, ts in enumerate(timestamps):
            if (
                i < len(closes) and closes[i] is not None
                and i < len(highs) and highs[i] is not None
                and i < len(lows) and lows[i] is not None
            ):
                # Keep regular NSE continuous session candles only (09:15 to 15:29 IST)
                dt_ist = datetime.fromtimestamp(int(ts), tz=ist)
                hhmm = dt_ist.hour * 60 + dt_ist.minute
                if hhmm < (9 * 60 + 15) or hhmm >= (15 * 60 + 30):
                    continue
                c = float(closes[i])
                bars.append({
                    "time": int(ts),
                    "open": round(float(opens[i] if i < len(opens) and opens[i] is not None else c), 2),
                    "high": round(float(highs[i]), 2),
                    "low": round(float(lows[i]), 2),
                    "close": round(c, 2),
                    "volume": int(volumes[i] if i < len(volumes) and volumes[i] is not None else 0),
                })

        if len(_INTRADAY_CACHE) >= _MAX_INTRADAY_CACHE:
            _INTRADAY_CACHE.popitem(last=False)
        _INTRADAY_CACHE[cache_key] = (now, bars)
        return bars
    except Exception as e:
        logger.warning("Intraday OHLCV fetch failed for %s (%s): %s", ticker, interval, e)
        return []


def _aggregate_bars(daily: List[Dict], mode: str) -> List[Dict]:
    """
    Aggregate daily OHLCV bars into weekly (``mode='W'``) or
    monthly (``mode='M'``) bars.
    """
    if not daily:
        return []

    def _group_key(date_str: str) -> str:
        """Return a grouping key string from a YYYY-MM-DD date."""
        parts = date_str.split("-")
        year, month, day = int(parts[0]), int(parts[1]), int(parts[2])
        if mode == "M":
            return f"{year}-{month:02d}"
        else:  # weekly — ISO week
            import datetime
            d = datetime.date(year, month, day)
            iso = d.isocalendar()
            return f"{iso[0]}-W{iso[1]:02d}"

    groups: Dict[str, List[Dict]] = {}
    order: List[str] = []
    for bar in daily:
        key = _group_key(bar["time"])
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(bar)

    result = []
    for key in order:
        bars = groups[key]
        result.append({
            "time": bars[0]["time"],     # use first day of the period
            "open": bars[0]["open"],
            "high": max(b["high"] for b in bars),
            "low": min(b["low"] for b in bars),
            "close": bars[-1]["close"],
            "volume": sum(b["volume"] for b in bars),
        })
    return result


# ---------------------------------------------------------------------------
# Live quote (lightweight, short-TTL cache)
# ---------------------------------------------------------------------------

_live_quote_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_LIVE_QUOTE_TTL = 10  # seconds — aggressive refresh for real-time feel


def get_live_quote(symbol: str) -> Optional[Dict[str, Any]]:
    """
    Fetch the current live market quote for *symbol* from Yahoo Finance.

    Uses the ``meta`` block of Yahoo's v8 chart API which includes
    ``regularMarketPrice``, ``regularMarketDayHigh/Low``,
    ``regularMarketVolume``, ``regularMarketOpen``,
    ``previousClose``, and ``regularMarketTime``.

    Returns:
        Dict with keys: price, open, high, low, volume, prev_close,
        change, change_pct, market_time, market_state.
        ``None`` if the fetch fails.
    """
    import time as _time

    cache_key = symbol.upper()
    now = _time.time()
    if cache_key in _live_quote_cache:
        ts, cached = _live_quote_cache[cache_key]
        if now - ts < _LIVE_QUOTE_TTL:
            return cached

    import json
    import urllib.request

    ticker = symbol if symbol.endswith((".NS", ".BO")) or symbol.startswith("^") else f"{symbol}.NS"
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=1d&range=1d"
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}

    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=4) as response:
            data = json.loads(response.read().decode("utf-8"))

        meta = data["chart"]["result"][0]["meta"]
        indicators = data["chart"]["result"][0]["indicators"]["quote"][0]

        price = meta.get("regularMarketPrice")
        prev_close = meta.get("chartPreviousClose") or meta.get("previousClose")
        market_open = meta.get("regularMarketOpen") or (indicators.get("open") or [None])[0]

        # Intraday high/low from today's bars
        today_highs = [h for h in (indicators.get("high") or []) if h is not None]
        today_lows = [l for l in (indicators.get("low") or []) if l is not None]
        today_vols = [v for v in (indicators.get("volume") or []) if v is not None]

        day_high = max(today_highs) if today_highs else meta.get("regularMarketDayHigh", price)
        day_low = min(today_lows) if today_lows else meta.get("regularMarketDayLow", price)
        volume = sum(today_vols) if today_vols else meta.get("regularMarketVolume", 0)

        change = round(price - prev_close, 2) if price and prev_close else 0
        change_pct = round((change / prev_close) * 100, 2) if prev_close else 0
        market_time = meta.get("regularMarketTime")
        market_date = None
        if market_time:
            try:
                ist = timezone(timedelta(hours=5, minutes=30))
                market_date = datetime.fromtimestamp(int(market_time), tz=ist).strftime("%Y-%m-%d")
            except (TypeError, ValueError, OSError):
                market_date = None

        result = {
            "price": round(price, 2) if price else None,
            "open": round(float(market_open), 2) if market_open else None,
            "high": round(float(day_high), 2) if day_high else None,
            "low": round(float(day_low), 2) if day_low else None,
            "volume": int(volume) if volume else 0,
            "prev_close": round(float(prev_close), 2) if prev_close else None,
            "change": change,
            "change_pct": change_pct,
            "market_time": market_time,
            "market_date": market_date,
            "market_state": meta.get("marketState", "CLOSED"),
        }

        _live_quote_cache[cache_key] = (now, result)
        return result

    except Exception as e:
        logger.warning("Live quote fetch failed for %s: %s", symbol, e)
        # Return stale cache if available
        if cache_key in _live_quote_cache:
            return _live_quote_cache[cache_key][1]
        return None


# ---------------------------------------------------------------------------
# Technical indicator calculations
# ---------------------------------------------------------------------------

def compute_indicators(
    ohlcv: List[Dict[str, Any]],
    indicator_list: List[str],
) -> Dict[str, List[Dict[str, Any]]]:
    """
    Calculate requested technical indicators from OHLCV data.

    Supported indicators (case-insensitive):
        sma<N>    — Simple Moving Average (e.g. sma20, sma50, sma200)
        ema<N>    — Exponential Moving Average (e.g. ema9, ema21)
        rsi       — 14-period RSI
        macd      — MACD (12, 26, 9)
        bbands    — Bollinger Bands (20, 2σ)
        vwap      — Volume Weighted Average Price (session reset)

    Returns:
        Dict mapping indicator name → list of {time, value} (or {time, upper, middle, lower}
        for bbands, or {time, macd, signal, histogram} for MACD).
    """
    closes = [bar["close"] for bar in ohlcv]
    times = [bar["time"] for bar in ohlcv]
    result: Dict[str, Any] = {}

    for ind in indicator_list:
        ind_lower = ind.strip().lower()

        if ind_lower.startswith("sma"):
            period = _parse_period(ind_lower, "sma", default=20)
            result[ind_lower] = _calc_sma(closes, times, period)

        elif ind_lower.startswith("ema"):
            period = _parse_period(ind_lower, "ema", default=21)
            result[ind_lower] = _calc_ema(closes, times, period)

        elif ind_lower == "rsi":
            result["rsi"] = _calc_rsi(closes, times, period=14)

        elif ind_lower == "macd":
            result["macd"] = _calc_macd(closes, times)

        elif ind_lower == "bbands":
            result["bbands"] = _calc_bbands(closes, times, period=20, num_std=2.0)

        elif ind_lower == "vwap":
            result["vwap"] = _calc_vwap(ohlcv)

        else:
            logger.warning("Unknown indicator requested: %s", ind)

    return result


def _parse_period(name: str, prefix: str, default: int) -> int:
    """Extract the numeric period from e.g. 'sma20' → 20."""
    try:
        return int(name[len(prefix):])
    except (ValueError, IndexError):
        return default


def _calc_sma(closes: List[float], times: List[str], period: int) -> List[Dict]:
    """Simple Moving Average."""
    out = []
    for i in range(period - 1, len(closes)):
        avg = sum(closes[i - period + 1 : i + 1]) / period
        out.append({"time": times[i], "value": round(avg, 2)})
    return out


def _calc_ema(closes: List[float], times: List[str], period: int) -> List[Dict]:
    """Exponential Moving Average (Wilder-style multiplier 2/(N+1))."""
    if len(closes) < period:
        return []
    alpha = 2.0 / (period + 1)
    # Seed with SMA of the first `period` values
    ema_val = sum(closes[:period]) / period
    out = [{"time": times[period - 1], "value": round(ema_val, 2)}]
    for i in range(period, len(closes)):
        ema_val = closes[i] * alpha + ema_val * (1 - alpha)
        out.append({"time": times[i], "value": round(ema_val, 2)})
    return out


def _calc_rsi(closes: List[float], times: List[str], period: int = 14) -> List[Dict]:
    """14-period Wilder-smoothed RSI."""
    if len(closes) <= period:
        return []
    deltas = [closes[i] - closes[i - 1] for i in range(1, len(closes))]
    gains = [d if d > 0 else 0.0 for d in deltas]
    losses = [-d if d < 0 else 0.0 for d in deltas]

    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period

    out = []
    for i in range(period, len(deltas)):
        avg_gain = (avg_gain * (period - 1) + gains[i]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i]) / period
        if avg_loss == 0:
            rsi = 100.0
        else:
            rs = avg_gain / avg_loss
            rsi = 100.0 - (100.0 / (1.0 + rs))
        # deltas[i] corresponds to closes[i+1], so time index is i+1
        out.append({"time": times[i + 1], "value": round(rsi, 2)})

    return out


def _calc_macd(
    closes: List[float],
    times: List[str],
    fast: int = 12,
    slow: int = 26,
    signal_period: int = 9,
) -> List[Dict]:
    """MACD line, signal line, and histogram."""
    ema_fast = _ema_values(closes, fast)
    ema_slow = _ema_values(closes, slow)

    if len(ema_slow) == 0:
        return []

    # Align lengths — ema_slow starts later
    offset = slow - fast
    macd_line = []
    for i in range(len(ema_slow)):
        macd_line.append(ema_fast[i + offset] - ema_slow[i])

    # Signal line is EMA of MACD line
    signal = _ema_values(macd_line, signal_period)
    sig_offset = signal_period - 1

    out = []
    start_index = slow - 1 + sig_offset  # index into original closes/times
    for i in range(len(signal)):
        m = macd_line[i + sig_offset]
        s = signal[i]
        out.append({
            "time": times[start_index + i],
            "macd": round(m, 2),
            "signal": round(s, 2),
            "histogram": round(m - s, 2),
        })
    return out


def _calc_bbands(
    closes: List[float],
    times: List[str],
    period: int = 20,
    num_std: float = 2.0,
) -> List[Dict]:
    """Bollinger Bands — middle (SMA), upper, lower."""
    out = []
    for i in range(period - 1, len(closes)):
        window = closes[i - period + 1 : i + 1]
        mean = sum(window) / period
        variance = sum((x - mean) ** 2 for x in window) / period
        std = math.sqrt(variance)
        out.append({
            "time": times[i],
            "upper": round(mean + num_std * std, 2),
            "middle": round(mean, 2),
            "lower": round(mean - num_std * std, 2),
        })
    return out


def _calc_vwap(ohlcv: List[Dict]) -> List[Dict]:
    """Session VWAP — cumulative (typical price × volume) / cumulative volume."""
    out = []
    cum_tp_vol = 0.0
    cum_vol = 0
    for bar in ohlcv:
        tp = (bar["high"] + bar["low"] + bar["close"]) / 3.0
        cum_tp_vol += tp * bar["volume"]
        cum_vol += bar["volume"]
        vwap = cum_tp_vol / cum_vol if cum_vol > 0 else tp
        out.append({"time": bar["time"], "value": round(vwap, 2)})
    return out


def _ema_values(data: List[float], period: int) -> List[float]:
    """Raw EMA calculation returning a list of floats (no time keys)."""
    if len(data) < period:
        return []
    alpha = 2.0 / (period + 1)
    ema = sum(data[:period]) / period
    result = [ema]
    for val in data[period:]:
        ema = val * alpha + ema * (1 - alpha)
        result.append(ema)
    return result


# ---------------------------------------------------------------------------
# Multi-symbol comparison
# ---------------------------------------------------------------------------

def compare_symbols(
    symbols: List[str],
    range_str: str = "6mo",
) -> Dict[str, List[Dict[str, Any]]]:
    """
    Normalise multiple symbols' close prices to base‑100 at the start of
    the range for overlay comparison.

    Returns:
        Dict mapping symbol → list of {time, value} where value is the
        normalised percentage.
    """
    result: Dict[str, List[Dict]] = {}

    for sym in symbols:
        ohlcv = get_ohlcv(sym, range_str=range_str, interval="1d")
        if not ohlcv:
            continue
        base = ohlcv[0]["close"]
        if base == 0:
            continue
        result[sym] = [
            {"time": bar["time"], "value": round((bar["close"] / base) * 100, 2)}
            for bar in ohlcv
        ]

    return result


# ---------------------------------------------------------------------------
# Benchmark comparison strip & Trader Chart Research Intelligence
# ---------------------------------------------------------------------------

def get_benchmark_ohlcv(benchmark_key: str = "CNXSMALLCAP", range_str: str = "6mo") -> Dict[str, Any]:
    """Return benchmark OHLCV strip summary for top comparison pane."""
    key_upper = (benchmark_key or "CNXSMALLCAP").strip().upper()
    cfg = BENCHMARK_CONFIG.get(key_upper)
    if not cfg:
        cfg = {
            "ticker": benchmark_key,
            "fallback_ticker": "^NSEI",
            "label": f"{benchmark_key} · NSE",
            "short_label": benchmark_key,
        }

    bars = get_ohlcv(cfg["ticker"], range_str=range_str, interval="1d")
    used_ticker = cfg["ticker"]
    if len(bars) < 5 and cfg.get("fallback_ticker"):
        bars = get_ohlcv(cfg["fallback_ticker"], range_str=range_str, interval="1d")
        used_ticker = cfg["fallback_ticker"]

    if not bars:
        return {
            "key": key_upper,
            "symbol": used_ticker,
            "label": cfg["label"],
            "short_label": cfg["short_label"],
            "price": None,
            "change": 0.0,
            "change_pct": 0.0,
            "bars": [],
        }

    latest = bars[-1]
    prev_close = bars[-2]["close"] if len(bars) >= 2 else latest["open"]
    change = round(latest["close"] - prev_close, 2) if prev_close else 0.0
    change_pct = round((change / prev_close) * 100, 2) if prev_close else 0.0

    compact_bars = [
        {
            "time": b["time"],
            "open": round(b["open"], 2),
            "high": round(b["high"], 2),
            "low": round(b["low"], 2),
            "close": round(b["close"], 2),
        }
        for b in bars[-90:]
    ]

    return {
        "key": key_upper,
        "symbol": used_ticker,
        "label": cfg["label"],
        "short_label": cfg["short_label"],
        "price": round(latest["close"], 2),
        "open": round(latest["open"], 2),
        "high": round(latest["high"], 2),
        "low": round(latest["low"], 2),
        "change": change,
        "change_pct": change_pct,
        "bars": compact_bars,
    }


def _calendar_to_indian_fy(quarter_str: str) -> str:
    """Convert Screener quarter label (e.g. 'Sep 2026' or 'Nov 2026') into Indian FY tag like 'Q2 FY27'."""
    if not quarter_str:
        return ""
    parts = quarter_str.strip().split()
    if len(parts) != 2:
        return quarter_str
    mon = parts[0].lower()[:3]
    try:
        yr = int(parts[1])
    except ValueError:
        return quarter_str

    # Concall dates lag quarter end by ~1-2 months (Nov=Q2, Aug=Q1, May=Q4, Feb=Q3)
    if mon in ("apr", "may", "jun"):
        return f"Q1 FY{str(yr + 1)[-2:]}" if mon == "jun" else f"Q4 FY{str(yr)[-2:]}"
    if mon in ("jul", "aug", "sep"):
        return f"Q2 FY{str(yr + 1)[-2:]}" if mon == "sep" else f"Q1 FY{str(yr + 1)[-2:]}"
    if mon in ("oct", "nov", "dec"):
        return f"Q3 FY{str(yr + 1)[-2:]}" if mon == "dec" else f"Q2 FY{str(yr + 1)[-2:]}"
    if mon in ("jan", "feb", "mar"):
        return f"Q4 FY{str(yr)[-2:]}" if mon == "mar" else f"Q3 FY{str(yr)[-2:]}"
    return quarter_str


def _format_volume_short(vol: float) -> str:
    """Format share volume nicely (e.g. 13.23M, 420.5K)."""
    if vol >= 1e7:
        return f"{vol / 1e6:.2f}M"
    if vol >= 1e6:
        return f"{vol / 1e6:.2f}M"
    if vol >= 1e3:
        return f"{vol / 1e3:.1f}K"
    return str(int(vol))


def _compute_pullbacks(ohlcv: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Compute swing peak-to-trough contraction stats over recent ~65 bars."""
    if len(ohlcv) < 15:
        return {"max_contraction_pct": None, "latest_contraction_pct": None, "contractions": []}

    window = ohlcv[-65:]
    n = len(window)

    # Identify swing highs using 3-bar left/right neighborhood
    contractions = []
    i = 3
    while i < n - 3:
        h = window[i]["high"]
        is_peak = all(h >= window[j]["high"] for j in range(i - 3, i + 4) if j != i)
        if is_peak:
            # Find lowest close/low before next higher high (up to 25 bars forward)
            low_val = window[i]["low"]
            low_idx = i
            for k in range(i + 1, min(n, i + 25)):
                if window[k]["high"] > h * 1.01:
                    break
                if window[k]["low"] < low_val:
                    low_val = window[k]["low"]
                    low_idx = k
            if low_idx > i and h > 0:
                depth = round(((h - low_val) / h) * 100.0, 1)
                if depth >= 2.0:
                    contractions.append({
                        "peak_date": window[i]["time"],
                        "trough_date": window[low_idx]["time"],
                        "peak_price": round(h, 2),
                        "trough_price": round(low_val, 2),
                        "depth_pct": depth,
                    })
                    i = low_idx + 1
                    continue
        i += 1

    if not contractions:
        peak_bar = max(window, key=lambda b: b["high"])
        trough_bar = min(window[window.index(peak_bar):], key=lambda b: b["low"])
        if peak_bar["high"] > 0:
            depth = round(((peak_bar["high"] - trough_bar["low"]) / peak_bar["high"]) * 100.0, 1)
            if depth >= 1.0:
                contractions.append({
                    "peak_date": peak_bar["time"],
                    "trough_date": trough_bar["time"],
                    "peak_price": round(peak_bar["high"], 2),
                    "trough_price": round(trough_bar["low"], 2),
                    "depth_pct": depth,
                })

    max_c = max((c["depth_pct"] for c in contractions), default=None)
    latest_c = contractions[-1]["depth_pct"] if contractions else None
    return {
        "max_contraction_pct": max_c,
        "latest_contraction_pct": latest_c,
        "contractions": contractions[-4:],
    }


def compute_trader_telemetry(
    symbol: str,
    ohlcv: List[Dict[str, Any]],
    ratios: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Compute setup telemetry from daily OHLCV bars: ADR%, Rupee Volume,
    52W high distance, circuit bands, pullback contractions, VCP, stage,
    and pocket pivot markers.
    """
    if not ohlcv:
        return {
            "adr_pct": None,
            "turnover_cr": None,
            "avg_turnover_cr": None,
            "hvy_volume": None,
            "hvy_label": "",
            "hvy_date": None,
            "rvol_20": None,
            "high_52w": None,
            "low_52w": None,
            "pct_from_52w_high": None,
            "circuit_pct": 20.0,
            "uc_price": None,
            "lc_price": None,
            "pullback_stats": {"max_contraction_pct": None, "latest_contraction_pct": None, "contractions": []},
            "vcp_detected": False,
            "stage": "Unknown",
            "pocket_pivots": [],
        }

    latest = ohlcv[-1]
    prev_close = ohlcv[-2]["close"] if len(ohlcv) >= 2 else latest["open"]

    # 14-day ADR% = mean((H - L) / C * 100)
    recent_14 = ohlcv[-14:]
    adr_samples = [((b["high"] - b["low"]) / b["close"]) * 100.0 for b in recent_14 if b["close"] > 0]
    adr_pct = round(sum(adr_samples) / len(adr_samples), 2) if adr_samples else None

    # Rupee volume (Cr)
    turnover_cr = round((latest["close"] * latest["volume"]) / 1e7, 1) if latest["volume"] else 0.0
    recent_20 = ohlcv[-20:]
    turn_20 = [(b["close"] * b["volume"]) / 1e7 for b in recent_20 if b["volume"] > 0]
    avg_turnover_cr = round(sum(turn_20) / len(turn_20), 1) if turn_20 else 0.0
    vols_20 = [b["volume"] for b in ohlcv[-21:-1]] if len(ohlcv) > 1 else [latest["volume"]]
    avg_vol_20 = sum(vols_20) / len(vols_20) if vols_20 and sum(vols_20) > 0 else 1
    rvol_20 = round(latest["volume"] / avg_vol_20, 2) if avg_vol_20 else 1.0

    # 30-day Highest Volume (HVY)
    hvy_bar = max(ohlcv[-35:], key=lambda b: b.get("volume") or 0)
    hvy_vol = hvy_bar.get("volume") or 0

    # 52W High/Low
    year_bars = ohlcv[-252:]
    high_52w = round(max(b["high"] for b in year_bars), 2)
    low_52w = round(min(b["low"] for b in year_bars), 2)
    pct_from_52w = round(((latest["close"] - high_52w) / high_52w) * 100.0, 2) if high_52w > 0 else None

    # Estimated NSE price bands (+/-20% default unless tight circuit detected)
    circuit_pct = 20.0
    uc_price = round(prev_close * (1.0 + circuit_pct / 100.0), 2) if prev_close else None
    lc_price = round(prev_close * (1.0 - circuit_pct / 100.0), 2) if prev_close else None

    # Pullbacks & Stage & VCP
    pullbacks = _compute_pullbacks(ohlcv)
    closes = [b["close"] for b in ohlcv]
    sma50 = sum(closes[-50:]) / 50.0 if len(closes) >= 50 else None
    sma150 = sum(closes[-150:]) / 150.0 if len(closes) >= 150 else None
    sma200 = sum(closes[-200:]) / 200.0 if len(closes) >= 200 else None

    stage = "Tracking"
    if sma50 and sma200:
        if latest["close"] > sma50 and sma50 > sma200:
            stage = "Stage 2"
        elif latest["close"] < sma50 and latest["close"] < sma200:
            stage = "Stage 4"
        else:
            stage = "Consolidation"
    elif sma50:
        stage = "Stage 2" if latest["close"] > sma50 else "Base"

    contractions = pullbacks.get("contractions") or []
    vcp_detected = False
    if len(contractions) >= 2 and pullbacks["latest_contraction_pct"] is not None:
        vcp_detected = (
            pullbacks["latest_contraction_pct"] < (pullbacks["max_contraction_pct"] or 99)
            and pullbacks["latest_contraction_pct"] <= 9.0
            and (pct_from_52w is not None and pct_from_52w >= -18.0)
        )

    # Pocket pivots in last 180 bars
    pocket_pivots = []
    start_idx = max(11, len(ohlcv) - 180)
    for i in range(start_idx, len(ohlcv)):
        bar = ohlcv[i]
        prev = ohlcv[i - 1]
        if bar["close"] <= prev["close"]:
            continue
        rng = bar["high"] - bar["low"]
        close_pos = (bar["close"] - bar["low"]) / rng if rng > 0 else 0.5
        if close_pos < 0.6:
            continue
        down_vols = [ohlcv[j]["volume"] for j in range(i - 10, i) if ohlcv[j]["close"] < ohlcv[j - 1]["close"]]
        max_down_vol = max(down_vols) if down_vols else 0
        avg20 = sum(ohlcv[j]["volume"] for j in range(max(0, i - 20), i)) / min(20, i)
        if bar["volume"] > max_down_vol and bar["volume"] >= 1.5 * avg20:
            pocket_pivots.append({
                "date": bar["time"],
                "price": round(bar["close"], 2),
                "volume": bar["volume"],
                "rvol": round(bar["volume"] / avg20, 2) if avg20 else 1.0,
            })

    return {
        "adr_pct": adr_pct,
        "turnover_cr": turnover_cr,
        "avg_turnover_cr": avg_turnover_cr,
        "hvy_volume": hvy_vol,
        "hvy_label": f"HVY {_format_volume_short(hvy_vol)}" if hvy_vol else "",
        "hvy_date": hvy_bar.get("time"),
        "rvol_20": rvol_20,
        "high_52w": high_52w,
        "low_52w": low_52w,
        "pct_from_52w_high": pct_from_52w,
        "circuit_pct": circuit_pct,
        "uc_price": uc_price,
        "lc_price": lc_price,
        "pullback_stats": pullbacks,
        "vcp_detected": vcp_detected,
        "stage": stage,
        "pocket_pivots": pocket_pivots[-6:],
    }


def _pct_change(curr: Optional[float], prev: Optional[float]) -> Optional[float]:
    if curr is None or prev is None or prev == 0:
        return None
    return round(((curr - prev) / abs(prev)) * 100.0, 1)


def _build_quarterly_matrix(
    screener_data: Optional[Dict[str, Any]],
    ohlcv: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Build bottom-left 4Q financials matrix + consistency & acceleration dots."""
    quarters = (screener_data or {}).get("quarterly_results") or []
    ratios = (screener_data or {}).get("ratios") or {}
    if not quarters:
        return {
            "market_cap_cr": ratios.get("market_cap"),
            "pe": ratios.get("pe"),
            "rows": [],
            "consistent": {"sales": False, "pat": False, "opm": False},
            "accelerating": {"sales": False, "pat": False, "opm": False},
        }

    # Pre-index close price near quarter end for historical P/E approximation
    def _close_on_or_before(date_key: str) -> Optional[float]:
        for bar in reversed(ohlcv):
            if bar["time"] <= date_key:
                return bar["close"]
        return ohlcv[-1]["close"] if ohlcv else None

    display_indices = list(range(max(0, len(quarters) - 4), len(quarters)))
    rows = []
    for idx in reversed(display_indices):  # Newest quarter at top
        q = quarters[idx]
        prev_yoy = quarters[idx - 4] if idx >= 4 else None
        prev_qoq = quarters[idx - 1] if idx >= 1 else None

        eps = q.get("eps")
        sales = q.get("revenue")
        pat = q.get("net_profit")
        opm = q.get("opm")

        eps_yoy = _pct_change(eps, prev_yoy.get("eps") if prev_yoy else None)
        eps_qoq = _pct_change(eps, prev_qoq.get("eps") if prev_qoq else None)
        sales_yoy = _pct_change(sales, prev_yoy.get("revenue") if prev_yoy else None)
        sales_qoq = _pct_change(sales, prev_qoq.get("revenue") if prev_qoq else None)
        pat_yoy = _pct_change(pat, prev_yoy.get("net_profit") if prev_yoy else None)

        # Compute TTM EPS sum across 4 quarters ending at idx for approximate historical P/E
        ttm_slice = quarters[max(0, idx - 3) : idx + 1]
        ttm_eps_vals = [x.get("eps") for x in ttm_slice if x.get("eps") is not None]
        pe_val = None
        if idx == len(quarters) - 1 and ratios.get("pe") is not None:
            pe_val = round(float(ratios["pe"]), 1)
        elif len(ttm_eps_vals) == 4 and sum(ttm_eps_vals) > 0:
            q_price = _close_on_or_before(q.get("date_key", ""))
            if q_price:
                pe_val = round(q_price / sum(ttm_eps_vals), 1)

        parts = (q.get("quarter") or "").split()
        fq_short = f"{parts[0][:3]}-{parts[1][-2:]}" if len(parts) == 2 else q.get("quarter")

        rows.append({
            "fq": fq_short,
            "quarter": q.get("quarter"),
            "fy_quarter": _calendar_to_indian_fy(q.get("quarter", "")),
            "date_key": q.get("date_key"),
            "eps": round(eps, 2) if eps is not None else None,
            "eps_yoy_pct": eps_yoy,
            "eps_qoq_pct": eps_qoq,
            "sales": round(sales, 1) if sales is not None else None,
            "sales_yoy_pct": sales_yoy,
            "sales_qoq_pct": sales_qoq,
            "pat_yoy_pct": pat_yoy,
            "opm_pct": round(opm, 1) if opm is not None else None,
            "pe": pe_val,
        })

    # Consistency (positive YoY in >= 3 of displayed quarters) & Acceleration (latest > prior)
    sales_pos = sum(1 for r in rows if (r.get("sales_yoy_pct") or 0) > 0)
    pat_pos = sum(1 for r in rows if (r.get("pat_yoy_pct") or 0) > 0)
    opm_vals = [r.get("opm_pct") for r in rows if r.get("opm_pct") is not None]

    cons_sales = sales_pos >= min(3, len(rows)) and len(rows) > 0
    cons_pat = pat_pos >= min(3, len(rows)) and len(rows) > 0
    cons_opm = len(opm_vals) >= 2 and all(v >= 8.0 for v in opm_vals) and (opm_vals[0] >= opm_vals[-1] - 2.0)

    acc_sales = (
        len(rows) >= 2
        and rows[0].get("sales_yoy_pct") is not None
        and rows[1].get("sales_yoy_pct") is not None
        and rows[0]["sales_yoy_pct"] > rows[1]["sales_yoy_pct"]
    )
    acc_pat = (
        len(rows) >= 2
        and rows[0].get("pat_yoy_pct") is not None
        and rows[1].get("pat_yoy_pct") is not None
        and rows[0]["pat_yoy_pct"] > rows[1]["pat_yoy_pct"]
    )
    acc_opm = len(opm_vals) >= 2 and opm_vals[0] > opm_vals[1]

    return {
        "market_cap_cr": ratios.get("market_cap"),
        "pe": ratios.get("pe"),
        "roce": ratios.get("roce"),
        "roe": ratios.get("roe"),
        "rows": rows,
        "consistent": {"sales": cons_sales, "pat": cons_pat, "opm": cons_opm},
        "accelerating": {"sales": acc_sales, "pat": acc_pat, "opm": acc_opm},
    }


def _compute_management_trust(
    screener_data: Optional[Dict[str, Any]],
    matrix: Dict[str, Any],
    insider_txs: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Compute transparent, deterministic Governance & Execution Trust score (0-100)."""
    ratios = (screener_data or {}).get("ratios") or {}
    sh = (screener_data or {}).get("shareholding") or {}
    cf = (screener_data or {}).get("cash_flow") or {}
    concalls = (screener_data or {}).get("concalls") or []
    announcements = (screener_data or {}).get("announcements") or []

    score = 40
    factors = []

    pledge = sh.get("pledge_pct")
    if pledge is not None:
        if pledge == 0:
            score += 10
            factors.append({"label": "Zero Promoter Pledge", "impact": "+10", "detail": "0.0% shares pledged", "positive": True})
        elif pledge > 10:
            score -= 14
            factors.append({"label": "High Pledge Risk", "impact": "-14", "detail": f"{pledge:.1f}% shares pledged", "positive": False})
    else:
        score += 3

    promoter = sh.get("promoter_pct")
    if promoter is not None:
        if promoter >= 45:
            score += 6
            factors.append({"label": "Strong Promoter Alignment", "impact": "+6", "detail": f"{promoter:.1f}% promoter stake", "positive": True})
        elif promoter >= 25:
            score += 4
            factors.append({"label": "Promoter Ownership", "impact": "+4", "detail": f"{promoter:.1f}% promoter stake", "positive": True})

    # Quarterly growth execution consistency
    cons = matrix.get("consistent") or {}
    rows = matrix.get("rows") or []
    if cons.get("sales") and cons.get("pat"):
        score += 10
        factors.append({"label": "Consistent Earnings Delivery", "impact": "+10", "detail": "Multi-quarter Sales & PAT YoY growth", "positive": True})
    elif cons.get("sales") or cons.get("pat"):
        score += 5
        factors.append({"label": "Steady Top/Bottom Execution", "impact": "+5", "detail": "Positive multi-quarter growth trend", "positive": True})
    elif rows:
        factors.append({"label": "Mixed Quarterly Execution", "impact": "0", "detail": "Uneven YoY revenue/profit cadence", "positive": False})

    # Margin discipline & operating cash flow
    acc = matrix.get("accelerating") or {}
    if acc.get("opm"):
        score += 4
        factors.append({"label": "Expanding Operating Margins", "impact": "+4", "detail": "QoQ OPM expansion delivered", "positive": True})

    de = ratios.get("debt_to_equity")
    ocf = cf.get("operating")
    if (de is None or de <= 0.5) and (ocf is None or ocf > 0):
        score += 6
        factors.append({"label": "Balance Sheet Prudence", "impact": "+6", "detail": f"D/E {de if de is not None else 'low'}, OCF positive", "positive": True})
    elif de is not None and de > 1.5:
        score -= 8
        factors.append({"label": "Elevated Leverage", "impact": "-8", "detail": f"Debt/Equity {de:.2f}x", "positive": False})

    roce = ratios.get("roce")
    if roce is not None and roce >= 15.0:
        score += 4
        factors.append({"label": "Capital Efficiency", "impact": "+4", "detail": f"ROCE {roce:.1f}%", "positive": True})

    # Insider net flow check
    net_insider_buy = sum(
        (t.get("value_cr") or 0) * (1 if t.get("transaction_type") == "BUY" else -1)
        for t in insider_txs
        if t.get("transaction_type") in ("BUY", "SELL")
    )
    if net_insider_buy > 1.0:
        score += 6
        factors.append({"label": "Insider Buying Support", "impact": "+6", "detail": f"+₹{net_insider_buy:.1f} Cr net insider buys", "positive": True})
    elif net_insider_buy < -25.0:
        score -= 6
        factors.append({"label": "Recent Insider Selling", "impact": "-6", "detail": f"₹{abs(net_insider_buy):.1f} Cr insider sales logged", "positive": False})

    if concalls or announcements:
        score += 4
        factors.append({"label": "Active Concall Disclosures", "impact": "+4", "detail": f"{len(concalls)} concalls & BSE filings tracked", "positive": True})

    clamped = max(20, min(96, int(round(score))))
    label = "High Credibility" if clamped >= 75 else ("Constructive" if clamped >= 60 else "Watch / Mixed")
    return {
        "score": clamped,
        "label": label,
        "factors": factors,
    }


def _generate_ai_narrative(
    symbol: str,
    about: str,
    matrix: Dict[str, Any],
    announcements: List[Dict[str, Any]],
    concalls: List[Dict[str, Any]],
    trust_info: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """Optional on-demand AI synthesis of active theme, triggers, and concall trust."""
    import json
    import os
    from app.services.ai_service import ai_service

    ann_lines = "\n".join(
        f"- [{a.get('date_label', a.get('date_iso', ''))}] {a.get('title', '')}: {a.get('summary', '')}"
        for a in announcements[:5]
    ) or "No recent BSE filings parsed."

    concall_lines = "\n".join(
        f"- {c.get('quarter', '')}: " + ", ".join(k.replace("_url", "").upper() for k in ("transcript_url", "ppt_url", "rec_url") if c.get(k))
        for c in (concalls or [])[:4]
    ) or "No recent concall links logged."

    q_lines = "\n".join(
        f"- {r['fq']}: Sales {r['sales']} Cr ({r.get('sales_yoy_pct')}% YoY), EPS {r['eps']} ({r.get('eps_yoy_pct')}% YoY), OPM {r.get('opm_pct')}%"
        for r in (matrix.get("rows") or [])[:4]
    )

    prompt = (
        f"You are an institutional Indian equity research analyst inspecting NSE:{symbol}.\n"
        f"Company bio: {about[:400]}\n"
        f"Latest quarters:\n{q_lines}\n"
        f"Recent concalls:\n{concall_lines}\n"
        f"Recent BSE announcements:\n{ann_lines}\n"
        f"Quantitative governance/execution Trust baseline: {trust_info.get('score')}%\n\n"
        "Return ONLY valid JSON (no markdown fences) with keys:\n"
        '1. "active_theme_title": short 2-5 word core growth theme (e.g. "CDMO / Capacity Expansion")\n'
        '2. "active_theme_summary": 1-2 crisp sentences grounded ONLY in the numbers and filings above\n'
        '3. "trust_rationale": 1 crisp sentence explaining management delivery/credibility\n'
        '4. "highlights": array of up to 3 objects {"tag": short metric tag like "Rev +23%", "badge": date or quarter, "summary": 1 sentence}'
    )

    raw_text = None
    try:
        # 1. Try active Gemini models cleanly (failover on transient 503/429/404)
        gemini_candidates = []
        for gm in [os.environ.get("GEMINI_MODEL", "gemini-flash-lite-latest"), "gemini-3.1-flash-lite", "gemini-flash-latest"]:
            if gm and gm not in gemini_candidates:
                gemini_candidates.append(gm)

        for gm in gemini_candidates:
            raw_text = ai_service._call_gemini(gm, prompt)
            if raw_text:
                break

        # 2. Fallback to active NVIDIA NIM models if Gemini fails or is unconfigured
        if not raw_text:
            nim_candidates = []
            env_nim = os.environ.get("NVIDIA_NIM_MODEL", "")
            for nm in [env_nim, "qwen/qwen4-35b-a3b", "google/gemma-3-12b-it"]:
                if nm and nm not in nim_candidates:
                    nim_candidates.append(nm)
            for nm in nim_candidates:
                nim_resp = ai_service._call_nim(
                    nm,
                    [
                        {"role": "system", "content": "You are an institutional equity research analyst. Output strictly valid JSON."},
                        {"role": "user", "content": prompt},
                    ],
                    temperature=0.2,
                )
                choices = (nim_resp or {}).get("choices") or []
                if choices:
                    raw_text = ((choices[0].get("message") or {}).get("content") or "").strip()
                    if raw_text:
                        break

        if not raw_text:
            return None

        cleaned = re.sub(r"```(?:json)?|```", "", raw_text).strip()
        match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if match:
            parsed = json.loads(match.group(0))
            if isinstance(parsed, dict):
                return parsed
    except Exception as e:
        logger.warning("AI Concall narrative synthesis failed for %s: %s", symbol, e)
    return None


def _clean_announcement_tag(raw_title: str) -> str:
    """Strip verbose SEBI LODR boilerplate prefixes so trigger card tags show the real catalyst."""
    cleaned = re.sub(
        r"^(?:Announcement|Intimation|Disclosure|Update)\s+under\s+Regulation\s+\d+(?:\s*\([^)]+\))?\s*[-–:]?\s*",
        "",
        raw_title or "",
        flags=re.IGNORECASE,
    ).strip(" -–:")
    cleaned = cleaned or raw_title or "BSE Filing"
    return (cleaned[:28] + "...") if len(cleaned) > 28 else cleaned


def get_chart_research_bundle(symbol: str, include_ai: bool = False) -> Dict[str, Any]:
    """
    Assemble complete terminal research intelligence for ``/chart``:
    company bio, RS rating, setup telemetry (ADR/UC-LC/Pullbacks/VCP),
    4Q financials matrix, Management Trust breakdown, Active Theme & Key Triggers,
    Concall/Announcement links, and E/N/I/PP chart event markers.
    """
    clean_sym = symbol.upper().replace(".NS", "").replace(".BO", "").strip()
    now = time.time()

    with _RESEARCH_CACHE_LOCK:
        if include_ai and clean_sym in _RESEARCH_AI_CACHE:
            ts, cached = _RESEARCH_AI_CACHE[clean_sym]
            if now - ts < _RESEARCH_AI_CACHE_TTL:
                return cached
        elif not include_ai and clean_sym in _RESEARCH_CACHE:
            ts, cached = _RESEARCH_CACHE[clean_sym]
            if now - ts < _RESEARCH_CACHE_TTL:
                return cached

    # 1. Fetch Screener.in company data (consolidated prioritized, cached 6h)
    screener_data = None
    try:
        from app.services.screener_in_client import ScreenerInClient
        screener_data = ScreenerInClient(timeout=4.0).fetch_company_data(clean_sym, prefer_consolidated=True)
    except Exception as e:
        logger.debug("Screener lookup skipped for %s: %s", clean_sym, e)

    # 2. Fetch 1Y daily OHLCV for telemetry & markers
    ohlcv = get_ohlcv(clean_sym, range_str="1y", interval="1d")
    ratios = (screener_data or {}).get("ratios") or {}
    telemetry = compute_trader_telemetry(clean_sym, ohlcv, ratios=ratios)
    matrix = _build_quarterly_matrix(screener_data, ohlcv)

    # 3. DB metadata (RS / MomentumScore, InsiderTransaction, News/Events)
    rs_rating = None
    mcs_score = None
    insider_txs: List[Dict[str, Any]] = []
    db_events: List[Dict[str, Any]] = []
    db_news: List[Dict[str, Any]] = []

    try:
        from flask import has_app_context, current_app
        if has_app_context():
            from app.extensions import db
            from app.models import MomentumScore, InsiderTransaction, CorporateEvent, NewsArticle
            # Check latest screener/stage cache for exact RS score if populated
            stage_cache = current_app.config.get("STAGE_ANALYSIS_RESULTS") or {}
            if clean_sym in stage_cache and isinstance(stage_cache[clean_sym], dict):
                cached_rs = stage_cache[clean_sym].get("rs_score") or (stage_cache[clean_sym].get("score") or {}).get("rs_score")
                if cached_rs:
                    rs_rating = int(round(cached_rs))

            try:
                ms = MomentumScore.query.filter_by(symbol=clean_sym).order_by(MomentumScore.date.desc()).first()
                if ms:
                    mcs_score = ms.total_score
            except Exception:
                db.session.rollback()

            try:
                ins_rows = (
                    InsiderTransaction.query.filter_by(symbol=clean_sym)
                    .order_by(InsiderTransaction.transaction_date.desc())
                    .limit(10)
                    .all()
                )
                insider_txs = [r.to_dict() for r in ins_rows]
            except Exception:
                db.session.rollback()

            try:
                ce_rows = (
                    CorporateEvent.query.filter_by(symbol=clean_sym)
                    .order_by(CorporateEvent.event_date.desc())
                    .limit(8)
                    .all()
                )
                for ce in ce_rows:
                    db_events.append({
                        "date": ce.event_date.isoformat() if ce.event_date else "",
                        "type": ce.event_type or "EVENT",
                        "headline": ce.headline or "",
                        "url": ce.raw_url or "",
                    })
            except Exception:
                db.session.rollback()

            try:
                news_rows = (
                    NewsArticle.query.filter_by(symbol=clean_sym)
                    .order_by(NewsArticle.published_at.desc())
                    .limit(6)
                    .all()
                )
                for na in news_rows:
                    db_news.append({
                        "date": na.published_at.strftime("%Y-%m-%d") if na.published_at else "",
                        "title": na.title or "",
                        "summary": na.summary or "",
                        "url": na.url or "",
                    })
            except Exception:
                db.session.rollback()
    except Exception as e:
        logger.debug("DB enrichment skipped for chart research %s: %s", clean_sym, e)

    # Estimate RS percentile rating from weighted 3M/6M/12M OHLCV performance when screener cache lacks RS
    if rs_rating is None and len(ohlcv) >= 63:
        c_now = ohlcv[-1]["close"]
        c_3m = ohlcv[-63]["close"]
        c_6m = ohlcv[max(0, len(ohlcv) - 126)]["close"]
        c_12m = ohlcv[0]["close"]
        ret_3m = ((c_now - c_3m) / c_3m) * 100.0 if c_3m > 0 else 0.0
        ret_6m = ((c_now - c_6m) / c_6m) * 100.0 if c_6m > 0 else ret_3m
        ret_12m = ((c_now - c_12m) / c_12m) * 100.0 if c_12m > 0 else ret_6m
        weighted_ret = 0.4 * ret_3m + 0.3 * ret_6m + 0.3 * ret_12m
        # Sigmoid-style calibration mapping NSE market returns (-30%..+70%) cleanly to RS 5..99
        rs_rating = max(5, min(99, int(round(50.0 + 49.0 * math.tanh(weighted_ret / 45.0)))))

    trust_info = _compute_management_trust(screener_data, matrix, insider_txs)

    about = (screener_data or {}).get("about") or f"{clean_sym} listed on NSE."
    sector = (screener_data or {}).get("sector") or "NSE Equity"
    industry = (screener_data or {}).get("industry") or sector
    concalls = (screener_data or {}).get("concalls") or []
    announcements = (screener_data or {}).get("announcements") or []

    latest_concall = concalls[0] if concalls else None
    latest_concall_fy = _calendar_to_indian_fy(latest_concall["quarter"]) if latest_concall else (
        matrix["rows"][0]["fy_quarter"] if matrix["rows"] else "Latest"
    )

    # Build Active Theme & chronological Key Triggers feed
    active_theme = {
        "title": industry or sector or clean_sym,
        "badge": "Active Theme",
        "summary": about[:220] + ("..." if len(about) > 220 else ""),
    }
    key_triggers: List[Dict[str, Any]] = []

    if matrix["rows"]:
        top_q = matrix["rows"][0]
        parts = []
        if top_q.get("sales_yoy_pct") is not None:
            parts.append(f"Revenue grew {top_q['sales_yoy_pct']:+.1f}% YoY to ₹{top_q['sales']} Cr")
        if top_q.get("eps_yoy_pct") is not None:
            parts.append(f"EPS {top_q['eps_yoy_pct']:+.1f}% YoY (OPM {top_q.get('opm_pct')}%)")
        tag = f"Rev {top_q['sales_yoy_pct']:+.0f}%" if top_q.get("sales_yoy_pct") is not None else f"{top_q['fq']} Results"
        if parts:
            key_triggers.append({
                "tag": tag,
                "badge": top_q.get("fy_quarter") or top_q["quarter"],
                "summary": "; ".join(parts) + ".",
                "kind": "earnings",
                "url": "",
            })

    for ann in announcements[:5]:
        ann_summary = ann.get("summary") or ann.get("title") or ""
        short_tag = _clean_announcement_tag(ann.get("title", "Filing"))
        key_triggers.append({
            "tag": short_tag,
            "badge": ann.get("date_label") or ann.get("date_iso") or "Filing",
            "summary": ann_summary,
            "kind": "filing",
            "url": ann.get("url") or "",
        })

    for na in db_news[:3]:
        if na.get("title"):
            key_triggers.append({
                "tag": "News",
                "badge": na.get("date") or "Recent",
                "summary": na["title"],
                "kind": "news",
                "url": na.get("url") or "",
            })

    ai_applied = False
    if include_ai:
        ai_out = _generate_ai_narrative(clean_sym, about, matrix, announcements, concalls, trust_info)
        if ai_out:
            ai_applied = True
            if ai_out.get("active_theme_title"):
                active_theme["title"] = ai_out["active_theme_title"]
            if ai_out.get("active_theme_summary"):
                active_theme["summary"] = ai_out["active_theme_summary"]
            if ai_out.get("trust_rationale"):
                trust_info["rationale"] = ai_out["trust_rationale"]
            if isinstance(ai_out.get("highlights"), list):
                ai_cards = [
                    {
                        "tag": h.get("tag", "AI Trigger"),
                        "badge": h.get("badge", "AI Audit"),
                        "summary": h.get("summary", ""),
                        "kind": "ai",
                        "url": "",
                    }
                    for h in ai_out["highlights"]
                    if h.get("summary")
                ]
                key_triggers = ai_cards + key_triggers

    # Build unified chart timeline markers (E: Earnings, N: Announcements/News, I: Insider, PP: Pocket Pivot)
    markers: List[Dict[str, Any]] = []
    seen_marks = set()

    def _add_mark(date_str: str, kind: str, code: str, title: str, url: str = ""):
        if not date_str or len(date_str) < 10:
            return
        d_clean = date_str[:10]
        k = (d_clean, kind)
        if k in seen_marks:
            return
        seen_marks.add(k)
        markers.append({
            "date": d_clean,
            "kind": kind,
            "code": code,
            "title": title,
            "url": url,
        })

    for r in (screener_data or {}).get("quarterly_results") or []:
        _add_mark(r.get("date_key", ""), "earnings", "E", f"{r.get('quarter')}: Sales ₹{r.get('revenue')} Cr, EPS ₹{r.get('eps')}")
    for ann in announcements:
        _add_mark(ann.get("date_iso", ""), "news", "N", ann.get("summary") or ann.get("title", "BSE Filing"), ann.get("url", ""))
    for ce in db_events:
        code = "E" if "earn" in ce["type"].lower() or "result" in ce["type"].lower() else "N"
        kind = "earnings" if code == "E" else "news"
        _add_mark(ce["date"], kind, code, ce["headline"], ce.get("url", ""))
    for tx in insider_txs:
        _add_mark(
            tx.get("transaction_date", ""),
            "insider",
            "I",
            f"Insider {tx.get('transaction_type')}: {tx.get('insider_name')} (₹{tx.get('value_cr')} Cr)",
        )
    for pp in telemetry.get("pocket_pivots") or []:
        _add_mark(pp["date"], "pocket_pivot", "PP", f"Pocket Pivot: {pp['rvol']}x RVOL @ ₹{pp['price']}")

    ai_status = "skipped"
    if include_ai:
        if ai_applied:
            ai_status = "applied"
        else:
            from app.services.ai_service import ai_service
            nim_k, gem_k = ai_service._get_api_keys()
            ai_status = "error" if (nim_k or gem_k) else "no_keys"

    bundle = {
        "symbol": clean_sym,
        "profile": {
            "about": about,
            "sector": sector,
            "industry": industry,
            "indices": (screener_data or {}).get("indices") or [],
            "latest_concall_fy": latest_concall_fy,
            "concalls": concalls[:6],
            "credit_ratings": (screener_data or {}).get("credit_ratings") or [],
        },
        "scores": {
            "rs_rating": rs_rating,
            "mcs_score": mcs_score,
            "stage": telemetry.get("stage"),
            "vcp_detected": telemetry.get("vcp_detected"),
            "pct_from_52w_high": telemetry.get("pct_from_52w_high"),
        },
        "telemetry": telemetry,
        "financials_matrix": matrix,
        "trust": trust_info,
        "active_theme": active_theme,
        "key_triggers": key_triggers[:8],
        "markers": markers,
        "ai_applied": ai_applied,
        "ai_status": ai_status,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
    }

    has_fundamentals = bool(
        (screener_data or {}).get("quarterly_results")
        or ((screener_data or {}).get("ratios") or {}).get("market_cap") is not None
    )
    if has_fundamentals:
        with _RESEARCH_CACHE_LOCK:
            target_cache = _RESEARCH_AI_CACHE if ai_applied else _RESEARCH_CACHE
            target_cache[clean_sym] = (now, bundle)

    return bundle


def clear_research_cache() -> None:
    """Clear cached chart research bundles (useful in tests)."""
    with _RESEARCH_CACHE_LOCK:
        _RESEARCH_CACHE.clear()
        _RESEARCH_AI_CACHE.clear()
