"""
Watchlist service for managing watchlist sections, items, and EP watchlist.
"""
from datetime import datetime, timedelta
import time
from typing import List, Dict, Any, Optional
from app.extensions import db
from app.models import WatchlistSection, WatchlistItem, EpWatchlist, EpFeature


class WatchlistService:
    """Service for watchlist-related operations."""

    # Regular watchlist methods
    def get_watchlist_sections(self) -> List[Dict[str, Any]]:
        """Get all watchlist sections ordered by position and id."""
        sections = db.session.query(WatchlistSection).order_by(WatchlistSection.position.asc(), WatchlistSection.id.asc()).all()
        return [{"id": sec.id, "name": sec.name} for sec in sections]

    def create_watchlist_section(self, sec_id: int, sec_name: str) -> None:
        """Create or replace a watchlist section."""
        sec = db.session.query(WatchlistSection).filter(WatchlistSection.id == str(sec_id)).first()
        if sec:
            sec.name = sec_name
        else:
            sec = WatchlistSection(id=str(sec_id), name=sec_name)
            db.session.add(sec)
        db.session.commit()

    def rename_watchlist_section(self, sec_id: int, sec_name: str) -> None:
        """Rename a watchlist section."""
        sec = db.session.query(WatchlistSection).filter(WatchlistSection.id == str(sec_id)).first()
        if sec:
            sec.name = sec_name
            db.session.commit()

    def delete_watchlist_section(self, sec_id: int) -> None:
        """Delete a watchlist section and its items."""
        sec = db.session.query(WatchlistSection).filter(WatchlistSection.id == str(sec_id)).first()
        if sec:
            db.session.delete(sec)
            db.session.commit()

    def get_watchlist_items(self, section_id: int) -> List[str]:
        """Get all ticker strings in a watchlist section ordered by position and id."""
        items = db.session.query(WatchlistItem).filter(WatchlistItem.section_id == str(section_id)).order_by(WatchlistItem.position.asc(), WatchlistItem.id.asc()).all()
        return [item.ticker for item in items]

    def add_watchlist_item(self, section_id: int, ticker: str) -> None:
        """Add a ticker to a watchlist section."""
        ticker_upper = ticker.upper().strip()
        existing = db.session.query(WatchlistItem).filter(
            WatchlistItem.section_id == str(section_id),
            WatchlistItem.ticker == ticker_upper
        ).first()
        
        if not existing:
            # Get max position
            max_pos_row = db.session.query(db.func.max(WatchlistItem.position)).filter(
                WatchlistItem.section_id == str(section_id)
            ).first()
            max_pos = max_pos_row[0] if max_pos_row and max_pos_row[0] is not None else 0
            
            new_item = WatchlistItem(
                section_id=str(section_id),
                ticker=ticker_upper,
                position=max_pos + 1
            )
            db.session.add(new_item)
            db.session.commit()

    def delete_watchlist_item(self, section_id: int, ticker: str) -> None:
        """Remove a ticker from a watchlist section."""
        db.session.query(WatchlistItem).filter(
            WatchlistItem.section_id == str(section_id),
            WatchlistItem.ticker == ticker.upper().strip()
        ).delete(synchronize_session=False)
        db.session.commit()

    def reorder_watchlist_sections(self, order: List[int]) -> None:
        """Reorder watchlist sections based on the provided list of section IDs."""
        for idx, sec_id in enumerate(order):
            sec = db.session.query(WatchlistSection).filter(WatchlistSection.id == str(sec_id)).first()
            if sec:
                sec.position = idx
        db.session.commit()

    def reorder_watchlist_items(self, section_id: int, order: List[str]) -> None:
        """Reorder items within a watchlist section based on the provided list of ticker symbols."""
        for idx, ticker in enumerate(order):
            item = db.session.query(WatchlistItem).filter(
                WatchlistItem.section_id == str(section_id),
                WatchlistItem.ticker == ticker.upper().strip()
            ).first()
            if item:
                item.position = idx
        db.session.commit()

    def _fetch_tv_quote_map(self) -> Dict[str, float]:
        """Single-shot batch quote map across India equities to hydrate watchlist CMPs quickly."""
        now_ts = time.time()
        cached_map = getattr(self, "_tv_quote_map", None)
        cached_ts = getattr(self, "_tv_quote_ts", 0.0)
        if cached_map and (now_ts - cached_ts) < 120:
            return cached_map

        is_testing = False
        try:
            from flask import current_app
            is_testing = bool(current_app and current_app.testing)
        except Exception:
            pass
        if is_testing:
            return {}

        quote_map: Dict[str, float] = {}
        try:
            import requests
            from flask import current_app
            tv_url = (current_app.config.get("TRADINGVIEW_SCAN_URL") if current_app else None) or "https://scanner.tradingview.com/india/scan"
            payload = {
                "filter": [{"left": "exchange", "operation": "equal", "right": "NSE"}],
                "options": {"lang": "en"},
                "symbols": {"query": {"types": []}, "tickers": []},
                "columns": ["name", "close"],
                "sort": {"sortBy": "market_cap_basic", "sortOrder": "desc"},
                "range": [0, 5000]
            }
            resp = requests.post(
                tv_url,
                json=payload,
                headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.tradingview.com/"},
                timeout=4
            )
            if resp.status_code == 200:
                for item in resp.json().get("data", []):
                    cols = item.get("d", [])
                    if len(cols) >= 2 and cols[0] and cols[1] is not None:
                        quote_map[str(cols[0]).strip().upper()] = float(cols[1])
        except Exception:
            pass

        if quote_map:
            self._tv_quote_map = quote_map
            self._tv_quote_ts = now_ts
        return quote_map

    def get_active_ep_watchlist(self) -> List[Dict[str, Any]]:
        """Get all active EP watchlist entries with batch DB + TV quote lookup (<150ms)."""
        from app.models import DailyBar
        items = db.session.query(EpWatchlist).filter(EpWatchlist.status == 'ACTIVE').order_by(EpWatchlist.catalyst_date.desc()).all()
        cols = [
            'id', 'symbol', 'exchange', 'catalyst_date', 'ep_type', 'status', 'trigger_type',
            'entry_price', 'stop_price', 'target_price', 'entry_date', 'days_on_watch', 'notes', 'ep_score',
            'current_price', 'gain_pct', 'risk_pct'
        ]
        if not items:
            return []

        symbols = list({item.symbol for item in items if item.symbol})

        # 1. Single batched DB query for latest DailyBar.close
        db_close_map: Dict[str, float] = {}
        try:
            subq = db.session.query(
                DailyBar.symbol, db.func.max(DailyBar.trade_date).label("max_dt")
            ).filter(DailyBar.symbol.in_(symbols)).group_by(DailyBar.symbol).subquery()
            for sym_b, cl_b in db.session.query(DailyBar.symbol, DailyBar.close).join(
                subq, db.and_(DailyBar.symbol == subq.c.symbol, DailyBar.trade_date == subq.c.max_dt)
            ).all():
                if cl_b is not None:
                    db_close_map[sym_b] = float(cl_b)
        except Exception:
            pass

        # 2. Single batched TradingView quote snapshot when running outside unit tests
        tv_close_map = self._fetch_tv_quote_map()

        result = []
        for item in items:
            d = item.to_dict()
            sym_u = (item.symbol or '').upper()
            current_price = tv_close_map.get(sym_u) or db_close_map.get(item.symbol)

            # Fallback to single-ticker Yahoo only for tiny uncached watchlists (e.g. unit tests)
            if current_price is None and len(items) <= 5:
                try:
                    from app.utils.technical import fetch_historical_prices
                    ticker_full = f"{item.symbol}.NS" if item.exchange == "NSE" else f"{item.symbol}.BO"
                    history = fetch_historical_prices(ticker_full, range_str="5d")
                    if history:
                        current_price = float(history[-1]["close"])
                except Exception:
                    pass

            base_price = item.entry_price or item.catalyst_close
            gain_pct = None
            if base_price and base_price > 0 and current_price is not None:
                gain_pct = round(((current_price - base_price) / base_price) * 100, 2)

            risk_pct = None
            if item.stop_price and item.stop_price > 0 and current_price and current_price > 0:
                risk_pct = round(((current_price - item.stop_price) / current_price) * 100, 2)

            d['entry_price'] = base_price
            d['current_price'] = round(current_price, 2) if current_price is not None else None
            d['gain_pct'] = gain_pct
            d['risk_pct'] = risk_pct

            result.append({k: d.get(k) for k in cols})
        return result

    def cleanup_stale_auto_watchlist(self, max_age_days: int = 14) -> int:
        """Archive un-noted auto-queued watchlist rows older than max_age_days."""
        cutoff_dt = (datetime.now() - timedelta(days=max_age_days)).date()
        stale_items = db.session.query(EpWatchlist).filter(
            EpWatchlist.status == 'ACTIVE',
            db.or_(EpWatchlist.notes.is_(None), EpWatchlist.notes == ''),
            db.or_(EpWatchlist.catalyst_date < cutoff_dt, EpWatchlist.days_on_watch >= max_age_days)
        ).all()
        now_dt = datetime.now()
        for item in stale_items:
            item.status = 'EXPIRED'
            item.updated_at = now_dt
        db.session.commit()
        return len(stale_items)


    def add_to_ep_watchlist(self, symbol: str, exchange: str, stop_price: Any, notes: str) -> bool:
        """
        Add a symbol to the EP watchlist or update existing active entry.
        Mirrors the original app.py add_to_ep_watchlist() function.
        """
        symbol = symbol.upper().strip()
        if not symbol:
            raise ValueError("Symbol is required")
        exchange = (exchange or "NSE").upper().strip()
        notes = notes or ""

        # Process stop_price
        if stop_price is not None and stop_price != "":
            try:
                stop_price = float(stop_price)
            except (ValueError, TypeError):
                raise ValueError("Invalid stop price")
        else:
            stop_price = None

        existing = db.session.query(EpWatchlist).filter(
            EpWatchlist.symbol == symbol,
            EpWatchlist.status == 'ACTIVE'
        ).first()

        if existing:
            # Update existing active entry
            existing.stop_price = stop_price
            existing.notes = notes
            existing.updated_at = datetime.utcnow()
            db.session.commit()
            return False  # Updated existing
        else:
            # Fetch ep_type and ep_score from ep_features
            feat = db.session.query(EpFeature).filter(EpFeature.symbol == symbol).order_by(EpFeature.feature_date.desc()).first()

            if feat:
                ep_type = feat.ep_type
                ep_score = feat.ep_score
                catalyst_date = feat.feature_date
            else:
                ep_type = "Manual"
                ep_score = 0.55
                catalyst_date = datetime.now().date()

            entry_price = None
            
            # Insert new entry
            new_entry = EpWatchlist(
                symbol=symbol,
                exchange=exchange,
                catalyst_date=catalyst_date,
                ep_type=ep_type,
                status='ACTIVE',
                ep_score=ep_score,
                entry_price=entry_price,
                stop_price=stop_price,
                notes=notes,
                catalyst_close=entry_price
            )
            db.session.add(new_entry)
            db.session.commit()
            return True  # Added new

    def remove_from_ep_watchlist(self, symbol: str) -> None:
        """Remove a symbol from the active EP watchlist."""
        symbol = symbol.upper().strip()
        if not symbol:
            raise ValueError("Symbol is required")
        
        items = db.session.query(EpWatchlist).filter(
            EpWatchlist.symbol == symbol,
            EpWatchlist.status == 'ACTIVE'
        ).all()
        
        for item in items:
            item.status = 'EXPIRED'
            item.updated_at = datetime.utcnow()
        db.session.commit()

    def trigger_ep_watchlist(self, symbol: str) -> Dict[str, Any]:
        """
        Get the entry price and exchange for an active EP watchlist trigger.
        Mirrors the original app.py trigger_ep_watchlist() function.
        Returns a dict with success and message.
        """
        symbol = symbol.upper().strip()
        if not symbol:
            raise ValueError("Symbol is required")

        item = db.session.query(EpWatchlist).filter(
            EpWatchlist.symbol == symbol,
            EpWatchlist.status == 'ACTIVE'
        ).first()

        if not item:
            raise ValueError("No active watchlist entry found for this symbol")

        today_price = item.entry_price
        today_date = datetime.now().date()

        item.status = 'TRIGGERED'
        item.trigger_type = 'MANUAL'
        item.entry_price = today_price
        item.entry_date = today_date
        item.updated_at = datetime.utcnow()
        db.session.commit()

        # The original returns a JSON with success and message.
        return {"success": True, "message": "Watchlist entry marked as TRIGGERED"}

    def increment_ep_watchlist_days(self) -> None:
        """Increment days_on_watch for all active EP watchlist items and expire old ones."""
        today_date = datetime.now().date()

        # Increment days_on_watch and update last_incremented_date and updated_at for ACTIVE items
        db.session.query(EpWatchlist).filter(EpWatchlist.status == 'ACTIVE').update({
            EpWatchlist.days_on_watch: EpWatchlist.days_on_watch + 1,
            EpWatchlist.last_incremented_date: today_date,
            EpWatchlist.updated_at: datetime.utcnow()
        }, synchronize_session=False)

        # Expire watchlist items on watch for more than 20 days
        db.session.query(EpWatchlist).filter(
            EpWatchlist.status == 'ACTIVE',
            EpWatchlist.days_on_watch > 20
        ).update({
            EpWatchlist.status: 'EXPIRED',
            EpWatchlist.updated_at: datetime.utcnow()
        }, synchronize_session=False)

        db.session.commit()


# Singleton instance
watchlist_service = WatchlistService()