/**
 * MomentumScan Charts — Vela WebGL2 Engine Integration
 *
 * Powers professional stock charting with:
 *   • WebGL2-accelerated candlestick & volume rendering via @luxalgo/vela
 *   • 67+ native drawing tools docked on the left toolbar
 *   • Native technical indicators (SMA, Bollinger Bands, SuperTrend, VWAP, RSI, MACD, VPVR)
 *   • Real-time NSE quote telemetry (LTP, Day Change %, OHLV stats)
 *   • Interactive symbol search with instant autocomplete & quick watchlist pills
 *   • Timeframe switcher (1D, 1W, 1M)
 *   • High-res PNG export & fullscreen view
 */

(function () {
  'use strict';

  // ─── Configuration & State ──────────────────────────────────────────
  const CONTAINER_SELECTOR = '#chart-app';
  const API_BASE = '/api/v1/chart';

  let chart = null;
  let currentSymbol = 'RELIANCE';
  let currentTimeframe = '1D';
  const activeIndicators = new Map(); // indicatorType -> handle
  let liveQuoteTimer = null;

  // ─── URL & Initial State ───────────────────────────────────────────
  function getUrlSymbol() {
    const params = new URLSearchParams(window.location.search);
    const s = params.get('symbol');
    return s ? s.trim().toUpperCase() : 'RELIANCE';
  }

  function syncUrl(symbol) {
    const url = new URL(window.location);
    url.searchParams.set('symbol', symbol);
    history.replaceState(null, '', url);
    document.title = `${symbol} — MomentumScan Charts`;
  }

  function dateToEpochMs(dateStr) {
    if (!dateStr) return 0;
    const parts = dateStr.split('-');
    return Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  }

  // ─── Telemetry Header Updater ─────────────────────────────────────
  async function updateTelemetry(symbol) {
    const tickerEl = document.getElementById('header-symbol-ticker');
    const nameEl = document.getElementById('header-symbol-name');
    const priceEl = document.getElementById('header-price');
    const changeEl = document.getElementById('header-change');
    const openEl = document.getElementById('header-open');
    const highEl = document.getElementById('header-high');
    const lowEl = document.getElementById('header-low');
    const volEl = document.getElementById('header-vol');

    if (tickerEl) tickerEl.textContent = symbol;

    try {
      const res = await fetch(`${API_BASE}/quote/${encodeURIComponent(symbol)}`);
      if (!res.ok) return;
      const quote = await res.json();
      if (nameEl && quote.name) nameEl.textContent = quote.name;
      if (priceEl) priceEl.textContent = `₹${Number(quote.price).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

      if (changeEl) {
        const chg = quote.change !== undefined ? Number(quote.change) : 0;
        const pct = quote.change_pct !== undefined ? Number(quote.change_pct) : 0;
        const sign = chg >= 0 ? '+' : '';
        changeEl.textContent = `${sign}${chg.toFixed(2)} (${sign}${pct.toFixed(2)}%)`;
        changeEl.className = `symbol-change-badge ${pct >= 0 ? 'positive' : 'negative'}`;
      }

      if (openEl && quote.open) openEl.textContent = `₹${Number(quote.open).toFixed(1)}`;
      if (highEl && quote.high) highEl.textContent = `₹${Number(quote.high).toFixed(1)}`;
      if (lowEl && quote.low) lowEl.textContent = `₹${Number(quote.low).toFixed(1)}`;

      if (volEl && quote.volume) {
        const v = quote.volume;
        const volStr = v >= 1e7 ? `${(v / 1e7).toFixed(2)}Cr` : v >= 1e5 ? `${(v / 1e5).toFixed(2)}L` : v.toLocaleString('en-IN');
        volEl.textContent = volStr;
      }

      // Fetch official NSE delivery metrics
      const delivEl = document.getElementById('header-deliv');
      if (delivEl) {
        try {
          const dRes = await fetch(`/api/v1/delivery/metrics/${encodeURIComponent(symbol)}`);
          if (dRes.ok) {
            const dData = await dRes.json();
            if (dData && dData.delivery_pct !== undefined) {
              const dPct = Number(dData.delivery_pct).toFixed(1);
              delivEl.textContent = `${dPct}%`;
              delivEl.title = `Delivery: ${dPct}% (20d avg: ${Number(dData.delivery_20d_avg || 0).toFixed(1)}%) | Accumulation Score: ${dData.accumulation_score}`;
              if (dData.delivery_pct >= 55) {
                delivEl.style.color = '#34d399';
              } else if (dData.delivery_pct < 25) {
                delivEl.style.color = '#94a3b8';
              }
            }
          }
        } catch (_) {}
      }
    } catch (e) {
      console.debug('Telemetry update error:', e);
    }
  }

  function startLivePolling() {
    if (liveQuoteTimer) clearInterval(liveQuoteTimer);
    updateTelemetry(currentSymbol);
    liveQuoteTimer = setInterval(() => {
      updateTelemetry(currentSymbol);
    }, 5000);
  }

  // ─── Fetch Offline Bars Fallback ──────────────────────────────────
  async function fetchBarsFromApi(symbol, range = '2y', interval = '1d') {
    const url = `${API_BASE}/ohlcv/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
    try {
      const res = await fetch(url);
      if (!res.ok) return [];
      const json = await res.json();
      if (!json.data || json.data.length === 0) return [];

      return json.data.map(bar => ({
        time: dateToEpochMs(bar.time),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume || 0,
      })).sort((a, b) => a.time - b.time);
    } catch (err) {
      console.error('fetchBarsFromApi error:', err);
      return [];
    }
  }

  // ─── Chart Initialization ─────────────────────────────────────────
  async function initVela() {
    const container = document.querySelector(CONTAINER_SELECTOR);
    if (!container) return;

    if (!window.Vela || !window.Vela.Vela) {
      console.error('Vela WebGL2 engine not loaded');
      container.innerHTML = `
        <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:#7e7e7e;gap:12px;">
          <div style="font-size:32px;">📊</div>
          <div>Vela Chart Engine loading... please refresh in a moment.</div>
        </div>
      `;
      return;
    }

    currentSymbol = getUrlSymbol();
    syncUrl(currentSymbol);

    // Initializing Vela Core
    const VelaClass = window.Vela.Vela;

    try {
      chart = new VelaClass(CONTAINER_SELECTOR, {
        symbol: `nse:${currentSymbol}`,
        timeframe: currentTimeframe,
        live: true,
        theme: 'dark',
        upColor: '#10b981',
        downColor: '#ef4444',
        volume: true,
        currentPriceLine: true,
        animations: true,
        glow: true,
      });

      // Register our custom NSE DataProvider
      if (window.NseProvider) {
        chart.data.registerProvider('nse', new window.NseProvider());
      }

      window.__velaChart = chart;
      console.log('Vela WebGL2 Chart active with NSE provider');
    } catch (err) {
      console.warn('Vela provider mode initialization error, trying offline fallback:', err);
      try {
        const bars = await fetchBarsFromApi(currentSymbol, '2y', '1d');
        container.innerHTML = '';
        chart = new VelaClass(CONTAINER_SELECTOR, {
          data: bars,
          timeframe: currentTimeframe,
          theme: 'dark',
          upColor: '#10b981',
          downColor: '#ef4444',
          volume: true,
          currentPriceLine: true,
          animations: true,
          glow: true,
        });
        window.__velaChart = chart;
      } catch (innerErr) {
        console.error('Vela fallback failed:', innerErr);
      }
    }

    // Attach UI controls
    bindWatchlistPills();
    bindTimeframeButtons();
    bindIndicatorsMenu();
    bindSymbolSearch();
    bindUtilities();
    startLivePolling();
  }

  // ─── Symbol Switching ─────────────────────────────────────────────
  async function switchSymbol(symbol) {
    if (!symbol || symbol === currentSymbol) return;
    currentSymbol = symbol.toUpperCase();
    syncUrl(currentSymbol);

    // Update pill highlight
    document.querySelectorAll('#watchlist-pills .pill-btn').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.symbol === currentSymbol);
    });

    // Update telemetry header immediately
    updateTelemetry(currentSymbol);

    if (chart) {
      try {
        if (typeof chart.setMarket === 'function') {
          chart.setMarket({ symbol: `nse:${currentSymbol}`, timeframe: currentTimeframe });
        } else if (typeof chart.setData === 'function') {
          const bars = await fetchBarsFromApi(currentSymbol, '2y', currentTimeframe === '1W' ? '1wk' : currentTimeframe === '1M' ? '1mo' : '1d');
          chart.setData(bars);
        }
      } catch (e) {
        console.warn('Error setting chart market:', e);
        // Fallback reload bars
        const bars = await fetchBarsFromApi(currentSymbol, '2y', '1d');
        if (chart.setData) chart.setData(bars);
      }
    }
  }

  // ─── Watchlist Pills ──────────────────────────────────────────────
  function bindWatchlistPills() {
    const pills = document.querySelectorAll('#watchlist-pills .pill-btn');
    pills.forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.symbol === currentSymbol);
      btn.addEventListener('click', () => {
        switchSymbol(btn.dataset.symbol);
      });
    });
  }

  // ─── Timeframe Buttons ────────────────────────────────────────────
  function bindTimeframeButtons() {
    const buttons = document.querySelectorAll('#timeframe-buttons .btn-group-item');
    buttons.forEach(btn => {
      btn.addEventListener('click', async () => {
        buttons.forEach(b => b.classList.remove('is-active'));
        btn.classList.add('is-active');

        currentTimeframe = btn.dataset.tf;
        if (chart && typeof chart.setMarket === 'function') {
          chart.setMarket({ timeframe: currentTimeframe });
        }
      });
    });
  }

  // ─── Technical Indicators ─────────────────────────────────────────
  function bindIndicatorsMenu() {
    const toggleBtn = document.getElementById('indicators-toggle-btn');
    const dropdown = document.getElementById('indicators-dropdown');
    const countBadge = document.getElementById('active-indicators-count');
    if (!toggleBtn || !dropdown) return;

    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = dropdown.style.display === 'block';
      dropdown.style.display = isVisible ? 'none' : 'block';
    });

    document.addEventListener('click', (e) => {
      if (!dropdown.contains(e.target) && !toggleBtn.contains(e.target)) {
        dropdown.style.display = 'none';
      }
    });

    const checkboxes = dropdown.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(cb => {
      cb.addEventListener('change', () => {
        const type = cb.dataset.indicator;
        if (!chart) return;

        if (cb.checked) {
          try {
            if (typeof chart.addNativeIndicator === 'function') {
              const handle = chart.addNativeIndicator(type);
              activeIndicators.set(type, handle);
            }
          } catch (err) {
            console.warn(`Failed to add indicator "${type}":`, err);
          }
        } else {
          try {
            const handle = activeIndicators.get(type);
            if (handle) {
              if (typeof chart.removeIndicator === 'function') {
                chart.removeIndicator(handle.id);
              }
              activeIndicators.delete(type);
            }
          } catch (err) {
            console.warn(`Failed to remove indicator "${type}":`, err);
          }
        }

        const count = activeIndicators.size;
        if (countBadge) {
          countBadge.textContent = count;
          countBadge.style.display = count > 0 ? 'inline-block' : 'none';
        }
      });
    });
  }

  // ─── Symbol Search Autocomplete ───────────────────────────────────
  function bindSymbolSearch() {
    const input = document.getElementById('symbol-search-input');
    const dropdown = document.getElementById('symbol-search-dropdown');
    if (!input || !dropdown) return;

    let debounceTimer = null;
    let selectedIndex = -1;
    let currentResults = [];

    // Keyboard shortcut: '/' focuses search
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement !== input) {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });

    input.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      const q = input.value.trim().toUpperCase();
      if (q.length < 2) {
        dropdown.style.display = 'none';
        currentResults = [];
        selectedIndex = -1;
        return;
      }

      debounceTimer = setTimeout(async () => {
        try {
          const res = await fetch(`${API_BASE}/search?q=${encodeURIComponent(q)}`);
          if (!res.ok) return;
          const json = await res.json();
          currentResults = json.results || [];
          renderDropdown(currentResults);
        } catch (e) {
          console.debug('Search fetch error:', e);
        }
      }, 150);
    });

    function renderDropdown(items) {
      if (items.length === 0) {
        dropdown.innerHTML = `<div style="padding:10px;color:#64748b;font-size:11px;text-align:center;">No matching NSE symbols</div>`;
        dropdown.style.display = 'block';
        return;
      }

      selectedIndex = 0;
      dropdown.innerHTML = items.map((item, idx) => `
        <div class="symbol-search-item ${idx === 0 ? 'is-selected' : ''}" data-symbol="${item.symbol}">
          <div style="display:flex;align-items:center;min-width:0;">
            <span class="symbol-search-item__symbol">${item.symbol}</span>
            <span class="symbol-search-item__name">${item.name || ''}</span>
          </div>
          <span class="symbol-search-item__tag">NSE</span>
        </div>
      `).join('');

      dropdown.style.display = 'block';

      dropdown.querySelectorAll('.symbol-search-item').forEach(el => {
        el.addEventListener('click', () => {
          selectItem(el.dataset.symbol);
        });
      });
    }

    function selectItem(sym) {
      if (!sym) return;
      dropdown.style.display = 'none';
      input.value = '';
      input.blur();
      switchSymbol(sym);
    }

    input.addEventListener('keydown', (e) => {
      const items = dropdown.querySelectorAll('.symbol-search-item');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (items.length > 0) {
          selectedIndex = (selectedIndex + 1) % items.length;
          updateHighlight(items);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (items.length > 0) {
          selectedIndex = (selectedIndex - 1 + items.length) % items.length;
          updateHighlight(items);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (selectedIndex >= 0 && items[selectedIndex]) {
          selectItem(items[selectedIndex].dataset.symbol);
        } else if (input.value.trim()) {
          selectItem(input.value.trim().toUpperCase());
        }
      } else if (e.key === 'Escape') {
        dropdown.style.display = 'none';
        input.blur();
      }
    });

    function updateHighlight(items) {
      items.forEach((item, idx) => {
        item.classList.toggle('is-selected', idx === selectedIndex);
        if (idx === selectedIndex) {
          item.scrollIntoView({ block: 'nearest' });
        }
      });
    }

    document.addEventListener('click', (e) => {
      if (!input.contains(e.target) && !dropdown.contains(e.target)) {
        dropdown.style.display = 'none';
      }
    });
  }

  // ─── Utilities (Fit View, Screenshot, Fullscreen) ───────────────────
  function bindUtilities() {
    const fitBtn = document.getElementById('btn-fit-view');
    const screenshotBtn = document.getElementById('btn-screenshot');
    const fullscreenBtn = document.getElementById('btn-fullscreen');

    if (fitBtn) {
      fitBtn.addEventListener('click', () => {
        if (!chart) return;
        if (typeof chart.fitContent === 'function') {
          chart.fitContent();
        } else if (typeof chart.resetView === 'function') {
          chart.resetView();
        }
      });
    }

    if (screenshotBtn) {
      screenshotBtn.addEventListener('click', () => {
        if (!chart) return;

        let canvas = null;
        if (typeof chart.screenshotCanvas === 'function') {
          canvas = chart.screenshotCanvas();
        } else if (typeof chart.screenshot === 'function') {
          chart.screenshot();
          return;
        }

        if (!canvas) {
          canvas = document.querySelector('#chart-app canvas');
        }

        if (canvas) {
          try {
            const dataUrl = canvas.toDataURL('image/png');
            const link = document.createElement('a');
            const dateStr = new Date().toISOString().slice(0, 10);
            link.download = `${currentSymbol}_Vela_Chart_${dateStr}.png`;
            link.href = dataUrl;
            link.click();
          } catch (e) {
            console.error('Screenshot download error:', e);
          }
        }
      });
    }

    if (fullscreenBtn) {
      fullscreenBtn.addEventListener('click', () => {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(err => {
            console.warn('Fullscreen request failed:', err);
          });
        } else {
          document.exitFullscreen();
        }
      });
    }
  }

  // ─── Boot ──────────────────────────────────────────────────────────
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVela);
  } else {
    initVela();
  }

})();
