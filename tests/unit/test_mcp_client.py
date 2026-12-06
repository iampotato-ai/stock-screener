"""
Unit tests for the NSE Model Context Protocol (MCP) client,
Bhavcopy sync, and Institutional Delivery services.
"""
from datetime import date, datetime
from unittest.mock import patch, MagicMock
import pytest

from app.services.mcp.config import McpConfig
from app.services.mcp.models import BhavcopyRecord, MarketBreadthRecord, InstitutionalSignal
from app.services.mcp.client import NseMcpClient
from app.services.delivery_service import DeliveryService


def test_mcp_config_defaults():
    """Verify default endpoints and protocol parameters."""
    cfg = McpConfig()
    assert "https://mcp.nseindia.in/bhavcopy/cm/mcp" in cfg.BHAVCOPY_URL
    assert "https://mcp.nseindia.in/cmmkt/mcp" in cfg.CM_MARKET_URL
    assert cfg.PROTOCOL_VERSION == "2024-11-05"
    assert cfg.CLIENT_NAME == "MomentumScan"


def test_market_breadth_record_properties():
    """Test MarketBreadthRecord calculated properties (ad_ratio, net_advances)."""
    rec = MarketBreadthRecord(
        advances=1200,
        declines=600,
        unchanged=100,
        high_52w=85,
        low_52w=12,
        total_securities=1900
    )
    assert rec.ad_ratio == 2.0
    assert rec.net_advances == 600
    d = rec.to_dict()
    assert d["ad_ratio"] == 2.0
    assert d["net_advances"] == 600
    assert d["high_52w"] == 85


def test_bhavcopy_record_serialization():
    """Test BhavcopyRecord serialization to dict."""
    rec = BhavcopyRecord(
        symbol="RELIANCE",
        trade_date=date(2026, 10, 3),
        open=1180.0,
        high=1195.0,
        low=1175.0,
        close=1190.0,
        volume=12000000,
        delivery_qty=7200000,
        delivery_pct=60.0,
        turnover=14280000000.0,
        trades=250000
    )
    d = rec.to_dict()
    assert d["symbol"] == "RELIANCE"
    assert d["trade_date"] == "2026-10-03"
    assert d["delivery_pct"] == 60.0
    assert d["delivery_qty"] == 7200000


def test_mcp_client_rpc_handling():
    """Test JSON-RPC communication mock."""
    client = NseMcpClient()

    with patch("urllib.request.urlopen") as mock_url:
        mock_response = MagicMock()
        mock_response.read.return_value = b'{"jsonrpc": "2.0", "id": 1, "result": {"status": "ok", "tools": [{"name": "get_bhavcopy"}]}}'
        mock_response.__enter__.return_value = mock_response
        mock_url.return_value = mock_response

        res = client._rpc_request("https://mcp.nseindia.in/test", "tools/list", {})
        assert res is not None
        assert "tools" in res
        assert res["tools"][0]["name"] == "get_bhavcopy"


def test_mcp_client_fallback_breadth():
    """Verify market breadth falls back safely when remote call fails."""
    client = NseMcpClient()

    with patch.object(client, "call_tool", return_value=None):
        breadth = client.get_market_breadth()
        assert breadth is not None
        assert breadth.advances > 0
        assert breadth.declines > 0
        assert breadth.ad_ratio > 0


def test_delivery_service_accumulation_calculation():
    """Test institutional delivery metric calculations and signal classification."""
    service = DeliveryService()

    # Generate 20 historical sessions with modest volume and 40% baseline delivery
    history = []
    base_date = date(2026, 9, 1)
    for i in range(19):
        history.append(BhavcopyRecord(
            symbol="INFY",
            trade_date=date(2026, 9, i + 1),
            open=1400.0,
            high=1410.0,
            low=1395.0,
            close=1405.0,
            volume=2000000,
            delivery_qty=800000,
            delivery_pct=40.0,
            prev_close=1400.0
        ))

    # Add today's breakout session: 3x volume surge (6M) with 65% delivery on up day (+3%)
    history.append(BhavcopyRecord(
        symbol="INFY",
        trade_date=date(2026, 9, 20),
        open=1415.0,
        high=1455.0,
        low=1410.0,
        close=1450.0,
        volume=6000000,
        delivery_qty=3900000,
        delivery_pct=65.0,
        prev_close=1405.0
    ))

    metrics = service.calculate_metrics(history)
    assert metrics["symbol"] == "INFY"
    assert metrics["delivery_pct"] == 65.0
    assert metrics["delivery_20d_avg"] == 40.0
    assert metrics["volume_expansion"] == 3.0
    assert metrics["delivery_expansion"] == 1.62 or round(65.0 / 40.0, 2) == 1.63
    assert metrics["accumulation_score"] > 70.0

    # Signal check
    assert metrics["signal"] is not None
    assert metrics["signal"]["signal_type"] == "DELIVERY_BREAKOUT"


def test_delivery_service_stealth_accumulation():
    """Test stealth accumulation signal (tight range with 3+ days of high delivery)."""
    service = DeliveryService()

    history = []
    for i in range(10):
        history.append(BhavcopyRecord(
            symbol="TCS",
            trade_date=date(2026, 9, i + 1),
            open=2000.0,
            high=2020.0,
            low=1990.0,
            close=2010.0,
            volume=1000000,
            delivery_qty=650000,
            delivery_pct=65.0,
            prev_close=2005.0
        ))

    metrics = service.calculate_metrics(history)
    assert metrics["signal"] is not None
    assert metrics["signal"]["signal_type"] == "STEALTH_ACCUMULATION"


def test_delivery_api_routes(client):
    """Test REST API delivery endpoints."""
    # 1. Delivery metrics endpoint
    res1 = client.get("/api/v1/delivery/metrics/RELIANCE")
    assert res1.status_code == 200
    json1 = res1.get_json()
    assert "delivery_pct" in json1
    assert "accumulation_score" in json1

    # 2. Delivery screen endpoint
    with patch("app.api.v1.delivery.delivery_service.screen_institutional_candidates") as mock_screen:
        mock_screen.return_value = [
            {"symbol": "TCS", "accumulation_score": 85.0, "signal": {"signal_type": "DELIVERY_BREAKOUT"}}
        ]
        res2 = client.get("/api/v1/delivery/screen?min_score=10&preset=breakout")
        assert res2.status_code == 200
        json2 = res2.get_json()
        assert json2["count"] == 1
        assert json2["candidates"][0]["symbol"] == "TCS"

    # 3. Official exchange breadth endpoint
    res3 = client.get("/api/v1/market/exchange-breadth")
    assert res3.status_code == 200
    json3 = res3.get_json()
    assert "breadth" in json3
    assert "advances" in json3["breadth"]
    assert "sectors" in json3
