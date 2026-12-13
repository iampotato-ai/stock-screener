"""
Chart API endpoints — serves OHLCV data, technical indicators,
and multi-symbol comparison for the charting platform frontend.

Also provides the data-provider API surface consumed by the Vela charting
library (``/chart/symbols``, epoch-ms filtering on OHLCV).
"""
import logging
from flask import jsonify, request, render_template

from . import api_bp
from app.services.chart_service import (
    get_ohlcv,
    compute_indicators,
    compare_symbols,
    get_live_quote,
    get_benchmark_ohlcv,
    get_chart_research_bundle,
)

logger = logging.getLogger(__name__)


@api_bp.route('/chart/ohlcv/<symbol>', methods=['GET'])
def chart_ohlcv(symbol):
    """
    GET /api/v1/chart/ohlcv/<symbol>
    Returns OHLCV data + optional indicator overlays.

    Query params:
        range      — Yahoo range: 5d, 1mo, 3mo, 6mo (default), 1y, 2y, 5y, max
        interval   — 1d (default), 1wk, 1mo
        indicators — comma-separated list: sma20,ema50,rsi,macd,bbands,vwap
        from_ms    — (optional) start epoch-ms for Vela pagination
        to_ms      — (optional) end epoch-ms for Vela pagination
    """
    range_str = request.args.get('range', '6mo')
    interval = request.args.get('interval', '1d')
    indicators_param = request.args.get('indicators', '')
    from_ms = request.args.get('from_ms', type=int)
    to_ms = request.args.get('to_ms', type=int)

    # Validate
    valid_ranges = {'5d', '1mo', '3mo', '6mo', '1y', '2y', '5y', 'max'}
    valid_intervals = {'1m', '5m', '15m', '1h', '1d', '1wk', '1mo'}

    if range_str not in valid_ranges:
        return jsonify({'error': f'Invalid range: {range_str}'}), 400
    if interval not in valid_intervals:
        return jsonify({'error': f'Invalid interval: {interval}'}), 400

    # Fetch OHLCV
    ohlcv = get_ohlcv(symbol.upper(), range_str=range_str, interval=interval)
    if not ohlcv:
        return jsonify({
            'symbol': symbol.upper(),
            'interval': interval,
            'data': [],
            'indicators': {},
        }), 200

    # Epoch-ms filtering for Vela provider pagination
    if from_ms is not None or to_ms is not None:
        import datetime

        def _bar_to_epoch_ms(bar_time):
            if isinstance(bar_time, (int, float)):
                return int(bar_time * 1000) if bar_time < 1e12 else int(bar_time)
            parts = str(bar_time).split('-')
            dt = datetime.datetime(int(parts[0]), int(parts[1]), int(parts[2]))
            return int(dt.timestamp() * 1000)

        if from_ms is not None:
            ohlcv = [bar for bar in ohlcv if _bar_to_epoch_ms(bar['time']) >= from_ms]
        if to_ms is not None:
            ohlcv = [bar for bar in ohlcv if _bar_to_epoch_ms(bar['time']) <= to_ms]

    # Compute indicators if requested
    indicators = {}
    if indicators_param:
        ind_list = [i.strip() for i in indicators_param.split(',') if i.strip()]
        if ind_list:
            indicators = compute_indicators(ohlcv, ind_list)

    return jsonify({
        'symbol': symbol.upper(),
        'interval': interval,
        'range': range_str,
        'count': len(ohlcv),
        'data': ohlcv,
        'indicators': indicators,
    })


@api_bp.route('/chart/compare', methods=['GET'])
def chart_compare():
    """
    GET /api/v1/chart/compare?symbols=RELIANCE,TCS,INFY&range=6mo
    Returns normalised (base-100) price series for overlay comparison.
    """
    symbols_param = request.args.get('symbols', '')
    range_str = request.args.get('range', '6mo')

    if not symbols_param:
        return jsonify({'error': 'Missing required param: symbols'}), 400

    symbols = [s.strip().upper() for s in symbols_param.split(',') if s.strip()]
    if len(symbols) < 2:
        return jsonify({'error': 'Provide at least 2 symbols for comparison'}), 400
    if len(symbols) > 8:
        return jsonify({'error': 'Maximum 8 symbols allowed'}), 400

    data = compare_symbols(symbols, range_str=range_str)

    return jsonify({
        'range': range_str,
        'symbols': list(data.keys()),
        'data': data,
    })


_SYMBOL_NAMES_CACHE = {}

