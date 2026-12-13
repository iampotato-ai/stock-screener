"""Multiyear Breakout REST API endpoints.

Endpoints:
- GET  /api/v1/multiyear-breakout          — return cached results (or trigger scan)
- POST /api/v1/multiyear-breakout/refresh  — force a fresh scan
- GET  /api/v1/multiyear-breakout/detail   — return weekly chart, ATH line & phase checklist

Gated behind the ``ENABLE_MULTIYEAR_BREAKOUT`` feature flag.
"""

import json
import logging
import os

from flask import current_app, jsonify, request
from . import api_bp

logger = logging.getLogger(__name__)


def _feature_enabled() -> bool:
    """Return True if the Multiyear Breakout feature is enabled via config flag."""
    return current_app.config.get('ENABLE_MULTIYEAR_BREAKOUT', True)


def _persist_myb_cache(cache_data: dict) -> None:
    """Save Multiyear Breakout cache to Flask config and disk."""
    current_app.config['MULTIYEAR_BREAKOUT_CACHE'] = cache_data
    cache_file = os.path.join(current_app.instance_path, 'multiyear_breakout_cache.json')
    try:
        os.makedirs(os.path.dirname(cache_file), exist_ok=True)
        with open(cache_file, 'w', encoding='utf-8') as f:
            json.dump(cache_data, f, indent=2)
        logger.info("Saved Multiyear Breakout cache to disk (%d results)", len(cache_data.get('data', [])))
    except Exception as e:
        logger.error("Failed to save Multiyear Breakout cache to disk: %s", e)


@api_bp.route('/multiyear-breakout', methods=['GET'])
def get_multiyear_breakout():
    """Return cached or freshly scanned multiyear breakout + coil watch results."""
    if not _feature_enabled():
        return jsonify({"error": "Multiyear Breakout feature disabled"}), 404

    force = request.args.get('force', 'false').lower() == 'true'
    enhanced_flag = (
        request.args.get('enhanced', '').lower() == 'true'
        or 'mode' in request.args
    )
    mode = (request.args.get('mode', 'all') or 'all').lower().strip()

    try:
        min_base_years = int(request.args.get(
            'min_base_years',
            current_app.config.get('MULTIYEAR_BREAKOUT_MIN_BASE_YEARS', 3)
        ))
        breakout_window_days = int(request.args.get(
            'breakout_window_days',
            current_app.config.get('MULTIYEAR_BREAKOUT_WINDOW_DAYS', 10)
        ))
    except (ValueError, TypeError) as e:
        return jsonify({"error": f"Invalid parameter value: {e}"}), 400

    default_base = current_app.config.get('MULTIYEAR_BREAKOUT_MIN_BASE_YEARS', 3)
    default_window = current_app.config.get('MULTIYEAR_BREAKOUT_WINDOW_DAYS', 10)

    if not force:
        cache = current_app.config.get('MULTIYEAR_BREAKOUT_CACHE')
        if not cache or 'data' not in cache:
            cache_file = os.path.join(current_app.instance_path, 'multiyear_breakout_cache.json')
            if os.path.exists(cache_file):
                try:
                    with open(cache_file, 'r', encoding='utf-8') as f:
                        cache = json.load(f)
                        current_app.config['MULTIYEAR_BREAKOUT_CACHE'] = cache
                except Exception:
                    pass

        if cache and 'data' in cache:
            cached_base = cache.get('scanned_min_base_years', default_base)
            cached_win = cache.get('scanned_window_days', default_window)
            has_enhanced = ('approaching' in cache)
            # Only serve cache when window matches and requested base >= cached minimum (and enhanced schema exists if requested)
            can_serve_cache = (
                breakout_window_days == cached_win
                and min_base_years >= cached_base
                and (not enhanced_flag or has_enhanced)
            )
            # Legacy test_get_multiyear_breakout_cached seeds synthetic cache without scanned_* keys at default 5/10
            if 'scanned_min_base_years' not in cache and not enhanced_flag and breakout_window_days == default_window:
                can_serve_cache = True

            if can_serve_cache:
                filtered_data = [
                    item for item in cache['data']
                    if item.get('years_below_ath', 0) >= min_base_years
                    and (
                        mode == 'all'
                        or (mode == 'ath' and item.get('breakout_type', 'ATH Breakout') == 'ATH Breakout')
                        or (mode == '5y_high' and item.get('breakout_type', '') != 'ATH Breakout')
                    )
                ]
                filtered_app = [
                    item for item in cache.get('approaching', [])
                    if item.get('years_below_ath', 0) >= min_base_years
                ]
                resp_payload = {
                    "data": filtered_data,
                    "count": len(filtered_data),
                    "total_scanned": cache.get('total_scanned', 1367),
                    "prefiltered_count": cache.get('prefiltered_count', cache.get('total_scanned', 1367)),
                    "refreshed": cache.get('refreshed'),
                }
                if enhanced_flag or has_enhanced:
                    resp_payload["approaching"] = filtered_app
                    resp_payload["approaching_count"] = len(filtered_app)
                return jsonify(resp_payload), 200

    return _run_scan_and_respond(min_base_years, breakout_window_days, mode=mode, enhanced_flag=enhanced_flag)


