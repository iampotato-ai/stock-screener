"""Unit tests for Multiyear Breakout REST API endpoints."""

from unittest.mock import patch


def test_get_multiyear_breakout_cached(flask_app):
    """GET /api/v1/multiyear-breakout returns cached data if available."""
    client = flask_app.test_client()
    sample_data = [
        {
            "symbol": "ABC",
            "current_price": 520.0,
            "prior_ath_price": 500.0,
            "prior_ath_date": "2017-03-15",
            "breakout_date": "2024-08-10",
            "years_below_ath": 7.4,
            "pct_above_ath": 4.0,
            "volume_confirmed": True,
            "consolidation_range_pct": 50.0,
            "market_cap_cr": 15000.0,
            "sector": "Industrials",
            "rs_vs_nifty": 0.05,
        }
    ]

    flask_app.config['MULTIYEAR_BREAKOUT_CACHE'] = {
        'data': sample_data,
        'count': 1,
        'refreshed': '2024-08-15T16:45:00',
    }

    response = client.get('/api/v1/multiyear-breakout')
    assert response.status_code == 200
    res = response.get_json()
    assert res['count'] == 1
    assert len(res['data']) == 1
    assert res['data'][0]['symbol'] == 'ABC'


def test_get_multiyear_breakout_scan(flask_app):
    """GET /api/v1/multiyear-breakout with force=true triggers live scan."""
    flask_app.config['MULTIYEAR_BREAKOUT_CACHE'] = None
    client = flask_app.test_client()

    with patch('app.database.get_nse_symbols_by_marketcap', return_value=['MOCK_SYM']):
        with patch('app.services.multiyear_breakout_service.scan_multiyear_breakouts', return_value=[]):
            response = client.get('/api/v1/multiyear-breakout?force=true')
            assert response.status_code == 200
            res = response.get_json()
            assert 'data' in res
            assert res['count'] == 0


def test_post_multiyear_breakout_refresh(flask_app):
    """POST /api/v1/multiyear-breakout/refresh forces scan and updates cache."""
    client = flask_app.test_client()

    mock_result = [{
        "symbol": "XYZ",
        "current_price": 1200.0,
        "prior_ath_price": 1100.0,
        "years_below_ath": 5.2,
    }]

    with patch('app.database.get_nse_symbols_by_marketcap', return_value=['XYZ']):
        with patch('app.services.multiyear_breakout_service.scan_multiyear_breakouts', return_value=mock_result):
            response = client.post('/api/v1/multiyear-breakout/refresh', json={
                'min_base_years': 5,
                'breakout_window_days': 10,
            })
            assert response.status_code == 200
            res = response.get_json()
            assert res['count'] == 1
            assert res['data'][0]['symbol'] == 'XYZ'


def test_feature_flag_disabled(flask_app):
    """Returns 404 when ENABLE_MULTIYEAR_BREAKOUT is False."""
    client = flask_app.test_client()
    orig = flask_app.config.get('ENABLE_MULTIYEAR_BREAKOUT')
    flask_app.config['ENABLE_MULTIYEAR_BREAKOUT'] = False
    try:
        response = client.get('/api/v1/multiyear-breakout')
        assert response.status_code == 404

        response_post = client.post('/api/v1/multiyear-breakout/refresh')
        assert response_post.status_code == 404
    finally:
        flask_app.config['ENABLE_MULTIYEAR_BREAKOUT'] = orig


def test_get_multiyear_breakout_non_default_params_bypass_cache_and_enhanced(flask_app):
    """Non-default min_base_years or breakout_window_days bypasses mismatched cache and enhanced=true includes approaching."""
    from unittest.mock import patch

    flask_app.config['MULTIYEAR_BREAKOUT_CACHE'] = {
        "refreshed": "2026-12-13T09:00:00",
        "scanned_min_base_years": 3,
        "scanned_window_days": 10,
        "data": [
            {"symbol": "CACHED3Y", "years_below_ath": 3.5},
            {"symbol": "CACHED6Y", "years_below_ath": 6.2},
        ],
        "approaching": [{"symbol": "COIL3Y", "years_below_ath": 3.2, "pct_above_ath": -1.5}],
    }

    client = flask_app.test_client()
    mock_enhanced = {
        "data": [{"symbol": "FRESH2Y", "years_below_ath": 2.4, "volume_confirmed": True, "rs_vs_nifty": 0.1}],
        "approaching": [{"symbol": "COIL2Y", "years_below_ath": 2.5, "pct_above_ath": -2.1}],
        "total_scanned": 1,
        "prefiltered_count": 1,
    }

    with patch('app.database.get_nse_symbols_by_marketcap', return_value=['FRESH2Y']):
        with patch('app.services.multiyear_breakout_service.scan_multiyear_breakouts_enhanced', return_value=mock_enhanced) as mock_scan:
            # 1) Stricter base (5y >= cached 3y, same window) filters cache without rescanning
            resp_filtered = client.get('/api/v1/multiyear-breakout?min_base_years=5&breakout_window_days=10&enhanced=true')
            assert resp_filtered.status_code == 200
            filtered_body = resp_filtered.get_json()
            assert filtered_body['refreshed'] == "2026-12-13T09:00:00"
            assert [r['symbol'] for r in filtered_body['data']] == ['CACHED6Y']
            mock_scan.assert_not_called()

            # 2) Looser base (2y < cached 3y) / different window (15 != 10) bypasses cache and runs enhanced scan
            resp = client.get('/api/v1/multiyear-breakout?min_base_years=2&breakout_window_days=15&enhanced=true')
            assert resp.status_code == 200
            body = resp.get_json()
            assert body['data'][0]['symbol'] == 'FRESH2Y'
            assert len(body['approaching']) == 1
            mock_scan.assert_called_once()


def test_get_multiyear_breakout_detail(flask_app):
    """GET /api/v1/multiyear-breakout/detail validates symbol and returns weekly chart payload."""
    from unittest.mock import patch

    client = flask_app.test_client()
    resp_missing = client.get('/api/v1/multiyear-breakout/detail')
    assert resp_missing.status_code == 400

    mock_detail = {
        "symbol": "NELCAST",
        "breakout_type": "ATH Breakout",
        "prior_ath_price": 175.0,
        "phases": [{"phase": "1. Multi-Year Consolidation", "passed": True, "detail": "3.0y"}],
        "weekly_history": [{"date": "2026-12-11", "open": 170.0, "high": 182.0, "low": 169.0, "close": 180.0, "volume": 500000}],
    }
    with patch('app.services.multiyear_breakout_service.get_multiyear_detail', return_value=mock_detail):
        resp_ok = client.get('/api/v1/multiyear-breakout/detail?symbol=NELCAST&min_base_years=3')
        assert resp_ok.status_code == 200
        body = resp_ok.get_json()
        assert body['data']['symbol'] == 'NELCAST'
        assert len(body['data']['weekly_history']) == 1
