"""
Unit tests for chart_service and chart API endpoints.
"""
import pytest
from unittest.mock import patch

from app.services.chart_service import (
    get_ohlcv,
    compute_indicators,
    compare_symbols,
    _aggregate_bars,
    _calc_sma,
    _calc_ema,
    _calc_rsi,
    _calc_macd,
    _calc_bbands,
    _calc_vwap,
)


def sample_daily_data(n=30):
    """Generate n days of deterministic OHLCV data."""
    import datetime
    base = datetime.date(2025, 1, 1)
    data = []
    price = 100.0
    for i in range(n):
        dt = base + datetime.timedelta(days=i)
        # deterministic price movement
        change = 1.0 if i % 2 == 0 else -0.5
        price += change
        data.append({
            "date": dt.isoformat(),
            "time": dt.isoformat(),
            "open": round(price - 0.5, 2),
            "high": round(price + 2.0, 2),
            "low": round(price - 1.0, 2),
            "close": round(price, 2),
            "volume": 10000 + i * 500,
        })
    return data


# ---------------------------------------------------------------------------
# Aggregation Tests
# ---------------------------------------------------------------------------

def test_aggregate_bars_empty():
    assert _aggregate_bars([], "W") == []
    assert _aggregate_bars([], "M") == []


def test_aggregate_bars_weekly():
    daily = sample_daily_data(14)
    weekly = _aggregate_bars(daily, "W")
    assert len(weekly) > 0
    assert len(weekly) < len(daily)
    # High should be max high of that week
    for bar in weekly:
        assert bar["high"] >= bar["low"]
        assert bar["high"] >= bar["open"]
        assert bar["high"] >= bar["close"]
        assert bar["volume"] > 0


def test_aggregate_bars_monthly():
    daily = sample_daily_data(60)
    monthly = _aggregate_bars(daily, "M")
    assert len(monthly) >= 2
    for bar in monthly:
        assert bar["high"] >= bar["low"]
        assert bar["volume"] > 0


# ---------------------------------------------------------------------------
# get_ohlcv Tests
# ---------------------------------------------------------------------------

@patch("app.utils.technical.fetch_historical_prices")
def test_get_ohlcv_daily(mock_fetch):
    raw = sample_daily_data(20)
    mock_fetch.return_value = raw

    res = get_ohlcv("RELIANCE", range_str="6mo", interval="1d")
    assert len(res) == 20
    assert res[0]["time"] == raw[0]["date"]
    assert res[0]["close"] == raw[0]["close"]
    mock_fetch.assert_called_once_with("RELIANCE.NS", range_str="6mo")


@patch("app.utils.technical.fetch_historical_prices")
def test_get_ohlcv_empty(mock_fetch):
    mock_fetch.return_value = []
    res = get_ohlcv("UNKNOWN", range_str="6mo", interval="1d")
    assert res == []


@patch("app.utils.technical.fetch_historical_prices")
def test_get_ohlcv_weekly(mock_fetch):
    raw = sample_daily_data(28)
    mock_fetch.return_value = raw

    res = get_ohlcv("TCS", range_str="3mo", interval="1wk")
    assert len(res) < len(raw)
    assert len(res) >= 3


# ---------------------------------------------------------------------------
# Indicator Math Tests
# ---------------------------------------------------------------------------

def test_calc_sma():
    closes = [10.0, 11.0, 12.0, 13.0, 14.0]
    times = ["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-04", "2025-01-05"]
    sma3 = _calc_sma(closes, times, period=3)
    assert len(sma3) == 3
    assert sma3[0] == {"time": "2025-01-03", "value": 11.0}
    assert sma3[1] == {"time": "2025-01-04", "value": 12.0}
    assert sma3[2] == {"time": "2025-01-05", "value": 13.0}


def test_calc_ema():
    closes = [10.0, 11.0, 12.0, 13.0, 14.0]
    times = ["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-04", "2025-01-05"]
    ema3 = _calc_ema(closes, times, period=3)
    assert len(ema3) == 3
    # Seed value is average of first 3: 11.0
    assert ema3[0]["value"] == 11.0
    # Next value: alpha = 2 / 4 = 0.5; ema = 13 * 0.5 + 11.0 * 0.5 = 12.0
    assert ema3[1]["value"] == 12.0


def test_calc_rsi():
    daily = sample_daily_data(30)
    closes = [b["close"] for b in daily]
    times = [b["time"] for b in daily]
    rsi = _calc_rsi(closes, times, period=14)
    assert len(rsi) > 0
    for item in rsi:
        assert 0.0 <= item["value"] <= 100.0


def test_calc_macd():
    daily = sample_daily_data(50)
    closes = [b["close"] for b in daily]
    times = [b["time"] for b in daily]
    macd = _calc_macd(closes, times, fast=12, slow=26, signal_period=9)
    assert len(macd) > 0
    first = macd[0]
    assert "macd" in first
    assert "signal" in first
    assert "histogram" in first
    assert round(first["macd"] - first["signal"], 2) == first["histogram"]


