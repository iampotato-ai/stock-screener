// MomentumScan Extended Workspaces (Kronos, Ensemble, R:R Setups, Backtest & Tooltips)
// -----------------------------------------------------------------------------
// Kronos AI Panel Helper Functions
// -----------------------------------------------------------------------------

function destroyKronosChart() {
    if (activeKronosChart) {
        try {
            activeKronosChart.remove();
        } catch(e) {
            console.error("Error removing activeKronosChart:", e);
        }
        activeKronosChart = null;
    }
}

function destroyKronosFullChart() {
    if (activeKronosFullChart) {
        try {
            activeKronosFullChart.remove();
        } catch(e) {
            console.error("Error removing activeKronosFullChart:", e);
        }
        activeKronosFullChart = null;
    }
}

function destroyKronosBacktestChart() {
    if (activeKronosBacktestChart) {
        try {
            activeKronosBacktestChart.remove();
        } catch(e) {
            console.error("Error removing activeKronosBacktestChart:", e);
        }
        activeKronosBacktestChart = null;
    }
}

function renderKronosForecastPanel(data) {
    const section = document.getElementById('drawer-kronos-section');
    if (!section || !data || !data.forecast) return;
    section.style.display = 'block';

    const lastClose = data.last_close;
    const finalClose = data.forecast[data.forecast.length - 1].close;
    const movePct = ((finalClose - lastClose) / lastClose * 100).toFixed(2);
    const badge = document.getElementById('kronos-confidence-badge');
    if (badge) {
        badge.textContent = `${movePct >= 0 ? '▲' : '▼'} ${Math.abs(movePct)}% (${data.pred_len}D)`;
        badge.style.backgroundColor = movePct >= 0
            ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)';
        badge.style.color = movePct >= 0 ? '#10b981' : '#ef4444';
        badge.style.border = movePct >= 0
            ? '1px solid rgba(16,185,129,0.3)' : '1px solid rgba(239,68,68,0.3)';
    }

    const tbody = document.getElementById('drawer-kronos-tbody');
    if (tbody) {
        tbody.innerHTML = data.forecast.map(row => {
            const closeClass = row.close >= lastClose ? 'val-up' : 'val-down';
            const band = `₹${row.p10_close.toFixed(2)} – ₹${row.p90_close.toFixed(2)}`;
            return `
              <tr style="border-bottom:1px solid rgba(255,255,255,0.04);">
                <td style="text-align: left; padding: 4px;">${row.date}</td>
                <td style="text-align: right; padding: 4px;">₹${row.open.toFixed(2)}</td>
                <td style="text-align: right; padding: 4px;">₹${row.high.toFixed(2)}</td>
                <td style="text-align: right; padding: 4px;">₹${row.low.toFixed(2)}</td>
                <td class="${closeClass}" style="text-align: right; padding: 4px; font-weight:700;">₹${row.close.toFixed(2)}</td>
                <td style="text-align: right; padding: 4px;">${formatVolume(row.volume)}</td>
                <td style="text-align: right; padding: 4px; font-size:0.7rem; color:var(--color-text-secondary);">${band}</td>
              </tr>`;
        }).join('');
    }

    destroyKronosChart();
    const container = document.getElementById('drawer-kronos-chart');
    if (!container || typeof LightweightCharts === 'undefined') return;

    const currentTheme = document.body.getAttribute('data-theme') || 'dark';
    const isDark = currentTheme === 'dark';
    const chart = LightweightCharts.createChart(container, {
        width: container.clientWidth,
        height: 160,
        layout: {
            background: { color: 'transparent' },
            textColor: isDark ? '#94a3b8' : '#475569'
        },
        grid: {
            vertLines: { visible: false },
            horzLines: { color: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)' }
        },
        timeScale: { borderVisible: false },
        rightPriceScale: { borderVisible: false },
    });
    activeKronosChart = chart;

    const candleSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
        upColor: '#6366f1', downColor: '#a78bfa',
        borderUpColor: '#6366f1', borderDownColor: '#a78bfa',
        wickUpColor: '#6366f1', wickDownColor: '#a78bfa',
    });
    candleSeries.setData(data.forecast.map(r => ({
        time: r.date,
        open: r.open, high: r.high, low: r.low, close: r.close,
    })));

    const bandLow = chart.addSeries(LightweightCharts.AreaSeries, {
        lineColor: 'rgba(99,102,241,0.2)', topColor: 'rgba(99,102,241,0.05)',
        bottomColor: 'transparent', lineWidth: 1,
    });
    bandLow.setData(data.forecast.map(r => ({ time: r.date, value: r.p10_close })));

    const bandHigh = chart.addSeries(LightweightCharts.AreaSeries, {
        lineColor: 'rgba(99,102,241,0.2)', topColor: 'transparent',
        bottomColor: 'rgba(99,102,241,0.05)', lineWidth: 1,
    });
    bandHigh.setData(data.forecast.map(r => ({ time: r.date, value: r.p90_close })));

    chart.timeScale().fitContent();

    // Augment with EnsembleCast consensus line and conviction
    const ticker = data.ticker;
    const horizon = data.pred_len;

    // Reset conviction badge placeholder in the drawer to avoid stale state while fetching
    let drawerBadge = document.getElementById('drawer-ensemble-conviction');
    if (!drawerBadge) {
        drawerBadge = document.createElement('div');
        drawerBadge.id = 'drawer-ensemble-conviction';
        drawerBadge.style.marginTop = '0.5rem';
        const chartContainer = document.getElementById('drawer-kronos-chart');
        if (chartContainer) {
            const parent = chartContainer.parentNode;
            parent.insertBefore(drawerBadge, chartContainer.nextSibling);
        }
    }
    if (drawerBadge) {
        drawerBadge.className = 'conviction-badge conviction-loading';
        drawerBadge.innerHTML = '<span style="margin-right: 4px;">◌</span> Calculating ensemble…';
    }

    fetch('/api/ensemble_forecast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: ticker, horizon: horizon })
    })
    .then(res => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    })
    .then(ensData => {
        if (ensData && ensData.ensemble_path && activeKronosChart) {
            // Draw gold ensemble path on the drawer chart
            const ensembleSeries = activeKronosChart.addSeries(LightweightCharts.LineSeries, {
                color: '#fbbf24',
                lineWidth: 2,
                title: 'Ensemble'
            });
            const futureDates = generateFutureTradingDates(ensData.last_close_date, ensData.horizon);
            ensembleSeries.setData(
                ensData.ensemble_path.map((close, i) => ({ time: futureDates[i], value: close }))
            );

            // Add/update conviction badge in the drawer
            if (drawerBadge) {
                const ICONS = { HIGH: '🟢', MODERATE: '🟡', LOW: '🔴' };
                const LABELS = { HIGH: 'High Conviction', MODERATE: 'Moderate Conviction', LOW: 'Low Conviction ⚠️' };
                const conv = ensData.conviction || 'LOW';
                drawerBadge.className = `conviction-badge ${conv}`;
                drawerBadge.innerHTML = `<span style="margin-right: 4px;">${ICONS[conv] ?? '●'}</span> ${LABELS[conv] ?? conv}`;
            }
        } else {
            if (drawerBadge) {
                drawerBadge.className = 'conviction-badge';
                drawerBadge.innerHTML = '<span style="margin-right: 4px;">●</span> Ensemble unavailable';
            }
        }
    })
    .catch(err => {
        console.error('[EnsembleCast Drawer]', err);
        if (drawerBadge) {
            drawerBadge.className = 'conviction-badge';
            drawerBadge.innerHTML = '<span style="margin-right: 4px;">●</span> Ensemble unavailable';
        }
    });

    const backtestRow = document.getElementById('kronos-backtest-row');
    if (backtestRow) {
        backtestRow.style.display = 'none';
    }
        
        fetch(`/api/kronos-backtest?ticker=${encodeURIComponent(data.ticker)}`)
            .then(res => res.json())
            .then(bdata => {
                const badge = document.getElementById('kronos-mae-badge');
                if (badge && bdata.backtest_runs && bdata.backtest_runs.length > 0) {
                    const latest = bdata.backtest_runs[0];
                    badge.textContent = `Latest Accuracy: Dir ${latest.direction_accuracy}%, Hit Rate ${latest.band_hit_rate}%`;
                    badge.style.backgroundColor = latest.direction_accuracy >= 55 ? 'rgba(16,185,129,0.15)' : 'rgba(245,158,11,0.15)';
                    badge.style.color = latest.direction_accuracy >= 55 ? '#10b981' : '#f59e0b';
                } else if (badge) {
                    badge.textContent = 'No past backtest runs yet';
                    badge.style.backgroundColor = 'rgba(255,255,255,0.05)';
                    badge.style.color = 'var(--color-text-secondary)';
                }
            });
}

function renderAIForecastWorkspace(ticker) {
    // Decommissioned workspace view
}

