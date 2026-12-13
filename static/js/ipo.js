// ============================================================================
// MomentumScan — IPO Momentum Workspace Module (#view-ipo)
// Handles IPO Base Lifecycle Scanners (Cards & Horizontal List), Sector
// Rotation Scatter Canvas (Dark/Light + ResizeObserver), Deduplicated All
// IPOs Table, Search/RS/Sort filters, CSV Export, and Trade Drawer drill-down.
// ============================================================================

(function () {
    'use strict';

    let ipoActiveFilters = {
        exchange: 'all',
        days: 'all',
        phase: 'all',
        volume_alert: 'all',
        sort_by: 'listing_date',
        order: 'desc',
        search: '',
        sector: 'all'
    };

    let ipoBaseState = {
        stage: 'Forming',
        sector: 'all',
        view: 'cards',      // 'cards' | 'list'
        search: '',
        minRs: 0,
        sortBy: 'rs'        // 'rs' | 'pivot' | 'depth' | 'newest'
    };

    let ipoListingsData = [];
    let ipoBaseData = { stages: {}, total: 0, stage_counts: {} };
    let ipoScatterData = [];
    let ipoListenersBound = false;
    let ipoHoveredScatterPoint = null;
    let ipoScatterResizeObs = null;
    let ipoScatterCanvasDim = { w: 0, h: 0, dpr: 1 };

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

    function cleanSymbol(ticker) {
        return String(ticker || '').replace(/\.(NS|BO)$/i, '').replace(/^(NSE|BSE):/i, '').toUpperCase();
    }

    function resolveSectorName(item) {
        const raw = (item && item.sector ? String(item.sector).trim() : '');
        if (raw && raw.toLowerCase() !== 'unclassified') return raw;
        const clean = cleanSymbol(item && item.ticker);
        if (typeof universeData !== 'undefined' && Array.isArray(universeData)) {
            const match = universeData.find(u => cleanSymbol(u.ticker || u.clean_ticker) === clean);
            if (match && match.sector) return match.sector;
        }
        return 'Unclassified';
    }

    function getScatterTheme() {
        const isLight = (document.body.getAttribute('data-theme') || 'dark') === 'light';
        return isLight ? {
            isLight: true,
            quadPower: 'rgba(16, 185, 129, 0.08)',
            quadTurn: 'rgba(59, 130, 246, 0.08)',
            quadFall: 'rgba(239, 68, 68, 0.07)',
            quadCool: 'rgba(245, 158, 11, 0.08)',
            crosshair: 'rgba(15, 23, 42, 0.25)',
            grid: 'rgba(15, 23, 42, 0.07)',
            axisText: '#475569',
            labelDefault: '#334155',
            labelHover: '#0f172a',
            dotStroke: 'rgba(15, 23, 42, 0.5)',
            quadLabelTurn: '#1d4ed8',
            quadLabelPower: '#047857',
            quadLabelFall: '#b91c1c',
            quadLabelCool: '#b45309'
        } : {
            isLight: false,
            quadPower: 'rgba(16, 185, 129, 0.06)',
            quadTurn: 'rgba(59, 130, 246, 0.06)',
            quadFall: 'rgba(239, 68, 68, 0.06)',
            quadCool: 'rgba(245, 158, 11, 0.06)',
            crosshair: 'rgba(255, 255, 255, 0.16)',
            grid: 'rgba(255, 255, 255, 0.05)',
            axisText: '#94a3b8',
            labelDefault: '#cbd5e1',
            labelHover: '#ffffff',
            dotStroke: 'rgba(255, 255, 255, 0.78)',
            quadLabelTurn: '#60a5fa',
            quadLabelPower: '#34d399',
            quadLabelFall: '#f87171',
            quadLabelCool: '#fbbf24'
        };
    }

    function openIPOTradeDrawer(ticker, fallbackItem) {
        const clean = cleanSymbol(ticker);
        if (!clean) return;

        // 1. Check Screener stocksData first for full rich drawer
        if (typeof stocksData !== 'undefined' && Array.isArray(stocksData)) {
            const matched = stocksData.find(s => cleanSymbol(s.clean_ticker || s.ticker) === clean);
            if (matched && typeof window.openTradeDrawer === 'function') {
                window.openTradeDrawer(matched.clean_ticker);
                return;
            }
        }

        // 2. Check Universe fallback if available
        if (typeof universeData !== 'undefined' && Array.isArray(universeData) && typeof window.openTradeDrawerFromRRG === 'function') {
            const inUni = universeData.some(s => cleanSymbol(s.clean_ticker || s.ticker) === clean);
            if (inUni) {
                window.openTradeDrawerFromRRG(clean);
                return;
            }
        }

        // 3. Build an IPO-specific drawer stub cleanly
        const item = fallbackItem ||
            ipoListingsData.find(x => cleanSymbol(x.ticker) === clean) ||
            Object.values(ipoBaseData.stages || {}).flatMap(st => st.listings || []).find(x => cleanSymbol(x.ticker) === clean);

        if (!item) {
            if (typeof window.openTradingView === 'function') window.openTradingView(ticker);
            return;
        }

        const stub = {
            clean_ticker: clean,
            ticker: item.ticker || clean,
            description: item.company_name || clean,
            sector: resolveSectorName(item),
            close: parseFloat(item.current_price) || 0,
            perf_w: 0,
            perf_m: 0,
            setupLabel: item.ipo_stage ? `IPO ${item.ipo_stage}` : `IPO ${item.momentum_phase || 'Listing'}`,
            setupTags: [item.pattern_name && item.pattern_name !== 'None' ? item.pattern_name : null].filter(Boolean),
            _isIPOStub: true
        };

        window.currentTradeStock = stub;
        const overlay = document.getElementById('trade-drawer-overlay');
        const drawer = document.getElementById('trade-drawer');
        if (!overlay || !drawer) {
            if (typeof window.openTradingView === 'function') window.openTradingView(item.ticker || clean);
            return;
        }

        const dt = document.getElementById('drawer-ticker');
        const dn = document.getElementById('drawer-name');
        if (dt) dt.textContent = clean;
        if (dn) dn.textContent = `${stub.description} · ${stub.sector}`;

        const sigEl = document.getElementById('trade-drawer-signal-score');
        if (sigEl) {
            sigEl.innerHTML = `<div style="background:rgba(148,163,184,0.06); border:1px dashed rgba(148,163,184,0.2); border-radius:8px; padding:0.6rem; text-align:center; font-size:0.72rem; color:var(--color-text-muted);">Loading 360° AI Signal Score...</div>`;
            fetch(`/api/v1/signal-score/${encodeURIComponent(clean)}?exchange=NSE&include_ai=true`)
                .then(r => r.ok ? r.json() : null)
                .then(sig => {
                    if (sig && window.renderSignalScoreCard) window.renderSignalScoreCard(sig, sigEl);
                })
                .catch(() => { if (sigEl) sigEl.innerHTML = ''; });
        }

        const pillEl = document.getElementById('drawer-setup-pill');
        if (pillEl) {
            pillEl.className = 'setup-pill setup-pill-early';
            pillEl.textContent = stub.setupLabel;
        }

        const priceEl = document.getElementById('drawer-current-price');
        if (priceEl) priceEl.textContent = stub.close > 0 ? `₹${stub.close.toFixed(2)}` : '—';

        ['drawer-earnings-warning', 'drawer-mtf-warning', 'drawer-vol-warning'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });

        const intelEl = document.getElementById('drawer-intelligence-section');
        if (intelEl) {
            intelEl.style.display = 'block';
            const aiRes = document.getElementById('drawer-ai-result');
            if (aiRes) {
                const pivotTxt = item.pivot_price ? `₹${Number(item.pivot_price).toFixed(2)}` : '—';
                const depthTxt = item.base_depth_pct != null ? `${Number(item.base_depth_pct).toFixed(1)}%` : '—';
                const rsTxt = item.ipo_rs_rating != null ? `RS ${item.ipo_rs_rating}` : `Swing ${item.swing_score || 0}/10`;
                aiRes.innerHTML = `
                    <div style="padding: 0.9rem; background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 8px;">
                        <div style="font-size:0.82rem; font-weight:700; color:#60a5fa; margin-bottom:0.35rem;">IPO Setup Snapshot · ${esc(stub.setupLabel)}</div>
                        <div style="font-size:0.75rem; color:var(--color-text-secondary); display:flex; flex-wrap:wrap; gap:0.75rem;">
                            <span>Listed: <strong>${esc(item.listing_date || '—')}</strong> (${item.days_since_listing || 0}d)</span>
                            <span>Pivot: <strong>${esc(pivotTxt)}</strong></span>
                            <span>Depth: <strong>${esc(depthTxt)}</strong></span>
                            <span>Rank: <strong>${esc(rsTxt)}</strong></span>
                        </div>
                    </div>`;
            }
        }

        const histEl = document.getElementById('drawer-history-content');
        if (histEl) histEl.innerHTML = `<div style="font-size:0.78rem; color:var(--color-text-muted);">Listed ${esc(item.listing_date || '—')} (${esc(item.exchange || 'NSE')})</div>`;

        const btnChart = document.getElementById('btn-drawer-chart');
        if (btnChart && typeof window.openTradingView === 'function') btnChart.onclick = () => window.openTradingView(item.ticker || clean);
        const btnWl = document.getElementById('btn-drawer-watchlist');
        if (btnWl && typeof window.addToWatchlist === 'function') btnWl.onclick = (e) => window.addToWatchlist(clean, e);

        overlay.classList.add('open');
        drawer.classList.add('open');
    }

    function renderIPOWorkspace() {
        bindIPOListeners();
        initScatterResizeObserver();
        fetchIPOBaseListings();
        fetchIPORotationScatter();
        fetchIPOListings();
    }

    function initScatterResizeObserver() {
        if (ipoScatterResizeObs || typeof ResizeObserver === 'undefined') return;
        const container = document.getElementById('ipo-scatter-container');
        if (!container) return;
        ipoScatterResizeObs = new ResizeObserver(() => {
            const view = document.getElementById('view-ipo');
            const baseContent = document.getElementById('ipo-base-content');
            if (!view || !view.classList.contains('active') || !baseContent || !baseContent.classList.contains('active')) return;
            renderIPOScatterChart();
        });
        ipoScatterResizeObs.observe(container);
    }

    function bindIPOListeners() {
        if (ipoListenersBound) return;
        const view = document.getElementById('view-ipo');
        if (!view) return;
        ipoListenersBound = true;

        // Sub-tab Navigation (IPO Base vs All IPOs)
        const subtabs = document.querySelectorAll('.ipo-subtab');
        subtabs.forEach(tab => {
            tab.addEventListener('click', () => {
                const target = tab.dataset.subtab;
                subtabs.forEach(t => t.classList.remove('active'));
                tab.classList.add('active');

                const baseContent = document.getElementById('ipo-base-content');
                const allContent = document.getElementById('ipo-all-content');

                if (target === 'ipo-base') {
                    if (baseContent) baseContent.classList.add('active');
                    if (allContent) allContent.classList.remove('active');
                    requestAnimationFrame(() => renderIPOScatterChart());
                } else {
                    if (baseContent) baseContent.classList.remove('active');
                    if (allContent) allContent.classList.add('active');
                }
            });
        });

        // IPO Base Stage Cards
        const baseStageCards = document.querySelectorAll('.ipo-base-stage-card');
        baseStageCards.forEach(card => {
            card.addEventListener('click', () => {
                baseStageCards.forEach(c => c.classList.remove('active'));
                card.classList.add('active');
                ipoBaseState.stage = card.dataset.stage || 'Forming';
                renderIPOBaseCards();
            });
        });

        // View toggle (Cards vs List)
        const viewBtnCards = document.getElementById('ipo-base-view-cards');
        const viewBtnList = document.getElementById('ipo-base-view-list');
        viewBtnCards?.addEventListener('click', () => {
            viewBtnCards.classList.add('active');
            viewBtnList?.classList.remove('active');
            ipoBaseState.view = 'cards';
            document.getElementById('ipo-base-cards-grid')?.classList.remove('list-view');
            renderIPOBaseCards();
        });
        viewBtnList?.addEventListener('click', () => {
            viewBtnList.classList.add('active');
            viewBtnCards?.classList.remove('active');
            ipoBaseState.view = 'list';
            document.getElementById('ipo-base-cards-grid')?.classList.add('list-view');
            renderIPOBaseCards();
        });

        // IPO Base toolbar filters (Search, Min RS, Sort)
        document.getElementById('ipo-base-search')?.addEventListener('input', e => {
            ipoBaseState.search = e.target.value || '';
            renderIPOBaseCards();
        });
        document.getElementById('ipo-base-min-rs')?.addEventListener('change', e => {
            ipoBaseState.minRs = parseInt(e.target.value, 10) || 0;
            renderIPOBaseCards();
        });
        document.getElementById('ipo-base-sort')?.addEventListener('change', e => {
            ipoBaseState.sortBy = e.target.value || 'rs';
            renderIPOBaseCards();
        });

        // Clear sector button
        document.getElementById('ipo-clear-sector-btn')?.addEventListener('click', () => {
            window.clearIPOSectorFilter();
        });

        // Scatter canvas listeners
        const canvas = document.getElementById('ipo-scatter-canvas');
        if (canvas) {
            canvas.addEventListener('mousemove', handleScatterMouseMove);
            canvas.addEventListener('mouseleave', handleScatterMouseLeave);
            canvas.addEventListener('click', handleScatterClick);
        }

        // Delegated clicks for IPO Base cards/list and All IPOs table rows
        document.getElementById('ipo-base-cards-grid')?.addEventListener('click', e => {
            const clearBtn = e.target.closest('[data-ipo-clear-sector]');
            if (clearBtn) {
                e.stopPropagation();
                window.clearIPOSectorFilter();
                return;
            }
            const sectorLink = e.target.closest('[data-ipo-sector]');
            if (sectorLink) {
                e.stopPropagation();
                window.setIPOSectorFilter(sectorLink.getAttribute('data-ipo-sector'));
                return;
            }
            const chartBtn = e.target.closest('[data-ipo-chart]');
            if (chartBtn) {
                e.stopPropagation();
                if (typeof window.openTradingView === 'function') window.openTradingView(chartBtn.getAttribute('data-ipo-chart'));
                return;
            }
            const wlBtn = e.target.closest('[data-ipo-wl]');
            if (wlBtn) {
                e.stopPropagation();
                window.quickAddIPOTowatchlist(wlBtn.getAttribute('data-ipo-wl'), e);
                return;
            }
            const cardOrRow = e.target.closest('[data-ipo-ticker]');
            if (cardOrRow) {
                openIPOTradeDrawer(cardOrRow.getAttribute('data-ipo-ticker'));
            }
        });

        document.getElementById('ipo-table-body')?.addEventListener('click', e => {
            const chartBtn = e.target.closest('[data-ipo-chart]');
            if (chartBtn) {
                e.stopPropagation();
                if (typeof window.openTradingView === 'function') window.openTradingView(chartBtn.getAttribute('data-ipo-chart'));
                return;
            }
            const wlBtn = e.target.closest('[data-ipo-wl]');
            if (wlBtn) {
                e.stopPropagation();
                window.quickAddIPOTowatchlist(wlBtn.getAttribute('data-ipo-wl'), e);
                return;
            }
            const row = e.target.closest('tr[data-ipo-ticker]');
            if (row) {
                openIPOTradeDrawer(row.getAttribute('data-ipo-ticker'));
            }
        });

        // Exchange filters
        const exchangeChips = document.querySelectorAll('#ipo-exchange-filters .filter-chip');
        exchangeChips.forEach(chip => {
            chip.addEventListener('click', () => {
                exchangeChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                ipoActiveFilters.exchange = chip.dataset.val;
                resetPhaseActiveCard();
                fetchIPOListings();
            });
        });

        // Listing Age filters (Bug fix: clear ageChips, not exchangeChips!)
        const ageChips = document.querySelectorAll('#ipo-age-filters .filter-chip');
        ageChips.forEach(chip => {
            chip.addEventListener('click', () => {
                ageChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                ipoActiveFilters.days = chip.dataset.val;
                fetchIPOListings();
            });
        });

        // All IPOs Search, Sector, Export CSV
        document.getElementById('ipo-all-search')?.addEventListener('input', e => {
            ipoActiveFilters.search = e.target.value || '';
            renderIPOTable();
        });
        document.getElementById('ipo-all-sector-select')?.addEventListener('change', e => {
            ipoActiveFilters.sector = e.target.value || 'all';
            renderIPOTable();
        });
        document.getElementById('btn-ipo-export-csv')?.addEventListener('click', exportFilteredIPOsCSV);

        // Stat cards clicks to filter by phase
        const statCards = document.querySelectorAll('.ipo-stat-card');
        statCards.forEach(card => {
            card.addEventListener('click', () => {
                const isAlreadyActive = card.classList.contains('active');
                statCards.forEach(c => c.classList.remove('active'));

                if (isAlreadyActive && card.dataset.phase !== 'all') {
                    document.querySelector('.ipo-stat-card[data-phase="all"]')?.classList.add('active');
                    ipoActiveFilters.phase = 'all';
                } else {
                    card.classList.add('active');
                    ipoActiveFilters.phase = card.dataset.phase || 'all';
                }
                fetchIPOListings();
            });
        });

        // Volume Filter dropdown
        const btnIpoVol = document.getElementById('btn-ipo-volume-filter');
        const volDropdown = document.getElementById('ipo-volume-filter-dropdown');
        const selectedVolLabel = document.getElementById('selected-ipo-volume-filter-label');

        if (btnIpoVol && volDropdown) {
            btnIpoVol.addEventListener('click', e => {
                e.stopPropagation();
                volDropdown.classList.toggle('hidden');
                btnIpoVol.setAttribute('aria-expanded', String(!volDropdown.classList.contains('hidden')));
            });
            document.addEventListener('click', e => {
                if (!volDropdown.classList.contains('hidden') && !volDropdown.contains(e.target) && e.target !== btnIpoVol) {
                    volDropdown.classList.add('hidden');
                    btnIpoVol.setAttribute('aria-expanded', 'false');
                }
            });
        }

        document.querySelectorAll('#ipo-volume-filter-dropdown .select-dropdown-item').forEach(item => {
            item.addEventListener('click', e => {
                e.stopPropagation();
                const checkbox = item.querySelector('input[type="checkbox"]');
                if (checkbox) checkbox.checked = !checkbox.checked;
                item.classList.toggle('active', Boolean(checkbox && checkbox.checked));

                const selected = [];
                const labels = [];
                document.querySelectorAll('#ipo-volume-filter-dropdown .select-dropdown-item').forEach(opt => {
                    const chk = opt.querySelector('input[type="checkbox"]');
                    if (chk && chk.checked) {
                        selected.push(opt.dataset.value);
                        if (opt.dataset.value === 'ppv') labels.push('PPV');
                        else if (opt.dataset.value === 'vol-surge') labels.push('Surge');
                        else if (opt.dataset.value === 'dry-vol') labels.push('Dry');
                    }
                });

                const input = document.getElementById('filter-ipo-volume-alert');
                if (input) input.value = selected.length > 0 ? selected.join(',') : 'all';
                ipoActiveFilters.volume_alert = input ? input.value : 'all';
                if (selectedVolLabel) {
                    selectedVolLabel.textContent = labels.length ? labels.join(' + ') : 'All Volume';
                }
                fetchIPOListings();
            });
        });

        document.getElementById('ipo-sync-btn')?.addEventListener('click', triggerIPOSync);

        // Sortable headers
        const sortableHeaders = document.querySelectorAll('#ipo-table th.sortable-header');
        sortableHeaders.forEach(th => {
            th.addEventListener('click', () => {
                const sortBy = th.dataset.sort;
                const order = (ipoActiveFilters.sort_by === sortBy && ipoActiveFilters.order === 'desc') ? 'asc' : 'desc';
                ipoActiveFilters.sort_by = sortBy;
                ipoActiveFilters.order = order;

                sortableHeaders.forEach(h => {
                    h.classList.remove('asc', 'desc');
                    const icon = h.querySelector('.sort-icon');
                    if (icon) icon.textContent = '⇅';
                });
                th.classList.add(order);
                const thIcon = th.querySelector('.sort-icon');
                if (thIcon) thIcon.textContent = order === 'asc' ? '▲' : '▼';
                fetchIPOListings();
            });
        });

        // Theme live-redraw observer
        if (typeof MutationObserver !== 'undefined') {
            const themeObs = new MutationObserver(() => {
                if (document.getElementById('view-ipo')?.classList.contains('active')) {
                    renderIPOScatterChart();
                }
            });
            themeObs.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
        }
    }

    function resetPhaseActiveCard() {
        document.querySelectorAll('.ipo-stat-card').forEach(c => c.classList.toggle('active', c.dataset.phase === 'all'));
        ipoActiveFilters.phase = 'all';
    }

    /* ═══════════════════════════════════════════════════════════════════
       IPO Base Data, Filtering, Sorting & Cards/List Rendering
       ═══════════════════════════════════════════════════════════════════ */
    function fetchIPOBaseListings() {
        fetch('/api/v1/ipo/base-listings')
            .then(res => res.json())
            .then(data => {
                if (data.error) return;
                ipoBaseData = data;
                // Enrich blank sectors cleanly in memory from universeData
                Object.values(ipoBaseData.stages || {}).forEach(stageObj => {
                    (stageObj.listings || []).forEach(item => {
                        item._resolvedSector = resolveSectorName(item);
                    });
                });
                updateIPOBaseStageCounts(data.stage_counts || {});
                updateIPOSectorBanner();
                renderIPOBaseCards();
            })
            .catch(err => console.error('Error fetching IPO base listings:', err));
    }

    function setIPOSectorFilter(sector) {
        ipoBaseState.sector = sector || 'all';
        updateIPOBaseStageCounts(ipoBaseData.stage_counts || {});
        updateIPOSectorBanner();
        renderIPOScatterChart();
        renderIPOBaseCards();
    }

    function clearIPOSectorFilter() {
        setIPOSectorFilter('all');
    }

    function updateIPOSectorBanner() {
        const banner = document.getElementById('ipo-base-sector-banner');
        const nameEl = document.getElementById('ipo-active-sector-name');
        const countEl = document.getElementById('ipo-active-sector-count');
        if (!banner) return;

        if (!ipoBaseState.sector || ipoBaseState.sector.toLowerCase() === 'all') {
            banner.classList.add('hidden');
        } else {
            if (nameEl) nameEl.textContent = ipoBaseState.sector;
            let totalInSector = 0;
            const target = ipoBaseState.sector.trim().toLowerCase();
            Object.values(ipoBaseData.stages || {}).forEach(st => {
                (st.listings || []).forEach(item => {
                    if ((item._resolvedSector || resolveSectorName(item)).trim().toLowerCase() === target) {
                        totalInSector++;
                    }
                });
            });
            if (countEl) countEl.textContent = `${totalInSector} stock${totalInSector === 1 ? '' : 's'}`;
            banner.classList.remove('hidden');
            if (window.initIcons) window.initIcons(banner);
        }
    }

    function updateIPOBaseStageCounts(counts) {
        const ids = {
            Forming: 'ipo-base-forming-count',
            'Fresh Breakout': 'ipo-base-fresh-count',
            Climbing: 'ipo-base-climbing-count',
            'Played Out': 'ipo-base-played-count'
        };
        const target = (ipoBaseState.sector || '').trim().toLowerCase();
        Object.entries(ids).forEach(([stage, elId]) => {
            const el = document.getElementById(elId);
            if (!el) return;
            if (!target || target === 'all') {
                el.textContent = String((counts && counts[stage]) || 0);
            } else {
                const list = ((ipoBaseData.stages && ipoBaseData.stages[stage]) || {}).listings || [];
                el.textContent = String(list.filter(it => (it._resolvedSector || resolveSectorName(it)).trim().toLowerCase() === target).length);
            }
        });
    }

    function getFilteredAndSortedBaseListings() {
        const stageObj = (ipoBaseData.stages && ipoBaseData.stages[ipoBaseState.stage]) || { listings: [] };
        let list = [...(stageObj.listings || [])];

        if (ipoBaseState.sector && ipoBaseState.sector.toLowerCase() !== 'all') {
            const target = ipoBaseState.sector.trim().toLowerCase();
            list = list.filter(it => (it._resolvedSector || resolveSectorName(it)).trim().toLowerCase() === target);
        }
        if (ipoBaseState.minRs > 0) {
            list = list.filter(it => (it.ipo_rs_rating ?? 0) >= ipoBaseState.minRs);
        }
        const q = ipoBaseState.search.trim().toLowerCase();
        if (q) {
            list = list.filter(it =>
                cleanSymbol(it.ticker).toLowerCase().includes(q) ||
                String(it.company_name || '').toLowerCase().includes(q)
            );
        }

        if (ipoBaseState.sortBy === 'pivot') {
            list.sort((a, b) => Math.abs(a.price_vs_pivot_pct ?? 999) - Math.abs(b.price_vs_pivot_pct ?? 999));
        } else if (ipoBaseState.sortBy === 'depth') {
            list.sort((a, b) => (a.base_depth_pct ?? 999) - (b.base_depth_pct ?? 999));
        } else if (ipoBaseState.sortBy === 'newest') {
            list.sort((a, b) => (a.days_since_listing ?? 9999) - (b.days_since_listing ?? 9999));
        } else {
            list.sort((a, b) => (b.ipo_rs_rating ?? 0) - (a.ipo_rs_rating ?? 0) || (a.base_depth_pct ?? 999) - (b.base_depth_pct ?? 999));
        }
        return list;
    }

    function renderIPOBaseCards() {
        const grid = document.getElementById('ipo-base-cards-grid');
        const titleEl = document.getElementById('ipo-base-cards-title');
        const countEl = document.getElementById('ipo-base-cards-count');
        if (!grid) return;

        const listings = getFilteredAndSortedBaseListings();
        const meta = {
            Forming: { dot: 'forming', label: 'Forming — on watch' },
            'Fresh Breakout': { dot: 'fresh', label: 'Fresh Breakouts — cleared pivot' },
            Climbing: { dot: 'climbing', label: 'Climbing — in uptrend' },
            'Played Out': { dot: 'played', label: 'Played Out — below 50-MA / extended age' }
        }[ipoBaseState.stage] || { dot: 'forming', label: ipoBaseState.stage };

        if (titleEl) {
            titleEl.innerHTML = `<span class="ipo-base-dot ${meta.dot}"></span> ${esc(meta.label)}`;
        }
        if (countEl) {
            countEl.textContent = (ipoBaseState.sector !== 'all')
                ? `${listings.length} in ${ipoBaseState.sector}`
                : String(listings.length);
        }

        if (!listings.length) {
            const secNote = ipoBaseState.sector !== 'all' ? ` in <strong>${esc(ipoBaseState.sector)}</strong>` : '';
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; text-align: center; padding: 2.5rem 1rem; color: var(--ipo-text-muted);">
                    <p style="font-size: 0.9rem; margin: 0 0 0.5rem 0;">No IPOs in <strong>${esc(ipoBaseState.stage)}</strong> stage${secNote} match current filters.</p>
                    ${ipoBaseState.sector !== 'all' ? '<button type="button" class="ipo-clear-sector-btn" data-ipo-clear-sector="1">Clear Sector Filter</button>' : ''}
                </div>`;
            return;
        }

        if (ipoBaseState.view === 'list') {
            const rowsHtml = listings.map(item => {
                const cleanTicker = cleanSymbol(item.ticker);
                const rsRating = item.ipo_rs_rating ?? 50;
                const rsClass = rsRating >= 70 ? 'high' : (rsRating < 40 ? 'low' : 'mid');
                const changeVal = item.change_pct || 0.0;
                const chgStyle = changeVal >= 0 ? 'color: var(--accent-green);' : 'color: var(--accent-red);';
                const pPivot = item.price_vs_pivot_pct;
                const pivotTxt = pPivot != null ? `${pPivot >= 0 ? '+' : ''}${pPivot.toFixed(1)}%` : '—';
                const p50 = item.price_vs_50ma_pct;
                const ma50Txt = p50 != null ? `${p50 >= 0 ? '+' : ''}${p50.toFixed(1)}%` : '—';
                const sectorName = item._resolvedSector || resolveSectorName(item);

                return `
                    <tr data-ipo-ticker="${esc(item.ticker)}">
                        <td data-label="Ticker">
                            <div style="display:flex; flex-direction:column; gap:2px;">
                                <div style="display:flex; align-items:center; gap:0.35rem;">
                                    <span class="ticker-box">${esc(cleanTicker)}</span>
                                    <span class="ipo-rs-badge ${rsClass}">RS ${rsRating}</span>
                                </div>
                                <span style="font-size:0.7rem; color:var(--ipo-text-muted);">${esc(item.company_name)} · ${esc(sectorName)}</span>
                            </div>
                        </td>
                        <td class="num" data-label="CMP">₹${item.current_price ? item.current_price.toFixed(2) : '0.00'}</td>
                        <td class="num" data-label="Chg%" style="${chgStyle} font-weight:600;">${changeVal >= 0 ? '+' : ''}${changeVal.toFixed(2)}%</td>
                        <td class="num" data-label="Pivot">${item.pivot_price ? '₹' + item.pivot_price.toFixed(2) : '—'}</td>
                        <td class="num" data-label="vs Pivot" style="color:${pPivot >= 0 ? '#10b981' : '#60a5fa'}; font-weight:600;">${pivotTxt}</td>
                        <td class="num" data-label="Depth">${item.base_depth_pct != null ? item.base_depth_pct.toFixed(1) + '%' : '—'}</td>
                        <td class="num" data-label="Base Age">${item.base_age_weeks ? item.base_age_weeks + 'w' : '—'}</td>
                        <td class="num" data-label="vs 50MA" style="color:${p50 >= 0 ? '#10b981' : '#ef4444'};">${ma50Txt}</td>
                        <td class="num" data-label="Age">${item.days_since_listing || 0}d</td>
                        <td data-label="Actions">
                            <div style="display:inline-flex; gap:0.25rem;">
                                <button type="button" class="table-action-icon-btn" data-ipo-chart="${esc(item.ticker)}" title="TradingView Chart"><i data-lucide="external-link" style="width:12px;height:12px;"></i></button>
                                <button type="button" class="table-action-icon-btn" data-ipo-wl="${esc(item.ticker)}" title="Add to Watchlist"><i data-lucide="plus" style="width:12px;height:12px;"></i></button>
                            </div>
                        </td>
                    </tr>`;
            }).join('');

            grid.innerHTML = `
                <div class="ipo-list-table-wrap">
                    <table class="ipo-list-table">
                        <thead>
                            <tr>
                                <th>Ticker &amp; Company</th>
                                <th class="num">CMP</th>
                                <th class="num">Chg %</th>
                                <th class="num">Pivot</th>
                                <th class="num">vs Pivot</th>
                                <th class="num">Depth</th>
                                <th class="num">Base</th>
                                <th class="num">vs 50MA</th>
                                <th class="num">Listed</th>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>`;
        } else {
            grid.innerHTML = listings.map(item => {
                const cleanTicker = cleanSymbol(item.ticker);
                const rsRating = item.ipo_rs_rating ?? 50;
                const rsClass = rsRating >= 70 ? 'high' : (rsRating < 40 ? 'low' : 'mid');
                const stageBadgeClass = item.ipo_stage === 'Fresh Breakout' ? 'fresh'
                    : (item.ipo_stage === 'Climbing' ? 'climbing'
                    : (item.ipo_stage === 'Played Out' ? 'played' : 'forming'));

                const changeVal = item.change_pct || 0.0;
                const changeText = `${changeVal >= 0 ? '+' : ''}${changeVal.toFixed(2)}%`;
                const changeColor = changeVal >= 0 ? 'color: var(--accent-green);' : 'color: var(--accent-red);';

                const pPivot = item.price_vs_pivot_pct;
                const pivotText = pPivot != null ? `${pPivot >= 0 ? '+' : ''}${pPivot.toFixed(1)}%` : '—';
                const pivotColor = pPivot != null ? (pPivot >= 0 ? '#10b981' : (pPivot >= -5 ? '#60a5fa' : 'var(--ipo-text-muted)')) : 'var(--ipo-text-muted)';

                const p50 = item.price_vs_50ma_pct;
                const ma50Text = p50 != null ? `${p50 >= 0 ? '+' : ''}${p50.toFixed(1)}%` : '—';
                const ma50Color = p50 != null && p50 >= 0 ? '#10b981' : '#ef4444';

                const sectorName = item._resolvedSector || resolveSectorName(item);

                return `
                    <div class="ipo-base-card" data-ipo-ticker="${esc(item.ticker)}">
                        <div class="ipo-card-top">
                            <div class="ipo-card-ticker-group">
                                <div class="ipo-card-ticker-row">
                                    <span class="ticker-box">${esc(cleanTicker)}</span>
                                    <span class="ipo-rs-badge ${rsClass}" title="RS Percentile (0-99)">RS ${rsRating}</span>
                                </div>
                                <div class="ipo-card-company" title="${esc(item.company_name)}">${esc(item.company_name)}</div>
                            </div>
                            <div class="ipo-card-badges">
                                <span class="ipo-stage-badge ${stageBadgeClass}">${esc(item.ipo_stage || 'Forming')}</span>
                            </div>
                        </div>
                        <div class="ipo-card-price-row">
                            <span class="ipo-card-price">₹${item.current_price ? item.current_price.toFixed(2) : '0.00'}</span>
                            <span class="ipo-card-change" style="${changeColor}">${changeText}</span>
                        </div>
                        <div class="ipo-card-metrics">
                            <div class="ipo-metric-item"><span class="ipo-metric-label">Pivot</span><span class="ipo-metric-val">${item.pivot_price ? '₹' + item.pivot_price.toFixed(2) : '—'}</span></div>
                            <div class="ipo-metric-item"><span class="ipo-metric-label">vs Pivot</span><span class="ipo-metric-val" style="color:${pivotColor};">${pivotText}</span></div>
                            <div class="ipo-metric-item"><span class="ipo-metric-label">Base Depth</span><span class="ipo-metric-val">${item.base_depth_pct != null ? item.base_depth_pct.toFixed(1) + '%' : '—'}</span></div>
                            <div class="ipo-metric-item"><span class="ipo-metric-label">Base Age</span><span class="ipo-metric-val">${item.base_age_weeks ? item.base_age_weeks + ' wk' : '—'}</span></div>
                            <div class="ipo-metric-item"><span class="ipo-metric-label">vs 50-MA</span><span class="ipo-metric-val" style="color:${ma50Color};">${ma50Text}</span></div>
                            <div class="ipo-metric-item"><span class="ipo-metric-label">Listed</span><span class="ipo-metric-val">${item.days_since_listing || 0}d</span></div>
                        </div>
                        <div class="ipo-card-footer">
                            <span>
                                <span class="ipo-card-sector-interactive" data-ipo-sector="${esc(sectorName)}" title="Filter by ${esc(sectorName)}">${esc(sectorName)}</span> • <strong style="color:#60a5fa;">${esc(item.exchange || 'NSE')}</strong>
                            </span>
                            <div class="ipo-card-actions">
                                <button type="button" class="table-action-icon-btn" data-ipo-chart="${esc(item.ticker)}" title="TradingView Chart"><i data-lucide="external-link" style="width:12px;height:12px;"></i></button>
                                <button type="button" class="table-action-icon-btn" data-ipo-wl="${esc(item.ticker)}" title="Add to Watchlist"><i data-lucide="plus" style="width:12px;height:12px;"></i></button>
                            </div>
                        </div>
                    </div>`;
            }).join('');
        }

        if (window.initIcons) window.initIcons(grid);
    }

    /* ═══════════════════════════════════════════════════════════════════
       Sector Rotation Scatter Chart (Theme-Aware, No Resize Churn)
       ═══════════════════════════════════════════════════════════════════ */
    function fetchIPORotationScatter() {
        fetch('/api/v1/ipo/rotation-scatter')
            .then(res => res.json())
            .then(data => {
                if (data.scatter_data) {
                    ipoScatterData = data.scatter_data;
                    const note = document.getElementById('ipo-scatter-count-note');
                    if (note) note.textContent = `${ipoScatterData.length} active IPO sectors plotted`;
                    renderIPOScatterChart();
                }
            })
            .catch(err => console.error('Error loading IPO scatter data:', err));
    }

    function renderIPOScatterChart() {
        const canvas = document.getElementById('ipo-scatter-canvas');
        if (!canvas || !canvas.parentElement) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const theme = getScatterTheme();
        const rect = canvas.parentElement.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const width = Math.max(280, Math.round(rect.width || 800));
        const height = Math.max(240, Math.round(rect.height || 400));

        // Only reallocate backing canvas bitmap when size/DPR changes (not on mousemove hover)
        if (ipoScatterCanvasDim.w !== width || ipoScatterCanvasDim.h !== height || ipoScatterCanvasDim.dpr !== dpr) {
            canvas.width = width * dpr;
            canvas.height = height * dpr;
            ipoScatterCanvasDim = { w: width, h: height, dpr };
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const pad = { top: 28, right: 28, bottom: 38, left: 48 };
        const chartW = width - pad.left - pad.right;
        const chartH = height - pad.top - pad.bottom;
        const centerX = pad.left + chartW / 2;
        const centerY = pad.top + chartH / 2;

        // Quadrant fills
        ctx.fillStyle = theme.quadPower; ctx.fillRect(centerX, pad.top, chartW / 2, chartH / 2);
        ctx.fillStyle = theme.quadTurn;  ctx.fillRect(pad.left, pad.top, chartW / 2, chartH / 2);
        ctx.fillStyle = theme.quadFall;  ctx.fillRect(pad.left, centerY, chartW / 2, chartH / 2);
        ctx.fillStyle = theme.quadCool;  ctx.fillRect(centerX, centerY, chartW / 2, chartH / 2);

        // Crosshairs & Grid
        ctx.strokeStyle = theme.grid;
        ctx.lineWidth = 1;
        ctx.strokeRect(pad.left, pad.top, chartW, chartH);

        ctx.strokeStyle = theme.crosshair;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(pad.left, centerY); ctx.lineTo(width - pad.right, centerY);
        ctx.moveTo(centerX, pad.top); ctx.lineTo(centerX, height - pad.bottom);
        ctx.stroke();
        ctx.setLineDash([]);

        // Corner labels
        let countPower = 0, countTurn = 0, countFall = 0, countCool = 0;
        ipoScatterData.forEach(p => {
            if (p.quadrant === 'Powering Up') countPower++;
            else if (p.quadrant === 'Turning Up') countTurn++;
            else if (p.quadrant === 'Falling Back') countFall++;
            else if (p.quadrant === 'Cooling Off') countCool++;
        });

        ctx.font = '700 10.5px Inter, system-ui, sans-serif';
        ctx.fillStyle = theme.quadLabelTurn;  ctx.textAlign = 'left';  ctx.fillText(`TURNING UP  ${countTurn}`, pad.left + 10, pad.top + 18);
        ctx.fillStyle = theme.quadLabelPower; ctx.textAlign = 'right'; ctx.fillText(`POWERING UP  ${countPower}`, width - pad.right - 10, pad.top + 18);
        ctx.fillStyle = theme.quadLabelFall;  ctx.textAlign = 'left';  ctx.fillText(`FALLING BACK  ${countFall}`, pad.left + 10, height - pad.bottom - 10);
        ctx.fillStyle = theme.quadLabelCool;  ctx.textAlign = 'right'; ctx.fillText(`COOLING OFF  ${countCool}`, width - pad.right - 10, height - pad.bottom - 10);

        let maxMom = 3.0;
        ipoScatterData.forEach(p => {
            if (Math.abs(p.momentum || 0) > maxMom) maxMom = Math.abs(p.momentum || 0);
        });
        maxMom = Math.ceil(maxMom + 0.5);

        // Non-linear signed sqrt Y mapping opens breathing room around 0% clusters
        const yRootMax = Math.sqrt(maxMom);
        const usableHalfH = chartH / 2 - 22;
        const mapX = rsNorm => centerX + (rsNorm / 50) * (chartW / 2 - 22);
        const mapY = mom => centerY - ((Math.sign(mom) * Math.sqrt(Math.abs(mom))) / yRootMax) * usableHalfH;

        // Numeric tick references
        ctx.font = '500 9.5px "IBM Plex Mono", monospace';
        ctx.fillStyle = theme.axisText;
        ctx.textAlign = 'center';
        ctx.fillText('RS 50 (Median)', centerX, height - pad.bottom + 14);
        ctx.fillText('IPO Relative Strength Percentile (0–99) →', centerX, height - 8);

        ctx.textAlign = 'right';
        ctx.fillText(`+${maxMom}%`, pad.left - 6, pad.top + 8);
        if (maxMom >= 4) {
            ctx.fillText('+2%', pad.left - 6, mapY(2) + 3);
            ctx.fillText('-2%', pad.left - 6, mapY(-2) + 3);
        }
        ctx.fillText('0%', pad.left - 6, centerY + 3);
        ctx.fillText(`-${maxMom}%`, pad.left - 6, height - pad.bottom);

        ctx.save();
        ctx.translate(13, centerY);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.font = '500 10px Inter, sans-serif';
        ctx.fillText('↑ 1D Change % (Sqrt Scale)', 0, 0);
        ctx.restore();

        const hasActiveSector = Boolean(ipoBaseState.sector && ipoBaseState.sector.toLowerCase() !== 'all');
        const renderNodes = ipoScatterData.map(point => {
            const x = mapX(point.rs_normalized || 0);
            const y = mapY(point.momentum || 0);
            point._screenX = x;
            point._screenY = y;

            const isSelected = hasActiveSector &&
                ipoBaseState.sector.trim().toLowerCase() === point.sector.trim().toLowerCase();
            const isHovered = Boolean(ipoHoveredScatterPoint && ipoHoveredScatterPoint.sector === point.sector);

            let color = '#10b981';
            if (point.quadrant === 'Turning Up') color = '#3b82f6';
            else if (point.quadrant === 'Falling Back') color = '#ef4444';
            else if (point.quadrant === 'Cooling Off') color = '#f59e0b';

            const baseR = Math.min(11, Math.max(5.5, 4.5 + Math.sqrt(point.count || 1) * 1.6));
            const radius = isSelected ? baseR + 2.5 : baseR;
            return { point, x, y, isSelected, isHovered, color, radius };
        });

        // Pass 1: Draw all sector bubbles
        renderNodes.forEach(({ x, y, isSelected, isHovered, color, radius }) => {
            ctx.save();
            if (hasActiveSector && !isSelected && !isHovered) ctx.globalAlpha = 0.25;

            if (isSelected || isHovered) {
                ctx.beginPath();
                ctx.arc(x, y, radius + 6, 0, Math.PI * 2);
                ctx.fillStyle = isSelected ? 'rgba(56, 189, 248, 0.22)' : 'rgba(148, 163, 184, 0.22)';
                ctx.fill();
            }

            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fillStyle = isSelected ? '#0284c7' : color;
            ctx.fill();
            ctx.strokeStyle = theme.dotStroke;
            ctx.lineWidth = (isSelected || isHovered) ? 2 : 1;
            ctx.stroke();
            ctx.restore();
        });

        // Pass 2: Draw non-overlapping labels by priority (Hovered > Selected > Count > |RS|)
        const placedBoxes = [];
        const boxesOverlap = (a, b) => !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
        const sortedLabels = [...renderNodes].sort((a, b) =>
            (Number(b.isHovered) - Number(a.isHovered)) ||
            (Number(b.isSelected) - Number(a.isSelected)) ||
            ((b.point.count || 0) - (a.point.count || 0)) ||
            (Math.abs(b.point.rs_normalized || 0) - Math.abs(a.point.rs_normalized || 0))
        );

        sortedLabels.forEach(({ point, x, y, isSelected, isHovered, radius }) => {
            ctx.save();
            if (hasActiveSector && !isSelected && !isHovered) ctx.globalAlpha = 0.25;
            ctx.font = (isSelected || isHovered) ? '700 10.5px Inter, sans-serif' : '500 9.5px Inter, sans-serif';
            const displayLbl = (point.sector.length > 16 && !isSelected && !isHovered)
                ? `${point.sector.substring(0, 14)}..`
                : point.sector;
            const textW = ctx.measureText(displayLbl).width;
            const textH = 11;

            const prefRight = x <= centerX ? (x + radius + 5) : (x - radius - 5 - textW);
            const altSide = x <= centerX ? (x - radius - 5 - textW) : (x + radius + 5);
            const candidates = [
                { lx: x > centerX ? x + radius + 5 : x - radius - 5, ly: y + 3, align: x > centerX ? 'left' : 'right' },
                { lx: x, ly: y - radius - 5, align: 'center' },
                { lx: x, ly: y + radius + 12, align: 'center' },
                { lx: x, ly: y - radius - 17, align: 'center' },
                { lx: x, ly: y + radius + 24, align: 'center' },
                { lx: prefRight < pad.left ? x + radius + 5 : altSide, ly: y + 3, align: 'left' }
            ];

            let chosen = null;
            for (const c of candidates) {
                const bx1 = c.align === 'left' ? c.lx : (c.align === 'right' ? c.lx - textW : c.lx - textW / 2);
                const bx2 = bx1 + textW;
                const by1 = c.ly - textH + 2;
                const by2 = c.ly + 2;
                if (bx1 < pad.left + 2 || bx2 > width - pad.right - 2 || by1 < pad.top + 18 || by2 > height - pad.bottom - 14) {
                    continue;
                }
                const box = { x1: bx1 - 3, y1: by1 - 2, x2: bx2 + 3, y2: by2 + 2 };
                if (!placedBoxes.some(pb => boxesOverlap(box, pb))) {
                    chosen = { ...c, box };
                    break;
                }
            }

            if (chosen || isHovered || isSelected) {
                const draw = chosen || candidates[0];
                if (chosen) placedBoxes.push(chosen.box);
                ctx.fillStyle = (isSelected || isHovered) ? theme.labelHover : theme.labelDefault;
                ctx.textAlign = draw.align;
                ctx.fillText(displayLbl, draw.lx, draw.ly);
            }
            ctx.restore();
        });
    }

    function handleScatterMouseMove(e) {
        const canvas = document.getElementById('ipo-scatter-canvas');
        const tooltip = document.getElementById('ipo-scatter-tooltip');
        if (!canvas || !tooltip || !ipoScatterData.length) return;

        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        let nearest = null;
        let minDist = 22;
        ipoScatterData.forEach(p => {
            if (p._screenX != null && p._screenY != null) {
                const d = Math.hypot(p._screenX - mx, p._screenY - my);
                if (d < minDist) { minDist = d; nearest = p; }
            }
        });

        if (nearest) {
            canvas.style.cursor = 'pointer';
            if (ipoHoveredScatterPoint !== nearest) {
                ipoHoveredScatterPoint = nearest;
                renderIPOScatterChart();
            }
            const stages = nearest.stage_breakdown
                ? Object.entries(nearest.stage_breakdown).map(([st, cnt]) => `${esc(st)}: <strong>${cnt}</strong>`).join(' • ')
                : '';
            const isSel = ipoBaseState.sector && ipoBaseState.sector.toLowerCase() === nearest.sector.toLowerCase();
            tooltip.innerHTML = `
                <div style="font-weight: 700; margin-bottom: 0.25rem;">${esc(nearest.sector)}</div>
                <div style="display: flex; gap: 0.7rem; margin-bottom: 0.25rem;">
                    <span>RS: <strong style="color: #10b981;">${nearest.rs}</strong></span>
                    <span>1D Chg: <strong style="color: ${nearest.momentum >= 0 ? '#10b981' : '#ef4444'};">${nearest.momentum >= 0 ? '+' : ''}${nearest.momentum}%</strong></span>
                    <span>IPOs: <strong style="color: #3b82f6;">${nearest.count}</strong></span>
                </div>
                ${stages ? `<div style="font-size: 0.7rem; padding-top: 0.2rem; margin-bottom: 0.25rem; border-top: 1px solid var(--ipo-border);">${stages}</div>` : ''}
                <div style="font-size: 0.68rem; color: #38bdf8; font-weight: 600;">${isSel ? 'Click to clear filter' : 'Click to filter cards'}</div>`;
            tooltip.style.left = `${nearest._screenX}px`;
            tooltip.style.top = `${nearest._screenY}px`;
            tooltip.classList.remove('hidden');
        } else {
            canvas.style.cursor = 'crosshair';
            if (ipoHoveredScatterPoint) {
                ipoHoveredScatterPoint = null;
                renderIPOScatterChart();
            }
            tooltip.classList.add('hidden');
        }
    }

    function handleScatterClick(e) {
        const canvas = document.getElementById('ipo-scatter-canvas');
        if (!canvas || !ipoScatterData.length) return;
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;

        let nearest = null;
        let minDist = 24;
        ipoScatterData.forEach(p => {
            if (p._screenX != null && p._screenY != null) {
                const d = Math.hypot(p._screenX - mx, p._screenY - my);
                if (d < minDist) { minDist = d; nearest = p; }
            }
        });
        if (nearest) {
            if (ipoBaseState.sector && ipoBaseState.sector.toLowerCase() === nearest.sector.toLowerCase()) {
                clearIPOSectorFilter();
            } else {
                setIPOSectorFilter(nearest.sector);
                document.getElementById('ipo-base-sector-banner')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        }
    }

    function handleScatterMouseLeave() {
        const canvas = document.getElementById('ipo-scatter-canvas');
        if (canvas) canvas.style.cursor = 'crosshair';
        document.getElementById('ipo-scatter-tooltip')?.classList.add('hidden');
        if (ipoHoveredScatterPoint) {
            ipoHoveredScatterPoint = null;
            renderIPOScatterChart();
        }
    }

    /* ═══════════════════════════════════════════════════════════════════
       All IPOs Table & Filtering
       ═══════════════════════════════════════════════════════════════════ */
    function buildIPOQueryParams() {
        return new URLSearchParams({
            exchange: ipoActiveFilters.exchange,
            days: ipoActiveFilters.days,
            phase: ipoActiveFilters.phase,
            volume_alert: ipoActiveFilters.volume_alert || 'all',
            sort_by: ipoActiveFilters.sort_by,
            order: ipoActiveFilters.order
        });
    }

    function fetchIPOListings() {
        const tbody = document.getElementById('ipo-table-body');
        if (tbody && ipoListingsData.length === 0) {
            tbody.innerHTML = `<tr><td colspan="14" style="padding: 2.5rem; text-align: center; color: var(--ipo-text-secondary);">Loading IPO momentum list...</td></tr>`;
        }

        fetch(`/api/ipo/listings?${buildIPOQueryParams().toString()}`)
            .then(res => res.json())
            .then(data => {
                if (data.error) {
                    if (typeof window.showToast === 'function') window.showToast(`Error: ${data.error}`, 'error');
                    return;
                }
                ipoListingsData = (data.listings || []).map(item => ({
                    ...item,
                    _resolvedSector: resolveSectorName(item)
                }));
                populateAllIPOSectorSelect();
                updateIPOStatsCards(data.summary || {}, data.total || 0);
                renderIPOTable();
            })
            .catch(err => {
                console.error('Error fetching IPO listings:', err);
                if (typeof window.showToast === 'function') window.showToast('Failed to load IPO listings', 'error');
            });
    }

    function populateAllIPOSectorSelect() {
        const sel = document.getElementById('ipo-all-sector-select');
        if (!sel) return;
        const sectors = Array.from(new Set(ipoListingsData.map(it => it._resolvedSector).filter(Boolean))).sort();
        sel.innerHTML = ['<option value="all">All Sectors</option>']
            .concat(sectors.map(s => `<option value="${esc(s)}">${esc(s)}</option>`))
            .join('');
        sel.value = sectors.includes(ipoActiveFilters.sector) ? ipoActiveFilters.sector : 'all';
    }

    function updateIPOStatsCards(summary, totalCount) {
        const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
        setTxt('ipo-stat-total', totalCount);
        setTxt('ipo-stat-hot', summary.HOT || 0);
        setTxt('ipo-stat-stable', summary.STABLE || 0);
        setTxt('ipo-stat-fading', summary.FADING || 0);
        setTxt('ipo-stat-broken', summary.BROKEN || 0);

        const badge = document.getElementById('ipo-cohort-badge');
        if (badge && totalCount > 0) badge.textContent = `${totalCount} Unique IPOs`;

        const navBadge = document.getElementById('ipo-hot-count');
        if (navBadge) {
            const hotCount = summary.HOT || 0;
            navBadge.textContent = String(hotCount);
            navBadge.style.display = hotCount > 0 ? 'inline-block' : 'none';
        }
    }

    function getFilteredAllIPOs() {
        const q = ipoActiveFilters.search.trim().toLowerCase();
        const sec = ipoActiveFilters.sector;
        return ipoListingsData.filter(item => {
            if (sec && sec !== 'all' && (item._resolvedSector || 'Unclassified') !== sec) return false;
            if (q) {
                const match = cleanSymbol(item.ticker).toLowerCase().includes(q) ||
                    String(item.company_name || '').toLowerCase().includes(q);
                if (!match) return false;
            }
            return true;
        });
    }

    function renderIPOTable() {
        const tbody = document.getElementById('ipo-table-body');
        if (!tbody) return;
        const rows = getFilteredAllIPOs();

        if (!rows.length) {
            tbody.innerHTML = `<tr><td colspan="14" style="text-align: center; padding: 2.5rem; color: var(--ipo-text-muted);">No IPOs match the selected filters.</td></tr>`;
            return;
        }

        tbody.innerHTML = rows.map(item => {
            const hasIssuePx = item.issue_price != null && Number(item.issue_price) > 0;
            const issueCell = hasIssuePx ? `₹${Number(item.issue_price).toFixed(0)}` : '—';
            const listGainText = hasIssuePx ? `${item.listing_gain_pct >= 0 ? '+' : ''}${item.listing_gain_pct}%` : '—';
            const listGainColor = hasIssuePx ? (item.listing_gain_pct >= 0 ? 'color: var(--accent-green);' : 'color: var(--accent-red);') : 'color: var(--ipo-text-muted);';
            const netGainText = hasIssuePx ? `${item.current_vs_issue_pct >= 0 ? '+' : ''}${item.current_vs_issue_pct}%` : '—';
            const gainIssueStyle = hasIssuePx ? (item.current_vs_issue_pct >= 0 ? 'color: var(--accent-green);' : 'color: var(--accent-red);') : 'color: var(--ipo-text-muted);';

            const gainListingStyle = item.current_vs_listing_pct >= 0 ? 'color: var(--accent-green);' : 'color: var(--accent-red);';
            const postListText = `${item.current_vs_listing_pct >= 0 ? '+' : ''}${item.current_vs_listing_pct}%`;

            const badgeClass = item.momentum_phase === 'HOT' ? 'phase-badge--hot'
                : (item.momentum_phase === 'STABLE' ? 'phase-badge--stable'
                : (item.momentum_phase === 'FADING' ? 'phase-badge--fading' : 'phase-badge--broken'));

            const swingColor = item.swing_score >= 8 ? 'color: #ef4444; font-weight: bold;'
                : (item.swing_score >= 6 ? 'color: #10b981;' : (item.swing_score >= 4 ? 'color: #fbbf24;' : 'color: #9ca3af;'));

            const changeVal = item.change_pct ?? 0.0;
            const changeColor = changeVal >= 0 ? 'color: var(--accent-green);' : 'color: var(--accent-red);';
            const formattedVol = typeof window.formatVolume === 'function' ? window.formatVolume(item.volume) : (item.volume || '-');

            let volContent = esc(formattedVol);
            if (item.is_blue_bar) volContent = `<span class="vol-capsule vol-capsule--ppv" title="Pocket Pivot">${esc(formattedVol)}</span>`;
            else if (item.is_green_bar) volContent = `<span class="vol-capsule vol-capsule--vol-surge" title="Volume Surge">${esc(formattedVol)}</span>`;
            else if (item.is_orange_bar) volContent = `<span class="vol-capsule vol-capsule--dry-vol" title="Dry Volume">${esc(formattedVol)}</span>`;

            const dayLow = parseFloat(item.day_low) || 0.0;
            const dayHigh = parseFloat(item.day_high) || 0.0;
            const currentPx = parseFloat(item.current_price) || 0.0;
            let dayRangeContent = '—';
            if (dayHigh > dayLow && currentPx > 0) {
                const pct = Math.max(0, Math.min(100, ((currentPx - dayLow) / (dayHigh - dayLow)) * 100));
                dayRangeContent = `
                    <div class="day-range-container" title="L: ₹${dayLow.toFixed(2)} | H: ₹${dayHigh.toFixed(2)} | CMP: ₹${currentPx.toFixed(2)}">
                        <div class="day-range-bar"><div class="day-range-fill" style="width:${pct}%;"></div><div class="day-range-marker" style="left:${pct}%;"></div></div>
                    </div>`;
            }

            const cleanTicker = cleanSymbol(item.ticker);
            return `
                <tr data-ipo-ticker="${esc(item.ticker)}">
                    <td data-label="Ticker">
                        <div class="symbol-cell">
                            <span class="ticker-box">${esc(cleanTicker)}</span>
                            <div style="display:flex; gap:0.25rem; flex-shrink:0;">
                                <button type="button" class="table-action-icon-btn" data-ipo-chart="${esc(item.ticker)}" title="TradingView Chart"><i data-lucide="external-link" style="width:12px;height:12px;"></i></button>
                                <button type="button" class="table-action-icon-btn" data-ipo-wl="${esc(item.ticker)}" title="Add to Watchlist"><i data-lucide="plus" style="width:12px;height:12px;"></i></button>
                            </div>
                        </div>
                    </td>
                    <td class="ipo-company-cell" data-label="Company">
                        <span class="ipo-company-name" title="${esc(item.company_name)}">${esc(item.company_name)}</span><br>
                        <span class="ipo-company-meta">${esc(item._resolvedSector)} · <span style="color:#60a5fa;">${esc(item.exchange)}</span></span>
                    </td>
                    <td data-label="Listed / Age">${esc(item.listing_date)} <span style="color:var(--ipo-text-muted);">(${item.days_since_listing || 0}d)</span></td>
                    <td data-label="Issue ₹">${issueCell}</td>
                    <td data-label="CMP ₹" style="font-family:var(--font-mono, monospace);">₹${currentPx ? currentPx.toFixed(2) : '0.00'}</td>
                    <td data-label="Chg %" style="${changeColor} font-weight:600;">${changeVal >= 0 ? '+' : ''}${changeVal.toFixed(2)}%</td>
                    <td data-label="Range">${dayRangeContent}</td>
                    <td data-label="Volume">${volContent}</td>
                    <td data-label="List %" style="${listGainColor} font-weight:500;">${listGainText}</td>
                    <td data-label="Net %" style="${gainIssueStyle} font-weight:600;">${netGainText}</td>
                    <td data-label="Post %" style="${gainListingStyle} font-weight:500;">${postListText}</td>
                    <td data-label="Phase"><span class="phase-badge ${badgeClass}">${esc(item.momentum_phase)}</span></td>
                    <td data-label="Pattern" style="font-size:0.74rem;">${esc(item.pattern_name || 'None')}</td>
                    <td data-label="Swing" style="${swingColor} text-align:center;">${item.swing_score || 0}/10</td>
                </tr>`;
        }).join('');

        if (window.initIcons) window.initIcons(tbody);
    }

    function exportFilteredIPOsCSV() {
        const rows = getFilteredAllIPOs();
        if (!rows.length) {
            if (typeof window.showToast === 'function') window.showToast('No IPO rows to export', 'info');
            return;
        }
        const headers = ['Ticker', 'Company', 'Exchange', 'Sector', 'ListingDate', 'AgeDays', 'IssuePrice', 'CMP', 'ChgPct', 'ListGainPct', 'NetGainPct', 'PostListPct', 'Phase', 'Pattern', 'SwingScore'];
        const csvLines = [headers.join(',')].concat(rows.map(r => [
            cleanSymbol(r.ticker),
            `"${String(r.company_name || '').replace(/"/g, '""')}"`,
            r.exchange || '',
            `"${String(r._resolvedSector || '').replace(/"/g, '""')}"`,
            r.listing_date || '',
            r.days_since_listing || 0,
            r.issue_price || 0,
            r.current_price || 0,
            r.change_pct || 0,
            r.listing_gain_pct || 0,
            r.current_vs_issue_pct || 0,
            r.current_vs_listing_pct || 0,
            r.momentum_phase || '',
            `"${String(r.pattern_name || '').replace(/"/g, '""')}"`,
            r.swing_score || 0
        ].join(',')));

        const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `ipo-momentum-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    function quickAddIPOTowatchlist(ticker, event) {
        const cleanTicker = cleanSymbol(ticker);
        if (typeof window.addToWatchlist === 'function') {
            window.addToWatchlist(cleanTicker, event);
        }
    }

    function triggerIPOSync() {
        const syncBtn = document.getElementById('ipo-sync-btn');
        if (!syncBtn || syncBtn.disabled) return;

        const btnText = syncBtn.querySelector('span');
        const btnSvg = syncBtn.querySelector('svg');
        syncBtn.disabled = true;
        if (btnText) btnText.textContent = 'Syncing...';
        if (btnSvg) btnSvg.classList.add('spin-loader');

        const resetSyncBtn = () => {
            syncBtn.disabled = false;
            if (btnText) btnText.textContent = 'Sync Prices';
            if (btnSvg) btnSvg.classList.remove('spin-loader');
        };

        fetch('/api/ipo/refresh', { method: 'POST' })
            .then(res => res.json())
            .then(data => {
                if (data.error) {
                    if (typeof window.showToast === 'function') window.showToast(`Sync Error: ${data.error}`, 'error');
                    resetSyncBtn();
                    return;
                }
                if (typeof window.showToast === 'function') window.showToast('Sync started — updating IPO prices & sectors...', 'success');

                let pollCount = 0;
                const interval = setInterval(() => {
                    pollCount++;
                    // Respect active filter state while polling
                    fetch(`/api/ipo/listings?${buildIPOQueryParams().toString()}`)
                        .then(res => res.json())
                        .then(listingsRes => {
                            if (listingsRes.listings) {
                                ipoListingsData = listingsRes.listings.map(it => ({ ...it, _resolvedSector: resolveSectorName(it) }));
                                populateAllIPOSectorSelect();
                                updateIPOStatsCards(listingsRes.summary || {}, listingsRes.total || 0);
                                renderIPOTable();
                                fetchIPOBaseListings();
                                fetchIPORotationScatter();
                                const cacheInfo = document.getElementById('ipo-cache-info');
                                if (cacheInfo) cacheInfo.textContent = 'Sync completed just now';
                            }
                        });
                    if (pollCount >= 5) {
                        clearInterval(interval);
                        resetSyncBtn();
                    }
                }, 3000);
            })
            .catch(err => {
                console.error('Error triggering IPO refresh:', err);
                if (typeof window.showToast === 'function') window.showToast('Failed to start sync', 'error');
                resetSyncBtn();
            });
    }

    // Export public handlers cleanly
    window.renderIPOWorkspace = renderIPOWorkspace;
    window.setIPOSectorFilter = setIPOSectorFilter;
    window.clearIPOSectorFilter = clearIPOSectorFilter;
    window.quickAddIPOTowatchlist = quickAddIPOTowatchlist;
    window.openIPOTradeDrawer = openIPOTradeDrawer;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindIPOListeners);
    } else {
        bindIPOListeners();
    }
})();
