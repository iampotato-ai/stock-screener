# tests/unit/test_bull_snort_service.py
"""Unit tests for the Bull Snort service implementation.

These tests verify basic error handling and edge‑case behaviour without requiring
real market data. They patch ``fetch_historical_prices`` to return synthetic
data (list of dicts).
"""

import pandas as pd
import pytest
from unittest.mock import patch, MagicMock

from app.services.bull_snort_service import (
    compute_bull_snort,
    screen_bull_snort,
    screen_bull_snort_enhanced,
    _has_sufficient_history,
)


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


def test_compute_insufficient_data(monkeypatch):
    """``compute_bull_snort`` should return ``None`` when the data is too short."""
    short_data = make_df(100)  # < 230 rows needed by the service
    with patch("app.services.bull_snort_service.fetch_historical_prices", return_value=short_data):
        result = compute_bull_snort("TEST.SYMBOL")
        assert result is None


def test_compute_exception_handling(monkeypatch):
    """If ``fetch_historical_prices`` raises, the function should return ``None`` and log the error."""
    with patch("app.services.bull_snort_service.fetch_historical_prices", side_effect=Exception("network error")):
        result = compute_bull_snort("FAIL.SYMBOL")
        assert result is None


def test_screen_empty_symbols(monkeypatch):
    """Screening an empty symbol list should return an empty list without errors."""
    # Mock current_app to avoid runtime error if accessed (though skipped list is empty)
    mock_app = MagicMock()
    mock_app.config = {}
    with patch("app.services.bull_snort_service.current_app", mock_app):
        # Patch ``compute_bull_snort`` to ensure it is not called
        with patch("app.services.bull_snort_service.compute_bull_snort") as mock_compute:
            results = screen_bull_snort([])
            assert results == []
            mock_compute.assert_not_called()


def test_has_sufficient_history_false(monkeypatch):
    """_has_sufficient_history should return False for insufficient data."""
    # Test with less than 230 rows
    short_data = make_df(100)  # < 230 rows
    with patch("app.services.bull_snort_service.fetch_historical_prices", return_value=short_data):
        result = _has_sufficient_history("TEST.SYMBOL")
        assert result is False

    # Test with empty list
    with patch("app.services.bull_snort_service.fetch_historical_prices", return_value=[]):
        result = _has_sufficient_history("EMPTY.SYMBOL")
        assert result is False


def test_has_sufficient_history_true(monkeypatch):
    """_has_sufficient_history should return True for sufficient data."""
    # Test with exactly 230 rows
    exact_data = make_df(230)  # == 230 rows
    with patch("app.services.bull_snort_service.fetch_historical_prices", return_value=exact_data):
        result = _has_sufficient_history("EXACT.SYMBOL")
        assert result is True

    # Test with more than 230 rows
    long_data = make_df(300)  # > 230 rows
    with patch("app.services.bull_snort_service.fetch_historical_prices", return_value=long_data):
        result = _has_sufficient_history("LONG.SYMBOL")
        assert result is True


def test_screen_bull_snort_pre_filter_skips_short_history(monkeypatch):
    """screen_bull_snort should skip symbols with insufficient history."""
    # Mock fetch_historical_prices to return short data for "SKIP" and long data for "PASS"
    def mock_fetch(symbol, range_str="2y"):
        if symbol == "SKIP":
            return make_df(100)  # insufficient data
        elif symbol == "PASS":
            return make_df(300)  # sufficient data
        else:
            return make_df(250)  # default sufficient

    with patch("app.services.bull_snort_service.fetch_historical_prices", side_effect=mock_fetch):
        # Mock compute_bull_snort to return a dummy result for any symbol
        def mock_compute(symbol, **kwargs):
            return {"symbol": symbol, "final_score": 100}

        with patch("app.services.bull_snort_service.compute_bull_snort", side_effect=mock_compute) as mock_compute:
            # Mock current_app for the diagnostic cache
            mock_app = MagicMock()
            mock_app.config = {}
            with patch("app.services.bull_snort_service.current_app", mock_app):
                results = screen_bull_snort(["SKIP", "PASS"])

                # Should only get results for "PASS"
                assert len(results) == 1
                assert results[0]["symbol"] == "PASS"

                # compute_bull_snort should only be called once (for "PASS")
                mock_compute.assert_called_once()
                call_args = mock_compute.call_args[0][0]  # First positional argument (symbol)
                assert call_args == "PASS"

                # Diagnostic cache should contain the skipped symbol
                assert "SKIP" in mock_app.config.get('BULL_SNORT_SKIPPED', set())


def test_screen_bull_snort_diagnostic_cache(monkeypatch):
    """Test that the diagnostic cache is properly updated."""
    # Mock fetch_historical_prices to return short data for some symbols
    def mock_fetch(symbol, range_str="2y"):
        if symbol in ["SKIP1", "SKIP2"]:
            return make_df(100)  # insufficient data
        else:
            return make_df(300)  # sufficient data

    with patch("app.services.bull_snort_service.fetch_historical_prices", side_effect=mock_fetch):
        # Mock compute_bull_snort to return a dummy result
        def mock_compute(symbol, **kwargs):
            return {"symbol": symbol, "final_score": 100}

        with patch("app.services.bull_snort_service.compute_bull_snort", side_effect=mock_compute):
            # Mock current_app for the diagnostic cache
            mock_app = MagicMock()
            mock_app.config = {}
            with patch("app.services.bull_snort_service.current_app", mock_app):
                results = screen_bull_snort(["SKIP1", "PASS1", "SKIP2", "PASS2"])

                # Should get results for PASS1 and PASS2
                assert len(results) == 2
                result_symbols = [r["symbol"] for r in results]
                assert "PASS1" in result_symbols
                assert "PASS2" in result_symbols

                # Diagnostic cache should contain both skipped symbols
                skipped_set = mock_app.config.get('BULL_SNORT_SKIPPED', set())
                assert "SKIP1" in skipped_set
                assert "SKIP2" in skipped_set
                assert len(skipped_set) == 2


