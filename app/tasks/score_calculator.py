"""
Score calculator task for daily Momentum Confidence Score calculation.
This module defines a background job that iterates over all NSE symbols and
computes the Momentum Confidence Score for each stock, persisting the
results via the scoring service's database integration.
"""

import logging
import os
import time
from typing import List
from flask import Flask


from datetime import datetime

# Global status tracking for the Momentum Confidence Score calculation job
_mcs_job_status = {
    "status": "idle",       # "idle", "running", "completed", "failed"
    "completed": 0,
    "total": 0,
    "success_count": 0,
    "fail_count": 0,
    "last_run": None,
    "error": None
}

def get_mcs_job_status() -> dict:
    """Return the current progress/status of the scoring job."""
    return _mcs_job_status

def calculate_all_scores(app: Flask, force: bool = False) -> None:
    """Calculate and store Momentum Confidence Scores for active screener symbols.

    This function is intended to be scheduled as a daily background job or run manually. It:
    1. Checks the ENABLE_MOMENTUM_SCORE_CALCULATION feature flag unless force=True.
    2. Retrieves the active list of symbols from the screener service.
    3. Fetches isolated TradingView data for all symbols in batch.
    4. Instantiates MomentumConfidenceScoreService.
    5. Calls calculate_score_for_stock for each symbol, which handles scoring,
       badge awarding, explanation creation and persists the result.
    6. Logs progress, per-symbol failures, and a final success/failure summary.

    Args:
        app: The Flask application instance – required for DB access and
            configuration context.
        force: If True, bypasses the ENABLE_MOMENTUM_SCORE_CALCULATION check.
    """
    logger = logging.getLogger(__name__)
    global _mcs_job_status

    # Guard: do not run until real data fetching is wired up (unless forced).
    # Set ENABLE_MOMENTUM_SCORE_CALCULATION=true to enable.
    if not force and not os.getenv('ENABLE_MOMENTUM_SCORE_CALCULATION', 'false').lower() == 'true':
        logger.info(
            "Momentum score calculation is disabled "
            "(ENABLE_MOMENTUM_SCORE_CALCULATION != 'true'). Skipping."
        )
        return

    # Initialize status
    _mcs_job_status["status"] = "running"
    _mcs_job_status["completed"] = 0
    _mcs_job_status["total"] = 0
    _mcs_job_status["success_count"] = 0
    _mcs_job_status["fail_count"] = 0
    _mcs_job_status["error"] = None

    try:
        with app.app_context():
            from app.services.scoring_service import MomentumConfidenceScoreService
            from app.services.screener_service import screener_service
            from app.services.scoring.fetcher import fetch_isolated_tv_data

            service = MomentumConfidenceScoreService()

            # Get active symbols from screener (limited to 300 as per spec)
            scan_results = screener_service.get_scan_results(limit=300, live=True)
            symbols: List[str] = [s['ticker'].replace("NSE:", "").replace("BSE:", "") for s in scan_results if s.get('ticker')]
            if not app.config.get('TESTING'):
                try:
                    cached_scan = screener_service.get_scan_results(limit=300, live=False) or []
                    seen = set(symbols)
                    for cs in cached_scan:
                        t = (cs.get('ticker') or '').replace("NSE:", "").replace("BSE:", "")
                        if t and t not in seen:
                            symbols.append(t)
                            seen.add(t)
                    symbols = symbols[:300]
                except Exception:
                    pass
            total = len(symbols)

            logger.info(f"Starting daily Momentum Confidence Score calculation for {total} symbols from screener")

            if total == 0:
                logger.warning("No symbols found from screener, falling back to getting NSE symbols")
                # Fallback to getting NSE symbols from database
                from app.database import get_nse_symbols
                raw_symbols = get_nse_symbols()
                symbols = []
                for s in raw_symbols:
                    if isinstance(s, dict):
                        symbols.append(s.get('ticker') or '')
                    elif isinstance(s, str):
                        symbols.append(s)
                    else:
                        try:
                            symbols.append(s['ticker'])
                        except (TypeError, KeyError):
                            symbols.append(str(s))
                symbols = [sym.replace("NSE:", "").replace("BSE:", "") for sym in symbols if sym]
                total = len(symbols)
                logger.info(f"Retrieved {total} symbols from database")

            _mcs_job_status["total"] = total
            # Prioritize unscored & stale (>7 days) symbols when DB is available
            try:
                from app.models import MomentumScore
                from sqlalchemy import func
                from datetime import timedelta
                cutoff = datetime.now().date() - timedelta(days=7)
                fresh_rows = (
                    MomentumScore.query.with_entities(MomentumScore.symbol, func.max(MomentumScore.date))
                    .group_by(MomentumScore.symbol)
                    .all()
                )
                date_map = {r[0]: r[1] for r in fresh_rows if r[1]}
                symbols.sort(key=lambda sym: (1 if sym in date_map and date_map[sym] >= cutoff else 0))
            except Exception:
                pass

            success_count = 0
            fail_count = 0
            batch_size = int(os.getenv('DAILY_SCORE_BATCH_SIZE', '200'))

            # Fetch isolated TradingView data for all symbols in batch (more efficient)
            logger.info(f"Fetching isolated TradingView data for {total} symbols in batches...")
            isolated_tv_data = {}

            # Process in batches for TradingView API to avoid too large requests
            for batch_start in range(0, total, batch_size):
                batch_end = min(batch_start + batch_size, total)
                batch_symbols = symbols[batch_start:batch_end]
                logger.debug(f"Fetching TradingView data for batch {batch_start+1}-{batch_end} of {total}")

                batch_tv_data = fetch_isolated_tv_data(batch_symbols)
                isolated_tv_data.update(batch_tv_data)

                # Small delay between batches to be respectful to the API
                if batch_end < total:
                    time.sleep(0.5)

            # Inject cross-sectional relative strength percentile rank (10-99) across the batch
            rs_raw = {}
            for sym_k, tv_d in isolated_tv_data.items():
                if not isinstance(tv_d, dict):
                    continue
                w = tv_d.get('Perf.W')
                m1 = tv_d.get('Perf.1M')
                m3 = tv_d.get('Perf.3M')
                m6 = tv_d.get('Perf.6M')
                if m3 is not None or m1 is not None or m6 is not None:
                    rs_raw[sym_k] = (
                        (0.15 * float(w or 0.0))
                        + (0.25 * float(m1 or 0.0))
                        + (0.35 * float(m3 if m3 is not None else (m1 or 0.0)))
                        + (0.25 * float(m6 if m6 is not None else (m3 or 0.0)))
                    )
            if len(rs_raw) >= 2:
                sorted_syms = [k for k, _ in sorted(rs_raw.items(), key=lambda kv: kv[1])]
                denom = len(sorted_syms) - 1
                for idx, sym_k in enumerate(sorted_syms):
                    isolated_tv_data[sym_k]['relative_strength_rating'] = round(10.0 + (idx / denom) * 89.0, 1)

            logger.info(f"Successfully fetched TradingView data for {len(isolated_tv_data)} symbols")

            # Process symbols concurrently using ThreadPoolExecutor (10 workers)
            from concurrent.futures import ThreadPoolExecutor, as_completed
            import threading

            status_lock = threading.Lock()

            def _process_single_symbol(sym: str):
                with app.app_context():
                    s_service = MomentumConfidenceScoreService()
                    return sym, s_service.calculate_score_for_stock(sym, isolated_tv_data=isolated_tv_data.get(sym), bypass_yahoo=True)

            max_workers = min(10, max(1, total))
            logger.info(f"Launching parallel scoring calculation for {total} symbols using {max_workers} worker threads")

            completed_counter = 0
            with ThreadPoolExecutor(max_workers=max_workers) as executor:
                future_to_sym = {executor.submit(_process_single_symbol, sym): sym for sym in symbols}
                for future in as_completed(future_to_sym):
                    sym = future_to_sym[future]
                    completed_counter += 1
                    try:
                        _, result = future.result()
                        with status_lock:
                            if result.get('success', False):
                                success_count += 1
                            else:
                                fail_count += 1
                                logger.warning(f"Score calculation failed for {sym}: {result.get('error')}")
                            _mcs_job_status["completed"] = completed_counter
                            _mcs_job_status["success_count"] = success_count
                            _mcs_job_status["fail_count"] = fail_count
                    except Exception as exc:
                        with status_lock:
                            fail_count += 1
                            _mcs_job_status["completed"] = completed_counter
                            _mcs_job_status["fail_count"] = fail_count
                        logger.error(f"Exception calculating score for {sym}: {exc}")

            _mcs_job_status["status"] = "completed"
            _mcs_job_status["last_run"] = datetime.now().isoformat()
            logger.info(
                f"Daily Momentum Confidence Score calculation completed: "
                f"{success_count} succeeded, {fail_count} failed out of {total} total."
            )
    except Exception as outer_exc:
        logger.error(f"Error in daily score calculation job: {outer_exc}")
        _mcs_job_status["status"] = "failed"
        _mcs_job_status["error"] = str(outer_exc)