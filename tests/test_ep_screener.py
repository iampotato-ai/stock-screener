import pytest
import sqlite3
import sqlite3.dbapi2
import json
import sys
import os
import tempfile
from unittest.mock import patch, MagicMock

# 1. Setup the test DB mock first, before app is imported
db_fd, db_path = tempfile.mkstemp()

orig_connect = getattr(sqlite3, "__original_connect__", sqlite3.connect)

# Now insert the root path and import app
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
import app

from app import (
    app as flask_app,
    compute_neglect_score,
    compute_catalyst_score,
    compute_repricing_score,
    compute_ep_score,
    assign_ep_type,
    assign_confidence,
    refresh_ep_screener
)

@pytest.fixture(scope="module", autouse=True)
def cleanup_temp_db():
    app.init_db()
    yield
    try:
        os.close(db_fd)
        os.unlink(db_path)
    except OSError:
        pass

@pytest.fixture
def client():
    from app.extensions import db
    with flask_app.app_context():
        try:
            db.session.remove()
            db.engine.dispose()
        except Exception:
            pass
    flask_app.config['TESTING'] = True
    with flask_app.test_client() as client:
        yield client
    with flask_app.app_context():
        try:
            db.session.remove()
            db.engine.dispose()
        except Exception:
            pass

def test_scoring_helpers():
    # 1. Test Neglect Score
    # Neglect calculation: n_perf_3m, n_perf_6m, n_range, n_vol_rank
    # perf_3m=0 (n_perf_3m=0.5), perf_6m=0 (n_perf_6m=0.5), range=20 (n_range=0.5), vol_rank=0.5 (n_vol_rank=0.5)
    # neglect = 0.35*0.5 + 0.25*0.5 + 0.20*0.5 + 0.20*0.5 = 0.50
    assert compute_neglect_score(0.0, 0.0, 20.0, 0.5) == 0.50
    # Test partial inputs (e.g. IPOs where some metrics are None)
    assert compute_neglect_score(0.0, None, None, None) == 0.50
    
    # 2. Test Catalyst Score
    # event_type = "BLOWOUT_EARNINGS" -> base 0.90
    # revenue_growth >= 100 (+0.10)
    # profit_growth >= 200 (+0.10)
    # consecutive_quarters >= 2 (+0.05)
    # market_cap_cr < 5000 (+0.05)
    # base + bonus = 0.90 + 0.30 = 1.20 -> capped at 1.0
    assert compute_catalyst_score("BLOWOUT_EARNINGS", 120, 250, 3, 3000) == 1.0
    
    # Event with negative base: GUIDANCE_CUT -> -0.80
    assert compute_catalyst_score("GUIDANCE_CUT", 0, 0) == -0.80
    
    # Event with normal beat: STRONG_BEAT -> base 0.70
    assert compute_catalyst_score("STRONG_BEAT", 50, 100, 0, 10000) == 0.80 # 0.70 + 0.05 (rev) + 0.05 (profit) = 0.80
    
    # 3. Test Repricing Score
    # gap_pct=10.0 (n_gap=0.5), rel_volume=5.5 (n_vol=4.5/9=0.5), close_loc=0.5 (n_close=0.5)
    # price_change_pct=7.5 & intraday_range_pct=5.0 (n_strength=0.45)
    # repricing = 0.30*0.5 + 0.35*0.5 + 0.20*0.5 + 0.15*0.45 = 0.4925 -> rounded to 0.492 (banker's rounding)
    assert compute_repricing_score(10.0, 5.5, 0.5, 7.5, 5.0) == 0.492

    # 4. Test EP Score
    # neglect_score = 0.50, catalyst_score = 0.80, repricing_score = 0.70, liquidity_ok = True, has_fundamentals = True
    # raw = 0.25*0.50 + 0.35*0.80 + 0.30*0.70 + 0.10*1.0 = 0.125 + 0.280 + 0.210 + 0.10 = 0.715
    assert compute_ep_score(0.50, 0.80, 0.70, True, True) == 0.715
    assert compute_ep_score(0.50, 0.80, 0.70, True, False) == 0.615
    # liquidity_ok = False (-0.10 penalty)
    assert compute_ep_score(0.50, 0.80, 0.70, False, True) == 0.615
    assert compute_ep_score(0.50, 0.80, 0.70, False, False) == 0.515

