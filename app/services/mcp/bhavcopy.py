"""
NSE Bhavcopy Sync & Ingestion Engine.
Fetches official Bhavcopy files or MCP data records and updates the DailyBar table
with authoritative delivery volume, delivery percentage, and turnover stats.
"""
import logging
from datetime import date, datetime
from typing import Dict, Any, List, Optional
from app.extensions import db
from app.models import DailyBar
from app.services.mcp.client import mcp_client, NseMcpClient
from app.services.mcp.models import BhavcopyRecord

logger = logging.getLogger(__name__)


class BhavcopySyncService:
    """Manages ingestion of official NSE Bhavcopy records into local database."""

    def __init__(self, client: Optional[NseMcpClient] = None):
        self.client = client or mcp_client

    def upsert_bhavcopy_record(self, record: BhavcopyRecord) -> bool:
        """
        Insert or update a Bhavcopy record into the daily_bars table.
        """
        try:
            bar = db.session.query(DailyBar).filter(
                DailyBar.symbol == record.symbol,
                DailyBar.exchange == "NSE",
                DailyBar.trade_date == record.trade_date
            ).first()

            if not bar:
                bar = DailyBar(
                    symbol=record.symbol,
                    exchange="NSE",
                    trade_date=record.trade_date,
                    open=record.open,
                    high=record.high,
                    low=record.low,
                    close=record.close,
                    volume=record.volume,
                    delivery_qty=record.delivery_qty,
                    delivery_pct=record.delivery_pct,
                    turnover=record.turnover,
                    prev_close=record.prev_close
                )
                db.session.add(bar)
            else:
                bar.open = record.open
                bar.high = record.high
                bar.low = record.low
                bar.close = record.close
                bar.volume = record.volume
                bar.delivery_qty = record.delivery_qty
                bar.delivery_pct = record.delivery_pct
                bar.turnover = record.turnover
                if record.prev_close:
                    bar.prev_close = record.prev_close

            db.session.commit()
            return True
        except Exception as e:
            db.session.rollback()
            logger.error(f"Failed to upsert Bhavcopy record for {record.symbol} on {record.trade_date}: {e}")
            return False

    def sync_symbol_history(self, symbol: str, days: int = 30) -> int:
        """
        Fetch delivery history for a single symbol via MCP and ingest into DailyBar.
        Returns number of records saved.
        """
        records = self.client.get_delivery_history(symbol, limit=days)
        saved = 0
        for rec in records:
            if self.upsert_bhavcopy_record(rec):
                saved += 1
        return saved


# Singleton instance
bhavcopy_service = BhavcopySyncService()
