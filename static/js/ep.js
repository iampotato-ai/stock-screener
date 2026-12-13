// ============================================================================
// MomentumScan — Episodic Pivot (EP) Screener Workspace Module (#view-ep)
// Modular controller for Today's EPs, Active Watchlist, Sugar Babies,
// Themes & Sector Rotation, Backtest Engine + Trades Log, and EP Detail Modal.
// ============================================================================

(function () {
    'use strict';

    let epActiveFilters = {
        ep_type: 'all',
        confidence: 'all',
        min_score: 0.35,
        min_mktcap: '',
        max_mktcap: '',
        exchange: 'all',
        search: '',
        preset: 'all'
    };

    let epListingsData = [];
    let epWatchlistData = [];
    let epSugarData = [];
    let epListenersBound = false;
    let epTableSort = { field: 'ep_score', dir: 'desc' };
    let epWatchlistSort = { field: 'catalyst_date', dir: 'desc' };
    let epSugarSort = { field: 'symbol', dir: 'asc' };
    let epPagination = { limit: 40, offset: 0, hasMore: true, loading: false };
    let epDetailChartInstance = null;
    let epDetailResizeObserver = null;
    let epBacktestChart = null;
    let epSearchTimer = null;
    let backtestPrepInterval = null;
    let epOpenDropdown = null;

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

    function notify(msg, type = 'info') {
        if (typeof window.showToast === 'function') {
            window.showToast(msg, type);
        }
    }

    const EP_API = {
        async request(url, options = {}) {
            const headers = {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                ...(options.headers || {})
            };
            const res = await fetch(url, { ...options, headers });
            if (!res.ok) {
                const text = await res.text();
                let errMessage = `HTTP error ${res.status}`;
                try {
                    const errJson = JSON.parse(text);
                    if (errJson && errJson.error) errMessage = errJson.error;
                } catch (_) { /* ignore non-json error */ }
                throw new Error(errMessage);
            }
            return await res.json();
        },
        get(url) {
            return this.request(url, { method: 'GET' });
        },
        post(url, body) {
            return this.request(url, { method: 'POST', body: JSON.stringify(body || {}) });
        }
    };

    /* ═══════════════════════════════════════════════════════════════════
       Initialization & Listener Binding
       ═══════════════════════════════════════════════════════════════════ */
    function renderEPWorkspace() {
        bindEPListeners();
        const activeSubTab = document.querySelector('#view-ep .ep-sub-tab.active');
        const sub = activeSubTab ? activeSubTab.dataset.sub : 'today';
        loadEPSubTab(sub);
    }

    function toggleEpDropdown(id) {
        const menu = document.getElementById(`${id}-menu`);
        if (!menu) return;
        const isOpen = menu.style.display !== 'none';
        if (epOpenDropdown && epOpenDropdown !== id) {
            const other = document.getElementById(`${epOpenDropdown}-menu`);
            if (other) other.style.display = 'none';
        }
        if (isOpen) {
            menu.style.display = 'none';
            epOpenDropdown = null;
        } else {
            menu.style.display = 'block';
            epOpenDropdown = id;
        }
    }

    function selectEpOption(el) {
        if (!el) return;
        const val = el.dataset.val;
        const target = el.dataset.target;
        const labelId = target === 'ep-type' ? 'ep-type-label' : 'ep-conf-label';
        const menuId = target === 'ep-type' ? 'ep-type-select' : 'ep-conf-select';
        const nativeId = target === 'ep-type' ? 'filter-ep-type' : 'filter-ep-confidence';

        const labelEl = document.getElementById(labelId);
        if (labelEl) labelEl.textContent = el.textContent.trim();

        const menu = document.getElementById(`${menuId}-menu`);
        if (menu) menu.style.display = 'none';
        epOpenDropdown = null;

        const nativeSel = document.getElementById(nativeId);
        if (nativeSel) {
            nativeSel.value = val;
            nativeSel.dispatchEvent(new Event('change'));
        }
    }

    function switchEPSubTab(sub) {
        document.querySelectorAll('#view-ep .ep-sub-tab').forEach(t => {
            t.classList.toggle('active', t.dataset.sub === sub);
        });
        const panels = {
            today: 'ep-panel-today',
            watchlist: 'ep-panel-watchlist',
            'sugar-babies': 'ep-panel-sugar-babies',
            themes: 'ep-panel-themes',
            backtest: 'ep-panel-backtest'
        };
        Object.entries(panels).forEach(([key, pid]) => {
            const el = document.getElementById(pid);
            if (el) el.style.display = (key === sub) ? 'block' : 'none';
        });
        loadEPSubTab(sub);
    }

    function bindEPListeners() {
        if (epListenersBound) return;
        epListenersBound = true;

        // Close custom dropdowns outside clicks
        document.addEventListener('click', e => {
            if (!e.target.closest('.ep-custom-select') && epOpenDropdown) {
                const menu = document.getElementById(`${epOpenDropdown}-menu`);
                if (menu) menu.style.display = 'none';
                epOpenDropdown = null;
            }
        });

        // Sub-tabs
        document.querySelectorAll('#view-ep .ep-sub-tab').forEach(tab => {
            tab.addEventListener('click', () => switchEPSubTab(tab.dataset.sub));
        });

        // KPI Preset cards
        document.getElementById('ep-kpi-strip')?.addEventListener('click', e => {
            const card = e.target.closest('.ep-kpi-card');
            if (!card) return;
            const preset = card.dataset.preset || 'all';
            applyEPPreset(preset);
        });

        // Today filters
        document.getElementById('filter-ep-type')?.addEventListener('change', e => {
            epActiveFilters.ep_type = e.target.value;
            syncActiveKPIFromFilters();
            fetchEPListings(false);
        });

        document.getElementById('filter-ep-confidence')?.addEventListener('change', e => {
            epActiveFilters.confidence = e.target.value;
            syncActiveKPIFromFilters();
            fetchEPListings(false);
        });

        const minScoreEl = document.getElementById('filter-ep-min-score');
        if (minScoreEl) {
            epActiveFilters.min_score = parseFloat(minScoreEl.value) || 0.35;
            updateMinScoreFilterVisual();
            minScoreEl.addEventListener('change', () => {
                epActiveFilters.min_score = parseFloat(minScoreEl.value) || 0.0;
                updateMinScoreFilterVisual();
                fetchEPListings(false);
            });
        }

        document.getElementById('filter-ep-search')?.addEventListener('input', e => {
            epActiveFilters.search = e.target.value || '';
            clearTimeout(epSearchTimer);
            epSearchTimer = setTimeout(() => fetchEPListings(false), 180);
        });

        document.getElementById('ep-exchange-chips')?.addEventListener('click', e => {
            const btn = e.target.closest('.ep-chip-btn');
            if (!btn) return;
            document.querySelectorAll('#ep-exchange-chips .ep-chip-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            epActiveFilters.exchange = btn.dataset.exchange || 'all';
            fetchEPListings(false);
        });

        document.getElementById('filter-ep-min-mktcap')?.addEventListener('change', e => {
            epActiveFilters.min_mktcap = e.target.value;
            fetchEPListings(false);
        });
        document.getElementById('filter-ep-max-mktcap')?.addEventListener('change', e => {
            epActiveFilters.max_mktcap = e.target.value;
            fetchEPListings(false);
        });

        document.getElementById('ep-refresh-btn')?.addEventListener('click', triggerEPRefresh);
        document.getElementById('btn-ep-load-more')?.addEventListener('click', () => fetchEPListings(true));
        document.getElementById('btn-ep-export-csv')?.addEventListener('click', exportEPListingsCSV);

        // Sort handlers for Today's EPs
        document.querySelectorAll('#ep-table thead th[data-sort]').forEach(th => {
            th.style.cursor = 'pointer';
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (epTableSort.field === field) {
                    epTableSort.dir = epTableSort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    epTableSort.field = field;
                    const textFields = ['symbol', 'ep_type', 'confidence', 'sector'];
                    epTableSort.dir = textFields.includes(field) ? 'asc' : 'desc';
                }
                renderEPListingsTable();
            });
        });

        // Watchlist controls & delegated table events
        document.getElementById('ep-watchlist-search')?.addEventListener('input', () => renderEPWatchlistTable());
        document.getElementById('ep-watchlist-select-all')?.addEventListener('change', e => {
            const isChecked = e.target.checked;
            document.querySelectorAll('.ep-watchlist-row-select').forEach(cb => { cb.checked = isChecked; });
            updateWatchlistSelectionCount();
        });
        document.getElementById('btn-ep-watchlist-bulk-delete')?.addEventListener('click', bulkRemoveWatchlist);
        document.getElementById('btn-ep-watchlist-export')?.addEventListener('click', exportWatchlistToCSV);
        document.getElementById('btn-ep-watchlist-cleanup')?.addEventListener('click', cleanupStaleWatchlist);

        document.querySelectorAll('#ep-watchlist-table thead th[data-sort]').forEach(th => {
            th.style.cursor = 'pointer';
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (epWatchlistSort.field === field) {
                    epWatchlistSort.dir = epWatchlistSort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    epWatchlistSort.field = field;
                    const textFields = ['symbol', 'ep_type', 'status', 'trigger_type', 'notes', 'catalyst_date'];
                    epWatchlistSort.dir = textFields.includes(field) ? 'asc' : 'desc';
                }
                renderEPWatchlistTable();
            });
        });

        document.getElementById('ep-watchlist-body')?.addEventListener('click', e => {
            const cb = e.target.closest('.ep-watchlist-row-select');
            if (cb) {
                updateWatchlistSelectionCount();
                return;
            }
            const delBtn = e.target.closest('[data-wl-delete]');
            if (delBtn) {
                e.stopPropagation();
                removeFromEPWatchlist(delBtn.dataset.wlDelete);
                return;
            }
            const tvBtn = e.target.closest('[data-ep-tv]');
            if (tvBtn) {
                e.stopPropagation();
                if (typeof window.openTradingView === 'function') window.openTradingView(tvBtn.dataset.epTv);
                return;
            }
            const row = e.target.closest('tr[data-ep-symbol]');
            if (row) openEPDetailModal(row.dataset.epSymbol);
        });

        // Today table delegated events
        document.getElementById('ep-table-body')?.addEventListener('click', e => {
            const wlBtn = e.target.closest('[data-ep-wl-add]');
            if (wlBtn) {
                e.stopPropagation();
                if (typeof window.addToWatchlist === 'function') {
                    window.addToWatchlist(wlBtn.dataset.epWlAdd, e);
                }
                return;
            }
            const tvBtn = e.target.closest('[data-ep-tv]');
            if (tvBtn) {
                e.stopPropagation();
                if (typeof window.openTradingView === 'function') window.openTradingView(tvBtn.dataset.epTv);
                return;
            }
            const detBtn = e.target.closest('[data-ep-detail]');
            if (detBtn) {
                e.stopPropagation();
                openEPDetailModal(detBtn.dataset.epDetail);
                return;
            }
            const row = e.target.closest('tr[data-ep-symbol]');
            if (row) openEPDetailModal(row.dataset.epSymbol);
        });

        // Sugar Babies sorting & add/remove
        document.querySelectorAll('#ep-sugar-table thead th[data-sort]').forEach(th => {
            th.style.cursor = 'pointer';
            th.addEventListener('click', () => {
                const field = th.dataset.sort;
                if (epSugarSort.field === field) {
                    epSugarSort.dir = epSugarSort.dir === 'asc' ? 'desc' : 'asc';
                } else {
                    epSugarSort.field = field;
                    const textFields = ['symbol', 'exchange', 'added_date', 'notes'];
                    epSugarSort.dir = textFields.includes(field) ? 'asc' : 'desc';
                }
                renderEPSugarTable();
            });
        });

        document.getElementById('btn-ep-sugar-add')?.addEventListener('click', addSugarBabyFromToolbar);
        document.getElementById('ep-sugar-body')?.addEventListener('click', e => {
            const rmBtn = e.target.closest('[data-sugar-remove]');
            if (rmBtn) {
                e.stopPropagation();
                removeSugarBaby(rmBtn.dataset.sugarRemove);
                return;
            }
            const tvBtn = e.target.closest('[data-ep-tv]');
            if (tvBtn) {
                e.stopPropagation();
                if (typeof window.openTradingView === 'function') window.openTradingView(tvBtn.dataset.epTv);
                return;
            }
            const row = e.target.closest('tr[data-ep-symbol]');
            if (row) openEPDetailModal(row.dataset.epSymbol);
        });

        // Themes click -> filter Today's EPs to sector
        document.getElementById('ep-themes-container')?.addEventListener('click', e => {
            const symEl = e.target.closest('[data-ep-tv]');
            if (symEl) {
                e.stopPropagation();
                if (typeof window.openTradingView === 'function') window.openTradingView(symEl.dataset.epTv);
                return;
            }
            const card = e.target.closest('.ep-theme-card[data-theme-sector]');
            if (card) {
                const sec = card.dataset.themeSector || '';
                const searchInput = document.getElementById('filter-ep-search');
                if (searchInput) searchInput.value = sec;
                epActiveFilters.search = sec;
                switchEPSubTab('today');
            }
        });

        // Backtest Trades Log row click -> open detail modal
        document.getElementById('ep-backtest-trades-body')?.addEventListener('click', e => {
            const row = e.target.closest('tr[data-ep-symbol]');
            if (row) openEPDetailModal(row.dataset.epSymbol);
        });
    }

    function applyEPPreset(preset) {
        epActiveFilters.preset = preset;
        const typeSel = document.getElementById('filter-ep-type');
        const typeLbl = document.getElementById('ep-type-label');
        const confSel = document.getElementById('filter-ep-confidence');
        const confLbl = document.getElementById('ep-conf-label');

        if (preset === 'high') {
            epActiveFilters.confidence = 'HIGH';
            epActiveFilters.ep_type = 'all';
            if (confSel) confSel.value = 'HIGH';
            if (confLbl) confLbl.textContent = 'HIGH';
            if (typeSel) typeSel.value = 'all';
            if (typeLbl) typeLbl.textContent = 'All Types';
        } else if (preset === 'growth_turnaround') {
            epActiveFilters.ep_type = 'Growth EP,Turnaround EP';
            epActiveFilters.confidence = 'all';
            if (typeLbl) typeLbl.textContent = 'Growth / Turnaround';
            if (confSel) confSel.value = 'all';
            if (confLbl) confLbl.textContent = 'All Levels';
        } else if (preset === 'story_delayed') {
            epActiveFilters.ep_type = 'Story EP,Delayed EP';
            epActiveFilters.confidence = 'all';
            if (typeLbl) typeLbl.textContent = 'Story / Delayed';
            if (confSel) confSel.value = 'all';
            if (confLbl) confLbl.textContent = 'All Levels';
        } else if (preset === 'volume') {
            epActiveFilters.ep_type = 'Volume EP';
            epActiveFilters.confidence = 'all';
            if (typeSel) typeSel.value = 'Volume EP';
            if (typeLbl) typeLbl.textContent = 'Volume EP';
            if (confSel) confSel.value = 'all';
            if (confLbl) confLbl.textContent = 'All Levels';
        } else if (preset === 'short') {
            epActiveFilters.ep_type = 'Short EP';
            epActiveFilters.confidence = 'all';
            if (typeSel) typeSel.value = 'Short EP';
            if (typeLbl) typeLbl.textContent = 'Short EP';
            if (confSel) confSel.value = 'all';
            if (confLbl) confLbl.textContent = 'All Levels';
        } else {
            epActiveFilters.ep_type = 'all';
            epActiveFilters.confidence = 'all';
            if (typeSel) typeSel.value = 'all';
            if (typeLbl) typeLbl.textContent = 'All Types';
            if (confSel) confSel.value = 'all';
            if (confLbl) confLbl.textContent = 'All Levels';
        }

        document.querySelectorAll('#ep-kpi-strip .ep-kpi-card').forEach(c => {
            c.classList.toggle('active', c.dataset.preset === preset);
        });
        fetchEPListings(false);
    }

    function syncActiveKPIFromFilters() {
        let preset = 'all';
        if (epActiveFilters.confidence === 'HIGH' && epActiveFilters.ep_type === 'all') preset = 'high';
        else if (epActiveFilters.ep_type === 'Volume EP') preset = 'volume';
        else if (epActiveFilters.ep_type === 'Short EP') preset = 'short';
        else if (epActiveFilters.ep_type === 'Growth EP,Turnaround EP') preset = 'growth_turnaround';
        else if (epActiveFilters.ep_type === 'Story EP,Delayed EP') preset = 'story_delayed';
        epActiveFilters.preset = preset;
        document.querySelectorAll('#ep-kpi-strip .ep-kpi-card').forEach(c => {
            c.classList.toggle('active', c.dataset.preset === preset);
        });
    }

    function updateMinScoreFilterVisual() {
        const el = document.getElementById('filter-ep-min-score');
        if (!el) return;
        const val = parseFloat(el.value) || 0.0;
        el.style.borderColor = val > 0.35 ? '#fbbf24' : '';
    }

    function loadEPSubTab(sub) {
        if (sub === 'today') fetchEPListings(false);
        else if (sub === 'watchlist') fetchEPWatchlist();
        else if (sub === 'sugar-babies') fetchEPSugarBabies();
        else if (sub === 'themes') loadEPThemesAndRotation();
        else if (sub === 'backtest') initEPBacktestDashboard();
    }

    /* ═══════════════════════════════════════════════════════════════════
       Today's EPs Fetch & Compact 12-Column Render
       ═══════════════════════════════════════════════════════════════════ */
    function updateEPKPIStrip(data) {
        const summary = data.summary || {};
        const byType = data.by_type || {};
        const setVal = (id, v) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(v);
        };
        const totalAll = Object.values(byType).reduce((acc, n) => acc + (Number(n) || 0), 0);
        setVal('ep-kpi-total', totalAll || data.total || 0);
        setVal('ep-kpi-high', summary.HIGH || 0);
        setVal('ep-kpi-growth', (byType['Growth EP'] || 0) + (byType['Turnaround EP'] || 0));
        setVal('ep-kpi-story', (byType['Story EP'] || 0) + (byType['Delayed EP'] || 0));
        setVal('ep-kpi-volume', byType['Volume EP'] || 0);
        setVal('ep-kpi-short', byType['Short EP'] || 0);

        const badge = document.getElementById('ep-high-count');
        if (badge) {
            const highCount = summary.HIGH || 0;
            badge.textContent = String(highCount);
            badge.style.display = highCount > 0 ? 'inline-block' : 'none';
            if (typeof window.recalculateActiveTabHighlight === 'function') {
                window.recalculateActiveTabHighlight();
            }
        }
    }

    function fetchEPListings(loadMore = false) {
        if (epPagination.loading) return;

        const tbody = document.getElementById('ep-table-body');
        const loadMoreBtn = document.getElementById('btn-ep-load-more');
        const loadMoreContainer = document.getElementById('ep-load-more-container');

        if (!loadMore) {
            epPagination.offset = 0;
            epPagination.hasMore = true;
            epListingsData = [];
            if (tbody) {
                tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:2.5rem; color:var(--ep-text-secondary);">Loading EP candidates...</td></tr>`;
            }
        }

        epPagination.loading = true;
        if (loadMoreBtn) loadMoreBtn.disabled = true;

        const params = new URLSearchParams({
            ep_type: epActiveFilters.ep_type,
            confidence: epActiveFilters.confidence,
            min_score: epActiveFilters.min_score,
            min_mktcap: epActiveFilters.min_mktcap,
            max_mktcap: epActiveFilters.max_mktcap,
            exchange: epActiveFilters.exchange,
            search: epActiveFilters.search,
            limit: epPagination.limit,
            offset: epPagination.offset
        });

        EP_API.get(`/api/ep/today?${params.toString()}`)
            .then(data => {
                epPagination.loading = false;
                if (loadMoreBtn) loadMoreBtn.disabled = false;

                if (data.error) {
                    notify(`Error: ${data.error}`, 'error');
                    return;
                }

                const newListings = data.listings || [];
                epListingsData = loadMore ? [...epListingsData, ...newListings] : newListings;

                if (newListings.length < epPagination.limit) {
                    epPagination.hasMore = false;
                    if (loadMoreContainer) loadMoreContainer.style.display = 'none';
                } else {
                    epPagination.hasMore = true;
                    if (loadMoreContainer) loadMoreContainer.style.display = 'block';
                    epPagination.offset += epPagination.limit;
                }

                updateEPKPIStrip(data);

                const tsEl = document.getElementById('ep-last-run-timestamp');
                if (tsEl && data.latest_date) {
                    let suffix = '';
                    if (data.last_run_time) {
                        const d = new Date(data.last_run_time);
                        if (!isNaN(d.getTime())) suffix = ` ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
                    }
                    tsEl.textContent = `(Scan Date: ${data.latest_date}${suffix})`;
                }

                renderEPListingsTable();
            })
            .catch(err => {
                epPagination.loading = false;
                if (loadMoreBtn) loadMoreBtn.disabled = false;
                console.error('Error fetching EP listings:', err);
                notify('Failed to load EP listings', 'error');
            });
    }

    function epTypePillClass(epType) {
        const s = String(epType || '').toLowerCase();
        if (s.includes('growth')) return 'growth';
        if (s.includes('turnaround')) return 'turnaround';
        if (s.includes('story')) return 'story';
        if (s.includes('delayed')) return 'delayed';
        if (s.includes('short')) return 'short';
        return 'volume';
    }

    function renderEPListingsTable() {
        const tbody = document.getElementById('ep-table-body');
        if (!tbody) return;

        if (!epListingsData.length) {
            tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:2.5rem; color:var(--ep-text-secondary);">No candidates match the selected filters. Try lowering Min Score or clearing Search.</td></tr>`;
            return;
        }

        const textFields = ['symbol', 'ep_type', 'confidence', 'sector'];
        const sorted = [...epListingsData].sort((a, b) => {
            let va = a[epTableSort.field];
            let vb = b[epTableSort.field];
            if (va == null) va = textFields.includes(epTableSort.field) ? '' : -Infinity;
            if (vb == null) vb = textFields.includes(epTableSort.field) ? '' : -Infinity;
            const cmp = textFields.includes(epTableSort.field)
                ? String(va).localeCompare(String(vb))
                : Number(va) - Number(vb);
            return epTableSort.dir === 'asc' ? cmp : -cmp;
        });

        document.querySelectorAll('#ep-table thead th[data-sort]').forEach(th => {
            th.classList.remove('sort-asc', 'sort-desc');
            if (th.dataset.sort === epTableSort.field) {
                th.classList.add(epTableSort.dir === 'asc' ? 'sort-asc' : 'sort-desc');
            }
        });

        tbody.innerHTML = sorted.map(item => {
            const sym = String(item.symbol || '').trim();
            const exchSuffix = item.exchange === 'BSE' ? '.BO' : '.NS';
            const scoreVal = Number(item.ep_score || 0);
            let scoreColor = 'color: var(--ep-text-secondary);';
            if (scoreVal >= 0.48) scoreColor = 'color: var(--accent-green, #10b981); font-weight:700;';
            else if (scoreVal >= 0.35) scoreColor = 'color: var(--accent-blue, #3b82f6); font-weight:700;';

            let trendBadge = '';
            if (item.prev_ep_score != null) {
                const diff = scoreVal - Number(item.prev_ep_score);
                if (diff > 0.005) trendBadge = `<span style="font-size:0.68rem; color:#10b981; margin-left:3px;">▲+${diff.toFixed(2)}</span>`;
                else if (diff < -0.005) trendBadge = `<span style="font-size:0.68rem; color:#ef4444; margin-left:3px;">▼${diff.toFixed(2)}</span>`;
            }

            const nVal = Number(item.neglect_score || 0).toFixed(2);
            const cVal = Number(item.catalyst_score || 0).toFixed(2);
            const rVal = Number(item.repricing_score || 0).toFixed(2);
            const breakdownTitle = `Neglect: ${nVal} | Catalyst: ${cVal} | Repricing: ${rVal}`;

            const gapVal = Number(item.gap_pct || 0);
            const gapStyle = gapVal >= 0 ? 'color: var(--accent-green);' : 'color: var(--accent-red);';
            const dayChg = item.price_change_pct != null ? Number(item.price_change_pct) : gapVal;
            const dayStyle = dayChg >= 0 ? 'color: var(--accent-green); font-weight:600;' : 'color: var(--accent-red); font-weight:600;';
            const cmpHtml = item.close_price ? `₹${Number(item.close_price).toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '—';

            const rvolVal = Number(item.rel_volume || 0);
            const closeLocVal = Number(item.close_loc || 0);
            const mktcapVal = Number(item.market_cap_cr || 0);
            const turnVal = Number(item.avg_turnover_cr || 0);
            const sectorLabel = item.sector || 'Unclassified';
            const eventRaw = String(item.event_type || 'ABNORMAL_VOLUME').replace(/_/g, ' ');
            const revTxt = (item.revenue_growth && Math.abs(item.revenue_growth) >= 20)
                ? ` · Rev ${item.revenue_growth > 0 ? '+' : ''}${Number(item.revenue_growth).toFixed(0)}%`
                : '';

            const confClass = item.confidence === 'HIGH' ? 'HIGH' : (item.confidence === 'MEDIUM' ? 'MODERATE' : 'LOW');

            return `
                <tr data-ep-symbol="${esc(sym)}">
                    <td data-label="Symbol">
                        <div style="display:flex; align-items:center; justify-content:space-between; gap:0.35rem;">
                            <span class="ticker-box" data-ep-tv="${esc(sym + exchSuffix)}" title="TradingView Chart">${esc(sym)}</span>
                            <button type="button" class="table-action-icon-btn" data-ep-wl-add="${esc(sym)}" title="Add to Global Watchlist">
                                <i data-lucide="plus" style="width:12px;height:12px;"></i>
                            </button>
                        </div>
                    </td>
                    <td data-label="EP Type"><span class="ep-type-pill ${epTypePillClass(item.ep_type)}">${esc(item.ep_type)}</span></td>
                    <td class="num text-center" data-label="Score" title="${esc(breakdownTitle)}">
                        <span style="${scoreColor}">${scoreVal.toFixed(2)}</span>${trendBadge}
                    </td>
                    <td class="ep-sector-cell" data-label="Sector / Event" title="${esc(sectorLabel)} — ${esc(eventRaw + revTxt)}">
                        <div class="ep-sector-main">${esc(sectorLabel)}</div>
                        <div class="ep-catalyst-sub">${esc(eventRaw + revTxt)}</div>
                    </td>
                    <td class="num text-right" data-label="CMP ₹">${cmpHtml}</td>
                    <td class="num text-right" data-label="Gap %" style="${gapStyle}">${gapVal >= 0 ? '+' : ''}${gapVal.toFixed(2)}%</td>
                    <td class="num text-right" data-label="Chg %" style="${dayStyle}">${dayChg >= 0 ? '+' : ''}${dayChg.toFixed(2)}%</td>
                    <td class="num text-right" data-label="RVOL" style="font-weight:700;">${rvolVal.toFixed(2)}x</td>
                    <td class="num text-right" data-label="Close Loc">${closeLocVal.toFixed(2)}</td>
                    <td class="num text-right" data-label="Cap / Turn">
                        <div>₹${mktcapVal.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
                        <div class="ep-catalyst-sub">T ₹${turnVal.toLocaleString('en-IN', { maximumFractionDigits: 1 })}Cr</div>
                    </td>
                    <td data-label="Conf"><span class="conviction-badge ${confClass}">${esc(item.confidence)}</span></td>
                    <td class="text-center" data-label="Actions" style="white-space:nowrap;">
                        <button type="button" class="ep-action-btn" data-ep-detail="${esc(sym)}">Details</button>
                        <button type="button" class="ep-action-btn" data-ep-tv="${esc(sym + exchSuffix)}">Chart</button>
                    </td>
                </tr>`;
        }).join('');

        if (window.initIcons) window.initIcons(tbody);
    }

    function exportEPListingsCSV() {
        if (!epListingsData.length) {
            notify('No EP candidates to export', 'info');
            return;
        }
        const headers = ['Symbol', 'Exchange', 'EP Type', 'EP Score', 'Neglect', 'Catalyst', 'Repricing', 'Sector', 'Event', 'CMP', 'Gap %', 'Chg %', 'RVOL', 'Close Loc', 'Mkt Cap Cr', 'Avg Turnover Cr', 'Confidence'];
        const csv = [headers.join(',')].concat(epListingsData.map(r => [
            r.symbol, r.exchange || 'NSE', `"${r.ep_type || ''}"`, r.ep_score ?? '', r.neglect_score ?? '',
            r.catalyst_score ?? '', r.repricing_score ?? '', `"${(r.sector || '').replace(/"/g, '""')}"`,
            `"${r.event_type || ''}"`, r.close_price ?? '', r.gap_pct ?? '', r.price_change_pct ?? '',
            r.rel_volume ?? '', r.close_loc ?? '', r.market_cap_cr ?? '', r.avg_turnover_cr ?? '', r.confidence ?? ''
        ].join(','))).join('\n');

        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `ep_screener_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        notify(`Exported ${epListingsData.length} EP setups`, 'success');
    }

    /* ═══════════════════════════════════════════════════════════════════
       EP Detail Modal (Non-blocking 4-Stream Hydration + Light/Dark Parity)
       ═══════════════════════════════════════════════════════════════════ */
    function openEPDetailModal(symbol) {
        const modal = document.getElementById('ep-detail-modal');
        if (!modal) return;
        const cleanSym = String(symbol || '').trim().toUpperCase();

        document.getElementById('ep-detail-title-ticker').textContent = cleanSym;
        document.getElementById('ep-detail-type').textContent = 'Loading...';
        document.getElementById('ep-detail-score').textContent = '...';
        document.getElementById('ep-detail-confidence').textContent = '...';
        document.getElementById('ep-detail-mktcap').textContent = '';

        const aiSection = document.getElementById('ep-detail-ai-section');
        if (aiSection) {
            aiSection.classList.add('hidden');
            document.getElementById('ep-detail-ai-thesis').textContent = '';
            document.getElementById('ep-detail-ai-reasoning-content')?.classList.add('hidden');
        }
        const aiFundCard = document.getElementById('ep-detail-ai-fund-card');
        if (aiFundCard) {
            aiFundCard.classList.add('hidden');
            document.getElementById('ep-detail-ai-fund-verdict').textContent = '';
            document.getElementById('ep-detail-ai-fund-summary').textContent = '';
        }

        const chartContainer = document.getElementById('ep-detail-chart');
        if (chartContainer) {
            chartContainer.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--color-text-secondary);font-size:0.8rem;">Loading chart...</div>';
        }
        const fundTbody = document.getElementById('ep-detail-fundamentals-body');
        if (fundTbody) fundTbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:1.5rem;color:var(--color-text-secondary);">Loading financials...</td></tr>';
        const eventsContainer = document.getElementById('ep-detail-events-container');
        if (eventsContainer) eventsContainer.innerHTML = '<div style="text-align:center;padding:1.5rem;color:var(--color-text-secondary);">Loading events...</div>';

        // Quick bridge into global Trade Drawer
        const tradeBtn = document.getElementById('btn-ep-detail-trade-drawer');
        if (tradeBtn) {
            const clonedTrade = tradeBtn.cloneNode(true);
            tradeBtn.parentNode.replaceChild(clonedTrade, tradeBtn);
            clonedTrade.addEventListener('click', () => {
                modal.classList.add('hidden');
                if (typeof window.openTradeDrawer === 'function') {
                    window.openTradeDrawer(cleanSym);
                } else if (typeof window.openTradingView === 'function') {
                    window.openTradingView(`${cleanSym}.NS`);
                }
            });
        }

        modal.classList.remove('hidden');

        function renderFundamentals(fundamentals) {
            if (!fundTbody) return;
            if (!fundamentals || !fundamentals.length) {
                fundTbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:1.5rem;color:var(--color-text-secondary);">No quarterly financial data available.</td></tr>';
                return;
            }
            fundTbody.innerHTML = fundamentals.map(q => {
                const rev = q.revenue != null ? Number(q.revenue).toFixed(1) : '—';
                const revYoY = q.revenue_yoy_pct != null ? `${q.revenue_yoy_pct > 0 ? '+' : ''}${Number(q.revenue_yoy_pct).toFixed(1)}%` : '—';
                const revCol = q.revenue_yoy_pct != null ? (q.revenue_yoy_pct >= 0 ? 'color:#10b981;' : 'color:#ef4444;') : '';
                const revArrow = q.revenue_trend === '▲' ? '#10b981' : (q.revenue_trend === '▼' ? '#ef4444' : '#9ca3af');
                const prof = q.net_profit != null ? Number(q.net_profit).toFixed(1) : '—';
                const profYoY = q.net_profit_yoy_pct != null ? `${q.net_profit_yoy_pct > 0 ? '+' : ''}${Number(q.net_profit_yoy_pct).toFixed(1)}%` : '—';
                const profCol = q.net_profit_yoy_pct != null ? (q.net_profit_yoy_pct >= 0 ? 'color:#10b981;' : 'color:#ef4444;') : '';
                const profArrow = q.profit_trend === '▲' ? '#10b981' : (q.profit_trend === '▼' ? '#ef4444' : '#9ca3af');
                const eps = q.eps != null ? Number(q.eps).toFixed(2) : '—';
                return `
                    <tr style="border-bottom: 1px solid rgba(148,163,184,0.1);">
                        <td style="padding:8px; font-weight:600;">${esc(q.quarter || '—')}</td>
                        <td style="padding:8px; color:var(--color-text-secondary);">${esc(q.result_date || '—')}</td>
                        <td style="padding:8px; text-align:right;">${rev}</td>
                        <td style="padding:8px; text-align:right; font-weight:600; ${revCol}">${revYoY}<span style="color:${revArrow}; margin-left:3px;">${esc(q.revenue_trend || '—')}</span></td>
                        <td style="padding:8px; text-align:right;">${prof}</td>
                        <td style="padding:8px; text-align:right; font-weight:600; ${profCol}">${profYoY}<span style="color:${profArrow}; margin-left:3px;">${esc(q.profit_trend || '—')}</span></td>
                        <td style="padding:8px; text-align:right;">${eps}</td>
                    </tr>`;
            }).join('');
        }

        function renderEvents(corporateEvents) {
            if (!eventsContainer) return;
            if (!corporateEvents || !corporateEvents.length) {
                eventsContainer.innerHTML = '<div style="text-align:center;padding:1.5rem;color:var(--color-text-secondary);">No corporate events recorded in the last 6 months.</div>';
                return;
            }
            eventsContainer.innerHTML = corporateEvents.map(ev => {
                const sentClass = ev.sentiment === 1 ? 'sent-positive' : ev.sentiment === -1 ? 'sent-negative' : 'sent-neutral';
                const sentText = ev.sentiment === 1 ? '🟢 Positive' : ev.sentiment === -1 ? '🔴 Negative' : '🟡 Neutral';
                const score = ev.catalyst_score != null ? Number(ev.catalyst_score).toFixed(2) : '—';
                const nlpSent = ev.nlp_sentiment_score != null ? ` (${ev.nlp_sentiment_score >= 0 ? '+' : ''}${Number(ev.nlp_sentiment_score).toFixed(2)})` : '';
                const categoryBadgeText = ev.nlp_category ? String(ev.nlp_category).toUpperCase() : (ev.event_type || 'EVENT');
                const safeUrl = (ev.raw_url && /^https?:\/\//i.test(ev.raw_url)) ? ev.raw_url : null;
                return `
                    <div style="background:rgba(148,163,184,0.06); border:1px solid rgba(148,163,184,0.14); border-radius:6px; padding:0.75rem; display:flex; flex-direction:column; gap:0.35rem;">
                        <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.74rem;">
                            <span style="font-weight:700; color:var(--color-text-muted);">${esc(ev.event_date)}</span>
                            <div style="display:flex; gap:0.45rem; align-items:center;">
                                <span class="badge" style="font-size:0.68rem; padding:1px 5px;">${esc(categoryBadgeText)}</span>
                                <span class="sentiment-badge ${sentClass}" style="font-size:0.68rem; padding:1px 5px;">${sentText}${esc(nlpSent)}</span>
                                <span style="font-weight:600; color:var(--accent-blue);">Cat: ${score}</span>
                            </div>
                        </div>
                        <div class="ep-event-headline" style="font-size:0.8rem; color:var(--color-text-primary); line-height:1.4;">${esc(ev.headline || '—')}</div>
                        ${ev.summary ? `<div style="font-size:0.74rem; color:var(--color-text-secondary); font-style:italic; padding:0.35rem 0.5rem; border-left:2px solid var(--accent-blue);"><b>Summary:</b> ${esc(ev.summary)}</div>` : ''}
                        ${safeUrl ? `<a href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:0.7rem; color:var(--accent-blue); text-decoration:none; align-self:flex-start;">🔗 View Attachment</a>` : ''}
                    </div>`;
            }).join('');
        }

        function bindModalActions(data) {
            const swapBtn = id => {
                const el = document.getElementById(id);
                if (!el) return null;
                const clone = el.cloneNode(true);
                el.parentNode.replaceChild(clone, el);
                return clone;
            };
            const addWlBtn = swapBtn('btn-ep-detail-add-watchlist');
            const trigWlBtn = swapBtn('btn-ep-detail-trigger-watchlist');
            const rmWlBtn = swapBtn('btn-ep-detail-remove-watchlist');
            const addSbBtn = swapBtn('btn-ep-detail-add-sugar');

            const stopEl = document.getElementById('ep-detail-stop-input');
            const notesEl = document.getElementById('ep-detail-notes-input');
            if (stopEl) stopEl.value = data.watchlist_stop || '';
            if (notesEl) notesEl.value = data.watchlist_notes || '';

            if (data.watchlist_status === 'ACTIVE') {
                if (addWlBtn) addWlBtn.textContent = 'Update Watchlist';
                if (trigWlBtn) trigWlBtn.style.display = 'inline-block';
                if (rmWlBtn) rmWlBtn.style.display = 'inline-block';
            } else {
                if (addWlBtn) addWlBtn.textContent = 'Add to Watchlist';
                if (trigWlBtn) trigWlBtn.style.display = 'none';
                if (rmWlBtn) rmWlBtn.style.display = 'none';
            }
            if (addSbBtn) {
                addSbBtn.textContent = data.is_sugar_baby === 1 ? 'Remove Sugar Baby' : 'Add to Sugar Babies';
            }

            addWlBtn?.addEventListener('click', () => {
                EP_API.post('/api/ep/watchlist', {
                    symbol: cleanSym,
                    stop_price: stopEl?.value || '',
                    notes: notesEl?.value || ''
                }).then(r => {
                    notify(r.message || 'Watchlist updated', 'success');
                    openEPDetailModal(cleanSym);
                    fetchEPWatchlist();
                }).catch(() => notify('Failed to update watchlist', 'error'));
            });
            rmWlBtn?.addEventListener('click', () => {
                EP_API.post('/api/ep/watchlist/remove', { symbol: cleanSym }).then(r => {
                    notify(r.message || 'Removed from watchlist', 'success');
                    openEPDetailModal(cleanSym);
                    fetchEPWatchlist();
                }).catch(() => notify('Failed to remove watchlist', 'error'));
            });
            trigWlBtn?.addEventListener('click', () => {
                EP_API.post('/api/ep/watchlist/trigger', { symbol: cleanSym }).then(r => {
                    notify(r.message || 'Triggered', 'success');
                    openEPDetailModal(cleanSym);
                    fetchEPWatchlist();
                }).catch(() => notify('Failed to trigger watchlist', 'error'));
            });
            addSbBtn?.addEventListener('click', () => {
                const isActive = addSbBtn.textContent.includes('Remove') ? 0 : 1;
                EP_API.post('/api/ep/sugar-babies', {
                    symbol: cleanSym,
                    is_active: isActive,
                    notes: notesEl?.value || ''
                }).then(r => {
                    notify(r.message || 'Sugar Babies updated', 'success');
                    openEPDetailModal(cleanSym);
                    fetchEPSugarBabies();
                }).catch(() => notify('Failed to update Sugar Babies', 'error'));
            });
        }

        let _baseFeatureDate = null;
        EP_API.get(`/api/ep/${encodeURIComponent(cleanSym)}/detail/base`)
            .then(data => {
                _baseFeatureDate = data.feature_date || null;
                document.getElementById('ep-detail-title-ticker').textContent = data.symbol || cleanSym;
                document.getElementById('ep-detail-type').textContent = data.ep_type || '—';
                document.getElementById('ep-detail-score').textContent = data.ep_score != null ? Number(data.ep_score).toFixed(2) : '—';

                const confEl = document.getElementById('ep-detail-confidence');
                if (confEl) {
                    confEl.textContent = data.confidence || 'LOW';
                    confEl.style.color = data.confidence === 'HIGH' ? '#10b981' : (data.confidence === 'MEDIUM' ? '#3b82f6' : '#9ca3af');
                }
                const mktEl = document.getElementById('ep-detail-mktcap');
                if (mktEl) {
                    const nScore = data.neglect_score != null ? `N:${Number(data.neglect_score).toFixed(2)}` : '';
                    const cScore = data.catalyst_score != null ? `C:${Number(data.catalyst_score).toFixed(2)}` : '';
                    const rScore = data.repricing_score != null ? `R:${Number(data.repricing_score).toFixed(2)}` : '';
                    const pillars = [nScore, cScore, rScore].filter(Boolean).join(' · ');
                    const capTxt = data.market_cap_cr ? `Mkt Cap: ₹${Number(data.market_cap_cr).toLocaleString('en-IN', { maximumFractionDigits: 1 })} Cr` : '';
                    mktEl.textContent = [capTxt, pillars].filter(Boolean).join(' | ');
                }

                renderFundamentals(data.fundamentals || []);
                bindModalActions(data);

                const aiFundBtn = document.getElementById('btn-ep-detail-ai-fund');
                if (aiFundBtn) {
                    const clonedFund = aiFundBtn.cloneNode(true);
                    aiFundBtn.parentNode.replaceChild(clonedFund, aiFundBtn);
                    clonedFund.addEventListener('click', () => {
                        const fundsData = data.fundamentals || [];
                        if (!fundsData.length) {
                            notify('No quarterly financials available to analyze', 'warning');
                            return;
                        }
                        clonedFund.disabled = true;
                        clonedFund.innerHTML = '<span>⏳</span> Analyzing...';
                        aiFundCard?.classList.add('hidden');
                        EP_API.post('/api/v1/analyze/fundamentals', { metrics: { quarters: fundsData } })
                            .then(res => {
                                if (aiFundCard) aiFundCard.classList.remove('hidden');
                                const vEl = document.getElementById('ep-detail-ai-fund-verdict');
                                const sEl = document.getElementById('ep-detail-ai-fund-summary');
                                if (vEl) vEl.textContent = res.verdict || 'UNKNOWN';
                                if (sEl) sEl.textContent = res.summary || 'No summary returned.';
                            })
                            .catch(() => notify('Fundamental AI analysis failed', 'error'))
                            .finally(() => {
                                clonedFund.disabled = false;
                                clonedFund.innerHTML = '<span>🤖</span> Analyze Fundamentals';
                            });
                    });
                }
            })
            .catch(() => {
                notify('Failed to load EP details', 'error');
                modal.classList.add('hidden');
            });

        EP_API.get(`/api/ep/${encodeURIComponent(cleanSym)}/detail/history`)
            .then(data => renderEPDetailChart(data.history || []))
            .catch(() => {
                if (chartContainer) chartContainer.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--color-text-secondary);font-size:0.8rem;">Chart unavailable.</div>';
            });

        EP_API.get(`/api/ep/${encodeURIComponent(cleanSym)}/detail/events`)
            .then(data => renderEvents(data.corporate_events || []))
            .catch(() => {
                if (eventsContainer) eventsContainer.innerHTML = '<div style="text-align:center;padding:1.5rem;color:var(--color-text-secondary);">Could not load corporate events.</div>';
            });

        setTimeout(() => {
            const fdParam = _baseFeatureDate ? `?feature_date=${encodeURIComponent(_baseFeatureDate)}` : '';
            EP_API.get(`/api/ep/${encodeURIComponent(cleanSym)}/detail/thesis${fdParam}`)
                .then(data => {
                    if (aiSection && data.ai_thesis) {
                        aiSection.classList.remove('hidden');
                        document.getElementById('ep-detail-ai-thesis').textContent = data.ai_thesis;
                        document.getElementById('ep-detail-ai-reasoning-content').textContent = data.ai_reasoning || 'No reasoning path recorded.';
                        const toggle = document.getElementById('ep-detail-ai-reasoning-toggle');
                        if (toggle) {
                            const cloned = toggle.cloneNode(true);
                            toggle.parentNode.replaceChild(cloned, toggle);
                            cloned.addEventListener('click', () => {
                                document.getElementById('ep-detail-ai-reasoning-content')?.classList.toggle('hidden');
                            });
                        }
                    } else if (aiSection) {
                        aiSection.classList.add('hidden');
                    }
                })
                .catch(() => { /* optional LLM thesis */ });
        }, 100);
    }

    function renderEPDetailChart(history) {
        const container = document.getElementById('ep-detail-chart');
        if (!container) return;
        container.innerHTML = '';

        if (epDetailResizeObserver) {
            epDetailResizeObserver.disconnect();
            epDetailResizeObserver = null;
        }
        epDetailChartInstance = null;

        if (!history || !history.length) {
            container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--color-text-secondary);font-size:0.8rem;">No historical price data available</div>';
            return;
        }

        const isLight = (document.body.getAttribute('data-theme') || 'dark') === 'light';
        try {
            const chart = LightweightCharts.createChart(container, {
                width: container.clientWidth || 720,
                height: 260,
                layout: {
                    background: { type: 'solid', color: 'transparent' },
                    textColor: isLight ? '#475569' : '#94a3b8'
                },
                grid: {
                    vertLines: { color: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.03)' },
                    horzLines: { color: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.03)' }
                },
                timeScale: { borderColor: isLight ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.08)' },
                rightPriceScale: { borderColor: isLight ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.08)' }
            });
            const series = chart.addSeries(LightweightCharts.CandlestickSeries, {
                upColor: '#10b981', downColor: '#ef4444', borderVisible: false, wickUpColor: '#10b981', wickDownColor: '#ef4444'
            });
            const chartData = history
                .map(h => ({ time: h.date, open: parseFloat(h.open), high: parseFloat(h.high), low: parseFloat(h.low), close: parseFloat(h.close) }))
                .sort((a, b) => a.time.localeCompare(b.time));
            series.setData(chartData);
            chart.timeScale().fitContent();

            epDetailResizeObserver = new ResizeObserver(entries => {
                if (entries.length && entries[0].contentRect) {
                    const { width, height } = entries[0].contentRect;
                    if (width > 0 && height > 0) chart.resize(width, height);
                }
            });
            epDetailResizeObserver.observe(container);
            epDetailChartInstance = chart;
        } catch (err) {
            console.error('Error rendering EP detail chart:', err);
            container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--color-text-secondary);font-size:0.8rem;">Chart unavailable</div>';
        }
    }

    /* ═══════════════════════════════════════════════════════════════════
       Active Watchlist
       ═══════════════════════════════════════════════════════════════════ */
    function fetchEPWatchlist() {
        const tbody = document.getElementById('ep-watchlist-body');
        if (tbody && !epWatchlistData.length) {
            tbody.innerHTML = '<tr><td colspan="14" style="text-align:center;padding:2.5rem;color:var(--ep-text-secondary);">Loading watchlist...</td></tr>';
        }
        EP_API.get('/api/ep/watchlist')
            .then(data => {
                epWatchlistData = data.watchlist || [];
                const sa = document.getElementById('ep-watchlist-select-all');
                if (sa) sa.checked = false;
                renderEPWatchlistTable();
                updateWatchlistSelectionCount();
            })
            .catch(() => notify('Failed to load EP watchlist', 'error'));
    }

    function renderEPWatchlistTable() {
        const tbody = document.getElementById('ep-watchlist-body');
        if (!tbody) return;
        const q = (document.getElementById('ep-watchlist-search')?.value || '').trim().toLowerCase();
        let list = epWatchlistData;
        if (q) {
            list = list.filter(item =>
                String(item.symbol || '').toLowerCase().includes(q) ||
                String(item.ep_type || '').toLowerCase().includes(q) ||
                String(item.notes || '').toLowerCase().includes(q)
            );
        }

        if (!list.length) {
            tbody.innerHTML = '<tr><td colspan="14" style="text-align:center;padding:2.5rem;color:var(--ep-text-secondary);">No active watchlist candidates found.</td></tr>';
            return;
        }

        const textFields = ['symbol', 'ep_type', 'status', 'trigger_type', 'notes', 'catalyst_date'];
        const sorted = [...list].sort((a, b) => {
            let va = a[epWatchlistSort.field];
            let vb = b[epWatchlistSort.field];
            if (va == null) va = textFields.includes(epWatchlistSort.field) ? '' : -Infinity;
            if (vb == null) vb = textFields.includes(epWatchlistSort.field) ? '' : -Infinity;
            const cmp = textFields.includes(epWatchlistSort.field) ? String(va).localeCompare(String(vb)) : Number(va) - Number(vb);
            return epWatchlistSort.dir === 'asc' ? cmp : -cmp;
        });

        tbody.innerHTML = sorted.map(item => {
            const sym = String(item.symbol || '').trim();
            const exchSuffix = item.exchange === 'BSE' ? '.BO' : '.NS';
            const cmpHtml = item.current_price != null ? `₹${Number(item.current_price).toFixed(2)}` : '—';
            const gainVal = item.gain_pct;
            const gainHtml = gainVal != null
                ? `<span style="color:${gainVal >= 0 ? 'var(--accent-green)' : 'var(--accent-red)'}; font-weight:600;">${gainVal >= 0 ? '+' : ''}${Number(gainVal).toFixed(2)}%</span>`
                : '—';
            const riskTxt = item.risk_pct != null ? `${Number(item.risk_pct).toFixed(1)}%` : '—';
            const stopHtml = item.stop_price ? `₹${Number(item.stop_price).toFixed(2)} <span class="ep-catalyst-sub">(${riskTxt})</span>` : '—';

            return `
                <tr data-ep-symbol="${esc(sym)}">
                    <td data-label="Select" style="text-align:center;">
                        <input type="checkbox" class="ep-watchlist-row-select" data-symbol="${esc(sym)}" style="cursor:pointer;">
                    </td>
                    <td data-label="Symbol">
                        <span class="ticker-box" data-ep-tv="${esc(sym + exchSuffix)}">${esc(sym)}</span>
                    </td>
                    <td data-label="EP Type"><span class="ep-type-pill ${epTypePillClass(item.ep_type)}">${esc(item.ep_type)}</span></td>
                    <td class="num" data-label="Catalyst">${esc(item.catalyst_date)}</td>
                    <td class="num text-center" data-label="Score" style="font-weight:700; color:var(--accent-blue);">${Number(item.ep_score || 0).toFixed(2)}</td>
                    <td class="num text-right" data-label="Entry">${item.entry_price ? '₹' + Number(item.entry_price).toFixed(2) : '—'}</td>
                    <td class="num text-right" data-label="CMP">${cmpHtml}</td>
                    <td class="num text-right" data-label="Gain %">${gainHtml}</td>
                    <td class="num text-right" data-label="Stop / Risk" style="color:var(--accent-red);">${stopHtml}</td>
                    <td class="num text-center" data-label="Watch Days">${item.days_on_watch || 0} / 20</td>
                    <td data-label="Status"><span class="badge" style="background:rgba(59,130,246,0.16); color:#60a5fa; border:1px solid rgba(59,130,246,0.35);">${esc(item.status)}</span></td>
                    <td data-label="Trigger">${esc(item.trigger_type || 'Watching')}</td>
                    <td data-label="Notes" style="max-width:160px; overflow:hidden; text-overflow:ellipsis;">${esc(item.notes || '—')}</td>
                    <td class="text-center" data-label="Actions">
                        <button type="button" class="ep-action-btn delete-action" data-wl-delete="${esc(sym)}">Delete</button>
                    </td>
                </tr>`;
        }).join('');
    }

    function updateWatchlistSelectionCount() {
        const selected = document.querySelectorAll('.ep-watchlist-row-select:checked').length;
        const total = document.querySelectorAll('.ep-watchlist-row-select').length;
        const countEl = document.getElementById('ep-watchlist-selected-count');
        if (countEl) countEl.textContent = `${selected} of ${total} items (${epWatchlistData.length} total)`;
        const sa = document.getElementById('ep-watchlist-select-all');
        if (sa) sa.checked = (selected === total && total > 0);
    }

    function removeFromEPWatchlist(symbol) {
        EP_API.post('/api/ep/watchlist/remove', { symbol })
            .then(data => {
                notify(data.message || `${symbol} removed`, 'success');
                fetchEPWatchlist();
            })
            .catch(() => notify('Failed to remove symbol from watchlist', 'error'));
    }

    function bulkRemoveWatchlist() {
        const symbols = Array.from(document.querySelectorAll('.ep-watchlist-row-select:checked')).map(cb => cb.dataset.symbol);
        if (!symbols.length) {
            notify('Select at least one row to remove', 'warning');
            return;
        }
        EP_API.post('/api/ep/watchlist/remove', { symbols })
            .then(data => {
                notify(data.message || 'Removed selected items', 'success');
                fetchEPWatchlist();
            })
            .catch(() => notify('Bulk delete failed', 'error'));
    }

    function cleanupStaleWatchlist() {
        EP_API.post('/api/ep/watchlist/cleanup-stale', { max_age_days: 14 })
            .then(data => {
                notify(`Archived ${data.archived_count || 0} stale auto-queued items`, 'success');
                fetchEPWatchlist();
            })
            .catch(() => notify('Cleanup failed', 'error'));
    }

    function exportWatchlistToCSV() {
        const checked = Array.from(document.querySelectorAll('.ep-watchlist-row-select:checked')).map(cb => cb.dataset.symbol);
        const rows = checked.length ? epWatchlistData.filter(i => checked.includes(i.symbol)) : epWatchlistData;
        if (!rows.length) {
            notify('No watchlist items to export', 'info');
            return;
        }
        const headers = ['Symbol', 'EP Type', 'Catalyst Date', 'EP Score', 'Entry Price', 'CMP', 'Gain %', 'Stop Price', 'Risk %', 'Days on Watch', 'Status', 'Trigger', 'Notes'];
        const csv = [headers.join(',')].concat(rows.map(i => [
            i.symbol, i.ep_type, i.catalyst_date, i.ep_score || 0, i.entry_price || '', i.current_price || '',
            i.gain_pct != null ? `${i.gain_pct}%` : '', i.stop_price || '', i.risk_pct != null ? `${i.risk_pct}%` : '',
            i.days_on_watch || 0, i.status, i.trigger_type || '', `"${String(i.notes || '').replace(/"/g, '""')}"`
        ].join(','))).join('\n');

        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
        link.download = `ep_watchlist_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    /* ═══════════════════════════════════════════════════════════════════
       Sugar Babies
       ═══════════════════════════════════════════════════════════════════ */
    function fetchEPSugarBabies() {
        const tbody = document.getElementById('ep-sugar-body');
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">Loading Sugar Babies...</td></tr>';
        EP_API.get('/api/ep/sugar-babies')
            .then(data => {
                epSugarData = data.sugar_babies || [];
                renderEPSugarTable();
            })
            .catch(() => notify('Failed to load Sugar Babies', 'error'));
    }

    function addSugarBabyFromToolbar() {
        const symInput = document.getElementById('ep-sugar-add-symbol');
        const notesInput = document.getElementById('ep-sugar-add-notes');
        const symbol = (symInput?.value || '').trim().toUpperCase();
        if (!symbol) {
            notify('Enter a stock symbol first', 'warning');
            return;
        }
        EP_API.post('/api/ep/sugar-babies', { symbol, is_active: 1, notes: notesInput?.value || '' })
            .then(r => {
                notify(r.message || `${symbol} added`, 'success');
                if (symInput) symInput.value = '';
                if (notesInput) notesInput.value = '';
                fetchEPSugarBabies();
            })
            .catch(() => notify('Failed to add Sugar Baby', 'error'));
    }

    function removeSugarBaby(symbol) {
        EP_API.post('/api/ep/sugar-babies', { symbol, is_active: 0 })
            .then(r => {
                notify(r.message || `${symbol} removed`, 'success');
                fetchEPSugarBabies();
            })
            .catch(() => notify('Failed to remove Sugar Baby', 'error'));
    }

    function renderEPSugarTable() {
        const tbody = document.getElementById('ep-sugar-body');
        if (!tbody) return;
        if (!epSugarData.length) {
            tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:2.5rem;color:var(--ep-text-secondary);">No Sugar Baby listings found. Add repeat micro-cap burst leaders above.</td></tr>';
            return;
        }
        const textFields = ['symbol', 'exchange', 'added_date', 'notes'];
        const sorted = [...epSugarData].sort((a, b) => {
            let va = a[epSugarSort.field];
            let vb = b[epSugarSort.field];
            if (va == null) va = textFields.includes(epSugarSort.field) ? '' : -Infinity;
            if (vb == null) vb = textFields.includes(epSugarSort.field) ? '' : -Infinity;
            const cmp = textFields.includes(epSugarSort.field) ? String(va).localeCompare(String(vb)) : Number(va) - Number(vb);
            return epSugarSort.dir === 'asc' ? cmp : -cmp;
        });

        tbody.innerHTML = sorted.map(item => `
            <tr data-ep-symbol="${esc(item.symbol)}">
                <td data-label="Symbol"><span class="ticker-box" data-ep-tv="${esc(item.symbol)}.NS">${esc(item.symbol)}</span></td>
                <td data-label="Exchange">${esc(item.exchange || 'NSE')}</td>
                <td class="num" data-label="Added">${esc(item.added_date || '—')}</td>
                <td class="num text-right" data-label="Avg Burst %" style="color:var(--accent-green); font-weight:600;">+${item.avg_burst_pct ? Number(item.avg_burst_pct).toFixed(1) : '0.0'}%</td>
                <td class="num text-right" data-label="Avg Days">${item.avg_burst_days ? Number(item.avg_burst_days).toFixed(1) : '0.0'}d</td>
                <td class="num text-center" data-label="Episodes" style="font-weight:700;">${item.episode_count || 0}</td>
                <td data-label="Notes">${esc(item.notes || '—')}</td>
                <td class="text-center" data-label="Actions">
                    <button type="button" class="ep-action-btn delete-action" data-sugar-remove="${esc(item.symbol)}">Remove</button>
                </td>
            </tr>`).join('');
    }

    /* ═══════════════════════════════════════════════════════════════════
       Scan Progress Polling
       ═══════════════════════════════════════════════════════════════════ */
    function triggerEPRefresh() {
        const refreshBtn = document.getElementById('ep-refresh-btn');
        if (!refreshBtn || refreshBtn.disabled) return;
        const btnText = refreshBtn.querySelector('span');
        const btnSvg = refreshBtn.querySelector('svg');
        const progContainer = document.getElementById('ep-progress-container');
        const progBar = document.getElementById('ep-progress-bar');
        const progPct = document.getElementById('ep-progress-pct');
        const progStatus = document.getElementById('ep-progress-status');
        const progBadge = document.getElementById('ep-progress-symbol-badge');
        const progTimer = document.getElementById('ep-progress-timer');

        refreshBtn.disabled = true;
        if (btnText) btnText.textContent = 'Scanning...';
        if (btnSvg) btnSvg.classList.add('spin-loader');
        if (progContainer) progContainer.style.display = 'block';

        const resetBtn = () => {
            refreshBtn.disabled = false;
            if (btnText) btnText.textContent = 'Scan EPs';
            if (btnSvg) btnSvg.classList.remove('spin-loader');
        };

        const startPolling = () => {
            let pollCount = 0;
            const interval = setInterval(() => {
                pollCount++;
                fetch('/api/ep/refresh/status')
                    .then(r => r.json())
                    .then(st => {
                        const pct = st.progress_pct || 0;
                        if (progBar) progBar.style.width = `${pct}%`;
                        if (progPct) progPct.textContent = `${pct}%`;
                        if (progStatus) progStatus.textContent = st.message || 'Scanning EP candidates...';
                        if (progTimer) progTimer.textContent = `${st.elapsed_seconds || 0}s`;
                        if (progBadge) {
                            progBadge.textContent = st.current_symbol || '';
                            progBadge.style.display = st.current_symbol ? 'inline-block' : 'none';
                        }
                        if (!st.running) {
                            clearInterval(interval);
                            if (progBar) progBar.style.width = '100%';
                            if (progPct) progPct.textContent = '100%';
                            if (progStatus) progStatus.textContent = 'Scan completed!';
                            fetchEPListings(false);
                            resetBtn();
                            notify('EP scan finished successfully.', 'success');
                            setTimeout(() => { if (progContainer) progContainer.style.display = 'none'; }, 2500);
                        }
                    })
                    .catch(err => console.error('Error polling EP status:', err));
                if (pollCount >= 120) {
                    clearInterval(interval);
                    resetBtn();
                    if (progContainer) progContainer.style.display = 'none';
                }
            }, 1500);
        };

        fetch('/api/ep/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: '{}' })
            .then(async res => {
                const data = await res.json();
                if (res.status === 200 && data.success) {
                    notify('Background EP scan started.', 'success');
                    startPolling();
                } else if (res.status === 429) {
                    notify('EP scan already in progress. Tracking...', 'info');
                    startPolling();
                } else {
                    notify(`Scan Error: ${data.error || res.status}`, 'error');
                    resetBtn();
                    if (progContainer) progContainer.style.display = 'none';
                }
            })
            .catch(() => {
                notify('Failed to start EP scan', 'error');
                resetBtn();
                if (progContainer) progContainer.style.display = 'none';
            });
    }

    /* ═══════════════════════════════════════════════════════════════════
       Themes & Sector Rotation
       ═══════════════════════════════════════════════════════════════════ */
    function loadEPThemesAndRotation() {
        const themesContainer = document.getElementById('ep-themes-container');
        const rotationBody = document.getElementById('ep-sector-rotation-body');
        if (themesContainer) themesContainer.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">Loading sector themes...</div>';
        if (rotationBody) rotationBody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">Loading sector rotation...</td></tr>';

        EP_API.get('/api/ep/themes?types=all')
            .then(data => {
                const themes = data.themes || [];
                if (!themesContainer) return;
                if (!themes.length) {
                    themesContainer.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">No themes detected for today. Run a scan.</div>';
                    return;
                }
                themesContainer.innerHTML = themes.map(t => {
                    const scoreCol = t.avg_score >= 0.45 ? '#10b981' : '#3b82f6';
                    const syms = (t.symbols || []).map(sym =>
                        `<span class="ep-theme-symbol-chip" data-ep-tv="${esc(sym)}.NS">${esc(sym)}</span>`
                    ).join(' ');
                    return `
                        <div class="ep-theme-card" data-theme-sector="${esc(t.theme)}" style="cursor:pointer;" title="Click to filter Today's EPs by ${esc(t.theme)}">
                            <div style="display:flex; justify-content:space-between; align-items:center;">
                                <span style="font-weight:700; color:var(--ep-text-primary); font-size:0.9rem;">${esc(t.theme)}</span>
                                <span class="badge" style="background:rgba(59,130,246,0.14); color:#60a5fa; border:1px solid rgba(59,130,246,0.28); font-size:0.72rem; padding:2px 7px; font-weight:700;">${t.count} Stock${t.count === 1 ? '' : 's'}</span>
                            </div>
                            <div style="font-size:0.78rem; color:var(--ep-text-secondary); display:flex; gap:1rem; flex-wrap:wrap;">
                                <span>Avg Score: <strong style="color:${scoreCol};">${Number(t.avg_score).toFixed(2)}</strong></span>
                                ${t.top_symbol ? `<span>Leader: <strong style="color:var(--ep-text-primary);">${esc(t.top_symbol)} (${Number(t.max_score || 0).toFixed(2)})</strong></span>` : ''}
                            </div>
                            <div style="display:flex; flex-wrap:wrap; gap:0.35rem; margin-top:0.2rem;">${syms}</div>
                        </div>`;
                }).join('');
            })
            .catch(() => {
                if (themesContainer) themesContainer.innerHTML = '<div style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">Error loading themes.</div>';
            });

        EP_API.get('/api/ep/sector-rotation')
            .then(data => {
                const rotation = data.rotation || [];
                if (!rotationBody) return;
                if (!rotation.length) {
                    rotationBody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">No sector rotation data available.</td></tr>';
                    return;
                }
                rotationBody.innerHTML = rotation.map(r => {
                    const qStyle = r.quadrant === 'Leading' ? { c: '#10b981', bg: 'rgba(16,185,129,0.12)' }
                        : r.quadrant === 'Improving' ? { c: '#3b82f6', bg: 'rgba(59,130,246,0.12)' }
                        : r.quadrant === 'Weakening' ? { c: '#f59e0b', bg: 'rgba(245,158,11,0.12)' }
                        : { c: '#ef4444', bg: 'rgba(239,68,68,0.12)' };
                    const wlBadge = r.active_ep_count > 0
                        ? `<span class="badge" style="background:rgba(16,185,129,0.12); color:#10b981; border:1px solid rgba(16,185,129,0.28); font-size:0.72rem; padding:2px 6px; font-weight:700;">${r.active_ep_count} Active</span>`
                        : '<span style="color:var(--ep-text-muted); font-size:0.74rem;">0</span>';
                    return `
                        <tr>
                            <td data-label="Sector" style="font-weight:600; color:var(--ep-text-primary);">${esc(r.sector)}</td>
                            <td data-label="Quadrant"><span style="color:${qStyle.c}; background:${qStyle.bg}; border:1px solid ${qStyle.c}40; padding:2px 8px; border-radius:4px; font-size:0.72rem; font-weight:600;">${esc(r.quadrant)}</span></td>
                            <td class="num text-right" data-label="JdK RS">${Number(r.jdk_rs).toFixed(2)}</td>
                            <td class="num text-right" data-label="Momentum">${Number(r.jdk_rs_momentum).toFixed(2)}</td>
                            <td class="num text-center" data-label="Score" style="font-weight:700;">${Number(r.score).toFixed(1)}</td>
                            <td class="text-center" data-label="Watchlist">${wlBadge}</td>
                        </tr>`;
                }).join('');
            })
            .catch(() => {
                if (rotationBody) rotationBody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">Error loading sector rotation.</td></tr>';
            });
    }

    /* ═══════════════════════════════════════════════════════════════════
       Backtest Engine + Trades Log
       ═══════════════════════════════════════════════════════════════════ */
    function initEPBacktestDashboard() {
        const endDateEl = document.getElementById('backtest-end-date');
        if (endDateEl && (!endDateEl.value || endDateEl.value === '2025-12-31')) {
            endDateEl.value = new Date().toISOString().slice(0, 10);
        }
        EP_API.get('/api/ep/backtest/prep_status').then(st => {
            if (st.running) showBacktestPrepProgress(st);
        }).catch(() => {});

        const btnRun = document.getElementById('btn-run-ep-backtest');
        if (btnRun) btnRun.onclick = runEPBacktest;
        const btnPrep = document.getElementById('btn-prep-backtest');
        if (btnPrep) btnPrep.onclick = prepBacktestData;
    }

    function prepBacktestData() {
        const btnPrep = document.getElementById('btn-prep-backtest');
        if (btnPrep) btnPrep.disabled = true;
        const startDate = document.getElementById('backtest-start-date')?.value || '2019-01-01';
        const endDate = document.getElementById('backtest-end-date')?.value || new Date().toISOString().slice(0, 10);

        EP_API.post('/api/ep/backtest/prepare', { start_date: startDate, end_date: endDate, symbols: '' })
            .then(data => {
                if (data.error) {
                    notify(`Prep failed: ${data.error}`, 'error');
                    if (btnPrep) btnPrep.disabled = false;
                    return;
                }
                notify('Historical backfill started.', 'success');
                if (backtestPrepInterval) clearInterval(backtestPrepInterval);
                const statusBar = document.getElementById('backtest-prep-status-bar');
                if (statusBar) statusBar.style.display = 'flex';
                backtestPrepInterval = setInterval(() => {
                    EP_API.get('/api/ep/backtest/prep_status').then(st => {
                        showBacktestPrepProgress(st);
                        if (!st.running) {
                            clearInterval(backtestPrepInterval);
                            if (statusBar) statusBar.style.display = 'none';
                            if (btnPrep) btnPrep.disabled = false;
                            notify(st.error ? `Prep error: ${st.error}` : 'Historical backfill completed!', st.error ? 'error' : 'success');
                        }
                    }).catch(() => {});
                }, 2000);
            })
            .catch(() => { if (btnPrep) btnPrep.disabled = false; });
    }

    function showBacktestPrepProgress(status) {
        const statusBar = document.getElementById('backtest-prep-status-bar');
        if (statusBar) statusBar.style.display = 'flex';
        const curEl = document.getElementById('backtest-prep-current');
        if (curEl) curEl.textContent = status.current_symbol || 'Initializing...';
        const txtEl = document.getElementById('backtest-prep-progress');
        if (txtEl) txtEl.textContent = `${status.processed}/${status.total} processed`;
        const barEl = document.getElementById('backtest-prep-progress-bar');
        if (barEl && status.total > 0) barEl.style.width = `${(status.processed / status.total) * 100}%`;
    }

    function runEPBacktest() {
        const btnRun = document.getElementById('btn-run-ep-backtest');
        if (btnRun) {
            btnRun.disabled = true;
            btnRun.textContent = 'Running...';
        }
        const params = {
            ep_type: document.getElementById('backtest-ep-type')?.value || 'all',
            from_date: document.getElementById('backtest-start-date')?.value || '2019-01-01',
            to_date: document.getElementById('backtest-end-date')?.value || new Date().toISOString().slice(0, 10),
            min_ep_score: parseFloat(document.getElementById('backtest-min-score')?.value) || 0.40,
            entry_rule: document.getElementById('backtest-entry-rule')?.value || 'DAY1_OPEN',
            stop_rule: document.getElementById('backtest-stop-rule')?.value || 'DAY1_LOW',
            exit_rule: document.getElementById('backtest-exit-rule')?.value || 'SWING_LOW_TRAIL',
            position_size_pct: parseFloat(document.getElementById('backtest-pos-size')?.value) || 5.0,
            capital: 1000000.0
        };

        EP_API.post('/api/ep/backtest', params)
            .then(data => {
                if (btnRun) { btnRun.disabled = false; btnRun.textContent = 'Run Backtest'; }
                const dash = document.getElementById('backtest-dashboard');
                if (dash) dash.style.display = 'grid';

                const s = data.summary || {};
                document.getElementById('backtest-stat-trades').textContent = s.total_trades || 0;
                const wrEl = document.getElementById('backtest-stat-winrate');
                wrEl.textContent = `${(s.win_rate || 0).toFixed(1)}%`;
                wrEl.style.color = (s.win_rate || 0) >= 50 ? '#10b981' : '#ef4444';
                document.getElementById('backtest-stat-pf').textContent = (s.profit_factor || 0).toFixed(2);
                document.getElementById('backtest-stat-expectancy').textContent = `${(s.expectancy || 0).toFixed(2)}R`;
                document.getElementById('backtest-stat-avg-win').textContent = `+${(s.avg_win || 0).toFixed(1)}%`;
                document.getElementById('backtest-stat-avg-loss').textContent = `${(s.avg_loss || 0).toFixed(1)}%`;
                document.getElementById('backtest-stat-drawdown').textContent = `${(s.max_drawdown || 0).toFixed(1)}%`;

                renderEquityChart(data.equity_curve || []);
                renderBacktestTrades(data.trades || []);
                notify(`Backtest completed! ${s.total_trades || 0} trades simulated.`, 'success');
            })
            .catch(() => {
                if (btnRun) { btnRun.disabled = false; btnRun.textContent = 'Run Backtest'; }
                notify('Backtest request failed', 'error');
            });
    }

    function renderEquityChart(equityCurve) {
        const ctx = document.getElementById('backtest-equity-chart');
        if (!ctx) return;
        if (epBacktestChart) { epBacktestChart.destroy(); epBacktestChart = null; }
        if (!equityCurve.length) return;

        const isLight = (document.body.getAttribute('data-theme') || 'dark') === 'light';
        const chartCtx = ctx.getContext('2d');
        const gradient = chartCtx.createLinearGradient(0, 0, 0, 220);
        gradient.addColorStop(0, 'rgba(59, 130, 246, 0.35)');
        gradient.addColorStop(1, 'rgba(59, 130, 246, 0.0)');

        epBacktestChart = new Chart(chartCtx, {
            type: 'line',
            data: {
                labels: equityCurve.map(d => d.date),
                datasets: [{
                    label: 'Portfolio Equity (₹)',
                    data: equityCurve.map(d => d.equity),
                    borderColor: '#3b82f6',
                    borderWidth: 2,
                    backgroundColor: gradient,
                    fill: true,
                    tension: 0.2,
                    pointRadius: 0,
                    pointHoverRadius: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: {
                        grid: { color: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.04)' },
                        ticks: { color: isLight ? '#475569' : '#94a3b8', maxTicksLimit: 8, font: { size: 10 } }
                    },
                    y: {
                        grid: { color: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.05)' },
                        ticks: {
                            color: isLight ? '#475569' : '#94a3b8',
                            font: { size: 10 },
                            callback: v => `₹${(v / 100000).toFixed(1)}L`
                        }
                    }
                }
            }
        });
    }

    function renderBacktestTrades(trades) {
        const tbody = document.getElementById('ep-backtest-trades-body');
        if (!tbody) return;
        if (!trades || !trades.length) {
            tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:2rem;color:var(--ep-text-secondary);">No simulated trades matched these settings.</td></tr>';
            return;
        }
        tbody.innerHTML = trades.slice(0, 100).map(t => {
            const pnl = Number(t.pnl_pct || 0);
            const rMult = Number(t.r_achieved || 0);
            const col = pnl >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
            return `
                <tr data-ep-symbol="${esc(t.symbol)}">
                    <td data-label="Symbol"><span class="ticker-box">${esc(t.symbol)}</span></td>
                    <td data-label="EP Type"><span class="ep-type-pill ${epTypePillClass(t.ep_type)}">${esc(t.ep_type)}</span></td>
                    <td class="num" data-label="EP Date">${esc(t.ep_date)}</td>
                    <td class="num text-right" data-label="Entry">${t.entry_date} @ ₹${Number(t.entry_price || 0).toFixed(2)}</td>
                    <td class="num text-right" data-label="Stop">₹${Number(t.stop_price || 0).toFixed(2)}</td>
                    <td class="num text-right" data-label="Exit">${t.exit_date} @ ₹${Number(t.exit_price || 0).toFixed(2)}</td>
                    <td data-label="Reason">${esc(t.exit_reason)}</td>
                    <td class="num text-right" data-label="R-Mult" style="color:${col}; font-weight:700;">${rMult >= 0 ? '+' : ''}${rMult.toFixed(2)}R</td>
                    <td class="num text-right" data-label="PnL %" style="color:${col}; font-weight:700;">${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}%</td>
                    <td class="num text-center" data-label="Hold">${t.holding_days || 0}d</td>
                </tr>`;
        }).join('');
    }

    // Export public handlers cleanly
    window.renderEPWorkspace = renderEPWorkspace;
    window.openEPDetailModal = openEPDetailModal;
    window.toggleEpDropdown = toggleEpDropdown;
    window.selectEpOption = selectEpOption;
    window.removeFromEPWatchlist = removeFromEPWatchlist;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindEPListeners);
    } else {
        bindEPListeners();
    }
})();
