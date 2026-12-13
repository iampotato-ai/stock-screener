/**
 * Multiyear Breakout Scanner — Frontend Controller
 *
 * Modular controller for Active Breakouts (ATH + 5Y Resistance),
 * Approaching ATH (<= 5%) Coil Watch, KPI filter strip, Sector/Vol filters,
 * CSV Export, and Weekly Chart Setup Inspector Modal.
 */

(function () {
    'use strict';

    function esc(text) {
        const s = String(text ?? '');
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(s);
        return s
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function notify(msg, type = 'info') {
        if (typeof window.showToast === 'function') window.showToast(msg, type);
    }

    class MultiyearBreakout {
        constructor() {
            this.data = [];
            this.approaching = [];
            this.activeSubTab = 'breakouts'; // 'breakouts' | 'approaching'
            this.mode = 'all';               // 'all' | 'ath' | '5y_high'
            this.preset = 'all';             // 'all' | 'secular' | 'vol' | 'rs' | 'approaching'
            this.search = '';
            this.sectorFilter = 'all';
            this.volOnly = false;
            this.sortColumn = 'years_below_ath';
            this.sortDirection = 'desc';
            this.appSortColumn = 'pct_above_ath';
            this.appSortDirection = 'desc';
            this.totalScanned = 0;
            this.prefilteredCount = 0;
            this.isLoading = false;
            this.lastFetchTime = 0;
            this.ttlMs = 5 * 60 * 1000;
            this.eventsBound = false;
            this.detailChart = null;
            this.detailResizeObserver = null;
        }

        init() {
            this.bindEvents();
            const activeTab = document.querySelector('.workspace-tab.active');
            if (activeTab && activeTab.dataset.view === 'multiyear-breakout') {
                this.fetchData();
            }
        }

        bindEvents() {
            if (this.eventsBound) return;
            this.eventsBound = true;

            document.addEventListener('click', (e) => {
                const btn = e.target.closest('.workspace-tab[data-view="multiyear-breakout"]');
                if (!btn) return;
                if (!this.data.length || (Date.now() - this.lastFetchTime > this.ttlMs)) {
                    this.fetchData();
                }
            });

            document.getElementById('btn-run-myb')?.addEventListener('click', () => this.refreshData());
            document.getElementById('btn-myb-export-csv')?.addEventListener('click', () => this.exportCSV());

            document.getElementById('myb-min-base')?.addEventListener('change', () => this.fetchData());
            document.getElementById('myb-window-days')?.addEventListener('change', () => this.fetchData());

            // Sub-tabs
            document.querySelectorAll('#view-multiyear-breakout .myb-sub-tab').forEach(btn => {
                btn.addEventListener('click', () => this.switchSubTab(btn.dataset.sub || 'breakouts'));
            });

            // KPI Preset Strip
            document.getElementById('myb-kpi-strip')?.addEventListener('click', e => {
                const card = e.target.closest('.myb-kpi-card');
                if (!card) return;
                const p = card.dataset.preset || 'all';
                if (p === 'approaching') {
                    this.switchSubTab('approaching');
                    return;
                }
                this.preset = p;
                if (this.activeSubTab !== 'breakouts') this.switchSubTab('breakouts');
                this.syncKPIState();
                this.render();
            });

            // Mode chips (All / ATH Only / 5Y Res BO)
            document.getElementById('myb-mode-chips')?.addEventListener('click', e => {
                const btn = e.target.closest('.myb-chip-btn[data-mode]');
                if (!btn) return;
                this.mode = btn.dataset.mode || 'all';
                document.querySelectorAll('#myb-mode-chips .myb-chip-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.fetchData();
            });

            // Instant filters
            document.getElementById('myb-search')?.addEventListener('input', e => {
                this.search = (e.target.value || '').trim().toLowerCase();
                this.renderCurrentTab();
            });

            document.getElementById('myb-sector-filter')?.addEventListener('change', e => {
                this.sectorFilter = e.target.value || 'all';
                this.renderCurrentTab();
            });

            document.getElementById('myb-vol-only')?.addEventListener('click', e => {
                this.volOnly = !this.volOnly;
                e.currentTarget.classList.toggle('active', this.volOnly);
                this.renderCurrentTab();
            });

            // Approaching sorting
            document.querySelectorAll('#myb-approaching-table thead th[data-app-sort]').forEach(th => {
                th.addEventListener('click', () => {
                    const col = th.dataset.appSort;
                    if (this.appSortColumn === col) {
                        this.appSortDirection = this.appSortDirection === 'asc' ? 'desc' : 'asc';
                    } else {
                        this.appSortColumn = col;
                        this.appSortDirection = ['symbol', 'sector', 'prior_ath_date'].includes(col) ? 'asc' : 'desc';
                    }
                    this.renderApproachingTable();
                });
            });

            // Table row delegation
            document.getElementById('myb-tbody')?.addEventListener('click', e => this.handleTableClick(e));
            document.getElementById('myb-approaching-tbody')?.addEventListener('click', e => this.handleTableClick(e));

            // Modal close
            document.getElementById('myb-detail-modal')?.addEventListener('click', e => {
                if (e.target.id === 'myb-detail-modal' || e.target.closest('[data-modal-close]')) {
                    this.closeDetailModal();
                }
            });
        }

        handleTableClick(e) {
            const tvBtn = e.target.closest('[data-myb-tv]');
            if (tvBtn) {
                e.stopPropagation();
                if (typeof window.openTradingView === 'function') {
                    window.openTradingView(tvBtn.dataset.mybTv);
                }
                return;
            }
            const wlBtn = e.target.closest('[data-myb-wl]');
            if (wlBtn) {
                e.stopPropagation();
                if (typeof window.addToWatchlist === 'function') {
                    window.addToWatchlist(wlBtn.dataset.mybWl, e);
                }
                return;
            }
            const detBtn = e.target.closest('[data-myb-detail]');
            if (detBtn) {
                e.stopPropagation();
                this.openDetailModal(detBtn.dataset.mybDetail);
                return;
            }
            const row = e.target.closest('tr[data-myb-symbol]');
            if (row) {
                this.openDetailModal(row.dataset.mybSymbol);
            }
        }

        switchSubTab(sub) {
            this.activeSubTab = sub === 'approaching' ? 'approaching' : 'breakouts';
            document.querySelectorAll('#view-multiyear-breakout .myb-sub-tab').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.sub === this.activeSubTab);
            });
            const pBreak = document.getElementById('myb-panel-breakouts');
            const pApp = document.getElementById('myb-panel-approaching');
            if (pBreak) {
                pBreak.classList.toggle('hidden', this.activeSubTab !== 'breakouts');
                pBreak.style.display = this.activeSubTab === 'breakouts' ? 'block' : 'none';
            }
            if (pApp) {
                pApp.classList.toggle('hidden', this.activeSubTab !== 'approaching');
                pApp.style.display = this.activeSubTab === 'approaching' ? 'block' : 'none';
            }

            if (this.activeSubTab === 'approaching') this.preset = 'approaching';
            else if (this.preset === 'approaching') this.preset = 'all';
            this.syncKPIState();
            this.renderCurrentTab();
        }

        syncKPIState() {
            document.querySelectorAll('#myb-kpi-strip .myb-kpi-card').forEach(c => {
                c.classList.toggle('active', c.dataset.preset === this.preset);
            });
        }

        getParams() {
            const minBaseSelect = document.getElementById('myb-min-base');
            const windowDaysSelect = document.getElementById('myb-window-days');
            return {
                min_base_years: minBaseSelect ? parseInt(minBaseSelect.value, 10) : 3,
                breakout_window_days: windowDaysSelect ? parseInt(windowDaysSelect.value, 10) : 10,
                mode: this.mode || 'all',
            };
        }

        async fetchData(force = false) {
            if (this.isLoading) return;
            this.setLoading(true);

            const { min_base_years, breakout_window_days, mode } = this.getParams();
            const qs = new URLSearchParams({
                min_base_years: String(min_base_years),
                breakout_window_days: String(breakout_window_days),
                mode,
                enhanced: 'true'
            });
            if (force) qs.append('force', 'true');

            try {
                const response = await fetch(`/api/v1/multiyear-breakout?${qs}`);
                if (!response.ok) throw new Error(`HTTP error ${response.status}`);
                const result = await response.json();
                this.applyResponse(result);
            } catch (err) {
                console.error('Failed to fetch Multiyear Breakout data:', err);
                this.renderError(err.message);
            } finally {
                this.setLoading(false);
            }
        }

        async refreshData() {
            if (this.isLoading) return;
            this.setLoading(true);

            const { min_base_years, breakout_window_days, mode } = this.getParams();
            try {
                const response = await fetch('/api/v1/multiyear-breakout/refresh', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ min_base_years, breakout_window_days, mode, enhanced: true }),
                });
                if (!response.ok) throw new Error(`HTTP error ${response.status}`);
                const result = await response.json();
                this.applyResponse(result);
                notify(`Scanned ${this.totalScanned || 0} stocks: ${this.data.length} breakouts, ${this.approaching.length} approaching ATH.`, 'success');
            } catch (err) {
                console.error('Failed to refresh Multiyear Breakout scan:', err);
                this.renderError(err.message);
            } finally {
                this.setLoading(false);
            }
        }

        applyResponse(result) {
            this.data = result.data || [];
            this.approaching = result.approaching || [];
            this.totalScanned = result.total_scanned || 0;
            this.prefilteredCount = result.prefiltered_count || this.totalScanned;
            this.lastFetchTime = Date.now();
            this.updateLastRun(result.refreshed);
            this.updateUniversePill();
            this.populateSectorDropdown();
            this.updateKPIs();
            this.updateBadge(this.data.length);
            this.renderCurrentTab();
        }

        setLoading(loading) {
            this.isLoading = loading;
            const spinner = document.getElementById('myb-scan-spinner');
            const runBtn = document.getElementById('btn-run-myb');
            if (spinner) spinner.classList.toggle('hidden', !loading);
            if (runBtn) runBtn.disabled = loading;

            if (loading && !this.data.length) {
                const tbody = document.getElementById('myb-tbody');
                if (tbody) {
                    tbody.innerHTML = `
                        <tr>
                            <td colspan="10" style="padding: 2.5rem; text-align: center; color: var(--myb-text-muted);">
                                Prefiltering NSE universe &amp; evaluating multi-year price history...
                            </td>
                        </tr>`;
                }
            }
        }

        updateLastRun(refreshed) {
            const el = document.getElementById('myb-last-run-timestamp');
            if (!el) return;
            if (!refreshed) {
                el.textContent = '(Last Run: Never)';
                return;
            }
            try {
                const dt = new Date(refreshed);
                el.textContent = `(Last Run: ${dt.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })} ${dt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })})`;
            } catch {
                el.textContent = `(Last Run: ${String(refreshed).slice(0, 16)})`;
            }
        }

        updateUniversePill() {
            const pill = document.getElementById('myb-universe-pill');
            if (!pill) return;
            if (this.totalScanned) {
                pill.textContent = `${this.totalScanned.toLocaleString('en-IN')} NSE stocks (${this.prefilteredCount} near high)`;
            } else {
                pill.textContent = 'NSE >= ₹1,000 Cr';
            }
        }

        updateBadge(count) {
            const badge = document.getElementById('myb-count-badge');
            if (!badge) return;
            if (count > 0) {
                badge.textContent = count;
                badge.style.display = 'inline-block';
            } else {
                badge.style.display = 'none';
            }
        }

        populateSectorDropdown() {
            const sel = document.getElementById('myb-sector-filter');
            if (!sel) return;
            const prev = this.sectorFilter;
            const sectors = Array.from(new Set(
                [...this.data, ...this.approaching]
                    .map(r => r.sector)
                    .filter(s => s && s !== 'General' && s !== 'N/A')
            )).sort();
            sel.innerHTML = `<option value="all">All Sectors</option>` +
                sectors.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
            sel.value = sectors.includes(prev) ? prev : 'all';
            this.sectorFilter = sel.value;
        }

        updateKPIs() {
            const setTxt = (id, v) => {
                const el = document.getElementById(id);
                if (el) el.textContent = String(v);
            };
            const secular = this.data.filter(r => Number(r.years_below_ath || 0) >= 5).length;
            const volConf = this.data.filter(r => Boolean(r.volume_confirmed)).length;
            const rsLead = this.data.filter(r => Number(r.rs_vs_nifty || 0) > 0).length;

            setTxt('myb-kpi-total', this.data.length);
            setTxt('myb-kpi-secular', secular);
            setTxt('myb-kpi-vol', volConf);
            setTxt('myb-kpi-rs', rsLead);
            setTxt('myb-kpi-approaching', this.approaching.length);
            setTxt('myb-tab-breakouts-count', this.data.length);
            setTxt('myb-tab-approaching-count', this.approaching.length);
        }

        sortBy(column) {
            if (this.sortColumn === column) {
                this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
            } else {
                this.sortColumn = column;
                this.sortDirection = ['symbol', 'sector', 'prior_ath_date', 'breakout_date'].includes(column) ? 'asc' : 'desc';
            }
            this.render();
        }

        _filterCommon(list, isActive) {
            return list.filter(row => {
                if (isActive) {
                    if (this.preset === 'secular' && Number(row.years_below_ath || 0) < 5) return false;
                    if (this.preset === 'vol' && !row.volume_confirmed) return false;
                    if (this.preset === 'rs' && Number(row.rs_vs_nifty || 0) <= 0) return false;
                }
                if (this.volOnly && !row.volume_confirmed) return false;
                if (this.sectorFilter !== 'all' && (row.sector || 'General') !== this.sectorFilter) return false;
                if (this.search) {
                    const sym = String(row.symbol || '').toLowerCase();
                    const sec = String(row.sector || '').toLowerCase();
                    if (!sym.includes(this.search) && !sec.includes(this.search)) return false;
                }
                return true;
            });
        }

        _sortList(list, col, dirStr) {
            const dir = dirStr === 'asc' ? 1 : -1;
            return [...list].sort((a, b) => {
                const va = a[col];
                const vb = b[col];
                if (va === null || va === undefined) return 1;
                if (vb === null || vb === undefined) return -1;
                if (typeof va === 'string') return va.localeCompare(vb) * dir;
                return (va - vb) * dir;
            });
        }

        getSortedData() {
            const filtered = this._filterCommon(this.data, true);
            return this._sortList(filtered, this.sortColumn, this.sortDirection);
        }

        renderCurrentTab() {
            if (this.activeSubTab === 'approaching') this.renderApproachingTable();
            else this.render();
        }

        render() {
            const tbody = document.getElementById('myb-tbody');
            const countEl = document.getElementById('myb-results-count');
            if (!tbody) return;

            const sorted = this.getSortedData();
            if (countEl) {
                countEl.textContent = sorted.length === this.data.length
                    ? `${sorted.length} Multiyear Breakout setup${sorted.length === 1 ? '' : 's'} (≥${this.getParams().min_base_years}y base)`
                    : `Showing ${sorted.length} of ${this.data.length} breakouts`;
            }

            if (!sorted.length) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="10" style="padding: 2.2rem; text-align: center; color: var(--myb-text-muted); font-style: italic;">
                            No active breakouts matched ≥${this.getParams().min_base_years}y filters — check Approaching ATH tab or adjust Base Length / Mode.
                        </td>
                    </tr>`;
                return;
            }

            tbody.innerHTML = sorted.map(row => this._renderRowHtml(row, false)).join('');
        }

        renderApproachingTable() {
            const tbody = document.getElementById('myb-approaching-tbody');
            const countEl = document.getElementById('myb-results-count');
            if (!tbody) return;

            const filtered = this._filterCommon(this.approaching, false);
            const sorted = this._sortList(filtered, this.appSortColumn, this.appSortDirection);

            if (countEl) {
                countEl.textContent = `${sorted.length} stock${sorted.length === 1 ? '' : 's'} coiling within 5% below multi-year All-Time High`;
            }

            if (!sorted.length) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="10" style="padding: 2.2rem; text-align: center; color: var(--myb-text-muted); font-style: italic;">
                            No bases currently within 5% of multi-year ATH under these filters.
                        </td>
                    </tr>`;
                return;
            }

            tbody.innerHTML = sorted.map(row => this._renderRowHtml(row, true)).join('');
        }

        _renderRowHtml(row, isApproaching) {
            const symbol = row.symbol || '--';
            const sector = row.sector && row.sector !== 'N/A' ? row.sector : 'NSE Equity';
            const currentPrice = row.current_price != null ? `₹${Number(row.current_price).toLocaleString('en-IN')}` : '--';
            const priorAth = row.prior_ath_price != null ? `₹${Number(row.prior_ath_price).toLocaleString('en-IN')}` : '--';
            const priorAthDate = row.prior_ath_date || '--';
            const breakoutDate = row.breakout_date || '--';
            const years = row.years_below_ath != null ? row.years_below_ath : '--';
            const pctAbove = row.pct_above_ath != null ? `${row.pct_above_ath > 0 ? '+' : ''}${Number(row.pct_above_ath).toFixed(2)}%` : '--';
            const pctColor = (row.pct_above_ath || 0) >= 0 ? '#10b981' : '#f59e0b';

            const bType = row.breakout_type || (isApproaching ? 'Approaching ATH' : 'ATH Breakout');
            const typeCls = bType === 'ATH Breakout' ? 'ath' : (bType === 'Approaching ATH' ? 'near' : 'res');
            const statusNote = row.breakout_status || (isApproaching ? 'Near Trigger' : '');

            const volRatio = row.vol_ratio != null ? `${Number(row.vol_ratio).toFixed(2)}x` : '--';
            const volBadge = row.volume_confirmed
                ? `<span class="myb-vol-badge confirmed">✓ ${volRatio}</span>`
                : `<span class="myb-vol-badge unconfirmed">${volRatio}</span>`;

            const yearsNum = parseFloat(years) || 0;
            const baseBadgeClass = yearsNum >= 10 ? 'myb-base-extreme' : (yearsNum >= 5 ? 'myb-base-high' : 'myb-base-normal');
            const baseRange = row.consolidation_range_pct != null ? `${Number(row.consolidation_range_pct).toFixed(1)}%` : '--';
            const baseLowTxt = row.base_low != null ? `Low ₹${Math.round(row.base_low).toLocaleString('en-IN')}` : '';

            const rsText = row.rs_vs_nifty != null
                ? `${row.rs_vs_nifty > 0 ? '+' : ''}${(row.rs_vs_nifty * 100).toFixed(1)}%`
                : '--';
            const rsColor = (row.rs_vs_nifty || 0) > 0 ? '#10b981' : ((row.rs_vs_nifty || 0) < 0 ? '#ef4444' : 'var(--myb-text-secondary)');

            const stopTxt = row.stop_loss != null
                ? `Stop ₹${Math.round(row.stop_loss).toLocaleString('en-IN')} (-${Number(row.stop_risk_pct || 0).toFixed(1)}%)`
                : '--';
            const mcapTxt = row.market_cap_cr != null ? `MCap ₹${Math.round(row.market_cap_cr).toLocaleString('en-IN')}Cr` : '';

            return `
                <tr data-myb-symbol="${esc(symbol)}">
                    <td data-label="Symbol">
                        <div class="myb-sym-cell">
                            <div class="myb-sym-main">
                                <span class="ticker-box" data-myb-tv="${esc(symbol)}" title="Open Chart on TradingView">${esc(symbol)}</span>
                                <span class="myb-sector-sub" title="${esc(sector)}">${esc(sector)}</span>
                            </div>
                            <button type="button" class="table-action-icon-btn" data-myb-wl="${esc(symbol)}" title="Add to Watchlist">+</button>
                        </div>
                    </td>
                    <td data-label="Type / Date">
                        <span class="myb-type-pill ${typeCls}">${esc(bType)}</span>
                        <div class="myb-sub-val">${esc(isApproaching ? statusNote : breakoutDate)}</div>
                    </td>
                    <td class="text-right" data-label="Base Yrs">
                        <span class="myb-base-badge ${baseBadgeClass}">${esc(years)} yrs</span>
                        <div class="myb-sub-val">${esc(priorAthDate)}</div>
                    </td>
                    <td class="text-right" data-label="Price / Dist">
                        <div><strong>${esc(currentPrice)}</strong></div>
                        <div class="myb-sub-val" style="color:${pctColor}; font-weight:700;">${esc(pctAbove)}</div>
                    </td>
                    <td class="text-right" data-label="Prior ATH">
                        <div>${esc(priorAth)}</div>
                        <div class="myb-sub-val">${esc(statusNote)}</div>
                    </td>
                    <td class="text-center" data-label="Vol Confirm">${volBadge}</td>
                    <td class="text-right" data-label="Base Depth">
                        <div>-${esc(baseRange)}</div>
                        <div class="myb-sub-val">${esc(baseLowTxt)}</div>
                    </td>
                    <td class="text-right" data-label="RS Nifty" style="color:${rsColor}; font-weight:700;">${esc(rsText)}</td>
                    <td class="text-right" data-label="Risk & Cap">
                        <div>${esc(stopTxt)}</div>
                        <div class="myb-sub-val">${esc(mcapTxt)}</div>
                    </td>
                    <td class="text-right" data-label="Actions">
                        <div class="myb-actions-wrap">
                            <button type="button" class="myb-action-btn" data-myb-detail="${esc(symbol)}">Details</button>
                            <button type="button" class="myb-action-btn" data-myb-tv="${esc(symbol)}">Chart</button>
                        </div>
                    </td>
                </tr>`;
        }

        exportCSV() {
            const list = this.activeSubTab === 'approaching'
                ? this._sortList(this._filterCommon(this.approaching, false), this.appSortColumn, this.appSortDirection)
                : this.getSortedData();
            if (!list.length) {
                notify('No rows to export.', 'warning');
                return;
            }
            const headers = ['Symbol', 'Sector', 'Type', 'Status', 'CurrentPrice', 'PriorATH', 'PriorATHDate', 'BreakoutDate', 'BaseYears', 'DistFromATHPct', 'VolRatio', 'VolumeConfirmed', 'BaseRangePct', 'StopLoss', 'RiskPct', 'RSvsNiftyPct', 'MarketCapCr'];
            const lines = [
                headers.join(','),
                ...list.map(r => [
                    r.symbol, `"${String(r.sector || '').replace(/"/g, '""')}"`, r.breakout_type || '', r.breakout_status || '',
                    r.current_price ?? '', r.prior_ath_price ?? '', r.prior_ath_date ?? '', r.breakout_date ?? '',
                    r.years_below_ath ?? '', r.pct_above_ath ?? '', r.vol_ratio ?? '', r.volume_confirmed ?? '',
                    r.consolidation_range_pct ?? '', r.stop_loss ?? '', r.stop_risk_pct ?? '',
                    r.rs_vs_nifty != null ? (r.rs_vs_nifty * 100).toFixed(2) : '', r.market_cap_cr ?? ''
                ].join(','))
            ];
            const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `multiyear_breakouts_${this.activeSubTab}_${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        }

        /* ═══════════════════════════════════════════════════════════════
           Setup Inspector Modal (Weekly Chart + ATH Line + Risk Helper)
           ═══════════════════════════════════════════════════════════════ */
        openDetailModal(symbol) {
            const modal = document.getElementById('myb-detail-modal');
            if (!modal) {
                if (typeof window.openDrawer === 'function') window.openDrawer(symbol);
                return;
            }
            modal.classList.remove('hidden');

            const titleEl = document.getElementById('myb-detail-title-ticker');
            if (titleEl) titleEl.textContent = symbol;
            const phasesEl = document.getElementById('myb-detail-phases');
            if (phasesEl) phasesEl.innerHTML = '<div style="grid-column:1/-1;color:var(--myb-text-secondary);font-size:0.8rem;">Loading multi-year base audit &amp; chart...</div>';

            const { min_base_years, breakout_window_days } = this.getParams();
            fetch(`/api/v1/multiyear-breakout/detail?symbol=${encodeURIComponent(symbol)}&min_base_years=${min_base_years}&breakout_window_days=${breakout_window_days}`)
                .then(r => r.json())
                .then(json => {
                    const d = json.data;
                    if (!d) throw new Error(json.error || 'Detailed history unavailable.');

                    const badge = document.getElementById('myb-detail-type');
                    if (badge) {
                        const bType = d.breakout_type || 'Breakout';
                        badge.textContent = bType;
                        badge.className = `myb-type-pill ${bType === 'ATH Breakout' ? 'ath' : (bType === 'Approaching ATH' ? 'near' : 'res')}`;
                    }
                    const setTxt = (id, v) => {
                        const el = document.getElementById(id);
                        if (el) el.textContent = v;
                    };
                    setTxt('myb-detail-years', `${d.years_below_ath || '--'} yrs`);
                    setTxt('myb-detail-sector', d.sector || 'NSE Equity');
                    setTxt('myb-detail-mcap', d.market_cap_cr ? `Mkt Cap: ₹${Number(d.market_cap_cr).toLocaleString('en-IN')} Cr` : 'Mkt Cap: --');

                    const closePx = Number(d.current_price || 0);
                    const stopPx = Number(d.stop_loss || (closePx * 0.94));
                    const riskPerSh = Math.max(0.05, closePx - stopPx);
                    const t2r = closePx + (riskPerSh * 2);
                    const qty10k = Math.max(1, Math.floor(10000 / riskPerSh));

                    setTxt('myb-detail-entry', `₹${closePx.toFixed(2)}`);
                    setTxt('myb-detail-stop', `₹${stopPx.toFixed(2)} (-${Number(d.stop_risk_pct || 0).toFixed(1)}%)`);
                    setTxt('myb-detail-target2r', `₹${t2r.toFixed(2)}`);
                    setTxt('myb-detail-size10k', `${qty10k} shs`);

                    if (phasesEl && Array.isArray(d.phases)) {
                        phasesEl.innerHTML = d.phases.map(p => `
                            <div class="myb-phase-card ${p.passed ? 'pass' : 'fail'}">
                                <div class="myb-phase-head">
                                    <span>${esc(p.phase)}</span>
                                    <span style="color:${p.passed ? '#10b981' : '#f59e0b'};">${p.passed ? 'PASS' : 'WATCH'}</span>
                                </div>
                                <div class="myb-phase-detail">${esc(p.detail)}</div>
                            </div>`).join('');
                    }

                    this.renderDetailChart(d.weekly_history || [], d.prior_ath_price);

                    const wlBtn = document.getElementById('btn-myb-detail-wl');
                    if (wlBtn) {
                        wlBtn.onclick = ev => {
                            if (typeof window.addToWatchlist === 'function') window.addToWatchlist(symbol, ev);
                        };
                    }
                    const tdBtn = document.getElementById('btn-myb-detail-drawer');
                    if (tdBtn) {
                        tdBtn.onclick = () => {
                            this.closeDetailModal();
                            if (typeof window.openDrawer === 'function') window.openDrawer(symbol);
                        };
                    }
                    const tvBtn = document.getElementById('btn-myb-detail-tv');
                    if (tvBtn) {
                        tvBtn.onclick = () => {
                            if (typeof window.openTradingView === 'function') window.openTradingView(symbol);
                        };
                    }
                })
                .catch(err => {
                    if (phasesEl) phasesEl.innerHTML = `<div style="grid-column:1/-1;color:#ef4444;font-size:0.8rem;">${esc(err.message)}</div>`;
                });
        }

        closeDetailModal() {
            const modal = document.getElementById('myb-detail-modal');
            if (modal) modal.classList.add('hidden');
            if (this.detailResizeObserver) {
                this.detailResizeObserver.disconnect();
                this.detailResizeObserver = null;
            }
            this.detailChart = null;
        }

        renderDetailChart(history, priorAth) {
            const container = document.getElementById('myb-detail-chart');
            if (!container) return;
            container.innerHTML = '';

            if (!history || !history.length || typeof window.LightweightCharts === 'undefined') {
                container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--myb-text-secondary);font-size:0.8rem;">Chart unavailable</div>';
                return;
            }

            const isLight = (document.body.getAttribute('data-theme') || 'dark') === 'light';
            try {
                const chart = LightweightCharts.createChart(container, {
                    width: container.clientWidth || 720,
                    height: 280,
                    layout: {
                        background: { type: 'solid', color: 'transparent' },
                        textColor: isLight ? '#475569' : '#94a3b8'
                    },
                    grid: {
                        vertLines: { color: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.04)' },
                        horzLines: { color: isLight ? 'rgba(15,23,42,0.06)' : 'rgba(255,255,255,0.04)' }
                    },
                    timeScale: { borderColor: isLight ? 'rgba(15,23,42,0.14)' : 'rgba(255,255,255,0.08)' },
                    rightPriceScale: { borderColor: isLight ? 'rgba(15,23,42,0.14)' : 'rgba(255,255,255,0.08)' }
                });

                const candles = chart.addSeries(LightweightCharts.CandlestickSeries, {
                    upColor: '#10b981', downColor: '#ef4444', borderVisible: false, wickUpColor: '#10b981', wickDownColor: '#ef4444'
                });
                const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
                candles.setData(sorted.map(h => ({
                    time: h.date, open: h.open, high: h.high, low: h.low, close: h.close
                })));

                if (priorAth) {
                    candles.createPriceLine({
                        price: Number(priorAth),
                        color: '#f59e0b',
                        lineWidth: 2,
                        lineStyle: 2,
                        axisLabelVisible: true,
                        title: 'Prior ATH'
                    });
                }

                chart.timeScale().fitContent();
                this.detailResizeObserver = new ResizeObserver(entries => {
                    if (entries.length && entries[0].contentRect) {
                        const { width, height } = entries[0].contentRect;
                        if (width > 0 && height > 0) chart.resize(width, height);
                    }
                });
                this.detailResizeObserver.observe(container);
                this.detailChart = chart;
            } catch (err) {
                console.error('Error rendering Multiyear chart:', err);
                container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--myb-text-secondary);font-size:0.8rem;">Chart unavailable</div>';
            }
        }

        renderError(msg) {
            const tbody = document.getElementById('myb-tbody');
            if (tbody) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="10" style="padding: 2rem; text-align: center; color: #ef4444;">
                            ⚠️ Error loading Multiyear Breakout data: ${esc(msg)}
                        </td>
                    </tr>`;
            }
        }
    }

    window.multiyearBreakout = new MultiyearBreakout();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => window.multiyearBreakout.init());
    } else {
        window.multiyearBreakout.init();
    }
})();