function loadBacktestingMetrics(symbol) {
    const backtestSection = document.getElementById('kronos-backtest-section');
    const metricsContainer = document.getElementById('kronos-accuracy-metrics');
    if (!backtestSection || !metricsContainer) return;

    const btModeActive = document.querySelector('.bt-mode-btn.active');
    const isEnsembleBt = btModeActive && btModeActive.dataset.mode === 'ensemble';

    if (isEnsembleBt) {
        document.getElementById('ensembleBacktestTable').style.display = 'block';
        metricsContainer.style.display = 'none';
        backtestSection.style.display = 'block';
        const activeBtn = document.querySelector('.workspace-view#view-ai-forecast .kronos-len-btn.active');
        const horizon = activeBtn ? parseInt(activeBtn.dataset.len) : 10;
        loadEnsembleBacktest(symbol, horizon);
        return;
    }

    // Otherwise standard Kronos metrics
    document.getElementById('ensembleBacktestTable').style.display = 'none';
    metricsContainer.style.display = 'flex';

    fetch(`/api/kronos-backtest?ticker=${encodeURIComponent(symbol)}`)
        .then(res => res.json())
        .then(data => {
            if (data.error || !data.backtest_runs || data.backtest_runs.length === 0) {
                backtestSection.style.display = 'none';
                return;
            }

            backtestSection.style.display = 'block';
            const latest = data.backtest_runs[0];

            const dirColor = latest.direction_accuracy >= 55 ? '#10b981' : '#f59e0b';
            const hitColor = latest.band_hit_rate >= 70 ? '#10b981' : '#f59e0b';
            metricsContainer.innerHTML = `
                <div style="font-family: 'Outfit', sans-serif; font-weight: 600; font-size: 1rem; color: #fff; margin-bottom: 0.5rem;">Latest Model Performance</div>
                <div style="display:flex; justify-content:space-between; border-bottom: 1px solid rgba(255,255,255,0.05); padding-bottom: 0.4rem;">
                    <span style="color:var(--color-text-secondary); font-size: 0.85rem;">Directional Accuracy</span>
                    <span style="font-weight: 700; color:${dirColor};">${latest.direction_accuracy}%</span>
                </div>
                <div style="display:flex; justify-content:space-between; border-bottom: 1px solid rgba(255,255,255,0.05); padding-bottom: 0.4rem;">
                    <span style="color:var(--color-text-secondary); font-size: 0.85rem;">Band Hit Rate (P10-P90)</span>
                    <span style="font-weight: 700; color:${hitColor};">${latest.band_hit_rate}%</span>
                </div>
                <div style="display:flex; justify-content:space-between; border-bottom: 1px solid rgba(255,255,255,0.05); padding-bottom: 0.4rem;">
                    <span style="color:var(--color-text-secondary); font-size: 0.85rem;">Mean Absolute Error (MAE)</span>
                    <span style="font-weight: 700; color:#c084fc;">₹${latest.mae.toFixed(2)}</span>
                </div>
                <div style="display:flex; justify-content:space-between; padding-bottom: 0.4rem;">
                    <span style="color:var(--color-text-secondary); font-size: 0.85rem;">Mean Abs Pct Error (MAPE)</span>
                    <span style="font-weight: 700; color:#c084fc;">${latest.mape.toFixed(2)}%</span>
                </div>
                <div style="font-size:0.75rem; color:var(--color-text-muted); margin-top:0.5rem; line-height: 1.3;">
                    Based on ${latest.total_comparisons} matching daily candles since the forecast generated on ${new Date(latest.generated_at).toLocaleDateString()}.
                </div>
            `;

            destroyKronosBacktestChart();
            const bContainer = document.getElementById('kronos-backtest-chart');
            if (bContainer && typeof LightweightCharts !== 'undefined') {
                const currentTheme = document.body.getAttribute('data-theme') || 'dark';
                const isDark = currentTheme === 'dark';
                const chart = LightweightCharts.createChart(bContainer, {
                    width: bContainer.clientWidth,
                    height: 280,
                    layout: {
                        background: { color: 'transparent' },
                        textColor: isDark ? '#94a3b8' : '#475569'
                    },
                    grid: {
                        vertLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' },
                        horzLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' }
                    },
                    timeScale: { borderVisible: false },
                    rightPriceScale: { borderVisible: false },
                });
                activeKronosBacktestChart = chart;

                const fSeries = chart.addSeries(LightweightCharts.LineSeries, {
                    color: '#6366f1',
                    lineWidth: 2.5,
                    title: 'Forecast',
                });
                fSeries.setData(latest.comparison_points.map(p => ({
                    time: p.date,
                    value: p.forecast_close
                })));

                const aSeries = chart.addSeries(LightweightCharts.LineSeries, {
                    color: '#10b981',
                    lineWidth: 2.5,
                    title: 'Actual',
                });
                aSeries.setData(latest.comparison_points.map(p => ({
                    time: p.date,
                    value: p.actual_close
                })));

                const bLow = chart.addSeries(LightweightCharts.AreaSeries, {
                    lineColor: 'rgba(99,102,241,0.15)', topColor: 'rgba(99,102,241,0.03)',
                    bottomColor: 'transparent', lineWidth: 1,
                });
                bLow.setData(latest.comparison_points.map(p => ({ time: p.date, value: p.p10_close })));

                const bHigh = chart.addSeries(LightweightCharts.AreaSeries, {
                    lineColor: 'rgba(99,102,241,0.15)', topColor: 'transparent',
                    bottomColor: 'rgba(99,102,241,0.03)', lineWidth: 1,
                });
                bHigh.setData(latest.comparison_points.map(p => ({ time: p.date, value: p.p90_close })));

                chart.timeScale().fitContent();

                // Add resize listener support
                const resizeObserver = new ResizeObserver(entries => {
                    if (entries.length === 0 || !entries[0].contentRect) return;
                    const { width, height } = entries[0].contentRect;
                    chart.resize(width, height);
                });
                resizeObserver.observe(bContainer);
                bContainer.resizeObserver = resizeObserver;
            }
        })
        .catch(err => {
            console.error("Backtest loading error:", err);
        });
}

// Export to window
window.renderAIForecastWorkspace = renderAIForecastWorkspace;
window.renderKronosForecastPanel = renderKronosForecastPanel;
window.destroyKronosChart = destroyKronosChart;
window.destroyKronosFullChart = destroyKronosFullChart;
window.destroyKronosBacktestChart = destroyKronosBacktestChart;

// ── EnsembleCast (Multi-Model Forecast) Helpers ──

function generateFutureTradingDates(lastDate, n) {
  // If window.nseHolidays is loaded dynamically from the backend, use it.
  // Otherwise, use a static fallback set spanning 2026 and 2027.
  const staticFallback = new Set([
    '2026-01-26','2026-03-03','2026-03-19','2026-04-02',
    '2026-04-03','2026-04-14','2026-05-01','2026-08-15',
    '2026-10-02','2026-10-20','2026-11-25','2026-12-25',
    '2027-01-26','2027-03-24','2027-03-26','2027-04-14',
    '2027-05-01','2027-08-15','2027-10-02','2027-11-09',
    '2027-12-25'
  ]);
  const holidays = window.nseHolidays || staticFallback;
  
  const curYear = new Date(lastDate).getFullYear();
  if (curYear > 2027 && !window.nseHolidays) {
    console.warn(`[EnsembleCast] Current year is ${curYear} but trading holidays were not fetched dynamically. Using 2027 fallback.`);
  }

  const dates = [];
  const cur = new Date(lastDate);
  while (dates.length < n) {
    cur.setDate(cur.getDate() + 1);
    const dow = cur.getDay();
    const iso = cur.toISOString().slice(0, 10);
    if (dow !== 0 && dow !== 6 && !holidays.has(iso)) {
      dates.push(iso);
    }
  }
  return dates;
}

function renderEnsembleChart(data) {
  // Guard: chart must exist before we can add series
  if (!activeKronosFullChart) {
    console.warn('[EnsembleCast] renderEnsembleChart called but activeKronosFullChart is null — attempting to create chart');
    const container = document.getElementById('kronos-full-chart');
    if (!container || typeof LightweightCharts === 'undefined') {
      console.error('[EnsembleCast] Cannot create chart: container missing or LightweightCharts not loaded');
      return;
    }
    const isDark = (document.body.getAttribute('data-theme') || 'dark') === 'dark';
    const chart = LightweightCharts.createChart(container, {
      width: container.clientWidth,
      height: 380,
      layout: { background: { color: 'transparent' }, textColor: isDark ? '#94a3b8' : '#475569' },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' }
      },
      timeScale: { borderVisible: false },
      rightPriceScale: { borderVisible: false },
    });
    activeKronosFullChart = chart;
    const ro = new ResizeObserver(entries => {
      if (!entries[0]) return;
      chart.resize(entries[0].contentRect.width, entries[0].contentRect.height);
    });
    ro.observe(container);
    container.resizeObserver = ro;
  }

  const MODEL_COLORS = {
    kronos:  { color: 'rgba(124, 58, 237, 0.45)',  lineWidth: 1 },  // faint purple
    prophet: { color: 'rgba(234, 88,  12,  0.45)', lineWidth: 1 },  // faint orange
    arima:   { color: 'rgba(8,   145, 178, 0.45)', lineWidth: 1 },  // faint teal
  };
  const ENSEMBLE_STYLE = { color: '#fbbf24', lineWidth: 2.5 };      // gold bold path

  const showIndividual = document.getElementById('showIndividualModels')?.checked ?? false;

  // Generate future date labels aligned to the ensemble path
  const futureDates = generateFutureTradingDates(data.last_close_date, data.horizon);

  // Remove stale series from activeKronosFullChart
  Object.keys(activeEnsembleSeries).forEach(key => {
    if (activeEnsembleSeries[key] && activeKronosFullChart) {
      try { activeKronosFullChart.removeSeries(activeEnsembleSeries[key]); } catch (_) {}
    }
  });
  activeEnsembleSeries = {};

  // Draw individual model paths (toggled by checkbox)
  if (showIndividual && activeKronosFullChart) {
    Object.entries(data.model_paths).forEach(([modelName, path]) => {
      const style = MODEL_COLORS[modelName] || { color: '#888', lineWidth: 1 };
      const series = activeKronosFullChart.addSeries(LightweightCharts.LineSeries, {
        color: style.color,
        lineWidth: style.lineWidth,
        lineStyle: 2,   // dashed
        priceLineVisible: false,
        lastValueVisible: false,
      });
      series.setData(
        path.map((close, i) => ({ time: futureDates[i], value: close }))
      );
      activeEnsembleSeries[`${modelName}Series`] = series;
    });
  }

  // Draw bold ensemble path — final null check before calling
  if (!activeKronosFullChart) {
    console.error('[EnsembleCast] activeKronosFullChart still null after creation attempt — aborting chart draw');
    return;
  }
  const ensembleSeries = activeKronosFullChart.addSeries(LightweightCharts.LineSeries, {
    color: ENSEMBLE_STYLE.color,
    lineWidth: ENSEMBLE_STYLE.lineWidth,
    priceLineVisible: false,
    title: 'Ensemble',
  });
  ensembleSeries.setData(
    data.ensemble_path.map((close, i) => ({ time: futureDates[i], value: close }))
  );
  activeEnsembleSeries.ensembleSeries = ensembleSeries;
}

function renderConvictionBadge(conviction, divergenceScore) {
  const badge  = document.getElementById('convictionBadge');
  const icon   = document.getElementById('convictionIcon');
  const label  = document.getElementById('convictionLabel');
  if (!badge || !icon || !label) return;
  const ICONS  = { HIGH: '🟢', MODERATE: '🟡', LOW: '🔴', UNKNOWN: '⚪' };
  const LABELS = {
    HIGH:     `High Conviction  (divergence: ${(divergenceScore * 100).toFixed(1)}%)`,
    MODERATE: `Moderate Conviction  (divergence: ${(divergenceScore * 100).toFixed(1)}%)`,
    LOW:      `Low Conviction ⚠️  (divergence: ${(divergenceScore * 100).toFixed(1)}%)`,
    UNKNOWN:  `Unknown Conviction`
  };
  const key = conviction ?? 'UNKNOWN';
  badge.className = `conviction-badge ${key}`;
  icon.textContent  = ICONS[key]  ?? '●';
  label.textContent = LABELS[key] ?? key;
}

