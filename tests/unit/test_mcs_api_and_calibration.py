"""Unit tests for MCS™ Institutional/RS calibration, TV extraction, and Score API speed/caching."""

from datetime import date, timedelta
from unittest.mock import patch, MagicMock
from bs4 import BeautifulSoup

from app.extensions import db
from app.models import MomentumScore
from app.services.screener_in_client import ScreenerInClient
from app.services.scoring.fetcher import StockDataFetcher
from app.services.scoring.institutional import InstitutionalAnalyzer


MULTI_QTR_SHAREHOLDING_HTML = """
<section id="shareholding">
  <table>
    <tbody>
      <tr><td>Promoters</td><td>50.00%</td><td>50.50%</td><td>51.00%</td></tr>
      <tr><td>FIIs</td><td>18.00%</td><td>19.50%</td><td>22.00%</td></tr>
      <tr><td>DIIs</td><td>10.00%</td><td>10.20%</td><td>11.50%</td></tr>
      <tr><td>Public</td><td>22.00%</td><td>19.80%</td><td>15.50%</td></tr>
      <tr><td>Pledge %</td><td>0.0%</td><td>0.0%</td><td>0.0%</td></tr>
    </tbody>
  </table>
</section>
"""


def test_screener_shareholding_qoq_deltas_and_institutional_scoring():
    """ScreenerInClient extracts FII/DII/Promoter levels + QoQ changes and InstitutionalAnalyzer scores > 3."""
    client = ScreenerInClient()
    soup = BeautifulSoup(MULTI_QTR_SHAREHOLDING_HTML, "html.parser")
    sh = client._parse_shareholding(soup)

    assert sh["promoter_pct"] == 51.0
    assert sh["fii_pct"] == 22.0
    assert sh["dii_pct"] == 11.5
    assert sh["promoter_change_pct"] == 0.5
    assert sh["fii_change_pct"] == 2.5
    assert sh["dii_change_pct"] > 10.0  # (11.5 - 10.2) / 10.2 * 100

    mapped = client.extract_for_fundamental_analyzer({"shareholding": sh})
    assert mapped["fii_holding_pct"] == 22.0
    assert mapped["mf_holding_change_pct"] > 10.0
    assert mapped["promoter_holding_change_pct"] == 0.5

    inst = InstitutionalAnalyzer().analyze(mapped)
    assert inst["score"] >= 9  # +5 MF buying +3 FII presence/buy +2 Promoter buying


def test_institutional_missing_flags_do_not_award_phantom_points():
    """When fetcher flags institutional delta fields as missing, score drops to 0 rather than default 3."""
    inst = InstitutionalAnalyzer().analyze({
        "_missing_mf_change": True,
        "_missing_promoter_change": True,
        "fii_holding_pct": 0.0,
        "fii_net_buy_cr": 0.0,
        "block_deal_count": 0,
    })
    assert inst["score"] == 0


def test_tv_extraction_preserves_ema200_volume_and_derived_operator_risk():
    """_extract_technical_from_tv maps tail TV fields, retains batch RS, and derives risk from pledge/cap."""
    fetcher = StockDataFetcher()
    tv_row = {
        "close": 1250.0,
        "market_cap_basic": 5000_0000000.0,  # 5000 Cr
        "price_52_week_high": 1260.0,
        "EMA50": 1180.0,
        "EMA200": 1050.0,
        "EMA20": 1220.0,
        "ADX": 29.4,
        "RSI": 64.0,
        "Perf.W": 4.2,
        "Perf.1M": 12.0,
        "Perf.3M": 26.0,
        "Perf.6M": 42.0,
        "volume": 2400000,
        "average_volume_30d_calc": 1000000,
        "sector": "Electronic Technology",
        "Value.Traded": 300_0000000.0,  # 300 Cr
        "relative_strength_rating": 92.5,
    }
    tech = fetcher._extract_technical_from_tv(tv_row)
    assert tech["ema_200"] == 1050.0
    assert tech["adx"] == 29.4
    assert tech["avg_daily_volume"] == 1000000
    assert tech["volume_ratio"] == 2.4
    assert tech["turnover_cr"] == 300.0
    assert tech["sector"] == "Electronic Technology"
    assert tech["relative_strength_rating"] == 92.5

    # Local daily bar extractor must not clobber TV batch relative_strength_rating
    bars = [{"open": 100 + i, "high": 102 + i, "low": 99 + i, "close": 101 + i, "volume": 100000} for i in range(35)]
    ohlcv_tech = fetcher._extract_technical_from_ohlcv_list(bars)
    assert "relative_strength_rating" not in ohlcv_tech

    # Derived operator risk reacts to high pledge / microcap when market evidence exists
    with patch.object(fetcher, "_fetch_individual_tv_data", return_value=None):
        fetcher._screener_enabled = False
        low_risk = fetcher.fetch_stock_data("SAFE", isolated_tv_data={"SAFE": {**tv_row, "market_cap_basic": 5000e7}})
        assert low_risk["operator_risk"] == "low"
        high_risk = fetcher.fetch_stock_data("TINY", isolated_tv_data={"TINY": {**tv_row, "market_cap_basic": 150e7}})
        assert high_risk["operator_risk"] == "high"


