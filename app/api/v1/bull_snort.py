"""Bull Snort filter REST API endpoints.

Endpoints are gated behind the ``ENABLE_BULL_SNORT`` feature flag. When disabled,
the routes return a 404 with a clear error message. This allows safe rollout
and quick rollback without code changes.
"""

import json
import os
import threading
import pandas as pd
from flask import request, jsonify, current_app
from . import api_bp

from app.services import bull_snort_service

_bull_snort_sync_lock = threading.Lock()


# ---------------------------------------------------------------------------
# Helper: feature flag check
# ---------------------------------------------------------------------------
def _feature_enabled():
    """Return True if the Bull Snort feature is enabled via config flag."""
    return current_app.config.get('ENABLE_BULL_SNORT', False)


def _persist_bull_snort_cache(cache_data: dict) -> None:
    """Persist Bull Snort cache dictionary to Flask config and instance JSON file."""
    current_app.config['BULL_SNORT_CACHE'] = cache_data
    cache_file = os.path.join(current_app.instance_path, 'bull_snort_cache.json')
    try:
        os.makedirs(os.path.dirname(cache_file), exist_ok=True)
        with open(cache_file, 'w', encoding='utf-8') as f:
            json.dump(cache_data, f, indent=2)
        current_app.logger.info("Saved Bull Snort cache to disk from API run")
    except Exception as e:
        current_app.logger.error(f"Failed to save Bull Snort cache to disk: {e}")


# ---------------------------------------------------------------------------
# Single-symbol evaluation & Detail Inspector
# ---------------------------------------------------------------------------
@api_bp.route('/bull_snort/single', methods=['GET'])
def bull_snort_single():
    """Evaluate Bull Snort filter for a single symbol (supports ?detail=true)."""
    if not _feature_enabled():
        return jsonify({"error": "Bull Snort feature disabled"}), 404

    symbol = request.args.get('symbol')
    if not symbol:
        return jsonify({"error": "Missing 'symbol' query parameter"}), 400

    detail_mode = request.args.get('detail', 'false').lower() == 'true'
    if detail_mode:
        lookback_days = int(request.args.get('lookback_days', 5) or 5)
        result = bull_snort_service.get_bull_snort_detail(symbol, lookback_days=lookback_days)
        return jsonify({"data": result}), 200

    result = bull_snort_service.compute_bull_snort(symbol)
    return jsonify({"data": result}), 200


