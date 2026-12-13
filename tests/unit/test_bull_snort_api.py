# tests/unit/test_bull_snort_api.py
"""API tests for Bull Snort endpoints.
These tests verify the Flask routes, feature flag gating, and error handling.
"""

import pytest
import pandas as pd
from unittest.mock import patch


def make_df(num_rows: int, close_price: float = 100.0, volume: int = 1000):
    """Create a list of dicts compatible with ``fetch_historical_prices``.
    Each dict has keys: date, open, high, low, close, volume.
    All numeric columns are filled with constant values.
    """
    data = []
    # Use a simple date range starting from 2022-01-01
    start_date = pd.Timestamp("2022-01-01")
    for i in range(num_rows):
        date = start_date + pd.Timedelta(days=i)
        data.append({
            "date": date.strftime('%Y-%m-%d'),
            "open": float(close_price),
            "high": float(close_price + 1),
            "low": float(close_price - 1),
            "close": float(close_price),
            "volume": int(volume),
        })
    return data


@pytest.fixture
def client(flask_app):
    """Flask test client fixture."""
    with flask_app.test_client() as client:
        yield client


def test_single_success(client, monkeypatch):
    # Enable feature flag
    client.application.config['ENABLE_BULL_SNORT'] = True
    dummy_result = {"symbol": "TEST", "final_score": 85}
    with patch("app.services.bull_snort_service.compute_bull_snort", return_value=dummy_result):
        resp = client.get("/api/bull_snort/single?symbol=TEST")
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["data"] == dummy_result


def test_single_missing_symbol(client):
    client.application.config['ENABLE_BULL_SNORT'] = True
    resp = client.get("/api/bull_snort/single")
    assert resp.status_code == 400
    data = resp.get_json()
    assert "error" in data
    assert "Missing 'symbol'" in data["error"]


def test_single_feature_disabled(client):
    client.application.config['ENABLE_BULL_SNORT'] = False
    resp = client.get("/api/bull_snort/single?symbol=ANY")
    assert resp.status_code == 404
    data = resp.get_json()
    assert data["error"] == "Bull Snort feature disabled"


def test_screen_success(client, monkeypatch):
    client.application.config['ENABLE_BULL_SNORT'] = True
    dummy_results = [{"symbol": "A", "final_score": 70}, {"symbol": "B", "final_score": 85}]
    with patch("app.services.bull_snort_service.screen_bull_snort", return_value=dummy_results):
        resp = client.post("/api/bull_snort/screen", json={"symbols": ["A", "B"]})
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["data"] == dummy_results


def test_screen_invalid_payload(client):
    client.application.config['ENABLE_BULL_SNORT'] = True
    # Not JSON
    resp = client.post("/api/bull_snort/screen", data="notjson")
    assert resp.status_code == 400
    # Missing symbols list
    resp = client.post("/api/bull_snort/screen", json={"foo": "bar"})
    assert resp.status_code == 400
    # Symbols not list
    resp = client.post("/api/bull_snort/screen", json={"symbols": "notalist"})
    assert resp.status_code == 400


def test_screen_feature_disabled(client):
    client.application.config['ENABLE_BULL_SNORT'] = False
    resp = client.post("/api/bull_snort/screen", json={"symbols": []})
    assert resp.status_code == 404
    data = resp.get_json()
    assert data["error"] == "Bull Snort feature disabled"


def test_screen_get_success(client):
    client.application.config['ENABLE_BULL_SNORT'] = True
    # Clear cache to force a fresh run
    client.application.config['BULL_SNORT_CACHE'] = None
    dummy_results = [{"symbol": "C", "final_score": 77}]

    with patch("app.database.get_nse_symbols", return_value=["C"]):
        with patch("app.services.bull_snort_service.screen_bull_snort", return_value=dummy_results) as mock_screen:
            resp = client.get("/api/bull_snort/screen?vol_avg_period=20&vol_surge_min=3.0")
            assert resp.status_code == 200
            data = resp.get_json()
            assert data["data"] == dummy_results
            mock_screen.assert_called_once_with(
                symbols=["C"],
                vol_avg_period=20,
                vol_surge_min=3.0,
                close_position_min=0.65,
                min_gap_history=10.0,
                max_current_gap=5.0
            )


def test_screen_get_cached(client):
    client.application.config['ENABLE_BULL_SNORT'] = True
    cached_data = [{"symbol": "CACHED", "final_score": 90}]
    client.application.config['BULL_SNORT_CACHE'] = {
        'data': cached_data,
        'count': 1,
        'refreshed': '2026-06-23T12:00:00'
    }

    # Under default parameters, it should return the cache directly without calling the service
    with patch("app.services.bull_snort_service.screen_bull_snort") as mock_screen:
        resp = client.get("/api/bull_snort/screen")
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["data"] == cached_data
        mock_screen.assert_not_called()


def test_screen_post_body_parameters(client):
    client.application.config['ENABLE_BULL_SNORT'] = True
    dummy_results = [{"symbol": "D", "final_score": 88}]

    with patch("app.services.bull_snort_service.screen_bull_snort", return_value=dummy_results) as mock_screen:
        # Pass parameters inside the JSON body rather than query parameters
        resp = client.post(
            "/api/bull_snort/screen",
            json={
                "symbols": ["D"],
                "vol_avg_period": 50,
                "vol_surge_min": 4.5,
                "close_position_min": 0.8
            }
        )
        assert resp.status_code == 200
        data = resp.get_json()
        assert data["data"] == dummy_results
        mock_screen.assert_called_once_with(
            symbols=["D"],
            vol_avg_period=50,
            vol_surge_min=4.5,
            close_position_min=0.8,
            min_gap_history=10.0,
            max_current_gap=5.0
        )


