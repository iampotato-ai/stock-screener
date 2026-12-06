"""
Configuration for NSE Model Context Protocol (MCP) clients and servers.
"""
import os
from dataclasses import dataclass


@dataclass
class McpConfig:
    """Configuration settings for NSE MCP integration."""

    # Official NSE MCP Server Endpoints
    BHAVCOPY_URL: str = os.environ.get(
        "NSE_BHAVCOPY_MCP_URL",
        "https://mcp.nseindia.in/bhavcopy/cm/mcp"
    )
    CM_MARKET_URL: str = os.environ.get(
        "NSE_CM_MARKET_MCP_URL",
        "https://mcp.nseindia.in/cmmkt/mcp"
    )

    # Transport & Networking
    REQUEST_TIMEOUT: float = float(os.environ.get("NSE_MCP_TIMEOUT", "2.5"))
    MAX_RETRIES: int = int(os.environ.get("NSE_MCP_RETRIES", "1"))
    BACKOFF_FACTOR: float = 0.5

    # Protocol version
    PROTOCOL_VERSION: str = "2024-11-05"
    CLIENT_NAME: str = "MomentumScan"
    CLIENT_VERSION: str = "2.0.0"

    # Feature Toggles
    ENABLE_NSE_MCP: bool = os.environ.get("ENABLE_NSE_MCP", "true").lower() in ("true", "1", "yes")
    FALLBACK_TO_YAHOO: bool = True
    CACHE_DIR: str = os.path.join(os.path.dirname(__file__), "..", "..", "..", "instance", "mcp_cache")

    # Cache TTLs (seconds)
    BREADTH_CACHE_TTL: int = 60         # 1 min for live market breadth
    QUOTE_CACHE_TTL: int = 5            # 5 sec for live quote
    BHAVCOPY_CACHE_TTL: int = 86400     # 24 hours for EOD Bhavcopy
