"""
Institutional Delivery Analysis Service.
Leverages official NSE Bhavcopy delivery metrics (DELIV_QTY, DELIV_PER) via the
NSE Model Context Protocol to detect true institutional accumulation, stealth
buying in bases, and high-delivery breakout confirmations.
"""
import logging
import time
from datetime import date
from typing import Dict, Any, List, Optional

from app.services.mcp.client import mcp_client, NseMcpClient
from app.services.mcp.models import BhavcopyRecord, InstitutionalSignal

logger = logging.getLogger(__name__)


class DeliveryService:
    """Analyzes delivery volume patterns to uncover institutional sponsorship."""

    def __init__(self, client: Optional[NseMcpClient] = None):
        self.client = client or mcp_client

    def calculate_metrics(self, history: List[BhavcopyRecord]) -> Dict[str, Any]:
        """
        Compute delivery statistics from historical session records.

        Args:
            history: Ordered list of BhavcopyRecords (oldest to newest).

        Returns:
            Dictionary containing delivery averages, ratios, and accumulation scores.
        """
        if not history:
            return {
                "delivery_pct": 0.0,
                "delivery_20d_avg": 0.0,
                "delivery_expansion": 1.0,
                "volume_expansion": 1.0,
                "accumulation_score": 0.0,
                "signal": None
            }

        latest = history[-1]
        current_deliv_pct = latest.delivery_pct or 0.0
        current_vol = latest.volume or 0

        # Calculate 20-day averages (excluding today if possible, or over available history)
        baseline = history[:-1] if len(history) > 1 else history
        deliv_pcts = [b.delivery_pct for b in baseline if b.delivery_pct is not None and b.delivery_pct > 0]
        vols = [b.volume for b in baseline if b.volume is not None and b.volume > 0]

        avg_deliv_pct = sum(deliv_pcts) / len(deliv_pcts) if deliv_pcts else current_deliv_pct
        avg_vol = sum(vols) / len(vols) if vols else current_vol

        vol_expansion = round(current_vol / avg_vol, 2) if avg_vol > 0 else 1.0
        deliv_expansion = round(current_deliv_pct / avg_deliv_pct, 2) if avg_deliv_pct > 0 else 1.0

        # Institutional Accumulation Score (0 to 100)
        # Combines high delivery % (40%), volume expansion (40%), and delivery delta (20%)
        deliv_component = min(100.0, (current_deliv_pct / 70.0) * 100.0) * 0.4
        vol_component = min(100.0, (vol_expansion / 3.0) * 100.0) * 0.4
        expansion_component = min(100.0, (deliv_expansion / 1.5) * 100.0) * 0.2
        score = round(deliv_component + vol_component + expansion_component, 1)

        signal = self._classify_signal(history, latest, vol_expansion, current_deliv_pct, avg_deliv_pct, score)

        return {
            "symbol": latest.symbol,
            "trade_date": latest.trade_date,
            "price": latest.close,
            "volume": current_vol,
            "delivery_qty": latest.delivery_qty,
            "delivery_pct": round(current_deliv_pct, 2),
            "delivery_20d_avg": round(avg_deliv_pct, 2),
            "delivery_expansion": deliv_expansion,
            "volume_expansion": vol_expansion,
            "accumulation_score": score,
            "signal": signal.to_dict() if signal else None
        }

    def _classify_signal(
        self,
        history: List[BhavcopyRecord],
        latest: BhavcopyRecord,
        vol_expansion: float,
        deliv_pct: float,
        avg_deliv_pct: float,
        score: float
    ) -> Optional[InstitutionalSignal]:
        """Classify specific institutional accumulation setups."""
        # 1. Institutional Delivery Breakout: High Volume (>2x) + High Delivery (>55%) + Up Day
        is_up_day = latest.close > (latest.prev_close or latest.open)
        if vol_expansion >= 2.0 and deliv_pct >= 55.0 and is_up_day:
            return InstitutionalSignal(
                symbol=latest.symbol,
                trade_date=latest.trade_date,
                price=latest.close,
                volume=latest.volume,
                rel_volume_20=vol_expansion,
                delivery_pct=deliv_pct,
                delivery_20d_avg=avg_deliv_pct,
                signal_type="DELIVERY_BREAKOUT",
                score=score,
                description=f"Massive institutional accumulation: {vol_expansion}x volume surge with {deliv_pct:.1f}% delivery"
            )

        # 2. Stealth Accumulation: High sustained delivery (>60%) in tight range
        if len(history) >= 3:
            recent_delivs = [b.delivery_pct for b in history[-3:] if b.delivery_pct]
            if len(recent_delivs) >= 3 and all(d >= 58.0 for d in recent_delivs):
                highs = [b.high for b in history[-5:]]
                lows = [b.low for b in history[-5:]]
                range_pct = (max(highs) - min(lows)) / min(lows) * 100.0 if min(lows) > 0 else 100.0
                if range_pct <= 10.0:
                    return InstitutionalSignal(
                        symbol=latest.symbol,
                        trade_date=latest.trade_date,
                        price=latest.close,
                        volume=latest.volume,
                        rel_volume_20=vol_expansion,
                        delivery_pct=deliv_pct,
                        delivery_20d_avg=avg_deliv_pct,
                        signal_type="STEALTH_ACCUMULATION",
                        score=score,
                        description=f"Quiet institutional base absorption: 3 consecutive sessions with >58% delivery in tight range ({range_pct:.1f}%)"
                    )

        # 3. Episodic Delivery Surge: Strong gain (>3%) on heavy delivery
        if latest.prev_close and latest.prev_close > 0:
            price_change_pct = (latest.close - latest.prev_close) / latest.prev_close * 100.0
            if price_change_pct >= 3.0 and deliv_pct >= 50.0 and vol_expansion >= 1.5:
                return InstitutionalSignal(
                    symbol=latest.symbol,
                    trade_date=latest.trade_date,
                    price=latest.close,
                    volume=latest.volume,
                    rel_volume_20=vol_expansion,
                    delivery_pct=deliv_pct,
                    delivery_20d_avg=avg_deliv_pct,
                    signal_type="EPISODIC_SURGE",
                    score=score,
                    description=f"Catalyst-backed institutional impulse: +{price_change_pct:.1f}% surge on {deliv_pct:.1f}% delivery"
                )

        return None

    def analyze_symbol(self, symbol: str) -> Dict[str, Any]:
        """Fetch delivery history and analyze institutional sponsorship for a given symbol."""
        history = self.client.get_delivery_history(symbol, limit=20)
        return self.calculate_metrics(history)

    def analyze_symbols_batch(self, symbols: List[str]) -> Dict[str, Dict[str, Any]]:
        """
        Batch analyze multiple symbols efficiently with a single database query.
        Returns a dict mapping symbol -> metrics dict.
        """
        results: Dict[str, Dict[str, Any]] = {}
        cleaned_map = {}
        for s in symbols:
            clean = s.upper().replace(".NS", "").replace(".BO", "")
            if clean.startswith("NSE:"):
                clean = clean[4:]
            elif clean.startswith("BO:"):
                clean = clean[3:]
            cleaned_map[s] = clean

        needed = []
        now = time.time()
        for original, clean in cleaned_map.items():
            if clean in self.client._delivery_cache:
                ts, cached_records = self.client._delivery_cache[clean]
                if now - ts < 300.0:
                    results[original] = self.calculate_metrics(cached_records)
                    continue
            needed.append(clean)

        if needed:
            try:
                from app.models import DailyBar
                from app.extensions import db
                search_syms = set(needed) | {f"{n}.NS" for n in needed}
                bars = db.session.query(DailyBar).filter(
                    DailyBar.symbol.in_(search_syms)
                ).order_by(DailyBar.symbol, DailyBar.trade_date.asc()).all()

                bars_by_sym: Dict[str, List[BhavcopyRecord]] = {n: [] for n in needed}
                for b in bars:
                    base = b.symbol.replace(".NS", "").replace(".BO", "")
                    if base in bars_by_sym:
                        bars_by_sym[base].append(BhavcopyRecord(
                            symbol=base,
                            trade_date=b.trade_date,
                            open=float(b.open or 0.0),
                            high=float(b.high or 0.0),
                            low=float(b.low or 0.0),
                            close=float(b.close or 0.0),
                            volume=int(b.volume or 0),
                            delivery_qty=int(b.delivery_qty or 0),
                            delivery_pct=float(b.delivery_pct or 0.0),
                            turnover=float(b.turnover or 0.0)
                        ))

                for clean, recs in bars_by_sym.items():
                    recs_20 = recs[-20:]
                    if recs_20:
                        self.client._delivery_cache[clean] = (now, recs_20)
                    for original, c in cleaned_map.items():
                        if c == clean:
                            results[original] = self.calculate_metrics(recs_20)
            except Exception as e:
                logger.debug(f"Batch delivery query error: {e}")

        for s in symbols:
            if s not in results:
                results[s] = {
                    "symbol": cleaned_map.get(s, s),
                    "delivery_pct": 0.0,
                    "delivery_20d_avg": 0.0,
                    "delivery_expansion": 1.0,
                    "volume_expansion": 1.0,
                    "accumulation_score": 0.0,
                    "signal": None
                }
        return results

    def screen_institutional_candidates(self, symbols: List[str], min_score: float = 60.0) -> List[Dict[str, Any]]:
        """Screen a list of symbols and return those showing strong institutional delivery characteristics."""
        candidates = []
        batch_metrics = self.analyze_symbols_batch(symbols)
        for sym, metrics in batch_metrics.items():
            if metrics.get("accumulation_score", 0.0) >= min_score or metrics.get("signal"):
                candidates.append(metrics)

        # Sort by accumulation score descending
        candidates.sort(key=lambda x: x.get("accumulation_score", 0.0), reverse=True)
        return candidates


# Singleton delivery service instance
delivery_service = DeliveryService()