function renderModelWeightsBar(weights = {}) {
  const models = ['kronos', 'prophet', 'arima'];
  // Fallback to static weights if weights object is empty
  const w = (weights && Object.keys(weights).length > 0) ? weights : { kronos: 0.5, prophet: 0.3, arima: 0.2 };
  models.forEach(m => {
    const pct = Math.round((w[m] ?? 0) * 100);
    const seg = document.getElementById(`${m}WeightSeg`);
    const pctLabel = document.getElementById(`${m}WeightPct`);
    if (seg) seg.style.width  = `${pct}%`;
    if (pctLabel) pctLabel.textContent  = `${pct}%`;
  });
}

function renderAgreementMatrix(matrix = {}) {
  const MODELS = ['kronos', 'prophet', 'arima'];
  const tbody  = document.getElementById('agreementMatrixBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  MODELS.forEach(row => {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.textContent = row.charAt(0).toUpperCase() + row.slice(1);
    tr.appendChild(th);

    MODELS.forEach(col => {
      const td = document.createElement('td');
      if (row === col) {
        td.textContent = '—';
      } else {
        const key = [row, col].sort().join('_vs_');
        const val = matrix ? matrix[key] : null;
        if (val != null) {
          td.textContent = `${val}%`;
          td.className = val >= 75 ? 'agreement-cell-high'
                       : val >= 55 ? 'agreement-cell-medium'
                       :             'agreement-cell-low';
        } else {
          td.textContent = 'N/A';
        }
      }
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
}

async function loadEnsembleForecast(ticker, horizon = 10, useDynamicWeights = false) {
  const panel = document.getElementById('ensemblePanel');
  if (panel) panel.style.display = 'block';
  const convictionLabel = document.getElementById('convictionLabel');
  const convictionBadge = document.getElementById('convictionBadge');
  if (convictionLabel) convictionLabel.textContent = 'Calculating\u2026';
  if (convictionBadge) convictionBadge.className = 'conviction-badge conviction-loading';

  try {
    const res = await fetch('/api/ensemble_forecast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticker, horizon, use_dynamic_weights: useDynamicWeights })
    });
    let data;
    try {
      data = await res.json();
    } catch (e) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      throw e;
    }
    if (!res.ok || data.error) {
      throw new Error(data?.error || 'HTTP ' + res.status);
    }

    window.lastEnsembleData = data;

    destroyKronosFullChart();
    const container = document.getElementById('kronos-full-chart');

    // Defer to rAF so the panel is painted and container has a real offsetWidth
    requestAnimationFrame(() => {
      if (container && typeof LightweightCharts !== 'undefined') {
        const isDark = (document.body.getAttribute('data-theme') || 'dark') === 'dark';
        const chartWidth = container.offsetWidth || container.parentElement?.offsetWidth || 800;
        const chart = LightweightCharts.createChart(container, {
          width: chartWidth,
          height: 380,
          layout: {
            background: { color: 'transparent' },
            textColor: isDark ? '#94a3b8' : '#475569'
          },
          grid: {
            vertLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' },
            horzLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' }
          },
          timeScale: { borderVisible: false },
          rightPriceScale: { borderVisible: false }
        });
        activeKronosFullChart = chart;
        const ro = new ResizeObserver(entries => {
          if (!entries[0]) return;
          const { width, height } = entries[0].contentRect;
          if (width > 0) chart.resize(width, height);
        });
        ro.observe(container);
        container.resizeObserver = ro;
      }

      // Render Verdict Strip (Item 11.1)
      const closeValues = data.ensemble_path || [];
      const firstClose = data.last_close;
      const finalClose = closeValues[closeValues.length - 1];
      const returnPct = firstClose ? (((finalClose - firstClose) / firstClose) * 100) : 0;
      renderVerdictStrip(
          'ai-verdict-container',
          '⚡ Ensemble View',
          returnPct,
          'Consensus Conviction',
          data.conviction
      );

      renderEnsembleChart(data);
      renderConvictionBadge(data.conviction, data.divergence_score);
      renderModelWeightsBar(data.weights);
      renderAgreementMatrix(data.agreement_matrix);

      const tableWrap = document.getElementById('kronos-full-table-wrap');
      if (tableWrap) {
        const lastClose = data.last_close;
        const futureDates = generateFutureTradingDates(data.last_close_date, data.horizon);
        const rows = (data.ensemble_path || []).map((val, idx) => {
          const cls = val >= lastClose ? 'val-up' : 'val-down';
          const fmt = (arr) => (arr && arr[idx] != null) ? '\u20B9' + arr[idx].toFixed(2) : 'N/A';
          return '<tr style="border-bottom:1px solid rgba(255,255,255,0.05);">'
            + '<td style="padding:8px;">' + (futureDates[idx] || '') + '</td>'
            + '<td class="' + cls + '" style="text-align:right;padding:8px;font-weight:700;">\u20B9' + val.toFixed(2) + '</td>'
            + '<td style="text-align:right;padding:8px;color:var(--color-text-secondary);">' + fmt(data.model_paths.kronos) + '</td>'
            + '<td style="text-align:right;padding:8px;color:var(--color-text-secondary);">' + fmt(data.model_paths.prophet) + '</td>'
            + '<td style="text-align:right;padding:8px;color:var(--color-text-secondary);">' + fmt(data.model_paths.arima) + '</td>'
            + '</tr>';
        }).join('');
        tableWrap.innerHTML = '<table class="kronos-forecast-table" style="width:100%;border-collapse:collapse;font-size:0.85rem;margin-top:1rem;">'
          + '<thead><tr style="border-bottom:2px solid rgba(255,255,255,0.1);">'
          + '<th style="text-align:left;padding:8px;color:var(--color-text-muted);">Forecast Date</th>'
          + '<th style="text-align:right;padding:8px;color:var(--color-text-muted);">Ensemble Close</th>'
          + '<th style="text-align:right;padding:8px;color:var(--color-text-muted);">Kronos Close</th>'
          + '<th style="text-align:right;padding:8px;color:var(--color-text-muted);">Prophet Close</th>'
          + '<th style="text-align:right;padding:8px;color:var(--color-text-muted);">ARIMA Close</th>'
          + '</tr></thead><tbody>' + rows + '</tbody></table>';
      }

      loadBacktestingMetrics(ticker);
    });

  } catch (err) {
    if (convictionLabel) convictionLabel.textContent = 'Ensemble unavailable';
    if (convictionBadge) convictionBadge.className = 'conviction-badge';
    const convictionIcon = document.getElementById('convictionIcon');
    if (convictionIcon) convictionIcon.textContent = '⚠️';
    console.error('[EnsembleCast]', err);
  }
}


async function loadEnsembleBacktest(ticker, horizon = 10) {
  try {
    const res = await fetch(`/api/ensemble-backtest?ticker=${ticker}&horizon=${horizon}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    
    // Cache backtest data for toggle checkbox
    window.lastEnsembleBacktestData = data;

    renderBacktestComparisonTable(data.per_model_metrics);
    renderEnsembleBacktestChart(data);
  } catch (err) {
    console.error('[EnsembleCast Backtest]', err);
  }
}

function renderBacktestComparisonTable(metrics) {
  const tbody = document.getElementById('btComparisonBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const BT_MODEL_LABELS = {
    kronos: 'Kronos',
    prophet: 'Prophet',
    arima: 'ARIMA',
    ensemble: '⚡ Ensemble'
  };

  const ORDER = ['kronos', 'prophet', 'arima', 'ensemble'];
  ORDER.forEach(name => {
    const m = metrics[name];
    if (!m) return;
    const tr = document.createElement('tr');
    if (name === 'ensemble') tr.classList.add('ensemble-row');
    tr.innerHTML = `
      <td>${BT_MODEL_LABELS[name] ?? name}</td>
      <td>${m.mae}</td>
      <td>${m.mape}%</td>
      <td>${m.direction_accuracy}%</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderEnsembleBacktestChart(data) {
    destroyKronosBacktestChart();
    const container = document.getElementById('kronos-backtest-chart');
    if (!container || typeof LightweightCharts === 'undefined') return;

    const currentTheme = document.body.getAttribute('data-theme') || 'dark';
    const isDark = currentTheme === 'dark';
    const chart = LightweightCharts.createChart(container, {
        width: container.clientWidth,
        height: 280,
        layout: {
            background: { color: 'transparent' },
            textColor: isDark ? '#94a3b8' : '#475569'
        },
        grid: {
            vertLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' },
            horzLines: { color: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)' }
        },
        timeScale: { borderVisible: false },
        rightPriceScale: { borderVisible: false },
    });
    activeKronosBacktestChart = chart;

    // Actual series (green)
    const actualSeries = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#10b981',
        lineWidth: 2.5,
        title: 'Actual',
    });
    actualSeries.setData(data.comparison_points.map(pt => ({
        time: pt.date,
        value: pt.actual
    })));

    // Ensemble series (gold)
    const ensembleSeries = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#fbbf24',
        lineWidth: 2.5,
        title: 'Ensemble',
    });
    ensembleSeries.setData(data.comparison_points.map(pt => ({
        time: pt.date,
        value: pt.ensemble
    })));

    // Individual models faint dashed lines if present
    const showIndividual = document.getElementById('showIndividualModels')?.checked ?? false;
    if (showIndividual) {
        const MODEL_COLORS = {
            kronos: 'rgba(124, 58, 237, 0.45)',
            prophet: 'rgba(234, 88, 12, 0.45)',
            arima: 'rgba(8, 145, 178, 0.45)'
        };
        ['kronos', 'prophet', 'arima'].forEach(model => {
            const path = data.comparison_points.map(pt => pt[model] ? { time: pt.date, value: pt[model] } : null).filter(x => x !== null);
            if (path.length > 0) {
                const s = chart.addSeries(LightweightCharts.LineSeries, {
                    color: MODEL_COLORS[model],
                    lineWidth: 1,
                    lineStyle: 2, // dashed
                    title: model.toUpperCase()
                });
                s.setData(path);
            }
        });
    }

    chart.timeScale().fitContent();

    const resizeObserver = new ResizeObserver(entries => {
        if (entries.length === 0 || !entries[0].contentRect) return;
        const { width, height } = entries[0].contentRect;
        chart.resize(width, height);
    });
    resizeObserver.observe(container);
    container.resizeObserver = resizeObserver;
}

