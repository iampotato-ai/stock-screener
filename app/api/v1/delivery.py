"""
API Endpoints for Institutional Delivery & Official NSE Market Breadth.
Exposes delivery metrics, institutional accumulation screeners, and official exchange breadth.
"""
import logging
from flask import jsonify, request
from . import api_bp
from app.services.delivery_service import delivery_service
from app.services.mcp.market import nse_market_service

logger = logging.getLogger(__name__)


@api_bp.route('/delivery/metrics/<symbol>', methods=['GET'])
def get_delivery_metrics(symbol):
    """
    GET /api/v1/delivery/metrics/<symbol>
    Returns delivery volume %, 20-day delivery baseline, volume expansion,
    and institutional accumulation score for the requested symbol.
    """
    sym = symbol.upper().strip()
    try:
        metrics = delivery_service.analyze_symbol(sym)
        return jsonify(metrics), 200
    except Exception as e:
        logger.error(f"Error fetching delivery metrics for {sym}: {e}")
        return jsonify({"error": f"Failed to compute delivery metrics: {str(e)}"}), 500


@api_bp.route('/delivery/screen', methods=['GET'])
def screen_delivery():
    """
    GET /api/v1/delivery/screen?min_score=60&preset=breakout
    Screens liquid NSE symbols for institutional delivery accumulation patterns.
    Query params:
        min_score: Minimum accumulation score threshold (default 50.0)
        preset: 'all', 'breakout', 'stealth', 'surge'
    """
    min_score = request.args.get('min_score', 50.0, type=float)
    preset = request.args.get('preset', 'all').lower()

    # Liquid benchmark universe for quick scanning
    default_universe = [
        "RELIANCE", "TCS", "INFY", "HDFCBANK", "ICICIBANK", "TATAMOTORS",
        "SBIN", "ITC", "BHARTIARTL", "LT", "HINDUNILVR", "AXISBANK",
        "BAJFINANCE", "MARUTI", "SUNPHARMA", "TITAN", "NTPC", "ONGC",
        "POWERGRID", "ADANIENT", "ADANIPORTS", "COALINDIA", "TATASTEEL"
    ]

    try:
        candidates = delivery_service.screen_institutional_candidates(default_universe, min_score=min_score)

        if preset == 'breakout':
            candidates = [c for c in candidates if c.get("signal") and c["signal"].get("signal_type") == "DELIVERY_BREAKOUT"]
        elif preset == 'stealth':
            candidates = [c for c in candidates if c.get("signal") and c["signal"].get("signal_type") == "STEALTH_ACCUMULATION"]
        elif preset == 'surge':
            candidates = [c for c in candidates if c.get("signal") and c["signal"].get("signal_type") == "EPISODIC_SURGE"]

        return jsonify({
            "count": len(candidates),
            "preset": preset,
            "min_score": min_score,
            "candidates": candidates
        }), 200
    except Exception as e:
        logger.error(f"Error screening delivery candidates: {e}")
        return jsonify({"error": str(e)}), 500


@api_bp.route('/market/exchange-breadth', methods=['GET'])
def get_official_exchange_breadth():
    """
    GET /api/v1/market/exchange-breadth
    Returns official exchange-wide breadth from NSE cm-market MCP.
    """
    try:
        breadth = nse_market_service.get_exchange_breadth()
        leaders = nse_market_service.get_52week_leaders()
        sectors = nse_market_service.get_sector_performance()

        return jsonify({
            "breadth": breadth.to_dict(),
            "leaders": leaders,
            "sectors": sectors
        }), 200
    except Exception as e:
        logger.error(f"Error fetching official exchange breadth: {e}")
        return jsonify({"error": str(e)}), 500
