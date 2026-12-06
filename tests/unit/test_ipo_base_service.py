"""
Unit tests for IPO Base service and API endpoints.
"""
import pytest
from datetime import datetime, timedelta
from app.services.ipo_base_service import ipo_base_service, IPOBaseService


def generate_mock_daily_bars(prices, volumes=None):
    """Helper to generate mock price history."""
    if volumes is None:
        volumes = [10000.0] * len(prices)
    bars = []
    base_date = datetime(2026, 1, 1)
    for i, (p, v) in enumerate(zip(prices, volumes)):
        dt = base_date + timedelta(days=i)
        bars.append({
            "date": dt.strftime("%Y-%m-%d"),
            "open": p * 0.99,
            "high": p * 1.02,
            "low": p * 0.98,
            "close": p,
            "volume": v,
        })
    return bars


class TestIPOBaseService:
    """Tests for IPO base detection and stage classification logic."""

    def test_detect_base_empty_history(self):
        """Empty history should return has_base=False."""
        res = ipo_base_service.detect_base([], "2026-01-01")
        assert res["has_base"] is False
        assert res["reason"] == "insufficient_history"

    def test_detect_base_climbing_breakout(self):
        """Stock that formed a base and broke out should have pivot and positive price_vs_pivot."""
        # 30 bars: peak at bar 10 (100.0), base pullback to 90.0, breaks out at bar 22 to 115.0
        prices = [90.0] * 10 + [100.0] + [92.0, 91.0, 93.0, 90.0, 94.0, 95.0, 96.0, 98.0, 99.0] + [102.0, 105.0, 110.0, 115.0]
        bars = generate_mock_daily_bars(prices)
        bars[10]["high"] = 100.0
        res = ipo_base_service.detect_base(bars, "2026-01-01")
        assert res["has_base"] is True
        assert res["is_broken_out"] is True
        assert res["pivot_price"] >= 100.0
        assert res["price_vs_pivot_pct"] > 0
        assert res["base_depth_pct"] > 0
        assert res["base_age_weeks"] >= 1

    def test_detect_base_valid_forming(self):
        """Valid base: 20 days consolidation, ~15% depth."""
        # 40 bars: peak at bar 15 (150.0), consolidates between 130 and 145
        prices = [100.0] * 15 + [150.0] + [135.0, 140.0, 138.0, 142.0] * 6
        bars = generate_mock_daily_bars(prices[:40])
        bars[15]["high"] = 150.0
        res = ipo_base_service.detect_base(bars, "2026-01-01")
        assert res["has_base"] is True
        assert res["base_age_weeks"] >= 3
        assert res["base_depth_pct"] <= 35.0
        assert res["pivot_price"] >= 150.0
        assert res["price_vs_pivot_pct"] <= 0


    def test_compute_ipo_rs_rating(self):
        """RS rating should compute correct percentile rank 0-99."""
        returns = [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0]
        # Stock return at top
        rs_top = ipo_base_service.compute_ipo_rs_rating(100.0, returns)
        assert rs_top >= 85

        # Stock return at median
        rs_mid = ipo_base_service.compute_ipo_rs_rating(50.0, returns)
        assert 35 <= rs_mid <= 55

        # Stock return at bottom
        rs_low = ipo_base_service.compute_ipo_rs_rating(5.0, returns)
        assert rs_low == 0

    def test_classify_ipo_stage(self):
        """Test the 4 lifecycle stages: Forming, Fresh Breakout, Climbing, Played Out."""
        # 1. Forming: base exists, price within -20% to 0% of pivot
        base_info = {
            "has_base": True,
            "pivot_price": 100.0,
            "price_vs_pivot_pct": -5.0,
            "price_vs_50ma_pct": 2.0,
        }
        bars = generate_mock_daily_bars([90.0, 92.0, 95.0])
        stage = ipo_base_service.classify_ipo_stage(base_info, bars, days_since_listing=100)
        assert stage == "Forming"

        # 2. Fresh Breakout: was below pivot, now above in the last 5 sessions
        bars_bo = generate_mock_daily_bars([95.0, 96.0, 98.0, 99.0, 103.0])
        base_info_bo = {
            "has_base": True,
            "pivot_price": 100.0,
            "price_vs_pivot_pct": 3.0,
            "price_vs_50ma_pct": 5.0,
        }
        stage_bo = ipo_base_service.classify_ipo_stage(base_info_bo, bars_bo, days_since_listing=100)
        assert stage_bo == "Fresh Breakout"

        # 3. Climbing: above pivot and trending above 50-MA (no recent breakout transition)
        bars_climbing = generate_mock_daily_bars([102.0, 103.0, 104.0, 105.0, 106.0])
        base_info_climbing = {
            "has_base": True,
            "pivot_price": 100.0,
            "price_vs_pivot_pct": 6.0,
            "price_vs_50ma_pct": 8.0,
        }
        stage_climbing = ipo_base_service.classify_ipo_stage(base_info_climbing, bars_climbing, days_since_listing=120)
        assert stage_climbing == "Climbing"

        # 4. Played Out: listing age > 365 days OR price broken below 50-MA / deep below pivot
        base_info_played = {
            "has_base": True,
            "pivot_price": 100.0,
            "price_vs_pivot_pct": -25.0,
            "price_vs_50ma_pct": -10.0,
        }
        stage_played = ipo_base_service.classify_ipo_stage(base_info_played, bars, days_since_listing=150)
        assert stage_played == "Played Out"

        # Over 50 weeks old
        stage_old = ipo_base_service.classify_ipo_stage(base_info, bars, days_since_listing=400)
        assert stage_old == "Played Out"