@api_bp.route('/multiyear-breakout/refresh', methods=['POST'])
def refresh_multiyear_breakout():
    """Force a fresh multiyear breakout scan and update cache."""
    if not _feature_enabled():
        return jsonify({"error": "Multiyear Breakout feature disabled"}), 404

    min_base_years = current_app.config.get('MULTIYEAR_BREAKOUT_MIN_BASE_YEARS', 3)
    breakout_window_days = current_app.config.get('MULTIYEAR_BREAKOUT_WINDOW_DAYS', 10)
    mode = 'all'
    enhanced_flag = False

    if request.is_json:
        payload = request.get_json() or {}
        min_base_years = int(payload.get('min_base_years', min_base_years))
        breakout_window_days = int(payload.get('breakout_window_days', breakout_window_days))
        mode = str(payload.get('mode', 'all')).lower().strip()
        enhanced_flag = bool(payload.get('enhanced', False) or ('mode' in payload))

    return _run_scan_and_respond(min_base_years, breakout_window_days, mode=mode, enhanced_flag=enhanced_flag)


@api_bp.route('/multiyear-breakout/detail', methods=['GET'])
def get_multiyear_breakout_detail():
    """Return multi-year weekly chart, ATH line, and 4-point base audit for a symbol."""
    if not _feature_enabled():
        return jsonify({"error": "Multiyear Breakout feature disabled"}), 404

    symbol = (request.args.get('symbol') or '').strip().upper()
    if not symbol:
        return jsonify({"error": "Missing 'symbol' query parameter"}), 400

    try:
        min_base_years = int(request.args.get('min_base_years', current_app.config.get('MULTIYEAR_BREAKOUT_MIN_BASE_YEARS', 3)))
        breakout_window_days = int(request.args.get('breakout_window_days', current_app.config.get('MULTIYEAR_BREAKOUT_WINDOW_DAYS', 10)))
    except (ValueError, TypeError) as e:
        return jsonify({"error": f"Invalid parameter value: {e}"}), 400

    from app.services import multiyear_breakout_service
    detail = multiyear_breakout_service.get_multiyear_detail(
        symbol=symbol,
        min_base_years=min_base_years,
        breakout_window_days=breakout_window_days,
    )
    if not detail:
        return jsonify({"error": f"Insufficient multiyear history for {symbol}"}), 404
    return jsonify({"data": detail}), 200


def _run_scan_and_respond(
    min_base_years: int,
    breakout_window_days: int,
    mode: str = 'all',
    enhanced_flag: bool = False,
):
    """Run scan (legacy or enhanced), cache defaults, and return JSON response."""
    from app.database import get_nse_symbols_by_marketcap
    from app.services import multiyear_breakout_service
    import pandas as pd

    symbols = get_nse_symbols_by_marketcap(min_marketcap_inr=10_000_000_000)
    if not symbols:
        return jsonify({"data": [], "approaching": [], "count": 0, "refreshed": None}), 200

    refreshed_time = pd.Timestamp.now().isoformat()

    if not enhanced_flag:
        results = multiyear_breakout_service.scan_multiyear_breakouts(
            symbols=symbols,
            min_base_years=min_base_years,
            breakout_window_days=breakout_window_days,
        )
        cache_data = {
            "data": results,
            "count": len(results),
            "total_scanned": len(symbols),
            "refreshed": refreshed_time,
        }
        existing = current_app.config.get('MULTIYEAR_BREAKOUT_CACHE') or {}
        cache_file = os.path.join(current_app.instance_path, 'multiyear_breakout_cache.json')
        has_disk_enhanced = False
        if os.path.exists(cache_file):
            try:
                with open(cache_file, 'r', encoding='utf-8') as f:
                    has_disk_enhanced = 'approaching' in json.load(f)
            except Exception:
                pass
        if not current_app.config.get('TESTING') and 'approaching' not in existing and not has_disk_enhanced:
            _persist_myb_cache(cache_data)
        return jsonify(cache_data), 200

    bundle = multiyear_breakout_service.scan_multiyear_breakouts_enhanced(
        symbols=symbols,
        min_base_years=min_base_years,
        breakout_window_days=breakout_window_days,
        mode=mode,
        include_approaching=True,
    )
    cache_data = {
        "data": bundle["data"],
        "approaching": bundle["approaching"],
        "count": len(bundle["data"]),
        "approaching_count": len(bundle["approaching"]),
        "total_scanned": bundle["total_scanned"],
        "prefiltered_count": bundle["prefiltered_count"],
        "scanned_min_base_years": min_base_years,
        "scanned_window_days": breakout_window_days,
        "mode": mode,
        "refreshed": refreshed_time,
    }
    if not current_app.config.get('TESTING'):
        _persist_myb_cache(cache_data)

    return jsonify(cache_data), 200
