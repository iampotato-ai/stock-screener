// ============================================================================
// MomentumScan — Relative Rotation Graph (RRG) Module
// Handles Sectors JdK RS/Momentum Timeline Canvas, Stocks Scatter Overlay,
// Quadrant & Sector Drill-Downs, Backfill/Snap Actions, and Sector Heatmap.
// ============================================================================

(function () {
    'use strict';

    // --- Shared Module State ---
    window.rrgChartInstance = null;
    window.rrgViewMode = 'sectors'; // 'sectors' | 'stocks'

    let rrgHistoryFrames = [];
    let rrgCurrentFrame = 0;
    let rrgAnimTimer = null;
    const RRG_ANIM_INTERVAL_MS = 600;

    let rrgScale = { rsMin: 88, rsMax: 112, moMin: -6, moMax: 6 };
    let rrgHoveredSector = null;
    let rrgMouseX = null;
    let rrgMouseY = null;
    let rrgCanvasHitTargets = [];

    let rrgActiveQuadrant = 'all'; // 'all' | 'Leading' | 'Improving' | 'Weakening' | 'Lagging'
    let rrgSelectedSector = 'all';
    let rrgTrailLength = 12;       // 4 | 8 | 12
    let rrgScreenerOnly = false;
    let rrgStockSearch = '';
    let rrgSidebarBucket = 'opps'; // 'opps' | 'Leading' | 'Improving' | 'Weakening'

    let rrgLastStocksPayload = { all: [], type: 'sectors' };
    let rrgResizeObserver = null;
    let rrgResizeRaf = null;
    let rrgScrubberPending = false;
    let rrgControllersBound = false;

    const RRG_SECTOR_COLORS = {
        'Capital Goods': '#6366f1',
        'Metals': '#f59e0b',
        'Industrial': '#10b981',
        'Financial Services': '#3b82f6',
        'IT': '#8b5cf6',
        'Healthcare': '#ec4899',
        'Consumer': '#f97316',
        'Energy': '#14b8a6',
        'Infrastructure': '#84cc16',
        'Auto': '#ef4444',
        'Finance': '#3b82f6',
        'Technology Services': '#8b5cf6',
        'Health Technology': '#ec4899',
        'Health Services': '#ec4899',
        'Electronic Technology': '#8b5cf6',
        'Retail Trade': '#f97316',
        'Producer Manufacturing': '#6366f1',
        'Process Industries': '#f59e0b',
        'Consumer Services': '#f97316',
        'Consumer Non-Durables': '#fb923c',
        'Consumer Durables': '#f97316',
        'Non-Energy Minerals': '#f59e0b',
        'Utilities': '#14b8a6',
        'Energy Minerals': '#0d9488',
        'Transportation': '#84cc16',
        'Commercial Services': '#84cc16',
        'Industrial Services': '#10b981',
        'Communications': '#a855f7'
    };
    const RRG_DEFAULT_COLOR = '#94a3b8';

    function esc(text) {
        if (typeof window.escapeHtml === 'function') {
            return window.escapeHtml(text);
        }
        return String(text ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function safeMedian(values) {
        if (typeof window.getMedian === 'function') {
            return window.getMedian([...values]);
        }
        if (!values || !values.length) return 0;
        const sorted = [...values].sort((a, b) => a - b);
        const half = Math.floor(sorted.length / 2);
        return (sorted.length % 2) ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2.0;
    }

    function getRRGTheme() {
        const isLight = (document.body.getAttribute('data-theme') || 'dark') === 'light';
        return isLight ? {
            isLight: true,
            quadLeadingBg: 'rgba(16, 185, 129, 0.08)',
            quadWeakeningBg: 'rgba(245, 158, 11, 0.08)',
            quadLaggingBg: 'rgba(239, 68, 68, 0.07)',
            quadImprovingBg: 'rgba(59, 130, 246, 0.08)',
            quadLabel: 'rgba(15, 23, 42, 0.55)',
            axisCrosshair: 'rgba(15, 23, 42, 0.30)',
            gridLine: 'rgba(15, 23, 42, 0.08)',
            tickText: '#475569',
            axisTitle: '#334155',
            pillBg: 'rgba(255, 255, 255, 0.90)',
            pillBgHover: '#ffffff',
            pillBorder: 'rgba(15, 23, 42, 0.16)',
            pillText: '#0f172a',
            pillTextMuted: '#475569',
            headStroke: '#ffffff',
            tooltipBg: 'rgba(255, 255, 255, 0.97)',
            tooltipText: '#0f172a',
            tooltipSub: '#475569',
            chartGrid: 'rgba(15, 23, 42, 0.10)',
            chartTick: '#475569',
            universeDotBg: 'rgba(100, 116, 139, 0.28)',
            universeDotBorder: 'rgba(100, 116, 139, 0.50)',
            universeLabel: 'rgba(71, 85, 105, 0.78)',
            screenerLabel: 'rgba(194, 65, 12, 0.96)'
        } : {
            isLight: false,
            quadLeadingBg: 'rgba(16, 185, 129, 0.05)',
            quadWeakeningBg: 'rgba(245, 158, 11, 0.05)',
            quadLaggingBg: 'rgba(239, 68, 68, 0.05)',
            quadImprovingBg: 'rgba(59, 130, 246, 0.05)',
            quadLabel: 'rgba(226, 232, 240, 0.52)',
            axisCrosshair: 'rgba(226, 232, 240, 0.22)',
            gridLine: 'rgba(148, 163, 184, 0.10)',
            tickText: 'rgba(148, 163, 184, 0.85)',
            axisTitle: 'rgba(203, 213, 225, 0.82)',
            pillBg: 'rgba(15, 23, 42, 0.72)',
            pillBgHover: 'rgba(15, 23, 42, 0.94)',
            pillBorder: 'rgba(148, 163, 184, 0.18)',
            pillText: '#f8fafc',
            pillTextMuted: 'rgba(226, 232, 240, 0.86)',
            headStroke: 'rgba(255, 255, 255, 0.75)',
            tooltipBg: 'rgba(15, 23, 42, 0.96)',
            tooltipText: '#f8fafc',
            tooltipSub: 'rgba(203, 213, 225, 0.85)',
            chartGrid: 'rgba(148, 163, 184, 0.12)',
            chartTick: '#94a3b8',
            universeDotBg: 'rgba(148, 163, 184, 0.25)',
            universeDotBorder: 'rgba(148, 163, 184, 0.48)',
            universeLabel: 'rgba(148, 163, 184, 0.65)',
            screenerLabel: 'rgba(251, 146, 60, 0.96)'
        };
    }

    function getWatchlistTickerSet() {
        const set = new Set();
        if (typeof watchlistSections !== 'undefined' && Array.isArray(watchlistSections)) {
            watchlistSections.forEach(sec => {
                (sec.stocks || []).forEach(st => {
                    const t = (st.clean_ticker || st.ticker || '').toUpperCase();
                    if (t) set.add(t);
                });
            });
        }
        return set;
    }

    function syncQuadrantPillActiveState() {
        document.querySelectorAll('#rrg-quadrant-pills .rrg-quad-card').forEach(btn => {
            const quad = btn.getAttribute('data-quadrant');
            const isActive = rrgActiveQuadrant === quad;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
    }

    function updateQuadrantKPIStrip(counts) {
        const map = {
            Leading: document.getElementById('rrg-quad-count-leading'),
            Improving: document.getElementById('rrg-quad-count-improving'),
            Weakening: document.getElementById('rrg-quad-count-weakening'),
            Lagging: document.getElementById('rrg-quad-count-lagging')
        };
        Object.keys(map).forEach(q => {
            if (map[q]) map[q].textContent = String((counts && counts[q]) || 0);
        });
        syncQuadrantPillActiveState();
    }

    function calcNiceStep(approxStep) {
        if (!isFinite(approxStep) || approxStep <= 0) return 1;
        const mag = Math.pow(10, Math.floor(Math.log10(approxStep)));
        const residual = approxStep / mag;
        if (residual <= 1.5) return 1 * mag;
        if (residual <= 3.0) return 2 * mag;
        if (residual <= 7.0) return 5 * mag;
        return 10 * mag;
    }

    function updateRRGScaleLimits(frames) {
        if (!frames || !frames.length) {
            rrgScale = { rsMin: 88, rsMax: 112, moMin: -6, moMax: 6 };
            return;
        }
        let maxDevX = 3.0;
        let maxDevY = 1.0;

        frames.forEach(f => {
            if (!f.sectors) return;
            f.sectors.forEach(s => {
                const devX = Math.abs((s.jdk_rs || 100) - 100.0);
                const devY = Math.abs(s.jdk_rs_momentum || 0);
                if (devX > maxDevX) maxDevX = devX;
                if (devY > maxDevY) maxDevY = devY;
            });
        });

        const deltaX = maxDevX * 1.22;
        const deltaY = maxDevY * 1.25;

        rrgScale = {
            rsMin: 100.0 - deltaX,
            rsMax: 100.0 + deltaX,
            moMin: -deltaY,
            moMax: deltaY
        };
    }

    function syncRRGModeUI() {
        const isSectors = window.rrgViewMode === 'sectors';
        const btnSectors = document.getElementById('btn-rrg-sectors');
        const btnStocks = document.getElementById('btn-rrg-stocks');
        const timelineBar = document.getElementById('rrg-timeline-bar');
        const stocksToolbar = document.getElementById('rrg-stocks-toolbar');
        const rrgCanvas = document.getElementById('rrg-canvas');
        const rrgChart = document.getElementById('rrgChart');
        const modeBadge = document.getElementById('rrg-mode-badge');
        const axisCaption = document.getElementById('rrg-axis-caption');
        const labelBar = document.getElementById('rrg-sector-label-bar');

        if (btnSectors) {
            btnSectors.classList.toggle('active', isSectors);
            btnSectors.classList.toggle('btn-primary', isSectors);
            btnSectors.classList.toggle('btn-secondary', !isSectors);
            btnSectors.setAttribute('aria-selected', isSectors ? 'true' : 'false');
        }
        if (btnStocks) {
            btnStocks.classList.toggle('active', !isSectors);
            btnStocks.classList.toggle('btn-primary', !isSectors);
            btnStocks.classList.toggle('btn-secondary', isSectors);
            btnStocks.setAttribute('aria-selected', !isSectors ? 'true' : 'false');
        }

        if (timelineBar) timelineBar.style.display = isSectors ? 'flex' : 'none';
        if (stocksToolbar) stocksToolbar.style.display = isSectors ? 'none' : 'flex';
        if (rrgCanvas) rrgCanvas.style.display = isSectors ? 'block' : 'none';
        if (rrgChart) rrgChart.style.display = isSectors ? 'none' : 'block';
        if (isSectors && labelBar) labelBar.style.display = 'none';

        if (modeBadge) {
            modeBadge.textContent = isSectors
                ? 'JdK RS-Ratio × RS-Momentum'
                : '1M Excess × 1W Excess vs NSE Median';
        }
        if (axisCaption) {
            axisCaption.innerHTML = isSectors
                ? '<span><strong>X-Axis:</strong> JdK RS-Ratio (100 Baseline) &nbsp;|&nbsp; <strong>Y-Axis:</strong> 1W RS-Momentum (0 Baseline)</span><span>Click any sector bubble to inspect stocks · Hover to isolate trail</span>'
                : '<span><strong>X-Axis:</strong> 1M Return vs Market Median &nbsp;|&nbsp; <strong>Y-Axis:</strong> 1W Return vs Market Median</span><span>Click any dot to open Trade Drawer · Star ★ = Watchlist</span>';
        }
    }

    function setRRGViewMode(mode, sectorFilter) {
        const nextMode = mode === 'stocks' ? 'stocks' : 'sectors';
        window.rrgViewMode = nextMode;
        if (sectorFilter !== undefined) {
            rrgSelectedSector = sectorFilter || 'all';
        }
        const sectorSel = document.getElementById('rrg-sector-select');
        if (sectorSel && rrgSelectedSector) {
            sectorSel.value = rrgSelectedSector;
        }
        renderRRG();
    }

    function renderRRG() {
        syncRRGModeUI();
        initRRGControllers();
        initRRGResizeObserver();

        if (window.rrgViewMode === 'sectors') {
            const weeksSelect = document.getElementById('rrg-weeks-select');
            const weeks = weeksSelect ? parseInt(weeksSelect.value, 10) : 12;
            loadRRGHistory(weeks);
        } else {
            stopRRGAnimation();
            const emptyOverlay = document.getElementById('rrg-empty-overlay');
            if (emptyOverlay) emptyOverlay.style.display = 'none';
            renderStaticStocksRRG();
        }

        if (typeof window.renderSectorHeatmap === 'function') {
            window.renderSectorHeatmap();
        }
    }

    function populateRRGSectorDropdown() {
        const sel = document.getElementById('rrg-sector-select');
        if (!sel || typeof universeData === 'undefined' || !Array.isArray(universeData)) return;

        const sectors = Array.from(new Set(universeData.map(s => s.sector).filter(Boolean))).sort();
        const prev = rrgSelectedSector || 'all';
        const optionsHtml = ['<option value="all">All Sectors</option>']
            .concat(sectors.map(sec => `<option value="${esc(sec)}">${esc(sec)}</option>`))
            .join('');
        if (sel.dataset.sectorsCount !== String(sectors.length)) {
            sel.innerHTML = optionsHtml;
            sel.dataset.sectorsCount = String(sectors.length);
        }
        sel.value = sectors.includes(prev) ? prev : 'all';
    }

    function renderStaticStocksRRG() {
        if (typeof universeData === 'undefined' || !Array.isArray(universeData) || universeData.length === 0) return;

        populateRRGSectorDropdown();
        const theme = getRRGTheme();
        const watchlistSet = getWatchlistTickerSet();

        const validW = universeData.map(s => s.perf_w).filter(v => v !== null && !isNaN(v));
        const validM = universeData.map(s => s.perf_m).filter(v => v !== null && !isNaN(v));
        const benchW = safeMedian(validW);
        const benchM = safeMedian(validM);

        const activeSector = rrgSelectedSector && rrgSelectedSector !== 'all' ? rrgSelectedSector : null;
        const sectorStocks = activeSector
            ? universeData.filter(s => s.sector === activeSector)
            : universeData;

        const screenerList = (typeof filteredStocks !== 'undefined' && Array.isArray(filteredStocks)) ? filteredStocks : [];
        const screenerTickerSet = new Set(screenerList.map(s => (s.clean_ticker || s.ticker || '').toUpperCase()));

        // Map base points and accumulate Quadrant Strip totals before quadrant pill filter
        const quadCounts = { Leading: 0, Improving: 0, Weakening: 0, Lagging: 0 };
        const searchQ = (rrgStockSearch || '').trim().toUpperCase();

        const mappedAll = sectorStocks.map(s => {
            const ticker = (s.clean_ticker || s.ticker || '').toUpperCase();
            const x = (s.perf_m || 0) - benchM;
            const y = (s.perf_w || 0) - benchW;
            const dist = Math.sqrt(x * x + y * y);
            const quadrant = (x >= 0 && y >= 0) ? 'Leading'
                           : (x < 0 && y >= 0) ? 'Improving'
                           : (x < 0 && y < 0) ? 'Lagging'
                           : 'Weakening';
            const isScreener = screenerTickerSet.has(ticker);
            const isWatchlist = watchlistSet.has(ticker);

            if (!rrgScreenerOnly || isScreener) {
                quadCounts[quadrant]++;
            }

            return {
                x,
                y,
                dist,
                label: ticker,
                sector: s.sector || '',
                quadrant,
                isScreener,
                isWatchlist,
                isSearchMatch: searchQ.length > 0 && ticker.includes(searchQ)
            };
        });

        updateQuadrantKPIStrip(quadCounts);

        // Apply active filters (Screener-only, Quadrant, Ticker search)
        const visiblePoints = mappedAll.filter(pt => {
            if (rrgScreenerOnly && !pt.isScreener) return false;
            if (rrgActiveQuadrant !== 'all' && pt.quadrant !== rrgActiveQuadrant) return false;
            if (searchQ && !pt.isSearchMatch && !pt.isScreener && !pt.isWatchlist) return false;
            return true;
        });

        const universeOnlyPoints = [];
        const screenerPoints = [];
        const highlightPoints = [];

        visiblePoints.forEach(pt => {
            if (pt.isSearchMatch || pt.isWatchlist) {
                highlightPoints.push(pt);
            } else if (pt.isScreener) {
                screenerPoints.push(pt);
            } else {
                universeOnlyPoints.push(pt);
            }
        });

        // Update Sector Label Bar & Stocks count pill
        const rrgLabelBar = document.getElementById('rrg-sector-label-bar');
        const rrgSectorLabel = document.getElementById('rrg-sector-label');
        const openScreenerBtn = document.getElementById('btn-rrg-open-screener');
        if (rrgLabelBar && rrgSectorLabel) {
            if (activeSector) {
                rrgSectorLabel.textContent = `Sector Focus: ${activeSector} (${visiblePoints.length} / ${sectorStocks.length} stocks)`;
                rrgLabelBar.style.display = 'flex';
                if (openScreenerBtn) openScreenerBtn.style.display = 'inline-flex';
            } else if (rrgActiveQuadrant !== 'all') {
                rrgSectorLabel.textContent = `Quadrant Filter: ${rrgActiveQuadrant} (${visiblePoints.length} stocks)`;
                rrgLabelBar.style.display = 'flex';
                if (openScreenerBtn) openScreenerBtn.style.display = 'none';
            } else {
                rrgLabelBar.style.display = 'none';
            }
        }

        const countPill = document.getElementById('rrg-stocks-count-pill');
        if (countPill) {
            countPill.textContent = `${visiblePoints.length} plotted (${screenerPoints.length + highlightPoints.filter(p => p.isScreener).length} screener)`;
        }

        // Update Rotation Desk Sidebar
        const sidebarItems = visiblePoints.map(p => ({
            ticker: p.label,
            quadrant: p.quadrant,
            dist: p.dist,
            rs: p.x,
            mom: p.y,
            isScreener: p.isScreener,
            isWatchlist: p.isWatchlist,
            sector: p.sector
        }));
        updateRRGResultsUI(sidebarItems, 'stocks');

        const canvas = document.getElementById('rrgChart');
        if (!canvas || typeof Chart === 'undefined') return;
        const ctx = canvas.getContext('2d');
        if (window.rrgChartInstance) window.rrgChartInstance.destroy();

        const universeDataset = {
            label: 'Universe',
            data: universeOnlyPoints,
            backgroundColor: theme.universeDotBg,
            borderColor: theme.universeDotBorder,
            borderWidth: 1,
            pointRadius: 3.5,
            pointHoverRadius: 5.5,
            order: 3
        };

        const screenerDataset = {
            label: 'Screener Picks',
            data: screenerPoints,
            backgroundColor: 'rgba(251, 146, 60, 0.90)',
            borderColor: 'rgba(253, 186, 116, 1)',
            borderWidth: 1.5,
            pointRadius: 5.2,
            pointHoverRadius: 7.5,
            order: 2
        };

        const highlightDataset = {
            label: 'Watchlist / Search',
            data: highlightPoints,
            backgroundColor: 'rgba(250, 204, 21, 0.95)',
            borderColor: '#ffffff',
            borderWidth: 1.8,
            pointRadius: 6.5,
            pointHoverRadius: 9,
            pointStyle: 'rectRot',
            order: 1
        };

        const quadrantPlugin = {
            id: 'rrgStockQuadrants',
            beforeDraw: (chart) => {
                const { ctx: c, chartArea: { top, bottom, left, right }, scales: { x, y } } = chart;
                c.save();
                const clampX = Math.max(left, Math.min(right, x.getPixelForValue(0)));
                const clampY = Math.max(top, Math.min(bottom, y.getPixelForValue(0)));

                c.fillStyle = theme.quadLeadingBg;
                c.fillRect(clampX, top, right - clampX, clampY - top);
                c.fillStyle = theme.quadWeakeningBg;
                c.fillRect(clampX, clampY, right - clampX, bottom - clampY);
                c.fillStyle = theme.quadLaggingBg;
                c.fillRect(left, clampY, clampX - left, bottom - clampY);
                c.fillStyle = theme.quadImprovingBg;
                c.fillRect(left, top, clampX - left, clampY - top);

                // Bold (0, 0) center crosshairs
                c.strokeStyle = theme.axisCrosshair;
                c.lineWidth = 1.25;
                c.beginPath();
                c.moveTo(left, clampY); c.lineTo(right, clampY);
                c.moveTo(clampX, top); c.lineTo(clampX, bottom);
                c.stroke();

                // Subtle corner quadrant titles
                c.font = '700 11px Inter, sans-serif';
                c.fillStyle = theme.quadLabel;
                c.textAlign = 'right';
                c.fillText('LEADING', right - 10, top + 18);
                c.fillText('WEAKENING', right - 10, bottom - 10);
                c.textAlign = 'left';
                c.fillText('IMPROVING', left + 10, top + 18);
                c.fillText('LAGGING', left + 10, bottom - 10);
                c.restore();
            }
        };

        // Smart de-conflicted labels: always label Watchlist/Search matches + top 25 Screener Picks;
        // also label Universe points if sparse (<= 55 total)
        const labelsPlugin = {
            id: 'rrgStockLabels',
            afterDatasetsDraw: (chart) => {
                const { ctx: c, data, chartArea } = chart;
                const total = data.datasets.reduce((s, d) => s + d.data.length, 0);
                const placedBoxes = [];

                const fitsWithoutOverlap = (bx, by, bw, bh) => {
                    if (bx < chartArea.left || bx + bw > chartArea.right || by < chartArea.top || by + bh > chartArea.bottom) {
                        return false;
                    }
                    return !placedBoxes.some(b =>
                        bx < b.x + b.w + 4 &&
                        bx + bw + 4 > b.x &&
                        by < b.y + b.h + 2 &&
                        by + bh + 2 > b.y
                    );
                };

                c.save();
                c.textAlign = 'left';
                c.textBaseline = 'middle';

                // Order: Highlight (ds 2) -> Screener (ds 1) -> Universe if total <= 55 (ds 0)
                const dsOrder = total <= 55 ? [2, 1, 0] : [2, 1];
                let screenerLabelsDrawn = 0;

                dsOrder.forEach(dsIdx => {
                    const dataset = data.datasets[dsIdx];
                    if (!dataset || !dataset.data.length) return;
                    const meta = chart.getDatasetMeta(dsIdx);

                    // Prioritize Leading & Improving leaders further from center
                    const indexed = dataset.data.map((pt, idx) => ({ pt, idx }));
                    indexed.sort((a, b) => {
                        const aGood = (a.pt.quadrant === 'Leading' || a.pt.quadrant === 'Improving') ? 1 : 0;
                        const bGood = (b.pt.quadrant === 'Leading' || b.pt.quadrant === 'Improving') ? 1 : 0;
                        if (aGood !== bGood) return bGood - aGood;
                        return (b.pt.dist || 0) - (a.pt.dist || 0);
                    });

                    c.font = dsIdx === 0 ? '500 9px Inter, sans-serif' : '700 10px Inter, sans-serif';
                    c.fillStyle = dsIdx === 2 ? '#eab308' : (dsIdx === 1 ? theme.screenerLabel : theme.universeLabel);

                    indexed.forEach(({ pt, idx }) => {
                        if (dsIdx === 1 && screenerLabelsDrawn >= 25) return;
                        const el = meta.data[idx];
                        if (!el || el.hidden) return;
                        const text = (pt.isWatchlist ? '★ ' : '') + pt.label.substring(0, 10);
                        const tw = c.measureText(text).width;
                        const tx = el.x + 7;
                        const ty = el.y - 4;
                        if (dsIdx === 2 || fitsWithoutOverlap(tx, ty - 6, tw, 12)) {
                            c.fillText(text, tx, ty);
                            placedBoxes.push({ x: tx, y: ty - 6, w: tw, h: 12 });
                            if (dsIdx === 1) screenerLabelsDrawn++;
                        }
                    });
                });

                c.restore();
            }
        };

        const legendPlugin = {
            id: 'rrgStockLegend',
            afterDraw: (chart) => {
                const { ctx: c, chartArea: { top, right } } = chart;
                c.save();
                const lx = Math.max(20, right - 185);
                const ly = top + 28;
                c.font = '600 10px Inter, sans-serif';
                c.textAlign = 'left';

                // Screener Picks
                c.beginPath();
                c.arc(lx, ly + 4, 4, 0, Math.PI * 2);
                c.fillStyle = 'rgba(251, 146, 60, 0.95)';
                c.fill();
                c.fillStyle = theme.screenerLabel;
                c.fillText(`Screener Picks (${screenerPoints.length})`, lx + 9, ly + 8);

                // Watchlist / Match
                if (highlightPoints.length > 0) {
                    c.beginPath();
                    c.arc(lx, ly + 19, 4, 0, Math.PI * 2);
                    c.fillStyle = '#eab308';
                    c.fill();
                    c.fillStyle = theme.isLight ? '#a16207' : '#facc15';
                    c.fillText(`Watchlist / Match (${highlightPoints.length})`, lx + 9, ly + 23);
                }

                // Universe
                const uY = highlightPoints.length > 0 ? ly + 34 : ly + 19;
                c.beginPath();
                c.arc(lx, uY, 3.5, 0, Math.PI * 2);
                c.fillStyle = theme.universeDotBorder;
                c.fill();
                c.fillStyle = theme.tickText;
                c.fillText(`Universe (${universeOnlyPoints.length})`, lx + 9, uY + 4);

                c.restore();
            }
        };

        window.rrgChartInstance = new Chart(ctx, {
            type: 'scatter',
            data: { datasets: [universeDataset, screenerDataset, highlightDataset] },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                color: theme.chartTick,
                onClick: (event, elements) => {
                    if (!elements || elements.length === 0) return;
                    const el = elements[0];
                    const point = window.rrgChartInstance.data.datasets[el.datasetIndex]?.data[el.index];
                    if (point && point.label) {
                        window.openTradeDrawerFromRRG(point.label);
                    }
                },
                onHover: (event, elements) => {
                    canvas.style.cursor = elements.length > 0 ? 'pointer' : 'default';
                },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: theme.tooltipBg,
                        titleColor: theme.tooltipText,
                        bodyColor: theme.tooltipSub,
                        borderColor: theme.axisCrosshair,
                        borderWidth: 1,
                        callbacks: {
                            title: (items) => {
                                const raw = items[0]?.raw;
                                return raw ? `${raw.label}${raw.sector ? ' · ' + raw.sector : ''}` : '';
                            },
                            label: (item) => {
                                const pt = item.raw;
                                const flags = [
                                    pt.isWatchlist ? '★ Watchlist' : null,
                                    pt.isScreener ? 'Screener Pick' : 'NSE Universe',
                                    pt.quadrant
                                ].filter(Boolean).join(' · ');
                                return [
                                    `RS (1M vs Median): ${pt.x >= 0 ? '+' : ''}${pt.x.toFixed(1)}%`,
                                    `Momentum (1W vs Median): ${pt.y >= 0 ? '+' : ''}${pt.y.toFixed(1)}%`,
                                    flags
                                ];
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        grid: { color: theme.chartGrid },
                        ticks: { color: theme.chartTick, callback: v => `${v > 0 ? '+' : ''}${v}%` },
                        title: { display: true, text: 'Relative Strength (1M vs Market Median %)', color: theme.axisTitle, font: { weight: '600', size: 11 } }
                    },
                    y: {
                        grid: { color: theme.chartGrid },
                        ticks: { color: theme.chartTick, callback: v => `${v > 0 ? '+' : ''}${v}%` },
                        title: { display: true, text: 'Relative Momentum (1W vs Market Median %)', color: theme.axisTitle, font: { weight: '600', size: 11 } }
                    }
                }
            },
            plugins: [quadrantPlugin, labelsPlugin, legendPlugin]
        });
    }

    function openTradeDrawerFromRRG(ticker) {
        const cleanTicker = String(ticker || '').toUpperCase();
        const screenerList = (typeof stocksData !== 'undefined' && Array.isArray(stocksData)) ? stocksData : [];
        const screenerStock = screenerList.find(s => (s.clean_ticker || '').toUpperCase() === cleanTicker || (s.ticker || '').toUpperCase() === cleanTicker);
        if (screenerStock && typeof window.openTradeDrawer === 'function') {
            window.openTradeDrawer(screenerStock.clean_ticker);
            return;
        }

        const uniList = (typeof universeData !== 'undefined' && Array.isArray(universeData)) ? universeData : [];
        const uStock = uniList.find(s => (s.ticker || '').toUpperCase() === cleanTicker || (s.clean_ticker || '').toUpperCase() === cleanTicker);
        if (!uStock) return;

        const stub = {
            clean_ticker: uStock.clean_ticker || uStock.ticker || cleanTicker,
            ticker: uStock.ticker || cleanTicker,
            description: uStock.ticker || cleanTicker,
            sector: uStock.sector || '',
            close: uStock.close || 0,
            perf_w: uStock.perf_w || 0,
            perf_m: uStock.perf_m || 0,
            setupLabel: '— Universe Stock',
            setupTags: [],
            swingband: null,
            ims_band: null,
            volDryUp: false,
            mtfScore: null,
            upcoming_earnings: null,
            SMA21: uStock.SMA21 || 0,
            SMA50: uStock.SMA50 || 0,
            _isUniverseOnly: true
        };

        window.currentTradeStock = stub;
        const overlay = document.getElementById('trade-drawer-overlay');
        const drawer = document.getElementById('trade-drawer');
        if (!overlay || !drawer) return;

        const dTicker = document.getElementById('drawer-ticker');
        const dName = document.getElementById('drawer-name');
        if (dTicker) dTicker.textContent = stub.clean_ticker;
        if (dName) dName.textContent = `${stub.sector || 'Unknown Sector'} · Universe Stock`;

        const sigContainer = document.getElementById('trade-drawer-signal-score');
        if (sigContainer) {
            sigContainer.innerHTML = `<div style="background:rgba(148,163,184,0.06); border:1px dashed rgba(148,163,184,0.2); border-radius:8px; padding:0.6rem; text-align:center; font-size:0.72rem; color:var(--color-text-muted);">Analyzing 360° Signal Score &amp; Trade Levels...</div>`;
            fetch(`/api/v1/signal-score/${encodeURIComponent(stub.clean_ticker)}?exchange=NSE&include_ai=true`)
                .then(r => r.ok ? r.json() : null)
                .then(sig => {
                    if (sig && window.renderSignalScoreCard) {
                        window.renderSignalScoreCard(sig, sigContainer);
                    }
                })
                .catch(() => { if (sigContainer) sigContainer.innerHTML = ''; });
        }

        const pillEl = document.getElementById('drawer-setup-pill');
        if (pillEl) {
            pillEl.className = 'setup-pill setup-pill-early';
            pillEl.textContent = 'Universe Stock';
        }

        const closePrice = parseFloat(stub.close) || 0;
        const priceEl = document.getElementById('drawer-current-price');
        if (priceEl) priceEl.textContent = closePrice > 0 ? `₹${closePrice.toFixed(2)}` : '—';

        ['drawer-earnings-warning', 'drawer-mtf-warning', 'drawer-vol-warning'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });

        const intelSection = document.getElementById('drawer-intelligence-section');
        if (intelSection) {
            intelSection.style.display = 'block';
            const aiResult = document.getElementById('drawer-ai-result');
            if (aiResult) {
                aiResult.innerHTML = `
                    <div style="padding: 1rem; background: rgba(251,146,60,0.08); border: 1px solid rgba(251,146,60,0.25); border-radius: 8px; text-align:center;">
                        <div style="font-size:0.85rem; font-weight:600; color:#fb923c; margin-bottom:0.35rem;">Outside Screener Filter</div>
                        <div style="font-size:0.75rem; color:var(--color-text-secondary);">
                            ${esc(stub.clean_ticker)} is active in NSE Universe but currently misses strict Screener criteria.
                        </div>
                        <div style="margin-top:0.65rem; font-size:0.75rem; color:var(--color-text-muted);">
                            1M: <strong style="color:${(stub.perf_m || 0) >= 0 ? '#10b981' : '#ef4444'}">${(stub.perf_m || 0) > 0 ? '+' : ''}${(stub.perf_m || 0).toFixed(1)}%</strong>
                            &nbsp;|&nbsp;
                            1W: <strong style="color:${(stub.perf_w || 0) >= 0 ? '#10b981' : '#ef4444'}">${(stub.perf_w || 0) > 0 ? '+' : ''}${(stub.perf_w || 0).toFixed(1)}%</strong>
                        </div>
                    </div>`;
            }
        }

        const historyContainer = document.getElementById('drawer-history-content');
        if (historyContainer) {
            historyContainer.innerHTML = '<div style="font-size:0.8rem;color:var(--color-text-muted);">No screener scan history for universe-only stocks.</div>';
        }

        const btnChart = document.getElementById('btn-drawer-chart');
        if (btnChart && typeof window.openTradingView === 'function') btnChart.onclick = () => window.openTradingView(stub.clean_ticker);
        const btnWatchlist = document.getElementById('btn-drawer-watchlist');
        if (btnWatchlist && typeof window.addToWatchlist === 'function') btnWatchlist.onclick = (e) => window.addToWatchlist(stub.clean_ticker, e);

        const mb = typeof marketBreadth !== 'undefined' ? marketBreadth : {};
        const rb = mb.regimeBand ?? 'Neutral';
        const rs = mb.regimeScore ?? 50;
        const sizingMap = {
            'Bull Run': { hint: 'Full size — bull conditions support aggressive positioning.', cls: 'regime-hint--bullish' },
            'Bullish': { hint: 'Normal size — bullish market supports standard risk.', cls: 'regime-hint--bullish' },
            'Neutral': { hint: 'Half size — mixed market. Reduce risk per trade by 50%.', cls: 'regime-hint--neutral' },
            'Bearish': { hint: 'Quarter size only — high stop-out risk in bearish conditions.', cls: 'regime-hint--bearish' },
            'Bear Market': { hint: 'Avoid new longs — bear market conditions active.', cls: 'regime-hint--danger' }
        };
        const sz = sizingMap[rb] ?? sizingMap['Neutral'];
        const hint = document.getElementById('drawer-regime-hint');
        if (hint) {
            hint.className = `drawer-regime-hint ${sz.cls}`;
            hint.innerHTML = `<span class="regime-hint-label">Market Regime</span><span class="regime-hint-band">${esc(rb)} (${rs}/100)</span><span class="regime-hint-guidance">${esc(sz.hint)}</span>`;
        }

        overlay.classList.add('open');
        drawer.classList.add('open');
    }

    function drawArrowHead(ctx, fromX, fromY, toX, toY, size, color) {
        const angle = Math.atan2(toY - fromY, toX - fromX);
        const tipX = toX;
        const tipY = toY;
        ctx.save();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - size * Math.cos(angle - Math.PI / 6), tipY - size * Math.sin(angle - Math.PI / 6));
        ctx.lineTo(tipX - size * Math.cos(angle + Math.PI / 6), tipY - size * Math.sin(angle + Math.PI / 6));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    }

    function renderRRGTimeline(frames, frameIdx) {
        const canvas = document.getElementById('rrg-canvas');
        if (!canvas || !frames || !frames.length) return;

        const theme = getRRGTheme();
        const box = document.getElementById('rrg-canvas-box');
        const rect = canvas.getBoundingClientRect();
        const W = Math.max(280, Math.round(rect.width || (box ? box.clientWidth : 600) || 600));
        const H = Math.max(280, Math.round(rect.height || (box ? box.clientHeight : 500) || 500));

        const dpr = window.devicePixelRatio || 1;
        canvas.width = W * dpr;
        canvas.height = H * dpr;

        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);

        const padL = 52;
        const padR = 26;
        const padT = 28;
        const padB = 40;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;

        const RS_MIN = rrgScale.rsMin;
        const RS_MAX = rrgScale.rsMax;
        const MO_MIN = rrgScale.moMin;
        const MO_MAX = rrgScale.moMax;

        const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
        const toX = rs => padL + ((clamp(rs, RS_MIN, RS_MAX) - RS_MIN) / (RS_MAX - RS_MIN)) * plotW;
        const toY = mom => (H - padB) - ((clamp(mom, MO_MIN, MO_MAX) - MO_MIN) / (MO_MAX - MO_MIN)) * plotH;

        const cx = toX(100.0);
        const cy = toY(0.0);

        // --- 1. Quadrant Backgrounds ---
        const quadrantFills = [
            { x: cx, y: padT, w: (W - padR) - cx, h: cy - padT, color: theme.quadLeadingBg, label: 'LEADING', pos: [W - padR - 10, padT + 18], align: 'right' },
            { x: cx, y: cy, w: (W - padR) - cx, h: (H - padB) - cy, color: theme.quadWeakeningBg, label: 'WEAKENING', pos: [W - padR - 10, H - padB - 10], align: 'right' },
            { x: padL, y: cy, w: cx - padL, h: (H - padB) - cy, color: theme.quadLaggingBg, label: 'LAGGING', pos: [padL + 10, H - padB - 10], align: 'left' },
            { x: padL, y: padT, w: cx - padL, h: cy - padT, color: theme.quadImprovingBg, label: 'IMPROVING', pos: [padL + 10, padT + 18], align: 'left' }
        ];
        quadrantFills.forEach(q => {
            ctx.fillStyle = q.color;
            ctx.fillRect(q.x, q.y, q.w, q.h);
            ctx.fillStyle = theme.quadLabel;
            ctx.font = '700 10.5px Inter, sans-serif';
            ctx.textAlign = q.align;
            ctx.fillText(q.label, q.pos[0], q.pos[1]);
        });

        // --- 2. Numeric Gridlines & Axis Ticks ---
        const xStep = calcNiceStep((RS_MAX - RS_MIN) / 4);
        const yStep = calcNiceStep((MO_MAX - MO_MIN) / 4);

        ctx.save();
        ctx.font = '500 10px "IBM Plex Mono", monospace';
        ctx.fillStyle = theme.tickText;
        ctx.strokeStyle = theme.gridLine;
        ctx.lineWidth = 1;

        // Vertical X ticks centered around 100
        for (let val = 100 - Math.ceil((100 - RS_MIN) / xStep) * xStep; val <= RS_MAX + 1e-6; val += xStep) {
            if (val < RS_MIN || val > RS_MAX) continue;
            const px = toX(val);
            ctx.beginPath();
            ctx.moveTo(px, padT);
            ctx.lineTo(px, H - padB);
            ctx.stroke();
            ctx.textAlign = 'center';
            ctx.fillText(Math.abs(val - 100) < 0.05 ? '100' : val.toFixed(xStep < 1 ? 1 : 0), px, H - padB + 14);
        }

        // Horizontal Y ticks centered around 0
        for (let val = -Math.ceil(Math.abs(MO_MIN) / yStep) * yStep; val <= MO_MAX + 1e-6; val += yStep) {
            if (val < MO_MIN || val > MO_MAX) continue;
            const py = toY(val);
            ctx.beginPath();
            ctx.moveTo(padL, py);
            ctx.lineTo(W - padR, py);
            ctx.stroke();
            ctx.textAlign = 'right';
            const lbl = Math.abs(val) < 0.05 ? '0' : `${val > 0 ? '+' : ''}${val.toFixed(yStep < 1 ? 1 : 0)}`;
            ctx.fillText(lbl, padL - 7, py + 3);
        }

        // Bold (100, 0) center crosshairs
        ctx.strokeStyle = theme.axisCrosshair;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(padL, cy); ctx.lineTo(W - padR, cy);
        ctx.moveTo(cx, padT); ctx.lineTo(cx, H - padB);
        ctx.stroke();

        // Outer plot border
        ctx.strokeStyle = theme.gridLine;
        ctx.lineWidth = 1;
        ctx.strokeRect(padL, padT, plotW, plotH);

        // Axis Titles
        ctx.fillStyle = theme.axisTitle;
        ctx.font = '600 10.5px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('JdK RS-Ratio (vs Benchmark = 100)', padL + plotW / 2, H - 8);

        ctx.save();
        ctx.translate(14, padT + plotH / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText('1W RS-Momentum (0 = Flat)', 0, 0);
        ctx.restore();
        ctx.restore();

        // --- 3. Prepare Current Frame Metrics, Quadrant Counts & Trails ---
        const clampedIdx = Math.max(0, Math.min(frameIdx, frames.length - 1));
        const currentFrame = frames[clampedIdx];
        const quadCounts = { Leading: 0, Improving: 0, Weakening: 0, Lagging: 0 };
        const currentSectorQuad = {};

        if (currentFrame && Array.isArray(currentFrame.sectors)) {
            currentFrame.sectors.forEach(s => {
                const q = s.quadrant || ((s.jdk_rs >= 100 && s.jdk_rs_momentum >= 0) ? 'Leading'
                    : (s.jdk_rs < 100 && s.jdk_rs_momentum >= 0) ? 'Improving'
                    : (s.jdk_rs < 100 && s.jdk_rs_momentum < 0) ? 'Lagging'
                    : 'Weakening');
                quadCounts[q] = (quadCounts[q] || 0) + 1;
                currentSectorQuad[s.sector] = q;
            });
        }
        updateQuadrantKPIStrip(quadCounts);

        const allSectors = [...new Set(frames.flatMap(f => (f.sectors || []).map(s => s.sector)))];
        const hasActiveHover = (rrgHoveredSector !== null);
        const lookbackStart = Math.max(0, clampedIdx - Math.max(1, rrgTrailLength - 1));

        rrgCanvasHitTargets = [];
        const placedLabelBoxes = [];
        const drawPillQueue = [];

        allSectors.forEach(sectorName => {
            const color = RRG_SECTOR_COLORS[sectorName] || RRG_DEFAULT_COLOR;
            const isHovered = (rrgHoveredSector === sectorName);
            const curQuad = currentSectorQuad[sectorName];
            const matchesQuad = (rrgActiveQuadrant === 'all' || curQuad === rrgActiveQuadrant);

            const trail = [];
            for (let i = lookbackStart; i <= clampedIdx; i++) {
                const frame = frames[i];
                const entry = frame?.sectors?.find(s => s.sector === sectorName);
                if (entry) {
                    trail.push({
                        x: toX(entry.jdk_rs),
                        y: toY(entry.jdk_rs_momentum),
                        score: entry.score || 50,
                        week: frame.week
                    });
                }
            }
            if (!trail.length) return;

            let opacityMult = 1.0;
            if (hasActiveHover) {
                opacityMult = isHovered ? 1.0 : 0.14;
            } else if (!matchesQuad) {
                opacityMult = 0.14;
            }

            // Trail lines
            for (let i = 1; i < trail.length; i++) {
                const alpha = (0.14 + (i / trail.length) * 0.62) * opacityMult;
                ctx.beginPath();
                ctx.strokeStyle = color + Math.round(alpha * 255).toString(16).padStart(2, '0');
                ctx.lineWidth = isHovered ? 3.0 : (matchesQuad ? 1.75 : 1.0);
                ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
                ctx.lineTo(trail[i].x, trail[i].y);
                ctx.stroke();
            }

            // Historical tail nodes
            for (let i = 0; i < trail.length - 1; i++) {
                const alpha = (0.15 + (i / trail.length) * 0.35) * opacityMult;
                const r = (3.5 + (trail[i].score / 100) * 2.5) * (isHovered ? 1.2 : 1.0);
                ctx.beginPath();
                ctx.arc(trail[i].x, trail[i].y, r, 0, Math.PI * 2);
                ctx.fillStyle = color + Math.round(alpha * 255).toString(16).padStart(2, '0');
                ctx.fill();
            }

            // Current bubble head
            const cur = trail[trail.length - 1];
            const curR = (6 + (cur.score / 100) * 4.5) * (isHovered ? 1.25 : 1.0);

            // Directional arrowhead on final segment if movement is visible
            if (trail.length >= 2 && opacityMult > 0.3) {
                const prev = trail[trail.length - 2];
                const segDist = Math.hypot(cur.x - prev.x, cur.y - prev.y);
                if (segDist > curR + 4) {
                    const ux = (cur.x - prev.x) / segDist;
                    const uy = (cur.y - prev.y) / segDist;
                    const tipX = cur.x - ux * (curR + 1);
                    const tipY = cur.y - uy * (curR + 1);
                    drawArrowHead(ctx, prev.x, prev.y, tipX, tipY, isHovered ? 8 : 6.5, color);
                }
            }

            ctx.save();
            if (isHovered) {
                ctx.shadowBlur = 12;
                ctx.shadowColor = color;
            }
            ctx.beginPath();
            ctx.arc(cur.x, cur.y, curR, 0, Math.PI * 2);
            const fillAlpha = Math.round((opacityMult < 0.5 ? 0.25 : 0.96) * 255).toString(16).padStart(2, '0');
            ctx.fillStyle = color + fillAlpha;
            ctx.fill();
            ctx.shadowBlur = 0;
            ctx.strokeStyle = opacityMult < 0.5 ? theme.gridLine : theme.headStroke;
            ctx.lineWidth = isHovered ? 2.0 : 1.4;
            ctx.stroke();
            ctx.restore();

            // Queue label pills so they render cleanly above dots
            if (isHovered || (!hasActiveHover && matchesQuad)) {
                drawPillQueue.push({
                    sectorName,
                    color,
                    isHovered,
                    cur,
                    curR
                });
            }

            rrgCanvasHitTargets.push({
                sector: sectorName,
                cx: cur.x,
                cy: cur.y,
                r: curR + 8,
                boxX: null,
                boxY: null,
                boxW: 0,
                boxH: 0
            });
        });

        // Draw Sector Pill Labels with basic collision offset avoidance
        drawPillQueue.sort((a, b) => (a.isHovered === b.isHovered ? b.cur.score - a.cur.score : (a.isHovered ? 1 : -1)));
        drawPillQueue.forEach(item => {
            const { sectorName, color, isHovered, cur, curR } = item;
            ctx.save();
            ctx.font = isHovered ? '700 11px Inter, sans-serif' : '600 9.5px Inter, sans-serif';
            const textWidth = ctx.measureText(sectorName).width;
            const bgW = textWidth + 10;
            const bgH = isHovered ? 18 : 15;

            const candidates = [
                [cur.x + curR + 5, cur.y - bgH / 2],
                [cur.x - curR - bgW - 5, cur.y - bgH / 2],
                [cur.x - bgW / 2, cur.y - curR - bgH - 4],
                [cur.x - bgW / 2, cur.y + curR + 4]
            ];

            let chosen = candidates[0];
            if (!isHovered) {
                const free = candidates.find(([px, py]) => {
                    if (px < padL || px + bgW > W - padR || py < padT || py + bgH > H - padB) return false;
                    return !placedLabelBoxes.some(b =>
                        px < b.x + b.w + 3 && px + bgW + 3 > b.x && py < b.y + b.h + 2 && py + bgH + 2 > b.y
                    );
                });
                if (!free) {
                    // Skip overlapping non-hovered pill so center stays clean; still clickable via dot
                    ctx.restore();
                    return;
                }
                chosen = free;
            } else {
                // Keep hovered pill strictly within canvas bounds
                chosen[0] = Math.max(padL, Math.min(W - padR - bgW, chosen[0]));
                chosen[1] = Math.max(padT, Math.min(H - padB - bgH, chosen[1]));
            }

            const [bgX, bgY] = chosen;
            placedLabelBoxes.push({ x: bgX, y: bgY, w: bgW, h: bgH });

            const targetRef = rrgCanvasHitTargets.find(t => t.sector === sectorName);
            if (targetRef) {
                targetRef.boxX = bgX;
                targetRef.boxY = bgY;
                targetRef.boxW = bgW;
                targetRef.boxH = bgH;
            }

            ctx.fillStyle = isHovered ? theme.pillBgHover : theme.pillBg;
            ctx.strokeStyle = isHovered ? color : theme.pillBorder;
            ctx.lineWidth = isHovered ? 1.2 : 0.75;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(bgX, bgY, bgW, bgH, 4);
            else ctx.rect(bgX, bgY, bgW, bgH);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isHovered ? theme.pillText : theme.pillTextMuted;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(sectorName, bgX + 5, bgY + bgH / 2 + 0.5);
            ctx.restore();
        });

        // --- 4. Floating Hover Tooltip ---
        if (rrgHoveredSector && rrgMouseX !== null && rrgMouseY !== null) {
            const entry = currentFrame?.sectors?.find(s => s.sector === rrgHoveredSector);
            if (entry) {
                ctx.save();
                const sectorColor = RRG_SECTOR_COLORS[rrgHoveredSector] || RRG_DEFAULT_COLOR;
                const prevFrame = clampedIdx > 0 ? frames[clampedIdx - 1] : null;
                const prevEntry = prevFrame?.sectors?.find(s => s.sector === rrgHoveredSector);
                const rsDelta = prevEntry ? (entry.jdk_rs - prevEntry.jdk_rs) : null;

                const line1 = `${rrgHoveredSector}`;
                const line2 = `JdK RS: ${(entry.jdk_rs || 100).toFixed(2)}${rsDelta !== null ? ` (${rsDelta >= 0 ? '+' : ''}${rsDelta.toFixed(2)} WoW)` : ''}`;
                const line3 = `1W Momentum: ${(entry.jdk_rs_momentum || 0) >= 0 ? '+' : ''}${(entry.jdk_rs_momentum || 0).toFixed(2)}`;
                const line4 = `Score: ${entry.score || 0} · ${entry.quadrant || 'Leading'} · Click to drill stocks`;

                ctx.font = '11px Inter, sans-serif';
                const tooltipW = Math.max(
                    ctx.measureText(line1).width,
                    ctx.measureText(line2).width,
                    ctx.measureText(line3).width,
                    ctx.measureText(line4).width
                ) + 20;
                const tooltipH = 74;

                let tx = rrgMouseX + 14;
                let ty = rrgMouseY + 14;
                if (tx + tooltipW > W - 6) tx = rrgMouseX - tooltipW - 14;
                if (ty + tooltipH > H - 6) ty = rrgMouseY - tooltipH - 14;
                tx = Math.max(6, tx);
                ty = Math.max(6, ty);

                ctx.shadowBlur = 14;
                ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
                ctx.fillStyle = theme.tooltipBg;
                ctx.strokeStyle = sectorColor;
                ctx.lineWidth = 1.25;
                ctx.beginPath();
                if (ctx.roundRect) ctx.roundRect(tx, ty, tooltipW, tooltipH, 6);
                else ctx.rect(tx, ty, tooltipW, tooltipH);
                ctx.fill();
                ctx.stroke();
                ctx.shadowBlur = 0;

                ctx.textAlign = 'left';
                ctx.textBaseline = 'alphabetic';
                ctx.fillStyle = theme.tooltipText;
                ctx.font = '700 11.5px Inter, sans-serif';
                ctx.fillText(line1, tx + 10, ty + 18);

                ctx.fillStyle = theme.tooltipSub;
                ctx.font = '10.5px Inter, sans-serif';
                ctx.fillText(line2, tx + 10, ty + 34);
                ctx.fillText(line3, tx + 10, ty + 48);

                const qCol = entry.quadrant === 'Leading' ? '#10b981'
                           : entry.quadrant === 'Improving' ? '#3b82f6'
                           : entry.quadrant === 'Weakening' ? '#f59e0b'
                           : '#ef4444';
                ctx.fillStyle = qCol;
                ctx.font = '700 10px Inter, sans-serif';
                ctx.fillText(line4, tx + 10, ty + 64);
                ctx.restore();
            }
        }

        // --- 5. Update Timeline Labels & Sidebar ---
        const weekLabel = document.getElementById('rrg-week-label');
        if (weekLabel && currentFrame) {
            weekLabel.textContent = `Week: ${currentFrame.week}`;
        }
        const scrubber = document.getElementById('rrg-timeline-scrubber');
        if (scrubber) scrubber.value = String(clampedIdx);

        if (currentFrame && Array.isArray(currentFrame.sectors)) {
            const sectorItems = currentFrame.sectors.map(s => {
                const rs = s.jdk_rs || 100;
                const mom = s.jdk_rs_momentum || 0;
                const quadrant = s.quadrant || ((rs >= 100 && mom >= 0) ? 'Leading'
                    : (rs < 100 && mom >= 0) ? 'Improving'
                    : (rs < 100 && mom < 0) ? 'Lagging'
                    : 'Weakening');
                return {
                    name: s.sector,
                    quadrant,
                    dist: Math.sqrt((rs - 100) * (rs - 100) + mom * mom),
                    rs,
                    mom,
                    score: s.score || 0
                };
            });
            updateRRGResultsUI(sectorItems, 'sectors');
        }
    }

    function startRRGAnimation() {
        if (rrgAnimTimer || !rrgHistoryFrames.length) return;
        if (rrgCurrentFrame >= rrgHistoryFrames.length - 1) {
            rrgCurrentFrame = 0;
            renderRRGTimeline(rrgHistoryFrames, 0);
        }
        document.getElementById('btn-rrg-play')?.classList.add('hidden');
        document.getElementById('btn-rrg-pause')?.classList.remove('hidden');

        rrgAnimTimer = setInterval(() => {
            rrgCurrentFrame++;
            if (rrgCurrentFrame >= rrgHistoryFrames.length) {
                stopRRGAnimation();
                rrgCurrentFrame = rrgHistoryFrames.length - 1;
            }
            renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
        }, RRG_ANIM_INTERVAL_MS);
    }

    function stopRRGAnimation() {
        if (rrgAnimTimer) {
            clearInterval(rrgAnimTimer);
            rrgAnimTimer = null;
        }
        document.getElementById('btn-rrg-play')?.classList.remove('hidden');
        document.getElementById('btn-rrg-pause')?.classList.add('hidden');
    }

    function resetRRGAnimation() {
        stopRRGAnimation();
        rrgCurrentFrame = 0;
        renderRRGTimeline(rrgHistoryFrames, 0);
    }

    async function loadRRGHistory(weeks = 12) {
        try {
            const res = await fetch(`/api/rrg/history?weeks=${encodeURIComponent(weeks)}`);
            const data = await res.json();
            rrgHistoryFrames = data.frames || [];

            const emptyOverlay = document.getElementById('rrg-empty-overlay');
            if (rrgHistoryFrames.length === 0) {
                const weekLabel = document.getElementById('rrg-week-label');
                if (weekLabel) weekLabel.textContent = 'Week: Empty';
                if (emptyOverlay) emptyOverlay.style.display = 'flex';
                updateQuadrantKPIStrip({ Leading: 0, Improving: 0, Weakening: 0, Lagging: 0 });
                updateRRGResultsUI([], 'sectors');
                return;
            }
            if (emptyOverlay) emptyOverlay.style.display = 'none';

            updateRRGScaleLimits(rrgHistoryFrames);
            rrgCurrentFrame = Math.max(0, rrgHistoryFrames.length - 1);

            const scrubber = document.getElementById('rrg-timeline-scrubber');
            if (scrubber) {
                scrubber.max = String(Math.max(0, rrgHistoryFrames.length - 1));
                scrubber.value = String(rrgCurrentFrame);
            }

            renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
            if (typeof window.renderSectorHeatmap === 'function') {
                window.renderSectorHeatmap();
            }
        } catch (err) {
            console.error('RRG history load failed:', err);
        }
    }

    async function runRRGAction(endpoint, triggerBtn, busyLabel, successFallback) {
        if (!triggerBtn) return;
        const originalHtml = triggerBtn.innerHTML;
        triggerBtn.disabled = true;
        triggerBtn.textContent = busyLabel;

        try {
            const res = await fetch(endpoint, { method: 'POST' });
            const data = await res.json();
            if (res.ok && data.success) {
                if (typeof window.showToast === 'function') {
                    window.showToast(data.message || successFallback, 'success');
                }
                const weeksSelect = document.getElementById('rrg-weeks-select');
                const weeks = weeksSelect ? parseInt(weeksSelect.value, 10) : 12;
                await loadRRGHistory(weeks);
            } else {
                if (typeof window.showToast === 'function') {
                    window.showToast(data.error || 'Action failed', 'error');
                }
            }
        } catch (err) {
            if (typeof window.showToast === 'function') {
                window.showToast('Request failed: ' + err.message, 'error');
            }
        } finally {
            triggerBtn.disabled = false;
            triggerBtn.innerHTML = originalHtml;
            if (typeof window.initIcons === 'function') window.initIcons(triggerBtn);
        }
    }

    function findCanvasHitSector(mouseX, mouseY) {
        // Prefer head bubble hit first, then pill label hit
        for (let i = rrgCanvasHitTargets.length - 1; i >= 0; i--) {
            const t = rrgCanvasHitTargets[i];
            if (Math.hypot(mouseX - t.cx, mouseY - t.cy) <= t.r) {
                return t.sector;
            }
        }
        for (let i = rrgCanvasHitTargets.length - 1; i >= 0; i--) {
            const t = rrgCanvasHitTargets[i];
            if (t.boxX !== null &&
                mouseX >= t.boxX && mouseX <= t.boxX + t.boxW &&
                mouseY >= t.boxY && mouseY <= t.boxY + t.boxH) {
                return t.sector;
            }
        }
        return null;
    }

    function updateRRGResultsUI(items, type) {
        rrgLastStocksPayload = { all: Array.isArray(items) ? items : [], type: type || window.rrgViewMode };
        const list = document.getElementById('rrg-results-list');
        if (!list) return;

        // Sync active sidebar tab styling
        document.querySelectorAll('#rrg-sidebar-tabs .rrg-sidebar-tab').forEach(tab => {
            tab.classList.toggle('active', tab.getAttribute('data-bucket') === rrgSidebarBucket);
        });

        let bucketed = rrgLastStocksPayload.all.filter(item => {
            if (rrgActiveQuadrant !== 'all' && item.quadrant !== rrgActiveQuadrant) return false;
            if (rrgSidebarBucket === 'opps') {
                return item.quadrant === 'Leading' || item.quadrant === 'Improving';
            }
            return item.quadrant === rrgSidebarBucket;
        });

        // Sort: Screener & Watchlist priority first for stocks, then distance/score
        bucketed.sort((a, b) => {
            if (type === 'stocks') {
                if (Boolean(a.isScreener) !== Boolean(b.isScreener)) return a.isScreener ? -1 : 1;
            }
            return (b.dist || 0) - (a.dist || 0);
        });

        const topItems = bucketed.slice(0, 12);
        if (topItems.length === 0) {
            list.innerHTML = `<li style="font-size: 0.78rem; color: var(--rrg-text-muted); text-align: center; padding: 1.25rem 0;">No ${esc(rrgSidebarBucket === 'opps' ? 'Leading/Improving' : rrgSidebarBucket)} candidates</li>`;
            return;
        }

        const isSect = (type === 'sectors');
        list.innerHTML = topItems.map(item => {
            const label = isSect ? item.name : item.ticker;
            const rsTxt = isSect
                ? `RS ${(item.rs || 100).toFixed(1)}`
                : `1M ${(item.rs || 0) >= 0 ? '+' : ''}${(item.rs || 0).toFixed(1)}%`;
            const momTxt = isSect
                ? `Mom ${(item.mom || 0) >= 0 ? '+' : ''}${(item.mom || 0).toFixed(2)}`
                : `1W ${(item.mom || 0) >= 0 ? '+' : ''}${(item.mom || 0).toFixed(1)}%`;

            const screenerBadge = (!isSect && item.isScreener)
                ? `<span class="rrg-mini-badge screener">Screener</span>` : '';
            const watchBadge = (!isSect && item.isWatchlist)
                ? `<span class="rrg-mini-badge watchlist">★ WL</span>` : '';
            const quadBadge = `<span class="rrg-mini-badge ${esc(item.quadrant)}">${esc(item.quadrant)}</span>`;

            const dataAttr = isSect
                ? `data-rrg-sector="${esc(item.name)}"`
                : `data-rrg-ticker="${esc(item.ticker)}"`;
            const actionLabel = isSect ? 'Stocks →' : 'Drawer';

            return `
                <li class="rrg-result-item" ${dataAttr}>
                    <div class="rrg-result-main">
                        <div class="rrg-result-title-row">
                            <span>${esc(label)}</span>
                            ${watchBadge}${screenerBadge}
                        </div>
                        <div class="rrg-result-metrics">${quadBadge} &nbsp;${esc(rsTxt)} · ${esc(momTxt)}</div>
                    </div>
                    <button type="button" class="btn btn-xs btn-outline" style="padding: 3px 7px; font-size: 0.68rem; height: auto;">${actionLabel}</button>
                </li>
            `;
        }).join('');
    }

    function renderSectorHeatmap() {
        const container = document.getElementById('sector-heatmap');
        if (!container || typeof sectorScores === 'undefined') return;

        // Build optional lookup from latest RRG JdK frame so heatmap badges stay in sync with canvas
        const latestFrame = rrgHistoryFrames.length ? rrgHistoryFrames[rrgHistoryFrames.length - 1] : null;
        const rrgQuadLookup = {};
        if (latestFrame && Array.isArray(latestFrame.sectors)) {
            latestFrame.sectors.forEach(s => { rrgQuadLookup[s.sector] = s.quadrant; });
        }

        const syncNote = document.getElementById('rrg-heatmap-sync-note');
        if (syncNote) {
            syncNote.textContent = latestFrame
                ? `Synced with JdK RRG (${latestFrame.week}) · Click tile to inspect stocks inside RRG`
                : 'Live 1M/1W Excess Breadth · Click tile to inspect stocks inside RRG';
        }

        const sectorsArray = Object.keys(sectorScores)
            .filter(s => sectorScores[s] && sectorScores[s].count > 0)
            .map(s => {
                const raw = sectorScores[s];
                const syncedQuad = rrgQuadLookup[s] || raw.quadrant || 'Lagging';
                return { name: s, ...raw, syncedQuad };
            });

        const quadPriority = { Leading: 1, Improving: 2, Weakening: 3, Lagging: 4 };
        sectorsArray.sort((a, b) => {
            if ((quadPriority[a.syncedQuad] || 5) !== (quadPriority[b.syncedQuad] || 5)) {
                return (quadPriority[a.syncedQuad] || 5) - (quadPriority[b.syncedQuad] || 5);
            }
            return (b.score || 0) - (a.score || 0);
        });

        container.innerHTML = sectorsArray.map(sector => {
            const q = sector.syncedQuad;
            const quadClass = q === 'Leading' ? 'quad-leading'
                            : q === 'Improving' ? 'quad-improving'
                            : q === 'Weakening' ? 'quad-weakening'
                            : 'quad-lagging';
            const arrow = q === 'Leading' ? '↗'
                        : q === 'Improving' ? '↖'
                        : q === 'Weakening' ? '↘' : '↙';
            const isSelected = rrgSelectedSector === sector.name ? 'active-sector' : '';
            const delta1M = Number(sector.delta1M || 0);

            return `
                <div class="sector-tile ${quadClass} ${isSelected}" data-heatmap-sector="${esc(sector.name)}">
                    <div class="sector-tile-header">
                        <span class="sector-tile-name" title="${esc(sector.name)}">${esc(sector.name)}</span>
                        <span class="sector-tile-arrow">${arrow}</span>
                    </div>
                    <div style="margin: 4px 0; display: flex; align-items: center; justify-content: space-between; gap: 4px;">
                        <span class="quadrant-badge ${quadClass}">${esc(q)}</span>
                        <span style="font-size: 0.68rem; color: var(--rrg-text-secondary); font-family: var(--font-mono, monospace);">1M ${delta1M >= 0 ? '+' : ''}${delta1M.toFixed(1)}%</span>
                    </div>
                    <div class="sector-tile-stats">
                        <span>Score: ${sector.score ?? 0}</span>
                        <span>A/D: <span style="color:var(--accent-green)">${sector.advances ?? 0}</span> / <span style="color:var(--accent-red)">${sector.declines ?? 0}</span></span>
                    </div>
                </div>
            `;
        }).join('');
    }

    function clearRRGSectorFilter() {
        rrgSelectedSector = 'all';
        const sectorSel = document.getElementById('rrg-sector-select');
        if (sectorSel) sectorSel.value = 'all';
        setRRGViewMode('stocks', 'all');
    }

    function filterBySectorHeatmap(sectorName) {
        if (!sectorName) return;
        rrgActiveQuadrant = 'all';
        setRRGViewMode('stocks', sectorName);
    }

    function openScreenerWithTicker(ticker) {
        if (!ticker) return;
        const screenerTab = document.querySelector('.workspace-tab[data-view="screener"]');
        if (screenerTab && !document.getElementById('view-screener')?.classList.contains('active')) {
            screenerTab.click();
        } else if (typeof window.switchWorkspace === 'function') {
            window.switchWorkspace('screener');
        }
        const searchInput = document.getElementById('search-input');
        if (searchInput) {
            searchInput.value = ticker;
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }

    function openScreenerWithSector(sector) {
        if (!sector || sector === 'all') return;
        const screenerTab = document.querySelector('.workspace-tab[data-view="screener"]');
        if (screenerTab && !document.getElementById('view-screener')?.classList.contains('active')) {
            screenerTab.click();
        } else if (typeof window.switchWorkspace === 'function') {
            window.switchWorkspace('screener');
        }
        if (typeof window.selectSector === 'function') {
            window.selectSector(sector);
        }
    }

    function initRRGResizeObserver() {
        if (rrgResizeObserver || typeof ResizeObserver === 'undefined') return;
        const box = document.getElementById('rrg-canvas-box');
        if (!box) return;
        rrgResizeObserver = new ResizeObserver(() => {
            if (window.rrgViewMode !== 'sectors' || !rrgHistoryFrames.length) return;
            const view = document.getElementById('view-rrg');
            if (!view || !view.classList.contains('active')) return;
            if (rrgResizeRaf) cancelAnimationFrame(rrgResizeRaf);
            rrgResizeRaf = requestAnimationFrame(() => {
                renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
                rrgResizeRaf = null;
            });
        });
        rrgResizeObserver.observe(box);
    }

    function initRRGControllers() {
        if (rrgControllersBound) return;
        rrgControllersBound = true;

        // Mode toggles (single binding — eliminates duplicate listeners)
        document.getElementById('btn-rrg-sectors')?.addEventListener('click', () => setRRGViewMode('sectors'));
        document.getElementById('btn-rrg-stocks')?.addEventListener('click', () => setRRGViewMode('stocks'));

        // Quadrant summary filter cards
        document.getElementById('rrg-quadrant-pills')?.addEventListener('click', e => {
            const card = e.target.closest('.rrg-quad-card');
            if (!card) return;
            const quad = card.getAttribute('data-quadrant');
            rrgActiveQuadrant = (rrgActiveQuadrant === quad) ? 'all' : quad;
            syncQuadrantPillActiveState();
            if (window.rrgViewMode === 'sectors') {
                renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
            } else {
                renderStaticStocksRRG();
            }
        });

        // Sidebar bucket filter tabs
        document.getElementById('rrg-sidebar-tabs')?.addEventListener('click', e => {
            const tab = e.target.closest('.rrg-sidebar-tab');
            if (!tab) return;
            rrgSidebarBucket = tab.getAttribute('data-bucket') || 'opps';
            updateRRGResultsUI(rrgLastStocksPayload.all, rrgLastStocksPayload.type);
        });

        // Delegated click inside Rotation Desk sidebar
        document.getElementById('rrg-results-list')?.addEventListener('click', e => {
            const row = e.target.closest('.rrg-result-item');
            if (!row) return;
            const sect = row.getAttribute('data-rrg-sector');
            const tick = row.getAttribute('data-rrg-ticker');
            if (sect) {
                filterBySectorHeatmap(sect);
            } else if (tick) {
                openTradeDrawerFromRRG(tick);
            }
        });

        // Delegated click on Sector Heatmap tiles
        document.getElementById('sector-heatmap')?.addEventListener('click', e => {
            const tile = e.target.closest('[data-heatmap-sector]');
            if (!tile) return;
            filterBySectorHeatmap(tile.getAttribute('data-heatmap-sector'));
        });

        // Playback controls
        document.getElementById('btn-rrg-play')?.addEventListener('click', startRRGAnimation);
        document.getElementById('btn-rrg-pause')?.addEventListener('click', stopRRGAnimation);
        document.getElementById('btn-rrg-reset')?.addEventListener('click', resetRRGAnimation);

        document.getElementById('rrg-timeline-scrubber')?.addEventListener('input', e => {
            stopRRGAnimation();
            rrgCurrentFrame = parseInt(e.target.value, 10) || 0;
            if (!rrgScrubberPending) {
                rrgScrubberPending = true;
                requestAnimationFrame(() => {
                    renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
                    rrgScrubberPending = false;
                });
            }
        });

        document.getElementById('rrg-trail-select')?.addEventListener('change', e => {
            rrgTrailLength = parseInt(e.target.value, 10) || 12;
            renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
        });

        document.getElementById('rrg-weeks-select')?.addEventListener('change', e => {
            stopRRGAnimation();
            loadRRGHistory(parseInt(e.target.value, 10) || 12);
        });

        // Backfill & Snap buttons
        document.getElementById('btn-rrg-snapshot-now')?.addEventListener('click', e => {
            runRRGAction('/api/rrg/snapshot', e.currentTarget, 'Saving...', 'Snapshot saved successfully');
        });
        document.getElementById('btn-rrg-empty-snap')?.addEventListener('click', e => {
            runRRGAction('/api/rrg/snapshot', e.currentTarget, 'Saving...', 'Snapshot saved successfully');
        });
        document.getElementById('btn-rrg-backfill')?.addEventListener('click', e => {
            runRRGAction('/api/rrg/backfill', e.currentTarget, 'Backfilling...', '13W RRG history backfilled');
        });
        document.getElementById('btn-rrg-empty-backfill')?.addEventListener('click', e => {
            runRRGAction('/api/rrg/backfill', e.currentTarget, 'Backfilling...', '13W RRG history backfilled');
        });

        // Stocks Mode toolbar controls
        document.getElementById('rrg-sector-select')?.addEventListener('change', e => {
            rrgSelectedSector = e.target.value || 'all';
            renderStaticStocksRRG();
            renderSectorHeatmap();
        });

        document.getElementById('btn-rrg-screener-only')?.addEventListener('click', e => {
            rrgScreenerOnly = !rrgScreenerOnly;
            e.currentTarget.classList.toggle('active', rrgScreenerOnly);
            e.currentTarget.setAttribute('aria-pressed', rrgScreenerOnly ? 'true' : 'false');
            renderStaticStocksRRG();
        });

        document.getElementById('rrg-stock-search')?.addEventListener('input', e => {
            rrgStockSearch = e.target.value || '';
            renderStaticStocksRRG();
        });

        document.getElementById('btn-rrg-open-screener')?.addEventListener('click', () => {
            if (rrgSelectedSector && rrgSelectedSector !== 'all') {
                openScreenerWithSector(rrgSelectedSector);
            }
        });

        // Sectors Canvas hover & drill-down into Sector's Stocks inside RRG
        const rrgCanvas = document.getElementById('rrg-canvas');
        if (rrgCanvas) {
            rrgCanvas.addEventListener('click', e => {
                if (!rrgHistoryFrames.length) return;
                const rect = rrgCanvas.getBoundingClientRect();
                const hit = findCanvasHitSector(e.clientX - rect.left, e.clientY - rect.top);
                if (hit) {
                    filterBySectorHeatmap(hit);
                    if (typeof window.showToast === 'function') {
                        window.showToast(`Inspecting ${hit} stocks in RRG`, 'info');
                    }
                }
            });

            rrgCanvas.addEventListener('mousemove', e => {
                if (!rrgHistoryFrames.length) return;
                const rect = rrgCanvas.getBoundingClientRect();
                const mx = e.clientX - rect.left;
                const my = e.clientY - rect.top;
                const hovered = findCanvasHitSector(mx, my);
                const changed = (rrgHoveredSector !== hovered || rrgMouseX !== mx || rrgMouseY !== my);
                rrgHoveredSector = hovered;
                rrgMouseX = mx;
                rrgMouseY = my;
                rrgCanvas.style.cursor = hovered ? 'pointer' : 'default';
                if (changed) {
                    renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
                }
            });

            rrgCanvas.addEventListener('mouseleave', e => {
                if (rrgHoveredSector !== null) {
                    rrgHoveredSector = null;
                    rrgMouseX = null;
                    rrgMouseY = null;
                    e.currentTarget.style.cursor = 'default';
                    renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
                }
            });
        }

        // Theme live-redraw observer
        if (typeof MutationObserver !== 'undefined') {
            const themeObs = new MutationObserver(() => {
                const view = document.getElementById('view-rrg');
                if (!view || !view.classList.contains('active')) return;
                if (window.rrgViewMode === 'sectors') {
                    renderRRGTimeline(rrgHistoryFrames, rrgCurrentFrame);
                } else {
                    renderStaticStocksRRG();
                }
            });
            themeObs.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
        }
    }

    // Export public RRG entrypoints to window
    window.renderRRG = renderRRG;
    window.setRRGViewMode = setRRGViewMode;
    window.renderStaticStocksRRG = renderStaticStocksRRG;
    window.renderRRGTimeline = renderRRGTimeline;
    window.renderSectorHeatmap = renderSectorHeatmap;
    window.clearRRGSectorFilter = clearRRGSectorFilter;
    window.filterBySectorHeatmap = filterBySectorHeatmap;
    window.openTradeDrawerFromRRG = openTradeDrawerFromRRG;
    window.updateRRGResultsUI = updateRRGResultsUI;
    window.openScreenerWithTicker = openScreenerWithTicker;
    window.openScreenerWithSector = openScreenerWithSector;
    window.startRRGAnimation = startRRGAnimation;
    window.stopRRGAnimation = stopRRGAnimation;
    window.resetRRGAnimation = resetRRGAnimation;
    window.loadRRGHistory = loadRRGHistory;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initRRGControllers);
    } else {
        initRRGControllers();
    }
})();