def get_company_name(symbol):
    global _SYMBOL_NAMES_CACHE
    if not _SYMBOL_NAMES_CACHE:
        import os, csv
        csv_path = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'EQUITY_L.csv'))
        if os.path.exists(csv_path):
            try:
                with open(csv_path, 'r', encoding='utf-8') as f:
                    for row in csv.DictReader(f):
                        s = row.get('SYMBOL', '').strip().upper()
                        n = row.get('NAME OF COMPANY', row.get('NAME_OF_COMPANY', '')).strip()
                        if s:
                            _SYMBOL_NAMES_CACHE[s] = n
            except Exception:
                pass
    return _SYMBOL_NAMES_CACHE.get(symbol.upper(), symbol.upper())


@api_bp.route('/chart/quote/<symbol>', methods=['GET'])
def chart_quote(symbol):
    """
    GET /api/v1/chart/quote/<symbol>
    Returns the live market quote (price, change, OHLV) for real-time polling.
    Lightweight endpoint designed for ~5-second polling intervals.
    """
    sym = symbol.upper()
    quote = get_live_quote(sym)
    name = get_company_name(sym)
    if not quote or quote.get('price') is None:
        return jsonify({
            'symbol': sym,
            'name': name,
            'error': 'Quote unavailable',
        }), 503

    return jsonify({
        'symbol': sym,
        **quote,
        'name': name or sym,
    })


@api_bp.route('/chart/search', methods=['GET'])
def chart_search():
    """
    GET /api/v1/chart/search?q=reli
    Lightweight symbol search for the chart page autocomplete.
    Searches the EQUITY_L.csv file for matching symbols/names.
    """
    query = request.args.get('q', '').strip().upper()
    if len(query) < 2:
        return jsonify({'results': []})

    import os
    import csv

    csv_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'EQUITY_L.csv')
    csv_path = os.path.normpath(csv_path)

    results = []
    try:
        if os.path.exists(csv_path):
            with open(csv_path, 'r', encoding='utf-8') as f:
                reader = csv.DictReader(f)
                for row in reader:
                    symbol = row.get('SYMBOL', '').upper()
                    name = row.get('NAME OF COMPANY', row.get('NAME_OF_COMPANY', ''))
                    if query in symbol or query in name.upper():
                        results.append({
                            'symbol': symbol,
                            'name': name,
                        })
                    if len(results) >= 20:
                        break
    except Exception as e:
        logger.error("Error searching symbols: %s", e)

    return jsonify({'results': results})


@api_bp.route('/chart/symbols', methods=['GET'])
def chart_symbols():
    """
    GET /api/v1/chart/symbols
    Returns the full symbol list from EQUITY_L.csv for the Vela NSE
    data provider's ``listSymbols()`` method.  The list is used to build
    the provider's eager index so bare symbols resolve without a prefix,
    and to power the workspace's autocomplete picker.
    """
    import os
    import csv

    csv_path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        '..', '..', '..', 'EQUITY_L.csv',
    )
    csv_path = os.path.normpath(csv_path)

    symbols = []
    try:
        if os.path.exists(csv_path):
            with open(csv_path, 'r', encoding='utf-8') as f:
                reader = csv.DictReader(f)
                for row in reader:
                    sym = row.get('SYMBOL', '').strip().upper()
                    name = row.get('NAME OF COMPANY', row.get('NAME_OF_COMPANY', '')).strip()
                    if sym:
                        symbols.append({
                            'symbol': sym,
                            'name': name,
                        })
    except Exception as e:
        logger.error("Error loading symbol list: %s", e)

    return jsonify({'symbols': symbols})


@api_bp.route('/chart/benchmark', methods=['GET'])
def chart_benchmark():
    """
    GET /api/v1/chart/benchmark?symbol=CNXSMALLCAP&range=6mo
    Returns compact OHLCV series + latest quote summary for the top benchmark strip.
    """
    bench = request.args.get('symbol', 'CNXSMALLCAP').strip().upper()
    range_str = request.args.get('range', '6mo').strip()
    valid_ranges = {'1mo', '3mo', '6mo', '1y', '2y'}
    if range_str not in valid_ranges:
        range_str = '6mo'

    data = get_benchmark_ohlcv(bench, range_str=range_str)
    return jsonify(data)


@api_bp.route('/chart/research/<symbol>', methods=['GET'])
def chart_research(symbol):
    """
    GET /api/v1/chart/research/<symbol>?include_ai=false
    Returns company bio, RS/stage scores, setup telemetry, 4Q financials matrix,
    Management Trust score, Active Theme & Key Triggers, and chart timeline marks.
    """
    include_ai = request.args.get('include_ai', 'false').lower() in ('1', 'true', 'yes')
    bundle = get_chart_research_bundle(symbol.upper(), include_ai=include_ai)
    return jsonify(bundle)