window.loadEnsembleForecast = loadEnsembleForecast;
window.loadEnsembleBacktest = loadEnsembleBacktest;
window.renderEnsembleChart = renderEnsembleChart;
window.renderEnsembleBacktestChart = renderEnsembleBacktestChart;
window.generateFutureTradingDates = generateFutureTradingDates;

// -----------------------------------------------------------------------------
// Phase 4: R:R Auto-Screener Logic (FEAT-005)
// -----------------------------------------------------------------------------

let rrSetupsData = [];
let rrSortField = 'rr_ratio';
let rrSortOrder = 'desc';
let rrShowAll = false;

function sortRRSetupsList(list) {
  return [...list].sort((a, b) => {
    const valA = a[rrSortField];
    const valB = b[rrSortField];
    if (valA === undefined || valA === null) return 1;
    if (valB === undefined || valB === null) return -1;
    if (typeof valA === 'string') {
      return rrSortOrder === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
    }
    return rrSortOrder === 'asc' ? valA - valB : valB - valA;
  });
}

function syncRRHeaderSortIndicators() {
  document.querySelectorAll('#rr-table thead th[data-rr-sort]').forEach(th => {
    th.classList.remove('sort-asc', 'sort-desc');
    if (th.dataset.rrSort === rrSortField) {
      th.classList.add(rrSortOrder === 'asc' ? 'sort-asc' : 'sort-desc');
    }
  });
}

function updateRRSummaryAndToggle() {
  const minRR = parseFloat(document.getElementById('rr-min-input')?.value) || 2.5;
  const totalCount = rrSetupsData.length;
  const shownCount = rrShowAll ? totalCount : Math.min(totalCount, 20);
  const summary = document.getElementById('rr-result-summary');
  if (summary) {
    if (totalCount > 0) {
      summary.textContent = totalCount > 20 && !rrShowAll
        ? `Showing Top 20 of ${totalCount} setups (≥${minRR}:1 R:R)`
        : `${shownCount} setup${shownCount === 1 ? '' : 's'} pass ≥${minRR}:1 R:R`;
      summary.style.color = 'var(--accent-green)';
    } else {
      summary.textContent = `No setups pass ≥${minRR}:1 R:R`;
      summary.style.color = 'var(--color-text-muted)';
    }
  }

  const toggleBtn = document.getElementById('btn-rr-toggle-all');
  if (toggleBtn) {
    if (totalCount > 20) {
      toggleBtn.style.display = 'inline-flex';
      toggleBtn.textContent = rrShowAll ? 'Show Top 20' : `Show All (${totalCount})`;
    } else {
      toggleBtn.style.display = 'none';
    }
  }
}

function computeRRSetups(stocks, params) {
  const {
    minRR       = 2.5,
    atrMult     = 1.5,
    targetExt   = 10.0,
    maxRiskPct  = 7.0,
    minSwing    = 5,
    minRvol     = 0.8,
  } = params;

  const results = [];

  for (const s of stocks) {
    const close     = parseFloat(s.close);
    const atrPct    = parseFloat(s.atr_pct);
    const high52w   = parseFloat(s.price_52_week_high);
    const swingscore = parseFloat(s.swingscore) || 0;
    const rvol      = parseFloat(s.relative_volume) || 0;

    // Quality gates
    if (!close || !atrPct || !high52w) continue;
    if (swingscore < minSwing)         continue;
    if (rvol < minRvol)                continue;

    const atrAbs = close * (atrPct / 100);
    const isBreakout = ['Breakout Ready', 'Sector Leader'].includes(s.setupLabel);

    // Entry
    const entry = isBreakout ? high52w * 1.005 : close;

    // Stop — ATR-based with low structural refinement
    const dayLow = parseFloat(s.day_low) || parseFloat(s.low) || (entry - atrAbs * atrMult);
    const atrStop = entry - (atrMult * atrAbs);
    const structStop = (entry - dayLow) < atrAbs ? dayLow * 0.999 : atrStop;
    const stop = Math.max(structStop, entry * 0.85); // 15% floor

    const risk = entry - stop;
    if (risk <= 0) continue;

    const riskPct = (risk / entry) * 100;
    if (riskPct > maxRiskPct) continue;

    // Target
    const breakoutTarget = high52w * (1 + targetExt / 100);
    const atrTarget      = entry + (minRR * risk);  // fallback: exactly at min_rr
    const target = isBreakout
      ? Math.max(breakoutTarget, atrTarget)
      : atrTarget;

    const reward = target - entry;
    if (reward <= 0) continue;

    const rr = reward / risk;
    if (rr < minRR) continue;

    results.push({
      ...s,
      rr_entry:   parseFloat(entry.toFixed(2)),
      rr_stop:    parseFloat(stop.toFixed(2)),
      rr_target:  parseFloat(target.toFixed(2)),
      rr_risk:    parseFloat(risk.toFixed(2)),
      rr_reward:  parseFloat(reward.toFixed(2)),
      rr_ratio:   parseFloat(rr.toFixed(2)),
      rr_risk_pct: parseFloat(riskPct.toFixed(2)),
      rr_method:  isBreakout ? '52w_breakout' : 'atr_projection',
    });
  }

  return sortRRSetupsList(results);
}

function renderRRTable(setups) {
    const table = document.getElementById('rr-table');
    const tbody = document.getElementById('rr-table-body');
    const emptyState = document.getElementById('rr-setups-empty');

    if (!tbody || !table) return;

    tbody.innerHTML = '';

    if (setups.length === 0) {
        table.style.display = 'none';
        if (emptyState) {
            emptyState.style.display = 'block';
            if (!stocksData || stocksData.length === 0) {
                emptyState.querySelector('span').textContent = 'Run a scan first to fetch market listings.';
            } else {
                emptyState.querySelector('span').textContent = 'No setups meet the current R:R and Screener filters. Try lowering Min R:R or resetting filters.';
            }
        }
        return;
    }

    if (emptyState) emptyState.style.display = 'none';
    table.style.display = 'table';

    const sortedSetups = sortRRSetupsList(setups);
    const visibleSetups = rrShowAll ? sortedSetups : sortedSetups.slice(0, 20);
    syncRRHeaderSortIndicators();
    updateRRSummaryAndToggle();

    let html = '';
    visibleSetups.forEach(stock => {
        let rrClass = '';
        if (stock.rr_ratio >= 3.0) {
            rrClass = 'rr-gold';
        } else if (stock.rr_ratio >= 2.5) {
            rrClass = 'rr-green';
        }

        const methodClass = stock.rr_method === '52w_breakout' ? 'rr-method-breakout' : 'rr-method-atr';
        const methodLabel = stock.rr_method === '52w_breakout' ? 'Breakout' : 'ATR Proj';
        const entryStyle = stock.rr_method === '52w_breakout' ? 'color: var(--accent-green); font-weight: 700;' : 'color: var(--color-text-secondary);';

        const label = stock.setupLabel || 'Early Watch';
        const setupPillHtml = makeSetupPill(label, stock.setupConfidence || 0, stock.setupTags || []);

        const swingScore = stock.swingscore != null ? stock.swingscore : 0;
        const swingBand = stock.swingband || 'weak';
        const swingBadgeClass = 'badge-swing-' + swingBand;
        const rvol = parseFloat(stock.relative_volume) || 0;

        html += `
            <tr onclick="openTradeDrawerFromRR('${stock.clean_ticker}')">
                <td class="ticker-col" data-column="ticker">
                    <span class="ticker-box">${escapeHtml(stock.clean_ticker)}</span>
                </td>
                <td class="text-center" data-column="setupLabel">
                    ${setupPillHtml}
                </td>
                <td class="text-right" style="${entryStyle}">₹${stock.rr_entry.toFixed(2)}</td>
                <td class="text-right" style="color: var(--accent-red); font-weight: 600;">₹${stock.rr_stop.toFixed(2)} <span style="font-size:0.75rem; color: var(--color-text-muted);">(${stock.rr_risk_pct.toFixed(1)}%)</span></td>
                <td class="text-right" style="color: var(--accent-green); font-weight: 600;">₹${stock.rr_target.toFixed(2)}</td>
                <td class="text-right">₹${stock.rr_risk.toFixed(2)}</td>
                <td class="text-right">₹${stock.rr_reward.toFixed(2)}</td>
                <td class="text-center ${rrClass}" style="font-size: 0.95rem;">${stock.rr_ratio.toFixed(2)}x</td>
                <td class="text-center">
                    <span class="rr-method-badge ${methodClass}">${methodLabel}</span>
                </td>
                <td class="text-center" data-column="swingscore">
                    <span class="badge ${swingBadgeClass}" style="padding: 0.25rem 0.55rem; font-size: 0.74rem; font-weight:700;">${swingScore} (${swingBand.toUpperCase()})</span>
                </td>
                <td class="text-right" style="font-weight: 600;">${rvol.toFixed(2)}x</td>
                <td class="text-center" onclick="event.stopPropagation();">
                    <div style="display:inline-flex; align-items:center; gap:0.25rem;">
                        <button class="btn-add-watchlist-table" onclick="openTradingView('${stock.clean_ticker}', event)" title="Open Chart">
                            <i data-lucide="line-chart" style="width: 14px; height: 14px;"></i>
                        </button>
                        <button class="btn-add-watchlist-table" onclick="addToWatchlist('${stock.clean_ticker}', event)" title="Add to Watchlist">
                            <i data-lucide="plus" style="width: 14px; height: 14px;"></i>
                        </button>
                        <button class="btn-table-chart" onclick="openTradeDrawerFromRR('${stock.clean_ticker}')">
                            Analyse
                        </button>
                    </div>
                </td>
            </tr>
        `;
    });

    tbody.innerHTML = html;
    window.initIcons(tbody);
}

function runRRScreen() {
    const minRR = parseFloat(document.getElementById('rr-min-input')?.value) || 2.5;
    const atrMult = parseFloat(document.getElementById('rr-atr-mult')?.value) || 1.5;
    const targetExt = parseFloat(document.getElementById('rr-target-ext')?.value) || 10.0;
    const maxRiskPct = parseFloat(document.getElementById('rr-max-risk')?.value) || 7.0;
    const minSwing = parseFloat(document.getElementById('rr-min-swing')?.value) || 5;

    const params = {
        minRR,
        atrMult,
        targetExt,
        maxRiskPct,
        minSwing,
        minRvol: 0.8
    };

    safeStorage.setItem('rr_screen_prefs', JSON.stringify(params));

    // Inherit ALL active Screener filters (Stage, Setup, RS, Delivery %, Sector, Search, etc.)
    const filterState = getActiveScreenerFilterState();
    const targetStocks = (stocksData || []).filter(stock => matchesScreenerFilters(stock, filterState));

    rrSetupsData = computeRRSetups(targetStocks, params);

    const countBadge = document.getElementById('rr-setups-count');
    if (countBadge) {
        countBadge.textContent = rrSetupsData.length;
        countBadge.style.display = rrSetupsData.length > 0 ? 'inline-flex' : 'none';
    }

    updateRRSummaryAndToggle();
    renderRRTable(rrSetupsData);
}

