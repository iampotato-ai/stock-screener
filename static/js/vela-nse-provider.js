/**
 * MomentumScan NSE Data Provider for Vela™
 *
 * Implements the Vela DataProvider interface to feed NSE (India) market data
 * from the MomentumScan Flask backend into a Vela chart or workspace.
 *
 * Provider interface:
 *   - getBars(ticker, timeframe, range)    — required
 *   - listSymbols()                       — optional (powers autocomplete)
 *   - subscribe(ticker, timeframe, onBar) — optional (live ticks)
 *   - getSymbolInfo(ticker)               — optional (metadata)
 *   - info()                              — optional (provider metadata)
 */

(function () {
  'use strict';

  const API_BASE = '/api/v1/chart';

  // ─── Timeframe mapping ────────────────────────────────────────
  // Supports both Vela numeric strings and MomentumScan timeframe labels
  const TIMEFRAME_MAP = {
    '1m':  '1m',
    '1':   '1m',
    '5m':  '5m',
    '5':   '5m',
    '15m': '15m',
    '15':  '15m',
    '1h':  '1h',
    '60':  '1h',
    '1D':  '1d',
    'D':   '1d',
    '1W':  '1wk',
    'W':   '1wk',
    '1M':  '1mo',
    'M':   '1mo',
  };

  const INTRADAY_INTERVALS = new Set(['1m', '5m', '15m', '1h']);

  // ─── Date helpers ─────────────────────────────────────────────

  /**
   * Convert YYYY-MM-DD date string, ISO timestamp, or epoch number to epoch milliseconds.
   */
  function dateToEpochMs(timeVal) {
    if (typeof timeVal === 'number' && Number.isFinite(timeVal)) {
      return timeVal < 1e12 ? timeVal * 1000 : timeVal;
    }
    if (!timeVal) return 0;
    const str = String(timeVal);
    if (str.includes('T')) {
      const parsed = Date.parse(str);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    const parts = str.split('-');
    return Date.UTC(
      parseInt(parts[0], 10),
      parseInt(parts[1], 10) - 1,
      parseInt(parts[2], 10)
    );
  }

  /**
   * Convert epoch milliseconds to YYYY-MM-DD date string.
   */
  function epochMsToDate(ms) {
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  /**
   * Determine the best Yahoo-style range string to cover a given epoch-ms window.
   */
  function rangeFromEpochs(fromMs, toMs, interval = '1d') {
    if (interval === '1m') return '5d';
    if (interval === '5m' || interval === '15m') return '1mo';
    if (interval === '1h') return '3mo';
    if (!fromMs) return '2y';  // default: plenty of history
    const now = Date.now();
    const spanMs = (toMs || now) - fromMs;
    const days = spanMs / (1000 * 60 * 60 * 24);

    if (days <= 7)   return '5d';
    if (days <= 35)  return '1mo';
    if (days <= 100) return '3mo';
    if (days <= 200) return '6mo';
    if (days <= 400) return '1y';
    if (days <= 800) return '2y';
    if (days <= 2000) return '5y';
    return 'max';
  }

  // ─── Symbol list cache ────────────────────────────────────────
  let _symbolListPromise = null;
  let _symbolListCache = null;

  async function fetchSymbolList() {
    if (_symbolListCache) return _symbolListCache;
    if (_symbolListPromise) return _symbolListPromise;

    _symbolListPromise = (async () => {
      try {
        // Try the dedicated symbols endpoint first
        let res = await fetch(`${API_BASE}/symbols`);
        if (res.ok) {
          const json = await res.json();
          if (json.symbols && json.symbols.length > 0) {
            _symbolListCache = json.symbols.map(s => ({
              ticker: s.symbol,
              description: s.name || s.symbol,
              type: 'stock',
              prefix: 'NSE',
            }));
            return _symbolListCache;
          }
        }
      } catch (e) {
        console.debug('NSE symbols endpoint unavailable:', e.message);
      }

      try {
        // Fallback: fetch common NSE symbols via search
        const queries = ['RELIANCE', 'TCS', 'INFY', 'HDFCBANK', 'ITC'];
        const allResults = [];
        const seen = new Set();

        for (const q of queries) {
          const res = await fetch(`${API_BASE}/search?q=${q}`);
          if (!res.ok) continue;
          const json = await res.json();
          for (const r of (json.results || [])) {
            if (!seen.has(r.symbol)) {
              seen.add(r.symbol);
              allResults.push({
                ticker: r.symbol,
                description: r.name || r.symbol,
                type: 'stock',
                prefix: 'NSE',
              });
            }
          }
        }

        _symbolListCache = allResults;
        return _symbolListCache;
      } catch (e) {
        console.debug('NSE symbol search fallback failed:', e.message);
      }

      // Ultimate fallback: return empty array
      // Symbols still resolve via explicit nse:SYMBOL prefix
      _symbolListCache = [];
      return _symbolListCache;
    })();

    return _symbolListPromise;
  }

  // ─── The NSE DataProvider ─────────────────────────────────────

  class NseProvider {

    /**
     * Provider metadata.
     */
    info() {
      return {
        name: 'nse',
        displayName: 'NSE India',
        description: 'National Stock Exchange of India — via MomentumScan',
        timeframes: ['1m', '5m', '15m', '1h', '1D', '1W', '1M'],
        capabilities: {
          search: true,
          live: true,
        },
      };
    }

    /**
     * Fetch OHLCV bars for a given ticker and timeframe.
     *
     * @param {string} ticker     — Symbol without provider prefix (e.g. "RELIANCE")
     * @param {string} timeframe  — Vela timeframe string (e.g. "1m", "15m", "1D", "1W", "1M")
     * @param {object} range      — { from?, to?, limit?, session? } epoch ms
     * @returns {Promise<Array<{time: number, open: number, high: number, low: number, close: number, volume?: number}>>}
     */
    async getBars(ticker, timeframe, range = {}) {
      const interval = TIMEFRAME_MAP[timeframe] || '1d';
      const yahooRange = rangeFromEpochs(range.from, range.to, interval);

      let url = `${API_BASE}/ohlcv/${encodeURIComponent(ticker)}?range=${yahooRange}&interval=${interval}`;

      // Pass epoch-ms pagination only for daily+ where range spans full history
      if (!INTRADAY_INTERVALS.has(interval)) {
        if (range.from) url += `&from_ms=${range.from}`;
        if (range.to) url += `&to_ms=${range.to}`;
      }

      try {
        const res = await fetch(url);
        if (!res.ok) return [];
        const json = await res.json();

        if (!json.data || json.data.length === 0) return [];

        // Convert to Vela bar format: time in epoch ms
        const bars = json.data.map(bar => ({
          time: dateToEpochMs(bar.time),
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume || 0,
        }));

        // Filter by range if specified
        let filtered = bars;
        if (range.from) {
          filtered = filtered.filter(b => b.time >= range.from);
        }
        if (range.to) {
          filtered = filtered.filter(b => b.time <= range.to);
        }

        // Ensure sorted ascending by time, deduplicated
        filtered.sort((a, b) => a.time - b.time);
        const seen = new Set();
        return filtered.filter(b => {
          if (seen.has(b.time)) return false;
          seen.add(b.time);
          return true;
        });

      } catch (err) {
        console.error(`NseProvider.getBars failed for ${ticker}:`, err);
        return [];
      }
    }

    /**
     * List all available symbols for autocomplete and bare-symbol resolution.
     *
     * @returns {Promise<Array<{ticker: string, description?: string, type?: string, prefix?: string}>>}
     */
    async listSymbols() {
      return await fetchSymbolList();
    }

    /**
     * Per-symbol metadata (used by scripting engines for syminfo.*).
     *
     * @param {string} ticker
     * @returns {Promise<object>}
     */
    async getSymbolInfo(ticker) {
      return {
        ticker: ticker,
        name: ticker,
        description: ticker,
        type: 'stock',
        exchange: 'NSE',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        session: '0915-1530',
        pricescale: 100,
        minmov: 1,
        has_weekly_and_monthly: true,
      };
    }

    /**
     * Subscribe to live ticks. Returns an unsubscribe function.
     * We use polling against our /chart/quote endpoint since we don't have
     * a true WebSocket feed for NSE.
     *
     * @param {string} ticker
     * @param {string} timeframe
     * @param {function} onBar — callback receiving a single bar update
     * @returns {function} unsubscribe
     */
    subscribe(ticker, timeframe, onBar) {
      const interval = TIMEFRAME_MAP[timeframe] || '1d';

      // Only poll on daily timeframe during market hours
      if (interval !== '1d') {
        return () => {};  // no-op unsubscribe
      }

      let active = true;
      let closedSynced = false;
      const POLL_INTERVAL = 5000; // 5 seconds
      let timer = null;

      const stopTimer = () => {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      };

      const poll = async () => {
        if (!active) return;

        try {
          const res = await fetch(`${API_BASE}/quote/${encodeURIComponent(ticker)}`);
          if (!res.ok) return;
          const quote = await res.json();
          if (!quote.price) return;

          // Resolve exact NSE exchange trading date from market_date/market_time
          // Never fabricate a synthetic bar using client local wall-clock today on weekends/holidays
          let sessionDate = quote.market_date;
          if (!sessionDate && quote.market_time) {
            try {
              sessionDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' })
                .format(new Date(Number(quote.market_time) * 1000));
            } catch (_) {
              sessionDate = null;
            }
          }
          if (!sessionDate) return;

          const state = String(quote.market_state || 'CLOSED').toUpperCase();
          if (state !== 'REGULAR' && closedSynced) {
            stopTimer();
            return;
          }

          const bar = {
            time: dateToEpochMs(sessionDate),
            open: quote.open || quote.price,
            high: quote.high || quote.price,
            low: quote.low || quote.price,
            close: quote.price,
            volume: quote.volume || 0,
          };

          onBar(bar);

          if (state !== 'REGULAR') {
            closedSynced = true;
            stopTimer();
          }
        } catch (err) {
          console.debug('NSE live poll failed:', err.message);
        }
      };

      // Immediate first poll, then interval (automatically stops when market closed/holiday)
      poll();
      timer = setInterval(poll, POLL_INTERVAL);

      // Return unsubscribe function
      return () => {
        active = false;
        stopTimer();
      };
    }
  }

  // Export to window for script-tag usage
  window.NseProvider = NseProvider;

})();