def test_assign_ep_type_and_confidence():
    # Test assign_ep_type
    assert assign_ep_type(0.80, "TURNAROUND", 6.0, 10.0) == "Turnaround EP"
    assert assign_ep_type(0.90, "BLOWOUT_EARNINGS", 6.0, 10.0, revenue_growth=120) == "Growth EP"
    assert assign_ep_type(0.60, "ABNORMAL_VOLUME", 6.0, 2.0) == "Volume EP"
    assert assign_ep_type(0.60, "THEME_CATALYST", 4.0, 3.0) == "Story EP"
    assert assign_ep_type(-0.80, "GUIDANCE_CUT", 3.0, -5.0) == "Short EP"
    assert assign_ep_type(0.50, "STRONG_BEAT", 3.0, 2.0, day1_messy=True) == "Delayed EP"
    
    # Test assign_confidence
    # ep_score >= 0.45, catalyst_score >= 0.70, repricing_score >= 0.60 -> HIGH
    assert assign_confidence(0.50, 0.50, 0.75, 0.65) == "HIGH"
    # ep_score >= 0.35 -> MEDIUM
    assert assign_confidence(0.40, 0.50, 0.50, 0.50) == "MEDIUM"
    # Otherwise -> LOW
    assert assign_confidence(0.30, 0.50, 0.50, 0.50) == "LOW"

def test_db_initialization():
    conn = orig_connect(db_path)
    c = conn.cursor()
    
    # Verify that the tables exist
    tables = ["daily_bars", "fundamentals", "corporate_events", "ep_features", "ep_watchlist", "sugar_babies"]
    for t in tables:
        c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (t,))
        assert c.fetchone() is not None, f"Table {t} was not created"
        
    conn.close()

