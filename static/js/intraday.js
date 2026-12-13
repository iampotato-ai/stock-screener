// ============================================================================
// MomentumScan — Intraday Pro Cockpit Module (#view-intraday)
// Isolated Cockpit State (never mutates Screener filters), 2x2 Tactical
// Scanners, Full-Width Focus & Watchlist Execution Desk, and Session Sync.
// ============================================================================

(function () {
    'use strict';

    let intradayState = {
        lens: 'all',          // 'all' | 'gap_go' | 'vwap_tight' | 'near_hod' | 'strong_ims' | 'watchlist'
        sector: 'all',
        minTurnoverCr: 0,
        search: ''
    };

    let intradayWidgetSort = {
        'gap-go': { field: 'metric', asc: false },
        'vwap': { field: 'metric', asc: true },
        'rvol': { field: 'metric', asc: false },
        'confluence': { field: 'metric', asc: false },
        'focus': { field: 'metric', asc: false }
    };

    let intradayControllersBound = false;

    const LENS_LABELS = {
        all: 'All Tape',
        gap_go: 'Gap & Go',
        vwap_tight: 'Tight VWAP ≤2%',
        near_hod: 'Near HOD (CLOC ≥75%)',
        strong_ims: 'Strong IMS (7+)',
        watchlist: 'Watchlist ★'
    };

    const WIDGET_EMPTY_COPY = {
        'gap-go': 'Gap ≥ 1%, Open Δ > 0%, and trading strictly above valid VWAP.',
        vwap: 'Trading above valid VWAP within +2.0% extension with active IMS.',
        rvol: 'Unusual volume surge with Relative Volume ≥ 1.5x.',
        confluence: 'Strong Intraday Momentum Score paired with Strong/Elite Swing trend.',
        focus: 'Candidates hitting ≥ 2 intraday criteria (G/V/R/C) or active Watchlist ★ setups.'
    };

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

    function getWatchlistSet() {
        const set = new Set();
        if (typeof watchlistStocks !== 'undefined' && Array.isArray(watchlistStocks)) {
            watchlistStocks.forEach(t => {
                const clean = String(t || '').replace(/^NSE:/i, '').toUpperCase();
                if (clean) set.add(clean);
            });
        }
        if (typeof watchlistSections !== 'undefined' && Array.isArray(watchlistSections)) {
            watchlistSections.forEach(sec => {
                (sec.stocks || []).forEach(st => {
                    const clean = String(st.clean_ticker || st.ticker || '').replace(/^NSE:/i, '').toUpperCase();
                    if (clean) set.add(clean);
                });
            });
        }
        return set;
    }

    function computeStockCloc(stock, close) {
        if (typeof stock.cloc === 'number' && isFinite(stock.cloc)) {
            return Math.max(0, Math.min(1, stock.cloc));
        }
        const hi = parseFloat(stock.high) || 0;
        const lo = parseFloat(stock.low) || 0;
        if (hi > lo && close > 0) {
            return Math.max(0, Math.min(1, (close - lo) / (hi - lo)));
        }
        return 0.5;
    }

    function enrichIntradayStock(stock, watchlistSet) {
        const ticker = String(stock.clean_ticker || stock.ticker || '').replace(/^NSE:/i, '').toUpperCase();
        const close = parseFloat(stock.close) || 0;
        const vwap = parseFloat(stock.VWAP) || 0;
        const gap = parseFloat(stock.gap) || 0;
        const openDelta = parseFloat(stock.change_from_open) || 0;
        const dayChange = parseFloat(stock.change) || 0;
        const rvol = parseFloat(stock.relative_volume) || 0;
        const imsScore = parseFloat(stock.intraday_score) || 0;
        const imsBand = (stock.ims_band || '').toLowerCase();
        const swingBand = (stock.swingband || '').toLowerCase();
        const turnoverCr = parseFloat(stock.turnover_m) || parseFloat(stock.avg_turnover_cr) || 0;
        const hasVwap = vwap > 0 && close > 0;
        const vwapDist = hasVwap ? ((close - vwap) / vwap) * 100 : null;
        const cloc = computeStockCloc(stock, close);
        const clocPct = Math.round(cloc * 100);
        const isWatchlist = watchlistSet.has(ticker);
        const hasDeal = Boolean(stock.has_deal_catalyst);

        const isGapGo = gap >= 1.0 && openDelta > 0 && hasVwap && close > vwap;
        const isVwapReclaim = hasVwap && close > vwap && close <= vwap * 1.02 && imsScore > 0;
        const isHighRvol = rvol >= 1.5;
        const isOverlap = imsBand === 'strong' && (swingBand === 'strong' || swingBand === 'elite');

        const activeParams = [];
        if (isGapGo) activeParams.push('G');
        if (isVwapReclaim) activeParams.push('V');
        if (isHighRvol) activeParams.push('R');
        if (isOverlap) activeParams.push('C');

        const isFocusWatchlistActive = isWatchlist && (openDelta > 0 || (hasVwap && close > vwap) || rvol >= 1.2 || imsScore >= 5);

        return {
            raw: stock,
            ticker,
            sector: stock.sector || '',
            close,
            vwap,
            hasVwap,
            vwapDist,
            gap,
            openDelta,
            dayChange,
            rvol,
            cloc,
            clocPct,
            turnoverCr,
            imsScore,
            imsBand,
            swingScore: parseFloat(stock.swingscore) || 0,
            swingBand,
            isWatchlist,
            hasDeal,
            isGapGo,
            isVwapReclaim,
            isHighRvol,
            isOverlap,
            activeParams,
            metCount: activeParams.length,
            isFocusCandidate: activeParams.length >= 2 || isFocusWatchlistActive
        };
    }

    function updateSessionAndSyncUI() {
        const pill = document.getElementById('id-session-pill');
        const textEl = document.getElementById('id-session-text');
        const lastSyncEl = document.getElementById('id-last-sync-label');
        const autoCheck = document.getElementById('id-autosync-checkbox');
        const headerAutoCheck = document.getElementById('auto-refresh-checkbox');

        const marketStatus = typeof window.getMarketStatus === 'function'
            ? window.getMarketStatus()
            : { status: 'CLOSED' };
        const isOpen = marketStatus.status === 'OPEN';

        if (pill && textEl) {
            pill.classList.toggle('is-open', isOpen);
            pill.classList.toggle('is-closed', !isOpen);
            textEl.textContent = isOpen ? 'NSE OPEN · Live 2m Sync' : 'NSE CLOSED · EOD Tape';
        }

        if (lastSyncEl) {
            if (window.lastUpdateTime instanceof Date) {
                const tStr = window.lastUpdateTime.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
                lastSyncEl.textContent = `· Updated ${tStr}`;
            } else {
                lastSyncEl.textContent = '· Awaiting scan';
            }
        }

        if (autoCheck && headerAutoCheck) {
            autoCheck.checked = headerAutoCheck.checked;
        }
    }

    function populateIntradaySectorSelect(sourceList) {
        const sel = document.getElementById('id-sector-select');
        if (!sel) return;
        const sectors = Array.from(new Set(sourceList.map(s => s.sector).filter(Boolean))).sort();
        if (sel.dataset.sectorsCount !== String(sectors.length)) {
            sel.innerHTML = ['<option value="all">All Sectors</option>']
                .concat(sectors.map(sec => `<option value="${esc(sec)}">${esc(sec)}</option>`))
                .join('');
            sel.dataset.sectorsCount = String(sectors.length);
        }
        sel.value = sectors.includes(intradayState.sector) ? intradayState.sector : 'all';
    }

    function syncToolbarUI() {
        const activeLabelEl = document.getElementById('intraday-active-preset-label');
        if (activeLabelEl) {
            activeLabelEl.textContent = LENS_LABELS[intradayState.lens] || 'All Tape';
        }

        document.querySelectorAll('#intraday-lens-chips .intraday-chip').forEach(btn => {
            const matches = btn.getAttribute('data-lens') === intradayState.lens;
            btn.classList.toggle('active', matches);
            btn.setAttribute('aria-pressed', matches ? 'true' : 'false');
        });

        const resetBtn = document.getElementById('btn-id-reset');
        const hasFilters = intradayState.lens !== 'all' ||
            intradayState.sector !== 'all' ||
            intradayState.minTurnoverCr > 0 ||
            intradayState.search.trim().length > 0;
        if (resetBtn) {
            resetBtn.style.display = hasFilters ? 'inline-flex' : 'none';
        }
    }

    function sortItems(items, widgetId) {
        const sortState = intradayWidgetSort[widgetId] || { field: 'metric', asc: false };
        const copy = [...items];
        copy.sort((a, b) => {
            let valA, valB;
            if (sortState.field === 'ticker') {
                return sortState.asc
                    ? a.ticker.localeCompare(b.ticker)
                    : b.ticker.localeCompare(a.ticker);
            } else if (sortState.field === 'change') {
                valA = a.dayChange;
                valB = b.dayChange;
            } else if (sortState.field === 'open') {
                valA = a.openDelta;
                valB = b.openDelta;
            } else if (sortState.field === 'vwap') {
                valA = a.vwapDist ?? -999;
                valB = b.vwapDist ?? -999;
            } else if (sortState.field === 'cloc') {
                valA = a.clocPct;
                valB = b.clocPct;
            } else if (sortState.field === 'rvol') {
                valA = a.rvol;
                valB = b.rvol;
            } else if (sortState.field === 'turnover') {
                valA = a.turnoverCr;
                valB = b.turnoverCr;
            } else {
                valA = a._metricRaw;
                valB = b._metricRaw;
                if (valA === valB) {
                    return sortState.asc ? (a.imsScore - b.imsScore) : (b.imsScore - a.imsScore);
                }
            }
            return sortState.asc ? (valA - valB) : (valB - valA);
        });
        return copy;
    }

    function renderScannerWidget(widgetId, items, metricLabel, colorVar) {
        const contentEl = document.getElementById(`widget-${widgetId}`);
        const countEl = document.getElementById(`count-${widgetId}`);
        if (countEl) countEl.textContent = String(items.length);
        if (!contentEl) return;

        if (!items.length) {
            contentEl.innerHTML = `
                <div class="intraday-empty-state" style="padding:1.4rem 0.9rem; text-align:center; color:var(--id-text-muted); font-size:0.78rem; display:flex; flex-direction:column; gap:0.4rem; justify-content:center; align-items:center;">
                    <p style="margin:0; font-weight:500;">${esc(WIDGET_EMPTY_COPY[widgetId] || '')}</p>
                    <p style="margin:0; font-size:0.72rem; opacity:0.8;">No matches under current Cockpit filters.</p>
                </div>`;
            return;
        }

        const sortState = intradayWidgetSort[widgetId] || { field: 'metric', asc: false };
        const iconFor = (f) => sortState.field === f ? (sortState.asc ? ' ↑' : ' ↓') : '';
        const sorted = sortItems(items, widgetId);

        const headerHtml = `
            <div class="widget-table-header">
                <span style="width: 22px; flex-shrink: 0;"></span>
                <span class="widget-table-header-col" style="flex: 1; min-width: 0;" data-sort-widget="${widgetId}" data-sort-field="ticker">Ticker &amp; Tape${iconFor('ticker')}</span>
                <span class="widget-table-header-col" style="width: 64px; text-align: right; flex-shrink: 0;" data-sort-widget="${widgetId}" data-sort-field="change">Chg%${iconFor('change')}</span>
                <span class="widget-table-header-col" style="width: 64px; text-align: right; flex-shrink: 0;" data-sort-widget="${widgetId}" data-sort-field="metric">${esc(metricLabel)}${iconFor('metric')}</span>
            </div>
        `;

        const rowsHtml = sorted.map(s => {
            const chgCol = s.dayChange >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
            const chgSign = s.dayChange > 0 ? '+' : '';
            const vwapTxt = s.hasVwap
                ? `VWAP ${s.vwapDist >= 0 ? '+' : ''}${s.vwapDist.toFixed(1)}%`
                : 'No VWAP';
            const wlBadge = s.isWatchlist ? `<span class="id-badge wl">★</span>` : '';
            const dealBadge = s.hasDeal ? `<span class="id-badge deal">Deal</span>` : '';

            return `
                <div class="intraday-item" data-id-ticker="${esc(s.ticker)}">
                    <button type="button" class="intraday-chart-btn" data-chart-ticker="${esc(s.ticker)}" title="Open ${esc(s.ticker)} chart in TradingView" aria-label="Chart ${esc(s.ticker)}">
                        <i data-lucide="trending-up" style="width: 12px; height: 12px;"></i>
                    </button>
                    <div class="intraday-item-main">
                        <div class="intraday-item-title-row">
                            <span class="intraday-item-ticker">${esc(s.ticker)}</span>
                            ${wlBadge}${dealBadge}
                        </div>
                        <div class="intraday-item-subrow">
                            <span>₹${s.close.toFixed(1)}</span>
                            <span>${esc(vwapTxt)}</span>
                            <span>CLOC ${s.clocPct}%</span>
                        </div>
                    </div>
                    <span class="intraday-num-col" style="width: 64px; color: ${chgCol};">${chgSign}${s.dayChange.toFixed(2)}%</span>
                    <span class="intraday-num-col" style="width: 64px; font-weight: 700; color: var(${colorVar});">${esc(s._metricValue)}</span>
                </div>
            `;
        }).join('');

        contentEl.innerHTML = headerHtml + rowsHtml;
        if (typeof window.initIcons === 'function') window.initIcons(contentEl);
    }

    function renderFocusExecutionTable(items) {
        const container = document.getElementById('widget-focus');
        const countEl = document.getElementById('count-focus');
        if (countEl) countEl.textContent = String(items.length);
        if (!container) return;

        if (!items.length) {
            container.innerHTML = `
                <div class="intraday-empty-state" style="padding:1.75rem 1rem; text-align:center; color:var(--id-text-muted); font-size:0.8rem;">
                    <p style="margin:0 0 0.25rem 0; font-weight:600;">${esc(WIDGET_EMPTY_COPY.focus)}</p>
                    <p style="margin:0; font-size:0.74rem; opacity:0.85;">Try switching to All Tape or clearing liquidity/sector filters.</p>
                </div>`;
            return;
        }

        const sortState = intradayWidgetSort.focus || { field: 'metric', asc: false };
        const iconFor = (f) => sortState.field === f ? (sortState.asc ? ' ↑' : ' ↓') : '';
        const sorted = sortItems(items, 'focus').slice(0, 40);

        const bodyHtml = sorted.map(s => {
            const chgCol = s.dayChange >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
            const openCol = s.openDelta >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
            const vwapHtml = s.hasVwap
                ? `<span style="color:${s.vwapDist >= 0 ? (s.vwapDist > 3 ? '#f59e0b' : 'var(--accent-green)') : 'var(--accent-red)'};">${s.vwapDist >= 0 ? '+' : ''}${s.vwapDist.toFixed(2)}%</span>`
                : '<span style="color:var(--id-text-muted);">—</span>';
            const clocCol = s.clocPct >= 75 ? '#10b981' : (s.clocPct >= 45 ? '#3b82f6' : '#f59e0b');
            const critHtml = s.activeParams.map(p => {
                const title = p === 'G' ? 'Gap & Go' : p === 'V' ? 'VWAP Reclaim' : p === 'R' ? 'High RVOL' : 'IMS + Swing Overlap';
                return `<span class="id-crit-pill ${p}" title="${title}">${p}</span>`;
            }).join('');

            const wlBadge = s.isWatchlist ? `<span class="id-badge wl">★ WL</span>` : '';
            const dealBadge = s.hasDeal ? `<span class="id-badge deal">Deal</span>` : '';

            return `
                <tr class="id-focus-row" data-id-ticker="${esc(s.ticker)}">
                    <td data-label="Ticker">
                        <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                            <strong style="font-size:0.82rem;">${esc(s.ticker)}</strong>
                            ${wlBadge}${dealBadge}
                        </div>
                        <div style="font-size:0.68rem; color:var(--id-text-muted);">${esc(s.sector || 'NSE')}</div>
                    </td>
                    <td class="num" data-label="LTP">₹${s.close.toFixed(2)}</td>
                    <td class="num" data-label="Day Chg" style="color:${chgCol}; font-weight:600;">${s.dayChange > 0 ? '+' : ''}${s.dayChange.toFixed(2)}%</td>
                    <td class="num" data-label="Open Δ" style="color:${openCol};">${s.openDelta > 0 ? '+' : ''}${s.openDelta.toFixed(2)}%</td>
                    <td class="num" data-label="VWAP Δ">${vwapHtml}</td>
                    <td data-label="Day CLOC">
                        <div class="id-cloc-wrap">
                            <div class="id-cloc-track"><div class="id-cloc-fill" style="width:${s.clocPct}%; background:${clocCol};"></div></div>
                            <span style="font-family:var(--font-mono, monospace); font-size:0.72rem; color:${clocCol}; font-weight:600;">${s.clocPct}%</span>
                        </div>
                    </td>
                    <td class="num" data-label="RVOL">${s.rvol.toFixed(2)}x</td>
                    <td class="num" data-label="IMS / Swing">${s.imsScore.toFixed(0)} / ${s.swingScore.toFixed(0)}</td>
                    <td data-label="Signals">
                        <div style="display:inline-flex; align-items:center; gap:3px;">
                            <span style="font-family:var(--font-mono, monospace); font-weight:700; margin-right:3px;">${s.metCount}/4</span>
                            ${critHtml || '<span style="color:var(--id-text-muted); font-size:0.7rem;">WL</span>'}
                        </div>
                    </td>
                    <td class="num" data-label="Turnover">₹${s.turnoverCr.toFixed(0)} Cr</td>
                    <td data-label="Actions">
                        <div class="id-action-group">
                            <button type="button" class="id-icon-btn" data-chart-ticker="${esc(s.ticker)}" title="TradingView Chart" aria-label="Chart ${esc(s.ticker)}">
                                <i data-lucide="trending-up" style="width:12px; height:12px;"></i>
                            </button>
                            <button type="button" class="id-icon-btn" data-wl-ticker="${esc(s.ticker)}" title="${s.isWatchlist ? 'On Watchlist' : 'Add to Watchlist'}" aria-label="Watchlist ${esc(s.ticker)}">
                                <i data-lucide="bookmark" style="width:12px; height:12px; ${s.isWatchlist ? 'color:#fbbf24; fill:#fbbf24;' : ''}"></i>
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        container.innerHTML = `
            <table class="id-focus-table">
                <thead>
                    <tr>
                        <th data-sort-widget="focus" data-sort-field="ticker">Ticker${iconFor('ticker')}</th>
                        <th class="num">LTP</th>
                        <th class="num" data-sort-widget="focus" data-sort-field="change">Day Chg%${iconFor('change')}</th>
                        <th class="num" data-sort-widget="focus" data-sort-field="open">Open Δ%${iconFor('open')}</th>
                        <th class="num" data-sort-widget="focus" data-sort-field="vwap">VWAP Δ%${iconFor('vwap')}</th>
                        <th data-sort-widget="focus" data-sort-field="cloc">Day CLOC${iconFor('cloc')}</th>
                        <th class="num" data-sort-widget="focus" data-sort-field="rvol">RVOL${iconFor('rvol')}</th>
                        <th class="num">IMS / Swg</th>
                        <th data-sort-widget="focus" data-sort-field="metric">Confluence${iconFor('metric')}</th>
                        <th class="num" data-sort-widget="focus" data-sort-field="turnover">Turnover${iconFor('turnover')}</th>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>${bodyHtml}</tbody>
            </table>
        `;
        if (typeof window.initIcons === 'function') window.initIcons(container);
    }

    function renderIntradayWorkspace() {
        initIntradayControllers();
        updateSessionAndSyncUI();
        syncToolbarUI();

        const rawList = (typeof stocksData !== 'undefined' && Array.isArray(stocksData)) ? stocksData : [];
        const scopeBadge = document.getElementById('id-scope-badge');
        if (scopeBadge) {
            scopeBadge.textContent = `NSE Momentum Tape (${rawList.length})`;
        }

        const watchlistSet = getWatchlistSet();
        const enrichedAll = rawList.map(s => enrichIntradayStock(s, watchlistSet));
        populateIntradaySectorSelect(enrichedAll);

        // Apply cross-cutting Cockpit filters (Sector, Turnover, Search) BEFORE setup bucketing
        const searchQ = intradayState.search.trim().toUpperCase();
        const baseTape = enrichedAll.filter(item => {
            if (intradayState.sector !== 'all' && item.sector !== intradayState.sector) return false;
            if (intradayState.minTurnoverCr > 0 && item.turnoverCr < intradayState.minTurnoverCr) return false;
            if (searchQ && !item.ticker.includes(searchQ)) return false;
            if (intradayState.lens === 'near_hod' && item.clocPct < 75) return false;
            if (intradayState.lens === 'strong_ims' && item.imsScore < 7) return false;
            if (intradayState.lens === 'watchlist' && !item.isWatchlist) return false;
            return true;
        });

        // Update 4-Card KPI Tape Strip
        const openDriveBull = baseTape.filter(s => s.openDelta > 0).length;
        const validVwapList = baseTape.filter(s => s.hasVwap);
        const aboveVwapCount = validVwapList.filter(s => s.close > s.vwap).length;
        const aboveVwapPct = validVwapList.length ? Math.round((aboveVwapCount / validVwapList.length) * 100) : 0;
        const rvolList = baseTape.filter(s => s.isHighRvol);
        const dealCount = baseTape.filter(s => s.hasDeal).length;
        const focusBaseList = baseTape.filter(s => s.isFocusCandidate);
        const wlFocusCount = baseTape.filter(s => s.isWatchlist && s.isFocusCandidate).length;

        const elOpenDrive = document.getElementById('id-kpi-open-drive');
        const elOpenSub = document.getElementById('id-kpi-open-sub');
        const elVwap = document.getElementById('id-kpi-vwap');
        const elVwapSub = document.getElementById('id-kpi-vwap-sub');
        const elRvol = document.getElementById('id-kpi-rvol');
        const elRvolSub = document.getElementById('id-kpi-rvol-sub');
        const elConfl = document.getElementById('id-kpi-confluence');
        const elConflSub = document.getElementById('id-kpi-confl-sub');

        if (elOpenDrive) elOpenDrive.textContent = String(openDriveBull);
        if (elOpenSub) elOpenSub.textContent = `${baseTape.length ? Math.round((openDriveBull / baseTape.length) * 100) : 0}% of ${baseTape.length} filtered`;
        if (elVwap) elVwap.textContent = `${aboveVwapPct}%`;
        if (elVwapSub) elVwapSub.textContent = `${aboveVwapCount} of ${validVwapList.length} valid VWAP`;
        if (elRvol) elRvol.textContent = String(rvolList.length);
        if (elRvolSub) elRvolSub.textContent = `${dealCount} Block/Bulk deals`;
        if (elConfl) elConfl.textContent = String(focusBaseList.length);
        if (elConflSub) elConflSub.textContent = `${wlFocusCount} Watchlist ★ active`;

        // Build 2x2 Scanner Cards
        const gapGoItems = baseTape
            .filter(s => s.isGapGo)
            .map(s => ({ ...s, _metricValue: `+${s.gap.toFixed(1)}%`, _metricRaw: s.gap }));

        const vwapItems = baseTape
            .filter(s => s.isVwapReclaim)
            .map(s => ({ ...s, _metricValue: `+${s.vwapDist.toFixed(2)}%`, _metricRaw: s.vwapDist }));

        const rvolItems = baseTape
            .filter(s => s.isHighRvol)
            .sort((a, b) => b.rvol - a.rvol)
            .slice(0, 30)
            .map(s => ({ ...s, _metricValue: `${s.rvol.toFixed(1)}x`, _metricRaw: s.rvol }));

        const overlapItems = baseTape
            .filter(s => s.isOverlap)
            .map(s => ({ ...s, _metricValue: `${s.imsScore.toFixed(0)}`, _metricRaw: s.imsScore }));

        renderScannerWidget('gap-go', gapGoItems, 'Gap', '--accent-green');
        renderScannerWidget('vwap', vwapItems, 'Dist', '--accent-blue');
        renderScannerWidget('rvol', rvolItems, 'RVOL', '--accent-orange');
        renderScannerWidget('confluence', overlapItems, 'IMS', '--accent-purple');

        // Build Focus & Watchlist Execution Desk items respecting specific lenses
        let focusItems = focusBaseList;
        if (intradayState.lens === 'gap_go') {
            focusItems = gapGoItems;
        } else if (intradayState.lens === 'vwap_tight') {
            focusItems = vwapItems;
        } else if (intradayState.lens === 'watchlist') {
            focusItems = baseTape.filter(s => s.isWatchlist);
        }

        const enrichedFocus = focusItems.map(s => ({
            ...s,
            _metricRaw: s.metCount + (s.isWatchlist ? 0.5 : 0) + (s.imsScore / 100)
        }));
        renderFocusExecutionTable(enrichedFocus);
    }

    function applyIntradayFilter(filterName) {
        const aliasMap = {
            all: 'all',
            gap_go: 'gap_go',
            vwap_leaders: 'vwap_tight',
            vwap_tight: 'vwap_tight',
            near_hod: 'near_hod',
            strong_ims: 'strong_ims',
            confluence: 'strong_ims',
            watchlist: 'watchlist'
        };
        intradayState.lens = aliasMap[filterName] || 'all';
        renderIntradayWorkspace();
    }

    function sortIntradayWidget(widgetId, field) {
        if (!intradayWidgetSort[widgetId]) return;
        if (intradayWidgetSort[widgetId].field === field) {
            intradayWidgetSort[widgetId].asc = !intradayWidgetSort[widgetId].asc;
        } else {
            intradayWidgetSort[widgetId].field = field;
            intradayWidgetSort[widgetId].asc = (field === 'ticker');
        }
        renderIntradayWorkspace();
    }

    function toggleIntradayWidget(headerEl) {
        const widget = headerEl.closest('.intraday-widget, .id-focus-panel');
        if (!widget) return;
        const content = widget.querySelector('.widget-content, .id-focus-table-wrap');
        if (!content) return;
        const toggleIcon = headerEl.querySelector('.widget-toggle-icon');
        const isCollapsed = content.style.display === 'none';
        content.style.display = isCollapsed ? '' : 'none';
        widget.classList.toggle('collapsed', !isCollapsed);
        if (toggleIcon) {
            toggleIcon.style.transform = isCollapsed ? 'rotate(0deg)' : 'rotate(-90deg)';
        }
    }

    function initIntradayControllers() {
        if (intradayControllersBound) return;
        const container = document.getElementById('view-intraday');
        if (!container) return;
        intradayControllersBound = true;

        // Delegated lens chip click
        document.getElementById('intraday-lens-chips')?.addEventListener('click', e => {
            const chip = e.target.closest('.intraday-chip[data-lens]');
            if (!chip) return;
            applyIntradayFilter(chip.getAttribute('data-lens'));
        });

        // Collapsible headers + column sorting + row actions via delegation
        container.addEventListener('click', e => {
            const sortHdr = e.target.closest('[data-sort-widget][data-sort-field]');
            if (sortHdr) {
                e.stopPropagation();
                sortIntradayWidget(sortHdr.getAttribute('data-sort-widget'), sortHdr.getAttribute('data-sort-field'));
                return;
            }

            const chartBtn = e.target.closest('[data-chart-ticker]');
            if (chartBtn) {
                e.stopPropagation();
                const tick = chartBtn.getAttribute('data-chart-ticker');
                if (tick && typeof window.openTradingView === 'function') window.openTradingView(tick);
                return;
            }

            const wlBtn = e.target.closest('[data-wl-ticker]');
            if (wlBtn) {
                e.stopPropagation();
                const tick = wlBtn.getAttribute('data-wl-ticker');
                if (tick && typeof window.addToWatchlist === 'function') {
                    window.addToWatchlist(tick, e);
                }
                return;
            }

            const row = e.target.closest('[data-id-ticker]');
            if (row) {
                const tick = row.getAttribute('data-id-ticker');
                if (tick && typeof window.openTradeDrawer === 'function') window.openTradeDrawer(tick);
                return;
            }

            const wHdr = e.target.closest('.widget-header');
            if (wHdr) {
                toggleIntradayWidget(wHdr);
            }
        });

        // Cockpit toolbar filters (Sector, Liquidity, Search, Reset)
        document.getElementById('id-sector-select')?.addEventListener('change', e => {
            intradayState.sector = e.target.value || 'all';
            renderIntradayWorkspace();
        });

        document.getElementById('id-turnover-select')?.addEventListener('change', e => {
            intradayState.minTurnoverCr = parseFloat(e.target.value) || 0;
            renderIntradayWorkspace();
        });

        document.getElementById('id-search-input')?.addEventListener('input', e => {
            intradayState.search = e.target.value || '';
            renderIntradayWorkspace();
        });

        document.getElementById('btn-id-reset')?.addEventListener('click', () => {
            intradayState = { lens: 'all', sector: 'all', minTurnoverCr: 0, search: '' };
            const sec = document.getElementById('id-sector-select');
            const to = document.getElementById('id-turnover-select');
            const srch = document.getElementById('id-search-input');
            if (sec) sec.value = 'all';
            if (to) to.value = '0';
            if (srch) srch.value = '';
            renderIntradayWorkspace();
        });

        // Header sync controls
        document.getElementById('btn-id-refresh')?.addEventListener('click', async e => {
            const btn = e.currentTarget;
            if (typeof window.runScan !== 'function') return;
            btn.disabled = true;
            try {
                await window.runScan();
            } finally {
                btn.disabled = false;
                updateSessionAndSyncUI();
            }
        });

        document.getElementById('id-autosync-checkbox')?.addEventListener('change', e => {
            const checked = Boolean(e.target.checked);
            if (typeof safeStorage !== 'undefined') safeStorage.setItem('tv_auto_refresh', checked);
            const headerChk = document.getElementById('auto-refresh-checkbox');
            if (headerChk) headerChk.checked = checked;
            if (checked && typeof window.startAutoRefresh === 'function') {
                window.startAutoRefresh();
            } else if (!checked && typeof window.stopAutoRefresh === 'function') {
                window.stopAutoRefresh();
            }
            updateSessionAndSyncUI();
        });
    }

    // Export public Intraday handlers cleanly
    window.renderIntradayWorkspace = renderIntradayWorkspace;
    window.applyIntradayFilter = applyIntradayFilter;
    window.sortIntradayWidget = sortIntradayWidget;
    window.toggleIntradayWidget = toggleIntradayWidget;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initIntradayControllers);
    } else {
        initIntradayControllers();
    }
})();