def _make_stage1_base_df(days_before_surge: int = 320, reclaim_pct: float = 1.5, with_surge: bool = True):
    """Build deterministic 320+ bar series with valid 200-DMA >=15% prior depth, flat base, and breakout."""
    start = pd.Timestamp("2025-01-01")
    rows = []
    # Bars 0..199 build high 200-DMA (~130), bars 180..240 sit depressed at ~92 (>25% below DMA),
    # then bars 240..319 base sideways near ~100 as 200-DMA declines/flattens toward 101.
    for i in range(days_before_surge):
        if i < 160:
            px = 140.0
        elif i < 200:
            px = 140.0 - (48.0 * ((i - 160) / 40.0))
        elif i < 250:
            px = 92.0 + (4.0 * ((i - 200) / 50.0))
        else:
            px = 99.0 + (0.6 if (i % 2 == 0) else -0.3)
        vol = 2000
        if i in (260, 275, 290, 305):
            px += 1.4
            vol = 7000
        rows.append({
            "date": (start + pd.Timedelta(days=i)).strftime("%Y-%m-%d"),
            "open": round(px - 0.5, 2),
            "high": round(px + 1.0, 2),
            "low": round(px - 1.2, 2),
            "close": round(px, 2),
            "volume": vol,
        })

    dma_approx = sum(r["close"] for r in rows[-199:]) / 199.0
    final_close = round(dma_approx * (1.0 + reclaim_pct / 100.0), 2)
    rows.append({
        "date": (start + pd.Timedelta(days=len(rows))).strftime("%Y-%m-%d"),
        "open": round(rows[-1]["close"], 2),
        "high": round(final_close + 0.3, 2),
        "low": round(min(rows[-1]["close"], final_close - 3.0), 2),
        "close": final_close,
        "volume": 12000 if with_surge else 3200,
    })
    return rows


def test_reclaim_and_distribution_separation():
    """Verify DMA Reclaim works with allow_reclaim=True and distribution crashes don't boost accum."""
    from app.services.bull_snort_service import _score_base_accumulation_detailed

    bars_reclaim = _make_stage1_base_df(days_before_surge=320, reclaim_pct=1.8, with_surge=True)
    # Strict legacy rejects close above 200-DMA
    assert compute_bull_snort("REC", data=bars_reclaim, allow_reclaim=False, max_dma_slope=0.0) is None
    # Stage 1B->2 mode accepts 200-DMA Reclaim cleanly
    res = compute_bull_snort("REC", data=bars_reclaim, allow_reclaim=True, max_dma_slope=0.15)
    assert res is not None
    assert res["setup_stage"] == "DMA Reclaim"
    assert res["dist_from_dma_pct"] > 0
    assert res["turnover_cr"] > 0
    assert res["stop_risk_pct"] >= 0.5

    # Verify bullish vs distribution surge split
    idx = pd.date_range("2026-01-01", periods=60, freq="B")
    close = pd.Series([90.0] * 60, index=idx)
    prev_down = pd.Series([95.0] * 60, index=idx)
    close.iloc[44] = 95.0
    close.iloc[45] = 86.0
    vol = pd.Series([1000] * 60, index=idx)
    vol.iloc[45] = 8000
    dma = pd.Series([100.0] * 60, index=idx)
    detailed = _score_base_accumulation_detailed(close, prev_down, None, None, vol, dma, lookback=50)
    assert detailed["dist_surges"] >= 1
    assert detailed["up_surges"] == 0


def test_enhanced_lookback_and_coils():
    """Verify rolling 5D lookback surfaces prior trigger and Coil Watch flags pre-surge tight bases."""
    bars_old_snort = _make_stage1_base_df(days_before_surge=320, reclaim_pct=1.5, with_surge=True)
    # Append 2 quiet consolidation inside days after the Bull Snort candle
    last_close = bars_old_snort[-1]["close"]
    last_dt = pd.Timestamp(bars_old_snort[-1]["date"])
    for k in range(1, 3):
        bars_old_snort.append({
            "date": (last_dt + pd.Timedelta(days=k)).strftime("%Y-%m-%d"),
            "open": last_close,
            "high": round(last_close + 0.6, 2),
            "low": round(last_close - 0.5, 2),
            "close": round(last_close + 0.1 * k, 2),
            "volume": 2200,
        })

    bars_coil = _make_stage1_base_df(days_before_surge=320, reclaim_pct=-1.2, with_surge=False)

    def mock_fetch(sym, range_str="2y"):
        if sym == "SNORT5D":
            return bars_old_snort
        if sym == "COIL1":
            return bars_coil
        return []

    mock_app = MagicMock()
    mock_app.config = {}
    mock_app.testing = True
    with patch("app.services.bull_snort_service.current_app", mock_app):
        with patch("app.services.bull_snort_service.fetch_historical_prices", side_effect=mock_fetch):
            bundle = screen_bull_snort_enhanced(
                ["SNORT5D", "COIL1"],
                lookback_days=5,
                allow_reclaim=True,
                allow_yfinance=True,
                include_coils=True,
            )
            active_syms = [r["symbol"] for r in bundle["data"]]
            coil_syms = [r["symbol"] for r in bundle["coils"]]
            assert "SNORT5D" in active_syms
            snort_row = next(r for r in bundle["data"] if r["symbol"] == "SNORT5D")
            assert snort_row["days_ago"] == 2
            assert "COIL1" in coil_syms
