"""
Data models for NSE Model Context Protocol (MCP) data structures.
"""
from dataclasses import dataclass, asdict
from datetime import date, datetime
from typing import Optional, Dict, Any


@dataclass
class BhavcopyRecord:
    """Official NSE Bhavcopy record with delivery metrics."""
    symbol: str
    trade_date: date
    open: float
    high: float
    low: float
    close: float
    volume: int
    delivery_qty: int = 0
    delivery_pct: float = 0.0
    turnover: float = 0.0
    trades: int = 0
    prev_close: Optional[float] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        if isinstance(d["trade_date"], (date, datetime)):
            d["trade_date"] = d["trade_date"].strftime("%Y-%m-%d")
        return d


@dataclass
class MarketBreadthRecord:
    """Official exchange-wide breadth record from cm-market MCP."""
    advances: int
    declines: int
    unchanged: int
    high_52w: int = 0
    low_52w: int = 0
    total_securities: int = 0
    timestamp: Optional[datetime] = None

    @property
    def ad_ratio(self) -> float:
        """Advance/Decline ratio."""
        return round(self.advances / self.declines, 2) if self.declines > 0 else float(self.advances)

    @property
    def net_advances(self) -> int:
        """Net advances (Advances - Declines)."""
        return self.advances - self.declines

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["ad_ratio"] = self.ad_ratio
        d["net_advances"] = self.net_advances
        if d.get("timestamp"):
            d["timestamp"] = d["timestamp"].isoformat()
        return d


@dataclass
class LiveCMQuote:
    """Live capital market telemetry quote."""
    symbol: str
    price: float
    change: float
    change_pct: float
    open: float
    high: float
    low: float
    volume: int
    turnover: float = 0.0
    prev_close: Optional[float] = None
    market_state: str = "OPEN"
    timestamp: Optional[datetime] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        if d.get("timestamp"):
            d["timestamp"] = d["timestamp"].isoformat()
        return d


@dataclass
class InstitutionalSignal:
    """Signal indicating institutional accumulation based on delivery volume."""
    symbol: str
    trade_date: date
    price: float
    volume: int
    rel_volume_20: float
    delivery_pct: float
    delivery_20d_avg: float
    signal_type: str  # 'DELIVERY_BREAKOUT', 'STEALTH_ACCUMULATION', 'EPISODIC_SURGE'
    score: float      # 0 to 100
    description: str

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        if isinstance(d["trade_date"], (date, datetime)):
            d["trade_date"] = d["trade_date"].strftime("%Y-%m-%d")
        return d