def test_score_calculator_injects_cross_sectional_rs_percentile(monkeypatch):
    """calculate_all_scores injects relative_strength_rating percentiles across the batch."""
    from flask import Flask
    from app.tasks.score_calculator import calculate_all_scores

    monkeypatch.setenv("ENABLE_MOMENTUM_SCORE_CALCULATION", "true")
    app = Flask(__name__)
    app.config["TESTING"] = True

    captured_rs = {}
    mock_service = MagicMock()

    def _capture(sym, **kwargs):
        captured_rs[sym] = (kwargs.get("isolated_tv_data") or {}).get("relative_strength_rating")
        return {"success": True}

    mock_service.calculate_score_for_stock.side_effect = _capture
    tv_batch = {
        "LAGGARD": {"Perf.W": -2.0, "Perf.1M": -5.0, "Perf.3M": -12.0, "Perf.6M": -20.0},
        "MID": {"Perf.W": 1.0, "Perf.1M": 3.0, "Perf.3M": 8.0, "Perf.6M": 12.0},
        "LEADER": {"Perf.W": 8.0, "Perf.1M": 22.0, "Perf.3M": 48.0, "Perf.6M": 75.0},
    }

    with patch("app.services.scoring_service.MomentumConfidenceScoreService", return_value=mock_service), \
         patch("app.services.screener_service.screener_service.get_scan_results", return_value=[{"ticker": "LAGGARD"}, {"ticker": "MID"}, {"ticker": "LEADER"}]), \
         patch("app.services.scoring.fetcher.fetch_isolated_tv_data", return_value=tv_batch):
        calculate_all_scores(app, force=True)

    assert captured_rs["LEADER"] > captured_rs["MID"] > captured_rs["LAGGARD"]
    assert captured_rs["LEADER"] >= 90.0
    assert captured_rs["LAGGARD"] <= 15.0


def test_scores_api_fast_cached_and_single_score_cache_vs_refresh(flask_app):
    """GET /scores uses fast live=False by default; GET /score/<sym> serves <7d cache unless ?refresh=true."""
    today = date.today()
    with flask_app.app_context():
        db.create_all()
        db.session.add(MomentumScore(
            symbol="NELCAST",
            exchange="NSE",
            date=today,
            total_score=82,
            technical_score=28,
            fundamental_score=20,
            momentum_score=16,
            institutional_score=10,
            risk_liquidity_score=8,
            badges=["🚀 Fresh Breakout"],
        ))
        db.session.commit()

    client = flask_app.test_client()
    mock_scan = [{"ticker": "NSE:NELCAST", "close": 186.9, "change": 4.2, "high": 189.0, "low": 178.0, "sector": "Auto"}]

    with patch("app.services.screener_service.screener_service.get_scan_results", return_value=mock_scan) as mock_get_scan:
        resp = client.get("/api/v1/scores?limit=300")
        assert resp.status_code == 200
        mock_get_scan.assert_called_once_with(limit=300, live=False)
        body = resp.get_json()
        assert body["count"] == 1
        assert body["stocks"][0]["symbol"] == "NELCAST"
        assert body["stocks"][0]["score_age_days"] == 0
        assert "correlation_regime" in body

    # Cached <7d single-stock read does NOT call calculate_score_for_stock
    with patch("app.services.scoring_service.MomentumConfidenceScoreService.calculate_score_for_stock") as mock_calc, \
         patch("app.services.scoring_service.MomentumConfidenceScoreService._fetch_stock_data", return_value={}):
        r_cached = client.get("/api/v1/score/NELCAST?exchange=NSE")
        assert r_cached.status_code == 200
        assert r_cached.get_json()["total_score"] == 82
        mock_calc.assert_not_called()

        # ?refresh=true forces live calculation
        mock_calc.return_value = {
            "success": True,
            "symbol": "NELCAST",
            "exchange": "NSE",
            "date": today.isoformat(),
            "total_score": 86,
            "swing_score": 88,
            "pillar_scores": {"technical": 29, "fundamental": 21, "momentum": 18, "institutional": 10, "risk_liquidity": 8},
            "badges": ["🚀 Fresh Breakout"],
        }
        r_fresh = client.get("/api/v1/score/NELCAST?exchange=NSE&refresh=true")
        assert r_fresh.status_code == 200
        assert r_fresh.get_json()["total_score"] == 86
        mock_calc.assert_called_once()