def test_ipo_base_api_endpoints(flask_app):
    """Test /api/v1/ipo/base-listings and /api/v1/ipo/rotation-scatter endpoints."""
    with flask_app.app_context():
        from app.database import get_db, _create_tables
        db_conn = get_db()
        _create_tables(db_conn)
        c = db_conn.cursor()
        c.execute("""
            INSERT OR REPLACE INTO ipo_metrics_cache (
                ticker, company_name, listing_date, exchange, sector, issue_price,
                current_price, change_pct, momentum_phase, ipo_stage, ipo_rs_rating,
                base_age_weeks, base_depth_pct, pivot_price, price_vs_pivot_pct,
                price_vs_50ma_pct, days_since_listing, cached_at
            ) VALUES (
                'TESTIPO.NS', 'Test IPO Ltd', '2026-05-01', 'NSE', 'Technology', 100.0,
                120.0, 2.5, 'HOT', 'Forming', 85, 4, 12.5, 125.0, -4.0, 3.2, 45, datetime('now')
            )
        """)
        db_conn.commit()

        client = flask_app.test_client()

        # 1. Test /api/v1/ipo/base-listings
        res = client.get('/api/v1/ipo/base-listings')
        assert res.status_code == 200
        data = res.get_json()
        assert data['success'] is True
        assert 'stages' in data
        assert 'Forming' in data['stages']
        assert data['stages']['Forming']['count'] >= 1
        assert len(data['stages']['Forming']['listings']) >= 1
        item = data['stages']['Forming']['listings'][0]
        assert item['ticker'] == 'TESTIPO.NS'
        assert item['ipo_rs_rating'] == 85
        assert item['base_depth_pct'] == 12.5

        # 2. Test stage filtering
        res_forming = client.get('/api/v1/ipo/base-listings?stage=Forming')
        assert res_forming.status_code == 200
        assert len(res_forming.get_json()['stages']['Forming']['listings']) >= 1

        # 3. Test /api/v1/ipo/rotation-scatter
        res_scatter = client.get('/api/v1/ipo/rotation-scatter')
        assert res_scatter.status_code == 200
        scatter_json = res_scatter.get_json()
        assert scatter_json['success'] is True
        assert 'scatter_data' in scatter_json
        assert len(scatter_json['scatter_data']) >= 1
        tech_point = next((p for p in scatter_json['scatter_data'] if p['sector'] == 'Technology'), None)
        assert tech_point is not None
        assert tech_point['quadrant'] in ['Powering Up', 'Turning Up', 'Falling Back', 'Cooling Off']
        assert tech_point['rs'] == 85.0

