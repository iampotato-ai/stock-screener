"""
IPO service for managing IPO listings and metrics.
"""
from typing import List, Dict, Any, Optional, Tuple
import os
import sqlite3
import time
import threading
from datetime import datetime
import requests
from app.extensions import db
from app.database import get_db
from app.models import IpoMetricsCache, IpoListing
from app.utils.technical import (
    fetch_historical_prices,
    compute_swing_score,
    classify_technical_pattern,
    classify_momentum_phase,
    _calculate_rsi
)
from app.services.ipo_base_service import ipo_base_service


class IPOService:
    """Service for IPO-related operations."""

    def __init__(self):
        self.refresh_lock = threading.Lock()
        self.last_refresh_time = 0.0

    def _build_volume_alert_clauses(self, volume_alert_param: str) -> Tuple[List[str], List[str]]:
        """
        Build WHERE clause and parameters for volume alert filters.
        Returns a tuple (clauses, params) where clauses is a list of SQL clause strings
        and params is a list of parameter values (empty for this filter).
        """
        if volume_alert_param == 'all' or volume_alert_param == '':
            return [], []
        selected_alerts = volume_alert_param.split(',')
        alert_clauses = []
        for alert in selected_alerts:
            if alert == 'ppv':
                alert_clauses.append("is_blue_bar = 1")
            elif alert == 'vol-surge':
                alert_clauses.append("is_green_bar = 1")
            elif alert == 'dry-vol':
                alert_clauses.append("is_orange_bar = 1")
        if alert_clauses:
            return [f"({ ' OR '.join(alert_clauses) })"], []
        return [], []

    def _parse_days_param(self, days_param: str) -> Optional[int]:
        """
        Parse days parameter into maximum days since listing.
        Returns None if days_param is 'all' or invalid.
        """
        if days_param == 'all':
            return None
        try:
            if days_param == '1m':
                return 30
            elif days_param == '3m':
                return 90
            elif days_param == '6m':
                return 180
            elif days_param == '1y':
                return 365
            elif days_param == '18m':
                return 548
            else:
                return int(days_param)
        except ValueError:
            return None

    @staticmethod
    def _deduplicate_by_exchange(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Deduplicate dual-listed (NSE/BSE) IPO rows by root ticker/company, preferring NSE."""
        seen: Dict[str, Dict[str, Any]] = {}
        for item in rows:
            ticker = item.get("ticker", "") or ""
            root_sym = ticker.split(".")[0].upper()
            comp = (item.get("company_name") or "").strip().upper()
            key = root_sym or comp
            if not key:
                continue
            if key not in seen:
                seen[key] = item
            elif seen[key].get("exchange") != "NSE" and item.get("exchange") == "NSE":
                seen[key] = item
        return list(seen.values())

    @staticmethod
    def _build_live_age_clause() -> str:
        """SQL predicate evaluating days since listing against current local date."""
        return "CAST((julianday(date('now', 'localtime')) - julianday(listing_date)) AS INTEGER) <= ?"

    @staticmethod
    def _fetch_tv_sector_map() -> Dict[str, str]:
        """Fetch NSE ticker -> TradingView sector mapping in a single batch request."""
        if os.environ.get("PYTEST_CURRENT_TEST"):
            return {}
        try:
            resp = requests.post(
                "https://scanner.tradingview.com/india/scan",
                json={
                    "filter": [{"left": "exchange", "operation": "equal", "right": "NSE"}],
                    "options": {"lang": "en"},
                    "columns": ["name", "sector"],
                    "range": [0, 3500],
                },
                headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.tradingview.com/"},
                timeout=6,
            )
            if resp.status_code != 200:
                return {}
            sector_map: Dict[str, str] = {}
            for row in resp.json().get("data", []):
                vals = row.get("d", [])
                if len(vals) >= 2 and vals[0] and vals[1]:
                    sector_map[str(vals[0]).strip().upper()] = str(vals[1]).strip()
            return sector_map
        except Exception:
            return {}

    def get_ipo_listings(self, exchange_param: str = 'all', days_param: str = 'all',
                        phase_param: str = 'all', volume_alert_param: str = 'all',
                        min_volume_param: str = 'all', limit: Optional[int] = None,
                        offset: Optional[int] = None, sort_by: str = 'listing_date',
                        order: str = 'DESC') -> Dict[str, Any]:
        """
        Get IPO listings with filtering, dual-listing deduplication (for exchange='all'),
        live listing-age evaluation, and pagination.

        Returns:
            Dictionary containing listings, total count, and summary
        """
        conn = None
        try:
            conn = get_db()
            where_clauses = []
            params = []

            # Volume alert filters
            volume_alert_clauses, volume_alert_params = self._build_volume_alert_clauses(volume_alert_param)
            where_clauses.extend(volume_alert_clauses)
            params.extend(volume_alert_params)

            # Minimum volume filter
            min_vol = self._parse_volume_param(min_volume_param)
            if min_vol is not None:
                where_clauses.append("volume >= ?")
                params.append(min_vol)

            # Exchange filter
            if exchange_param != 'all':
                if exchange_param == 'NSE':
                    where_clauses.append("exchange = 'NSE'")
                elif exchange_param == 'BSE':
                    where_clauses.append("exchange = 'BSE'")

            # Live Days filter (never drifts on cached days_since_listing)
            max_days = self._parse_days_param(days_param)
            if max_days is not None:
                where_clauses.append(self._build_live_age_clause())
                params.append(max_days)

            # Summary query ignores phase_param so all 4 phase badges stay populated
            summary_where = f" WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
            summary_params = list(params)

            # Phase filter for main listing rows
            if phase_param != 'all':
                where_clauses.append("momentum_phase = ?")
                params.append(phase_param)

            where_str = f" WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
            c = conn.cursor()

            # Compute phase summary cleanly (deduplicated when exchange == 'all')
            c.execute(f"""
                SELECT ticker, company_name, exchange, momentum_phase
                FROM ipo_metrics_cache
                {summary_where}
            """, tuple(summary_params))
            raw_summary_rows = [dict(r) for r in c.fetchall()]
            summary_rows = self._deduplicate_by_exchange(raw_summary_rows) if exchange_param == 'all' else raw_summary_rows

            summary = {"HOT": 0, "STABLE": 0, "FADING": 0, "BROKEN": 0}
            for item in summary_rows:
                ph = item.get("momentum_phase")
                if ph in summary:
                    summary[ph] += 1

            # Sorting
            allowed_sort_cols = [
                'ticker', 'company_name', 'listing_date', 'exchange', 'sector', 'issue_price',
                'listing_gain_pct', 'current_vs_issue_pct', 'current_vs_listing_pct', 'days_since_listing',
                'rvol_ratio', 'above_listing_high', 'drawdown_from_ath', 'swing_score', 'pattern_name',
                'momentum_phase', 'current_price', 'volume', 'change_pct', 'day_low', 'day_high',
                'is_blue_bar', 'is_green_bar', 'is_orange_bar', 'day_range_pct'
            ]
            if sort_by not in allowed_sort_cols:
                sort_by = 'listing_date'

            order_by_expr = sort_by
            if sort_by == 'day_range_pct':
                order_by_expr = "CASE WHEN (day_high - day_low) > 0 THEN ((current_price - day_low) * 100.0 / (day_high - day_low)) ELSE -1.0 END"

            query = f"""
                SELECT ticker, company_name, listing_date, exchange, sector, issue_price,
                       listing_gain_pct, current_vs_issue_pct, current_vs_listing_pct, days_since_listing,
                       rvol_ratio, above_listing_high, drawdown_from_ath, swing_score, pattern_name,
                       momentum_phase, current_price, volume, change_pct, day_low, day_high,
                       is_blue_bar, is_green_bar, is_orange_bar, cached_at
                FROM ipo_metrics_cache
                {where_str}
                ORDER BY {order_by_expr} {order}
            """

            c.execute(query, tuple(params))
            rows = c.fetchall()

            raw_listings = []
            now_dt = datetime.now()
            for r in rows:
                ipo = dict(r)
                try:
                    lst_dt = datetime.strptime(ipo["listing_date"], "%Y-%m-%d")
                    ipo["days_since_listing"] = (now_dt.date() - lst_dt.date()).days
                except Exception:
                    pass
                raw_listings.append(ipo)

            deduped = self._deduplicate_by_exchange(raw_listings) if exchange_param == 'all' else raw_listings
            total_count = len(deduped)

            if offset is not None or limit is not None:
                start = max(0, int(offset or 0))
                end = (start + int(limit)) if limit is not None else None
                listings = deduped[start:end]
            else:
                listings = deduped

            return {
                "listings": listings,
                "total": total_count,
                "summary": summary
            }
        except Exception as e:
            raise e
        # Note: Connection is closed by Flask's teardown_appcontext, do not close here

    def get_ipo_detail(self, ticker: str) -> Dict[str, Any]:
        """
        Get detailed information for a specific IPO ticker.

        Args:
            ticker: Stock ticker symbol

        Returns:
            Dictionary containing IPO detail and history
        """
        try:
            # Clean ticker format (remove NSE: or BO: prefixes if present)
            clean_ticker = ticker.upper()
            if clean_ticker.startswith("NSE:"):
                clean_ticker = clean_ticker[4:]
            elif clean_ticker.startswith("BO:"):
                clean_ticker = clean_ticker[3:]

            # Use the model
            ipo_detail = IpoMetricsCache.query.filter_by(ticker=clean_ticker).first()

            if not ipo_detail:
                # Check if exists in ipo_listings at least
                exists = IpoListing.query.filter_by(ticker=clean_ticker).first()
                if not exists:
                    raise ValueError(f"Ticker {ticker} not found in IPO listings")
                else:
                    raise ValueError(f"Ticker {ticker} is not cached yet")

            # Convert to dictionary
            detail = ipo_detail.to_dict()

            # Get price history
            history = fetch_historical_prices(ticker, range_str="1y")
            detail["history"] = history or []

            return detail
        except Exception as e:
            raise e

    def get_ipo_base_listings(self, stage_param: str = 'all', sector_param: str = 'all',
                              min_rs: Optional[int] = None, exchange_param: str = 'all') -> Dict[str, Any]:
        """
        Get IPO base stage-grouped listings with dual-listing deduplication.
        """
        conn = get_db()
        c = conn.cursor()

        where_clauses = ["ipo_stage IS NOT NULL"]
        params = []

        if stage_param and stage_param.lower() != 'all':
            where_clauses.append("ipo_stage = ?")
            params.append(stage_param)

        if sector_param and sector_param.lower() != 'all':
            where_clauses.append("sector = ?")
            params.append(sector_param)

        if min_rs is not None:
            where_clauses.append("ipo_rs_rating >= ?")
            params.append(min_rs)

        if exchange_param and exchange_param.lower() != 'all':
            where_clauses.append("exchange = ?")
            params.append(exchange_param.upper())

        where_str = " AND ".join(where_clauses)

        # Fetch filtered listings
        c.execute(f"""
            SELECT ticker, company_name, listing_date, exchange, sector, issue_price,
                   listing_gain_pct, current_vs_issue_pct, current_vs_listing_pct,
                   days_since_listing, current_price, change_pct, volume,
                   swing_score, pattern_name, momentum_phase,
                   base_age_weeks, base_depth_pct, pivot_price, price_vs_pivot_pct,
                   ipo_rs_rating, ipo_stage, price_vs_50ma_pct,
                   drawdown_from_ath, day_low, day_high
            FROM ipo_metrics_cache
            WHERE {where_str}
            ORDER BY ipo_rs_rating DESC, base_depth_pct ASC
        """, tuple(params))

        raw_listings = []
        for row in c.fetchall():
            raw_listings.append(dict(row))

        # Deduplicate dual-listed companies (NSE vs BSE) when exchange is 'all'
        if not exchange_param or exchange_param.lower() == 'all':
            listings = self._deduplicate_by_exchange(raw_listings)
        else:
            listings = raw_listings

        # Compute accurate stage counts from unique listings
        stage_counts = {"Forming": 0, "Fresh Breakout": 0, "Climbing": 0, "Played Out": 0}
        for item in listings:
            st = item.get("ipo_stage")
            if st in stage_counts:
                stage_counts[st] += 1

        # Group by stage
        stages = {}
        for stage_name in ['Forming', 'Fresh Breakout', 'Climbing', 'Played Out']:
            stage_listings = [l for l in listings if l.get('ipo_stage') == stage_name]
            stages[stage_name] = {
                "count": stage_counts.get(stage_name, 0),
                "listings": stage_listings,
            }

        return {
            "stages": stages,
            "total": len(listings),
            "stage_counts": stage_counts,
        }

    def get_ipo_rotation_scatter(self) -> Dict[str, Any]:
        """
        Get IPO sector rotation scatter data for the RRG chart with deduplication.
        """
        import statistics
        conn = get_db()
        c = conn.cursor()

        c.execute("""
            SELECT ticker, company_name, exchange, sector, ipo_rs_rating, current_vs_issue_pct, change_pct,
                   price_vs_50ma_pct, ipo_stage
            FROM ipo_metrics_cache
            WHERE sector IS NOT NULL AND sector != '' AND ipo_stage IS NOT NULL
        """)

        raw_rows = [dict(row) for row in c.fetchall()]

        # Deduplicate dual-listed stocks (prefer NSE)
        unique_rows = self._deduplicate_by_exchange(raw_rows)

        sector_data = {}
        for row in unique_rows:
            s = row['sector']
            if s not in sector_data:
                sector_data[s] = {
                    "rs_ratings": [],
                    "returns": [],
                    "changes": [],
                    "stages": [],
                }
            sector_data[s]["rs_ratings"].append(row['ipo_rs_rating'] or 50)
            sector_data[s]["returns"].append(row['current_vs_issue_pct'] or 0)
            sector_data[s]["changes"].append(row['change_pct'] or 0)
            sector_data[s]["stages"].append(row['ipo_stage'])

        scatter_points = []
        for sector, data in sector_data.items():
            if len(data["rs_ratings"]) < 1:
                continue

            median_rs = statistics.median(data["rs_ratings"])
            median_change = statistics.median(data["changes"])

            rs_normalized = median_rs - 50
            momentum = median_change

            if rs_normalized >= 0 and momentum >= 0:
                quadrant = "Powering Up"
            elif rs_normalized < 0 and momentum >= 0:
                quadrant = "Turning Up"
            elif rs_normalized < 0 and momentum < 0:
                quadrant = "Falling Back"
            else:
                quadrant = "Cooling Off"

            stage_breakdown = {}
            for st in data["stages"]:
                stage_breakdown[st] = stage_breakdown.get(st, 0) + 1

            scatter_points.append({
                "sector": sector,
                "rs": round(median_rs, 1),
                "rs_normalized": round(rs_normalized, 1),
                "momentum": round(momentum, 2),
                "quadrant": quadrant,
                "count": len(data["rs_ratings"]),
                "stage_breakdown": stage_breakdown,
            })

        return {
            "scatter_data": scatter_points,
            "total_sectors": len(scatter_points),
        }

    def refresh_ipo_metrics(self) -> bool:
        """
        Refresh IPO metrics cache from listings.


        Returns:
            True if refresh started, False if cooldown active
        """
        with self.refresh_lock:
            current_time = time.time()
            if current_time - self.last_refresh_time < 60:
                return False  # Cooldown active
            self.last_refresh_time = current_time

        # Start background thread to re-seed NSE listings & refresh cache asynchronously
        db_path = self._resolve_db_path()

        def _bg_refresh():
            with self.refresh_lock:
                try:
                    try:
                        from app.api.v1.legacy_routes import seed_ipo_listings
                        seed_ipo_listings(db_path=db_path)
                    except Exception as seed_err:
                        print(f"Non-fatal error seeding IPO listings before refresh: {seed_err}")
                    self._refresh_ipo_metrics_internal(db_path=db_path)
                except Exception as e:
                    print(f"Error in background IPO refresh: {e}")

        t = threading.Thread(target=_bg_refresh)
        t.start()
        return True

    @staticmethod
    def _resolve_db_path() -> str:
        """Resolve configured SQLite database path dynamically."""
        db_path = 'scan_history.db'
        try:
            from flask import current_app
            if current_app:
                db_path = current_app.config.get('DATABASE', 'scan_history.db')
        except Exception:
            pass
        return db_path

    def _refresh_ipo_metrics_internal(self, db_path: Optional[str] = None):
        """Internal method to refresh IPO metrics."""
        conn = None
        try:
            db_path = db_path or self._resolve_db_path()
            conn = sqlite3.connect(db_path)
            c = conn.cursor()
            c.execute("DELETE FROM ipo_metrics_cache WHERE ticker NOT IN (SELECT ticker FROM ipo_listings)")
            conn.commit()
            c.execute("SELECT ticker, company_name, listing_date, issue_price, listing_close, exchange, sector FROM ipo_listings")
            listings = c.fetchall()

            # Enrich missing sectors in ipo_listings using TradingView NSE metadata
            if any(not row[6] for row in listings):
                tv_sector_map = self._fetch_tv_sector_map()
                if tv_sector_map:
                    enriched_listings = []
                    sector_updates = []
                    for row in listings:
                        tkr, cname, ldate, iprice, lclose, exch, sec = row
                        if not sec:
                            root = str(tkr or "").split(".")[0].upper()
                            matched_sec = tv_sector_map.get(root)
                            if matched_sec:
                                sec = matched_sec
                                sector_updates.append((sec, tkr))
                        enriched_listings.append((tkr, cname, ldate, iprice, lclose, exch, sec))
                    if sector_updates:
                        c.executemany("UPDATE ipo_listings SET sector = ? WHERE ticker = ?", sector_updates)
                        conn.commit()
                    listings = enriched_listings

            conn.close()

            from datetime import datetime

            def _update_single(row):
                ticker, company_name, listing_date, issue_price, listing_close, exchange, sector = row
                try:
                    # Fetch history (respect monkeypatched app.fetch_historical_prices in tests)
                    import sys
                    app_mod = sys.modules.get('app')
                    fetch_func = getattr(app_mod, 'fetch_historical_prices', fetch_historical_prices) if app_mod else fetch_historical_prices

                    history = fetch_func(ticker, range_str="2y")
                    if not history:
                        return

                    closes  = [float(h["close"])  for h in history]
                    highs   = [float(h["high"])   for h in history]
                    volumes = [float(h["volume"]) for h in history]
                    lows    = [float(h["low"])    for h in history]

                    if not closes:
                        return

                    current_price = closes[-1]
                    current_vol   = volumes[-1]
                    # lows/highs are always populated when closes is non-empty (same Yahoo response);
                    # the 'else' branch is a safety net for unexpected edge cases only.
                    current_low  = lows[-1]  if lows  else current_price
                    current_high = highs[-1] if highs else current_price
                    avg_vol_20d  = sum(volumes[-20:]) / len(volumes[-20:]) if volumes else 1.0

                    # Listing close
                    lst_close = listing_close if listing_close else closes[0]

                    # Calculations
                    listing_gain_pct        = ((lst_close - issue_price) / issue_price * 100) if issue_price else 0.0
                    current_vs_issue_pct    = ((current_price - issue_price) / issue_price * 100) if issue_price else 0.0
                    current_vs_listing_pct  = ((current_price - lst_close) / lst_close * 100) if lst_close else 0.0

                    # Days since listing
                    try:
                        lst_dt = datetime.strptime(listing_date, "%Y-%m-%d").date()
                        days_since = (datetime.now().date() - lst_dt).days
                    except Exception:
                        days_since = 0

                    rvol_ratio = (current_vol / avg_vol_20d) if avg_vol_20d > 0 else 1.0
                    ath = max(highs) if highs else current_price
                    above_listing_high = 1 if current_price >= max(closes) * 0.98 else 0
                    drawdown_from_ath  = ((current_price - ath) / ath * 100) if ath else 0.0

                    # Calculate volume indicators
                    # 50-period Volume SMA
                    vols = [float(h["volume"]) for h in history if h.get("volume") is not None]
                    if len(vols) >= 50:
                        volume_sma_50 = sum(vols[-50:]) / 50.0
                    elif vols:
                        volume_sma_50 = sum(vols) / len(vols)
                    else:
                        volume_sma_50 = 0.0

                    # Highest down-day volume of the last 10 down-days
                    down_day_vols = []
                    for i in range(1, len(history)):
                        current_close = float(history[i]["close"])
                        prev_close = float(history[i-1]["close"])
                        if current_close < prev_close:
                            down_day_vols.append(float(history[i]["volume"]))

                    if len(down_day_vols) >= 10:
                        max_down_vol_10 = max(down_day_vols[-10:])
                    elif down_day_vols:
                        max_down_vol_10 = max(down_day_vols)
                    else:
                        max_down_vol_10 = 0.0

                    # Determine bar flags
                    is_up_day = closes[-1] > closes[-2] if len(closes) >= 2 else False
                    is_blue = 1 if (is_up_day and max_down_vol_10 > 0 and current_vol > max_down_vol_10) else 0
                    is_green = 1 if (is_up_day and volume_sma_50 > 0 and current_vol > volume_sma_50 and not is_blue) else 0
                    is_orange = 1 if (volume_sma_50 > 0 and current_vol <= volume_sma_50 / 5.0) else 0

                    # Calculate actual indicators for swing score
                    sma10 = sum(closes[-10:]) / len(closes[-10:]) if len(closes) >= 10 else current_price
                    sma21 = sum(closes[-21:]) / len(closes[-21:]) if len(closes) >= 21 else current_price
                    sma50 = sum(closes[-50:]) / len(closes[-50:]) if len(closes) >= 50 else current_price

                    change   = ((closes[-1] - closes[-2]) / closes[-2] * 100) if len(closes) >= 2  else 0.0
                    perf_w   = ((closes[-1] - closes[-5]) / closes[-5] * 100) if len(closes) >= 5  else ((closes[-1] - closes[0]) / closes[0] * 100)
                    perf_1m  = ((closes[-1] - closes[-21]) / closes[-21] * 100) if len(closes) >= 21 else ((closes[-1] - closes[0]) / closes[0] * 100)
                    perf_3m  = ((closes[-1] - closes[-63]) / closes[-63] * 100) if len(closes) >= 63 else ((closes[-1] - closes[0]) / closes[0] * 100)

                    # Bug #3 fix — use module-level _calculate_rsi() instead of a nested function
                    # Bug #7 note — key is 'RSI' (uppercase) to match compute_swing_score() lookup
                    rsi = _calculate_rsi(closes)

                    # Bug #8 note — 'relative_volume' key matches the lookup in compute_swing_score()
                    stock_dict = {
                        "ticker":             ticker,
                        "clean_ticker":       ticker.replace(".NS", "").replace(".BO", ""),
                        "close":              current_price,
                        "SMA10":              sma10,
                        "SMA21":              sma21,
                        "SMA50":              sma50,
                        "price_52_week_high": max(highs) if highs else current_price,
                        "price_52_week_low":  min(lows)  if lows  else current_price,
                        "average_volume":     avg_vol_20d,
                        "relative_volume":    rvol_ratio,   # matches compute_swing_score() key
                        "Recommend.All":      0.5,
                        "sector":             sector,
                        "Perf.W":             perf_w,
                        "Perf.1M":            perf_1m,
                        "Perf.3M":            perf_3m,
                        "change":             change,
                        "RSI":                rsi,           # uppercase — matches compute_swing_score() key
                    }

                    swing_res   = compute_swing_score(stock_dict)
                    swing_score = swing_res.get("swingscore", 0) if isinstance(swing_res, dict) else 0
                    pattern_res = classify_technical_pattern(history)
                    pattern_name = "None"
                    if isinstance(pattern_res, dict):
                        pattern_name = pattern_res.get("pattern", "None")
                    elif isinstance(pattern_res, str):
                        pattern_name = pattern_res

                    phase = classify_momentum_phase(days_since, current_vs_issue_pct, current_vs_listing_pct)

                    # IPO Base detection
                    base_metrics = ipo_base_service.compute_base_metrics_for_stock(
                        history=history,
                        listing_date_str=listing_date,
                        days_since_listing=days_since,
                        all_ipo_returns=None,  # RS computed in second pass
                    )

                    return (
                        ticker, company_name, listing_date, exchange, sector, issue_price,
                        round(listing_gain_pct, 2), round(current_vs_issue_pct, 2), round(current_vs_listing_pct, 2), days_since,
                        round(rvol_ratio, 2), above_listing_high, round(drawdown_from_ath, 2), swing_score, pattern_name,
                        phase, current_price, current_vol, round(change, 2), round(current_low, 2), round(current_high, 2),
                        is_blue, is_green, is_orange,
                        base_metrics.get('base_age_weeks'),
                        base_metrics.get('base_depth_pct'),
                        base_metrics.get('pivot_price'),
                        base_metrics.get('price_vs_pivot_pct'),
                        base_metrics.get('ipo_rs_rating'),
                        base_metrics.get('ipo_stage'),
                        base_metrics.get('price_vs_50ma_pct'),
                    )
                except Exception as e:
                    print(f"Error computing IPO metrics for {ticker}: {e}")
                    return None

            # Run in parallel
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(max_workers=8) as executor:
                completed_results = list(executor.map(_update_single, listings))

            # Filter out None results
            valid_results = [r for r in completed_results if r is not None]

            # Second pass: compute RS percentile ranks across all IPO returns
            if valid_results:
                # Gather all IPO returns (current_vs_issue_pct is index 7 in each tuple)
                all_returns = [r[7] for r in valid_results if r[7] is not None]
                if all_returns:
                    updated_results = []
                    for r in valid_results:
                        r_list = list(r)
                        stock_return = r_list[7] if r_list[7] is not None else 0.0
                        # RS rating is at index 28 (after the 7 new base fields)
                        r_list[28] = ipo_base_service.compute_ipo_rs_rating(stock_return, all_returns)
                        updated_results.append(tuple(r_list))
                    valid_results = updated_results

            if valid_results:
                conn2 = sqlite3.connect(db_path, timeout=30.0)
                conn2.execute("PRAGMA journal_mode=WAL")
                conn2.execute("PRAGMA busy_timeout = 30000")
                c2 = conn2.cursor()
                c2.executemany('''
                    INSERT OR REPLACE INTO ipo_metrics_cache (
                        ticker, company_name, listing_date, exchange, sector, issue_price,
                        listing_gain_pct, current_vs_issue_pct, current_vs_listing_pct, days_since_listing,
                        rvol_ratio, above_listing_high, drawdown_from_ath, swing_score, pattern_name,
                        momentum_phase, current_price, volume, change_pct, day_low, day_high,
                        is_blue_bar, is_green_bar, is_orange_bar,
                        base_age_weeks, base_depth_pct, pivot_price, price_vs_pivot_pct,
                        ipo_rs_rating, ipo_stage, price_vs_50ma_pct,
                        cached_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                              ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                ''', valid_results)
                conn2.commit()
                conn2.close()

            print("IPO metrics cache refreshed successfully.")
        except Exception as e:
            print(f"Error in IPO metrics refresh: {e}")
            raise e
        finally:
            if conn:
                conn.close()

    @staticmethod
    def _parse_volume_param(val_str):
        """Parse a volume string like '100k', '1m', '500' into a float.
        Returns None if the string is empty, 'all', or unparseable."""
        if not val_str or val_str.lower() == 'all':
            return None
        try:
            s = val_str.lower().strip()
            multiplier = 1
            if s.endswith('k'):
                multiplier = 1_000
                s = s[:-1]
            elif s.endswith('m'):
                multiplier = 1_000_000
                s = s[:-1]
            return float(s) * multiplier
        except ValueError:
            return None


# Singleton instance
ipo_service = IPOService()