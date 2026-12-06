"""
IPO Base detection service — BananaPatterns-style base screening.

Identifies newly listed stocks building their first proper base and classifies
them into lifecycle stages: Forming → Fresh Breakout → Climbing → Played Out.
"""
from typing import List, Dict, Any, Optional, Tuple
from datetime import datetime, timedelta
import statistics


class IPOBaseService:
    """Service for IPO base detection and stage classification."""

    # ── Base detection parameters (BananaPatterns-aligned) ─────────────────
    MAX_LISTING_AGE_DAYS = 365       # ≤ 50 weeks
    MIN_BASE_AGE_DAYS = 5            # min trading days in consolidation
    MAX_BASE_DEPTH_PCT = 35.0        # base ideal max depth 35%
    BREAKOUT_LOOKBACK_SESSIONS = 5   # "fresh breakout" window
    PIVOT_PROXIMITY_LOW = -20.0      # within -20% of pivot → forming
    PIVOT_PROXIMITY_HIGH = 0.0       # at or below pivot → forming

    def detect_base(self, history: List[Dict], listing_date_str: str) -> Dict[str, Any]:
        """
        Detect if a stock has built or is building a constructive base.

        Scans daily price history to identify:
        - Active consolidation base (price resting below pivot)
        - Broken-out base (stock broke out and is now in Climbing/Fresh Breakout phase)
        - Computes pivot, now vs pivot %, base depth %, and base age.

        Args:
            history: List of daily bars [{"date", "open", "high", "low", "close", "volume"}]
            listing_date_str: Listing date as YYYY-MM-DD string

        Returns:
            Dictionary with base metrics and breakout status.
        """
        if not history or len(history) < 1:
            return {"has_base": False, "reason": "insufficient_history"}

        closes = [float(h["close"]) for h in history]
        highs = [float(h["high"]) for h in history]
        lows = [float(h["low"]) for h in history]
        volumes = [float(h.get("volume", 0)) for h in history]
        n = len(closes)
        current_price = closes[-1]

        # 50-day MA (or available history average for recent listings)
        if n >= 50:
            sma50 = sum(closes[-50:]) / 50.0
        else:
            sma50 = sum(closes) / n

        price_vs_50ma_pct = ((current_price - sma50) / sma50 * 100) if sma50 > 0 else 0.0

        # Step 1: Find candidate pivot highs (local peaks) in the price history
        w = 3
        peaks = []
        if n >= 7:
            for i in range(w, n - 2):
                window_highs = highs[max(0, i - w):min(n, i + w + 1)]
                if highs[i] == max(window_highs) and highs[i] >= closes[0]:
                    peaks.append((i, highs[i]))

        # Also consider the all-time high or highest high before the last 3 days
        prior_highs = highs[:-3] if n > 5 else highs
        max_prior = max(prior_highs)
        ath_idx = highs.index(max_prior)
        if (ath_idx, max_prior) not in peaks:
            peaks.append((ath_idx, max_prior))

        # Sort peaks by index ascending
        peaks.sort(key=lambda x: x[0])

        # Filter peaks to those that are significant (at least 80% of ATH)
        ath = max(highs)
        peaks = [p for p in peaks if p[1] >= ath * 0.75]

        # Step 2: Evaluate candidate bases (from highest/most significant peak)
        best_base = None

        # Try largest peaks first to find the primary base
        for peak_idx, peak_price in sorted(peaks, key=lambda x: (x[1], x[0]), reverse=True):
            if peak_price <= 0:
                continue

            # Check if price broke out after this peak
            breakout_idx = None
            for j in range(peak_idx + 1, n):
                if closes[j] > peak_price:
                    breakout_idx = j
                    break

            if breakout_idx is None:
                # Active base (still forming after this peak)
                base_bars = history[peak_idx:]
                base_age_days = len(base_bars)
                if base_age_days < self.MIN_BASE_AGE_DAYS:
                    continue

                base_lows = [float(h["low"]) for h in base_bars]
                base_low = min(base_lows)
                base_depth_pct = ((peak_price - base_low) / peak_price * 100)
                price_vs_pivot_pct = ((current_price - peak_price) / peak_price * 100)
                base_age_weeks = max(1, base_age_days // 5)

                best_base = {
                    "has_base": True,
                    "is_broken_out": False,
                    "pivot_price": round(peak_price, 2),
                    "price_vs_pivot_pct": round(price_vs_pivot_pct, 2),
                    "base_depth_pct": round(base_depth_pct, 2),
                    "base_age_weeks": base_age_weeks,
                    "base_age_days": base_age_days,
                    "tightening_ratio": 1.0,
                    "price_vs_50ma_pct": round(price_vs_50ma_pct, 2),
                    "sma50": round(sma50, 2),
                    "breakout_sessions_ago": None,
                }
                break
            else:
                # Broke out after consolidation between peak_idx and breakout_idx
                consolidation_bars = history[peak_idx:breakout_idx]
                base_age_days = len(consolidation_bars)
                if base_age_days < self.MIN_BASE_AGE_DAYS:
                    # Too brief a pullback, check earlier peak
                    continue

                base_lows = [float(h["low"]) for h in consolidation_bars]
                base_low = min(base_lows) if base_lows else peak_price
                base_depth_pct = ((peak_price - base_low) / peak_price * 100)
                price_vs_pivot_pct = ((current_price - peak_price) / peak_price * 100)
                base_age_weeks = max(1, base_age_days // 5)
                breakout_sessions_ago = n - 1 - breakout_idx

                best_base = {
                    "has_base": True,
                    "is_broken_out": True,
                    "pivot_price": round(peak_price, 2),
                    "price_vs_pivot_pct": round(price_vs_pivot_pct, 2),
                    "base_depth_pct": round(base_depth_pct, 2),
                    "base_age_weeks": base_age_weeks,
                    "base_age_days": base_age_days,
                    "tightening_ratio": 1.0,
                    "price_vs_50ma_pct": round(price_vs_50ma_pct, 2),
                    "sma50": round(sma50, 2),
                    "breakout_sessions_ago": breakout_sessions_ago,
                }
                break

        # Fallback: use listing range high if no multi-week peak was found
        if not best_base:
            listing_high = max(highs[:min(10, n)])
            base_lows = lows[:min(20, n)]
            base_low = min(base_lows) if base_lows else listing_high
            base_depth_pct = ((listing_high - base_low) / listing_high * 100) if listing_high > 0 else 0.0
            price_vs_pivot_pct = ((current_price - listing_high) / listing_high * 100) if listing_high > 0 else 0.0

            best_base = {
                "has_base": True,
                "is_broken_out": current_price > listing_high,
                "pivot_price": round(listing_high, 2),
                "price_vs_pivot_pct": round(price_vs_pivot_pct, 2),
                "base_depth_pct": round(base_depth_pct, 2),
                "base_age_weeks": max(1, n // 5),
                "base_age_days": n,
                "tightening_ratio": 1.0,
                "price_vs_50ma_pct": round(price_vs_50ma_pct, 2),
                "sma50": round(sma50, 2),
                "breakout_sessions_ago": 0 if current_price > listing_high else None,
            }

        return best_base

    def compute_ipo_rs_rating(self, stock_return: float, all_returns: List[float]) -> int:
        """
        Compute RS rating as percentile rank (0–99) of the stock's return
        relative to all IPO returns.
        """
        if not all_returns:
            return 50

        sorted_returns = sorted(all_returns)
        n = len(sorted_returns)
        below = sum(1 for r in sorted_returns if r < stock_return)
        pct = int((below / n) * 99)
        return max(0, min(99, pct))

    def classify_ipo_stage(
        self,
        base_info: Dict[str, Any],
        history: List[Dict],
        days_since_listing: int,
    ) -> str:
        """
        Classify IPO into one of four lifecycle stages:

        - Forming: Valid base, price within -20% to 0% of pivot (still consolidating)
        - Fresh Breakout: Broke above pivot in the last 5 sessions
        - Climbing: Above pivot and still trending up
        - Played Out: Was above pivot but now trending down (below 50-MA or deep loss)
        """
        if days_since_listing > self.MAX_LISTING_AGE_DAYS:
            return "Played Out"

        if not base_info.get("has_base"):
            price_vs_50ma = base_info.get("price_vs_50ma_pct", 0)
            return "Climbing" if price_vs_50ma >= 0 else "Played Out"

        is_broken_out = base_info.get("is_broken_out", False)
        breakout_ago = base_info.get("breakout_sessions_ago")
        price_vs_pivot = base_info.get("price_vs_pivot_pct", 0.0)
        price_vs_50ma = base_info.get("price_vs_50ma_pct", 0.0)
        base_depth = base_info.get("base_depth_pct", 0.0)
        pivot_price = base_info.get("pivot_price", 0.0)

        # Infer recent breakout from history if breakout_ago is not provided
        if breakout_ago is None and history and len(history) >= 2:
            closes = [float(h["close"]) for h in history]
            lookback = min(self.BREAKOUT_LOOKBACK_SESSIONS, len(closes))
            recent_closes = closes[-lookback:]
            was_below = any(c <= pivot_price for c in recent_closes[:-1]) if len(recent_closes) > 1 else False
            now_above = closes[-1] > pivot_price
            if was_below and now_above:
                breakout_ago = 1

        # 1. Broken out cases
        if is_broken_out or price_vs_pivot > 0 or (breakout_ago is not None and breakout_ago <= self.BREAKOUT_LOOKBACK_SESSIONS):
            if price_vs_50ma < -3.0:
                # Broke below 50-day line
                return "Played Out"

            if breakout_ago is not None and breakout_ago <= self.BREAKOUT_LOOKBACK_SESSIONS:
                return "Fresh Breakout"

            return "Climbing"

        # 2. Not broken out (consolidating below pivot)
        if price_vs_pivot >= self.PIVOT_PROXIMITY_LOW and base_depth <= self.MAX_BASE_DEPTH_PCT and price_vs_50ma >= -5.0:
            return "Forming"

        # 3. Below -20% or deep breakdown
        return "Played Out"


    def compute_base_metrics_for_stock(
        self,
        history: List[Dict],
        listing_date_str: str,
        days_since_listing: int,
        all_ipo_returns: Optional[List[float]] = None,
    ) -> Dict[str, Any]:
        """
        Compute all IPO base metrics for a single stock.
        """
        base_info = self.detect_base(history, listing_date_str)

        # Compute RS return
        closes = [float(h["close"]) for h in history] if history else []
        stock_return = 0.0
        if len(closes) >= 21:
            stock_return = ((closes[-1] - closes[-21]) / closes[-21] * 100)
        elif len(closes) >= 2:
            stock_return = ((closes[-1] - closes[0]) / closes[0] * 100)

        rs_rating = 50
        if all_ipo_returns:
            rs_rating = self.compute_ipo_rs_rating(stock_return, all_ipo_returns)

        stage = self.classify_ipo_stage(base_info, history, days_since_listing)

        return {
            "base_age_weeks": base_info.get("base_age_weeks"),
            "base_depth_pct": base_info.get("base_depth_pct"),
            "pivot_price": base_info.get("pivot_price"),
            "price_vs_pivot_pct": base_info.get("price_vs_pivot_pct"),
            "ipo_rs_rating": rs_rating,
            "ipo_stage": stage,
            "price_vs_50ma_pct": base_info.get("price_vs_50ma_pct"),
        }



# Singleton instance
ipo_base_service = IPOBaseService()