# ---------------------------------------------------------------------------
# Batch screening (supports legacy & enhanced modes)
# ---------------------------------------------------------------------------
@api_bp.route('/bull_snort/screen', methods=['GET', 'POST'])
def bull_snort_screen():
    """Screen symbols and return qualifying setups (+ optional coils & freshness metadata)."""
    if not _feature_enabled():
        return jsonify({"error": "Bull Snort feature disabled"}), 404

    payload = {}
    if request.method == 'POST':
        if not request.is_json:
            return jsonify({"error": "Request body must be JSON"}), 400
        payload = request.get_json() or {}
        symbols = payload.get('symbols')
        if not isinstance(symbols, list):
            return jsonify({"error": "'symbols' must be a list"}), 400

    try:
        def get_param(name, default_config_name, default_val, type_fn):
            val = request.args.get(name)
            if val is None and name in payload:
                val = payload[name]
            if val is None:
                return current_app.config.get(default_config_name, default_val) if default_config_name else default_val
            return type_fn(val)

        vol_avg_period = get_param('vol_avg_period', 'BULL_SNORT_VOL_AVG_PERIOD', 20, int)
        vol_surge_min = get_param('vol_surge_min', 'BULL_SNORT_VOL_SURGE_MIN', 3.0, float)
        close_position_min = get_param('close_position_min', 'BULL_SNORT_CLOSE_POSITION_MIN', 0.65, float)
        min_gap_history = get_param('min_gap_history', 'BULL_SNORT_MIN_GAP_HISTORY', 10.0, float)
        max_current_gap = get_param('max_current_gap', 'BULL_SNORT_MAX_CURRENT_GAP', 5.0, float)
        min_marketcap_cr = get_param('min_marketcap_cr', 'MIN_MARKETCAP_CR', None, float)
    except (ValueError, TypeError) as e:
        return jsonify({"error": f"Invalid parameter value: {e}"}), 400

    if request.method == 'GET':
        from app.database import get_nse_symbols_by_marketcap
        if min_marketcap_cr is not None:
            min_marketcap_inr = int(min_marketcap_cr * 10_000_000)
            symbols = get_nse_symbols_by_marketcap(min_marketcap_inr=min_marketcap_inr)
        else:
            symbols = get_nse_symbols_by_marketcap()

    enhanced_flag = (
        request.args.get('enhanced', '').lower() == 'true'
        or any(k in request.args for k in ('lookback_days', 'allow_reclaim', 'max_dma_slope', 'include_coils', 'min_turnover_cr'))
        or any(k in payload for k in ('enhanced', 'lookback_days', 'allow_reclaim', 'max_dma_slope', 'include_coils', 'min_turnover_cr'))
    )

    lookback_days = int(request.args.get('lookback_days', payload.get('lookback_days', 5)) or 5)
    allow_reclaim = str(request.args.get('allow_reclaim', payload.get('allow_reclaim', 'true'))).lower() == 'true'
    max_dma_slope = float(request.args.get('max_dma_slope', payload.get('max_dma_slope', 0.15)))
    min_turnover_cr = float(request.args.get('min_turnover_cr', payload.get('min_turnover_cr', 0.0)))
    include_coils = str(request.args.get('include_coils', payload.get('include_coils', 'true'))).lower() == 'true'

    is_default = (
        vol_avg_period == current_app.config.get('BULL_SNORT_VOL_AVG_PERIOD', 20)
        and vol_surge_min == current_app.config.get('BULL_SNORT_VOL_SURGE_MIN', 3.0)
        and close_position_min == current_app.config.get('BULL_SNORT_CLOSE_POSITION_MIN', 0.65)
        and min_gap_history == current_app.config.get('BULL_SNORT_MIN_GAP_HISTORY', 10.0)
        and max_current_gap == current_app.config.get('BULL_SNORT_MAX_CURRENT_GAP', 5.0)
        and min_marketcap_cr is None
        and (not enhanced_flag or (lookback_days == 5 and allow_reclaim and abs(max_dma_slope - 0.15) < 1e-6 and min_turnover_cr == 0.0))
    )

    force = request.args.get('force', 'false').lower() == 'true'

    if request.method == 'GET' and is_default and not force:
        cache = current_app.config.get('BULL_SNORT_CACHE')
        has_enhanced = bool(cache and 'coils' in cache and 'meta' in cache)
        if cache and 'data' in cache and (not enhanced_flag or has_enhanced):
            return jsonify({
                "data": cache['data'],
                "coils": cache.get('coils', []),
                "meta": cache.get('meta', {}),
                "refreshed": cache.get('refreshed'),
            }), 200

    refreshed_time = pd.Timestamp.now().isoformat()

    if not enhanced_flag:
        results = bull_snort_service.screen_bull_snort(
            symbols=symbols,
            vol_avg_period=vol_avg_period,
            vol_surge_min=vol_surge_min,
            close_position_min=close_position_min,
            min_gap_history=min_gap_history,
            max_current_gap=max_current_gap,
        )
        existing_cache = current_app.config.get('BULL_SNORT_CACHE') or {}
        if (
            request.method == 'GET'
            and is_default
            and min_marketcap_cr is None
            and not current_app.config.get('TESTING')
            and 'coils' not in existing_cache
        ):
            _persist_bull_snort_cache({
                'data': results,
                'count': len(results),
                'refreshed': refreshed_time,
            })
        return jsonify({"data": results, "refreshed": refreshed_time}), 200

    bundle = bull_snort_service.screen_bull_snort_enhanced(
        symbols=symbols,
        vol_avg_period=vol_avg_period,
        vol_surge_min=vol_surge_min,
        close_position_min=close_position_min,
        min_gap_history=min_gap_history,
        max_current_gap=max_current_gap,
        lookback_days=lookback_days,
        allow_reclaim=allow_reclaim,
        max_dma_slope=max_dma_slope,
        min_turnover_cr=min_turnover_cr,
        include_coils=include_coils,
    )

    if request.method == 'GET' and is_default and min_marketcap_cr is None and not current_app.config.get('TESTING'):
        _persist_bull_snort_cache({
            'data': bundle['data'],
            'coils': bundle['coils'],
            'meta': bundle['meta'],
            'count': len(bundle['data']),
            'refreshed': refreshed_time,
        })

    return jsonify({
        "data": bundle['data'],
        "coils": bundle['coils'],
        "meta": bundle['meta'],
        "refreshed": refreshed_time,
    }), 200


# ---------------------------------------------------------------------------
# Fast EOD Universe Delta Sync Endpoint
# ---------------------------------------------------------------------------
@api_bp.route('/bull_snort/sync-universe', methods=['POST'])
def bull_snort_sync_universe():
    """Incrementally sync NSE EOD bars + market_cap_cache and rebuild Bull Snort cache."""
    if not _feature_enabled():
        return jsonify({"error": "Bull Snort feature disabled"}), 404

    if not _bull_snort_sync_lock.acquire(blocking=False):
        return jsonify({"error": "EOD universe sync is already running"}), 409

    try:
        sync_stats = bull_snort_service.sync_daily_bars_delta()

        from app.database import get_nse_symbols_by_marketcap
        symbols = get_nse_symbols_by_marketcap()
        bundle = bull_snort_service.screen_bull_snort_enhanced(
            symbols=symbols,
            vol_avg_period=current_app.config.get('BULL_SNORT_VOL_AVG_PERIOD', 20),
            vol_surge_min=current_app.config.get('BULL_SNORT_VOL_SURGE_MIN', 3.0),
            close_position_min=current_app.config.get('BULL_SNORT_CLOSE_POSITION_MIN', 0.65),
            min_gap_history=current_app.config.get('BULL_SNORT_MIN_GAP_HISTORY', 10.0),
            max_current_gap=current_app.config.get('BULL_SNORT_MAX_CURRENT_GAP', 5.0),
            lookback_days=5,
            allow_reclaim=True,
            include_coils=True,
        )
        refreshed_time = pd.Timestamp.now().isoformat()
        if not current_app.config.get('TESTING'):
            _persist_bull_snort_cache({
                'data': bundle['data'],
                'coils': bundle['coils'],
                'meta': bundle['meta'],
                'count': len(bundle['data']),
                'refreshed': refreshed_time,
            })

        return jsonify({
            "success": True,
            "sync": sync_stats,
            "data": bundle['data'],
            "coils": bundle['coils'],
            "meta": bundle['meta'],
            "refreshed": refreshed_time,
        }), 200
    except Exception as e:
        current_app.logger.error(f"Error syncing Bull Snort EOD universe: {e}")
        return jsonify({"error": str(e)}), 500
    finally:
        _bull_snort_sync_lock.release()