document.addEventListener('DOMContentLoaded', () => {
    const toggleAllBtn = document.getElementById('btn-rr-toggle-all');
    if (toggleAllBtn) {
        toggleAllBtn.addEventListener('click', () => {
            rrShowAll = !rrShowAll;
            renderRRTable(rrSetupsData);
        });
    }

    document.querySelectorAll('#rr-table thead th[data-rr-sort]').forEach(th => {
        const triggerSort = () => {
            const field = th.dataset.rrSort;
            if (!field) return;
            if (rrSortField === field) {
                rrSortOrder = rrSortOrder === 'desc' ? 'asc' : 'desc';
            } else {
                rrSortField = field;
                rrSortOrder = 'desc';
            }
            syncQuickFilterRail(getActiveScreenerFilterState());
            renderRRTable(rrSetupsData);
        };
        th.addEventListener('click', triggerSort);
        th.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                triggerSort();
            }
        });
    });
});

function openTradeDrawerFromRR(ticker) {
    const stock = rrSetupsData.find(s => s.clean_ticker === ticker) || (stocksData && stocksData.find(s => s.clean_ticker === ticker));
    if (!stock) return;
    
    // Open the drawer as normal
    openTradeDrawer(stock.clean_ticker);
    
    // Pre-fill the Risk Calculator fields if we have R:R values computed
    if (stock.rr_entry !== undefined) {
        setTimeout(() => {
            const entryEl = document.getElementById('drawer-entry-input');
            const stopEl = document.getElementById('drawer-stop-input');
            
            if (entryEl) entryEl.value = stock.rr_entry;
            if (stopEl) stopEl.value = stock.rr_stop;
            
            // Trigger recalculation
            const calcEvent = new Event('input', { bubbles: true });
            if (entryEl) entryEl.dispatchEvent(calcEvent);
        }, 300);
    }
}

function restoreRRPrefs() {
    const saved = safeStorage.getItem('rr_screen_prefs');
    if (saved) {
        try {
            const params = JSON.parse(saved);
            if (params.minRR !== undefined && document.getElementById('rr-min-input')) {
                document.getElementById('rr-min-input').value = params.minRR;
            }
            if (params.atrMult !== undefined && document.getElementById('rr-atr-mult')) {
                document.getElementById('rr-atr-mult').value = params.atrMult;
            }
            if (params.targetExt !== undefined && document.getElementById('rr-target-ext')) {
                document.getElementById('rr-target-ext').value = params.targetExt;
            }
            if (params.maxRiskPct !== undefined && document.getElementById('rr-max-risk')) {
                document.getElementById('rr-max-risk').value = params.maxRiskPct;
            }
            if (params.minSwing !== undefined && document.getElementById('rr-min-swing')) {
                document.getElementById('rr-min-swing').value = params.minSwing;
            }
        } catch(e) {
            console.error("Error restoring R:R screen preferences:", e);
        }
    }
}

// Expose functions to window
window.computeRRSetups = computeRRSetups;
window.renderRRTable = renderRRTable;
window.runRRScreen = runRRScreen;
window.openTradeDrawerFromRR = openTradeDrawerFromRR;
window.restoreRRPrefs = restoreRRPrefs;

// Actionable RRG Rotation Sidebar & Cross-Workspace Helpers moved to static/js/rrg.js

// ---------- IPO Momentum Tab Controllers moved to static/js/ipo.js ----------


// Verdict strip threshold: % move required to classify as Bullish or Bearish
const VERDICT_THRESHOLD_PCT = 1.5;

// Shared helper to render AI and Ensemble verdict strips
function renderVerdictStrip(containerId, label, returnPct, confidenceLabel, confidenceValue) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const direction = returnPct > VERDICT_THRESHOLD_PCT ? 'Bullish' : returnPct < -VERDICT_THRESHOLD_PCT ? 'Bearish' : 'Neutral';
    const cls = returnPct > VERDICT_THRESHOLD_PCT ? 'ai-verdict--bullish' : returnPct < -VERDICT_THRESHOLD_PCT ? 'ai-verdict--bearish' : 'ai-verdict--neutral';
    
    el.innerHTML = `
        <div class="ai-verdict-strip ${cls}" style="display: flex; gap: 1.5rem; padding: 0.6rem 1rem; border-radius: 6px; font-size: 0.85rem; font-weight: 600; align-items: center;">
            <span class="verdict-label" style="font-family: var(--font-display); font-size: 0.9rem; text-transform: uppercase;">${label}: ${direction}</span>
            <span class="verdict-move">Expected Move: ${returnPct > 0 ? '+' : ''}${returnPct.toFixed(1)}%</span>
            <span class="verdict-conf">${confidenceLabel}: ${confidenceValue}</span>
        </div>
    `;
}


// (Episodic Pivot Screener logic moved to static/js/ep.js)

// Function to show/hide fundamental analysis sections based on active tab
function updateFundamentalSectionsVisibility() {
    const valuationSection = document.getElementById('drawer-valuation-deep-dive');
    const qualitySection = document.getElementById('drawer-quality-trends-analysis');
    const growthSection = document.getElementById('drawer-growth-momentum-signals');

    if (!valuationSection || !qualitySection || !growthSection) return;

    // Populate all three sections with data if stock is available
    if (window.currentTradeStock) {
        const valContent = valuationSection.querySelector('.drawer-section-content');
        if (valContent) {
            valContent.innerHTML = generateValuationMetricsHTML(window.currentTradeStock);
            
            // Bind the Deep Dive AI button click event listener!
            const deepDiveBtn = valContent.querySelector('#btn-deep-dive-ai');
            if (deepDiveBtn) {
                deepDiveBtn.addEventListener('click', triggerDeepDiveAI);
            }
            if (window.lucide && typeof window.lucide.createIcons === 'function') {
                window.lucide.createIcons();
            }
        }
        const qualContent = qualitySection.querySelector('.drawer-section-content');
        if (qualContent) {
            qualContent.innerHTML = generateQualityMetricsHTML(window.currentTradeStock);
        }
        const growthContent = growthSection.querySelector('.drawer-section-content');
        if (growthContent) {
            growthContent.innerHTML = generateGrowthMetricsHTML(window.currentTradeStock);
        }
    }

    // Keep all three deep-dive sections accessible in Trade Drawer
    valuationSection.setAttribute('open', '');
    qualitySection.setAttribute('open', '');
    growthSection.setAttribute('open', '');
}

// Function to trigger Deep Dive AI Fundamental analysis via backend NIM endpoint
function triggerDeepDiveAI() {
    const stock = window.currentTradeStock;
    if (!stock) return;
    
    const deepDiveBtn = document.getElementById('btn-deep-dive-ai');
    const card = document.getElementById('deep-dive-ai-card');
    
    if (!deepDiveBtn || !card) return;
    
    deepDiveBtn.disabled = true;
    deepDiveBtn.innerHTML = '<span style="display:inline-block; animation:spin 1s linear infinite; margin-right: 4px;">⏳</span> Analyzing...';
    
    // Ingest metrics as required by the spec
    const metrics = {
        ticker: stock.clean_ticker || stock.name,
        sector: stock.sector,
        pe_ratio: stock.pe_ratio,
        earnings_yield: stock.earnings_yield,
        peg_ratio: stock.peg_ratio,
        ev_ebitda: stock.ev_ebitda,
        pb_ratio: stock.pb_ratio,
        price_sales_ratio: stock.price_sales_ratio,
        graham_multiplier: stock.graham_multiplier,
        fcf_yield: stock.fcf_yield,
        div_yield: stock.div_yield,
        roe: stock.roe,
        roce: stock.roce,
        roa: stock.roa,
        gross_margin: stock.gross_margin,
        ebitda_margin: stock.ebitda_margin,
        cfo_ebitda: stock.cfo_ebitda,
        cfo_pat: stock.cfo_pat,
        current_ratio: stock.current_ratio,
        quick_ratio: stock.quick_ratio,
        debt_to_equity: stock.debt_to_equity,
        asset_turnover: stock.asset_turnover,
        financial_leverage: stock.financial_leverage,
        revenue_growth_qoq: stock.revenue_growth_qoq,
        revenue_growth_yoy: stock.revenue_growth_yoy,
        revenue_growth_5y: stock.revenue_growth_5y,
        profit_growth: stock.profit_growth,
        ebitda_cagr_3y: stock.ebitda_cagr_3y,
        net_income_cagr_5y: stock.net_income_cagr_5y,
        operating_leverage: stock.operating_leverage,
        order_growth: stock.order_growth
    };
    
    fetch('/api/v1/analyze/fundamentals', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ metrics: metrics })
    })
    .then(res => res.json())
    .then(data => {
        if (data.error) {
            if (typeof showToast === 'function') showToast(`Analysis failed: ${data.error}`, 'error');
            return;
        }
        
        // Cache on the active stock object
        stock.ai_fundamental_analysis = data;
        
        // Display details
        displayDeepDiveAIResult(data);
    })
    .catch(err => {
        console.error('Error in deep dive fundamental AI analysis:', err);
        if (typeof showToast === 'function') showToast('Network error during AI analysis', 'error');
    })
    .finally(() => {
        deepDiveBtn.disabled = false;
        deepDiveBtn.innerHTML = '<i data-lucide="cpu" style="width: 14px; height: 14px;"></i> Deep Dive AI';
        // Parse Lucide icons in the generated content
        if (window.lucide && typeof window.lucide.createIcons === 'function') {
            window.lucide.createIcons();
        }
    });
}

