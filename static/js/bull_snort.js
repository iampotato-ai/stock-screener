// ============================================================================
// MomentumScan — Bull Snort Screener Workspace Module (#view-bull-snort)
// Stage 1B->2 accumulation & breakout radar, Coiling Watch, EOD Delta Sync,
// Setup Inspector Modal (Candlestick + 200-DMA overlay), KPI filter strip, and CSV.
// ============================================================================

(function () {
    'use strict';

    let bullSnortScanTriggered = false;
    let bsListenersBound = false;
    let bsActiveSubTab = 'active'; // 'active' | 'coils'
    let bsLookbackDays = 5;
    let bsAllowReclaim = true;
    let bsActivePreset = 'all'; // 'all' | 'reclaim' | 'surge' | 'high' | 'coils'
    let bsSearchQuery = '';
    let bsMinTurnover = 0;

    let bsCoilsData = [];
    let bsMetaInfo = {};
    let bsSortCoils = { field: 'coil_score', asc: false };
    let bsDetailChart = null;
    let bsDetailResizeObserver = null;

    window.bullSnortData = window.bullSnortData || [];
    window.bullSnortSortField = window.bullSnortSortField || 'final_score';
    window.bullSnortSortAsc = Boolean(window.bullSnortSortAsc);

    function esc(text) {
        if (typeof window.escapeHtml === 'function') return window.escapeHtml(text);
        return String(text ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function notify(msg, type = 'info') {
        if (typeof window.showToast === 'function') window.showToast(msg, type);
    }

    /* ═══════════════════════════════════════════════════════════════════
       Initialization & Event Bindings
       ═══════════════════════════════════════════════════════════════════ */
    function bindBullSnortListeners() {
        if (bsListenersBound) return;
        bsListenersBound = true;

        document.getElementById('btn-run-bull-snort')?.addEventListener('click', () => runBullSnortScreen(false));
        document.getElementById('btn-bs-sync-eod')?.addEventListener('click', syncBullSnortUniverse);
        document.getElementById('btn-bs-export-csv')?.addEventListener('click', exportBullSnortCSV);

        // Sub-tabs
        document.querySelectorAll('#view-bull-snort .bs-sub-tab').forEach(btn => {
            btn.addEventListener('click', () => switchBullSnortSubTab(btn.dataset.sub || 'active'));
        });

        // KPI Preset Cards
        document.getElementById('bs-kpi-strip')?.addEventListener('click', e => {
            const card = e.target.closest('.bs-kpi-card');
            if (!card) return;
            const preset = card.dataset.preset || 'all';
            if (preset === 'coils') {
                switchBullSnortSubTab('coils');
                return;
            }
            bsActivePreset = preset;
            if (bsActiveSubTab !== 'active') switchBullSnortSubTab('active');
            syncKpiActiveState();
            renderBullSnortTable();
        });

        // Lookback Window Chips (1D / 5D / 10D)
        document.getElementById('bs-lookback-chips')?.addEventListener('click', e => {
            const btn = e.target.closest('.bs-chip-btn[data-lookback]');
            if (!btn) return;
            bsLookbackDays = parseInt(btn.dataset.lookback, 10) || 5;
            document.querySelectorAll('#bs-lookback-chips .bs-chip-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            runBullSnortScreen(false);
        });

        // Stage Mode Chips (All / Reclaim+Surge vs Below-DMA Strict)
        document.getElementById('bs-mode-chips')?.addEventListener('click', e => {
            const btn = e.target.closest('.bs-chip-btn[data-mode]');
            if (!btn) return;
            const mode = btn.dataset.mode || 'stage2';
            bsAllowReclaim = mode !== 'strict_coil';
            document.querySelectorAll('#bs-mode-chips .bs-chip-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            runBullSnortScreen(false);
        });

        // Client search & Min Turnover
        document.getElementById('bs-search')?.addEventListener('input', e => {
            bsSearchQuery = (e.target.value || '').trim().toLowerCase();
            renderCurrentBullSnortTab();
        });

        document.getElementById('bs-min-turnover')?.addEventListener('change', e => {
            bsMinTurnover = parseFloat(e.target.value) || 0;
            renderCurrentBullSnortTab();
        });

        // Coils header sorting
        document.querySelectorAll('#bs-coils-table thead th[data-coil-sort]').forEach(th => {
            th.addEventListener('click', () => {
                const f = th.dataset.coilSort;
                if (bsSortCoils.field === f) {
                    bsSortCoils.asc = !bsSortCoils.asc;
                } else {
                    bsSortCoils.field = f;
                    bsSortCoils.asc = f === 'symbol';
                }
                renderCoilsTable();
            });
        });

        // Table action delegation (Active + Coils)
        document.getElementById('bull-snort-tbody')?.addEventListener('click', handleBullSnortTableClick);
        document.getElementById('bs-coils-tbody')?.addEventListener('click', handleBullSnortTableClick);

        // Inspector Modal close & buttons
        document.getElementById('bull-snort-detail-modal')?.addEventListener('click', e => {
            if (e.target.id === 'bull-snort-detail-modal' || e.target.closest('[data-modal-close]')) {
                closeBullSnortModal();
            }
        });
    }

    function handleBullSnortTableClick(e) {
        const tvBtn = e.target.closest('[data-bs-tv]');
        if (tvBtn) {
            e.stopPropagation();
            if (typeof window.openTradingView === 'function') {
                window.openTradingView(`${tvBtn.dataset.bsTv}.NS`);
            }
            return;
        }
        const wlBtn = e.target.closest('[data-bs-wl]');
        if (wlBtn) {
            e.stopPropagation();
            if (typeof window.addToWatchlist === 'function') {
                window.addToWatchlist(wlBtn.dataset.bsWl, e);
            }
            return;
        }
        const detBtn = e.target.closest('[data-bs-detail]');
        if (detBtn) {
            e.stopPropagation();
            openBullSnortDetailModal(detBtn.dataset.bsDetail);
            return;
        }
        const row = e.target.closest('tr[data-bs-symbol]');
        if (row) {
            openBullSnortDetailModal(row.dataset.bsSymbol);
        }
    }

    function switchBullSnortSubTab(sub) {
        bsActiveSubTab = sub === 'coils' ? 'coils' : 'active';
        document.querySelectorAll('#view-bull-snort .bs-sub-tab').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.sub === bsActiveSubTab);
        });
        const pActive = document.getElementById('bs-panel-active');
        const pCoils = document.getElementById('bs-panel-coils');
        if (pActive) pActive.style.display = bsActiveSubTab === 'active' ? 'block' : 'none';
        if (pCoils) pCoils.style.display = bsActiveSubTab === 'coils' ? 'block' : 'none';
        if (bsActiveSubTab === 'coils') bsActivePreset = 'coils';
        else if (bsActivePreset === 'coils') bsActivePreset = 'all';
        syncKpiActiveState();
        renderCurrentBullSnortTab();
    }

    function syncKpiActiveState() {
        document.querySelectorAll('#bs-kpi-strip .bs-kpi-card').forEach(c => {
            c.classList.toggle('active', c.dataset.preset === bsActivePreset);
        });
    }

    /* ═══════════════════════════════════════════════════════════════════
       Screening & EOD Sync APIs
       ═══════════════════════════════════════════════════════════════════ */
    async function runBullSnortScreen(isAuto = false) {
        const btnRun = document.getElementById('btn-run-bull-snort');
        if (!btnRun) return;

        const spinner = document.getElementById('bs-scan-spinner');
        const btnText = btnRun.querySelector('.btn-text');
        const tbody = document.getElementById('bull-snort-tbody');

        if (spinner) spinner.classList.remove('hidden');
        if (btnText) btnText.textContent = 'Screening...';
        btnRun.disabled = true;

        if (tbody) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="11" style="padding: 2.5rem; text-align: center; color: var(--bs-text-muted);">
                        Scanning NSE universe for Bull Snort &amp; 200-DMA Coil setups...
                    </td>
                </tr>`;
        }

        try {
            const params = new URLSearchParams({
                vol_avg_period: document.getElementById('bs-vol-period')?.value || '20',
                vol_surge_min: document.getElementById('bs-vol-surge')?.value || '3.0',
                min_gap_history: document.getElementById('bs-min-gap')?.value || '10.0',
                max_current_gap: document.getElementById('bs-max-gap')?.value || '5.0',
                close_position_min: document.getElementById('bs-close-pos')?.value || '0.65',
                enhanced: 'true',
                lookback_days: String(bsLookbackDays),
                allow_reclaim: String(bsAllowReclaim),
                max_dma_slope: bsAllowReclaim ? '0.15' : '0.0',
                include_coils: 'true'
            });
            if (!isAuto) params.append('force', 'true');

            const res = await fetch(`/api/bull_snort/screen?${params}`);
            if (!res.ok) throw new Error(`API returned status ${res.status}`);
            const json = await res.json();

            applyBullSnortResponse(json);
        } catch (err) {
            console.error(err);
            if (tbody) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="11" style="padding: 2rem; text-align: center; color: #ef4444; font-weight: 500;">
                            ⚠️ Error running Bull Snort screen: ${esc(err.message)}
                        </td>
                    </tr>`;
            }
        } finally {
            if (spinner) spinner.classList.add('hidden');
            if (btnText) btnText.textContent = 'Run Screen';
            btnRun.disabled = false;
        }
    }

    async function syncBullSnortUniverse() {
        const btnSync = document.getElementById('btn-bs-sync-eod');
        if (!btnSync) return;
        const origHtml = btnSync.innerHTML;
        btnSync.disabled = true;
        btnSync.textContent = 'Syncing EOD...';
        notify('Syncing NSE market caps & EOD bars...', 'info');

        try {
            const res = await fetch('/api/bull_snort/sync-universe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}'
            });
            const json = await res.json();
            if (!res.ok || json.error) {
                throw new Error(json.error || `HTTP ${res.status}`);
            }
            applyBullSnortResponse(json);
            const sync = json.sync || {};
            notify(
                `EOD Sync complete: ${sync.synced_symbols || 0} stocks updated (${sync.rows_upserted || 0} bars) in ${sync.elapsed_sec || 0}s.`,
                'success'
            );
        } catch (err) {
            console.error(err);
            notify(`Sync failed: ${err.message}`, 'error');
        } finally {
            btnSync.disabled = false;
            btnSync.innerHTML = origHtml;
        }
    }

    function applyBullSnortResponse(json) {
        window.bullSnortData = json.data || [];
        bsCoilsData = json.coils || [];
        bsMetaInfo = json.meta || {};

        updateHeaderTimestampsAndFreshness(json.refreshed, bsMetaInfo);
        updateKPIStripCounts();
        sortBullSnortData();
        updateBullSnortSortUI();
        renderCurrentBullSnortTab();
    }

    function updateHeaderTimestampsAndFreshness(refreshed, meta) {
        const tsEl = document.getElementById('bs-last-run-timestamp');
        if (tsEl) {
            let dateStr = '';
            let timeStr = '';
            const refDate = refreshed ? new Date(refreshed) : new Date();
            const d = isNaN(refDate.getTime()) ? new Date() : refDate;
            dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            tsEl.textContent = `(Last Run: ${dateStr} ${timeStr})`;
        }

        const pill = document.getElementById('bs-freshness-badge');
        if (pill) {
            const fresh = meta.fresh_count ?? window.bullSnortData.length;
            const total = meta.universe_count ?? fresh;
            const latestBar = meta.latest_bar_date || '--';
            const stale = meta.stale_count || 0;
            if (meta.needs_sync || stale > 50) {
                pill.className = 'bs-freshness-pill stale';
                pill.textContent = `Bars: ${latestBar} · ${stale} stale (Sync EOD recommended)`;
            } else {
                pill.className = 'bs-freshness-pill';
                pill.textContent = `Bars: ${latestBar} · ${fresh}/${total} active`;
            }
        }
    }

    function updateKPIStripCounts() {
        const all = window.bullSnortData || [];
        const reclaims = all.filter(r => (r.setup_stage || '').includes('Reclaim') || (r.dist_from_dma_pct ?? -1) >= 0).length;
        const surges = all.length - reclaims;
        const highConv = all.filter(r => Number(r.final_score || 0) >= 70).length;
        const coilsCount = (bsCoilsData || []).length;

        const setTxt = (id, v) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(v);
        };
        setTxt('bs-kpi-total', all.length);
        setTxt('bs-kpi-reclaim', reclaims);
        setTxt('bs-kpi-surge', surges);
        setTxt('bs-kpi-high', highConv);
        setTxt('bs-kpi-coils', coilsCount);
        setTxt('bs-active-tab-count', all.length);
        setTxt('bs-coil-tab-count', coilsCount);
    }

    /* ═══════════════════════════════════════════════════════════════════
       Sorting, Filtering & Rendering
       ═══════════════════════════════════════════════════════════════════ */
    window.sortBullSnort = function (field) {
        if (window.bullSnortSortField === field) {
            window.bullSnortSortAsc = !window.bullSnortSortAsc;
        } else {
            window.bullSnortSortField = field;
            window.bullSnortSortAsc = (field === 'symbol' || field === 'days_ago');
        }
        sortBullSnortData();
        updateBullSnortSortUI();
        renderBullSnortTable();
    };

    function sortBullSnortData() {
        if (!window.bullSnortData || window.bullSnortData.length === 0) return;
        const field = window.bullSnortSortField;
        const asc = window.bullSnortSortAsc;
        window.bullSnortData.sort((a, b) => {
            const valA = a[field];
            const valB = b[field];
            if (valA === undefined || valA === null) return 1;
            if (valB === undefined || valB === null) return -1;
            if (typeof valA === 'string') return asc ? valA.localeCompare(valB) : valB.localeCompare(valA);
            return asc ? valA - valB : valB - valA;
        });
    }

    function updateBullSnortSortUI() {
        document.querySelectorAll('#bull-snort-table thead th[data-sort]').forEach(th => {
            th.classList.remove('sort-asc', 'sort-desc');
            if (th.getAttribute('data-sort') === window.bullSnortSortField) {
                th.classList.add(window.bullSnortSortAsc ? 'sort-asc' : 'sort-desc');
            }
        });
    }

    function getFilteredActiveRows() {
        return (window.bullSnortData || []).filter(row => {
            if (bsActivePreset === 'reclaim' && !((row.setup_stage || '').includes('Reclaim') || (row.dist_from_dma_pct ?? -1) >= 0)) return false;
            if (bsActivePreset === 'surge' && ((row.setup_stage || '').includes('Reclaim') || (row.dist_from_dma_pct ?? -1) >= 0)) return false;
            if (bsActivePreset === 'high' && Number(row.final_score || 0) < 70) return false;
            if (bsMinTurnover > 0 && Number(row.turnover_cr || 0) < bsMinTurnover) return false;
            if (bsSearchQuery) {
                const sym = String(row.symbol || '').toLowerCase();
                const sec = String(row.sector || '').toLowerCase();
                if (!sym.includes(bsSearchQuery) && !sec.includes(bsSearchQuery)) return false;
            }
            return true;
        });
    }

    function getFilteredCoilRows() {
        const list = (bsCoilsData || []).filter(row => {
            if (bsMinTurnover > 0 && Number(row.turnover_cr || 0) < bsMinTurnover) return false;
            if (bsSearchQuery) {
                const sym = String(row.symbol || '').toLowerCase();
                const sec = String(row.sector || '').toLowerCase();
                if (!sym.includes(bsSearchQuery) && !sec.includes(bsSearchQuery)) return false;
            }
            return true;
        });
        list.sort((a, b) => {
            const valA = a[bsSortCoils.field];
            const valB = b[bsSortCoils.field];
            if (valA === undefined || valA === null) return 1;
            if (valB === undefined || valB === null) return -1;
            if (typeof valA === 'string') return bsSortCoils.asc ? valA.localeCompare(valB) : valB.localeCompare(valA);
            return bsSortCoils.asc ? valA - valB : valB - valA;
        });
        return list;
    }

    function renderCurrentBullSnortTab() {
        if (bsActiveSubTab === 'coils') renderCoilsTable();
        else renderBullSnortTable();
    }

    function renderBullSnortTable() {
        const tbody = document.getElementById('bull-snort-tbody');
        const countLabel = document.getElementById('bs-results-count');
        if (!tbody) return;

        const rows = getFilteredActiveRows();
        if (countLabel) {
            const total = (window.bullSnortData || []).length;
            countLabel.textContent = rows.length === total
                ? `${total} Bull Snort setup${total === 1 ? '' : 's'} (${bsLookbackDays}D window)`
                : `Showing ${rows.length} of ${total} Bull Snort setups`;
        }

        if (rows.length === 0) {
            const msg = bsMetaInfo.needs_sync
                ? 'No Bull Snort setups matched yet because EOD bars are behind — click "Sync EOD Bars" to refresh the universe.'
                : 'No stocks qualified for Bull Snort under the current filters.';
            tbody.innerHTML = `
                <tr>
                    <td colspan="11" style="padding: 2.2rem; text-align: center; color: var(--bs-text-muted); font-style: italic;">
                        ${esc(msg)}
                    </td>
                </tr>`;
            return;
        }

        tbody.innerHTML = rows.map(row => {
            const score = Number(row.final_score || 0);
            const scoreCls = score >= 75 ? 'high' : score >= 55 ? 'mid' : 'low';
            const dist = row.dist_from_dma_pct !== undefined
                ? Number(row.dist_from_dma_pct)
                : (row.current_gap_pct !== undefined ? -Number(row.current_gap_pct) : 0);
            const isAbove = dist >= 0;
            const stageTxt = row.setup_stage || (isAbove ? 'DMA Reclaim' : 'Below-DMA Surge');
            const stageCls = isAbove ? 'reclaim' : 'surge';
            const dAgo = Number(row.days_ago || 0);
            const dateBadge = dAgo === 0 ? 'Latest' : `${dAgo}d ago`;
            const pct = Number(row.pct_change || 0);
            const pctColor = pct >= 0 ? '#10b981' : '#ef4444';
            const accum = Number(row.accumulation_score || 0);
            const accumColor = accum >= 70 ? '#10b981' : accum >= 40 ? '#f59e0b' : 'var(--bs-text-secondary)';
            const upS = row.up_vol_surges ?? row.n_vol_surges ?? 0;
            const dnS = row.dist_vol_surges ?? 0;
            const turnTxt = row.turnover_cr !== undefined ? `T ₹${Number(row.turnover_cr).toFixed(1)}Cr` : '';
            const stopTxt = row.stop_loss !== undefined ? `Stop ₹${Number(row.stop_loss).toFixed(0)} (-${Number(row.stop_risk_pct || 0).toFixed(1)}%)` : '—';

            return `
                <tr data-bs-symbol="${esc(row.symbol)}">
                    <td data-label="Symbol">
                        <div class="bs-sym-cell">
                            <div class="bs-sym-main">
                                <span class="ticker-box" data-bs-tv="${esc(row.symbol)}" title="Open Chart on TradingView">${esc(row.symbol)}</span>
                                <span class="bs-sector-sub" title="${esc(row.sector || '')}">${esc(row.sector || 'NSE Equity')}</span>
                            </div>
                            <button type="button" class="table-action-icon-btn" data-bs-wl="${esc(row.symbol)}" title="Add to Watchlist">+</button>
                        </div>
                    </td>
                    <td data-label="Stage / Date">
                        <span class="bs-stage-pill ${stageCls}">${esc(stageTxt)}</span>
                        <div class="bs-sub-val">${esc(row.date || '--')} · ${esc(dateBadge)}</div>
                    </td>
                    <td class="text-right" data-label="Score">
                        <span class="bs-score-pill ${scoreCls}">${score.toFixed(1)}</span>
                    </td>
                    <td class="text-right" data-label="Close & Chg%">
                        <div><strong>₹${Number(row.close || 0).toFixed(2)}</strong></div>
                        <div class="bs-sub-val" style="color:${pctColor}; font-weight:700;">${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%</div>
                    </td>
                    <td class="text-right" data-label="Vol / Pos">
                        <div><strong>${Number(row.vol_ratio || 0).toFixed(2)}x</strong></div>
                        <div class="bs-sub-val">${(Number(row.close_position || 0) * 100).toFixed(0)}% Top</div>
                    </td>
                    <td class="text-right" data-label="200 DMA">
                        <div>₹${Number(row.dma200 || 0).toFixed(2)}</div>
                        <div class="bs-sub-val">${esc(row.dma_trend || 'Declining')}</div>
                    </td>
                    <td class="text-right" data-label="vs 200-DMA">
                        <span class="bs-dma-dist ${isAbove ? 'above' : 'below'}">${dist >= 0 ? '+' : ''}${dist.toFixed(2)}%</span>
                        <div class="bs-sub-val">${isAbove ? 'Above DMA' : 'Below DMA'}</div>
                    </td>
                    <td class="text-right" data-label="6M Depth">
                        -${Number(row.max_gap_6mo_pct || 0).toFixed(1)}%
                    </td>
                    <td class="text-right" data-label="Accum (6M)">
                        <div style="color:${accumColor}; font-weight:700;">${accum.toFixed(1)}</div>
                        <div class="bs-sub-val">${row.n_vol_pivots ?? 0}P · ${upS}U/${dnS}D</div>
                    </td>
                    <td class="text-right" data-label="Risk & Liq">
                        <div>${esc(stopTxt)}</div>
                        <div class="bs-sub-val">${esc(turnTxt)}</div>
                    </td>
                    <td class="text-right" data-label="Actions">
                        <div class="bs-actions-wrap">
                            <button type="button" class="bs-action-btn" data-bs-detail="${esc(row.symbol)}">Details</button>
                            <button type="button" class="bs-action-btn" data-bs-tv="${esc(row.symbol)}">Chart</button>
                        </div>
                    </td>
                </tr>`;
        }).join('');
    }

    function renderCoilsTable() {
        const tbody = document.getElementById('bs-coils-tbody');
        const countLabel = document.getElementById('bs-results-count');
        if (!tbody) return;

        const rows = getFilteredCoilRows();
        if (countLabel) {
            countLabel.textContent = `${rows.length} base coiling near 200 DMA (awaiting >= ${document.getElementById('bs-vol-surge')?.value || '3.0'}x trigger)`;
        }

        if (rows.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="10" style="padding: 2.2rem; text-align: center; color: var(--bs-text-muted); font-style: italic;">
                        No coiling bases matched under the current filters.
                    </td>
                </tr>`;
            return;
        }

        tbody.innerHTML = rows.map(row => {
            const cScore = Number(row.coil_score || row.final_score || 0);
            const dist = Number(row.dist_from_dma_pct ?? 0);
            const isAbove = dist >= 0;
            const pct = Number(row.pct_change || 0);
            const pctCol = pct >= 0 ? '#10b981' : '#ef4444';
            return `
                <tr data-bs-symbol="${esc(row.symbol)}">
                    <td data-label="Symbol">
                        <div class="bs-sym-cell">
                            <div class="bs-sym-main">
                                <span class="ticker-box" data-bs-tv="${esc(row.symbol)}">${esc(row.symbol)}</span>
                                <span class="bs-sector-sub">${esc(row.sector || 'NSE Equity')}</span>
                            </div>
                            <button type="button" class="table-action-icon-btn" data-bs-wl="${esc(row.symbol)}" title="Add to Watchlist">+</button>
                        </div>
                    </td>
                    <td class="text-right" data-label="Coil Score">
                        <span class="bs-stage-pill coil">${cScore.toFixed(1)}</span>
                    </td>
                    <td class="text-right" data-label="Close & Chg%">
                        <div><strong>₹${Number(row.close || 0).toFixed(2)}</strong></div>
                        <div class="bs-sub-val" style="color:${pctCol};">${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%</div>
                    </td>
                    <td class="text-right" data-label="Vol Ratio">${Number(row.vol_ratio || 0).toFixed(2)}x</td>
                    <td class="text-right" data-label="5D Range">${Number(row.range_5d_pct || 0).toFixed(1)}%</td>
                    <td class="text-right" data-label="200 DMA">
                        <div>₹${Number(row.dma200 || 0).toFixed(2)}</div>
                        <div class="bs-sub-val">${esc(row.dma_trend || 'Declining')}</div>
                    </td>
                    <td class="text-right" data-label="vs 200-DMA">
                        <span class="bs-dma-dist ${isAbove ? 'above' : 'below'}">${dist >= 0 ? '+' : ''}${dist.toFixed(2)}%</span>
                    </td>
                    <td class="text-right" data-label="Accum (6M)">
                        <div>${Number(row.accumulation_score || 0).toFixed(1)}</div>
                        <div class="bs-sub-val">${row.up_vol_surges ?? 0}U / ${row.dist_vol_surges ?? 0}D</div>
                    </td>
                    <td class="text-right" data-label="Stop Risk & Liq">
                        <div>Stop ₹${Number(row.stop_loss || 0).toFixed(0)} (-${Number(row.stop_risk_pct || 0).toFixed(1)}%)</div>
                        <div class="bs-sub-val">T ₹${Number(row.turnover_cr || 0).toFixed(1)}Cr</div>
                    </td>
                    <td class="text-right" data-label="Actions">
                        <div class="bs-actions-wrap">
                            <button type="button" class="bs-action-btn" data-bs-detail="${esc(row.symbol)}">Details</button>
                            <button type="button" class="bs-action-btn" data-bs-tv="${esc(row.symbol)}">Chart</button>
                        </div>
                    </td>
                </tr>`;
        }).join('');
    }

    function exportBullSnortCSV() {
        const list = bsActiveSubTab === 'coils' ? getFilteredCoilRows() : getFilteredActiveRows();
        if (!list.length) {
            notify('No rows to export.', 'warning');
            return;
        }
        const headers = ['Symbol', 'Sector', 'Stage', 'Date', 'Score', 'Close', 'ChangePct', 'VolRatio', 'ClosePos', 'DMA200', 'DistFromDMAPct', 'MaxDepth6MoPct', 'AccumScore', 'UpSurges', 'DistSurges', 'StopLoss', 'RiskPct', 'TurnoverCr'];
        const csvLines = [
            headers.join(','),
            ...list.map(r => [
                r.symbol, `"${String(r.sector || '').replace(/"/g, '""')}"`, r.setup_stage || '', r.date || '',
                r.final_score ?? '', r.close ?? '', r.pct_change ?? '', r.vol_ratio ?? '',
                r.close_position ?? '', r.dma200 ?? '', r.dist_from_dma_pct ?? '', r.max_gap_6mo_pct ?? '',
                r.accumulation_score ?? '', r.up_vol_surges ?? '', r.dist_vol_surges ?? '',
                r.stop_loss ?? '', r.stop_risk_pct ?? '', r.turnover_cr ?? ''
            ].join(','))
        ];
        const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `bull_snort_${bsActiveSubTab}_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    /* ═══════════════════════════════════════════════════════════════════
       Setup Inspector Modal (Candlestick + 200-DMA Overlay + Risk Sizing)
       ═══════════════════════════════════════════════════════════════════ */
    function openBullSnortDetailModal(symbol) {
        const modal = document.getElementById('bull-snort-detail-modal');
        if (!modal) {
            if (typeof window.openDrawer === 'function') window.openDrawer(symbol);
            return;
        }
        modal.classList.remove('hidden');

        const titleEl = document.getElementById('bs-detail-title-ticker');
        if (titleEl) titleEl.textContent = symbol;
        const phasesEl = document.getElementById('bs-detail-phases');
        if (phasesEl) phasesEl.innerHTML = '<div style="grid-column:1/-1;color:var(--bs-text-secondary);font-size:0.8rem;">Loading Bull Snort 4-phase breakdown...</div>';

        fetch(`/api/bull_snort/single?symbol=${encodeURIComponent(symbol)}&detail=true&lookback_days=${bsLookbackDays}`)
            .then(r => r.json())
            .then(json => {
                const d = json.data;
                if (!d) throw new Error('Insufficient local chart history for detailed audit.');

                const stageBadge = document.getElementById('bs-detail-stage');
                if (stageBadge) {
                    const isRec = (d.setup_stage || '').includes('Reclaim');
                    stageBadge.textContent = d.setup_stage || 'Bull Snort';
                    stageBadge.className = `bs-stage-pill ${isRec ? 'reclaim' : (d.setup_stage === 'Coiling' ? 'coil' : 'surge')}`;
                }
                const setText = (id, v) => {
                    const el = document.getElementById(id);
                    if (el) el.textContent = v;
                };
                setText('bs-detail-score', Number(d.final_score || 0).toFixed(1));
                setText('bs-detail-sector', d.sector || 'NSE Equity');
                setText('bs-detail-mcap', d.market_cap_cr ? `Mkt Cap: ₹${Number(d.market_cap_cr).toLocaleString()} Cr` : 'Mkt Cap: --');

                const closePx = Number(d.close || 0);
                const stopPx = Number(d.stop_loss || (closePx * 0.94));
                const riskPerShare = Math.max(0.05, closePx - stopPx);
                const t2r = closePx + (riskPerShare * 2);
                const qty10k = Math.max(1, Math.floor(10000 / riskPerShare));

                setText('bs-detail-entry', `₹${closePx.toFixed(2)}`);
                setText('bs-detail-stop', `₹${stopPx.toFixed(2)} (-${Number(d.stop_risk_pct || 0).toFixed(1)}%)`);
                setText('bs-detail-target2r', `₹${t2r.toFixed(2)}`);
                setText('bs-detail-size10k', `${qty10k} shs`);

                if (phasesEl && Array.isArray(d.phases)) {
                    phasesEl.innerHTML = d.phases.map(p => `
                        <div class="bs-phase-card ${p.passed ? 'pass' : 'fail'}">
                            <div class="bs-phase-head">
                                <span>${esc(p.phase)}</span>
                                <span style="color:${p.passed ? '#10b981' : '#ef4444'};">${p.passed ? 'PASS' : 'WATCH'}</span>
                            </div>
                            <div class="bs-phase-detail">${esc(p.detail)}</div>
                        </div>`).join('');
                }

                renderBullSnortDetailChart(d.history || [], d.date);

                const wlBtnModal = document.getElementById('btn-bs-detail-wl');
                if (wlBtnModal) {
                    wlBtnModal.onclick = ev => {
                        if (typeof window.addToWatchlist === 'function') window.addToWatchlist(symbol, ev);
                    };
                }

                const tdBtn = document.getElementById('btn-bs-detail-drawer');
                if (tdBtn) {
                    tdBtn.onclick = () => {
                        closeBullSnortModal();
                        if (typeof window.openDrawer === 'function') window.openDrawer(symbol);
                    };
                }
                const tvBtn = document.getElementById('btn-bs-detail-tv');
                if (tvBtn) {
                    tvBtn.onclick = () => {
                        if (typeof window.openTradingView === 'function') window.openTradingView(`${symbol}.NS`);
                    };
                }
            })
            .catch(err => {
                if (phasesEl) phasesEl.innerHTML = `<div style="grid-column:1/-1;color:#ef4444;font-size:0.8rem;">${esc(err.message)}</div>`;
            });
    }

    function closeBullSnortModal() {
        const modal = document.getElementById('bull-snort-detail-modal');
        if (modal) modal.classList.add('hidden');
        if (bsDetailResizeObserver) {
            bsDetailResizeObserver.disconnect();
            bsDetailResizeObserver = null;
        }
        bsDetailChart = null;
    }

    function renderBullSnortDetailChart(history, signalDate) {
        const container = document.getElementById('bs-detail-chart');
        if (!container) return;
        container.innerHTML = '';

        if (!history || !history.length || typeof window.LightweightCharts === 'undefined') {
            container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--bs-text-secondary);font-size:0.8rem;">Chart unavailable</div>';
            return;
        }

        const isLight = (document.body.getAttribute('data-theme') || 'dark') === 'light';
        try {
            const chart = LightweightCharts.createChart(container, {
                width: container.clientWidth || 720,
                height: 270,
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

            const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
            const candles = chart.addSeries(LightweightCharts.CandlestickSeries, {
                upColor: '#10b981', downColor: '#ef4444', borderVisible: false, wickUpColor: '#10b981', wickDownColor: '#ef4444'
            });
            candles.setData(sorted.map(h => ({
                time: h.date, open: h.open, high: h.high, low: h.low, close: h.close
            })));

            const dmaPts = sorted.filter(h => h.dma200 !== null && h.dma200 !== undefined).map(h => ({
                time: h.date, value: h.dma200
            }));
            if (dmaPts.length > 0) {
                const dmaLine = chart.addSeries(LightweightCharts.LineSeries, {
                    color: '#f59e0b',
                    lineWidth: 2,
                    priceLineVisible: false,
                    title: '200 DMA'
                });
                dmaLine.setData(dmaPts);
            }

            if (signalDate && typeof candles.setMarkers === 'function') {
                candles.setMarkers([{
                    time: signalDate,
                    position: 'belowBar',
                    color: '#3b82f6',
                    shape: 'arrowUp',
                    text: 'BS'
                }]);
            }

            chart.timeScale().fitContent();
            bsDetailResizeObserver = new ResizeObserver(entries => {
                if (entries.length && entries[0].contentRect) {
                    const { width, height } = entries[0].contentRect;
                    if (width > 0 && height > 0) chart.resize(width, height);
                }
            });
            bsDetailResizeObserver.observe(container);
            bsDetailChart = chart;
        } catch (err) {
            console.error('Error rendering Bull Snort chart:', err);
            container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--bs-text-secondary);font-size:0.8rem;">Chart unavailable</div>';
        }
    }

    /* ═══════════════════════════════════════════════════════════════════
       Workspace Entrypoint & Exports
       ═══════════════════════════════════════════════════════════════════ */
    window.renderBullSnortWorkspace = function () {
        bindBullSnortListeners();
        const view = document.getElementById('view-bull-snort');
        if (view) view.classList.add('active');
        if (!bullSnortScanTriggered) {
            bullSnortScanTriggered = true;
            runBullSnortScreen(true);
        }
    };

    window.openBullSnortDetailModal = openBullSnortDetailModal;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindBullSnortListeners);
    } else {
        bindBullSnortListeners();
    }
})();
