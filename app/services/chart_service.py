"""
Chart data service — OHLCV aggregation, technical indicator calculation,
and multi-symbol comparison for the charting platform.
"""
import logging
import math
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# OHLCV helpers
# ---------------------------------------------------------------------------

def get_ohlcv(symbol: str, range_str: str = "6mo", interval: str = "1d") -> List[Dict[str, Any]]:
    """
    Fetch OHLCV data for *symbol* from Yahoo Finance and optionally
    aggregate to weekly or monthly bars.

    Args:
        symbol: NSE symbol (e.g. "RELIANCE"). The .NS suffix is added
                automatically by fetch_historical_prices.
        range_str: Yahoo range string — 5d, 1mo, 3mo, 6mo, 1y, 2y, 5y, max.
        interval: "1d" (daily, default), "1wk" (weekly), "1mo" (monthly).

    Returns:
        List of dicts with keys: time, open, high, low, close, volume.
        The ``time`` field is an ISO‑8601 date string (YYYY-MM-DD).
    """
    from app.utils.technical import fetch_historical_prices

    # Determine the right Yahoo range to fetch.
    # For weekly/monthly we still pull daily data and aggregate locally so we
    # get an accurate last-bar regardless of Yahoo's weekly/monthly alignment.
    fetch_range = range_str
    if interval in ("1wk", "1mo") and range_str in ("5d", "1mo"):
        # Need more history to make aggregation meaningful.
        fetch_range = "3mo" if interval == "1wk" else "1y"

    # Ensure .NS suffix for NSE symbols
    ticker = symbol if symbol.endswith((".NS", ".BO")) or symbol.startswith("^") else f"{symbol}.NS"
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

        result = {
            "price": round(price, 2) if price else None,
            "open": round(float(market_open), 2) if market_open else None,
            "high": round(float(day_high), 2) if day_high else None,
            "low": round(float(day_low), 2) if day_low else None,
            "volume": int(volume) if volume else 0,
            "prev_close": round(float(prev_close), 2) if prev_close else None,
            "change": change,
            "change_pct": change_pct,
            "market_time": meta.get("regularMarketTime"),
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