def test_calc_bbands():
    daily = sample_daily_data(30)
    closes = [b["close"] for b in daily]
    times = [b["time"] for b in daily]
    bb = _calc_bbands(closes, times, period=20, num_std=2.0)
    assert len(bb) == 11  # 30 - 20 + 1
    for item in bb:
        assert item["upper"] >= item["middle"]
        assert item["middle"] >= item["lower"]


def test_calc_vwap():
    daily = sample_daily_data(10)
    vwap = _calc_vwap(daily)
    assert len(vwap) == len(daily)
    for i, item in enumerate(vwap):
        assert item["time"] == daily[i]["time"]
        assert item["value"] > 0


def test_compute_indicators():
    daily = sample_daily_data(40)
    indicators = compute_indicators(daily, ["sma20", "ema21", "rsi", "macd", "bbands", "vwap", "unknown"])
    assert "sma20" in indicators
    assert "ema21" in indicators
    assert "rsi" in indicators
    assert "macd" in indicators
    assert "bbands" in indicators
    assert "vwap" in indicators
    assert "unknown" not in indicators


# ---------------------------------------------------------------------------
# Compare Symbols Tests
# ---------------------------------------------------------------------------

@patch("app.services.chart_service.get_ohlcv")
def test_compare_symbols(mock_get_ohlcv):
    def mock_data(symbol, range_str="6mo", interval="1d"):
        base_price = 100.0 if symbol == "RELIANCE" else 200.0
        return [
            {"time": "2025-01-01", "close": base_price},
            {"time": "2025-01-02", "close": base_price * 1.1},
        ]
    mock_get_ohlcv.side_effect = mock_data

    result = compare_symbols(["RELIANCE", "TCS"], range_str="1mo")
    assert "RELIANCE" in result
    assert "TCS" in result
    # Base is normalized to 100
    assert result["RELIANCE"][0]["value"] == 100.0
    assert result["RELIANCE"][1]["value"] == 110.0
    assert result["TCS"][0]["value"] == 100.0
    assert result["TCS"][1]["value"] == 110.0


# ---------------------------------------------------------------------------
# API Route Tests
# ---------------------------------------------------------------------------

@pytest.fixture
def client(flask_app):
    with flask_app.test_client() as c:
        yield c


def test_chart_ohlcv_api_success(client):
    daily = sample_daily_data(25)
    with patch("app.api.v1.chart.get_ohlcv", return_value=daily):
        res = client.get("/api/v1/chart/ohlcv/RELIANCE?range=6mo&interval=1d&indicators=sma20,rsi")
        assert res.status_code == 200
        json_data = res.get_json()
        assert json_data["symbol"] == "RELIANCE"
        assert json_data["interval"] == "1d"
        assert json_data["count"] == 25
        assert "data" in json_data
        assert "indicators" in json_data
        assert "sma20" in json_data["indicators"]
        assert "rsi" in json_data["indicators"]


def test_chart_ohlcv_api_invalid_params(client):
    res = client.get("/api/v1/chart/ohlcv/RELIANCE?range=invalid")
    assert res.status_code == 400

    res = client.get("/api/v1/chart/ohlcv/RELIANCE?interval=invalid")
    assert res.status_code == 400


def test_chart_compare_api_success(client):
    mock_compare = {
        "RELIANCE": [{"time": "2025-01-01", "value": 100.0}],
        "TCS": [{"time": "2025-01-01", "value": 100.0}],
    }
    with patch("app.api.v1.chart.compare_symbols", return_value=mock_compare):
        res = client.get("/api/v1/chart/compare?symbols=RELIANCE,TCS&range=6mo")
        assert res.status_code == 200
        json_data = res.get_json()
        assert json_data["symbols"] == ["RELIANCE", "TCS"]
        assert "data" in json_data


def test_chart_compare_api_validation(client):
    # Missing symbols
    res = client.get("/api/v1/chart/compare")
    assert res.status_code == 400

    # Less than 2 symbols
    res = client.get("/api/v1/chart/compare?symbols=RELIANCE")
    assert res.status_code == 400

    # More than 8 symbols
    symbols = ",".join([f"SYM{i}" for i in range(10)])
    res = client.get(f"/api/v1/chart/compare?symbols={symbols}")
    assert res.status_code == 400


def test_chart_search_api(client):
    res = client.get("/api/v1/chart/search?q=RE")
    assert res.status_code == 200
    json_data = res.get_json()
    assert "results" in json_data

    # Query too short
    res_short = client.get("/api/v1/chart/search?q=R")
    assert res_short.status_code == 200
    assert res_short.get_json()["results"] == []


def test_chart_page_route(client):
    res = client.get("/chart")
    assert res.status_code == 200
    assert b"MomentumScan" in res.data
    assert b"vela" in res.data.lower()