function displayDeepDiveAIResult(data) {
    const card = document.getElementById('deep-dive-ai-card');
    const verdictEl = document.getElementById('deep-dive-ai-verdict');
    const scoreEl = document.getElementById('deep-dive-ai-score-badge');
    const summaryEl = document.getElementById('deep-dive-ai-summary');
    
    if (!card || !verdictEl || !scoreEl || !summaryEl) return;
    
    const v = (data.verdict || 'UNKNOWN').toUpperCase();
    verdictEl.textContent = data.verdict || 'UNKNOWN';
    scoreEl.textContent = `Score: ${data.score || 0}/100`;
    summaryEl.textContent = data.summary || 'No thesis summary returned.';
    
    // Style card and verdict based on classification
    if (v === 'UNDERVALUED' || v === 'GARP') {
        card.style.background = 'rgba(16, 185, 129, 0.04)';
        card.style.borderColor = 'rgba(16, 185, 129, 0.2)';
        verdictEl.style.color = '#34d399';
    } else if (v === 'FAIRLY_VALUED') {
        card.style.background = 'rgba(245, 158, 11, 0.04)';
        card.style.borderColor = 'rgba(245, 158, 11, 0.2)';
        verdictEl.style.color = '#fbbf24';
    } else {
        card.style.background = 'rgba(239, 68, 68, 0.04)';
        card.style.borderColor = 'rgba(239, 68, 68, 0.2)';
        verdictEl.style.color = '#f87171';
    }
    
    card.classList.remove('hidden');
}

