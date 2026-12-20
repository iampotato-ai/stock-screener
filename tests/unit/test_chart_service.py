"""
Unit tests for chart_service and chart API endpoints.
"""
import pytest
from unittest.mock import patch

from app.services.chart_service import (
    get_ohlcv,
    compute_indicators,
    compare_symbols,
    compute_trader_telemetry,
    get_benchmark_ohlcv,
    get_chart_research_bundle,
    clear_research_cache,
    _build_quarterly_matrix,
    _compute_management_trust,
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


def test_compute_trader_telemetry():
    bars = sample_daily_data(70)
    # Force a sharp volume pocket pivot on last bar
    bars[-1]["close"] = bars[-2]["close"] * 1.04
    bars[-1]["high"] = bars[-1]["close"] * 1.01
    bars[-1]["low"] = bars[-2]["close"] * 1.00
    bars[-1]["volume"] = 250000
    tel = compute_trader_telemetry("TEST", bars)
    assert tel["adr_pct"] > 0
    assert tel["turnover_cr"] > 0
    assert tel["uc_price"] > bars[-2]["close"]
    assert tel["lc_price"] < bars[-2]["close"]
    assert tel["hvy_volume"] == 250000
    assert len(tel["pocket_pivots"]) >= 1


def test_quarterly_matrix_and_management_trust():
    screener_mock = {
        "ratios": {"market_cap": 42000.0, "pe": 110.0, "roce": 19.2, "debt_to_equity": 0.2},
        "shareholding": {"promoter_pct": 52.0, "pledge_pct": 0.0},
        "cash_flow": {"operating": 350.0},
        "concalls": [{"quarter": "Nov 2026"}],
        "announcements": [{"title": "Capex Block Commissioned"}],
        "quarterly_results": [
            {"quarter": "Dec 2024", "date_key": "2024-12-31", "revenue": 400.0, "net_profit": 40.0, "eps": 2.0, "opm": 20.0},
            {"quarter": "Mar 2025", "date_key": "2025-03-31", "revenue": 420.0, "net_profit": 45.0, "eps": 2.2, "opm": 21.0},
            {"quarter": "Jun 2025", "date_key": "2025-06-30", "revenue": 480.0, "net_profit": 55.0, "eps": 2.7, "opm": 24.0},
            {"quarter": "Sep 2025", "date_key": "2025-09-30", "revenue": 520.0, "net_profit": 70.0, "eps": 3.4, "opm": 25.0},
            {"quarter": "Dec 2025", "date_key": "2025-12-31", "revenue": 500.0, "net_profit": 62.0, "eps": 3.0, "opm": 24.0},
            {"quarter": "Mar 2026", "date_key": "2026-03-31", "revenue": 540.0, "net_profit": 72.0, "eps": 3.5, "opm": 26.0},
            {"quarter": "Jun 2026", "date_key": "2026-06-30", "revenue": 560.0, "net_profit": 78.0, "eps": 3.8, "opm": 26.0},
            {"quarter": "Sep 2026", "date_key": "2026-09-30", "revenue": 647.0, "net_profit": 96.0, "eps": 4.5, "opm": 28.0},
        ],
    }
    bars = sample_daily_data(20)
    matrix = _build_quarterly_matrix(screener_mock, bars)
    assert len(matrix["rows"]) == 4
    assert matrix["rows"][0]["fq"] == "Sep-26"
    assert matrix["rows"][0]["sales"] == 647.0
    assert matrix["rows"][0]["sales_yoy_pct"] > 20.0
    assert matrix["consistent"]["sales"] is True
    assert matrix["consistent"]["pat"] is True
    assert matrix["accelerating"]["opm"] is True

    trust_clean = _compute_management_trust(screener_mock, matrix, [])
    assert trust_clean["score"] >= 70
    screener_pledged = {**screener_mock, "shareholding": {"promoter_pct": 20.0, "pledge_pct": 35.0}, "ratios": {"debt_to_equity": 2.2}}
    trust_risky = _compute_management_trust(screener_pledged, matrix, [])
    assert trust_risky["score"] < trust_clean["score"]


def test_chart_intraday_benchmark_and_research_apis(client):
    with patch("app.services.chart_service._fetch_intraday_ohlcv") as mock_intra:
        mock_intra.return_value = [
            {"time": 1765425300, "open": 100.0, "high": 102.0, "low": 99.5, "close": 101.5, "volume": 5000}
        ]
        res = client.get("/api/v1/chart/ohlcv/RELIANCE?interval=15m&range=5d")
        assert res.status_code == 200
        assert res.get_json()["interval"] == "15m"
        assert res.get_json()["count"] == 1

    with patch("app.api.v1.chart.get_benchmark_ohlcv") as mock_bench:
        mock_bench.return_value = {"key": "CNXSMALLCAP", "label": "CNXSMALLCAP · NSE", "price": 18086.95, "change": -12.0, "change_pct": -0.24, "bars": []}
        res_b = client.get("/api/v1/chart/benchmark?symbol=CNXSMALLCAP")
        assert res_b.status_code == 200
        assert res_b.get_json()["price"] == 18086.95

    with patch("app.api.v1.chart.get_chart_research_bundle") as mock_res:
        mock_res.return_value = {"symbol": "SAILIFE", "trust": {"score": 82}, "key_triggers": [], "markers": []}
        res_r = client.get("/api/v1/chart/research/SAILIFE")
        assert res_r.status_code == 200
        assert res_r.get_json()["trust"]["score"] == 82


def test_live_quote_returns_ist_market_date():
    import json
    from unittest.mock import MagicMock
    from app.services.chart_service import get_live_quote, _live_quote_cache

    _live_quote_cache.clear()
    # 1796983199 == 2026-12-11 15:29:59 IST (Friday close)
    fake_payload = json.dumps({
        "chart": {
            "result": [{
                "meta": {
                    "regularMarketPrice": 124.6,
                    "chartPreviousClose": 120.94,
                    "regularMarketOpen": 120.33,
                    "regularMarketDayHigh": 127.55,
                    "regularMarketDayLow": 119.37,
                    "regularMarketVolume": 1159879,
                    "regularMarketTime": 1796983199,
                    "marketState": "CLOSED",
                },
                "indicators": {"quote": [{}]},
            }]
        }
    }).encode("utf-8")

    mock_resp = MagicMock()
    mock_resp.__enter__.return_value.read.return_value = fake_payload

    with patch("urllib.request.urlopen", return_value=mock_resp):
        q = get_live_quote("ARKADE")
        assert q is not None
        assert q["market_date"] == "2026-12-11"
        assert q["market_state"] == "CLOSED"


def test_clean_announcement_tag_strips_lodr_boilerplate():
    from app.services.chart_service import _clean_announcement_tag
    assert _clean_announcement_tag("Announcement under Regulation 30 (LODR)-Analyst / Investor Meet - Intimation") == "Analyst / Investor Meet - In..."
    assert _clean_announcement_tag("Intimation Under Regulation 30 - Credit Rating") == "Credit Rating"
    assert _clean_announcement_tag("Block PB#14 Commissioned") == "Block PB#14 Commissioned"


def test_generate_ai_narrative_nim_and_gemini_signatures():
    from app.services.chart_service import _generate_ai_narrative

    fake_json = '{"active_theme_title": "CDMO Capacity Ramp", "active_theme_summary": "PB14 commissioned on schedule.", "trust_rationale": "Zero pledge and steady execution.", "highlights": [{"tag": "Rev +23%", "badge": "Q2 FY27", "summary": "Revenue rose 22.8% YoY."}]}'
    matrix = {"rows": [{"fq": "Sep-26", "sales": 659, "sales_yoy_pct": 22.8, "eps": 4.63, "eps_yoy_pct": 15.7, "opm_pct": 28}]}
    trust = {"score": 82}

    # Case 1: Gemini returns valid payload with 2-arg (model, prompt) signature
    with patch("app.services.ai_service.ai_service._call_gemini") as mock_gem, \
         patch("app.services.ai_service.ai_service._call_nim") as mock_nim:
        mock_gem.return_value = f"```json\n{fake_json}\n```"
        res = _generate_ai_narrative("SAILIFE", "CRDMO company", matrix, [], [], trust)
        assert res is not None
        assert res["active_theme_title"] == "CDMO Capacity Ramp"
        assert len(mock_gem.call_args[0]) == 2
        mock_nim.assert_not_called()

    # Case 2: Gemini unavailable -> NIM fallback called without unsupported max_tokens kwarg
    with patch("app.services.ai_service.ai_service._call_gemini", return_value=None), \
         patch("app.services.ai_service.ai_service._call_nim") as mock_nim:
        mock_nim.return_value = {"choices": [{"message": {"content": fake_json}}]}
        res2 = _generate_ai_narrative("SAILIFE", "CRDMO company", matrix, [], [], trust)
        assert res2 is not None
        assert res2["trust_rationale"] == "Zero pledge and steady execution."
        assert "max_tokens" not in mock_nim.call_args[1]


def test_empty_screener_does_not_poison_research_cache():
    from app.services.chart_service import clear_research_cache, get_chart_research_bundle, _RESEARCH_CACHE

    clear_research_cache()
    with patch("app.services.screener_in_client.ScreenerInClient.fetch_company_data", return_value=None), \
         patch("app.services.chart_service.get_ohlcv", return_value=sample_daily_data(30)):
        b = get_chart_research_bundle("TRANSIENT")
        assert b["financials_matrix"]["rows"] == []
        assert "TRANSIENT" not in _RESEARCH_CACHE
    clear_research_cache()


def test_intraday_ohlcv_filters_to_nse_regular_session_ist():
    import json
    from unittest.mock import MagicMock
    from datetime import datetime, timezone, timedelta
    from app.services.chart_service import _fetch_intraday_ohlcv, _INTRADAY_CACHE

    _INTRADAY_CACHE.clear()
    ist = timezone(timedelta(hours=5, minutes=30))
    t_pre = int(datetime(2026, 12, 17, 9, 5, tzinfo=ist).timestamp())
    t_open = int(datetime(2026, 12, 17, 9, 15, tzinfo=ist).timestamp())
    t_close = int(datetime(2026, 12, 17, 15, 15, tzinfo=ist).timestamp())
    t_post = int(datetime(2026, 12, 17, 15, 30, tzinfo=ist).timestamp())

    payload = json.dumps({
        "chart": {
            "result": [{
                "timestamp": [t_pre, t_open, t_close, t_post],
                "indicators": {
                    "quote": [{
                        "open": [100, 101, 102, 103],
                        "high": [101, 102, 103, 103],
                        "low": [99, 100, 101, 103],
                        "close": [100, 101.5, 102.5, 103],
                        "volume": [0, 500, 800, 0],
                    }]
                }
            }]
        }
    }).encode("utf-8")
    mock_resp = MagicMock()
    mock_resp.__enter__.return_value.read.return_value = payload
    with patch("urllib.request.urlopen", return_value=mock_resp):
        bars = _fetch_intraday_ohlcv("TIMEX.NS", range_str="5d", interval="15m")
        assert [b["time"] for b in bars] == [t_open, t_close]