@patch("app.init_nlp_models", return_value=False)
@patch("requests.post")
@patch("app.fetch_historical_prices")
@patch("app.fetch_screener_fundamentals")
@patch("app.fetch_nse_announcements")
def test_refresh_ep_screener(mock_fetch_announcements, mock_fetch_fundamentals, mock_fetch_prices, mock_post, mock_init_nlp):
    # Setup mock TradingView response
    mock_tv_response = MagicMock()
    mock_tv_response.json.return_value = {
        "data": [
            {
                "s": "NSE:MOCKSTOCK",
                "d": [
                    "MOCKSTOCK",
                    "Mock Stock description",
                    100.0,      # close
                    5.0,        # change
                    3000000.0,  # volume
                    10000000000.0, # market_cap_basic
                    100000.0,   # average_volume
                    "Technology Services" # sector
                ]
            }
        ]
    }
    mock_post.return_value = mock_tv_response
    
    # Setup mock history: 150 daily bars to calculate metrics
    mock_history = []
    import datetime
    base_date = datetime.date(2026, 6, 11)
    
    # Generate 149 standard bars
    for i in range(149):
        date_str = (base_date - datetime.timedelta(days=150-i)).strftime("%Y-%m-%d")
        if i < 50:
            c_price = 145.0
        elif i < 100:
            c_price = 130.0
        else:
            c_price = 100.0
        mock_history.append({
            "date": date_str,
            "open": c_price - 2.0,
            "high": c_price + 2.0,
            "low": c_price - 3.0,
            "close": c_price,
            "volume": 100000.0
        })
        
    # Generate breakout bar for the last day
    today_date_str = base_date.strftime("%Y-%m-%d")
    mock_history.append({
        "date": today_date_str,
        "open": 105.0,
        "high": 115.0,
        "low": 104.0,
        "close": 112.0,
        "volume": 3000000.0 # 6x relative volume
    })
    
    mock_fetch_prices.return_value = mock_history

    # Mock fundamentals fetch
    mock_fetch_fundamentals.return_value = [
        {"quarter": "Jun 2025", "date_key": "2025-06-30", "revenue": 100.0, "net_profit": 10.0, "eps": 1.0},
        {"quarter": "Sep 2025", "date_key": "2025-09-30", "revenue": 110.0, "net_profit": 12.0, "eps": 1.2},
        {"quarter": "Dec 2025", "date_key": "2025-12-30", "revenue": 120.0, "net_profit": 15.0, "eps": 1.5},
        {"quarter": "Mar 2026", "date_key": "2026-03-31", "revenue": 130.0, "net_profit": 18.0, "eps": 1.8},
        {"quarter": "Jun 2026", "date_key": "2026-06-10", "revenue": 260.0, "net_profit": 40.0, "eps": 4.0, "surprise_type": "BLOWOUT_EARNINGS"} # YoY rev +160%, YoY net profit +300%
    ]
    
    # Mock announcements fetch
    mock_fetch_announcements.return_value = [
        {
            "symbol": "MOCKSTOCK",
            "desc": "General administrative update",
            "attchmntText": "routine listing compliance details",
            "an_dt": "2026-06-11 11:00:00",
            "sort_date": "2026-06-11 11:00:00",
            "seq_id": "999999",
            "attchmntFile": "http://example.com/capex.pdf"
        }
    ]
    
    # Clear database tables before run
    conn = orig_connect(db_path)
    c = conn.cursor()
    c.execute("DELETE FROM daily_bars")
    c.execute("DELETE FROM fundamentals")
    c.execute("DELETE FROM corporate_events")
    c.execute("DELETE FROM ep_features")
    c.execute("DELETE FROM ep_watchlist")
    conn.commit()
    conn.close()
    
    # Run refresh
    refresh_ep_screener()
    
    # Verify DB state
    conn = orig_connect(db_path)
    c = conn.cursor()
    
    # Check that daily_bars are populated
    c.execute("SELECT COUNT(*) FROM daily_bars WHERE symbol='MOCKSTOCK'")
    assert c.fetchone()[0] > 0

    # Check fundamentals table has entries
    c.execute("SELECT quarter, revenue, net_profit_yoy_pct, surprise_type FROM fundamentals WHERE symbol='MOCKSTOCK' ORDER BY result_date DESC")
    funds = c.fetchall()
    assert len(funds) == 5
    assert funds[0][0] == "Jun 2026"
    assert funds[0][1] == 260.0
    assert funds[0][2] == 300.0 # YoY net profit growth: (40 - 10)/10 * 100 = 300%
    assert funds[0][3] == "BLOWOUT_EARNINGS"

    # Check corporate_events table has the capex event
    c.execute("SELECT event_type, headline, catalyst_score FROM corporate_events WHERE symbol='MOCKSTOCK'")
    events = c.fetchall()
    assert len(events) == 1
    assert events[0][0] == "UNKNOWN"
    assert "General administrative" in events[0][1]
    assert events[0][2] == 0.50
    
    # Check ep_features
    c.execute("""
        SELECT symbol, ep_score, ep_type, confidence, market_cap_cr,
               has_result, revenue_growth, profit_growth, has_corp_event, event_type, catalyst_score
        FROM ep_features WHERE symbol='MOCKSTOCK'
    """)
    feat = c.fetchone()
    assert feat is not None
    assert feat[0] == "MOCKSTOCK"
    assert feat[1] > 0.0  # ep_score should be populated and > 0
    assert feat[2] == "Growth EP"
    assert feat[3] == "HIGH"
    assert feat[4] == 1000.0  # 10000000000.0 / 10000000 = 1000 Cr (TV India scanner returns INR directly)
    assert feat[5] == 1 # has_result
    assert feat[6] == 160.0 # revenue_growth: (260 - 100)/100 = 160%
    assert feat[7] == 300.0 # profit_growth: (40 - 10)/10 = 300%
    assert feat[8] == 1 # has_corp_event
    assert feat[9] == "BLOWOUT_EARNINGS"
    assert feat[10] == 1.00
    
    # Check ep_watchlist since ep_score will be high
    c.execute("SELECT symbol, ep_type, status FROM ep_watchlist WHERE symbol='MOCKSTOCK'")
    wl = c.fetchone()
    assert wl is not None
    assert wl[0] == "MOCKSTOCK"
    assert wl[1] == "Growth EP"
    assert wl[2] == "ACTIVE"
    
    conn.close()