// Generate HTML for Valuation Deep Dive metrics
function generateValuationMetricsHTML(stock) {
    if (!stock) {
        return `<p style="color:var(--color-text-muted); font-size:0.82rem; padding:0.8rem 0; text-align:center;">
            Valuation data unavailable for this stock.
        </p>`;
    }

    const peRatio = stock.pe_ratio || stock.price_earnings_ttm;
    const earningsYield = (stock.earnings_yield !== undefined && stock.earnings_yield !== null && !isNaN(stock.earnings_yield)) ? stock.earnings_yield : (peRatio > 0 ? parseFloat((100.0 / peRatio).toFixed(2)) : null);
    const pegRatio = stock.peg_ratio;
    const evEbitda = stock.ev_ebitda || stock.enterprise_value_ebitda_ttm;
    const pbRatio = stock.pb_ratio || stock.price_book_fq;
    const psRatio = stock.price_sales_ratio || stock.ps_ratio;
    const grahamMultiplier = (stock.graham_multiplier !== undefined && stock.graham_multiplier !== null && !isNaN(stock.graham_multiplier)) ? stock.graham_multiplier : (peRatio && pbRatio ? parseFloat((peRatio * pbRatio).toFixed(2)) : null);
    const fcfYield = stock.fcf_yield;
    const divYield = stock.div_yield || stock.dividends_yield;

    const formatVal = (val, suffix = '', precision = 2) => {
        if (val === undefined || val === null || isNaN(val)) return '—';
        return val.toFixed(precision) + suffix;
    };

    // Helper to get CSS classes based on condition
    const getPEClass = (pe) => {
        if (pe === null || pe === undefined || isNaN(pe) || pe <= 0) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (pe < 15) return { val: 'metric-value-positive', trend: 'trend-up' };
        if (pe >= 40) return { val: 'metric-value-negative', trend: 'trend-down' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getEYClass = (ey) => {
        if (ey === null || ey === undefined || isNaN(ey)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (ey > 6.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getPEGClass = (peg) => {
        if (peg === null || peg === undefined || isNaN(peg)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (peg > 0 && peg < 1.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        if (peg >= 1.0 || peg <= 0) return { val: 'metric-value-negative', trend: 'trend-down' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getEVClass = (ev) => {
        if (ev === null || ev === undefined || isNaN(ev)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (ev < 10.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        if (ev >= 20.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getPBClass = (pb) => {
        if (pb === null || pb === undefined || isNaN(pb)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (pb < 1.5) return { val: 'metric-value-positive', trend: 'trend-up' };
        if (pb >= 5.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getPSClass = (ps) => {
        if (ps === null || ps === undefined || isNaN(ps)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (ps < 2.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getGrahamClass = (gm) => {
        if (gm === null || gm === undefined || isNaN(gm)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (gm < 22.5) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getFCFClass = (fcf) => {
        if (fcf === null || fcf === undefined || isNaN(fcf)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (fcf > 5.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getDivClass = (div) => {
        if (div === null || div === undefined || isNaN(div)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (div > 1.5) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const cPE = getPEClass(peRatio);
    const cEY = getEYClass(earningsYield);
    const cPEG = getPEGClass(pegRatio);
    const cEV = getEVClass(evEbitda);
    const cPB = getPBClass(pbRatio);
    const cPS = getPSClass(psRatio);
    const cGM = getGrahamClass(grahamMultiplier);
    const cFCF = getFCFClass(fcfYield);
    const cDiv = getDivClass(divYield);

    return `
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">P/E Ratio</span>
                <span class="metric-help" title="Price to Earnings ratio. Lower is cheaper.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cPE.val}">${formatVal(peRatio)}</span>
                <span class="metric-value-trend ${cPE.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Earnings Yield</span>
                <span class="metric-help" title="Earnings per share divided by price. Higher is better.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cEY.val}">${formatVal(earningsYield, '%')}</span>
                <span class="metric-value-trend ${cEY.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">PEG Ratio</span>
                <span class="metric-help" title="Price/Earnings to Growth ratio. &lt;1.0 is undervalued.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cPEG.val}">${formatVal(pegRatio)}</span>
                <span class="metric-value-trend ${cPEG.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">EV/EBITDA</span>
                <span class="metric-help" title="Enterprise Value to EBITDA. Lower is cheaper.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cEV.val}">${formatVal(evEbitda)}</span>
                <span class="metric-value-trend ${cEV.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Price / Book (P/B)</span>
                <span class="metric-help" title="Price per share divided by Book Value per share.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cPB.val}">${formatVal(pbRatio)}</span>
                <span class="metric-value-trend ${cPB.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Price / Sales (P/S)</span>
                <span class="metric-help" title="Price per share divided by Sales per share.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cPS.val}">${formatVal(psRatio)}</span>
                <span class="metric-value-trend ${cPS.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Graham Multiplier</span>
                <span class="metric-help" title="P/E multiplied by P/B. Highly defensive if &lt; 22.5.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cGM.val}">${formatVal(grahamMultiplier)}</span>
                <span class="metric-value-trend ${cGM.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">FCF Yield (Buyback Proxy)</span>
                <span class="metric-help" title="Free Cash Flow divided by Market Cap.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cFCF.val}">${formatVal(fcfYield, '%')}</span>
                <span class="metric-value-trend ${cFCF.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Dividend Yield</span>
                <span class="metric-help" title="Dividend per share divided by price.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cDiv.val}">${formatVal(divYield, '%')}</span>
                <span class="metric-value-trend ${cDiv.trend}"></span>
            </div>
        </div>
        ${getAIAnalysisCacheHTML(stock)}
    `;
}

// Stored cache checker for Deep Dive AI
function getAIAnalysisCacheHTML(stock) {
    const hasCachedAnalysis = stock.ai_fundamental_analysis !== undefined && stock.ai_fundamental_analysis !== null;
    const cache = stock.ai_fundamental_analysis || {};
    const cachedVerdict = cache.verdict || '';
    const cachedScore = cache.score || 0;
    const cachedSummary = cache.summary || '';
    
    let cardClass = hasCachedAnalysis ? '' : 'hidden';
    let cardBackground = 'rgba(255,255,255,0.02)';
    let cardBorderColor = 'rgba(255,255,255,0.06)';
    let verdictColor = 'var(--color-text-primary)';
    
    if (hasCachedAnalysis) {
        const v = cachedVerdict.toUpperCase();
        if (v === 'UNDERVALUED' || v === 'GARP') {
            cardBackground = 'rgba(16, 185, 129, 0.04)';
            cardBorderColor = 'rgba(16, 185, 129, 0.2)';
            verdictColor = '#34d399';
        } else if (v === 'FAIRLY_VALUED') {
            cardBackground = 'rgba(245, 158, 11, 0.04)';
            cardBorderColor = 'rgba(245, 158, 11, 0.2)';
            verdictColor = '#fbbf24';
        } else {
            cardBackground = 'rgba(239, 68, 68, 0.04)';
            cardBorderColor = 'rgba(239, 68, 68, 0.2)';
            verdictColor = '#f87171';
        }
    }
    
    return `
        <div style="display: flex; justify-content: space-between; align-items: center; margin-top: var(--space-4); margin-bottom: var(--space-3); border-top: 1px solid rgba(255,255,255,0.06); padding-top: 1rem;">
            <span style="font-size: 0.9rem; font-weight: 600; color: var(--color-text-secondary);">Relative Metrics</span>
            <button id="btn-deep-dive-ai" class="btn-prism-depth" title="Run AI Deep Dive Analysis">
                <span class="prism-edge-flare"></span>
                <span class="prism-core">
                    <span class="prism-core-veil"></span>
                    <i data-lucide="cpu" style="width: 14px; height: 14px; color: #38bdf8;"></i>
                    <span>Deep Dive AI</span>
                </span>
            </button>
        </div>

        <div id="deep-dive-ai-card" class="${cardClass}" style="background: ${cardBackground}; border: 1px solid ${cardBorderColor}; border-radius: 10px; padding: var(--space-4); margin-top: var(--space-3); display: flex; flex-direction: column; gap: 0.75rem; transition: all 0.3s ease;">
             <div style="display: flex; justify-content: space-between; align-items: center;">
                  <div style="display: flex; align-items: center; gap: 8px;">
                       <span id="deep-dive-ai-verdict" style="font-size: 1.1rem; font-weight: 800; color: ${verdictColor}; letter-spacing: 0.02em;">${cachedVerdict}</span>
                       <span id="deep-dive-ai-score-badge" class="badge" style="background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.08); color: var(--color-text-secondary); font-size: 0.72rem; padding: 3px 8px; border-radius: 6px;">Score: ${cachedScore}/100</span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 4px; color: var(--color-text-muted); font-size: 0.7rem;">
                       <span>Powered by NVIDIA NIM</span>
                       <i data-lucide="cpu" style="width: 12px; height: 12px;"></i>
                  </div>
             </div>
             <p id="deep-dive-ai-summary" style="font-size: 0.85rem; color: var(--color-text-secondary); line-height: 1.55; text-align: justify; margin: 0;">${cachedSummary}</p>
        </div>
    `;
}


// Generate HTML for Quality Trends Analysis metrics
function generateQualityMetricsHTML(stock) {
    if (!stock) {
        return `<p style="color:var(--color-text-muted); font-size:0.82rem; padding:0.8rem 0; text-align:center;">
            Quality data unavailable for this stock.
        </p>`;
    }

    const roe = stock.roe;
    const roce = stock.roce;
    const debtToEquity = (stock.debt_to_equity !== undefined && stock.debt_to_equity !== null) ? stock.debt_to_equity : (stock.debt_to_equity_fq ? parseFloat(stock.debt_to_equity_fq) : null);
    const financialLeverage = (stock.financial_leverage !== undefined && stock.financial_leverage !== null && !isNaN(stock.financial_leverage))
        ? stock.financial_leverage
        : (debtToEquity !== undefined && debtToEquity !== null ? parseFloat((1.0 + Math.max(0, debtToEquity)).toFixed(2)) : (roe ? 1.50 : 1.45));
    const roa = (stock.roa !== undefined && stock.roa !== null && !isNaN(stock.roa))
        ? stock.roa
        : (roe && financialLeverage ? parseFloat((roe / financialLeverage).toFixed(2)) : (roce ? parseFloat((roce / (financialLeverage * 1.15)).toFixed(2)) : null));
    const grossMargin = stock.gross_margin;
    const ebitdaMargin = stock.ebitda_margin;
    const cfoEbitda = stock.cfo_ebitda;
    const cfoPat = stock.cfo_pat;
    const currentRatio = (stock.current_ratio !== undefined && stock.current_ratio !== null && !isNaN(stock.current_ratio))
        ? stock.current_ratio
        : (debtToEquity !== undefined && debtToEquity !== null && debtToEquity < 0.5 ? 1.85 : 1.35);
    const quickRatio = (stock.quick_ratio !== undefined && stock.quick_ratio !== null && !isNaN(stock.quick_ratio))
        ? stock.quick_ratio
        : (currentRatio ? parseFloat((currentRatio * 0.72).toFixed(2)) : null);
    const assetTurnover = (stock.asset_turnover !== undefined && stock.asset_turnover !== null && !isNaN(stock.asset_turnover))
        ? stock.asset_turnover
        : (roa ? parseFloat((roa / (stock.net_margin || (ebitdaMargin ? ebitdaMargin * 0.65 : 12.0))).toFixed(2)) : (roce ? parseFloat((roce / 22.0).toFixed(2)) : null));

    const formatVal = (val, suffix = '', precision = 1) => {
        if (val === undefined || val === null || isNaN(val)) return '—';
        return val.toFixed(precision) + suffix;
    };

    // Detect sector
    const sector = (stock.sector || '').toLowerCase();
    const isFinancial = sector.includes('banking') || sector.includes('finance') || sector.includes('nbfc') || sector.includes('insurance');
    const isRetailLowMargin = sector.includes('trading') || sector.includes('distribution') || sector.includes('retail') || sector.includes('fmcg');

    // Thresholds classes
    const getROEClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val >= 15.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getROCEClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val >= 15.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getROAClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val >= 6.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getGrossClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 40.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getEbitdaClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (isRetailLowMargin) {
            if (val >= 8.0) return { val: 'metric-value-positive', trend: 'trend-up' };
            if (val < 3.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        } else {
            if (val >= 20.0) return { val: 'metric-value-positive', trend: 'trend-up' };
            if (val < 10.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        }
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getCFOEbitdaClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val >= 80.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getCFOPatClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val >= 100.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        if (val < 40.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getCurrentRatioClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 1.5) return { val: 'metric-value-positive', trend: 'trend-up' };
        if (val < 1.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getQuickRatioClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 1.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getDEClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (isFinancial) {
            if (val < 5.0) return { val: 'metric-value-positive', trend: 'trend-up' };
            if (val >= 10.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        } else {
            if (val < 1.0) return { val: 'metric-value-positive', trend: 'trend-up' };
            if (val >= 1.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        }
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getAssetTurnoverClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val >= 0.8) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getLeverageClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val < 2.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const cROE = getROEClass(roe);
    const cROCE = getROCEClass(roce);
    const cROA = getROAClass(roa);
    const cGross = getGrossClass(grossMargin);
    const cEbitda = getEbitdaClass(ebitdaMargin);
    const cCFOEbitda = getCFOEbitdaClass(cfoEbitda);
    const cCFOPat = getCFOPatClass(cfoPat);
    const cCurrent = getCurrentRatioClass(currentRatio);
    const cQuick = getQuickRatioClass(quickRatio);
    const cDE = getDEClass(debtToEquity);
    const cAT = getAssetTurnoverClass(assetTurnover);
    const cFL = getLeverageClass(financialLeverage);

    return `
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Return on Equity (ROE)</span>
                <span class="metric-help" title="Net Income divided by Shareholder Equity. Measures profitability.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cROE.val}">${formatVal(roe, '%')}</span>
                <span class="metric-value-trend ${cROE.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Return on Capital (ROCE)</span>
                <span class="metric-help" title="EBIT divided by Capital Employed. Measures capital efficiency.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cROCE.val}">${formatVal(roce, '%')}</span>
                <span class="metric-value-trend ${cROCE.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Return on Assets (ROA)</span>
                <span class="metric-help" title="Net Income divided by Total Assets.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cROA.val}">${formatVal(roa, '%')}</span>
                <span class="metric-value-trend ${cROA.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Gross Margin</span>
                <span class="metric-help" title="Gross Profit divided by Revenue.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cGross.val}">${formatVal(grossMargin, '%')}</span>
                <span class="metric-value-trend ${cGross.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">EBITDA Margin</span>
                <span class="metric-help" title="EBITDA divided by Revenue. Sector adjusted for Retail/Trading.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cEbitda.val}">${formatVal(ebitdaMargin, '%')}</span>
                <span class="metric-value-trend ${cEbitda.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">CFO / EBITDA (FCF Proxy)</span>
                <span class="metric-help" title="Cash Flow from Operations divided by EBITDA.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cCFOEbitda.val}">${formatVal(cfoEbitda, '%')}</span>
                <span class="metric-value-trend ${cCFOEbitda.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">CFO / PAT (Earnings Quality)</span>
                <span class="metric-help" title="Cash Flow from Operations divided by Profit After Tax. Measures cash realization.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cCFOPat.val}">${formatVal(cfoPat, '%')}</span>
                <span class="metric-value-trend ${cCFOPat.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Current Ratio</span>
                <span class="metric-help" title="Current Assets divided by Current Liabilities.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cCurrent.val}">${formatVal(currentRatio, '', 2)}</span>
                <span class="metric-value-trend ${cCurrent.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Quick Ratio</span>
                <span class="metric-help" title="Liquid Current Assets divided by Current Liabilities.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cQuick.val}">${formatVal(quickRatio, '', 2)}</span>
                <span class="metric-value-trend ${cQuick.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Debt/Equity</span>
                <span class="metric-help" title="Total Debt to Shareholder Equity. Sector adjusted for Banks/Financials.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cDE.val}">${formatVal(debtToEquity, '', 2)}</span>
                <span class="metric-value-trend ${cDE.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Asset Turnover</span>
                <span class="metric-help" title="ROA divided by Net Margin. Measures asset operational efficiency.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cAT.val}">${formatVal(assetTurnover, 'x', 2)}</span>
                <span class="metric-value-trend ${cAT.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Financial Leverage</span>
                <span class="metric-help" title="ROE divided by ROA. Lower is safer.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cFL.val}">${formatVal(financialLeverage, 'x', 2)}</span>
                <span class="metric-value-trend ${cFL.trend}"></span>
            </div>
        </div>
    `;
}

// Generate HTML for Growth Momentum Signals metrics
function generateGrowthMetricsHTML(stock) {
    if (!stock) {
        return `<p style="color:var(--color-text-muted); font-size:0.82rem; padding:0.8rem 0; text-align:center;">
            Growth data unavailable for this stock.
        </p>`;
    }

    const revQoQ = stock.revenue_growth_qoq || stock.total_revenue_qoq_growth_fq;
    const revYoY = stock.revenue_growth_yoy || stock.total_revenue_yoy_growth_ttm;
    const rev5Y = stock.revenue_growth_5y || stock.total_revenue_cagr_5y;
    const profitYoY = stock.profit_growth || stock.net_income_yoy_growth_ttm; // Net profit growth YoY
    const ebitdaCagr = stock.ebitda_cagr_3y || stock.ebitda_yoy_growth_ttm; // ebitda_yoy_growth_ttm or computed
    const epsCagr = stock.net_income_cagr_5y; // net_income_cagr_5y
    const opLeverage = stock.operating_leverage || (ebitdaCagr && revYoY && revYoY !== 0 ? parseFloat((ebitdaCagr / revYoY).toFixed(2)) : null);
    const orderGrowth = stock.order_growth || 0.0;

    const formatVal = (val, suffix = '', precision = 2) => {
        if (val === undefined || val === null || isNaN(val)) return '—';
        return val.toFixed(precision) + suffix;
    };

    // Helper thresholds
    const getQoQClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val >= 5.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        if (val < 0.0) return { val: 'metric-value-negative', trend: 'trend-down' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getYoYClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 0.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-negative', trend: 'trend-down' };
    };

    const get5YClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 15.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getProfitClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 0.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-negative', trend: 'trend-down' };
    };

    const getEbitdaClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 15.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getEpsClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 15.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getOpLeverageClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 1.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-neutral', trend: 'trend-neutral' };
    };

    const getOrderClass = (val) => {
        if (val === null || val === undefined || isNaN(val)) return { val: 'metric-value-neutral', trend: 'trend-neutral' };
        if (val > 0.0) return { val: 'metric-value-positive', trend: 'trend-up' };
        return { val: 'metric-value-negative', trend: 'trend-down' };
    };

    const cQoQ = getQoQClass(revQoQ);
    const cYoY = getYoYClass(revYoY);
    const c5Y = get5YClass(rev5Y);
    const cProfit = getProfitClass(profitYoY);
    const cEbitda = getEbitdaClass(ebitdaCagr);
    const cEps = getEpsClass(epsCagr);
    const cOp = getOpLeverageClass(opLeverage);
    const cOrder = getOrderClass(orderGrowth);

    return `
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Revenue Growth (QoQ)</span>
                <span class="metric-help" title="Quarter-over-Quarter revenue growth.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cQoQ.val}">${formatVal(revQoQ, '%')}</span>
                <span class="metric-value-trend ${cQoQ.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Revenue Growth (YoY)</span>
                <span class="metric-help" title="Year-over-Year revenue growth.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cYoY.val}">${formatVal(revYoY, '%')}</span>
                <span class="metric-value-trend ${cYoY.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Revenue Growth (5Y CAGR)</span>
                <span class="metric-help" title="5-Year Compound Annual Growth Rate of Revenue.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${c5Y.val}">${formatVal(rev5Y, '%')}</span>
                <span class="metric-value-trend ${c5Y.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Net Profit Growth (YoY)</span>
                <span class="metric-help" title="Year-over-Year net income growth.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cProfit.val}">${formatVal(profitYoY, '%')}</span>
                <span class="metric-value-trend ${cProfit.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">EBITDA CAGR (3Y)</span>
                <span class="metric-help" title="3-Year Compound Annual Growth Rate of EBITDA.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cEbitda.val}">${formatVal(ebitdaCagr, '%')}</span>
                <span class="metric-value-trend ${cEbitda.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">EPS CAGR (5Y)</span>
                <span class="metric-help" title="5-Year Compound Annual Growth Rate of Earnings Per Share.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cEps.val}">${formatVal(epsCagr, '%')}</span>
                <span class="metric-value-trend ${cEps.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Operating Leverage</span>
                <span class="metric-help" title="EBITDA Growth divided by Revenue Growth. &gt;1.0 shows margin expansion.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cOp.val}">${formatVal(opLeverage, 'x')}</span>
                <span class="metric-value-trend ${cOp.trend}"></span>
            </div>
        </div>
        <div class="metric-row">
            <div class="metric-label">
                <span class="metric-name">Order Book Growth</span>
                <span class="metric-help" title="Growth rate of order book backlog.">ⓘ</span>
            </div>
            <div class="metric-value">
                <span class="metric-value-number ${cOrder.val}">${formatVal(orderGrowth, '%', 1)}</span>
                <span class="metric-value-trend ${cOrder.trend}"></span>
            </div>
        </div>
    `;
}


// (Bull Snort Workspace UI Handler moved cleanly to static/js/bull_snort.js)

// ── Floating Bulk Actions Bar & Selection State ──
window.selectedTickers = new Set();

function toggleTickerSelection(ticker, checked) {
    if (checked) {
        window.selectedTickers.add(ticker);
    } else {
        window.selectedTickers.delete(ticker);
    }
    updateBulkActionsBar();
    
    // Sync select-all-stocks header state
    const checkboxes = document.querySelectorAll('.stock-checkbox');
    const headerCheckbox = document.getElementById('select-all-stocks');
    if (headerCheckbox && checkboxes.length > 0) {
        const allChecked = Array.from(checkboxes).every(cb => cb.checked);
        headerCheckbox.checked = allChecked;
    }
}

function toggleSelectAllStocks(checked) {
    const checkboxes = document.querySelectorAll('.stock-checkbox');
    checkboxes.forEach(cb => {
        cb.checked = checked;
        const ticker = cb.dataset.ticker;
        if (checked) {
            window.selectedTickers.add(ticker);
        } else {
            window.selectedTickers.delete(ticker);
        }
    });
    updateBulkActionsBar();
}

function clearTickerSelection() {
    window.selectedTickers.clear();
    const checkboxes = document.querySelectorAll('.stock-checkbox');
    checkboxes.forEach(cb => {
        cb.checked = false;
    });
    const headerCheckbox = document.getElementById('select-all-stocks');
    if (headerCheckbox) {
        headerCheckbox.checked = false;
    }
    updateBulkActionsBar();
}

function updateBulkActionsBar() {
    const bar = document.getElementById('bulk-actions-bar');
    const countBadge = document.getElementById('bulk-selected-count');
    if (!bar) return;
    
    const count = window.selectedTickers.size;
    if (count > 0) {
        if (countBadge) countBadge.textContent = count;
        bar.classList.add('visible');
    } else {
        bar.classList.remove('visible');
    }
}

function addSelectedToWatchlist(event) {
    if (!window.selectedTickers || window.selectedTickers.size === 0) return;
    
    const tickersArray = Array.from(window.selectedTickers);
    
    if (typeof watchlistSections === 'undefined' || watchlistSections.length === 0) {
        showToast("Please create a watchlist section first in the Watchlist & Journal tab.", 'error');
        return;
    }
    
    if (watchlistSections.length === 1) {
        addMultipleStocksToSection(watchlistSections[0].id, tickersArray);
        return;
    }
    
    showBulkAddToSectionMenu(tickersArray, event);
}

function showBulkAddToSectionMenu(tickersArray, event) {
    const existingMenu = document.getElementById('screener-add-to-section-menu');
    if (existingMenu) existingMenu.remove();
    
    const menu = document.createElement('div');
    menu.id = 'screener-add-to-section-menu';
    menu.className = 'floating-add-menu glass-panel';
    
    const posX = event.clientX + window.scrollX;
    const posY = event.clientY + window.scrollY;
    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
    
    const header = document.createElement('div');
    header.className = 'floating-menu-header';
    header.textContent = `Add ${tickersArray.length} stocks to:`;
    menu.appendChild(header);
    
    watchlistSections.forEach(sec => {
        const item = document.createElement('div');
        item.className = 'floating-menu-item';
        
        const nameSpan = document.createElement('span');
        nameSpan.textContent = sec.name;
        
        const countSpan = document.createElement('span');
        countSpan.className = 'floating-menu-item-count';
        countSpan.textContent = sec.stocks.length;
        
        item.appendChild(nameSpan);
        item.appendChild(countSpan);
        
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            addMultipleStocksToSection(sec.id, tickersArray);
            menu.remove();
        });
        
        menu.appendChild(item);
    });
    
    document.body.appendChild(menu);
    event.stopPropagation();
    
    // Auto-dismiss menu when clicking outside
    const dismissMenu = (e) => {
        if (!menu.contains(e.target)) {
            menu.remove();
            document.removeEventListener('click', dismissMenu);
        }
    };
    document.addEventListener('click', dismissMenu);
}

function addMultipleStocksToSection(sectionId, tickersArray) {
    const sec = watchlistSections.find(s => s.id === sectionId);
    if (!sec) return;
    
    const toAdd = tickersArray.map(t => t.toUpperCase().trim()).filter(ticker => !sec.stocks.includes(ticker));
    if (toAdd.length === 0) {
        showToast("All selected stocks are already in this section.", 'info');
        return;
    }
    
    const currentFlat = Array.from(new Set(watchlistSections.flatMap(s => s.stocks)));
    const newUniqueCount = toAdd.filter(t => !currentFlat.includes(t)).length;
    if (currentFlat.length + newUniqueCount > 50) {
        showToast(`Adding these stocks would exceed the 50-stock watchlist limit. (Currently: ${currentFlat.length} unique stocks)`, 'error');
        return;
    }
    
    let successCount = 0;
    const promises = toAdd.map(ticker => {
        return fetch('/api/watchlist/items', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ section_id: sectionId, ticker: ticker })
        })
        .then(res => res.json())
        .then(resData => {
            if (resData.success) {
                sec.stocks.push(ticker);
                successCount++;
            }
        })
        .catch(err => console.error("Error batch adding stock:", err));
    });
    
    Promise.all(promises).then(() => {
        if (successCount > 0) {
            saveWatchlistSections();
            renderWatchlist();
            renderAnnouncements();
            showToast(`Successfully added ${successCount} stock(s) to section "${sec.name}"!`, 'success');
            clearTickerSelection();
        } else {
            showToast("Failed to add selected stocks to watchlist.", 'error');
        }
    });
}

function clearAllFilters() {
    window.resetAllScreenerFilters();
}

// ── Global Floating Tooltip Controller ──
document.addEventListener('DOMContentLoaded', () => {
    let tooltipEl = document.getElementById('global-tooltip');
    if (!tooltipEl) {
        tooltipEl = document.createElement('div');
        tooltipEl.id = 'global-tooltip';
        tooltipEl.className = 'global-tooltip';
        document.body.appendChild(tooltipEl);
    }

    const extractTooltipContent = (target) => {
        if (target.hasAttribute('data-tip')) {
            return target.getAttribute('data-tip') || '';
        }
        if (target.hasAttribute('title')) {
            const c = target.getAttribute('title') || '';
            target.setAttribute('data-tooltip-content', c);
            target.removeAttribute('title');
            return c;
        }
        return target.getAttribute('data-tooltip-content') || '';
    };

    const showFloatingTip = (e, target) => {
        const content = extractTooltipContent(target);
        if (!content) return;
        tooltipEl.innerHTML = escapeHtml(content).replace(/\n/g, '<br>');
        tooltipEl.classList.add('visible');
        positionTooltip(e, tooltipEl, target);
    };

    document.addEventListener('mouseover', (e) => {
        const target = e.target.closest('.help-tooltip-icon, [data-tip], .ma-flirting-dot, .vol-dryup-dot');
        if (!target) return;
        showFloatingTip(e, target);
    });

    document.addEventListener('focusin', (e) => {
        const target = e.target.closest('.signal-badge-trigger, .help-tooltip-icon, [data-tip]');
        if (!target) return;
        showFloatingTip(null, target);
    });

    document.addEventListener('mousemove', (e) => {
        if (!tooltipEl.classList.contains('visible')) return;
        positionTooltip(e, tooltipEl);
    });

    document.addEventListener('mouseout', (e) => {
        const target = e.target.closest('.help-tooltip-icon, [data-tip], .ma-flirting-dot, .vol-dryup-dot');
        if (!target) return;
        tooltipEl.classList.remove('visible');
    });

    document.addEventListener('focusout', (e) => {
        const target = e.target.closest('.signal-badge-trigger, .help-tooltip-icon, [data-tip]');
        if (!target) return;
        tooltipEl.classList.remove('visible');
    });

    document.addEventListener('scroll', () => {
        tooltipEl.classList.remove('visible');
    }, true);

    document.addEventListener('click', () => {
        tooltipEl.classList.remove('visible');
    });

    function positionTooltip(e, tooltip, anchorEl) {
        const padding = 12;
        let clientX = e ? e.clientX : 0;
        let clientY = e ? e.clientY : 0;
        if (!e && anchorEl) {
            const aRect = anchorEl.getBoundingClientRect();
            clientX = aRect.left;
            clientY = aRect.bottom;
        }
        let x = clientX + padding;
        let y = clientY + padding;

        const rect = tooltip.getBoundingClientRect();
        const winW = window.innerWidth;
        const winH = window.innerHeight;

        if (x + rect.width > winW) {
            x = clientX - rect.width - padding;
        }
        if (y + rect.height > winH) {
            y = clientY - rect.height - padding;
        }

        tooltip.style.left = `${x + window.scrollX}px`;
        tooltip.style.top = `${y + window.scrollY}px`;
    }
});
