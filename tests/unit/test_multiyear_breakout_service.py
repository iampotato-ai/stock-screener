"""Unit tests for Multiyear Breakout scanner service."""

import pytest
from datetime import datetime, timedelta
from app.services.multiyear_breakout_service import (
    compute_single_breakout,
    scan_multiyear_breakouts,
)


def _generate_synthetic_history(
    total_years: int = 10,
    ath_years_ago: int = 7,
    ath_price: float = 500.0,
    base_floor: float = 250.0,
    breakout_days_ago: int = 2,
    breakout_price: float = 550.0,
    high_volume_on_breakout: bool = True,
):
    """Generate synthetic daily OHLCV bars for testing."""
    total_days = int(total_years * 252)
    ath_idx = int((total_years - ath_years_ago) * 252)
    breakout_idx = total_days - breakout_days_ago

    base_date = datetime.now() - timedelta(days=int(total_years * 365.25))
    rows = []

    for i in range(total_days):
        dt = base_date + timedelta(days=int(i * 365.25 / 252))
        date_str = dt.strftime("%Y-%m-%d")

        if i < ath_idx:
            # Uptrend towards ATH
            price = 100.0 + (ath_price - 100.0) * (i / ath_idx)
            vol = 100000
        elif i == ath_idx:
            # The historical All-Time High
            price = ath_price
            vol = 200000
        elif i < breakout_idx:
            # Consolidation base below ATH
            phase = (i - ath_idx) / (breakout_idx - ath_idx)
            # Oscillate between base_floor and 85% of ATH
            price = base_floor + (ath_price * 0.85 - base_floor) * (0.5 + 0.5 * (i % 20) / 20)
            vol = 80000
        else:
            # Breakout above ATH
            price = breakout_price + (i - breakout_idx) * 2.0
            vol = 300000 if high_volume_on_breakout else 50000

        rows.append({
            "date": date_str,
            "open": round(price * 0.99, 2),
            "high": round(price * 1.01, 2),
            "low": round(price * 0.98, 2),
            "close": round(price, 2),
            "volume": vol,
        })

    return rows


def _generate_nifty_history(days=2520):
    """Generate synthetic Nifty 50 history."""
    base_date = datetime.now() - timedelta(days=int(days * 365.25 / 252))
    rows = []
    for i in range(days):
        dt = base_date + timedelta(days=int(i * 365.25 / 252))
        price = 10000.0 + i * 5.0
        rows.append({
            "date": dt.strftime("%Y-%m-%d"),
            "open": price,
            "high": price * 1.01,
            "low": price * 0.99,
            "close": price,
            "volume": 1000000,
        })
    return rows