def test_api_endpoints(client):
    with client.application.app_context():
        from app.extensions import db
        print("SQLALCHEMY ENGINE URL:", db.engine.url)
    # Setup some dummy data in DB
    conn = orig_connect(db_path)
    c = conn.cursor()
    
    c.execute("DELETE FROM ep_features")
    c.execute("DELETE FROM ep_watchlist")
    c.execute("DELETE FROM sugar_babies")
    
    # Insert mock ep_features
    c.execute('''
        INSERT INTO ep_features (
            symbol, exchange, feature_date, perf_3m, perf_6m, range_60d_pct, avg_vol_rank,
            neglect_score, has_result, revenue_growth, profit_growth, has_corp_event,
            event_type, catalyst_score, gap_pct, rel_volume, close_loc, repricing_score,
            ep_score, ep_type, confidence, market_cap_cr, avg_turnover_cr, float_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', (
        "EPSTOCK", "NSE", "2026-06-11", 5.0, 10.0, 15.0, 0.4,
        0.60, 0, 0.0, 0.0, 0,
        "ABNORMAL_VOLUME", 0.60, 4.0, 5.0, 0.80, 0.70,
        0.65, "Volume EP", "MEDIUM", 800.0, 5.0, 0.0
    ))
    
    # Insert mock watchlist
    c.execute('''
        INSERT INTO ep_watchlist (
            symbol, exchange, catalyst_date, ep_type, status, ep_score, entry_price, stop_price
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ''', ("EPSTOCK", "NSE", "2026-06-11", "Volume EP", "ACTIVE", 0.65, 120.0, 110.0))
    
    # Insert mock sugar_babies
    c.execute('''
        INSERT INTO sugar_babies (
            symbol, exchange, added_date, avg_burst_pct, avg_burst_days, episode_count, notes, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ''', ("SUGARSTOCK", "NSE", "2026-06-11", 45.0, 12, 3, "Super breakout stock", 1))
    
    conn.commit()
    conn.close()
    
    # Test GET /api/ep/today
    res = client.get("/api/ep/today?min_score=0.55")
    assert res.status_code == 200
    data = res.get_json()
    assert "listings" in data
    assert len(data["listings"]) == 1
    assert data["listings"][0]["symbol"] == "EPSTOCK"
    assert data["latest_date"] == "2026-06-11"
    
    # Test GET /api/ep/today with filter that matches nothing
    res = client.get("/api/ep/today?ep_type=Growth EP")
    assert res.status_code == 200
    assert len(res.get_json()["listings"]) == 0
    
    conn = orig_connect(db_path)
    c = conn.cursor()
    c.execute("SELECT symbol FROM ep_watchlist")
    print("WATCHLIST ROWS IN TEMP DB:", c.fetchall())
    conn.close()

    # Test GET /api/ep/watchlist
    res = client.get("/api/ep/watchlist")
    assert res.status_code == 200
    data = res.get_json()
    print("WATCHLIST API RESPONSE:", data)
    assert "watchlist" in data
    assert len(data["watchlist"]) == 1
    assert data["watchlist"][0]["symbol"] == "EPSTOCK"
    
    # Test GET /api/ep/sugar-babies
    res = client.get("/api/ep/sugar-babies")
    assert res.status_code == 200
    data = res.get_json()
    assert "sugar_babies" in data
    assert len(data["sugar_babies"]) == 1
    assert data["sugar_babies"][0]["symbol"] == "SUGARSTOCK"
    
    # Test GET /api/ep/<symbol>/detail
    # Since detail route calls fetch_historical_prices, we mock it to prevent external fetch
    with patch("app.services.ep_service.fetch_historical_prices") as mock_fetch:
        mock_fetch.return_value = [{"date": "2026-06-11", "open": 100, "high": 110, "low": 99, "close": 108, "volume": 10000}]
        res = client.get("/api/ep/EPSTOCK/detail")
        assert res.status_code == 200
        data = res.get_json()
        assert data["symbol"] == "EPSTOCK"
        assert "history" in data
        assert len(data["history"]) == 1
        assert "corporate_events" in data
        assert "fundamentals" in data
        
    # Test POST /api/ep/refresh
    with patch("app.api.v1.ep.ep_service.refresh_ep_screener") as mock_refresh:
        mock_refresh.return_value = True
        res = client.post("/api/ep/refresh")
        assert res.status_code == 200
        data = res.get_json()
        assert data["success"] is True
        assert "Background EP refresh started" in data["message"]
        
        # Test GET /api/ep/refresh/status
        res_status = client.get("/api/ep/refresh/status")
        assert res_status.status_code == 200
        assert "running" in res_status.get_json()


def test_fetch_nse_fundamentals_api():
    # Mock requests.get to return Screener.in html
    mock_html = """
    <html><body><section id="quarters"><table>
    <thead><tr><th></th><th>Mar 2026</th></tr></thead>
    <tbody>
    <tr><td>Sales</td><td>128260.0</td></tr>
    <tr><td>Net Profit</td><td>8721.0</td></tr>
    <tr><td>EPS</td><td>6.44</td></tr>
    </tbody></table></section></body></html>
    """
    mock_res = MagicMock()
    mock_res.status_code = 200
    mock_res.text = mock_html
    
    with patch("requests.get", return_value=mock_res):
        res = app.fetch_screener_fundamentals("RELIANCE")
        assert len(res) == 1
        assert res[0]["quarter"] == "Mar 2026"
        assert res[0]["date_key"] == "2026-03-31"
        assert res[0]["revenue"] == 128260.0
        assert res[0]["net_profit"] == 8721.0
        assert res[0]["eps"] == 6.44


def test_fetch_yfinance_fundamentals_fallback():
    import pandas as pd
    # Mock requests.get returning None (or exception) to trigger yfinance fallback
    mock_res_screener = MagicMock()
    mock_res_screener.status_code = 404
    
    # Mock yfinance Ticker data
    mock_df = pd.DataFrame(
        {
            pd.Timestamp("2026-03-31"): {
                "Total Revenue": 1913460000.0,
                "Net Income": 433640000.0,
                "Basic EPS": 5.47
            }
        }
    )
    
    mock_ticker = MagicMock()
    mock_ticker.quarterly_income_stmt = mock_df
    
    with patch("requests.get", return_value=mock_res_screener), \
         patch("yfinance.Ticker", return_value=mock_ticker):
        res = app.fetch_screener_fundamentals("CAPILLARY")
        assert len(res) == 1
        assert res[0]["quarter"] == "Mar 2026"
        assert res[0]["date_key"] == "2026-03-31"
        assert res[0]["revenue"] == 191.35
        assert res[0]["net_profit"] == 43.36
        assert res[0]["eps"] == 5.47


def test_enhanced_classify_announcement_fallback():
    # If NLP is not available, enhanced_classify_announcement should match classify_announcement exactly
    with patch("app.init_nlp_models", return_value=False):
        desc = "Capex expansion of manufacturing plant capacity"
        text = "capex expansion plant"
        res = app.enhanced_classify_announcement(desc, text)
        
        # Standard classify_announcement results
        s_cat, s_cat_name, s_imp, s_imp_name, s_sent, s_sent_name, s_reason = app.classify_announcement(desc, text)
        
        assert res['cat'] == s_cat
        assert res['cat_name'] == s_cat_name
        assert res['imp'] == s_imp
        assert res['imp_name'] == s_imp_name
        assert res['sent'] == s_sent
        assert res['sent_name'] == s_sent_name
        assert res['reason'] == s_reason
        assert res['summary'] == (desc or "")[:120] or None
        assert res['nlp_category'] == s_cat_name.lower()
        assert res['nlp_sentiment_score'] == 1.0  # Positive sentiment translates to 1.0


@patch("app.sentiment_analyzer")
@patch("app.event_classifier")
@patch("app.summarizer")
def test_nlp_classification_mocked(mock_summarizer, mock_event_classifier, mock_sentiment_analyzer):
    # Mock init_nlp_models to return True so it uses our mocked pipelines
    with patch("app.init_nlp_models", return_value=True):
        # Setup mocks
        mock_sentiment_analyzer.return_value = [[
            {'label': 'positive', 'score': 0.90},
            {'label': 'negative', 'score': 0.05},
            {'label': 'neutral', 'score': 0.05}
        ]]
        mock_event_classifier.return_value = {
            'labels': ['order win', 'financial results'],
            'scores': [0.85, 0.15]
        }
        mock_summarizer.return_value = [
            {'summary_text': 'This is a mocked summary of the capex or order win announcement.'}
        ]
        
        desc = "Major new contract won worth 500 Cr from clients"
        text = "This contract win expands the order book significantly. " * 4
        
        res = app.enhanced_classify_announcement(desc, text)
        
        # Assertions
        assert res['nlp_category'] == 'order win'
        assert res['cat'] == 'cat-order-win'
        assert res['cat_name'] == 'Order Win'
        assert res['sent'] == 'sent-positive'
        assert res['sent_name'] == '🟢 Positive'
        assert res['nlp_sentiment_score'] == 0.85  # positive (0.90) - negative (0.05) = 0.85
        assert res['summary'] == 'This is a mocked summary of the capex or order win announcement.'
        # catalyst score: base 0.65 * sentiment_multiplier (1.2) * confidence (0.85) = 0.663
        assert res['catalyst_score'] == 0.663
        assert res['impact_magnitude'] == 0.663


def test_ep_refresh_progress_status_endpoint():
    """Test that ep_service.get_refresh_status() returns progress tracking details."""
    from app.services.ep_service import ep_service
    ep_service.ep_refresh_status.update({
        "running": True,
        "progress_pct": 45,
        "stage": "analyzing_candidates",
        "message": "Analyzing candidate 18 of 40: RELIANCE",
        "processed": 18,
        "total": 40,
        "current_symbol": "RELIANCE",
        "start_time": 1000.0
    })

    status = ep_service.get_refresh_status()
    assert status["running"] is True
    assert status["progress_pct"] == 45
    assert status["processed"] == 18
    assert status["total"] == 40
    assert status["current_symbol"] == "RELIANCE"
    assert status["stage"] == "analyzing_candidates"


def test_ep_themes_sector_and_watchlist_cleanup(client):
    """Verify EP sector attribution across stripped tickers, comma-type filter, 7d delta guard, and stale cleanup."""
    from datetime import datetime, timedelta
    from app.services.ep_service import ep_service

    now_dt = datetime.now().date()
    today_str = now_dt.strftime("%Y-%m-%d")
    stale_feat_str = (now_dt - timedelta(days=45)).strftime("%Y-%m-%d")
    old_wl_str = (now_dt - timedelta(days=20)).strftime("%Y-%m-%d")

    conn = orig_connect(db_path)
    c = conn.cursor()
    c.execute("DELETE FROM ep_features")
    c.execute("DELETE FROM ep_watchlist")
    c.execute("DELETE FROM ipo_listings")
    c.execute("DELETE FROM daily_bars")

    # Seed IpoListing with .NS suffix while EpFeature uses stripped clean ticker
    c.execute(
        "INSERT INTO ipo_listings (ticker, company_name, listing_date, issue_price, listing_open, listing_close, exchange, sector, issue_size_cr, lot_size, gmp_at_listing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ("TESTGROWTH.NS", "Test Growth Ltd", today_str, 100.0, 110.0, 112.0, "NSE", "Capital Goods", 500.0, 10, 0.0),
    )
    c.execute(
        "INSERT INTO daily_bars (symbol, exchange, trade_date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ("TESTGROWTH", "NSE", today_str, 108.0, 115.0, 107.0, 114.5, 500000),
    )
    c.execute(
        """INSERT INTO ep_features (
            symbol, exchange, feature_date, perf_3m, perf_6m, range_60d_pct, avg_vol_rank,
            neglect_score, has_result, revenue_growth, profit_growth, has_corp_event,
            event_type, catalyst_score, gap_pct, rel_volume, close_loc, repricing_score,
            ep_score, ep_type, confidence, market_cap_cr, avg_turnover_cr, float_days, price_change_pct
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        ("TESTGROWTH", "NSE", stale_feat_str, 0.0, 0.0, 10.0, 0.5, 0.5, 0, 0.0, 0.0, 0, "BEAT", 0.5, 1.0, 2.0, 0.5, 0.4, 0.25, "Volume EP", "LOW", 1200.0, 10.0, 0.0, 1.0),
    )
    c.execute(
        """INSERT INTO ep_features (
            symbol, exchange, feature_date, perf_3m, perf_6m, range_60d_pct, avg_vol_rank,
            neglect_score, has_result, revenue_growth, profit_growth, has_corp_event,
            event_type, catalyst_score, gap_pct, rel_volume, close_loc, repricing_score,
            ep_score, ep_type, confidence, market_cap_cr, avg_turnover_cr, float_days, price_change_pct
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        ("TESTGROWTH", "NSE", today_str, -5.0, -10.0, 12.0, 0.4, 0.65, 1, 140.0, 210.0, 0, "BLOWOUT_EARNINGS", 0.90, 6.0, 8.0, 0.92, 0.80, 0.52, "Growth EP", "HIGH", 1200.0, 25.0, 0.0, 9.5),
    )
    # Seed 1 stale un-noted watchlist row & 1 user-noted watchlist row
    c.execute(
        "INSERT INTO ep_watchlist (symbol, exchange, catalyst_date, ep_type, status, ep_score, entry_price, stop_price, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ("STALEAUTO", "NSE", old_wl_str, "Volume EP", "ACTIVE", 0.38, 100.0, 92.0, ""),
    )
    c.execute(
        "INSERT INTO ep_watchlist (symbol, exchange, catalyst_date, ep_type, status, ep_score, entry_price, stop_price, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ("KEPTUSER", "NSE", old_wl_str, "Growth EP", "ACTIVE", 0.52, 200.0, 185.0, "High conviction hold"),
    )
    conn.commit()
    conn.close()

    ep_service._sector_map_cache = {}
    ep_service._sector_map_ts = 0.0

    # Verify default 0.35 threshold, stripped sector match, close_price hydration, and >7d delta suppression
    res_today = client.get("/api/ep/today?ep_type=Growth%20EP,Turnaround%20EP")
    assert res_today.status_code == 200
    today_json = res_today.get_json()
    assert today_json["total"] == 1
    row = today_json["listings"][0]
    assert row["symbol"] == "TESTGROWTH"
    assert row["sector"] == "Capital Goods"
    assert row["close_price"] == 114.5
    assert row["prev_ep_score"] is None

    # Themes resolves real sector rather than "General Markets"
    res_themes = client.get("/api/ep/themes?types=all")
    assert res_themes.status_code == 200
    themes = res_themes.get_json()["themes"]
    assert any(t["theme"] == "Capital Goods" and "TESTGROWTH" in t["symbols"] for t in themes)

    # Cleanup archives stale blank-note auto-adds but preserves user-noted rows
    res_clean = client.post("/api/ep/watchlist/cleanup-stale", json={"max_age_days": 14})
    assert res_clean.status_code == 200
    assert res_clean.get_json()["archived_count"] == 1

    res_wl = client.get("/api/ep/watchlist")
    assert res_wl.status_code == 200
    wl_syms = [w["symbol"] for w in res_wl.get_json()["watchlist"]]
    assert "KEPTUSER" in wl_syms
    assert "STALEAUTO" not in wl_syms