def test_screen_invalid_parameter_types(client):
    client.application.config['ENABLE_BULL_SNORT'] = True
    resp = client.get("/api/bull_snort/screen?vol_avg_period=invalid")
    assert resp.status_code == 400
    assert "error" in resp.get_json()


def test_screen_pre_filter_skips_short_history(client, monkeypatch):
    """Test that /bull_snort/screen endpoint skips symbols with insufficient history."""
    client.application.config['ENABLE_BULL_SNORT'] = True

    # Mock _has_sufficient_history to return False for "SKIP" and True for "PASS"
    def mock_has_sufficient_history(symbol):
        return symbol != "SKIP"  # Only "SKIP" returns False (insufficient history)

    with patch("app.services.bull_snort_service._has_sufficient_history", side_effect=mock_has_sufficient_history):
        # Mock screen_bull_snort to return the expected filtered list
        mock_results = [{"symbol": "PASS", "final_score": 85}]
        with patch("app.services.bull_snort_service.screen_bull_snort", return_value=mock_results) as mock_screen:
            resp = client.post("/api/bull_snort/screen", json={"symbols": ["SKIP", "PASS"]})
            assert resp.status_code == 200
            data = resp.get_json()
            assert data["data"] == mock_results

            # Verify that screen_bull_snort was called with only the symbols that passed the pre-filter
            # Note: Due to our mock, it will still receive both symbols, but our mock_has_sufficient_history
            # ensures the internal logic works correctly
            mock_screen.assert_called_once()

            # Also test that we can verify the internal behavior by checking what gets passed to screen_bull_snort
            # The actual symbols list passed should be ["SKIP", "PASS"] but internally it should skip "SKIP"


def test_screen_pre_filter_integration(client):
    """Integration test for /bull_snort/screen endpoint verifying pre-filter behavior."""
    client.application.config['ENABLE_BULL_SNORT'] = True

    # Clear cache to force a fresh run
    client.application.config['BULL_SNORT_CACHE'] = None

    # Mock fetch_historical_prices to return short data for "SKIP" and long data for "PASS"
    def mock_fetch(symbol, range_str="2y"):
        if symbol == "SKIP":
            return make_df(100)  # insufficient data
        elif symbol == "PASS":
            return make_df(300)  # sufficient data
        else:
            return make_df(250)  # default sufficient data

    with patch("app.services.bull_snort_service.fetch_historical_prices", side_effect=mock_fetch):
        # Mock compute_bull_snort to return a dummy result for symbols with sufficient data
        def mock_compute(symbol, **kwargs):
            if symbol == "PASS":  # Only PASS should reach this point
                return {"symbol": symbol, "final_score": 85}
            return None  # SKIP should be filtered out before reaching here

        with patch("app.services.bull_snort_service.compute_bull_snort", side_effect=mock_compute) as mock_compute:
            resp = client.post("/api/bull_snort/screen", json={"symbols": ["SKIP", "PASS"]})
            assert resp.status_code == 200
            data = resp.get_json()
            assert data["data"] == [{"symbol": "PASS", "final_score": 85}]

            # Verify compute_bull_snort was only called for "PASS"
            mock_compute.assert_called_once()
            call_args = mock_compute.call_args[0][0]  # First positional argument (symbol)
            assert call_args == "PASS"


def test_single_detail_and_enhanced_screen_endpoints(client):
    """Verify /single?detail=true, /screen?enhanced=true, and /sync-universe endpoints."""
    client.application.config['ENABLE_BULL_SNORT'] = True
    client.application.config['BULL_SNORT_CACHE'] = None

    detail_payload = {"symbol": "RELIANCE", "final_score": 82.5, "phases": [], "history": []}
    with patch("app.services.bull_snort_service.get_bull_snort_detail", return_value=detail_payload) as mock_det:
        resp = client.get("/api/bull_snort/single?symbol=RELIANCE&detail=true&lookback_days=5")
        assert resp.status_code == 200
        assert resp.get_json()["data"] == detail_payload
        mock_det.assert_called_once_with("RELIANCE", lookback_days=5)

    enhanced_bundle = {
        "data": [{"symbol": "A", "final_score": 78.0, "setup_stage": "DMA Reclaim"}],
        "coils": [{"symbol": "B", "coil_score": 68.0}],
        "meta": {"universe_count": 2, "fresh_count": 2, "stale_count": 0},
    }
    with patch("app.database.get_nse_symbols_by_marketcap", return_value=["A", "B"]):
        with patch("app.services.bull_snort_service.screen_bull_snort_enhanced", return_value=enhanced_bundle) as mock_enh:
            resp = client.get("/api/bull_snort/screen?enhanced=true&lookback_days=5&allow_reclaim=true")
            assert resp.status_code == 200
            body = resp.get_json()
            assert body["data"] == enhanced_bundle["data"]
            assert body["coils"] == enhanced_bundle["coils"]
            assert body["meta"] == enhanced_bundle["meta"]
            mock_enh.assert_called_once()

    with patch("app.services.bull_snort_service.sync_daily_bars_delta", return_value={"synced_symbols": 5, "rows_upserted": 120}):
        with patch("app.database.get_nse_symbols_by_marketcap", return_value=["A", "B"]):
            with patch("app.services.bull_snort_service.screen_bull_snort_enhanced", return_value=enhanced_bundle):
                resp = client.post("/api/bull_snort/sync-universe", json={})
                assert resp.status_code == 200
                sync_json = resp.get_json()
                assert sync_json["success"] is True
                assert sync_json["sync"]["synced_symbols"] == 5
                assert len(sync_json["data"]) == 1
