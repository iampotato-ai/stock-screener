/**
 * MomentumScan — Momentum Confidence Score™ Controller (#view-momentum-score & #mcs-drawer)
 *
 * Modular controller replacing inline HTML JS:
 * - Fast cached leaderboard loading (<250ms) + explicit Live Refresh / Calculate All
 * - Dual Scoring Mode (Classic 5-pillar vs Swing Velocity + FUSED regime guard)
 * - 5 Clickable KPI filter cards, Mode/Badge chips, Search, Sector & Stale filters
 * - Score Distribution & Regime sub-tab + CSV Export
 * - Instant Inspector Drawer with 30D Score Trajectory, on-demand AI Thesis & Live Rescore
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
        if (typeof window.showToast === 'function') {
            window.showToast(msg, type);
        }
    }

    const storage = window.safeStorage || {
        getItem: k => { try { return localStorage.getItem(k); } catch (_) { return null; } },
        setItem: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} },
    };

    const PILLAR_MAX = {
        technical_score: 30,
        fundamental_score: 25,
        momentum_score: 20,
        institutional_score: 15,
        risk_liquidity_score: 10,
    };

    const PILLAR_LABELS = {
        technical_score: 'Technical',
        fundamental_score: 'Fundamental',
        momentum_score: 'Momentum',
        institutional_score: 'Institutional',
        risk_liquidity_score: 'Risk & Liquidity',
    };

    class MCSWorkspace {
        constructor() {
            this.data = [];
            this.lastRun = null;
            this.regime = 'NORMAL';
            this.lastFetch = 0;
            this.ttl = 5 * 60 * 1000;
            this.subTab = 'leaderboard';
            this.mode = storage.getItem('mcs_scoring_mode') || 'classic';
            this.sortKey = this.mode === 'swing' ? 'swing_score' : 'total_score';
            this.sortDir = -1;
            this.preset = 'scored'; // Hide unscored pending by default
            this.badgeChip = 'all';
            this.sectorFilter = 'all';
            this.search = '';
            this.hideStale = false;
            this.pollingTimer = null;
            this.activeDrawerSymbol = null;
            this.activeDrawerExchange = 'NSE';
        }

        init() {
            this.bindEvents();
            this.applyModeUI();
            this.pollJobStatus();
        }

        bindEvents() {
            // Nav workspace tab click
            document.addEventListener('click', e => {
                const btn = e.target.closest('.workspace-tab[data-view="momentum-score"]');
                if (!btn) return;
                if (!this.data.length || (Date.now() - this.lastFetch > this.ttl)) {
                    this.fetchData(false);
                }
                this.pollJobStatus();
                this.applyModeUI();
            });

            // Sub-tabs
            document.querySelectorAll('#view-momentum-score .mcs-sub-tab').forEach(btn => {
                btn.addEventListener('click', () => this.switchSubTab(btn.dataset.sub || 'leaderboard'));
            });

            // KPI Preset cards
            document.querySelectorAll('#mcs-kpi-strip .mcs-kpi-card').forEach(card => {
                card.addEventListener('click', () => {
                    const p = card.dataset.preset || 'scored';
                    this.toggleCardFilter(p);
                });
            });

            // Mode toggle buttons
            document.getElementById('mcs-mode-classic')?.addEventListener('click', () => this.setMode('classic'));
            document.getElementById('mcs-mode-swing')?.addEventListener('click', () => this.setMode('swing'));

            // Filters
            document.getElementById('mcs-filter-min-score')?.addEventListener('change', () => this.renderTable());
            document.getElementById('mcs-sector-filter')?.addEventListener('change', e => {
                this.sectorFilter = e.target.value || 'all';
                this.renderTable();
            });
            document.getElementById('mcs-search')?.addEventListener('input', e => {
                this.search = (e.target.value || '').trim().toLowerCase();
                this.renderTable();
            });
            document.getElementById('mcs-hide-stale')?.addEventListener('click', e => {
                this.hideStale = !this.hideStale;
                e.currentTarget.classList.toggle('active', this.hideStale);
                this.renderTable();
            });

            // Quick badge chips
            document.querySelectorAll('#mcs-badge-chips .mcs-chip-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    this.badgeChip = btn.dataset.chip || 'all';
                    document.querySelectorAll('#mcs-badge-chips .mcs-chip-btn').forEach(b => {
                        b.classList.toggle('active', b === btn);
                    });
                    this.renderTable();
                });
            });

            // Action buttons
            document.getElementById('btn-mcs-refresh')?.addEventListener('click', () => this.fetchData(true));
            document.getElementById('btn-calculate-all-mcs')?.addEventListener('click', () => this.triggerCalculateAll());
            document.getElementById('btn-export-mcs')?.addEventListener('click', () => this.exportCSV());
            document.getElementById('btn-mcs-dist-calc')?.addEventListener('click', () => this.triggerCalculateAll());

            // Table delegation (sort headers, ticker TV, watchlist +, inspect row)
            document.querySelectorAll('#mcs-table thead th[data-sort]').forEach(th => {
                th.addEventListener('click', () => this.sortBy(th.dataset.sort));
                th.addEventListener('keydown', e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        this.sortBy(th.dataset.sort);
                    }
                });
            });

            const tbody = document.getElementById('mcs-tbody');
            tbody?.addEventListener('click', e => {
                const wlBtn = e.target.closest('[data-mcs-wl]');
                if (wlBtn) {
                    e.stopPropagation();
                    if (typeof window.addToWatchlist === 'function') {
                        window.addToWatchlist(wlBtn.dataset.mcsWl, e);
                    }
                    return;
                }
                const tvBtn = e.target.closest('[data-mcs-tv]');
                if (tvBtn) {
                    e.stopPropagation();
                    if (typeof window.openTradingView === 'function') {
                        window.openTradingView(`${tvBtn.dataset.mcsTv}.NS`);
                    }
                    return;
                }
                const tr = e.target.closest('tr[data-mcs-symbol]');
                if (tr) {
                    this.openDrawer(tr.dataset.mcsSymbol, tr.dataset.mcsExchange || 'NSE');
                }
            });

            // Drawer close / Escape / overlay
            document.getElementById('mcs-drawer-close')?.addEventListener('click', () => this.closeDrawer());
            document.getElementById('mcs-drawer-overlay')?.addEventListener('click', () => this.closeDrawer());
            document.addEventListener('keydown', e => {
                if (e.key === 'Escape' && this.activeDrawerSymbol) {
                    this.closeDrawer();
                }
            });
        }

        scoreColour(score) {
            if (score >= 85) return '#a855f7';
            if (score >= 75) return '#22c55e';
            if (score >= 60) return '#f59e0b';
            return '#64748b';
        }

        scoreLabel(score) {
            if (score >= 85) return 'Elite';
            if (score >= 75) return 'Strong';
            if (score >= 60) return 'Moderate';
            return 'Weak';
        }

        formatVal(val, decimals = 1) {
            if (val === null || val === undefined || val === '') return '--';
            const num = parseFloat(val);
            if (isNaN(num)) return '--';
            return num % 1 === 0 ? String(num) : String(parseFloat(num.toFixed(decimals)));
        }

        applyModeUI() {
            const classicBtn = document.getElementById('mcs-mode-classic');
            const swingBtn = document.getElementById('mcs-mode-swing');
            if (!classicBtn || !swingBtn) return;
            classicBtn.classList.toggle('classic-active', this.mode !== 'swing');
            swingBtn.classList.toggle('swing-active', this.mode === 'swing');
        }

        setMode(mode) {
            this.mode = mode === 'swing' ? 'swing' : 'classic';
            storage.setItem('mcs_scoring_mode', this.mode);
            this.sortKey = this.mode === 'swing' ? 'swing_score' : 'total_score';
            this.sortDir = -1;
            this.applyModeUI();
            this.renderSummaryCards();
            this.renderTable();
            this.updateNavBadge();
        }

        switchSubTab(sub) {
            this.subTab = sub === 'distribution' ? 'distribution' : 'leaderboard';
            document.querySelectorAll('#view-momentum-score .mcs-sub-tab').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.sub === this.subTab);
            });
            const pLead = document.getElementById('mcs-panel-leaderboard');
            const pDist = document.getElementById('mcs-panel-distribution');
            if (pLead) pLead.classList.toggle('hidden', this.subTab !== 'leaderboard');
            if (pDist) pDist.classList.toggle('hidden', this.subTab !== 'distribution');
            if (this.subTab === 'distribution') {
                this.renderDistribution();
            }
        }

        toggleCardFilter(preset) {
            if (this.preset === preset && preset !== 'scored') {
                this.preset = 'scored';
            } else {
                this.preset = preset || 'scored';
            }
            if (this.subTab !== 'leaderboard') {
                this.switchSubTab('leaderboard');
            }
            this.syncKPIState();
            this.renderTable();
        }

        syncKPIState() {
            document.querySelectorAll('#mcs-kpi-strip .mcs-kpi-card').forEach(card => {
                card.classList.toggle('active', card.dataset.preset === this.preset);
            });
        }

        sortBy(key) {
            if (!key) return;
            if (this.sortKey === key) {
                this.sortDir *= -1;
            } else {
                this.sortKey = key;
                this.sortDir = key === 'symbol' ? 1 : -1;
            }
            this.renderTable();
        }

        async fetchData(live = false) {
            const refreshBtn = document.getElementById('btn-mcs-refresh');
            if (refreshBtn) refreshBtn.disabled = true;
            try {
                const url = `/api/v1/scores?limit=300${live ? '&live=true' : ''}&_=${Date.now()}`;
                const res = await fetch(url, { cache: 'no-store' });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const json = await res.json();
                this.data = json.stocks || [];
                this.regime = json.correlation_regime || 'NORMAL';
                if (json.last_run) this.lastRun = json.last_run;
                this.lastFetch = Date.now();

                this.precomputeFields();
                this.populateSectorDropdown();
                this.updateHeaderMeta();
                this.renderSummaryCards();
                this.renderTable();
                if (this.subTab === 'distribution') this.renderDistribution();
                this.updateNavBadge();
                if (live) notify(`Loaded ${this.data.length} NSE screener stocks.`, 'success');
            } catch (err) {
                const tbody = document.getElementById('mcs-tbody');
                if (tbody) {
                    tbody.innerHTML = `<tr><td colspan="11" style="padding:2rem;text-align:center;color:#ef4444;">Failed to load scores: ${esc(err.message)}</td></tr>`;
                }
            } finally {
                if (refreshBtn) refreshBtn.disabled = false;
            }
        }

        precomputeFields() {
            this.data.forEach(s => {
                const high = s.high !== null && s.high !== undefined ? parseFloat(s.high) : null;
                const low = s.low !== null && s.low !== undefined ? parseFloat(s.low) : null;
                const closePrice = s.close !== null && s.close !== undefined ? parseFloat(s.close) : null;
                if (high !== null && low !== null && closePrice !== null && !isNaN(high) && !isNaN(low) && !isNaN(closePrice) && high > low) {
                    s.day_range_pct = Math.max(0, Math.min(100, ((closePrice - low) / (high - low)) * 100));
                } else {
                    s.day_range_pct = null;
                }
                if (s.change === null || s.change === undefined) {
                    s.change = s.change_pct ?? s.price_change_pct ?? null;
                }
            });
        }

        populateSectorDropdown() {
            const sel = document.getElementById('mcs-sector-filter');
            if (!sel) return;
            const prev = this.sectorFilter;
            const sectors = Array.from(new Set(
                this.data.map(r => r.sector).filter(s => s && s !== 'General' && s !== 'N/A')
            )).sort();
            sel.innerHTML = '<option value="all">All Sectors</option>' +
                sectors.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
            sel.value = sectors.includes(prev) ? prev : 'all';
            this.sectorFilter = sel.value;
        }

        updateHeaderMeta() {
            const scoredCount = this.data.filter(x => x.total_score !== null && x.total_score !== undefined).length;
            const univPill = document.getElementById('mcs-universe-pill');
            if (univPill) {
                univPill.textContent = `${scoredCount}/${this.data.length} Scored`;
            }

            const tabPill = document.getElementById('mcs-tab-leaderboard-count');
            if (tabPill) tabPill.textContent = String(scoredCount);

            const regPill = document.getElementById('mcs-regime-pill');
            if (regPill) {
                const isFused = this.regime === 'FUSED';
                regPill.classList.toggle('fused', isFused);
                regPill.textContent = isFused ? 'Regime: FUSED (-15% Swing)' : `Regime: ${this.regime}`;
            }

            if (this.lastRun) {
                const tsEl = document.getElementById('mcs-last-run-timestamp');
                try {
                    const d = new Date(this.lastRun);
                    if (tsEl && !isNaN(d.getTime())) {
                        tsEl.textContent = `(Last Run: ${d.toISOString().slice(0, 10)} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
                    }
                } catch (_) {}
            }
        }

        renderSummaryCards() {
            const scoreField = this.mode === 'swing' ? 'swing_score' : 'total_score';
            const scored = this.data.filter(x => x[scoreField] !== null && x[scoreField] !== undefined);
            const strong = scored.filter(x => x[scoreField] >= 75);
            const elite = scored.filter(x => x[scoreField] >= 85);
            const breakouts = scored.filter(x => (x.badges || []).some(b => /Breakout|VCP/i.test(b)));
            const swingOrRs = scored.filter(x =>
                this.mode === 'swing'
                    ? (x.swing_score || 0) >= 80
                    : (x.badges || []).some(b => /Relative Strength|Elite Momentum/i.test(b)) || (x.swing_score || 0) >= 75
            );
            const pendingOrStale = this.data.filter(x =>
                x.total_score === null || x.total_score === undefined || (x.score_age_days != null && x.score_age_days > 7)
            );

            const setTxt = (id, v) => {
                const el = document.getElementById(id);
                if (el) el.textContent = String(v);
            };
            setTxt('mcs-kpi-scored', scored.length);
            setTxt('mcs-kpi-strong', strong.length);
            setTxt('mcs-kpi-elite-sub', `${elite.length} Elite ≥85`);
            setTxt('mcs-kpi-breakouts', breakouts.length);
            setTxt('mcs-kpi-swing', swingOrRs.length);
            setTxt('mcs-kpi-swing-label', this.mode === 'swing' ? 'Swing Leaders (≥80)' : 'Momentum & Swing (≥75)');
            setTxt('mcs-kpi-pending', pendingOrStale.length);

            this.syncKPIState();
        }

        getFilteredSorted() {
            const minScoreVal = parseInt(document.getElementById('mcs-filter-min-score')?.value || '0', 10);
            const scoreField = this.mode === 'swing' ? 'swing_score' : 'total_score';

            const filtered = this.data.filter(s => {
                const hasScore = s[scoreField] !== null && s[scoreField] !== undefined;
                if (this.preset === 'pending_stale') {
                    if (hasScore && !(s.score_age_days != null && s.score_age_days > 7)) return false;
                } else {
                    if (!hasScore) return false;
                    if (this.preset === 'strong' && s[scoreField] < 75) return false;
                    if (this.preset === 'breakouts' && !(s.badges || []).some(b => /Breakout|VCP/i.test(b))) return false;
                    if (this.preset === 'swing_leaders') {
                        const ok = this.mode === 'swing'
                            ? (s.swing_score || 0) >= 80
                            : ((s.badges || []).some(b => /Relative Strength|Elite Momentum/i.test(b)) || (s.swing_score || 0) >= 75);
                        if (!ok) return false;
                    }
                }

                if (minScoreVal > 0 && (!hasScore || s[scoreField] < minScoreVal)) return false;
                if (this.hideStale && s.score_age_days != null && s.score_age_days > 7) return false;

                if (this.badgeChip !== 'all') {
                    const bStr = (s.badges || []).join(' ').toLowerCase();
                    if (this.badgeChip === 'breakout' && !bStr.includes('breakout')) return false;
                    if (this.badgeChip === 'debt_free' && !bStr.includes('debt free')) return false;
                    if (this.badgeChip === 'smart_money' && !bStr.includes('smart money') && (s.institutional_score || 0) < 6) return false;
                    if (this.badgeChip === 'trend' && !bStr.includes('trend aligned')) return false;
                }

                if (this.sectorFilter !== 'all' && (s.sector || 'General') !== this.sectorFilter) return false;
                if (this.search) {
                    const sym = String(s.symbol || '').toLowerCase();
                    const sec = String(s.sector || '').toLowerCase();
                    if (!sym.includes(this.search) && !sec.includes(this.search)) return false;
                }
                return true;
            });

            return filtered.sort((a, b) => {
                let va = a[this.sortKey];
                let vb = b[this.sortKey];
                if (va === null || va === undefined) return 1;
                if (vb === null || vb === undefined) return -1;
                if (typeof va === 'string') return va.localeCompare(vb) * this.sortDir;
                return this.sortDir * (va > vb ? 1 : va < vb ? -1 : 0);
            });
        }

        renderTable() {
            const tbody = document.getElementById('mcs-tbody');
            const countEl = document.getElementById('mcs-results-count');
            if (!tbody) return;

            const sorted = this.getFilteredSorted();
            if (countEl) {
                const modeLbl = this.mode === 'swing' ? 'Swing Velocity' : 'Classic Composite';
                countEl.textContent = `${sorted.length} stock${sorted.length === 1 ? '' : 's'} shown (${modeLbl} · Sorted by ${this.sortKey.replace('_score', '').replace('_', ' ')})`;
            }

            if (!sorted.length) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="11" style="padding: 2.5rem; text-align: center; color: var(--mcs-text-muted); font-style: italic;">
                            No stocks matched active filters. Adjust Min Score, Sector, Badge chip, or click "Pending / Stale".
                        </td>
                    </tr>`;
                this.updateSortUI();
                return;
            }

            tbody.innerHTML = sorted.map(s => this._renderRowHtml(s)).join('');
            if (typeof window.initIcons === 'function') window.initIcons(tbody);
            this.updateSortUI();
        }

        _renderMiniBar(val, max, color) {
            const num = parseFloat(val);
            if (isNaN(num)) return '<span style="color:var(--mcs-text-muted);">--</span>';
            const pct = Math.max(0, Math.min(100, (num / max) * 100));
            return `
                <div class="mcs-pillar-val">${esc(this.formatVal(num, 1))}</div>
                <div class="mcs-mini-bar"><div class="mcs-mini-bar-fill" style="width:${pct.toFixed(0)}%; background:${color};"></div></div>`;
        }

        _renderRowHtml(s) {
            const hasScore = s.total_score !== null && s.total_score !== undefined;
            const col = hasScore ? this.scoreColour(s.total_score) : '#64748b';
            const label = hasScore ? this.scoreLabel(s.total_score) : 'Pending';
            const scoreText = hasScore ? this.formatVal(s.total_score, 0) : '--';

            const hasSwing = s.swing_score !== null && s.swing_score !== undefined;
            const swingCol = hasSwing ? this.scoreColour(s.swing_score) : '#64748b';
            const swingText = hasSwing ? this.formatVal(s.swing_score, 0) : '--';

            const chg = s.change !== null && s.change !== undefined ? parseFloat(s.change) : null;
            const chgHtml = chg !== null && !isNaN(chg)
                ? `<div class="mcs-sub-val" style="color:${chg >= 0 ? '#10b981' : '#ef4444'}; font-weight:700;">${chg >= 0 ? '▲+' : '▼'}${chg.toFixed(2)}%</div>`
                : '<div class="mcs-sub-val">--</div>';
            const priceText = s.close != null ? `₹${Number(s.close).toLocaleString('en-IN')}` : '--';

            let rangeHtml = '<span style="color:var(--mcs-text-muted); font-size:0.75rem;">--</span>';
            if (s.day_range_pct !== null && s.day_range_pct !== undefined) {
                const pct = Number(s.day_range_pct).toFixed(1);
                rangeHtml = `
                    <div class="day-range-container" title="Low ₹${Number(s.low || 0).toFixed(1)} | High ₹${Number(s.high || 0).toFixed(1)}">
                        <div class="day-range-bar" style="width:54px;">
                            <div class="day-range-fill" style="width:${pct}%;"></div>
                            <div class="day-range-marker" style="left:${pct}%;"></div>
                        </div>
                    </div>`;
            }

            const ageDays = s.score_age_days;
            const dateNote = s.date ? String(s.date).slice(5) : 'No score';
            const staleBadge = (ageDays != null && ageDays > 7)
                ? `<span class="mcs-stale-pill" title="Scored ${ageDays} days ago">${ageDays}d</span>`
                : '';
            const sectorLabel = s.sector || 'NSE';

            const rawBadges = s.badges || [];
            const visBadges = rawBadges.slice(0, 2).map(b => {
                const lowB = String(b).toLowerCase();
                const cls = lowB.includes('swing') || lowB.includes('high-vol') ? 'swing' : (lowB.includes('breakout') ? 'breakout' : '');
                return `<span class="mcs-badge-chip ${cls}">${esc(b)}</span>`;
            }).join('');
            const moreBadge = rawBadges.length > 2
                ? `<span class="mcs-badge-chip">+${rawBadges.length - 2}</span>`
                : '';

            const swingStyle = this.mode === 'swing' && hasSwing
                ? `background:${swingCol}22; color:${swingCol}; border:1px solid ${swingCol}50;`
                : `background:transparent; color:${swingCol};`;

            return `
                <tr data-mcs-symbol="${esc(s.symbol)}" data-mcs-exchange="${esc(s.exchange || 'NSE')}">
                    <td data-label="Symbol">
                        <div class="mcs-sym-cell">
                            <div class="mcs-sym-main">
                                <span class="mcs-ticker-link" data-mcs-tv="${esc(s.symbol)}" title="Open Chart on TradingView">${esc(s.symbol)}</span>
                                <div class="mcs-sub-meta">
                                    <span>${esc(sectorLabel)}</span>
                                    <span>·</span>
                                    <span>${esc(dateNote)}</span>
                                    ${staleBadge}
                                </div>
                            </div>
                            <button type="button" class="table-action-icon-btn" data-mcs-wl="${esc(s.symbol)}" title="Add to Watchlist">+</button>
                        </div>
                    </td>
                    <td class="text-right" data-label="Price / Chg">
                        <div style="font-weight:700;">${esc(priceText)}</div>
                        ${chgHtml}
                    </td>
                    <td class="text-center" data-label="Day Range">${rangeHtml}</td>
                    <td class="text-right" data-label="Classic">
                        <span class="mcs-score-pill" style="background:${col}1f; color:${col}; border:1px solid ${col}44;">${esc(scoreText)}</span>
                        <div class="mcs-sub-val" style="color:${col}; font-weight:700;">${esc(label)}</div>
                    </td>
                    <td class="text-right" data-label="Swing">
                        <span class="mcs-score-pill" style="${swingStyle}">${esc(swingText)}</span>
                    </td>
                    <td class="text-right" data-label="Tech">${this._renderMiniBar(s.technical_score, 30, '#a855f7')}</td>
                    <td class="text-right" data-label="Fund">${this._renderMiniBar(s.fundamental_score, 25, '#3b82f6')}</td>
                    <td class="text-right" data-label="Mom">${this._renderMiniBar(s.momentum_score, 20, '#10b981')}</td>
                    <td class="text-right" data-label="Inst">${this._renderMiniBar(s.institutional_score, 15, '#f59e0b')}</td>
                    <td class="text-right" data-label="Risk">${this._renderMiniBar(s.risk_liquidity_score, 10, '#06b6d4')}</td>
                    <td data-label="Signals">
                        <div style="display:flex; align-items:center; justify-content:space-between; gap:0.4rem;">
                            <div class="mcs-badge-stack">${visBadges}${moreBadge || (!rawBadges.length ? '<span style="color:var(--mcs-text-muted);font-size:0.7rem;">—</span>' : '')}</div>
                            <div class="mcs-actions-cell">
                                <button type="button" class="mcs-action-btn">Audit</button>
                            </div>
                        </div>
                    </td>
                </tr>`;
        }

        updateSortUI() {
            document.querySelectorAll('#mcs-table thead th[data-sort]').forEach(th => {
                let ind = th.querySelector('.sort-indicator');
                if (!ind) {
                    ind = document.createElement('span');
                    ind.className = 'sort-indicator';
                    ind.style.marginLeft = '3px';
                    th.appendChild(ind);
                }
                const field = th.dataset.sort;
                if (field === this.sortKey) {
                    ind.textContent = this.sortDir === 1 ? '▲' : '▼';
                    th.classList.add('sorted');
                } else {
                    ind.textContent = '';
                    th.classList.remove('sorted');
                }
            });
        }

        renderDistribution() {
            const container = document.getElementById('mcs-panel-distribution');
            if (!container) return;

            const scoreField = this.mode === 'swing' ? 'swing_score' : 'total_score';
            const scored = this.data.filter(x => x[scoreField] !== null && x[scoreField] !== undefined);
            const total = Math.max(1, this.data.length);

            const buckets = [
                { label: 'Elite (85–100)', count: scored.filter(s => s[scoreField] >= 85).length, color: '#a855f7' },
                { label: 'Strong (75–84)', count: scored.filter(s => s[scoreField] >= 75 && s[scoreField] < 85).length, color: '#22c55e' },
                { label: 'Moderate (60–74)', count: scored.filter(s => s[scoreField] >= 60 && s[scoreField] < 75).length, color: '#f59e0b' },
                { label: 'Weak (<60)', count: scored.filter(s => s[scoreField] < 60).length, color: '#64748b' },
                { label: 'Pending / Unscored', count: this.data.length - scored.length, color: '#475569' },
            ];

            const histRows = buckets.map(b => {
                const pct = Math.round((b.count / total) * 100);
                return `
                    <div class="mcs-hist-row">
                        <span style="color:var(--mcs-text-secondary); font-weight:600;">${esc(b.label)}</span>
                        <div class="mcs-hist-track"><div class="mcs-hist-fill" style="width:${pct}%; background:${b.color};"></div></div>
                        <span style="text-align:right; font-weight:800; color:var(--mcs-text-primary);">${b.count}</span>
                    </div>`;
            }).join('');

            const avgOf = (key, max) => {
                const vals = scored.map(s => s[key]).filter(v => v !== null && v !== undefined);
                if (!vals.length) return { avg: 0, pct: 0, max };
                const avg = vals.reduce((a, b) => a + Number(b), 0) / vals.length;
                return { avg: avg.toFixed(1), pct: Math.round((avg / max) * 100), max };
            };

            const pillars = [
                { label: 'Technical Strength', ...avgOf('technical_score', 30), color: '#a855f7' },
                { label: 'Fundamental Quality', ...avgOf('fundamental_score', 25), color: '#3b82f6' },
                { label: 'Momentum & Quant', ...avgOf('momentum_score', 20), color: '#10b981' },
                { label: 'Institutional Flow', ...avgOf('institutional_score', 15), color: '#f59e0b' },
                { label: 'Risk & Liquidity', ...avgOf('risk_liquidity_score', 10), color: '#06b6d4' },
            ].map(p => `
                <div class="mcs-hist-row">
                    <span style="color:var(--mcs-text-secondary); font-weight:600;">${esc(p.label)}</span>
                    <div class="mcs-hist-track"><div class="mcs-hist-fill" style="width:${p.pct}%; background:${p.color};"></div></div>
                    <span style="text-align:right; font-weight:700; color:var(--mcs-text-primary);">${p.avg}/${p.max}</span>
                </div>`).join('');

            const staleCount = this.data.filter(x => x.score_age_days != null && x.score_age_days > 7).length;
            const pendingCount = this.data.length - this.data.filter(x => x.total_score != null).length;

            container.innerHTML = `
                <div class="mcs-dist-grid">
                    <div class="mcs-dist-card">
                        <div class="mcs-dist-title">
                            <span>📊 Score Tier Distribution (${this.mode === 'swing' ? 'Swing Velocity' : 'Classic 100'})</span>
                            <span style="font-size:0.72rem; color:var(--mcs-text-muted);">${scored.length} scored</span>
                        </div>
                        ${histRows}
                    </div>
                    <div class="mcs-dist-card">
                        <div class="mcs-dist-title">
                            <span>🏛️ Universe 5-Pillar Averages</span>
                            <span class="mcs-regime-pill ${this.regime === 'FUSED' ? 'fused' : ''}">${this.regime === 'FUSED' ? 'FUSED (-15% Swing)' : 'Regime: NORMAL'}</span>
                        </div>
                        ${pillars}
                        <div style="margin-top:0.35rem; padding-top:0.65rem; border-top:1px dashed var(--mcs-border); display:flex; justify-content:space-between; align-items:center; gap:0.5rem; font-size:0.76rem; color:var(--mcs-text-secondary);">
                            <span>${pendingCount} unscored &middot; ${staleCount} older than 7 days</span>
                            <button type="button" class="mcs-run-btn" id="btn-mcs-dist-run" style="padding:0.32rem 0.75rem; font-size:0.74rem;">⚡ Rescore Stale &amp; Pending</button>
                        </div>
                    </div>
                </div>`;
            document.getElementById('btn-mcs-dist-run')?.addEventListener('click', () => this.triggerCalculateAll());
        }

        updateNavBadge() {
            const el = document.getElementById('mcs-top-badge');
            if (!el) return;
            const field = this.mode === 'swing' ? 'swing_score' : 'total_score';
            const thresh = this.mode === 'swing' ? 80 : 75;
            const count = this.data.filter(s => (s[field] || 0) >= thresh).length;
            if (count > 0) {
                el.textContent = String(count);
                el.style.display = '';
            } else {
                el.style.display = 'none';
            }
            if (typeof window.recalculateActiveTabHighlight === 'function') {
                window.recalculateActiveTabHighlight();
            }
        }

        /* ═══════════════════════════════════════════════════════════════
           Slide-Over Inspector Drawer (Cached Instant + Optional AI/Rescore)
           ═══════════════════════════════════════════════════════════════ */
        async openDrawer(symbol, exchange = 'NSE', forceRefresh = false) {
            this.activeDrawerSymbol = symbol;
            this.activeDrawerExchange = exchange || 'NSE';
            const drawer = document.getElementById('mcs-drawer');
            const overlay = document.getElementById('mcs-drawer-overlay');
            if (drawer) {
                drawer.style.visibility = 'visible';
                drawer.style.right = '0';
            }
            if (overlay) overlay.style.display = 'block';

            document.getElementById('mcs-drawer-symbol').textContent = symbol;
            document.getElementById('mcs-drawer-date').textContent = forceRefresh ? 'Recalculating live...' : 'Loading breakdown...';

            // Fast Signal Levels (no blocking Gemini LLM unless requested)
            const sigContainer = document.getElementById('mcs-drawer-signal-score');
            if (sigContainer) {
                sigContainer.innerHTML = `<div class="mcs-drawer-card" style="text-align:center;font-size:0.75rem;color:var(--mcs-text-muted);">Loading 360° Signal &amp; Trade Levels...</div>`;
                fetch(`/api/v1/signal-score/${encodeURIComponent(symbol)}?exchange=${encodeURIComponent(this.activeDrawerExchange)}&include_ai=false`)
                    .then(r => r.ok ? r.json() : null)
                    .then(sig => this._renderSignalCard(sig, sigContainer, symbol))
                    .catch(() => { if (sigContainer) sigContainer.innerHTML = ''; });
            }

            // Insider Transactions
            const insContainer = document.getElementById('mcs-drawer-insider-activity');
            if (insContainer) {
                fetch(`/api/v1/insider-transactions/${encodeURIComponent(symbol)}?exchange=${encodeURIComponent(this.activeDrawerExchange)}`)
                    .then(r => r.ok ? r.json() : null)
                    .then(ins => {
                        if (ins && typeof window.renderInsiderActivityCard === 'function') {
                            window.renderInsiderActivityCard(ins, insContainer);
                        } else if (insContainer) {
                            this._renderInsiderCard(ins, insContainer);
                        }
                    })
                    .catch(() => { if (insContainer) insContainer.innerHTML = ''; });
            }

            // Score History (30D Sparkline)
            const histContainer = document.getElementById('mcs-drawer-history');
            if (histContainer) {
                histContainer.innerHTML = '';
                fetch(`/api/v1/score/${encodeURIComponent(symbol)}/history?exchange=${encodeURIComponent(this.activeDrawerExchange)}&days=30`)
                    .then(r => r.ok ? r.json() : null)
                    .then(h => this._renderHistorySparkline(h, histContainer))
                    .catch(() => {});
            }

            try {
                const url = `/api/v1/score/${encodeURIComponent(symbol)}?exchange=${encodeURIComponent(this.activeDrawerExchange)}${forceRefresh ? '&refresh=true' : ''}&_=${Date.now()}`;
                const res = await fetch(url, { cache: 'no-store' });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();

                // Update local cache ONLY if refreshed live or row was previously unscored
                const idx = this.data.findIndex(s => s.symbol === symbol);
                if (idx !== -1 && (forceRefresh || this.data[idx].total_score == null)) {
                    this.data[idx] = {
                        ...this.data[idx],
                        total_score: data.total_score,
                        swing_score: data.swing_score,
                        technical_score: data.technical_score,
                        fundamental_score: data.fundamental_score,
                        momentum_score: data.momentum_score,
                        institutional_score: data.institutional_score,
                        risk_liquidity_score: data.risk_liquidity_score,
                        badges: data.badges,
                        date: data.date,
                        score_age_days: data.score_age_days ?? 0,
                    };
                    this.renderSummaryCards();
                    this.renderTable();
                    this.updateNavBadge();
                }

                const cachedTag = data.cached ? ' (Cached)' : ' (Live)';
                document.getElementById('mcs-drawer-date').textContent = `As of ${data.date || '--'}${cachedTag}`;
                this._renderDrawerRings(data);
                this._renderDrawerPillars(data);
                this._renderDrawerBadges(data.badges || []);
                this._wireDrawerActions(symbol, this.activeDrawerExchange);
            } catch (err) {
                document.getElementById('mcs-drawer-date').textContent = '';
                const ringEl = document.getElementById('mcs-drawer-score-ring');
                if (ringEl) ringEl.innerHTML = `<div style="color:#ef4444;padding:1rem;font-size:0.84rem;text-align:center;">Failed to load details: ${esc(err.message)}</div>`;
            }
        }

        _renderDrawerRings(data) {
            const container = document.getElementById('mcs-drawer-score-ring');
            if (!container) return;
            const cScore = data.total_score ?? '--';
            const cCol = data.total_score != null ? this.scoreColour(data.total_score) : '#64748b';
            const cLbl = data.total_score != null ? this.scoreLabel(data.total_score) : 'Pending';
            const sScore = data.swing_score ?? '--';
            const sCol = data.swing_score != null ? this.scoreColour(data.swing_score) : '#f59e0b';
            const fusedNote = data.fused_market_penalty_applied ? '<div style="font-size:0.63rem;color:#fbbf24;margin-top:4px;">FUSED (-15% applied)</div>' : '';

            container.innerHTML = `
                <div class="mcs-dual-rings">
                    <div class="mcs-ring-box">
                        <div style="font-size:0.65rem;font-weight:700;color:var(--mcs-text-muted);text-transform:uppercase;margin-bottom:6px;">Classic Composite</div>
                        <div style="width:76px;height:76px;border-radius:50%;border:3px solid ${cCol};background:${cCol}18;display:flex;flex-direction:column;align-items:center;justify-content:center;">
                            <span style="font-size:1.45rem;font-weight:900;color:${cCol};line-height:1;">${esc(cScore)}</span>
                            <span style="font-size:0.56rem;font-weight:800;color:${cCol};text-transform:uppercase;margin-top:2px;">${esc(cLbl)}</span>
                        </div>
                    </div>
                    <div class="mcs-ring-box">
                        <div style="font-size:0.65rem;font-weight:700;color:var(--mcs-text-muted);text-transform:uppercase;margin-bottom:6px;">⚡ Swing Velocity</div>
                        <div style="width:76px;height:76px;border-radius:50%;border:3px solid ${sCol};background:${sCol}18;display:flex;flex-direction:column;align-items:center;justify-content:center;">
                            <span style="font-size:1.45rem;font-weight:900;color:${sCol};line-height:1;">${esc(sScore)}</span>
                            <span style="font-size:0.56rem;font-weight:800;color:${sCol};text-transform:uppercase;margin-top:2px;">Swing</span>
                        </div>
                        ${fusedNote}
                    </div>
                </div>`;
        }

        _renderHistorySparkline(payload, container) {
            const history = (payload && payload.history) ? [...payload.history].reverse() : [];
            if (!history.length) return;
            const scores = history.map(h => Number(h.total_score || 0));
            const first = scores[0];
            const last = scores[scores.length - 1];
            const delta = last - first;
            const dColor = delta >= 0 ? '#10b981' : '#ef4444';

            const w = 340, hPx = 38;
            const minV = Math.max(0, Math.min(...scores) - 5);
            const maxV = Math.min(100, Math.max(...scores) + 5);
            const span = Math.max(10, maxV - minV);
            const pts = scores.map((v, i) => {
                const x = scores.length > 1 ? (i / (scores.length - 1)) * w : w / 2;
                const y = hPx - ((v - minV) / span) * (hPx - 6) - 3;
                return `${x.toFixed(1)},${y.toFixed(1)}`;
            }).join(' ');

            container.innerHTML = `
                <div class="mcs-drawer-card">
                    <div style="display:flex;justify-content:space-between;align-items:center;font-size:0.7rem;margin-bottom:4px;">
                        <span style="font-weight:700;color:var(--mcs-text-muted);text-transform:uppercase;">30D Score Trajectory (${history.length} pts)</span>
                        <span style="font-weight:800;color:${dColor};">${delta >= 0 ? '+' : ''}${delta.toFixed(0)} pts (${esc(history[0].date)} → ${esc(history[history.length - 1].date)})</span>
                    </div>
                    <svg viewBox="0 0 ${w} ${hPx}" style="width:100%;height:${hPx}px;overflow:visible;">
                        <polyline fill="none" stroke="#a855f7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />
                    </svg>
                </div>`;
        }

        _renderSignalCard(sig, container, symbol) {
            if (!sig || !sig.success) {
                container.innerHTML = '';
                return;
            }
            const score = sig.signal_score || 50;
            const verdict = sig.signal_verdict || 'Hold';
            const trade = sig.trade_levels || {};
            const sr = sig.support_resistance || {};
            const risk = sig.risk_analytics || {};
            const vColor = verdict.includes('Buy') ? '#10b981' : (verdict.includes('Sell') ? '#ef4444' : '#f59e0b');

            const aiHtml = sig.ai_summary
                ? `<div style="margin-top:0.55rem;padding:0.55rem;border-radius:6px;background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.24);font-size:0.72rem;color:var(--mcs-text-secondary);line-height:1.4;">${esc(sig.ai_summary)}</div>`
                : `<button type="button" id="btn-mcs-ai-thesis" class="mcs-drawer-btn-outline" style="width:100%;margin-top:0.5rem;">✨ Generate AI Thesis (Gemini)</button>`;

            container.innerHTML = `
                <div class="mcs-drawer-card">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
                        <div style="display:flex;align-items:center;gap:0.4rem;">
                            <span style="font-size:0.7rem;font-weight:700;color:var(--mcs-text-muted);">360° SIGNAL</span>
                            <span style="padding:2px 8px;border-radius:99px;font-size:0.7rem;font-weight:800;background:${vColor}22;color:${vColor};border:1px solid ${vColor}44;">${esc(verdict)}</span>
                        </div>
                        <strong style="font-size:0.9rem;color:${vColor};">${esc(score)}/100</strong>
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.45rem;font-size:0.72rem;color:var(--mcs-text-secondary);">
                        <div>Stop Loss: <strong style="color:#ef4444;">₹${esc(trade.stop_loss ?? '--')}</strong></div>
                        <div>Target: <strong style="color:#10b981;">₹${esc(trade.take_profit ?? '--')}</strong></div>
                        <div>Support: <strong style="color:#38bdf8;">₹${esc(sr.nearest_support ?? '--')}</strong></div>
                        <div>Resistance: <strong style="color:#fbbf24;">₹${esc(sr.nearest_resistance ?? '--')}</strong></div>
                        <div>R:R Ratio: <strong style="color:var(--mcs-text-primary);">${esc(trade.risk_reward_ratio ?? '--')}:1</strong></div>
                        <div>ATR(14): <strong style="color:var(--mcs-text-primary);">${esc(risk.atr_14_pct ?? '--')}%</strong></div>
                    </div>
                    <div id="mcs-ai-thesis-slot">${aiHtml}</div>
                </div>`;

            document.getElementById('btn-mcs-ai-thesis')?.addEventListener('click', async btnEv => {
                const slot = document.getElementById('mcs-ai-thesis-slot');
                if (slot) slot.innerHTML = '<div style="font-size:0.72rem;color:var(--mcs-text-muted);margin-top:0.45rem;">Generating Gemini AI Thesis...</div>';
                try {
                    const r = await fetch(`/api/v1/signal-score/${encodeURIComponent(symbol)}?exchange=${encodeURIComponent(this.activeDrawerExchange)}&include_ai=true`);
                    const fullSig = r.ok ? await r.json() : null;
                    if (fullSig && fullSig.ai_summary && slot) {
                        slot.innerHTML = `<div style="margin-top:0.55rem;padding:0.55rem;border-radius:6px;background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.24);font-size:0.72rem;color:var(--mcs-text-secondary);line-height:1.4;">${esc(fullSig.ai_summary)}</div>`;
                    } else if (slot) {
                        slot.innerHTML = '<div style="font-size:0.7rem;color:var(--mcs-text-muted);margin-top:0.4rem;">AI briefing unavailable for this symbol.</div>';
                    }
                } catch (_) {
                    if (slot) slot.innerHTML = '';
                }
            });
        }

        _renderInsiderCard(data, container) {
            if (!data || !data.success || !container) return;
            const metrics = data.metrics || {};
            const net30 = Number(metrics.net_promoter_buy_30d || 0);
            const bulkCount = Number(metrics.bulk_deal_count_30d || 0);
            const netCol = net30 > 0 ? '#10b981' : (net30 < 0 ? '#ef4444' : 'var(--mcs-text-secondary)');
            container.innerHTML = `
                <div class="mcs-drawer-card">
                    <div style="display:flex;justify-content:space-between;font-size:0.72rem;margin-bottom:0.35rem;">
                        <span style="font-weight:700;color:var(--mcs-text-muted);">INSIDER &amp; BLOCK FLOW</span>
                        <strong style="color:#a855f7;">Score: ${esc(data.insider_score ?? 50)}/100</strong>
                    </div>
                    <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--mcs-text-secondary);">
                        <span>30D Net: <strong style="color:${netCol};">₹${net30.toFixed(2)} Cr</strong></span>
                        <span>Blocks: <strong style="color:var(--mcs-text-primary);">${bulkCount}</strong></span>
                    </div>
                </div>`;
        }

        _renderDrawerPillars(data) {
            const container = document.getElementById('mcs-drawer-pillars');
            if (!container) return;
            const pillars = ['technical_score', 'fundamental_score', 'momentum_score', 'institutional_score', 'risk_liquidity_score'];
            const detailsMap = {
                technical_score: 'technical_details',
                fundamental_score: 'fundamental_details',
                momentum_score: 'momentum_details',
                institutional_score: 'institutional_details',
                risk_liquidity_score: 'risk_details',
            };
            container.innerHTML = pillars.map(p => {
                const val = data[p] ?? data.pillar_scores?.[p.replace('_score', '')] ?? 0;
                const pct = Math.round((val / PILLAR_MAX[p]) * 100);
                const det = data[detailsMap[p]] || {};
                const met = det.criteria_met || [];
                const unmet = det.criteria_not_met || [];
                const checklist = (met.length || unmet.length)
                    ? `${met.map(m => `<div style="color:#10b981;">✓ ${esc(m)}</div>`).join('')}${unmet.map(u => `<div style="color:var(--mcs-text-muted);">− ${esc(u)}</div>`).join('')}`
                    : '<div style="font-style:italic;color:var(--mcs-text-muted);">Run Rescore Live to view full criteria checklist.</div>';
                return `
                    <div style="margin-bottom:0.65rem;border-bottom:1px solid var(--mcs-border);padding-bottom:0.55rem;">
                        <div onclick="window.toggleMcsPillarDetail('${p}')" style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;font-size:0.76rem;margin-bottom:4px;">
                            <span style="font-weight:700;color:var(--mcs-text-secondary);">${esc(PILLAR_LABELS[p])} ▾</span>
                            <strong style="color:var(--mcs-text-primary);">${esc(val)}/${PILLAR_MAX[p]}</strong>
                        </div>
                        <div onclick="window.toggleMcsPillarDetail('${p}')" style="height:6px;background:rgba(148,163,184,0.16);border-radius:99px;overflow:hidden;cursor:pointer;">
                            <div style="width:${pct}%;height:100%;background:${this.scoreColour(pct)};"></div>
                        </div>
                        <div id="mcs-pillar-detail-${p}" style="display:none;margin-top:0.45rem;padding:0.45rem 0.6rem;border-radius:6px;background:var(--mcs-surface-elevated);font-size:0.71rem;line-height:1.45;">${checklist}</div>
                    </div>`;
            }).join('');
        }

        _renderDrawerBadges(badges) {
            const container = document.getElementById('mcs-drawer-badges');
            if (!container) return;
            container.innerHTML = badges.length
                ? `<div style="font-size:0.7rem;font-weight:700;color:var(--mcs-text-muted);margin-bottom:6px;">AWARDED BADGES</div>
                   <div style="display:flex;flex-wrap:wrap;gap:4px;">${badges.map(b => `<span class="mcs-badge-chip">${esc(b)}</span>`).join('')}</div>`
                : `<div style="font-size:0.74rem;color:var(--mcs-text-muted);font-style:italic;">No badges awarded.</div>`;
        }

        _wireDrawerActions(symbol, exchange) {
            const wlHeader = document.getElementById('btn-mcs-drawer-add-watchlist');
            const wlFooter = document.getElementById('btn-mcs-drawer-wl');
            const onWl = ev => {
                ev.stopPropagation();
                if (typeof window.addToWatchlist === 'function') window.addToWatchlist(symbol, ev);
            };
            if (wlHeader) wlHeader.onclick = onWl;
            if (wlFooter) wlFooter.onclick = onWl;

            const rescoreBtn = document.getElementById('btn-mcs-drawer-rescore');
            if (rescoreBtn) rescoreBtn.onclick = () => this.openDrawer(symbol, exchange, true);

            const tdBtn = document.getElementById('btn-mcs-drawer-trade');
            if (tdBtn) tdBtn.onclick = () => {
                this.closeDrawer();
                if (typeof window.openDrawer === 'function') window.openDrawer(symbol);
            };

            const tvBtn = document.getElementById('btn-mcs-drawer-tv');
            if (tvBtn) tvBtn.onclick = () => {
                if (typeof window.openTradingView === 'function') window.openTradingView(`${symbol}.NS`);
            };
        }

        closeDrawer() {
            this.activeDrawerSymbol = null;
            const drawer = document.getElementById('mcs-drawer');
            if (drawer) {
                drawer.style.right = '-430px';
                setTimeout(() => {
                    if (drawer.style.right === '-430px') drawer.style.visibility = 'hidden';
                }, 280);
            }
            const overlay = document.getElementById('mcs-drawer-overlay');
            if (overlay) overlay.style.display = 'none';
        }

        async pollJobStatus() {
            try {
                const res = await fetch(`/api/v1/score/job_status?_=${Date.now()}`, { cache: 'no-store' });
                if (!res.ok) return;
                const json = await res.json();
                if (!json.success || !json.data) return;
                const st = json.data;

                if (st.last_run) {
                    this.lastRun = st.last_run;
                    this.updateHeaderMeta();
                }

                const container = document.getElementById('mcs-progress-container');
                const bar = document.getElementById('mcs-progress-bar');
                const txt = document.getElementById('mcs-progress-text');
                const calcBtn = document.getElementById('btn-calculate-all-mcs');
                const spinner = document.getElementById('mcs-calc-spinner');

                if (st.status === 'running') {
                    if (container) container.style.display = 'block';
                    if (calcBtn) calcBtn.disabled = true;
                    if (spinner) spinner.classList.remove('hidden');
                    const completed = st.completed || 0;
                    const total = st.total || 0;
                    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
                    if (bar) bar.style.width = `${pct}%`;
                    if (txt) txt.textContent = `${completed}/${total} (${pct}%)`;
                    if (!this.pollingTimer) {
                        this.pollingTimer = setInterval(() => this.pollJobStatus(), 2000);
                    }
                } else {
                    if (st.status === 'completed' || st.status === 'failed') {
                        if (st.status === 'completed' && this.pollingTimer) {
                            this.fetchData(false);
                        }
                        if (container && container.style.display === 'block') {
                            if (bar) bar.style.width = '100%';
                            if (txt) txt.textContent = st.status === 'completed' ? 'Calculation complete!' : `Failed: ${st.error || 'Error'}`;
                            setTimeout(() => { if (container) container.style.display = 'none'; }, 2500);
                        }
                    }
                    if (calcBtn) calcBtn.disabled = false;
                    if (spinner) spinner.classList.add('hidden');
                    if (this.pollingTimer) {
                        clearInterval(this.pollingTimer);
                        this.pollingTimer = null;
                    }
                }
            } catch (_) {}
        }

        async triggerCalculateAll() {
            const calcBtn = document.getElementById('btn-calculate-all-mcs');
            const spinner = document.getElementById('mcs-calc-spinner');
            if (calcBtn) calcBtn.disabled = true;
            if (spinner) spinner.classList.remove('hidden');
            try {
                const res = await fetch('/api/v1/score/calculate_all', { method: 'POST' });
                const json = res.ok ? await res.json() : null;
                if (json && json.success) {
                    notify('MCS batch recalculation started...', 'info');
                    this.pollJobStatus();
                } else {
                    notify(json?.error || 'Could not start calculation.', 'error');
                    if (calcBtn) calcBtn.disabled = false;
                    if (spinner) spinner.classList.add('hidden');
                }
            } catch (err) {
                notify(`Error: ${err.message}`, 'error');
                if (calcBtn) calcBtn.disabled = false;
                if (spinner) spinner.classList.add('hidden');
            }
        }

        exportCSV() {
            const list = this.getFilteredSorted();
            if (!list.length) {
                notify('No MCS rows to export.', 'warning');
                return;
            }
            const headers = ['Symbol', 'Sector', 'Date', 'Close', 'ChangePct', 'ClassicScore', 'SwingScore', 'Technical', 'Fundamental', 'Momentum', 'Institutional', 'Risk', 'Badges'];
            const lines = [
                headers.join(','),
                ...list.map(s => [
                    s.symbol,
                    `"${String(s.sector || '').replace(/"/g, '""')}"`,
                    s.date || '',
                    s.close ?? '',
                    s.change != null ? Number(s.change).toFixed(2) : '',
                    s.total_score ?? '',
                    s.swing_score ?? '',
                    s.technical_score ?? '',
                    s.fundamental_score ?? '',
                    s.momentum_score ?? '',
                    s.institutional_score ?? '',
                    s.risk_liquidity_score ?? '',
                    `"${(s.badges || []).join('; ')}"`
                ].join(','))
            ];
            const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `mcs_scores_${this.mode}_${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        }
    }

    const mcs = new MCSWorkspace();
    window.MCSWorkspace = mcs;
    window.setMCSMode = mode => mcs.setMode(mode);
    window.sortMCS = key => mcs.sortBy(key);
    window.toggleMCSCardFilter = p => mcs.toggleCardFilter(p);
    window.openMCSDrawer = (sym, exch) => mcs.openDrawer(sym, exch);
    window.closeMCSDrawer = () => mcs.closeDrawer();
    window.toggleMcsPillarDetail = pillarKey => {
        const el = document.getElementById(`mcs-pillar-detail-${pillarKey}`);
        if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => mcs.init());
    } else {
        mcs.init();
    }
}());
