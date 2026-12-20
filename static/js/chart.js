/**
 * MomentumScan Charts — Terminal Research & Vela WebGL2 Integration
 *
 * Manages:
 *   • Vela WebGL2 candlestick engine + multi-MA preset (10E / 21E / 50S / 200S)
 *   • Timeline marks (E: Results, N: Filings/News, I: Insider, PP: Pocket Pivot)
 *   • Collapsible benchmark comparison strip (CNXSMALLCAP / NIFTY 50 / MIDCAP / NIFTY 500)
 *   • Toggleable in-chart HUDs (Company Bio, Setup Stats/ADR/UC-LC, 4Q Financials Matrix)
 *   • Collapsible Right Key Triggers & Management Trust Audit panel
 *   • Dynamic SQLite Watchlist dropdown + instant `/` symbol search
 *   • Dark Obsidian / Daylight White theme persistence & IST clock
 */

(function () {
  'use strict';

  const CONTAINER_SELECTOR = '#chart-app';
  const API_BASE = '/api/v1/chart';
  const THEME_STORAGE_KEY = 'ms_chart_theme';

  let chart = null;
  let currentSymbol = 'RELIANCE';
  let currentTimeframe = '1D';
  let currentBenchmark = 'CNXSMALLCAP';
  let currentTheme = 'dark';
  let currentBundle = null;
  let currentBenchmarkData = null;

  let maPresetEnabled = true;
  let hudVisible = true;
  let marksEnabled = true;
  const enabledMarkGroups = new Set(['earnings', 'news', 'insider', 'pocket_pivot']);

  const maPresetHandles = [];
  const activeIndicators = new Map();
  let liveQuoteTimer = null;
  let clockTimer = null;

  let watchlistSections = [];
  let watchlistTickers = new Set();

  // ─── Safe HTML & Number Helpers ───────────────────────────────────
  function escHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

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
    return Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  }

  function formatPctCell(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) {
      return '<td class="fin-muted">--</td>';
    }
    const num = Number(val);
    const cls = num > 0 ? 'text-up' : num < 0 ? 'text-down' : '';
    const sign = num > 0 ? '+' : '';
    return `<td class="${cls}">${sign}${num.toFixed(0)}%</td>`;
  }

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
    const mobTicker = document.getElementById('header-mobile-ticker');
    if (mobTicker) mobTicker.textContent = symbol;
    const hdrTicker = document.getElementById('header-symbol-ticker');
    if (hdrTicker) hdrTicker.textContent = symbol;
    const rpSym = document.getElementById('rp-symbol');
    if (rpSym) rpSym.textContent = symbol;
    const rpSub = document.getElementById('rp-subtitle');
    if (rpSub) rpSub.textContent = 'NSE · Loading intelligence...';
    const bioTag = document.getElementById('hud-bio-sector-tag');
    if (bioTag) bioTag.textContent = symbol;
    const bioTitle = document.getElementById('hud-bio-title');
    if (bioTitle) bioTitle.textContent = symbol;
  }

  // ─── Theme Switch (Dark Obsidian <-> Daylight White) ──────────────
  function applyTheme(theme, persist = true) {
    currentTheme = theme === 'light' ? 'light' : 'dark';
    document.body.setAttribute('data-chart-theme', currentTheme);
    const icon = document.getElementById('theme-toggle-icon');
    if (icon) icon.textContent = currentTheme === 'light' ? '🌙' : '☀️';

    if (persist) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, currentTheme);
      } catch (_) {}
    }

    if (chart && typeof chart.setTheme === 'function') {
      try {
        chart.setTheme(currentTheme);
      } catch (e) {
        console.debug('Vela setTheme warning:', e);
      }
    }

    if (currentBenchmarkData) {
      renderBenchmarkSparkline(currentBenchmarkData);
    }
  }

  // ─── Live Quote & OHLC Telemetry Updater ──────────────────────────
  async function updateTelemetry(symbol) {
    const tickerEl = document.getElementById('header-symbol-ticker');
    const nameEl = document.getElementById('header-symbol-name');
    const priceEl = document.getElementById('header-price');
    const changeEl = document.getElementById('header-change');
    const openEl = document.getElementById('header-open');
    const highEl = document.getElementById('header-high');
    const lowEl = document.getElementById('header-low');
    const volEl = document.getElementById('header-vol');
    const tfEl = document.getElementById('overlay-tf');

    if (tickerEl) tickerEl.textContent = symbol;
    if (tfEl) tfEl.textContent = currentTimeframe;

    try {
      const res = await fetch(`${API_BASE}/quote/${encodeURIComponent(symbol)}`);
      if (!res.ok) return;
      const quote = await res.json();
      if (nameEl && quote.name) nameEl.textContent = quote.name;
      if (priceEl && quote.price != null) {
        priceEl.textContent = `₹${Number(quote.price).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      }

      if (changeEl) {
        const chg = quote.change !== undefined ? Number(quote.change) : 0;
        const pct = quote.change_pct !== undefined ? Number(quote.change_pct) : 0;
        const sign = chg >= 0 ? '+' : '';
        changeEl.textContent = `${sign}${chg.toFixed(2)} (${sign}${pct.toFixed(2)}%)`;
        changeEl.className = `symbol-change-badge ${pct >= 0 ? 'positive' : 'negative'}`;
      }

      if (openEl && quote.open) openEl.textContent = Number(quote.open).toFixed(1);
      if (highEl && quote.high) highEl.textContent = Number(quote.high).toFixed(1);
      if (lowEl && quote.low) lowEl.textContent = Number(quote.low).toFixed(1);

      if (volEl && quote.volume) {
        const v = quote.volume;
        volEl.textContent = v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : String(v);
      }

      const delivEl = document.getElementById('header-deliv');
      if (delivEl) {
        try {
          const dRes = await fetch(`/api/v1/delivery/metrics/${encodeURIComponent(symbol)}`);
          if (dRes.ok) {
            const dData = await dRes.json();
            if (dData && dData.delivery_pct !== undefined) {
              const dPct = Number(dData.delivery_pct).toFixed(1);
              delivEl.textContent = `${dPct}%`;
              delivEl.title = `Delivery: ${dPct}% (20d avg: ${Number(dData.delivery_20d_avg || 0).toFixed(1)}%)`;
              delivEl.style.color = dData.delivery_pct >= 55 ? 'var(--chart-up)' : 'var(--chart-text-muted)';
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
    }, 10000);
  }

  // ─── Offline OHLCV Fallback ───────────────────────────────────────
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

  // ─── Moving Average Preset Stack (10E / 21E / 50S / 200S) ────────
  function clearMaPreset() {
    while (maPresetHandles.length > 0) {
      const h = maPresetHandles.pop();
      try {
        if (chart && h && typeof chart.removeIndicator === 'function') {
          chart.removeIndicator(h.id);
        }
      } catch (_) {}
    }
  }

  function applyMaPreset(enabled) {
    maPresetEnabled = enabled;
    const btn = document.getElementById('btn-preset-ma');
    if (btn) btn.classList.toggle('is-active', enabled);

    clearMaPreset();
    if (!enabled || !chart || typeof chart.addNativeIndicator !== 'function') return;

    const stack = [
      { type: 'ema', length: 10, color: '#22c55e' },
      { type: 'ema', length: 21, color: '#2563eb' },
      { type: 'sma', length: 50, color: '#f59e0b' },
      { type: 'sma', length: 200, color: '#a855f7' },
    ];
    for (const cfg of stack) {
      try {
        const handle = chart.addNativeIndicator(cfg.type, {
          inputs: { length: cfg.length, color: cfg.color },
        });
        if (handle) maPresetHandles.push(handle);
      } catch (e) {
        console.debug(`MA preset ${cfg.type}${cfg.length} skipped:`, e.message);
      }
    }
  }

  // ─── Vela Timeline Marks (E / N / I / PP) ─────────────────────────
  function renderTimelineMarks() {
    if (!chart || !chart.marks || !chart.marks.supported) return;

    if (!marksEnabled || !currentBundle || !Array.isArray(currentBundle.markers)) {
      try { chart.marks.clear(); } catch (_) {}
      return;
    }

    const palette = {
      earnings: '#2563eb',
      news: '#0ea5e9',
      insider: '#9333ea',
      pocket_pivot: '#10b981',
    };

    const items = [];
    for (const m of currentBundle.markers) {
      if (!enabledMarkGroups.has(m.kind)) continue;
      const ms = dateToEpochMs(m.date);
      if (!ms) continue;
      items.push({
        id: `${m.kind}-${m.date}-${items.length}`,
        time: ms,
        group: m.kind,
        label: m.title,
        meta: m,
        glyph: {
          color: palette[m.kind] || '#64748b',
          letter: m.code || 'N',
          shape: 'circle',
        },
      });
    }

    try {
      chart.marks.set(items);
    } catch (e) {
      console.debug('Vela marks set failed:', e);
    }
  }

  function showMarkToast(mark) {
    const toast = document.getElementById('mark-detail-toast');
    const badge = document.getElementById('mark-toast-badge');
    const dateEl = document.getElementById('mark-toast-date');
    const titleEl = document.getElementById('mark-toast-title');
    const linkEl = document.getElementById('mark-toast-link');
    if (!toast || !mark) return;

    const meta = mark.meta || {};
    const code = meta.code || (mark.glyph && mark.glyph.letter) || 'N';
    if (badge) badge.textContent = code;
    if (dateEl) dateEl.textContent = meta.date || new Date(mark.time).toISOString().slice(0, 10);
    if (titleEl) titleEl.textContent = meta.title || mark.label || 'Market Event';
    if (linkEl) {
      if (meta.url) {
        linkEl.href = meta.url;
        linkEl.style.display = 'inline';
      } else {
        linkEl.style.display = 'none';
      }
    }
    toast.style.display = 'flex';
  }

  // ─── Benchmark Comparison Strip ───────────────────────────────────
  async function loadBenchmark(benchKey) {
    currentBenchmark = benchKey || 'CNXSMALLCAP';
    document.querySelectorAll('#benchmark-buttons .bench-btn').forEach(b => {
      b.classList.toggle('is-active', b.dataset.bench === currentBenchmark);
    });

    try {
      const res = await fetch(`${API_BASE}/benchmark?symbol=${encodeURIComponent(currentBenchmark)}&range=6mo`);
      if (!res.ok) {
        const numsEl = document.getElementById('bench-nums');
        if (numsEl) {
          numsEl.textContent = res.status === 404 ? 'Restart Flask backend to activate benchmark API' : `Benchmark unavailable (${res.status})`;
        }
        return;
      }
      const data = await res.json();
      currentBenchmarkData = data;

      const labelEl = document.getElementById('bench-label');
      const numsEl = document.getElementById('bench-nums');
      const chgEl = document.getElementById('bench-chg');
      const pillEl = document.getElementById('bench-price-pill');

      if (labelEl) labelEl.textContent = data.label || currentBenchmark;
      if (numsEl && data.price != null) {
        numsEl.textContent = `O ${data.open} H ${data.high} L ${data.low} C ${data.price}`;
      }
      if (chgEl) {
        const sign = data.change >= 0 ? '+' : '';
        chgEl.textContent = `${sign}${data.change_pct}%`;
        chgEl.className = `bench-ohlc__chg ${data.change >= 0 ? 'up' : 'down'}`;
      }
      if (pillEl && data.price != null) {
        pillEl.textContent = Number(data.price).toLocaleString('en-IN', { maximumFractionDigits: 2 });
      }

      renderBenchmarkSparkline(data);
    } catch (e) {
      console.debug('Benchmark fetch error:', e);
    }
  }

  function renderBenchmarkSparkline(data) {
    const svg = document.getElementById('benchmark-spark-svg');
    if (!svg || !data || !Array.isArray(data.bars) || data.bars.length < 2) return;

    const bars = data.bars;
    const closes = bars.map(b => b.close);
    const minC = Math.min(...closes);
    const maxC = Math.max(...closes);
    const span = maxC - minC || 1;
    const W = 600;
    const H = 44;

    const pts = closes.map((val, idx) => {
      const x = (idx / (closes.length - 1)) * W;
      const y = H - 4 - ((val - minC) / span) * (H - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const isUp = (data.change_pct || 0) >= 0;
    const stroke = isUp ? '#10b981' : '#ef4444';
    const fill = isUp ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.12)';
    const lastY = pts[pts.length - 1].split(',')[1];
    const areaPath = `M 0,${H} L ${pts.join(' L ')} L ${W},${H} Z`;

    svg.innerHTML = `
      <line x1="0" y1="${lastY}" x2="${W}" y2="${lastY}" stroke="${stroke}" stroke-opacity="0.3" stroke-dasharray="3,3" stroke-width="1" />
      <path d="${areaPath}" fill="${fill}" />
      <polyline fill="none" stroke="${stroke}" stroke-width="1.6" points="${pts.join(' ')}" />
    `;
  }

  // ─── Research Bundle Loader (HUDs, 4Q Matrix, Trust, Key Triggers) ─
  async function loadResearchBundle(symbol, includeAi = false) {
    const aiBtn = document.getElementById('btn-rp-ai-audit');
    if (includeAi && aiBtn) {
      aiBtn.disabled = true;
      aiBtn.textContent = '✨ Auditing Concalls...';
    }

    try {
      const res = await fetch(`${API_BASE}/research/${encodeURIComponent(symbol)}?include_ai=${includeAi}`);
      if (!res.ok) {
        const msg = res.status === 404
          ? 'Backend route not loaded — restart `python run.py` to activate Charts Intelligence APIs.'
          : `Research feed unavailable (HTTP ${res.status}).`;
        const descEl = document.getElementById('hud-bio-desc');
        if (descEl) descEl.textContent = msg;
        const tbody = document.getElementById('hud-fin-tbody');
        if (tbody) tbody.innerHTML = `<tr><td colspan="9" class="fin-empty">${escHtml(msg)}</td></tr>`;
        const feedEl = document.getElementById('rp-triggers-feed');
        if (feedEl) feedEl.innerHTML = `<div class="dropdown-empty">${escHtml(msg)}</div>`;
        return;
      }
      const bundle = await res.json();
      if (bundle.symbol !== currentSymbol) return;
      currentBundle = bundle;

      renderBioHud(bundle);
      renderStatsHud(bundle);
      renderFinancialsMatrix(bundle);
      renderTrustAndConcallPopovers(bundle);
      renderResearchSidebar(bundle);
      renderTimelineMarks();
    } catch (e) {
      console.debug('Research bundle error:', e);
    } finally {
      if (aiBtn) {
        aiBtn.disabled = false;
        if (currentBundle && currentBundle.ai_applied) {
          aiBtn.textContent = '✨ AI Audited';
          aiBtn.title = 'AI Concall & Trust Audit applied (24h cached)';
        } else if (includeAi && currentBundle && currentBundle.ai_status === 'no_keys') {
          aiBtn.textContent = '✨ AI Keys N/A';
          aiBtn.title = 'Configure GEMINI_API_KEY or NVIDIA_NIM_API_KEY in .env to enable AI Concall Synthesis';
        } else if (includeAi && currentBundle && (currentBundle.ai_status === 'error' || currentBundle.ai_status === 'unavailable')) {
          aiBtn.textContent = '✨ Retry AI Audit';
          aiBtn.title = 'AI providers temporarily busy — click to retry synthesis';
        } else {
          aiBtn.textContent = '✨ AI Concall Audit';
          aiBtn.title = 'Synthesize active theme and trust rationale via AI';
        }
      }
    }
  }

  function renderBioHud(bundle) {
    const prof = bundle.profile || {};
    const trust = bundle.trust || {};

    const titleEl = document.getElementById('hud-bio-title');
    const secTagEl = document.getElementById('hud-bio-sector-tag');
    const descEl = document.getElementById('hud-bio-desc');
    const secEl = document.getElementById('hud-bio-sector');
    const indEl = document.getElementById('hud-bio-industry');
    const concallEl = document.getElementById('hud-bio-concall');
    const trustEl = document.getElementById('hud-bio-trust');

    if (titleEl) titleEl.textContent = document.getElementById('header-symbol-name')?.textContent || bundle.symbol;
    if (secTagEl) secTagEl.textContent = bundle.symbol;
    if (descEl) descEl.textContent = prof.about || `${bundle.symbol} listed on NSE India.`;
    if (secEl) secEl.textContent = prof.sector || 'NSE Equity';
    if (indEl) indEl.textContent = prof.industry || prof.sector || '--';
    if (concallEl) concallEl.textContent = `Concall · ${prof.latest_concall_fy || 'Latest'}`;
    if (trustEl) trustEl.textContent = `Trust ${trust.score != null ? trust.score + '%' : '--%'}`;
  }

  function renderStatsHud(bundle) {
    const t = bundle.telemetry || {};
    const vcpEl = document.getElementById('hud-vcp-badge');
    const stageEl = document.getElementById('hud-stage-badge');
    const hvyEl = document.getElementById('hud-hvy-badge');
    const volEl = document.getElementById('hud-turnover-cr');
    const adrEl = document.getElementById('hud-adr-pct');
    const ucEl = document.getElementById('hud-uc-price');
    const lcEl = document.getElementById('hud-lc-price');
    const pbRow = document.getElementById('hud-pullbacks-row');
    const pbMax = document.getElementById('hud-pb-max');
    const pbLatest = document.getElementById('hud-pb-latest');

    if (vcpEl) vcpEl.style.display = t.vcp_detected ? 'inline-block' : 'none';
    if (stageEl) stageEl.textContent = t.stage || 'Tracking';
    if (hvyEl) {
      if (t.hvy_label) {
        hvyEl.textContent = t.hvy_label;
        hvyEl.style.display = 'inline-block';
      } else {
        hvyEl.style.display = 'none';
      }
    }
    if (volEl) volEl.textContent = t.turnover_cr != null ? `₹${t.turnover_cr} Cr` : '--';
    if (adrEl) adrEl.textContent = t.adr_pct != null ? `${t.adr_pct}%` : '--';
    if (ucEl) ucEl.textContent = t.uc_price != null ? `₹${t.uc_price}` : '--';
    if (lcEl) lcEl.textContent = t.lc_price != null ? `₹${t.lc_price}` : '--';

    const pb = t.pullback_stats || {};
    if (pbRow) {
      if (pb.max_contraction_pct != null) {
        pbRow.style.display = 'flex';
        if (pbMax) pbMax.textContent = `MAX -${pb.max_contraction_pct}%`;
        if (pbLatest) pbLatest.textContent = pb.latest_contraction_pct != null ? `-${pb.latest_contraction_pct}%` : '';
      } else {
        pbRow.style.display = 'none';
      }
    }
  }

  function renderFinancialsMatrix(bundle) {
    const m = bundle.financials_matrix || {};
    const mcapEl = document.getElementById('hud-mcap-val');
    const roceEl = document.getElementById('hud-roce-val');
    const tbody = document.getElementById('hud-fin-tbody');

    if (mcapEl) {
      mcapEl.textContent = m.market_cap_cr != null
        ? `₹${Number(m.market_cap_cr).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Cr`
        : '-- Cr';
    }
    if (roceEl) {
      roceEl.textContent = m.roce != null ? `ROCE ${Number(m.roce).toFixed(1)}%` : '';
    }

    if (tbody) {
      const rows = m.rows || [];
      if (rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" class="fin-empty">Quarterly history unavailable</td></tr>';
      } else {
        tbody.innerHTML = rows.map(r => `
          <tr>
            <td>${escHtml(r.fq)}</td>
            <td>${r.eps != null ? Number(r.eps).toFixed(1) : '--'}</td>
            ${formatPctCell(r.eps_yoy_pct)}
            ${formatPctCell(r.eps_qoq_pct)}
            <td>${r.sales != null ? Number(r.sales).toLocaleString('en-IN', { maximumFractionDigits: 0 }) : '--'}</td>
            ${formatPctCell(r.sales_yoy_pct)}
            ${formatPctCell(r.sales_qoq_pct)}
            <td>${r.opm_pct != null ? Number(r.opm_pct).toFixed(0) + '%' : '--'}</td>
            <td>${r.pe != null ? Number(r.pe).toFixed(1) : '--'}</td>
          </tr>
        `).join('');
      }
    }

    const cons = m.consistent || {};
    const acc = m.accelerating || {};
    const toggleDot = (id, on) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('is-on', Boolean(on));
    };
    toggleDot('dot-cons-sales', cons.sales);
    toggleDot('dot-cons-pat', cons.pat);
    toggleDot('dot-cons-opm', cons.opm);
    toggleDot('dot-acc-sales', acc.sales);
    toggleDot('dot-acc-pat', acc.pat);
    toggleDot('dot-acc-opm', acc.opm);
  }

  function renderTrustAndConcallPopovers(bundle) {
    const prof = bundle.profile || {};
    const trust = bundle.trust || {};

    // Concall Pill
    const concallLbl = document.getElementById('header-concall-label');
    const concallBody = document.getElementById('concall-popover-body');
    if (concallLbl) concallLbl.textContent = prof.latest_concall_fy ? `Concall · ${prof.latest_concall_fy}` : 'Concall';

    if (concallBody) {
      const concalls = prof.concalls || [];
      if (concalls.length === 0) {
        concallBody.innerHTML = '<div class="dropdown-empty">No concall transcripts found for this symbol.</div>';
      } else {
        concallBody.innerHTML = concalls.map(c => {
          const links = [];
          if (c.transcript_url) links.push(`<a href="${escHtml(c.transcript_url)}" target="_blank" rel="noopener">Transcript</a>`);
          if (c.ppt_url) links.push(`<a href="${escHtml(c.ppt_url)}" target="_blank" rel="noopener">PPT</a>`);
          if (c.rec_url) links.push(`<a href="${escHtml(c.rec_url)}" target="_blank" rel="noopener">Audio</a>`);
          if (links.length === 0) links.push('<span class="concall-muted">Filed</span>');
          return `
            <div class="concall-row">
              <strong>${escHtml(c.quarter)}</strong>
              <div class="concall-links">${links.join('')}</div>
            </div>
          `;
        }).join('');
      }
    }

    // Trust Pill
    const trustBtn = document.getElementById('btn-trust-pill');
    const trustLbl = document.getElementById('header-trust-label');
    const trustScoreEl = document.getElementById('trust-popover-score');
    const trustRatEl = document.getElementById('trust-popover-rationale');
    const trustFactorsEl = document.getElementById('trust-popover-factors');

    if (trustLbl) trustLbl.textContent = `Trust ${trust.score != null ? trust.score + '%' : '--%'}`;
    if (trustBtn) trustBtn.classList.toggle('trust-high', (trust.score || 0) >= 75);
    if (trustScoreEl) trustScoreEl.textContent = `${trust.score || '--'}% (${trust.label || 'Neutral'})`;
    if (trustRatEl && trust.rationale) trustRatEl.textContent = trust.rationale;

    if (trustFactorsEl) {
      const factors = trust.factors || [];
      trustFactorsEl.innerHTML = factors.length === 0
        ? '<div class="dropdown-empty">No governance disclosures parsed.</div>'
        : factors.map(f => `
          <div class="trust-factor-row">
            <div>
              <strong>${escHtml(f.label)}</strong>
              <small>${escHtml(f.detail)}</small>
            </div>
            <span class="trust-impact ${f.positive ? 'pos' : 'neg'}">${escHtml(f.impact)}</span>
          </div>
        `).join('');
    }
  }

  function renderResearchSidebar(bundle) {
    const scores = bundle.scores || {};
    const prof = bundle.profile || {};
    const theme = bundle.active_theme || {};
    const triggers = bundle.key_triggers || [];

    const symEl = document.getElementById('rp-symbol');
    const subEl = document.getElementById('rp-subtitle');
    const rsEl = document.getElementById('rp-rs');
    const w52El = document.getElementById('rp-52w');
    const stageEl = document.getElementById('rp-stage-pill');
    const mcsWrap = document.getElementById('rp-mcs-wrap');
    const mcsEl = document.getElementById('rp-mcs');
    const themeTitleEl = document.getElementById('rp-theme-title');
    const themeSumEl = document.getElementById('rp-theme-summary');
    const countEl = document.getElementById('rp-trigger-count');
    const feedEl = document.getElementById('rp-triggers-feed');

    if (symEl) symEl.textContent = bundle.symbol;
    if (subEl) subEl.textContent = `${prof.sector || 'NSE'} · ${prof.industry || 'Equity'}`;
    if (rsEl) rsEl.textContent = scores.rs_rating != null ? scores.rs_rating : '--';
    if (w52El) {
      const p52 = scores.pct_from_52w_high;
      w52El.textContent = p52 != null ? `${p52 > 0 ? '+' : ''}${Number(p52).toFixed(1)}%` : '--%';
    }
    if (stageEl) stageEl.textContent = scores.stage || 'Tracking';
    if (mcsWrap && mcsEl) {
      if (scores.mcs_score != null) {
        mcsEl.textContent = scores.mcs_score;
        mcsWrap.style.display = 'inline';
      } else {
        mcsWrap.style.display = 'none';
      }
    }

    if (themeTitleEl) themeTitleEl.textContent = theme.title || bundle.symbol;
    if (themeSumEl) {
      const rationale = bundle.trust && bundle.trust.rationale ? ` — Trust Audit: ${bundle.trust.rationale}` : '';
      themeSumEl.textContent = (theme.summary || prof.about || '') + rationale;
    }
    if (countEl) countEl.textContent = `${triggers.length} catalysts`;

    if (feedEl) {
      if (triggers.length === 0) {
        feedEl.innerHTML = '<div class="dropdown-empty">No recent filings or catalysts logged. Run AI Audit or check BSE filings.</div>';
      } else {
        feedEl.innerHTML = triggers.map(tr => `
          <article class="trigger-card">
            <div class="trigger-card__head">
              <span class="trigger-card__tag">
                <span class="spark-bolt">⚡</span>
                <strong>${escHtml(tr.tag)}</strong>
              </span>
              <span class="trigger-badge ${tr.kind === 'earnings' ? 'badge-earnings' : ''}">${escHtml(tr.badge)}</span>
            </div>
            <p class="trigger-card__body">${escHtml(tr.summary)}</p>
            ${tr.url ? `<a class="trigger-card__link" href="${escHtml(tr.url)}" target="_blank" rel="noopener">Open Filing PDF ↗</a>` : ''}
          </article>
        `).join('');
      }
    }

    syncWatchlistButtonState();
  }

  // ─── Dynamic SQLite Watchlist Integration ────────────────────────
  async function loadWatchlists() {
    const bodyEl = document.getElementById('watchlist-dropdown-body');
    try {
      const res = await fetch('/api/v1/watchlist');
      if (!res.ok) return;
      const json = await res.json();
      watchlistSections = Array.isArray(json.data) ? json.data : [];
      watchlistTickers = new Set();

      watchlistSections.forEach(sec => {
        (sec.items || []).forEach(sym => watchlistTickers.add(String(sym).toUpperCase()));
      });

      if (bodyEl) {
        if (watchlistSections.length === 0) {
          bodyEl.innerHTML = '<div class="dropdown-empty">No saved watchlist items yet. Click "+ Add Active".</div>';
        } else {
          bodyEl.innerHTML = watchlistSections.map(sec => {
            const items = sec.items || [];
            if (items.length === 0) return '';
            return `
              <div class="wl-section-title">${escHtml(sec.name)}</div>
              ${items.map(sym => `
                <button type="button" class="wl-item-row ${sym === currentSymbol ? 'is-active' : ''}" data-wl-sym="${escHtml(sym)}">
                  <span>${escHtml(sym)}</span>
                  <span>→</span>
                </button>
              `).join('')}
            `;
          }).join('') || '<div class="dropdown-empty">Watchlist empty.</div>';

          bodyEl.querySelectorAll('.wl-item-row').forEach(btn => {
            btn.addEventListener('click', () => {
              const dd = document.getElementById('watchlist-dropdown');
              if (dd) dd.style.display = 'none';
              switchSymbol(btn.dataset.wlSym);
            });
          });
        }
      }
      syncWatchlistButtonState();
    } catch (e) {
      console.debug('Watchlist load skipped:', e);
    }
  }

  function syncWatchlistButtonState() {
    const inList = watchlistTickers.has(currentSymbol);
    const rpBtn = document.getElementById('btn-rp-watchlist');
    if (rpBtn) {
      rpBtn.textContent = inList ? '★ In Watchlist' : '★ + Watchlist';
    }
  }

  async function addCurrentToWatchlist() {
    try {
      let targetSec = watchlistSections[0];
      if (!targetSec) {
        await fetch('/api/v1/watchlist/sections', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'default', name: 'Charts Watchlist' }),
        });
        targetSec = { id: 'default', name: 'Charts Watchlist' };
      }

      const res = await fetch('/api/v1/watchlist/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ section_id: targetSec.id, ticker: currentSymbol }),
      });
      if (res.ok) {
        watchlistTickers.add(currentSymbol);
        await loadWatchlists();
      }
    } catch (e) {
      console.debug('Add to watchlist failed:', e);
    }
  }

  // ─── Reset Stale Symbol Widgets ───────────────────────────────────
  function resetSymbolWidgets(symbol) {
    currentBundle = null;
    const descEl = document.getElementById('hud-bio-desc');
    if (descEl) descEl.textContent = `Loading company overview & disclosures for ${symbol}...`;
    const tbody = document.getElementById('hud-fin-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="fin-empty">Loading 4Q financials...</td></tr>';
    const feedEl = document.getElementById('rp-triggers-feed');
    if (feedEl) feedEl.innerHTML = `<div class="dropdown-empty">Loading filings, concalls & triggers for ${escHtml(symbol)}...</div>`;
    const concallLbl = document.getElementById('header-concall-label');
    if (concallLbl) concallLbl.textContent = 'Concall';
    const trustLbl = document.getElementById('header-trust-label');
    if (trustLbl) trustLbl.textContent = 'Trust --%';
    const aiBtn = document.getElementById('btn-rp-ai-audit');
    if (aiBtn) {
      aiBtn.textContent = '✨ AI Concall Audit';
      aiBtn.title = 'Synthesize active theme and trust rationale via AI';
    }
  }

  // ─── Symbol Switching ─────────────────────────────────────────────
  async function switchSymbol(symbol) {
    if (!symbol) return;
    const upper = symbol.trim().toUpperCase();
    if (!upper || upper === currentSymbol) return;
    currentSymbol = upper;
    syncUrl(currentSymbol);
    resetSymbolWidgets(currentSymbol);
    updateTelemetry(currentSymbol);
    loadResearchBundle(currentSymbol, false);
    loadWatchlists();

    if (chart) {
      try {
        if (typeof chart.setMarket === 'function') {
          chart.setMarket({ symbol: `nse:${currentSymbol}`, timeframe: currentTimeframe });
        } else if (typeof chart.setData === 'function') {
          const bars = await fetchBarsFromApi(currentSymbol, '2y', '1d');
          chart.setData(bars);
        }
      } catch (e) {
        console.warn('Error setting chart market:', e);
        const bars = await fetchBarsFromApi(currentSymbol, '2y', '1d');
        if (chart.setData) chart.setData(bars);
      }
    }
  }

  // ─── UI Event Bindings ────────────────────────────────────────────
  function bindTopControls() {
    // Timeframes
    const tfButtons = document.querySelectorAll('#timeframe-buttons .btn-group-item');
    tfButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        tfButtons.forEach(b => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        currentTimeframe = btn.dataset.tf;
        const overlayTf = document.getElementById('overlay-tf');
        if (overlayTf) overlayTf.textContent = currentTimeframe;

        if (chart && typeof chart.setMarket === 'function') {
          chart.setMarket({ timeframe: currentTimeframe });
        }
      });
    });

    // Presets: M (MA Stack), L (HUD Overlays), E (Timeline Marks)
    document.getElementById('btn-preset-ma')?.addEventListener('click', () => {
      applyMaPreset(!maPresetEnabled);
    });

    document.getElementById('btn-preset-hud')?.addEventListener('click', () => {
      hudVisible = !hudVisible;
      document.getElementById('btn-preset-hud')?.classList.toggle('is-active', hudVisible);
      document.getElementById('chart-canvas-stage')?.classList.toggle('hud-hidden', !hudVisible);
    });

    document.getElementById('btn-preset-marks')?.addEventListener('click', () => {
      marksEnabled = !marksEnabled;
      document.getElementById('btn-preset-marks')?.classList.toggle('is-active', marksEnabled);
      renderTimelineMarks();
    });

    // Mark group filter chips in bottom bar
    document.querySelectorAll('#marks-legend .mark-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const grp = chip.dataset.markGroup;
        if (enabledMarkGroups.has(grp)) {
          enabledMarkGroups.delete(grp);
          chip.classList.remove('is-active');
        } else {
          enabledMarkGroups.add(grp);
          chip.classList.add('is-active');
        }
        renderTimelineMarks();
      });
    });

    // Benchmark Strip toggle & selector
    const benchBtn = document.getElementById('btn-toggle-benchmark');
    const benchStrip = document.getElementById('chart-benchmark-strip');
    const toggleBench = (show) => {
      if (!benchStrip) return;
      benchStrip.classList.toggle('is-hidden', !show);
      if (benchBtn) benchBtn.classList.toggle('is-active', show);
    };
    benchBtn?.addEventListener('click', () => {
      toggleBench(benchStrip.classList.contains('is-hidden'));
    });
    document.getElementById('btn-bench-close')?.addEventListener('click', () => toggleBench(false));

    document.querySelectorAll('#benchmark-buttons .bench-btn').forEach(b => {
      b.addEventListener('click', () => loadBenchmark(b.dataset.bench));
    });

    // Theme toggle
    document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
      applyTheme(currentTheme === 'dark' ? 'light' : 'dark', true);
    });

    // Right Research Sidebar toggle
    const sidebar = document.getElementById('chart-research-panel');
    const sideBtn = document.getElementById('btn-toggle-sidebar');
    const toggleSidebar = (open) => {
      if (!sidebar) return;
      sidebar.classList.toggle('is-collapsed', !open);
      if (sideBtn) sideBtn.classList.toggle('is-active', open);
    };
    sideBtn?.addEventListener('click', () => toggleSidebar(sidebar.classList.contains('is-collapsed')));
    document.getElementById('btn-rp-close')?.addEventListener('click', () => toggleSidebar(false));

    // Auto-collapse right research sidebar on mobile viewports so the chart fills the screen
    const syncResponsiveSidebar = () => {
      if (window.innerWidth <= 960) {
        toggleSidebar(false);
      }
    };
    syncResponsiveSidebar();
    window.addEventListener('resize', () => {
      if (window.innerWidth <= 960 && !sidebar?.classList.contains('is-collapsed')) {
        toggleSidebar(false);
      }
    });

    // Financials matrix minimize
    document.getElementById('btn-min-fin')?.addEventListener('click', (e) => {
      const card = document.getElementById('hud-financials-card');
      if (!card) return;
      const collapsed = card.classList.toggle('is-collapsed');
      e.target.textContent = collapsed ? '+' : '–';
    });

    // Popovers (Watchlist, Indicators, Concall, Trust)
    const popPairs = [
      ['watchlist-toggle-btn', 'watchlist-dropdown'],
      ['indicators-toggle-btn', 'indicators-dropdown'],
      ['btn-concall-pill', 'concall-popover'],
      ['btn-trust-pill', 'trust-popover'],
    ];

    popPairs.forEach(([btnId, popId]) => {
      const btn = document.getElementById(btnId);
      const pop = document.getElementById(popId);
      if (!btn || !pop) return;

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = pop.style.display !== 'block';
        popPairs.forEach(([, otherId]) => {
          const other = document.getElementById(otherId);
          if (other) other.style.display = 'none';
        });
        pop.style.display = willOpen ? 'block' : 'none';
      });
    });

    document.addEventListener('click', (e) => {
      popPairs.forEach(([btnId, popId]) => {
        const btn = document.getElementById(btnId);
        const pop = document.getElementById(popId);
        if (pop && btn && !pop.contains(e.target) && !btn.contains(e.target)) {
          pop.style.display = 'none';
        }
      });
    });

    // Watchlist & AI Audit actions
    document.getElementById('btn-wl-add-current')?.addEventListener('click', addCurrentToWatchlist);
    document.getElementById('btn-rp-watchlist')?.addEventListener('click', addCurrentToWatchlist);
    document.getElementById('btn-rp-ai-audit')?.addEventListener('click', () => {
      loadResearchBundle(currentSymbol, true);
    });

    // Mark toast close
    document.getElementById('mark-toast-close')?.addEventListener('click', () => {
      const toast = document.getElementById('mark-detail-toast');
      if (toast) toast.style.display = 'none';
    });
  }

  function bindIndicatorsCheckboxes() {
    const dropdown = document.getElementById('indicators-dropdown');
    const countBadge = document.getElementById('active-indicators-count');
    if (!dropdown) return;

    dropdown.querySelectorAll('input[type="checkbox"]').forEach(cb => {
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
          const handle = activeIndicators.get(type);
          if (handle) {
            try {
              if (typeof chart.removeIndicator === 'function') chart.removeIndicator(handle.id);
              activeIndicators.delete(type);
            } catch (err) {
              console.warn(`Failed to remove indicator "${type}":`, err);
            }
          }
        }

        if (countBadge) {
          countBadge.textContent = activeIndicators.size;
          countBadge.style.display = activeIndicators.size > 0 ? 'inline-block' : 'none';
        }
      });
    });
  }

  function bindBottomRangeAndClock() {
    const rangeButtons = document.querySelectorAll('#range-buttons .range-btn');
    rangeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        rangeButtons.forEach(b => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        const range = btn.dataset.range;
        if (!chart) return;

        try {
          if (range === '5D' && typeof chart.setVisibleRange === 'function') {
            const now = Date.now();
            chart.setVisibleRange({ from: now - 5 * 86400000, to: now });
          } else if (typeof chart.setVisibleRangePreset === 'function') {
            chart.setVisibleRangePreset(range);
          }
        } catch (e) {
          console.debug('Range preset apply failed:', e);
        }
      });
    });

    const clockEl = document.getElementById('chart-ist-clock');
    const tick = () => {
      if (!clockEl) return;
      try {
        const ist = new Date().toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour12: false,
        });
        clockEl.textContent = `${ist} UTC+5:30`;
      } catch (_) {}
    };
    tick();
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = setInterval(tick, 1000);
  }

  // ─── Symbol Search Autocomplete ───────────────────────────────────
  function bindSymbolSearch() {
    const input = document.getElementById('symbol-search-input');
    const dropdown = document.getElementById('symbol-search-dropdown');
    if (!input || !dropdown) return;

    let debounceTimer = null;
    let selectedIndex = -1;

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
        selectedIndex = -1;
        return;
      }

      debounceTimer = setTimeout(async () => {
        try {
          const res = await fetch(`${API_BASE}/search?q=${encodeURIComponent(q)}`);
          if (!res.ok) return;
          const json = await res.json();
          renderDropdown(json.results || []);
        } catch (e) {
          console.debug('Search fetch error:', e);
        }
      }, 140);
    });

    function renderDropdown(items) {
      if (items.length === 0) {
        dropdown.innerHTML = '<div class="dropdown-empty">No matching NSE symbols</div>';
        dropdown.style.display = 'block';
        return;
      }

      selectedIndex = 0;
      dropdown.innerHTML = items.map((item, idx) => `
        <div class="symbol-search-item ${idx === 0 ? 'is-selected' : ''}" data-symbol="${escHtml(item.symbol)}">
          <div style="display:flex;align-items:center;min-width:0;">
            <span class="symbol-search-item__symbol">${escHtml(item.symbol)}</span>
            <span class="symbol-search-item__name">${escHtml(item.name || '')}</span>
          </div>
          <span class="symbol-search-item__tag">NSE</span>
        </div>
      `).join('');

      dropdown.style.display = 'block';
      dropdown.querySelectorAll('.symbol-search-item').forEach(el => {
        el.addEventListener('click', () => selectItem(el.dataset.symbol));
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
      if (e.key === 'ArrowDown' && items.length > 0) {
        e.preventDefault();
        selectedIndex = (selectedIndex + 1) % items.length;
        updateHighlight(items);
      } else if (e.key === 'ArrowUp' && items.length > 0) {
        e.preventDefault();
        selectedIndex = (selectedIndex - 1 + items.length) % items.length;
        updateHighlight(items);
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
        if (idx === selectedIndex) item.scrollIntoView({ block: 'nearest' });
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
    document.getElementById('btn-fit-view')?.addEventListener('click', () => {
      if (!chart) return;
      if (typeof chart.fitContent === 'function') chart.fitContent();
      else if (typeof chart.resetView === 'function') chart.resetView();
    });

    document.getElementById('btn-screenshot')?.addEventListener('click', () => {
      if (!chart) return;
      let canvas = null;
      if (typeof chart.screenshotCanvas === 'function') canvas = chart.screenshotCanvas();
      else if (typeof chart.screenshot === 'function') { chart.screenshot(); return; }
      if (!canvas) canvas = document.querySelector('#chart-app canvas');
      if (canvas) {
        try {
          const link = document.createElement('a');
          link.download = `${currentSymbol}_Vela_Chart_${new Date().toISOString().slice(0, 10)}.png`;
          link.href = canvas.toDataURL('image/png');
          link.click();
        } catch (e) {
          console.error('Screenshot download error:', e);
        }
      }
    });

    document.getElementById('btn-fullscreen')?.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen();
      }
    });
  }

  // ─── Chart Initialization ─────────────────────────────────────────
  async function initVela() {
    const container = document.querySelector(CONTAINER_SELECTOR);
    if (!container) return;

    // Load saved theme before booting Vela WebGL canvas
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') currentTheme = saved;
    } catch (_) {}
    applyTheme(currentTheme, false);

    currentSymbol = getUrlSymbol();
    syncUrl(currentSymbol);

    if (window.Vela && window.Vela.Vela) {
      const VelaClass = window.Vela.Vela;
      try {
        chart = new VelaClass(CONTAINER_SELECTOR, {
          symbol: `nse:${currentSymbol}`,
          timeframe: currentTimeframe,
          live: true,
          timezone: 'Asia/Kolkata',
          timeScale: { timezone: 'Asia/Kolkata' },
          theme: currentTheme,
          upColor: '#10b981',
          downColor: '#ef4444',
          volume: true,
          currentPriceLine: true,
          animations: true,
          glow: true,
        });

        if (window.NseProvider) {
          chart.data.registerProvider('nse', new window.NseProvider());
        }
        window.__velaChart = chart;
      } catch (err) {
        console.warn('Vela provider init failed, trying bar fallback:', err);
        try {
          const bars = await fetchBarsFromApi(currentSymbol, '2y', '1d');
          container.innerHTML = '';
          chart = new VelaClass(CONTAINER_SELECTOR, {
            data: bars,
            timeframe: currentTimeframe,
            timezone: 'Asia/Kolkata',
            timeScale: { timezone: 'Asia/Kolkata' },
            theme: currentTheme,
            upColor: '#10b981',
            downColor: '#ef4444',
            volume: true,
            currentPriceLine: true,
          });
          window.__velaChart = chart;
        } catch (innerErr) {
          console.error('Vela fallback failed:', innerErr);
        }
      }

      if (chart && typeof chart.on === 'function') {
        try {
          chart.on('mark:click', (mark) => showMarkToast(mark));
        } catch (_) {}
      }

      // Apply default 10E/21E/50S/200S preset cleanly after provider registers
      setTimeout(() => applyMaPreset(maPresetEnabled), 150);
    }

    // Bind controls and trigger concurrent data loads
    bindTopControls();
    bindIndicatorsCheckboxes();
    bindBottomRangeAndClock();
    bindSymbolSearch();
    bindUtilities();

    startLivePolling();
    loadWatchlists();
    loadBenchmark(currentBenchmark);
    loadResearchBundle(currentSymbol, false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initVela);
  } else {
    initVela();
  }
})();