class TestMultiyearBreakoutService:
    """Test suite for compute_single_breakout and scan_multiyear_breakouts."""

    def test_qualifying_breakout(self):
        """A stock breaking out after a 7-year base should qualify."""
        history = _generate_synthetic_history(
            total_years=10,
            ath_years_ago=7,
            ath_price=500.0,
            base_floor=200.0,
            breakout_days_ago=3,
            breakout_price=530.0,
            high_volume_on_breakout=True,
        )
        nifty = _generate_nifty_history()

        result = compute_single_breakout(
            symbol="TESTSTOCK",
            history=history,
            nifty_history=nifty,
            min_base_years=5,
            breakout_window_days=10,
            market_cap_cr=25000.0,
            sector="Technology",
        )

        assert result is not None
        assert result["symbol"] == "TESTSTOCK"
        assert result["current_price"] > 500.0
        assert result["prior_ath_price"] == 500.0
        assert result["years_below_ath"] >= 6.5
        assert result["pct_above_ath"] > 0
        assert result["volume_confirmed"] is True
        assert result["market_cap_cr"] == 25000.0
        assert result["sector"] == "Technology"
        assert result["consolidation_range_pct"] > 0
        assert result["rs_vs_nifty"] is not None

    def test_no_breakout_still_below_ath(self):
        """A stock that has not crossed above its ATH should return None."""
        history = _generate_synthetic_history(
            total_years=10,
            ath_years_ago=7,
            ath_price=500.0,
            base_floor=200.0,
            breakout_days_ago=3,
            breakout_price=450.0,  # Below ATH
        )
        result = compute_single_breakout("BELOW_ATH", history)
        assert result is None

    def test_base_too_short(self):
        """A stock whose ATH was only 2 years ago should fail when min_base_years=5."""
        history = _generate_synthetic_history(
            total_years=5,
            ath_years_ago=2,
            ath_price=500.0,
            base_floor=350.0,
            breakout_days_ago=2,
            breakout_price=520.0,
        )
        result = compute_single_breakout("SHORT_BASE", history, min_base_years=5)
        assert result is None

    def test_insufficient_history(self):
        """A stock with less than min_base_years of total data should return None."""
        short_history = [
            {"date": "2024-01-01", "open": 100, "high": 105, "low": 95, "close": 100, "volume": 1000}
            for _ in range(100)
        ]
        result = compute_single_breakout("SHORT_HIST", short_history, min_base_years=5)
        assert result is None

    def test_empty_history(self):
        """Empty history returns None."""
        result = compute_single_breakout("EMPTY", [])
        assert result is None

    def test_volume_not_confirmed(self):
        """When breakout volume is low, volume_confirmed should be False."""
        history = _generate_synthetic_history(
            total_years=10,
            ath_years_ago=7,
            ath_price=500.0,
            base_floor=200.0,
            breakout_days_ago=3,
            breakout_price=530.0,
            high_volume_on_breakout=False,
        )
        result = compute_single_breakout("LOW_VOL", history, min_base_years=5)
        assert result is not None
        assert result["volume_confirmed"] is False

    def test_scan_multiyear_breakouts_batch(self, monkeypatch):
        """Batch scanner should return sorted qualifying stocks."""
        qualifying_hist = _generate_synthetic_history(
            total_years=12, ath_years_ago=9, ath_price=400.0, breakout_price=420.0
        )
        non_qualifying_hist = _generate_synthetic_history(
            total_years=10, ath_years_ago=7, ath_price=500.0, breakout_price=400.0
        )

        def mock_fetch(symbol):
            if symbol == "^NSEI":
                return _generate_nifty_history()
            if symbol == "QUALIFY":
                return qualifying_hist
            if symbol == "NO_BREAKOUT":
                return non_qualifying_hist
            return None

        monkeypatch.setattr("app.services.multiyear_breakout_service._fetch_max_history", mock_fetch)

        results = scan_multiyear_breakouts(["QUALIFY", "NO_BREAKOUT", "MISSING"], min_base_years=5)
        assert len(results) == 1
        assert results[0]["symbol"] == "QUALIFY"
        assert results[0]["years_below_ath"] >= 8.0

    def test_failed_breakout_rejected_by_hold_guard(self):
        """Breakouts that reverse more than 1% below prior ATH are rejected when require_hold=True."""
        from datetime import date, timedelta
        from app.services.multiyear_breakout_service import compute_single_breakout

        start = date(2016, 1, 1)
        bars = []
        cur = start
        while len(bars) < 2200:
            if cur.weekday() < 5:
                i = len(bars)
                if i == 0:
                    close = 500.0
                elif i == 2195:
                    close = 520.0  # breakout inside window
                elif i == 2199:
                    close = 470.0  # fell 6% back below prior ATH
                else:
                    close = 400.0 + (i % 20)
                bars.append({
                    "date": cur.strftime("%Y-%m-%d"),
                    "open": close - 1.0,
                    "high": close + 2.0,
                    "low": close - 2.0,
                    "close": close,
                    "volume": 300000 if i == 2195 else 100000,
                })
            cur += timedelta(days=1)

        assert compute_single_breakout("FAILED", bars, min_base_years=5, breakout_window_days=10, require_hold=True) is None
        unheld = compute_single_breakout("FAILED", bars, min_base_years=5, breakout_window_days=10, require_hold=False)
        assert unheld is not None
        assert unheld["pct_above_ath"] < 0

    def test_volume_surge_requires_1_5x_and_populates_risk_fields(self):
        """Volume confirmation requires >= 1.5x avg and populates stop_loss / stop_risk_pct / vol_ratio."""
        from datetime import date, timedelta
        from app.services.multiyear_breakout_service import compute_single_breakout

        start = date(2016, 1, 1)
        bars = []
        cur = start
        while len(bars) < 1600:
            if cur.weekday() < 5:
                i = len(bars)
                if i == 0:
                    close = 100.0
                elif i >= 1595:
                    close = 106.0
                else:
                    close = 80.0 + (i % 10)
                vol = 120000 if i == 1595 else 100000  # 1.2x < 1.5x
                bars.append({
                    "date": cur.strftime("%Y-%m-%d"),
                    "open": close - 1.0,
                    "high": close + 1.0,
                    "low": close - 2.0,
                    "close": close,
                    "volume": vol,
                })
            cur += timedelta(days=1)

        res_low_vol = compute_single_breakout("LOWVOL", bars, min_base_years=3, breakout_window_days=10)
        assert res_low_vol is not None
        assert res_low_vol["vol_ratio"] == 1.2
        assert res_low_vol["volume_confirmed"] is False
        assert res_low_vol["stop_loss"] < res_low_vol["current_price"]
        assert res_low_vol["stop_risk_pct"] >= 0.5

        bars[1595]["volume"] = 200000  # 2.0x >= 1.5x
        res_hi_vol = compute_single_breakout("HIVOL", bars, min_base_years=3, breakout_window_days=10)
        assert res_hi_vol is not None
        assert res_hi_vol["vol_ratio"] == 2.0
        assert res_hi_vol["volume_confirmed"] is True

    def test_rolling_high_breakout_and_approaching_ath(self):
        """Rolling 5Y resistance breakout works below decade ATH, and <=5% below ATH enters approaching coils."""
        from datetime import date, timedelta
        from app.services.multiyear_breakout_service import compute_rolling_high_breakout, compute_approaching_ath

        start = date(2015, 1, 1)
        bars = []
        cur = start
        while len(bars) < 2200:
            if cur.weekday() < 5:
                i = len(bars)
                if i == 0:
                    close = 900.0  # Old decade peak > 5y ago
                elif i == 1300:
                    close = 400.0  # Interim resistance inside 5Y window
                elif i >= 2196:
                    close = 430.0  # Breaks above 5Y resistance (400), still below 900 ATH
                else:
                    close = 300.0 + (i % 15)
                bars.append({
                    "date": cur.strftime("%Y-%m-%d"),
                    "open": close - 1.0,
                    "high": close + 2.0,
                    "low": close - 2.0,
                    "close": close,
                    "volume": 250000 if i == 2196 else 100000,
                })
            cur += timedelta(days=1)

        res_bo = compute_rolling_high_breakout("ROLLBO", bars, min_base_years=5, breakout_window_days=10)
        assert res_bo is not None
        assert res_bo["prior_ath_price"] == 400.0
        assert "Res BO" in res_bo["breakout_type"]
        assert res_bo["volume_confirmed"] is True

        # Now test Approaching ATH within -3% below ATH
        bars[-1]["close"] = 873.0  # 3% below 900.0 ATH
        bars[-1]["low"] = 860.0
        coil = compute_approaching_ath("COIL", bars, min_base_years=3, max_distance_pct=5.0)
        assert coil is not None
        assert coil["breakout_type"] == "Approaching ATH"
        assert -5.0 <= coil["pct_above_ath"] <= 0.0

    def test_get_multiyear_detail_returns_weekly_bars_and_phases(self, monkeypatch):
        """get_multiyear_detail builds weekly bars and 4-phase checklist for breakout inspector modal."""
        from datetime import date, timedelta
        from app.services.multiyear_breakout_service import get_multiyear_detail

        start = date(2017, 1, 1)
        bars = []
        cur = start
        while len(bars) < 1500:
            if cur.weekday() < 5:
                i = len(bars)
                close = 200.0 if i == 0 else (210.0 if i >= 1496 else 150.0 + (i % 10))
                bars.append({
                    "date": cur.strftime("%Y-%m-%d"),
                    "open": close - 1.0,
                    "high": close + 2.0,
                    "low": close - 2.0,
                    "close": close,
                    "volume": 250000 if i == 1496 else 100000,
                })
            cur += timedelta(days=1)

        monkeypatch.setattr("app.services.multiyear_breakout_service._fetch_max_history", lambda sym: bars)
        monkeypatch.setattr("app.services.multiyear_breakout_service._fetch_nifty_history", lambda: bars)
        monkeypatch.setattr("app.services.multiyear_breakout_service._fetch_tv_ath_universe", lambda force_refresh=False: {
            "DETAILTEST": {"sector": "Industrials", "market_cap_cr": 4500.0, "turnover_cr": 12.5}
        })

        detail = get_multiyear_detail("DETAILTEST", min_base_years=3, breakout_window_days=10)
        assert detail is not None
        assert detail["symbol"] == "DETAILTEST"
        assert len(detail["phases"]) == 4
        assert len(detail["weekly_history"]) > 100
        assert detail["sector"] == "Industrials"
