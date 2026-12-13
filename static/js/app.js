var safeStorage = window.safeStorage || localStorage;

// Helper to safely initialize Lucide Icons on a container or document
window.initIcons = function(container) {
    if (window.lucide) {
        window.lucide.createIcons({
            root: container || document
        });
    }
};

// App state variables
let previousScanMap = {};
let stocksData = [];
let universeData = [];
let filteredStocks = [];
window.filteredStocks = filteredStocks;
let previousRegimeScore = 0; // Track previous regime score for delta calculation
let marketBreadth = {
  advances: 0, declines: 0, unchanged: 0, total: 0,
  adRatio: 0, adLine: 0,
  pctAboveSMA21: 0, pctAboveSMA50: 0, maBreadthScore: 0,
  pctNear52High: 0, avgRecommend: 0,
  regimeScore: 0, regimeBand: 'Neutral',
  regimeColor: '--accent-amber', regimeEmoji: '⚖️',
  scanStrength: 0, topBreadthSectors: [], weakBreadthSectors: [],
  new52Highs: 0, new52Lows: 0,
  allBreadthSectors: [],
};
const sparklineRegistry = new Map();
let sectors = new Set();
let currentSortField = 'market_cap_basic';
let currentSortOrder = 'desc';
let currentPage = 1;
const itemsPerPage = 50;
let activeStatFilter = null;
let activeDrawerChart = null;
let activeOverlayChart = null;
let activeKronosChart = null;
let activeKronosFullChart = null;
let activeKronosBacktestChart = null;
let activeEnsembleSeries = {};
let journalData = [];

// ── Stat card previous-value store ──
const statCardPrev = {
  total: 0,
  elite: 0,
  strong: 0,
  sectorLeader: 0,
  breakoutReady: 0,
};

// ── Market session tracking for NSE India (IST) ──
function getMarketStatus() {
    const now = new Date();
    // Convert to IST (UTC + 5.5 hours)
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istTime = new Date(now.getTime() + (now.getTimezoneOffset() * 60 * 1000) + istOffset);
    
    const day = istTime.getDay(); // 0 = Sunday, 6 = Saturday
    const hours = istTime.getHours();
    const minutes = istTime.getMinutes();
    const timeVal = hours * 100 + minutes;
    
    // Check weekend
    if (day === 0 || day === 6) {
        return { status: 'CLOSED', label: 'Market Closed (Weekend)', color: 'rgba(255,255,255,0.05)', text: '#94a3b8', badge: 'CLOSED' };
    }
    
    // Pre-market: 9:00 AM - 9:15 AM
    if (timeVal >= 900 && timeVal < 915) {
        return { status: 'PRE_MARKET', label: 'Pre-Market Session', color: 'rgba(245, 158, 11, 0.12)', text: '#fbbf24', badge: 'PRE-OPEN' };
    }
    
    // Regular trading: 9:15 AM - 3:30 PM
    if (timeVal >= 915 && timeVal < 1530) {
        return { status: 'OPEN', label: 'NSE India Market is Open', color: 'rgba(16, 185, 129, 0.12)', text: '#34d399', badge: 'OPEN' };
    }
    
    // Post-market / Closed
    return { status: 'CLOSED', label: 'Market Closed', color: 'rgba(255,255,255,0.05)', text: '#94a3b8', badge: 'CLOSED' };
}

function updateMarketStatusUI() {
    const market = getMarketStatus();
    const badge = document.getElementById('market-session-badge');
    
    if (badge) {
        badge.textContent = market.badge;
        badge.style.background = market.color;
        badge.style.borderColor = market.status === 'CLOSED' ? 'rgba(255,255,255,0.08)' : market.status === 'OPEN' ? 'rgba(16, 185, 129, 0.3)' : 'rgba(245, 158, 11, 0.3)';
        badge.style.color = market.text;
    }
}

/**
 * Animates a numeric value counting up/down to a target.
 * @param {HTMLElement} el     — the element whose textContent to update
 * @param {number} from        — starting value (pass previous value for delta animation)
 * @param {number} to          — target value
 * @param {number} duration    — ms, default 600
 * @param {Function} formatter — optional formatter fn, default integer
 */
function animateCount(el, from, to, duration = 600, formatter = Math.round) {
  if (!el) return;

  // Respect prefers-reduced-motion
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = formatter(to);
    return;
  }

  const start = performance.now();
  const delta = to - from;

  function step(now) {
    const elapsed = now - start;
    const progress = Math.min(elapsed / duration, 1);

    // Ease out cubic — fast start, soft landing
    const eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = formatter(from + delta * eased);

    if (progress < 1) requestAnimationFrame(step);
  }

  requestAnimationFrame(step);
}

/**
 * Call this after stocksData is updated from a scan or refresh.
 * @param {Object[]} stocks — the new stocksData array
 */
function updateStatCards(stocks) {
  if (!stocks) return;
  const counts = {
    total:        stocks.length,
    elite:        stocks.filter(s => (s.swingband || '').toLowerCase() === 'elite').length,
    strong:       stocks.filter(s => (s.swingband || '').toLowerCase() === 'strong').length,
    sectorLeader: stocks.filter(s => s.setupLabel === 'Sector Leader').length,
    breakoutReady: stocks.filter(s => s.setupLabel === 'Breakout Ready').length,
  };

  const keys = ['total', 'elite', 'strong', 'sectorLeader', 'breakoutReady'];
  const ids = ['stat-total', 'stat-elite', 'stat-strong', 'stat-sector-leader', 'stat-breakout'];
  const durations = [700, 600, 650, 600, 600];

  const isInitialLoad = Object.values(statCardPrev).every(v => v === 0);

  keys.forEach((key, idx) => {
    const el = document.getElementById(ids[idx]);
    if (!el) return;
    
    const prevVal = statCardPrev[key];
    const newVal = counts[key];
    
    // Stagger the count up on initial load (80ms delay per card)
    const delay = isInitialLoad ? idx * 80 : 0;

    // Trigger flash if value changed and it's not initial load
    if (!isInitialLoad && prevVal !== newVal) {
        const card = el.closest('.stat-card');
        if (card) {
            const flashColor = newVal > prevVal ? 'rgba(16, 185, 129, 0.45)' : 'rgba(239, 68, 68, 0.45)';
            card.style.transition = 'none';
            card.style.boxShadow = `0 0 20px ${flashColor}`;
            card.style.borderColor = flashColor;
            setTimeout(() => {
                card.style.transition = 'all 0.6s cubic-bezier(0.16, 1, 0.3, 1)';
                card.style.boxShadow = '';
                card.style.borderColor = '';
            }, 800);
        }
    }

    setTimeout(() => {
      animateCount(el, prevVal, newVal, durations[idx]);
    }, delay);

    // Update progress bars (percent relative to total)
    if (key !== 'total') {
      const progressKey = key === 'sectorLeader' ? 'leader' : key === 'breakoutReady' ? 'breakout' : key;
      const progressEl = document.getElementById(`progress-${progressKey}`);
      if (progressEl) {
        const pct = counts.total > 0 ? (newVal / counts.total) * 100 : 0;
        progressEl.style.width = `${pct}%`;
      }
    }
  });

  // Save for next animation cycle
  Object.assign(statCardPrev, counts);
}

// --- Shared UI factories ---
function makeBadge(text, classNames, title = '') {
    return `<span class="badge ${classNames}"${title ? ` title="${escapeHtml(title)}"` : ''}>${text}</span>`;
}

function makeSetupPill(label, confidence, tags = []) {
    let pillClass = 'setup-pill-early';
    if (label.includes('VCP')) pillClass = 'setup-pill-vcp';
    else if (label.includes('Cup & Handle')) pillClass = 'setup-pill-cup';
    else if (label.includes('High Tight Flag')) pillClass = 'setup-pill-flag';
    else if (label.includes('Long Base')) pillClass = 'setup-pill-base';
    else if (label.startsWith('Breakout Ready')) pillClass = 'setup-pill-breakout';
    else if (label.startsWith('Pullback to MA')) pillClass = 'setup-pill-pullback';
    else if (label.startsWith('Inside Bar Coil')) pillClass = 'setup-pill-coil';
    else if (label.startsWith('Stage 2 Camp')) pillClass = 'setup-pill-camp';
    else if (label.startsWith('Sector Leader')) pillClass = 'setup-pill-leader';
    else if (label.startsWith('Momentum Continuation')) pillClass = 'setup-pill-cont';
    else if (label.includes('Delivery Breakout')) pillClass = 'setup-pill-deliv-breakout';
    else if (label.includes('Stealth Accumulation')) pillClass = 'setup-pill-stealth';
    else if (label.includes('Episodic Surge')) pillClass = 'setup-pill-surge';

    const titleStr = tags && tags.length
        ? `Tags: ${tags.join(', ')}\nConfidence: ${confidence}%`
        : `Confidence: ${confidence}%`;
    return `<span class="setup-pill ${pillClass}" title="${escapeHtml(titleStr)}">${escapeHtml(label)}</span>`;
}

function makeFilterChip(value, label, activeValue, extraClass = '') {
    const isActive = activeValue === value;
    return `<button class="filter-chip${isActive ? ' active' : ''}${extraClass ? ' ' + extraClass : ''}" data-value="${value}" role="button" tabindex="0">${label}</button>`;
}

// Expose factories to window
window.makeBadge = makeBadge;
window.makeSetupPill = makeSetupPill;
window.makeFilterChip = makeFilterChip;

// Auto Refresh state
let autoRefreshInterval = null;
let secondsRemaining = 0;
const REFRESH_INTERVAL_SEC = 120;

// Announcements state
let loadedAnnouncements = [];
let lastFetchedAnnouncementsSymbols = [];
let isAnnouncementsLoading = false;

// Events (NSE Event Calendar) state
let loadedEvents = [];
let lastFetchedEventsSymbols = [];
let isEventsLoading = false;
let expandedEventId = null;

// News state
let loadedNews = {};
let isNewsLoading = false;

// Deals (NSE Block/Bulk Deals) state
let loadedDeals = [];
let dealsTradeDate = '';
let dealsMarketStatus = '';
let isDealsLoading = false;
let lastFetchedDealsSymbols = [];
let expandedDealIdx = null;

// Elements
const btnScan = document.getElementById('btn-scan');
const scanSpinner = document.getElementById('scan-spinner');
const searchInput = document.getElementById('search-input');
const btnSectors = document.getElementById('btn-sectors');
const sectorsDropdown = document.getElementById('sectors-dropdown');
const selectedSectorLabel = document.getElementById('selected-sector-label');
const btnDots = document.getElementById('btn-dots');
const dotsDropdown = document.getElementById('dots-dropdown');
const selectedDotsLabel = document.getElementById('selected-dots-label');
const tableBody = document.getElementById('table-body');
const showingText = document.getElementById('showing-text');
const btnExport = document.getElementById('btn-export');
const btnSaveSnapshot = document.getElementById('btn-save-snapshot');
const btnColumns = document.getElementById('btn-columns');
const columnDropdown = document.getElementById('column-dropdown');

const btnIms = document.getElementById('btn-ims');
const imsDropdown = document.getElementById('ims-dropdown');
const selectedImsLabel = document.getElementById('selected-ims-label');
const btnSwing = document.getElementById('btn-swing');
const swingDropdown = document.getElementById('swing-dropdown');
const selectedSwingLabel = document.getElementById('selected-swing-label');
const btnCandle = document.getElementById('btn-candle');
const candleDropdown = document.getElementById('candle-dropdown');
const selectedCandleLabel = document.getElementById('selected-candle-label');
const btnVolumeFilter = document.getElementById('btn-volume-filter');
const volumeFilterDropdown = document.getElementById('volume-filter-dropdown');
const selectedVolumeFilterLabel = document.getElementById('selected-volume-filter-label');
const btnQuickSwing = document.getElementById('btn-quick-swing');
const autoRefreshCheckbox = document.getElementById('auto-refresh-checkbox');
const autoRefreshCountdownEl = document.getElementById('auto-refresh-countdown');

let selectedSector = 'all';
let currentSetupFilter = 'all';
let currentMtfFilter = 'all';

// Active screener tab
let currentTab = 'overview';

// Master columns config per Screener table (single configurable Overview + dedicated R:R Setups tab)
const masterColumnsConfig = {
    overview: [
        { id: 'ticker', name: 'Ticker', sortField: 'clean_ticker', isVisible: true, align: 'left', canToggle: false },
        { id: 'description', name: 'Company', sortField: 'description', isVisible: true, align: 'left', canToggle: true },
        { id: 'close', name: 'Price (₹)', sortField: 'close', isVisible: true, align: 'right', canToggle: true },
        { id: 'change', name: 'Chg %', sortField: 'change', isVisible: true, align: 'right', canToggle: true },
        { id: 'relative_strength_rating', name: 'RS', sortField: 'relative_strength_rating', isVisible: true, align: 'right', canToggle: true, tooltip: 'Relative Strength percentile vs peers (0‑100). Higher is stronger.' },
        { id: 'setupLabel', name: 'Setup', sortField: 'setupLabel', isVisible: true, align: 'center', canToggle: true },
        { id: 'stage', name: 'Stage', sortField: 'stage_label', isVisible: true, align: 'center', canToggle: true, tooltip: 'Stock Stage (Stan Weinstein 1-4 classification)' },
        { id: 'swingscore', name: 'Swing', sortField: 'swingscore', isVisible: true, align: 'center', canToggle: true, tooltip: 'Swing Momentum Score (1-10): Daily swing alignment rating based on consolidation breaks and candle structure.' },
        { id: 'intraday_score', name: 'IMS', sortField: 'intraday_score', isVisible: true, align: 'center', canToggle: true, tooltip: 'Intraday Momentum Score (1-10): Aggregated NLP catalyst and tick volume velocity rating.' },
        { id: 'relative_volume', name: 'RVOL', sortField: 'relative_volume', isVisible: true, align: 'right', canToggle: true, tooltip: 'Relative Volume vs 10-day average.' },
        { id: 'delivery_pct', name: 'Deliv %', sortField: 'delivery_pct', isVisible: true, align: 'right', canToggle: true, tooltip: 'Official NSE Bhavcopy Delivery %: >50% signifies institutional accumulation.' },
        { id: 'atr_pct', name: 'ATR %', sortField: 'atr_pct', isVisible: true, align: 'right', canToggle: true, tooltip: '14-period Average True Range as % of price.' },
        { id: 'perf_m', name: '1M %', sortField: 'perf_m', isVisible: true, align: 'right', canToggle: true },
        { id: 'sector', name: 'Sector', sortField: 'sector', isVisible: false, align: 'left', canToggle: true },
        { id: 'mtfScore', name: 'MTF', sortField: 'mtfScore', isVisible: false, align: 'center', canToggle: true, tooltip: 'Multi-Timeframe Confirmation: checks if weekly and monthly trends align with the setup.' },
        { id: 'composite_score', name: 'Rank', sortField: 'composite_score', isVisible: false, align: 'right', canToggle: true, tooltip: 'Unified Composite Rank (0-100): Equal-weighted blend of Momentum/RS and Institutional Delivery Score.' },
        { id: 'day_range', name: 'Day Range', sortField: 'day_range_pct', isVisible: false, align: 'center', canToggle: true },
        { id: 'volume', name: 'Volume', sortField: 'volume', isVisible: false, align: 'right', canToggle: true },
        { id: 'perf_w', name: '1W Perf (%)', sortField: 'perf_w', isVisible: false, align: 'right', canToggle: true },
        { id: 'perf_3m', name: '3M Perf (%)', sortField: 'perf_3m', isVisible: false, align: 'right', canToggle: true },
        { id: 'mkt_cap_cr', name: 'Mkt Cap (Cr)', sortField: 'mkt_cap_cr', isVisible: false, align: 'right', canToggle: true },
        { id: 'ivf_score', name: 'Volume Force', sortField: 'ivf_score', isVisible: false, align: 'center', canToggle: true, tooltip: 'Institutional Volume Force Score: RVOL × Close Location. Detects institutional accumulation vs retail fakeouts.' },
        { id: 'accumulation_score', name: 'Inst Score', sortField: 'accumulation_score', isVisible: false, align: 'right', canToggle: true, tooltip: 'Institutional Accumulation Score (0-100): Combines delivery %, volume surge, and delivery expansion.' },
        { id: 'gap', name: 'Gap (%)', sortField: 'gap', isVisible: false, align: 'right', canToggle: true },
        { id: 'change_from_open', name: 'Chg Open (%)', sortField: 'change_from_open', isVisible: false, align: 'right', canToggle: true },
        { id: 'vwap', name: 'VWAP (₹)', sortField: 'VWAP', isVisible: false, align: 'right', canToggle: true },
        { id: 'rsi', name: 'RSI', sortField: 'RSI', isVisible: false, align: 'right', canToggle: true },
        { id: 'pct_above_low', name: 'Above 52W Low (%)', sortField: 'pct_above_low', isVisible: false, align: 'right', canToggle: true },
        { id: 'turnover_m', name: 'Avg Turnover (Cr)', sortField: 'turnover_m', isVisible: false, align: 'right', canToggle: true },
        { id: 'days_in_scan', name: 'Days in Scan', sortField: 'days_in_scan', isVisible: false, align: 'center', canToggle: true, tooltip: 'Consecutive trading days this stock has been in the scan.' },
        { id: 'first_seen', name: 'First Seen', sortField: 'first_seen', isVisible: false, align: 'center', canToggle: true, tooltip: 'First date this stock appeared in the scan.' },
        { id: 'times_seen_20d', name: 'Seen (20d)', sortField: 'times_seen_20d', isVisible: false, align: 'center', canToggle: true, tooltip: 'Number of times this stock appeared in the scan in the last 20 days.' },
        { id: 're_entry', name: 'Re-entry', sortField: 're_entry', isVisible: false, align: 'center', canToggle: true, tooltip: 'Indicates if the stock fell off the scan previously and has returned today.' },
        { id: 'upcoming_earnings', name: 'Earnings', sortField: 'upcoming_earnings', isVisible: false, align: 'center', canToggle: true, tooltip: 'Next upcoming earnings report date.' },
        { id: 'pe_ratio', name: 'P/E', sortField: 'pe_ratio', isVisible: false, align: 'right', canToggle: true, tooltip: 'Price to Earnings Ratio.' },
        { id: 'roe', name: 'ROE (%)', sortField: 'roe', isVisible: false, align: 'right', canToggle: true, tooltip: 'Return on Equity (>15% is strong).' },
        { id: 'roce', name: 'ROCE (%)', sortField: 'roce', isVisible: false, align: 'right', canToggle: true, tooltip: 'Return on Capital Employed.' },
        { id: 'ebitda_margin', name: 'EBITDA Margin (%)', sortField: 'ebitda_margin', isVisible: false, align: 'right', canToggle: true, tooltip: 'Operating profitability %.' },
        { id: 'debt_to_equity', name: 'D/E Ratio', sortField: 'debt_to_equity', isVisible: false, align: 'right', canToggle: true, tooltip: 'Debt to Equity ratio.' },
        { id: 'revenue_growth_yoy', name: 'Rev Growth YoY (%)', sortField: 'revenue_growth_yoy', isVisible: false, align: 'right', canToggle: true, tooltip: 'Year-over-Year revenue growth %.' }
    ]
};

// Column configuration state - points to the active tab's config
let columnsConfig = masterColumnsConfig.overview;


// Stat Elements
// Legacy stats (replaced by stat cards)
// const valScanned = document.getElementById('val-scanned');
// const valMatched = document.getElementById('val-matched');

const setupFilterChips = document.querySelectorAll('#setup-filter-chips .filter-chip');
// val-gainer elements replaced by dynamic top-gainers-list container



// Helper: format nullable fundamental values
function renderFundVal(val, decimals, suffix) {
    if (val == null || isNaN(val)) return '<span class="val-na">—</span>';
    const s = suffix || '';
    return val.toFixed(decimals) + s;
}

// Ensure the openUpgradeModal exists as an empty placeholder if not defined
window.openUpgradeModal = window.openUpgradeModal || function() {
    alert("Upgrade modal coming soon!");
};

// Canonical reset helper used across empty state, quick-rail reset, and drawer clear
window.resetAllScreenerFilters = function() {
    if (searchInput) searchInput.value = '';

    const rangeIds = [
        'filter-rsi-min', 'filter-rsi-max', 'filter-rs-rating-min', 'filter-rs-rating-max',
        'filter-rvol-min', 'filter-rvol-max',
        'filter-change-min', 'filter-change-max',
        'filter-pe-min', 'filter-pe-max',
        'filter-deliv-min', 'filter-deliv-max'
    ];
    rangeIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });

    setSelect('filter-ims', 'selected-ims-label', 'all');
    setSelect('filter-swing', 'selected-swing-label', 'all');
    setSelect('filter-candle', 'selected-candle-label', 'all');

    const volInput = document.getElementById('filter-volume-alert');
    if (volInput) volInput.value = 'all';
    if (selectedVolumeFilterLabel) selectedVolumeFilterLabel.textContent = 'All Volume';
    document.querySelectorAll('#volume-filter-dropdown .select-dropdown-item').forEach(item => {
        item.classList.remove('active');
        const chk = item.querySelector('input[type="checkbox"]');
        if (chk) chk.checked = false;
    });

    const resetChipBar = (selector) => {
        const chips = document.querySelectorAll(`${selector} .filter-chip`);
        chips.forEach(c => c.classList.toggle('active', c.dataset.value === 'all'));
    };
    resetChipBar('#setup-filter-chips');
    resetChipBar('#mtf-filter-chips');
    resetChipBar('#stage-filter-chips');
    resetChipBar('#near-high-chips');
    currentSetupFilter = 'all';
    currentMtfFilter = 'all';

    activeStatFilter = null;
    document.querySelectorAll('.stat-card').forEach(card => card.classList.remove('active'));

    selectedSector = 'all';
    if (selectedSectorLabel) selectedSectorLabel.textContent = 'All Sectors';
    document.querySelectorAll('#sectors-dropdown .select-dropdown-item').forEach(item => {
        item.classList.toggle('active', item.dataset.sector === 'all');
    });

    const presetLabel = document.getElementById('selected-preset-label');
    if (presetLabel) presetLabel.textContent = 'Load Preset...';
    document.querySelectorAll('#preset-dropdown .select-dropdown-item').forEach(item => {
        item.classList.remove('active');
    });

    filterAndRender();
};

window.resetScreenerFilters = window.resetAllScreenerFilters;

// Initialize event listeners
document.addEventListener('DOMContentLoaded', () => {
    window.initIcons();
    // Fetch trading holidays dynamically
    fetch('/api/nse-holidays')
        .then(res => res.json())
        .then(data => {
            if (data && data.holidays) {
                window.nseHolidays = new Set(data.holidays);
                console.log(`[EnsembleCast] Loaded ${window.nseHolidays.size} trading holidays dynamically.`);
            }
        })
        .catch(err => console.error('[EnsembleCast] Failed to fetch trading holidays:', err));

    // Request Notification permission
    if ("Notification" in window && Notification.permission !== "granted" && Notification.permission !== "denied") {
        Notification.requestPermission();
    }

    // Setup Watchlist state
    initWatchlist();

    // Initialize Smart Alert Engine UI
    if (typeof AlertEngine !== 'undefined') {
        AlertEngine.initUI();
    }

    // Initialize market status tracking
    updateMarketStatusUI();

// Global Stage Filtering Helper (switches to Screener before filtering)
window.filterScreenerByStage = function(stage) {
    if (!stage) return;
    const targetVal = (stage === 'Unknown' || stage === 'all') ? 'all' : stage;

    // Ensure Screener workspace is visible before toggling filter & scrolling
    const screenerTab = document.querySelector('.workspace-tab[data-view="screener"]');
    if (document.getElementById('view-screener')?.classList.contains('active') === false) {
        if (screenerTab) {
            screenerTab.click();
        } else if (typeof window.switchWorkspace === 'function') {
            window.switchWorkspace('screener');
        }
    }

    const chip = document.querySelector(`#stage-filter-chips .filter-chip[data-value="${targetVal}"]`);
    if (chip) {
        const chips = document.querySelectorAll('#stage-filter-chips .filter-chip');
        chips.forEach(c => c.classList.remove('active'));
        chip.classList.add('active');

        const rangePanel = document.getElementById('range-filters-panel');
        if (rangePanel && !rangePanel.classList.contains('expanded')) {
            const rangeToggle = document.getElementById('range-filter-toggle');
            if (rangeToggle) rangeToggle.click();
        }

        if (typeof filterAndRender === 'function') {
            filterAndRender();
        }

        setTimeout(() => {
            const table = document.getElementById('screener-table');
            if (table) {
                table.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, 80);

        if (typeof showToast === 'function') {
            showToast(`Filtered screener to ${stage}`, 'success');
        }
    }
};

let stageDistChartInstance = null;
let stageHistoryChartInstance = null;

function refreshStageTelemetry() {
    const fontBody = "'Geist', system-ui, sans-serif";
    const fontMono = "'IBM Plex Mono', monospace";

    fetch('/api/v1/stage-analyzer/results')
        .then(res => res.json())
        .then(data => {
            const stageCounts = { 'Stage 1': 0, 'Stage 2': 0, 'Stage 3': 0, 'Stage 4': 0, 'Unknown': 0 };
            Object.values(data || {}).forEach(entry => {
                let stage = (entry.score && entry.score.stage) || entry.stage || 'Unknown';
                if (stage === 'mid') stage = 'Stage 1';
                else if (stage === 'early') stage = 'Stage 2';
                else if (stage === 'late') stage = 'Stage 4';
                else if (stage === 'unknown') stage = 'Unknown';

                if (stageCounts[stage] !== undefined) {
                    stageCounts[stage]++;
                } else {
                    stageCounts['Unknown']++;
                }
            });

            const knownTotal = (stageCounts['Stage 1'] + stageCounts['Stage 2'] + stageCounts['Stage 3'] + stageCounts['Stage 4']) || 1;
            const stageKeys = ['Stage 1', 'Stage 2', 'Stage 3', 'Stage 4'];
            stageKeys.forEach((key, idx) => {
                const count = stageCounts[key] || 0;
                const pct = Math.round((count / knownTotal) * 100);
                const countEl = document.getElementById(`stage-count-${idx + 1}`);
                const pctEl = document.getElementById(`stage-pct-${idx + 1}`);
                if (countEl) countEl.textContent = `${count}`;
                if (pctEl) pctEl.textContent = `${pct}%`;
            });

            const distCanvas = document.getElementById('stage-distribution-chart');
            if (!distCanvas) return;

            const labels = stageCounts['Unknown'] > 0 ? [...stageKeys, 'Unknown'] : stageKeys;
            const values = labels.map(k => stageCounts[k] || 0);
            const colors = labels.map(k => ({
                'Stage 1': '#f59e0b',
                'Stage 2': '#10b981',
                'Stage 3': '#8b5cf6',
                'Stage 4': '#ef4444',
                'Unknown': '#64748b'
            }[k]));

            if (stageDistChartInstance) {
                stageDistChartInstance.destroy();
            }

            stageDistChartInstance = new Chart(distCanvas.getContext('2d'), {
                type: 'doughnut',
                data: {
                    labels,
                    datasets: [{
                        data: values,
                        backgroundColor: colors,
                        borderWidth: 2,
                        borderColor: '#0f172a',
                        hoverOffset: 4
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '70%',
                    onClick: (event, elements, chart) => {
                        if (elements && elements.length > 0) {
                            const index = elements[0].index;
                            const label = chart.data.labels[index];
                            if (window.filterScreenerByStage) {
                                window.filterScreenerByStage(label);
                            }
                        }
                    },
                    plugins: {
                        legend: {
                            position: 'bottom',
                            labels: {
                                color: '#cbd5e1',
                                font: { family: fontBody, size: 11, weight: '600' },
                                padding: 10,
                                usePointStyle: true,
                                pointStyle: 'circle',
                                boxWidth: 7
                            }
                        },
                        tooltip: {
                            backgroundColor: '#0f172a',
                            borderColor: 'rgba(148, 163, 184, 0.28)',
                            borderWidth: 1,
                            titleColor: '#f8fafc',
                            titleFont: { family: fontBody, weight: '700', size: 12 },
                            bodyColor: '#cbd5e1',
                            bodyFont: { family: fontMono, size: 11 },
                            padding: 10,
                            cornerRadius: 6
                        }
                    }
                }
            });
        })
        .catch(err => console.error('Failed to load stage analyzer results:', err));

    fetch('/api/v1/stage-analyzer/history')
        .then(res => res.json())
        .then(history => {
            const dates = Object.keys(history || {}).sort();
            const lineCanvas = document.getElementById('stage-history-chart');
            if (!lineCanvas) return;

            if (stageHistoryChartInstance) {
                stageHistoryChartInstance.destroy();
            }

            const hasUnknown = dates.some(d => (history[d]['Unknown'] || 0) > 0);
            const datasets = [
                { label: 'Stage 1', key: 'Stage 1', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.06)' },
                { label: 'Stage 2', key: 'Stage 2', color: '#10b981', bg: 'rgba(16, 185, 129, 0.08)' },
                { label: 'Stage 3', key: 'Stage 3', color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.06)' },
                { label: 'Stage 4', key: 'Stage 4', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.06)' }
            ];
            if (hasUnknown) {
                datasets.push({ label: 'Unknown', key: 'Unknown', color: '#64748b', bg: 'rgba(100, 116, 139, 0.04)' });
            }

            stageHistoryChartInstance = new Chart(lineCanvas.getContext('2d'), {
                type: 'line',
                data: {
                    labels: dates,
                    datasets: datasets.map(ds => ({
                        label: ds.label,
                        data: dates.map(d => history[d][ds.key] || 0),
                        borderColor: ds.color,
                        backgroundColor: ds.bg,
                        borderWidth: 2,
                        tension: 0.3,
                        pointRadius: 0,
                        pointHoverRadius: 4,
                        fill: true
                    }))
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: {
                        legend: {
                            position: 'bottom',
                            labels: {
                                color: '#cbd5e1',
                                font: { family: fontBody, size: 11, weight: '600' },
                                padding: 12,
                                usePointStyle: true,
                                pointStyle: 'circle',
                                boxWidth: 7
                            }
                        },
                        tooltip: {
                            backgroundColor: '#0f172a',
                            borderColor: 'rgba(148, 163, 184, 0.28)',
                            borderWidth: 1,
                            titleColor: '#f8fafc',
                            titleFont: { family: fontMono, weight: '700', size: 11 },
                            bodyColor: '#cbd5e1',
                            bodyFont: { family: fontMono, size: 11 },
                            padding: 10,
                            cornerRadius: 6
                        }
                    },
                    scales: {
                        x: {
                            grid: { color: 'rgba(148, 163, 184, 0.07)', drawBorder: false },
                            ticks: { color: '#94a3b8', font: { family: fontMono, size: 10 }, maxTicksLimit: 10 }
                        },
                        y: {
                            grid: { color: 'rgba(148, 163, 184, 0.07)', drawBorder: false },
                            ticks: { color: '#94a3b8', font: { family: fontMono, size: 10 }, precision: 0 },
                            beginAtZero: true
                        }
                    }
                }
            });
        })
        .catch(err => console.error('Failed to load stage analyzer history:', err));
}

refreshStageTelemetry();
window.refreshStageTelemetry = refreshStageTelemetry;

// Wire Dashboard Stage Cycle Snapshot vs 30D Trend switcher
const stageToggleWrap = document.getElementById('dashboard-stage-view-toggle');
if (stageToggleWrap) {
    stageToggleWrap.addEventListener('click', (e) => {
        const btn = e.target.closest('.dash-seg-btn');
        if (!btn) return;
        const mode = btn.dataset.stageView;
        stageToggleWrap.querySelectorAll('.dash-seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        const snapPane = document.getElementById('stage-pane-snapshot');
        const histPane = document.getElementById('stage-pane-history');
        if (snapPane) snapPane.classList.toggle('hidden', mode !== 'snapshot');
        if (histPane) histPane.classList.toggle('hidden', mode !== 'history');
        if (mode === 'history' && stageHistoryChartInstance) {
            setTimeout(() => stageHistoryChartInstance.resize(), 20);
        } else if (mode === 'snapshot' && stageDistChartInstance) {
            setTimeout(() => stageDistChartInstance.resize(), 20);
        }
    });
}

// Wire keyboard support on Stage cards
if (typeof makeKeyboardClickable === 'function') {
    makeKeyboardClickable('.stage-card');
} else {
    document.querySelectorAll('.stage-card').forEach(card => {
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                card.click();
            }
        });
    });
}

// Wire Dashboard Top Setups filter pills & Sector Heatmap sort toggle
const dashSetupsFilterBar = document.getElementById('dashboard-setups-filter-bar');
if (dashSetupsFilterBar) {
    dashSetupsFilterBar.addEventListener('click', (e) => {
        const btn = e.target.closest('.dash-seg-btn');
        if (!btn) return;
        window.dashboardSetupTab = btn.dataset.setupTab || 'elite';
        dashSetupsFilterBar.querySelectorAll('.dash-seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        if (typeof renderDashboardTopSetups === 'function') renderDashboardTopSetups();
    });
}

const dashSectorSortBar = document.getElementById('dashboard-sector-sort');
if (dashSectorSortBar) {
    dashSectorSortBar.addEventListener('click', (e) => {
        const btn = e.target.closest('.dash-seg-btn');
        if (!btn) return;
        window.dashboardSectorSortMode = btn.dataset.sectorSort || 'score';
        dashSectorSortBar.querySelectorAll('.dash-seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        if (typeof renderDashboardSectorHeatmap === 'function') renderDashboardSectorHeatmap();
    });
}

    setInterval(updateMarketStatusUI, 5000);



    // Primary Workspace Navigation Tabs
    const workspaceTabs = document.querySelectorAll('.workspace-tab');
    const workspaceViews = document.querySelectorAll('.workspace-view');
    const slidingCap = document.querySelector('.workspace-sliding-cap');

    function updateSlidingCap(activeTab) {
        if (!slidingCap || !activeTab) return;
        slidingCap.style.left = `${activeTab.offsetLeft}px`;
        slidingCap.style.width = `${activeTab.offsetWidth}px`;
    }

    window.recalculateActiveTabHighlight = function() {
        setTimeout(() => {
            const activeTab = document.querySelector('.workspace-tab.active');
            if (activeTab && slidingCap) {
                slidingCap.style.left = `${activeTab.offsetLeft}px`;
                slidingCap.style.width = `${activeTab.offsetWidth}px`;
            }
        }, 50);
    };

    function switchWorkspace(viewName) {
        workspaceTabs.forEach(tab => {
            if (tab.dataset.view === viewName) {
                tab.classList.add('active');
                updateSlidingCap(tab);
            } else {
                tab.classList.remove('active');
            }
        });

        workspaceViews.forEach(view => {
            if (view.id === `view-${viewName}`) {
                view.classList.add('active');
            } else {
                view.classList.remove('active');
            }
        });

        // Trigger rendering or data updates on tab entry
        if (viewName === 'dashboard') {
            if (typeof renderDashboardTopSetups === 'function') renderDashboardTopSetups();
            if (typeof renderDashboardWatchlistPulse === 'function') renderDashboardWatchlistPulse();
            if (typeof stageDistChartInstance !== 'undefined' && stageDistChartInstance) {
                setTimeout(() => stageDistChartInstance.resize(), 30);
            }
            if (typeof stageHistoryChartInstance !== 'undefined' && stageHistoryChartInstance) {
                setTimeout(() => stageHistoryChartInstance.resize(), 30);
            }
        } else if (viewName === 'watchlist') {
            const jc = document.getElementById('journal-container');
            if (jc) {
                jc.style.display = 'flex';
                jc.style.flexDirection = 'column';
            }
            if (typeof renderJournal === 'function') {
                renderJournal();
                const openTrades = (journalData || []).filter(t => t.status === 'open');
                if (openTrades.length > 0) {
                    const lastPriceRefresh = parseInt(safeStorage.getItem('journal_price_refresh_ts') || '0');
                    const now = Date.now();
                    const TWO_MINUTES = 2 * 60 * 1000;
                    if ((now - lastPriceRefresh) > TWO_MINUTES) {
                        if (typeof window.updateJournalLivePrices === 'function') {
                            window.updateJournalLivePrices();
                            safeStorage.setItem('journal_price_refresh_ts', now.toString());
                        }
                    }
                }
            }
        } else if (viewName === 'rrg') {
            const rc = document.getElementById('rrg-container');
            if (rc) rc.style.display = 'flex';
            if (typeof renderRRG === 'function') renderRRG();
        } else if (viewName === 'intraday') {
            const ic = document.getElementById('intraday-container');
            if (ic) ic.style.display = 'flex';
            if (typeof renderIntradayWorkspace === 'function') renderIntradayWorkspace();

        } else if (viewName === 'ipo') {
            if (typeof renderIPOWorkspace === 'function') renderIPOWorkspace();
        } else if (viewName === 'ep') {
            if (typeof renderEPWorkspace === 'function') renderEPWorkspace();
        } else if (viewName === 'bull-snort') {
            if (typeof renderBullSnortWorkspace === 'function') renderBullSnortWorkspace();
        } else if (viewName === 'screener') {
            // Redirect from sub-tabs promoted to top-level views
            if (currentTab === 'journal') {
                const watchlistTab = document.querySelector('.workspace-tab[data-view="watchlist"]');
                if (watchlistTab) {
                    watchlistTab.click();
                } else {
                    switchWorkspace('watchlist');
                }
                return;
            }
            if (currentTab === 'rrg') {
                const rrgTab = document.querySelector('.workspace-tab[data-view="rrg"]');
                if (rrgTab) {
                    rrgTab.click();
                } else {
                    switchWorkspace('rrg');
                }
                return;
            }
            if (currentTab === 'intraday') {
                const intradayTab = document.querySelector('.workspace-tab[data-view="intraday"]');
                if (intradayTab) {
                    intradayTab.click();
                } else {
                    switchWorkspace('intraday');
                }
                return;
            }
        } else if (viewName === 'multiyear-breakout') {
            if (window.multiyearBreakout && typeof window.multiyearBreakout.fetchData === 'function') {
                window.multiyearBreakout.fetchData();
            }
        } else if (viewName === 'momentum-score') {
            if (typeof fetchMCSData === 'function') fetchMCSData();
            if (typeof pollMCSJobStatus === 'function') pollMCSJobStatus();
        }
        
        safeStorage.setItem('momentum_active_workspace', viewName);
    }

    // Expose switchWorkspace globally for all modules and interaction components
    window.switchWorkspace = switchWorkspace;

    if (workspaceTabs.length > 0) {
        workspaceTabs.forEach(tab => {
            tab.addEventListener('click', () => {
                if (tab.dataset.view) {
                    switchWorkspace(tab.dataset.view);
                }
            });
        });

        // Restore cached workspace selection or default to dashboard
        const cachedWorkspace = safeStorage.getItem('momentum_active_workspace') || 'dashboard';
        switchWorkspace(cachedWorkspace);

        window.addEventListener('resize', () => {
            const activeTab = document.querySelector('.workspace-tab.active');
            updateSlidingCap(activeTab);
        });

        // Initial delay positioning to allow CSS animations and flex layouts to compute width
        setTimeout(() => {
            const activeTab = document.querySelector('.workspace-tab.active');
            updateSlidingCap(activeTab);
        }, 200);
    }

    // Theme toggle logic
    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
        themeBtn.addEventListener('click', () => {
            const currentTheme = document.body.getAttribute('data-theme') || 'dark';
            const newTheme = currentTheme === 'light' ? 'dark' : 'light';
            document.body.setAttribute('data-theme', newTheme);
            safeStorage.setItem('app-theme', newTheme);
            
            // Sync active TradingView chart
            if (activeDrawerChart) {
                const themeOpts = getChartThemeOptions(newTheme);
                activeDrawerChart.applyOptions({
                    layout: themeOpts.layout,
                    grid: themeOpts.grid,
                    crosshair: themeOpts.crosshair,
                });
            }
            if (activeOverlayChart) {
                const themeOpts = getChartThemeOptions(newTheme);
                activeOverlayChart.applyOptions({
                    layout: themeOpts.layout,
                    grid: themeOpts.grid,
                    crosshair: themeOpts.crosshair,
                });
            }
        });
    }

    // Run an initial scan on load
    runScan();
    
    // Scan button listener
    if (btnScan) btnScan.addEventListener('click', runScan);
    
    // Export button listener
    if (btnExport) btnExport.addEventListener('click', exportToExcel);

    // Inline Snapshot Confirmation Popover (non-blocking alternative to confirm()/alert())
    const snapshotPop = document.getElementById('snapshot-confirm-pop');
    const snapshotConfirmText = document.getElementById('snapshot-confirm-text');
    const btnSnapshotConfirm = document.getElementById('btn-snapshot-confirm');
    const btnSnapshotCancel = document.getElementById('btn-snapshot-cancel');

    if (btnSaveSnapshot && snapshotPop) {
        btnSaveSnapshot.addEventListener('click', (e) => {
            e.stopPropagation();
            if (snapshotConfirmText) {
                const count = Array.isArray(filteredStocks) ? filteredStocks.length : 0;
                snapshotConfirmText.textContent = `Save ${count} matched stock${count === 1 ? '' : 's'} to daily scan history for persistence tracking?`;
            }
            snapshotPop.classList.toggle('hidden');
        });
        if (btnSnapshotCancel) {
            btnSnapshotCancel.addEventListener('click', () => snapshotPop.classList.add('hidden'));
        }
        if (btnSnapshotConfirm) {
            btnSnapshotConfirm.addEventListener('click', () => {
                snapshotPop.classList.add('hidden');
                saveSnapshot();
            });
        }
    } else if (btnSaveSnapshot) {
        btnSaveSnapshot.addEventListener('click', saveSnapshot);
    }

    // Quick Sort Swing Setup
    if (btnQuickSwing) {
        btnQuickSwing.addEventListener('click', () => {
            if (currentTab === 'rr-setups') {
                rrSortField = 'swingscore';
                rrSortOrder = 'desc';
                if (typeof syncRRHeaderSortIndicators === 'function') syncRRHeaderSortIndicators();
                renderRRTable(rrSetupsData);
            } else {
                currentSortField = 'swingscore';
                currentSortOrder = 'desc';
                currentPage = 1;
                sortStocks();
                renderTableHeader();
                renderTable();
            }
            btnQuickSwing.classList.add('active');
        });
    }

    // Inline Quick-Filter Rail listeners (bidirectional sync with drawer controls)
    document.querySelectorAll('#quick-filter-rail .quick-filter-pill[data-quick-filter]').forEach(pill => {
        pill.addEventListener('click', () => {
            const key = pill.dataset.quickFilter;
            if (key === 'stage2') {
                const activeStage = document.querySelector('#stage-filter-chips .filter-chip.active')?.dataset.value || 'all';
                const targetVal = activeStage === 'Stage 2' ? 'all' : 'Stage 2';
                document.querySelectorAll('#stage-filter-chips .filter-chip').forEach(c => {
                    c.classList.toggle('active', c.dataset.value === targetVal);
                });
            } else if (key === 'breakout' || key === 'pullback') {
                const targetSetup = key === 'breakout' ? 'Breakout Ready' : 'Pullback to MA';
                currentSetupFilter = currentSetupFilter === targetSetup ? 'all' : targetSetup;
                document.querySelectorAll('#setup-filter-chips .filter-chip').forEach(c => {
                    c.classList.toggle('active', c.dataset.value === currentSetupFilter);
                });
            } else if (key === 'rs80') {
                const rsMinInput = document.getElementById('filter-rs-rating-min');
                if (rsMinInput) {
                    const current = parseFloat(rsMinInput.value);
                    rsMinInput.value = (!isNaN(current) && current >= 80) ? '' : '80';
                }
            } else if (key === 'near52w') {
                const activeNear = document.querySelector('#near-high-chips .filter-chip.active')?.dataset.value || 'all';
                const targetVal = activeNear === 'yes' ? 'all' : 'yes';
                document.querySelectorAll('#near-high-chips .filter-chip').forEach(c => {
                    c.classList.toggle('active', c.dataset.value === targetVal);
                });
            } else if (key === 'swing-elite') {
                const swingInput = document.getElementById('filter-swing');
                const nextVal = swingInput && swingInput.value === 'elite' ? 'all' : 'elite';
                setSelect('filter-swing', 'selected-swing-label', nextVal);
            }
            filterAndRender();
        });
    });
    
    // Setup Filter Chips listeners
    if (setupFilterChips) {
        setupFilterChips.forEach(chip => {
            chip.addEventListener('click', () => {
                setupFilterChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                currentSetupFilter = chip.dataset.value;
                filterAndRender();
            });
        });
    }
    
    // MTF Filter Chips listeners
    const mtfFilterChips = document.querySelectorAll('#mtf-filter-chips .filter-chip');
    if (mtfFilterChips.length > 0) {
        mtfFilterChips.forEach(chip => {
            chip.addEventListener('click', () => {
                mtfFilterChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                currentMtfFilter = chip.dataset.value;
                filterAndRender();
            });
        });
    }

    // Stage Filter Chips listeners
    const stageFilterChips = document.querySelectorAll('#stage-filter-chips .filter-chip');
    if (stageFilterChips.length > 0) {
        stageFilterChips.forEach(chip => {
            chip.addEventListener('click', () => {
                stageFilterChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                filterAndRender();
            });
        });
    }

    // Near 52W High Filter Chips listeners
    const nearHighFilterChips = document.querySelectorAll('#near-high-chips .filter-chip');
    if (nearHighFilterChips.length > 0) {
        nearHighFilterChips.forEach(chip => {
            chip.addEventListener('click', () => {
                nearHighFilterChips.forEach(c => c.classList.remove('active'));
                chip.classList.add('active');
                filterAndRender();
            });
        });
    }
    
    // Filtering listeners
    searchInput.addEventListener('input', filterAndRender);
    
    // Range Filters event listeners
    const rangeFilterInputs = [
        'filter-rvol-min', 'filter-rvol-max',
        'filter-change-min', 'filter-change-max',
        'filter-pe-min', 'filter-pe-max',
        'filter-rsi-min', 'filter-rsi-max',
        'filter-rs-rating-min', 'filter-rs-rating-max',
        'filter-deliv-min', 'filter-deliv-max',
        'filter-ims', 'filter-swing', 'filter-candle', 'filter-volume-alert'
    ];
    rangeFilterInputs.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            const eventName = el.tagName === 'SELECT' ? 'change' : 'input';
            el.addEventListener(eventName, filterAndRender);
        }
    });

    const rangeToggle = document.getElementById('range-filter-toggle');
    const rangePanel = document.getElementById('range-filters-panel');
    if (rangeToggle && rangePanel) {
        rangeToggle.addEventListener('click', () => {
            rangePanel.classList.toggle('expanded');
        });
    }
    
    const btnClearRangeFilters = document.getElementById('btn-clear-range-filters');
    if (btnClearRangeFilters) {
        btnClearRangeFilters.addEventListener('click', () => {
            window.resetAllScreenerFilters();
        });
    }
    


    // Sector dropdown toggle button listener
    if (btnSectors && sectorsDropdown) {
        btnSectors.addEventListener('click', (e) => {
            e.stopPropagation();
            sectorsDropdown.classList.toggle('hidden');
            const isExpanded = !sectorsDropdown.classList.contains('hidden');
            btnSectors.setAttribute('aria-expanded', isExpanded);
        });
    }

    // Dot Indicators dropdown toggle button listener
    if (btnDots && dotsDropdown) {
        btnDots.addEventListener('click', (e) => {
            e.stopPropagation();
            dotsDropdown.classList.toggle('hidden');
            const isExpanded = !dotsDropdown.classList.contains('hidden');
            btnDots.setAttribute('aria-expanded', isExpanded);
        });
    }

    // IMS Score dropdown toggle button listener
    if (btnIms && imsDropdown) {
        btnIms.addEventListener('click', (e) => {
            e.stopPropagation();
            imsDropdown.classList.toggle('hidden');
            const isExpanded = !imsDropdown.classList.contains('hidden');
            btnIms.setAttribute('aria-expanded', isExpanded);
        });
    }

    // Swing Score dropdown toggle button listener
    if (btnSwing && swingDropdown) {
        btnSwing.addEventListener('click', (e) => {
            e.stopPropagation();
            swingDropdown.classList.toggle('hidden');
            const isExpanded = !swingDropdown.classList.contains('hidden');
            btnSwing.setAttribute('aria-expanded', isExpanded);
        });
    }

    // Candlestick Pattern dropdown toggle button listener
    if (btnCandle && candleDropdown) {
        btnCandle.addEventListener('click', (e) => {
            e.stopPropagation();
            candleDropdown.classList.toggle('hidden');
            const isExpanded = !candleDropdown.classList.contains('hidden');
            btnCandle.setAttribute('aria-expanded', isExpanded);
        });
    }

    // Volume Alert dropdown toggle button listener
    if (btnVolumeFilter && volumeFilterDropdown) {
        btnVolumeFilter.addEventListener('click', (e) => {
            e.stopPropagation();
            volumeFilterDropdown.classList.toggle('hidden');
            const isExpanded = !volumeFilterDropdown.classList.contains('hidden');
            btnVolumeFilter.setAttribute('aria-expanded', isExpanded);
        });
    }

    // Hide dropdowns when clicking outside
    document.addEventListener('click', (e) => {
        // Sector dropdown
        if (sectorsDropdown && btnSectors && !sectorsDropdown.classList.contains('hidden') && !sectorsDropdown.contains(e.target) && e.target !== btnSectors) {
            sectorsDropdown.classList.add('hidden');
            btnSectors.setAttribute('aria-expanded', 'false');
        }
        
        // Dot Indicators dropdown
        if (dotsDropdown && !dotsDropdown.classList.contains('hidden') && !dotsDropdown.contains(e.target) && e.target !== btnDots) {
            dotsDropdown.classList.add('hidden');
            btnDots.setAttribute('aria-expanded', 'false');
        }

        // IMS Score dropdown
        if (imsDropdown && !imsDropdown.classList.contains('hidden') && !imsDropdown.contains(e.target) && e.target !== btnIms) {
            imsDropdown.classList.add('hidden');
            btnIms.setAttribute('aria-expanded', 'false');
        }

        // Swing Score dropdown
        if (swingDropdown && !swingDropdown.classList.contains('hidden') && !swingDropdown.contains(e.target) && e.target !== btnSwing) {
            swingDropdown.classList.add('hidden');
            btnSwing.setAttribute('aria-expanded', 'false');
        }

        // Candlestick Pattern dropdown
        if (candleDropdown && !candleDropdown.classList.contains('hidden') && !candleDropdown.contains(e.target) && e.target !== btnCandle) {
            candleDropdown.classList.add('hidden');
            btnCandle.setAttribute('aria-expanded', 'false');
        }

        // Volume Alert dropdown
        if (volumeFilterDropdown && !volumeFilterDropdown.classList.contains('hidden') && !volumeFilterDropdown.contains(e.target) && e.target !== btnVolumeFilter) {
            volumeFilterDropdown.classList.add('hidden');
            btnVolumeFilter.setAttribute('aria-expanded', 'false');
        }
        
        // Columns dropdown
        if (columnDropdown && !columnDropdown.classList.contains('hidden') && !columnDropdown.contains(e.target) && e.target !== btnColumns) {
            columnDropdown.classList.add('hidden');
        }

        // Snapshot confirmation popover
        const snapshotPop = document.getElementById('snapshot-confirm-pop');
        if (snapshotPop && !snapshotPop.classList.contains('hidden') && !snapshotPop.contains(e.target) && e.target !== btnSaveSnapshot) {
            snapshotPop.classList.add('hidden');
        }
    });

    // Dot Indicators dropdown item click listener
    document.querySelectorAll('#dots-dropdown .select-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
            const val = item.dataset.value;
            const input = document.getElementById('filter-dots');
            if (input) input.value = val;
            
            if (selectedDotsLabel) {
                selectedDotsLabel.innerHTML = item.innerHTML;
            }
            
            document.querySelectorAll('#dots-dropdown .select-dropdown-item').forEach(opt => {
                opt.classList.toggle('active', opt === item);
            });
            
            if (dotsDropdown && btnDots) {
                dotsDropdown.classList.add('hidden');
                btnDots.setAttribute('aria-expanded', 'false');
            }
            
            filterAndRender();
        });
    });

    // IMS Score dropdown item click listener
    document.querySelectorAll('#ims-dropdown .select-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
            const val = item.dataset.value;
            const input = document.getElementById('filter-ims');
            if (input) input.value = val;
            
            if (selectedImsLabel) {
                selectedImsLabel.innerHTML = item.innerHTML;
            }
            
            document.querySelectorAll('#ims-dropdown .select-dropdown-item').forEach(opt => {
                opt.classList.toggle('active', opt === item);
            });
            
            if (imsDropdown && btnIms) {
                imsDropdown.classList.add('hidden');
                btnIms.setAttribute('aria-expanded', 'false');
            }
            
            filterAndRender();
        });
    });

    // Swing Score dropdown item click listener
    document.querySelectorAll('#swing-dropdown .select-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
            const val = item.dataset.value;
            const input = document.getElementById('filter-swing');
            if (input) input.value = val;
            
            if (selectedSwingLabel) {
                selectedSwingLabel.innerHTML = item.innerHTML;
            }
            
            document.querySelectorAll('#swing-dropdown .select-dropdown-item').forEach(opt => {
                opt.classList.toggle('active', opt === item);
            });
            
            if (swingDropdown && btnSwing) {
                swingDropdown.classList.add('hidden');
                btnSwing.setAttribute('aria-expanded', 'false');
            }
            
            filterAndRender();
        });
    });

    // Candlestick Pattern dropdown item click listener
    document.querySelectorAll('#candle-dropdown .select-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
            const val = item.dataset.value;
            const input = document.getElementById('filter-candle');
            if (input) input.value = val;
            
            if (selectedCandleLabel) {
                selectedCandleLabel.innerHTML = item.innerHTML;
            }
            
            document.querySelectorAll('#candle-dropdown .select-dropdown-item').forEach(opt => {
                opt.classList.toggle('active', opt === item);
            });
            
            if (candleDropdown && btnCandle) {
                candleDropdown.classList.add('hidden');
                btnCandle.setAttribute('aria-expanded', 'false');
            }
            
            filterAndRender();
        });
    });

    // Volume Alert dropdown item click listener (Multiple Selection)
    document.querySelectorAll('#volume-filter-dropdown .select-dropdown-item').forEach(item => {
        item.addEventListener('click', (e) => {
            e.stopPropagation();
            const checkbox = item.querySelector('input[type="checkbox"]');
            if (checkbox) {
                checkbox.checked = !checkbox.checked;
            }
            item.classList.toggle('active', checkbox ? checkbox.checked : false);
            
            const selected = [];
            const labels = [];
            document.querySelectorAll('#volume-filter-dropdown .select-dropdown-item').forEach(opt => {
                const chk = opt.querySelector('input[type="checkbox"]');
                if (chk && chk.checked) {
                    selected.push(opt.dataset.value);
                    if (opt.dataset.value === 'ppv') labels.push('PPV');
                    else if (opt.dataset.value === 'vol-surge') labels.push('Surge');
                    else if (opt.dataset.value === 'dry-vol') labels.push('Dry');
                }
            });
            
            const input = document.getElementById('filter-volume-alert');
            if (input) {
                input.value = selected.length > 0 ? selected.join(',') : 'all';
            }
            
            if (selectedVolumeFilterLabel) {
                if (selected.length === 0) {
                    selectedVolumeFilterLabel.textContent = 'All Volume';
                } else {
                    selectedVolumeFilterLabel.textContent = labels.join(' + ');
                }
            }
            
            filterAndRender();
        });
    });



    // Initialize Auto Refresh
    if (autoRefreshCheckbox) {
        const saved = safeStorage.getItem('tv_auto_refresh') === 'true';
        autoRefreshCheckbox.checked = saved;
        autoRefreshCheckbox.addEventListener('change', (e) => {
            safeStorage.setItem('tv_auto_refresh', e.target.checked);
            if (e.target.checked) {
                startAutoRefresh();
            } else {
                stopAutoRefresh();
            }
        });
        if (saved) startAutoRefresh();
    }

    // Column dropdown toggle button listener
    btnColumns.addEventListener('click', (e) => {
        e.stopPropagation();
        columnDropdown.classList.toggle('hidden');
    });
    
    // Watchlist Toggle Button Event Listener
    // Compact Mode Density Toggle Listener
    const densityBtn = document.getElementById('btn-toggle-density');
    const densityLabel = document.getElementById('density-label');
    
    function applyDensity(isCompact) {
        if (isCompact) {
            document.body.classList.add('compact-mode');
            if (densityLabel) densityLabel.textContent = 'Comfortable';
        } else {
            document.body.classList.remove('compact-mode');
            if (densityLabel) densityLabel.textContent = 'Compact';
        }
        safeStorage.setItem('momentum_table_density', isCompact ? 'compact' : 'comfortable');
    }
    
    if (densityBtn) {
        densityBtn.addEventListener('click', () => {
            const isCurrentlyCompact = document.body.classList.contains('compact-mode');
            applyDensity(!isCurrentlyCompact);
        });
        
        // Restore cached density preference
        const cachedDensity = safeStorage.getItem('momentum_table_density') === 'compact';
        applyDensity(cachedDensity);
    }
    
    // Collapsible Watchlist Sidebar Handler
    const sidebarBtn = document.getElementById('btn-toggle-watchlist-sidebar');
    const sidebarToggleText = document.getElementById('sidebar-toggle-text');
    const workspaceGrid = document.querySelector('.watchlist-workspace-grid');
    
    function applySidebarState(isCollapsed) {
        if (!workspaceGrid) return;
        if (isCollapsed) {
            workspaceGrid.classList.add('sidebar-collapsed');
            if (sidebarToggleText) sidebarToggleText.textContent = 'Show Watchlist';
        } else {
            workspaceGrid.classList.remove('sidebar-collapsed');
            if (sidebarToggleText) sidebarToggleText.textContent = 'Hide Watchlist';
        }
        safeStorage.setItem('watchlist_sidebar_collapsed', isCollapsed ? 'true' : 'false');
    }
    
    if (sidebarBtn) {
        sidebarBtn.addEventListener('click', () => {
            const isCurrentlyCollapsed = workspaceGrid && workspaceGrid.classList.contains('sidebar-collapsed');
            applySidebarState(!isCurrentlyCollapsed);
        });
        
        // Restore cached sidebar preference
        const cachedSidebar = safeStorage.getItem('watchlist_sidebar_collapsed') === 'true';
        applySidebarState(cachedSidebar);
    }

    
    // Column preferences and reordering setup
    initColumns();

    // Universal modal event listeners (backdrops and close buttons)
    document.addEventListener('click', (e) => {
        // 1. Delegated backdrop click
        const overlay = e.target.closest('.modal-overlay');
        if (overlay && e.target === overlay) {
            const closeBtn = overlay.querySelector('[data-modal-close]');
            if (closeBtn) {
                closeBtn.click();
            } else {
                overlay.classList.add('hidden');
            }
            return;
        }

        // 2. Delegated close button click (for buttons without inline/custom event handlers or as fallback)
        const closeBtn = e.target.closest('[data-modal-close]');
        if (closeBtn) {
            const modal = closeBtn.closest('.modal-overlay');
            if (modal) {
                modal.classList.add('hidden');
            }
        }
    });

    // Universal Escape keydown listener
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const modals = document.querySelectorAll('.modal-overlay:not(.hidden)');
            modals.forEach(modal => {
                const closeBtn = modal.querySelector('[data-modal-close]');
                if (closeBtn) {
                    closeBtn.click();
                } else {
                    modal.classList.add('hidden');
                }
            });
        }
    });

    // Regime history modal open/export listeners
    const btnOpenHistory = document.getElementById('market-pulse');
    const btnExportRegime = document.getElementById('btn-export-regime-csv');
    if (btnOpenHistory) {
        btnOpenHistory.addEventListener('click', (e) => {
            if (e.target.closest('#btn-regime-preset')) return;
            openRegimeHistoryModal();
        });
    }
    if (btnExportRegime) {
        btnExportRegime.addEventListener('click', exportRegimeHistoryToCSV);
    }

    // Chart overlay modal listeners
    const drawerChartContainer = document.getElementById('drawer-tv-chart-container');
    const closeChartModalBtn = document.getElementById('close-chart-modal');
    
    if (drawerChartContainer) {
        drawerChartContainer.addEventListener('click', () => {
            if (window.currentDrawerChartData && window.currentTradeStock) {
                const chartOverlayModal = document.getElementById('chart-overlay-modal');
                if (chartOverlayModal) {
                    chartOverlayModal.classList.remove('hidden');
                    document.getElementById('overlay-chart-title').innerHTML = `📈 ${window.currentTradeStock.clean_ticker} - Daily Chart`;
                    setTimeout(() => {
                        createOverlayChart('overlay-tv-chart', window.currentDrawerChartData, window.currentDrawerForecastData || [], window.currentDrawerCandlestickPatterns || {});
                    }, 50);
                }
            }
        });
    }

    if (closeChartModalBtn) {
        closeChartModalBtn.addEventListener('click', closeChartOverlay);
    }

    // Tab switching event listeners
    const screenerTabs = document.getElementById('screener-tabs');
    if (screenerTabs) {
        screenerTabs.addEventListener('click', (e) => {
            const btn = e.target.closest('.tab-btn');
            if (!btn || btn.classList.contains('active')) return;
            
            // Redirect from sub-tabs promoted to top-level workspaces
            const tabName = btn.dataset.tab;
            if (tabName === 'journal') {
                showToast('Journal lives in Watchlist view →', 'info');
                const watchlistTab = document.querySelector('.workspace-tab[data-view="watchlist"]');
                if (watchlistTab) {
                    watchlistTab.click();
                } else {
                    switchWorkspace('watchlist');
                }
                return;
            }
            if (tabName === 'rrg') {
                const rrgTab = document.querySelector('.workspace-tab[data-view="rrg"]');
                if (rrgTab) {
                    rrgTab.click();
                } else {
                    switchWorkspace('rrg');
                }
                return;
            }
            if (tabName === 'intraday') {
                const intradayTab = document.querySelector('.workspace-tab[data-view="intraday"]');
                if (intradayTab) {
                    intradayTab.click();
                } else {
                    switchWorkspace('intraday');
                }
                return;
            }

            // Update active tab button
            screenerTabs.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Switch tab
            currentTab = btn.dataset.tab;

            // Update fundamental analysis sections visibility when tab changes
            updateFundamentalSectionsVisibility();

            const mainContainer = document.getElementById('main-table-container');
            const rrgContainer = document.getElementById('rrg-container');
            const intradayContainer = document.getElementById('intraday-container');
            const journalContainer = document.getElementById('journal-container');
            const rrContainer = document.getElementById('rr-setups-container');
            const tableFooter = document.getElementById('table-footer');
            
            if (currentTab === 'rrg') {
                if (mainContainer) mainContainer.style.display = 'none';
                if (tableFooter) tableFooter.style.display = 'none';
                if (intradayContainer) intradayContainer.style.display = 'none';
                if (journalContainer) journalContainer.style.display = 'none';
                if (rrContainer) rrContainer.style.display = 'none';
                if (rrgContainer) rrgContainer.style.display = 'flex';
                if (typeof renderRRG === 'function') renderRRG();
            } else if (currentTab === 'intraday') {
                if (mainContainer) mainContainer.style.display = 'none';
                if (tableFooter) tableFooter.style.display = 'none';
                if (rrgContainer) rrgContainer.style.display = 'none';
                if (journalContainer) journalContainer.style.display = 'none';
                if (rrContainer) rrContainer.style.display = 'none';
                if (intradayContainer) intradayContainer.style.display = 'flex';
                if (typeof renderIntradayWorkspace === 'function') renderIntradayWorkspace();
            } else if (currentTab === 'journal') {
                if (mainContainer) mainContainer.style.display = 'none';
                if (tableFooter) tableFooter.style.display = 'none';
                if (rrgContainer) rrgContainer.style.display = 'none';
                if (intradayContainer) intradayContainer.style.display = 'none';
                if (rrContainer) rrContainer.style.display = 'none';
                if (journalContainer) journalContainer.style.display = 'flex';
                if (typeof renderJournal === 'function') renderJournal();
            } else if (currentTab === 'rr-setups') {
                if (mainContainer) mainContainer.style.display = 'none';
                if (tableFooter) tableFooter.style.display = 'none';
                if (rrgContainer) rrgContainer.style.display = 'none';
                if (intradayContainer) intradayContainer.style.display = 'none';
                if (journalContainer) journalContainer.style.display = 'none';
                if (rrContainer) rrContainer.style.display = 'flex';
                if (typeof runRRScreen === 'function') runRRScreen();
            } else {
                if (mainContainer) mainContainer.style.display = 'block';
                if (tableFooter) tableFooter.style.display = 'flex';
                if (rrgContainer) rrgContainer.style.display = 'none';
                if (intradayContainer) intradayContainer.style.display = 'none';
                if (journalContainer) journalContainer.style.display = 'none';
                if (rrContainer) rrContainer.style.display = 'none';
                
                columnsConfig = masterColumnsConfig[currentTab];
                
                // Re-render headers and data
                renderTableHeader();
                renderTable();
                
                // Re-initialize column dropdown for the new tab
                initColumns();
            }
        });
    }

    // Restore R:R preferences
    if (typeof restoreRRPrefs === 'function') {
        restoreRRPrefs();
    }

    // Wire R:R inputs change listeners
    const rrInputs = ['rr-min-input', 'rr-atr-mult', 'rr-target-ext', 'rr-max-risk', 'rr-min-swing'];
    rrInputs.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('input', () => {
                if (typeof runRRScreen === 'function') runRRScreen();
            });
        }
    });

    // --- Table Keyboard Navigation (Item 6) ---
    let selectedRowIndex = -1;

    document.addEventListener('keydown', (e) => {
        const activeWorkspace = document.querySelector('.workspace-tab.active')?.dataset.view;
        if (activeWorkspace !== 'screener') return;
        if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;

        if (!tableBody) return;
        const rows = tableBody.querySelectorAll('tr:not(.skeleton-row)');
        if (!rows.length) return;

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            selectedRowIndex = Math.min(selectedRowIndex + 1, rows.length - 1);
            highlightSelectedRow(rows);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            selectedRowIndex = Math.max(selectedRowIndex - 1, 0);
            highlightSelectedRow(rows);
        } else if (e.key === 'Enter' && selectedRowIndex >= 0) {
            rows[selectedRowIndex]?.click();
        } else if ((e.key === 'w' || e.key === 'W') && selectedRowIndex >= 0) {
            const ticker = rows[selectedRowIndex]?.dataset.ticker;
            if (ticker) addToWatchlist(ticker, e);
        }
    });

    function highlightSelectedRow(rows) {
        rows.forEach(r => r.classList.remove('row-keyboard-selected'));
        const target = rows[selectedRowIndex];
        if (target) {
            target.classList.add('row-keyboard-selected');
            target.scrollIntoView({ block: 'nearest' });
        }
    }

    // --- ARIA + Keyboard Accessibility (Item 7) ---
    function makeKeyboardClickable(selector) {
        document.querySelectorAll(selector).forEach(el => {
            if (!el.getAttribute('role')) el.setAttribute('role', 'button');
            if (!el.getAttribute('tabindex')) el.setAttribute('tabindex', '0');
            
            // Remove existing keydown if any, then add
            el.removeEventListener('keydown', handleElementKeydown);
            el.addEventListener('keydown', handleElementKeydown);
        });
    }

    function handleElementKeydown(e) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.currentTarget.click();
        }
    }

    // Expose accessibility helper so it can be called after render cycles
    window.makeKeyboardClickable = makeKeyboardClickable;

    // makeKeyboardClickable for stat-cards and sector rows is now called
    // at the end of calculateStats() and renderBreadthPanel() respectively,
    // ensuring the DOM elements exist before the accessibility pass runs.
});





// Compute changes between scans
function computeScanDelta(oldStock, newStock) {
    if (!oldStock) {
        return { isNew: true, imsUpgraded: false, swingUpgraded: false, setupChanged: false, crossedBreakoutZone: false, message: "New Entry" };
    }
    
    let isNew = false;
    let imsUpgraded = false;
    let swingUpgraded = false;
    let setupChanged = false;
    let crossedBreakoutZone = false;
    let message = "";
    
    // IMS Upgrade
    const oldIms = oldStock.ims_band || "weak";
    const newIms = newStock.ims_band || "weak";
    if (newIms === "strong" && oldIms !== "strong") {
        imsUpgraded = true;
        message = "IMS Upgraded to Strong";
    }
    
    // Swing Upgrade
    const oldSwing = oldStock.swingband || "weak";
    const newSwing = newStock.swingband || "weak";
    if ((newSwing === "strong" || newSwing === "elite") && (oldSwing !== "strong" && oldSwing !== "elite")) {
        swingUpgraded = true;
        if (!message) message = "Swing Upgraded";
    }
    
    // Setup Changed
    const oldSetup = oldStock.setupLabel || "Early Watch";
    const newSetup = newStock.setupLabel || "Early Watch";
    if (newSetup !== oldSetup && newSetup !== "Early Watch") {
        setupChanged = true;
        if (!message) message = "New Setup: " + newSetup;
    }
    
    // Breakout Zone
    const oldPrice = parseFloat(oldStock.close);
    const newPrice = parseFloat(newStock.close);
    const high52w = parseFloat(newStock.price_52_week_high);
    if (!isNaN(oldPrice) && !isNaN(newPrice) && !isNaN(high52w) && high52w > 0) {
        const threshold = 0.98 * high52w;
        if (newPrice >= threshold && oldPrice < threshold) {
            crossedBreakoutZone = true;
            if (!message) message = "Entered Breakout Zone";
        }
    }
    
    const hasChange = imsUpgraded || swingUpgraded || setupChanged || crossedBreakoutZone;
    
    // Trigger notification if it's in watchlist
    if (hasChange) {
        const watchlistData = JSON.parse(safeStorage.getItem('tvScreenerWatchlist') || '[]');
        const isInWatchlist = watchlistData.some(item => item.ticker === newStock.clean_ticker);
        
        if (isInWatchlist && "Notification" in window && Notification.permission === "granted") {
            new Notification(`Alert: ${newStock.clean_ticker}`, {
                body: message,
                icon: "/static/favicon.ico"
            });
        }
    }
    
    if (hasChange) {
        return { isNew, imsUpgraded, swingUpgraded, setupChanged, crossedBreakoutZone, message };
    }
    return null;
}

// Run scan from Flask backend API
async function runScan() {
    // UI Loading state
    if (btnScan) btnScan.disabled = true;
    if (scanSpinner) scanSpinner.classList.remove('hidden');
    
    const visibleCount = columnsConfig.filter(c => c.isVisible).length;
    let skeletonHtml = '';
    for (let r = 0; r < 5; r++) {
        skeletonHtml += `
            <tr class="skeleton-row">
                <td class="select-col"><div class="skeleton-bar" style="width: 14px; height: 14px; margin: 0 auto;"></div></td>
                ${columnsConfig.filter(c => c.isVisible).map(col => {
                    const widthPercent = (col.id === 'ticker' || col.id === 'change') 
                        ? '60%' 
                        : `${Math.floor(Math.random() * 40) + 40}%`;
                    return `
                        <td>
                            <div class="skeleton-bar" style="width: ${widthPercent};"></div>
                        </td>
                    `;
                }).join('')}
            </tr>
        `;
    }
    if (tableBody) tableBody.innerHTML = skeletonHtml;
    
    // Reset stats
    if (window.valScanned) valScanned.textContent = "-";
    if (window.valMatched) valMatched.textContent = "-";
    
    try {
        const response = await fetch('/api/scan');
        if (!response.ok) {
            throw new Error(`Server returned HTTP ${response.status}`);
        }
        
        const result = await response.json();
        
        if (result.error) {
            showErrorState(result.error);
            return;
        }
        
        const newStocksData = result.data || [];
        if (newStocksData && newStocksData.length > 0) {
            previousScanMap = {};
            newStocksData.forEach(s => { previousScanMap[s.clean_ticker] = s; });
        }
        stocksData = newStocksData;
        universeData = result.universe || [];

        // Update stats
        if (window.valScanned) valScanned.textContent = (result.total_scanned !== undefined ? result.total_scanned : result.count).toLocaleString();
        if (window.valMatched) valMatched.textContent = (result.total_matched !== undefined ? result.total_matched : result.count).toLocaleString();

        stocksData.forEach(s => {
            const h = parseFloat(s.high);
            const l = parseFloat(s.low);
            const c = parseFloat(s.close);
            s.day_range_pct = (!isNaN(h) && !isNaN(l) && h > l && !isNaN(c)) ? ((c - l) / (h - l)) * 100 : -1;
        });
        filteredStocks = [...stocksData];
        
        // Update timestamp and start real-time counter
        window.lastUpdateTime = new Date();
        const timeStr = window.lastUpdateTime.toLocaleTimeString('en-US', {hour: '2-digit', minute:'2-digit', second:'2-digit'});
        const timeEl = document.getElementById('last-updated-time');
        if (timeEl) {
            timeEl.textContent = `(Updated: ${timeStr} · 0s ago)`;
        }
        
        // Start live age ticking interval if not active
        if (!window.updateAgeInterval) {
            window.updateAgeInterval = setInterval(() => {
                const el = document.getElementById('last-updated-time');
                if (el && window.lastUpdateTime) {
                    const elapsed = Math.floor((new Date() - window.lastUpdateTime) / 1000);
                    const formattedTime = window.lastUpdateTime.toLocaleTimeString('en-US', {hour: '2-digit', minute:'2-digit', second:'2-digit'});
                    el.textContent = `(Updated: ${formattedTime} · ${elapsed}s ago)`;
                }
            }, 1000);
        }
        
        // Calculate sector scores using the full market universe
        if (universeData.length > 0) {
            calculateSectorScores(universeData);
        } else {
            calculateSectorScores(stocksData);
        }
        
        calculateStats(stocksData, false);
        
        if (Object.keys(previousScanMap).length > 0) {
            stocksData.forEach(s => {
                s.scanDelta = computeScanDelta(previousScanMap[s.clean_ticker], s);
            });
        }
        
        // Always use scored stocksData for sector population;
        // universeData contains unscored tickers which lack sector keys, causing sector filter breakage.
        populateSectors(stocksData);


        if (typeof renderIntradayWorkspace === 'function') renderIntradayWorkspace();
        filterAndRender();
        // Update new animated stat cards & dashboard trader panels
        updateStatCards(stocksData);
        if (typeof renderDashboardTopSetups === 'function') renderDashboardTopSetups();
        if (typeof renderDashboardWatchlistPulse === 'function') renderDashboardWatchlistPulse();
        saveBreadthSnapshot();

        // Update OpenSourceUI Breakout Signal components with real Stage 2 + RS Elite setups
        if (typeof window.updateBreakoutSignalsFromPreset === 'function') {
            window.updateBreakoutSignalsFromPreset(stocksData, false);
        }
        
        // Refresh watchlist stock prices/stats after scan
        updateWatchlistData();
        
        // Auto-run R:R screen or update count badge
        if (typeof runRRScreen === 'function') {
            runRRScreen();
        }
        
        // Trigger Smart Alert Engine for swing flips
        if (typeof AlertEngine !== 'undefined' && previousScanMap && Object.keys(previousScanMap).length > 0) {
            const wlRaw = (typeof watchlistStocks !== 'undefined' && Array.isArray(watchlistStocks)) ? watchlistStocks : [];
            const wlSymbols = new Set(wlRaw.map(s => s.split(':').pop().toUpperCase()));
            AlertEngine.checkSwingFlips(previousScanMap, stocksData, wlSymbols);
        }
        
    } catch (e) {
        console.error("Scan error:", e);
        showErrorState("Client Error: " + (e.stack || e.message || String(e)));
        if (scanSpinner) scanSpinner.classList.add('hidden');
        if (btnScan) btnScan.disabled = false;
    } finally {
        if (btnScan) btnScan.disabled = false;
        if (scanSpinner) scanSpinner.classList.add('hidden');
    }
}

// Auto Refresh Functions (IST-accurate via getMarketStatus)
function isMarketOpen() {
    return getMarketStatus().status === 'OPEN';
}

function startAutoRefresh() {
    stopAutoRefresh();
    if (!isMarketOpen()) {
        if(autoRefreshCountdownEl) autoRefreshCountdownEl.textContent = "Closed";
        return;
    }
    secondsRemaining = REFRESH_INTERVAL_SEC;
    updateCountdownDisplay();
    
    autoRefreshInterval = setInterval(() => {
        secondsRemaining--;
        updateCountdownDisplay();
        if (secondsRemaining <= 0) {
            if (isMarketOpen()) {
                runScan();
                secondsRemaining = REFRESH_INTERVAL_SEC;
            } else {
                stopAutoRefresh();
                if(autoRefreshCountdownEl) autoRefreshCountdownEl.textContent = "Closed";
            }
        }
    }, 1000);
}

function stopAutoRefresh() {
    if (autoRefreshInterval) clearInterval(autoRefreshInterval);
    autoRefreshInterval = null;
    if(autoRefreshCountdownEl) autoRefreshCountdownEl.textContent = "";
}

function updateCountdownDisplay() {
    if (!autoRefreshCountdownEl) return;
    const m = Math.floor(secondsRemaining / 60);
    const s = secondsRemaining % 60;
    autoRefreshCountdownEl.textContent = `${m}:${s.toString().padStart(2, '0')}`;
}

// Populate Sector filter dropdown
function populateSectors(stocks) {
    sectors.clear();
    stocks.forEach(stock => {
        if (stock.sector) {
            sectors.add(stock.sector);
        }
    });
    
    // Reset dropdown
    if (sectorsDropdown) sectorsDropdown.innerHTML = '';
    
    // Add "All Sectors" option
    const allOption = document.createElement('div');
    allOption.className = `select-dropdown-item${selectedSector === 'all' ? ' active' : ''}`;
    allOption.dataset.sector = 'all';
    allOption.textContent = 'All Sectors';
    allOption.addEventListener('click', () => selectSector('all'));
    if (sectorsDropdown) sectorsDropdown.appendChild(allOption);
    
    // Sort sectors by their score in descending order
    const sortedSectors = Array.from(sectors).sort((a, b) => {
        const scoreA = sectorScores[a] ? sectorScores[a].score : 0;
        const scoreB = sectorScores[b] ? sectorScores[b].score : 0;
        if (scoreA !== scoreB) {
            return scoreB - scoreA; // Descending order of score
        }
        return a.localeCompare(b); // Alphabetical fallback
    });
    
    sortedSectors.forEach(sector => {
        const option = document.createElement('div');
        option.className = `select-dropdown-item${selectedSector === sector ? ' active' : ''}`;
        option.dataset.sector = sector;
        
        const score = sectorScores[sector] ? sectorScores[sector].score : 0;
        const scoreBadge = score >= 70 ? `🟢 ${score}%` : `${score}%`;
        
        option.innerHTML = `
            <span style="display:flex; justify-content:space-between; width:100%; align-items:center; gap:1rem;">
                <span>${sector}</span>
                <span class="badge" style="font-size:0.65rem; padding:0.15rem 0.4rem; background:rgba(255,255,255,0.06); color:var(--color-text-secondary); border-radius:3px;">${scoreBadge}</span>
            </span>
        `;
        option.addEventListener('click', () => selectSector(sector));
        if (sectorsDropdown) sectorsDropdown.appendChild(option);
    });
}

function selectSector(sector, navigateToScreener = false) {
    selectedSector = sector;
    if (selectedSectorLabel) selectedSectorLabel.textContent = sector === 'all' ? 'All Sectors' : sector;
    
    document.querySelectorAll('#sectors-dropdown .select-dropdown-item').forEach(item => {
        item.classList.toggle('active', item.dataset.sector === sector);
    });
    
    if (sectorsDropdown) sectorsDropdown.classList.add('hidden');
    if (btnSectors) btnSectors.setAttribute('aria-expanded', 'false');

    if (navigateToScreener && document.getElementById('view-screener')?.classList.contains('active') === false) {
        const screenerTab = document.querySelector('.workspace-tab[data-view="screener"]');
        if (screenerTab) {
            screenerTab.click();
        } else if (typeof window.switchWorkspace === 'function') {
            window.switchWorkspace('screener');
        }
    }

    filterAndRender();
    if (navigateToScreener && typeof showToast === 'function' && sector !== 'all') {
        showToast(`Filtered screener to ${sector}`, 'success');
    }
}

const sparklineAnimations = new Map();

function renderSparkline(canvas, points, isPositive) {
  if (!canvas || !points || points.length < 2) return;
  
  // Cancel existing animation on this canvas
  if (sparklineAnimations.has(canvas)) {
    cancelAnimationFrame(sparklineAnimations.get(canvas));
  }
  
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  
  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = (max - min) || 1;
  
  const startTime = performance.now();
  const duration = 600; // 600ms duration
  
  function animateFrame(timestamp) {
    const elapsed = timestamp - startTime;
    const progress = Math.min(elapsed / duration, 1);
    
    ctx.clearRect(0, 0, width, height);
    
    ctx.beginPath();
    const activePointsCount = Math.ceil(progress * points.length);
    
    if (activePointsCount < 2) {
      const x0 = 2;
      const y0 = height - ((points[0] - min) / range) * (height - 4) - 2;
      const x1 = (1 / (points.length - 1)) * (width - 4) + 2;
      const y1 = height - ((points[1] - min) / range) * (height - 4) - 2;
      
      const currX = x0 + (x1 - x0) * progress;
      const currY = y0 + (y1 - y0) * progress;
      
      ctx.moveTo(x0, y0);
      ctx.lineTo(currX, currY);
    } else {
      points.forEach((val, idx) => {
        if (idx >= activePointsCount) return;
        
        let x = (idx / (points.length - 1)) * (width - 4) + 2;
        let y = height - ((val - min) / range) * (height - 4) - 2;
        
        if (idx === activePointsCount - 1 && idx < points.length - 1) {
          const nextVal = points[idx + 1];
          const nextX = ((idx + 1) / (points.length - 1)) * (width - 4) + 2;
          const nextY = height - ((nextVal - min) / range) * (height - 4) - 2;
          
          const segmentProgress = (progress * (points.length - 1)) % 1;
          x = x + (nextX - x) * segmentProgress;
          y = y + (nextY - y) * segmentProgress;
        }
        
        if (idx === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      });
    }
    
    ctx.strokeStyle = isPositive ? '#10b981' : '#ef4444';
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    
    if (isPositive) {
      ctx.shadowColor = '#10b981';
      ctx.shadowBlur = 3;
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.9)';
    } else {
      ctx.shadowColor = '#ff5050';
      ctx.shadowBlur = 3;
      ctx.strokeStyle = 'rgba(255, 80, 80, 0.9)';
    }
    
    ctx.stroke();
    ctx.shadowBlur = 0; // reset
    
    // Fill gradient
    const endIdx = Math.min(activePointsCount - 1, points.length - 1);
    let endX = (endIdx / (points.length - 1)) * (width - 4) + 2;
    if (endIdx < points.length - 1) {
      const nextX = ((endIdx + 1) / (points.length - 1)) * (width - 4) + 2;
      const segmentProgress = (progress * (points.length - 1)) % 1;
      endX = endX + (nextX - endX) * segmentProgress;
    }
    
    ctx.lineTo(endX, height);
    ctx.lineTo(2, height);
    ctx.closePath();
    ctx.fillStyle = isPositive ? 'rgba(16, 185, 129, 0.05)' : 'rgba(255, 80, 80, 0.05)';
    ctx.fill();
    
    if (progress < 1) {
      const animId = requestAnimationFrame(animateFrame);
      sparklineAnimations.set(canvas, animId);
    } else {
      sparklineAnimations.delete(canvas);
    }
  }
  
  const animId = requestAnimationFrame(animateFrame);
  sparklineAnimations.set(canvas, animId);
}

function computeMarketBreadth(universe, filtered) {
  if (!universe || universe.length === 0) return;

  let advances = 0, declines = 0, unchanged = 0;
  let aboveSMA21 = 0, aboveSMA50 = 0, near52High = 0;
  let new52Highs = 0, new52Lows = 0;
  let recSum = 0, recCount = 0;
  const total = universe.length;
  const sectorMap = {};

  universe.forEach(s => {
    const change = parseFloat(s.change ?? s.perfw ?? 0);
    const close  = parseFloat(s.close  ?? 0);
    const sma21  = parseFloat(s.SMA21  ?? 0);
    const sma50  = parseFloat(s.SMA50  ?? 0);
    const hi52   = parseFloat(s.price52weekhigh ?? s.price_52_week_high ?? 0);
    const lo52   = parseFloat(s.price52weeklow  ?? s.price_52_week_low  ?? 0);
    const rec    = parseFloat(s['Recommend.All'] ?? 0);
    const sector = s.sector || 'Unknown';

    if (change > 0) advances++; else if (change < 0) declines++; else unchanged++;
    if (close > 0 && sma21 > 0 && close > sma21) aboveSMA21++;
    if (close > 0 && sma50 > 0 && close > sma50) aboveSMA50++;
    if (hi52 > 0 && close > 0 && (hi52 - close) / hi52 < 0.05) near52High++;
    if (hi52 > 0 && close >= hi52) new52Highs++;
    if (lo52 > 0 && close <= lo52) new52Lows++;
    if (!isNaN(rec)) { recSum += rec; recCount++; }

    if (!sectorMap[sector]) sectorMap[sector] = { advances: 0, declines: 0, total: 0 };
    sectorMap[sector].total++;
    if (change > 0) sectorMap[sector].advances++;
    else if (change < 0) sectorMap[sector].declines++;
  });

  const adRatio      = total > 0 ? advances / total : 0;
  const pctSMA21     = total > 0 ? (aboveSMA21 / total) * 100 : 0;
  const pctSMA50     = total > 0 ? (aboveSMA50 / total) * 100 : 0;
  const maBreadth    = (pctSMA21 + pctSMA50) / 2;
  const pct52High    = total > 0 ? (near52High / total) * 100 : 0;
  const avgRec       = recCount > 0 ? ((recSum / recCount + 1) / 2) * 100 : 50;
  const scanStrength = total > 0 ? (filtered.length / total) * 100 : 0;

  const regimeScore = Math.round(
    (adRatio * 30) + ((maBreadth / 100) * 30) +
    ((pct52High / 100) * 20) + ((avgRec / 100) * 20)
  );

  let regimeBand, regimeColor, regimeEmoji;
  if      (regimeScore >= 75) { regimeBand='Bull Run';    regimeColor='--color-success';  regimeEmoji='🚀'; }
  else if (regimeScore >= 55) { regimeBand='Bullish';     regimeColor='--accent-teal';    regimeEmoji='📈'; }
  else if (regimeScore >= 40) { regimeBand='Neutral';     regimeColor='--accent-amber';   regimeEmoji='⚖️'; }
  else if (regimeScore >= 20) { regimeBand='Bearish';     regimeColor='--accent-orange';  regimeEmoji='📉'; }
  else                        { regimeBand='Bear Market'; regimeColor='--color-error';    regimeEmoji='🐻'; }

  const sectorArr = Object.entries(sectorMap)
    .filter(([, v]) => v.total >= 3)
    .map(([name, v]) => {
      const scoreMeta = (typeof sectorScores !== 'undefined' && sectorScores[name]) ? sectorScores[name] : null;
      return {
        name,
        breadthPct: Math.round((v.advances / v.total) * 100),
        advances: v.advances,
        declines: v.declines,
        total: v.total,
        score: scoreMeta ? scoreMeta.score : Math.round((v.advances / v.total) * 100),
        quadrant: scoreMeta ? scoreMeta.quadrant : 'Neutral',
        avg1W: scoreMeta ? scoreMeta.avg1W : null,
        avg1M: scoreMeta ? scoreMeta.avg1M : null
      };
    })
    .sort((a, b) => b.breadthPct - a.breadthPct);

  // Store previous regime score for delta calculation
  const previousScore = marketBreadth.regimeScore;

  Object.assign(marketBreadth, {
    advances, declines, unchanged, total,
    adRatio, adLine: advances - declines,
    pctAboveSMA21: Math.round(pctSMA21),
    pctAboveSMA50: Math.round(pctSMA50),
    maBreadthScore: Math.round(maBreadth),
    pctNear52High: Math.round(pct52High),
    avgRecommend: Math.round(avgRec),
    regimeScore, regimeBand, regimeColor, regimeEmoji,
    scanStrength: Math.round(scanStrength * 10) / 10,
    topBreadthSectors: sectorArr.slice(0, 3),
    new52Highs, new52Lows,
    weakBreadthSectors: sectorArr.slice(-3).reverse(),
    allBreadthSectors: sectorArr,
  });

  // Update previous regime score for next delta calculation
  previousRegimeScore = previousScore;
}

window.dashboardSectorSortMode = window.dashboardSectorSortMode || 'score';
window.dashboardSetupTab = window.dashboardSetupTab || 'elite';

function renderDashboardSectorHeatmap() {
  const heatmap = document.getElementById('breadth-sector-heatmap');
  if (!heatmap) return;
  const list = [...(marketBreadth.allBreadthSectors || [])];
  if (list.length === 0) {
    heatmap.innerHTML = '<div class="dash-empty-box" style="grid-column: 1 / -1;">Waiting for sector breadth data...</div>';
    return;
  }

  // Enrich with latest sectorScores if available
  list.forEach(sec => {
    const meta = (typeof sectorScores !== 'undefined' && sectorScores[sec.name]) ? sectorScores[sec.name] : null;
    if (meta) {
      sec.score = meta.score;
      sec.quadrant = meta.quadrant;
    }
  });

  if (window.dashboardSectorSortMode === 'breadth') {
    list.sort((a, b) => b.breadthPct - a.breadthPct);
  } else {
    list.sort((a, b) => (b.score ?? b.breadthPct) - (a.score ?? a.breadthPct));
  }

  heatmap.innerHTML = list.map(sec => {
    const tone = sec.breadthPct >= 60 ? 'strong' : sec.breadthPct >= 40 ? 'mixed' : sec.breadthPct >= 25 ? 'weak' : 'danger';
    const quad = (sec.quadrant || 'Neutral').toLowerCase();
    const quadClass = ['leading', 'improving', 'weakening', 'lagging'].includes(quad) ? `sector-quad--${quad}` : '';
    const scoreText = sec.score !== undefined ? `${sec.score}/100` : `${sec.breadthPct}%`;
    return `
      <button type="button" class="sector-pill sector-pill--${tone}" data-sector="${escapeHtml(sec.name)}" title="Filter Screener to ${escapeHtml(sec.name)}">
        <div class="sector-pill-top">
          <span class="sector-pill-name">${escapeHtml(sec.name)}</span>
          <span class="sector-pill-pct">${sec.breadthPct}%</span>
        </div>
        <div class="sector-pill-meta">
          <span>Score ${scoreText} · ${sec.advances}/${sec.total}</span>
          ${quadClass ? `<span class="sector-quad-badge ${quadClass}">${escapeHtml(sec.quadrant)}</span>` : ''}
        </div>
        <div class="sector-pill-progress-track">
          <div class="sector-pill-progress-bar" style="width: ${sec.breadthPct}%"></div>
        </div>
      </button>`;
  }).join('');

  if (heatmap.dataset.boundClick !== '1') {
    heatmap.dataset.boundClick = '1';
    heatmap.addEventListener('click', (e) => {
      const btn = e.target.closest('.sector-pill[data-sector]');
      if (!btn) return;
      const sectorName = btn.getAttribute('data-sector');
      if (sectorName) selectSector(sectorName, true);
    });
  }
}

window.renderDashboardSectorHeatmap = renderDashboardSectorHeatmap;

function renderBreadthPanel() {
  const b = marketBreadth;
  if (!b.total) return;

  const refreshTimeEl = document.getElementById('market-refreshed-time');
  if (refreshTimeEl) {
      const now = new Date();
      refreshTimeEl.textContent = now.toLocaleTimeString([], { hour12: false });
  }

  function flashValueChange(el) {
      if (!el) return;
      const card = el.closest('.breadth-metric');
      if (card) {
          card.classList.remove('value-changed-flash');
          void card.offsetWidth;
          card.classList.add('value-changed-flash');
      }
  }

  function updateAndFlash(id, newValue) {
      const el = document.getElementById(id);
      if (!el) return;
      const oldVal = el.textContent.trim();
      if (oldVal !== newValue.toString()) {
          el.textContent = newValue;
          flashValueChange(el);
      }
  }

  const setWidth = (id, p) => { const el = document.getElementById(id); if (el) el.style.width = p + '%'; };

  // Regime hero card
  updateAndFlash('regime-band', b.regimeBand);
  const oldRegimeScore = parseInt(document.getElementById('regime-score-num')?.textContent, 10) || 0;
  if (oldRegimeScore !== b.regimeScore) {
      animateCount(document.getElementById('regime-score-num'), oldRegimeScore, b.regimeScore, 600);
      const mp = document.getElementById('market-pulse');
      if (mp) {
          mp.classList.remove('value-changed-flash');
          void mp.offsetWidth;
          mp.classList.add('value-changed-flash');
      }
  }

  if (window.marketPulse) {
    const regimeDelta = previousRegimeScore > 0 ? (b.regimeScore - previousRegimeScore) : undefined;
    window.marketPulse.updateScore(b.regimeScore, regimeDelta);
  }

  // A/D
  const oldAdv = parseInt(document.getElementById('bm-advances')?.textContent, 10) || 0;
  const oldDec = parseInt(document.getElementById('bm-declines')?.textContent, 10) || 0;
  const oldUnch = parseInt(document.getElementById('bm-unchanged')?.textContent, 10) || 0;

  if (oldAdv !== b.advances || oldDec !== b.declines) {
      animateCount(document.getElementById('bm-advances'), oldAdv, b.advances, 500);
      animateCount(document.getElementById('bm-declines'), oldDec, b.declines, 500);
      animateCount(document.getElementById('bm-unchanged'), oldUnch, b.unchanged, 500);
      flashValueChange(document.getElementById('bm-advances'));
  }

  setWidth('ad-bar-adv', (b.advances / b.total) * 100);
  setWidth('ad-bar-dec', (b.declines / b.total) * 100);

  // MA breadth
  const oldSma21 = document.getElementById('bm-sma21')?.textContent.trim();
  const oldSma50 = document.getElementById('bm-sma50')?.textContent.trim();
  const newSma21 = b.pctAboveSMA21 + '%';
  const newSma50 = b.pctAboveSMA50 + '%';
  if (oldSma21 !== newSma21 || oldSma50 !== newSma50) {
      if (document.getElementById('bm-sma21')) document.getElementById('bm-sma21').textContent = newSma21;
      if (document.getElementById('bm-sma50')) document.getElementById('bm-sma50').textContent = newSma50;
      flashValueChange(document.getElementById('bm-sma21'));
  }
  setWidth('bm-ma-fill', b.maBreadthScore);
  const maFill = document.getElementById('bm-ma-fill');
  if (maFill) maFill.className = 'mini-progress-fill ' +
    (b.maBreadthScore > 60 ? 'bm-green' : b.maBreadthScore > 40 ? 'bm-amber' : 'bm-red');

  // 52W high & New H/L
  const old52H = document.getElementById('bm-52high-val')?.textContent.trim();
  const new52H = b.pctNear52High + '%';
  if (old52H !== new52H) {
      if (document.getElementById('bm-52high-val')) document.getElementById('bm-52high-val').textContent = new52H;
      flashValueChange(document.getElementById('bm-52high-val'));
  }
  setWidth('bm-52high-fill', b.pctNear52High);

  const oldNewH = parseInt(document.getElementById('bm-newhighs')?.textContent, 10) || 0;
  const oldNewL = parseInt(document.getElementById('bm-newlows')?.textContent, 10) || 0;
  if (oldNewH !== b.new52Highs || oldNewL !== b.new52Lows) {
      animateCount(document.getElementById('bm-newhighs'), oldNewH, b.new52Highs, 500);
      animateCount(document.getElementById('bm-newlows'), oldNewL, b.new52Lows, 500);
      flashValueChange(document.getElementById('bm-newhighs'));
  }

  // Qualifying scan ratio
  const qualCount = Array.isArray(stocksData) ? stocksData.length : 0;
  const scanPct = b.total > 0 ? Math.round((qualCount / b.total) * 1000) / 10 : b.scanStrength;
  const scanValEl = document.getElementById('bm-scan-val');
  if (scanValEl) scanValEl.textContent = `${scanPct}% pass`;
  const scanSubEl = document.getElementById('bm-scan-sub');
  if (scanSubEl) scanSubEl.textContent = `${qualCount} of ${b.total} qualify`;

  renderDashboardSectorHeatmap();
  renderRegimeWarning();
  renderBreadthTrendSparkline();
}

const REGIME_MESSAGES = {
  'Bull Run':    { text: 'Broad uptrend — favour Stage 2 breakouts and momentum continuation.', type: 'bullish', preset: 'bull-run', presetLabel: 'Stage 2 + Strong →' },
  'Bullish':     { text: 'Healthy breadth — favourable for swing entries with full sizing.', type: 'bullish', preset: 'strong', presetLabel: 'Strong Swing →' },
  'Neutral':     { text: 'Mixed breadth — stick to Grade-A leaders and tighten stops.', type: 'neutral', preset: 'elite', presetLabel: 'Elite Only →' },
  'Bearish':     { text: 'Deteriorating breadth — avoid new long risk; manage open trades.', type: 'bearish', preset: 'elite', presetLabel: 'Defensive Elite →' },
  'Bear Market': { text: 'Bear regime — preserve capital; no new swing longs.', type: 'danger', preset: null, presetLabel: null },
};

function renderRegimeWarning() {
  const msg = REGIME_MESSAGES[marketBreadth.regimeBand];
  if (!msg) return;

  const guidanceEl = document.getElementById('regime-guidance-text');
  if (guidanceEl) {
    guidanceEl.textContent = msg.text;
  }

  const presetBtn = document.getElementById('btn-regime-preset');
  if (presetBtn) {
    if (msg.preset) {
      presetBtn.textContent = msg.presetLabel;
      presetBtn.classList.remove('hidden');
      presetBtn.onclick = (e) => {
        e.stopPropagation();
        applyRegimePreset(msg.preset);
      };
    } else {
      presetBtn.classList.add('hidden');
      presetBtn.onclick = null;
    }
  }

  // Remove any legacy injected banner if present
  document.getElementById('regime-warning-banner')?.remove();
}

// Global helper to set value and update visual state of custom select dropdowns
function setSelect(id, labelId, val) {
    const el = document.getElementById(id);
    if (el) el.value = val || 'all';
    
    const dropdownPrefix = id.replace('filter-', '');
    const dropdownItems = document.querySelectorAll(`#${dropdownPrefix}-dropdown .select-dropdown-item`);
    if (dropdownItems.length > 0) {
        dropdownItems.forEach(item => {
            const isActive = item.dataset.value === (val || 'all');
            item.classList.toggle('active', isActive);
            if (isActive) {
                const label = document.getElementById(labelId);
                if (label) label.innerHTML = item.innerHTML;
            }
        });
    } else {
        const label = document.getElementById(labelId);
        if (label) label.textContent = val || 'all';
    }
}

function applyRegimePreset(presetKey) {
  const searchInput = document.getElementById('search-input');
  if (searchInput) searchInput.value = '';

  currentSetupFilter = 'all';
  document.querySelectorAll('#setup-filter-chips .filter-chip').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.value === 'all');
  });

  currentMtfFilter = 'all';
  document.querySelectorAll('#mtf-filter-chips .filter-chip').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.value === 'all');
  });

  const targetStage = presetKey === 'bull-run' ? 'Stage 2' : 'all';
  document.querySelectorAll('#stage-filter-chips .filter-chip').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.value === targetStage);
  });

  const rangeInputs = [
        'filter-rsi-min', 'filter-rsi-max', 'filter-rs-rating-min', 'filter-rs-rating-max',
        'filter-rvol-min', 'filter-rvol-max',
        'filter-change-min', 'filter-change-max',
        'filter-pe-min', 'filter-pe-max',
        'filter-deliv-min', 'filter-deliv-max'
  ];
  rangeInputs.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });

  setSelect('filter-ims', 'selected-ims-label', 'all');
  setSelect('filter-candle', 'selected-candle-label', 'all');

  const volFilterInput = document.getElementById('filter-volume-alert');
  if (volFilterInput) volFilterInput.value = 'all';
  const volLabel = document.getElementById('selected-volume-filter-label');
  if (volLabel) volLabel.textContent = 'All Volume';
  document.querySelectorAll('#volume-filter-dropdown .select-dropdown-item').forEach(item => {
    item.classList.remove('active');
    const chk = item.querySelector('input[type="checkbox"]');
    if (chk) chk.checked = false;
  });

  const swingBand = presetKey === 'bull-run' ? 'strong' : presetKey;
  setSelect('filter-swing', 'selected-swing-label', swingBand);

  filterAndRender();

  const screenerTab = document.querySelector('.workspace-tab[data-view="screener"]');
  if (screenerTab) {
    if (document.getElementById('view-screener')?.classList.contains('active') === false) {
      screenerTab.click();
    }
  } else {
    switchWorkspace('screener');
  }
}

window.applyRegimePreset = applyRegimePreset;

async function saveBreadthSnapshot() {
  if (!marketBreadth.total) return;
  try {
    const payload = {
      advances: marketBreadth.advances,
      declines: marketBreadth.declines,
      unchanged: marketBreadth.unchanged,
      pct_sma21: marketBreadth.pctAboveSMA21,
      pct_sma50: marketBreadth.pctAboveSMA50,
      pct_52high: marketBreadth.pctNear52High,
      avg_recommend: marketBreadth.avgRecommend,
      regime_score: marketBreadth.regimeScore,
      regime_band: marketBreadth.regimeBand
    };

    await fetch('/api/breadth-snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (_) {}
}

function getRegimeDelta(history) {
  if (!history || history.length < 2) return { value: 0, label: '• 0', cls: 'flat' };
  const current = history[0]?.regimeScore ?? 0;
  const prev    = history[1]?.regimeScore ?? current;
  const diff    = current - prev;
  if (diff > 0) return { value: diff, label: `▲ ${diff}`, cls: 'up' };
  if (diff < 0) return { value: diff, label: `▼ ${Math.abs(diff)}`, cls: 'down' };
  return { value: 0, label: '• 0', cls: 'flat' };
}

let latestRegimeHistory = [];
let regimeHistoryChartInstance = null;

async function openRegimeHistoryModal() {
  try {
    const res = await fetch('/api/breadth-history?limit=90');
    const data = await res.json();
    latestRegimeHistory = data.history || [];
    const body = document.getElementById('regime-history-body');
    if (!body) return;

    const getBandClass = (band) => {
      const b = (band || '').toLowerCase().replace(' ', '-');
      if (b === 'bull-run' || b === 'bullish') return 'val-up';
      if (b === 'neutral') return 'bm-unch';
      if (b === 'bearish' || b === 'bear-market') return 'val-down';
      return '';
    };

    // Render trajectory chart inside modal
    const chartCanvas = document.getElementById('regime-history-chart');
    if (chartCanvas && typeof Chart !== 'undefined') {
      const ordered = [...latestRegimeHistory].reverse();
      if (regimeHistoryChartInstance) {
        regimeHistoryChartInstance.destroy();
      }
      regimeHistoryChartInstance = new Chart(chartCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels: ordered.map(r => r.date),
          datasets: [{
            label: 'Regime Score',
            data: ordered.map(r => r.regimeScore),
            borderColor: '#3b82f6',
            backgroundColor: 'rgba(59, 130, 246, 0.12)',
            borderWidth: 2,
            tension: 0.25,
            pointRadius: ordered.length <= 20 ? 3 : 0,
            pointHoverRadius: 4,
            fill: true
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: '#0f172a',
              borderColor: 'rgba(148, 163, 184, 0.28)',
              borderWidth: 1,
              cornerRadius: 6
            }
          },
          scales: {
            x: {
              grid: { color: 'rgba(148, 163, 184, 0.08)', drawBorder: false },
              ticks: { color: '#94a3b8', font: { family: 'IBM Plex Mono', size: 10 }, maxTicksLimit: 8 }
            },
            y: {
              min: 0,
              max: 100,
              grid: { color: 'rgba(148, 163, 184, 0.08)', drawBorder: false },
              ticks: { color: '#94a3b8', font: { family: 'IBM Plex Mono', size: 10 }, stepSize: 25 }
            }
          }
        }
      });
    }

    body.innerHTML = `
      <table class="regime-history-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Time</th>
            <th>Regime Band</th>
            <th style="text-align:right;">Score</th>
            <th style="text-align:right;">SMA21</th>
            <th style="text-align:right;">SMA50</th>
            <th style="text-align:right;">52W H</th>
          </tr>
        </thead>
        <tbody>
          ${(latestRegimeHistory).map(r => `
            <tr>
              <td style="font-variant-numeric:tabular-nums;">${r.date}</td>
              <td style="font-variant-numeric:tabular-nums;">${r.time}</td>
              <td class="${getBandClass(r.regimeBand)}" style="font-weight:600;">${r.regimeBand}</td>
              <td style="text-align:right; font-weight:700; color:var(--color-text-primary); font-variant-numeric:tabular-nums;">${r.regimeScore}</td>
              <td style="text-align:right; font-variant-numeric:tabular-nums;">${r.pctAboveSMA21}%</td>
              <td style="text-align:right; font-variant-numeric:tabular-nums;">${r.pctAboveSMA50}%</td>
              <td style="text-align:right; font-variant-numeric:tabular-nums;">${r.pctNear52High}%</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
    document.getElementById('regime-history-modal')?.classList.remove('hidden');
  } catch (_) {}
}

function exportRegimeHistoryToCSV() {
  if (!latestRegimeHistory || latestRegimeHistory.length === 0) {
    if (typeof showToast === 'function') showToast('No regime history data available to export.', 'info');
    return;
  }
  let csv = "Date,Time,Regime Band,Regime Score,Advances,Declines,% Above SMA21,% Above SMA50,% Near 52W High,Avg Analyst Rating\n";
  latestRegimeHistory.forEach(r => {
    csv += `"${r.date}","${r.time}","${r.regimeBand}",${r.regimeScore},${r.advances || 0},${r.declines || 0},${r.pctAboveSMA21},${r.pctAboveSMA50},${r.pctNear52High},${r.avgRecommend || 0}\n`;
  });
  
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.setAttribute("href", url);
  link.setAttribute("download", `regime_breadth_history_${new Date().toISOString().split('T')[0]}.csv`);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function getBreadthHistory(limit = 20) {
  try {
    const res = await fetch(`/api/breadth-history?limit=${limit}`);
    const data = await res.json();
    return data.history || [];
  } catch (err) {
    console.error('Error fetching breadth history:', err);
    return [];
  }
}

async function renderBreadthTrendSparkline() {
  try {
    const history = await getBreadthHistory(20);
    if (!history || history.length < 2) return;

    if (typeof AlertEngine !== 'undefined' && typeof marketBreadth !== 'undefined' && typeof marketBreadth.regimeScore !== 'undefined') {
        AlertEngine.checkRegimeDelta(marketBreadth.regimeScore, history);
    }

    const delta = getRegimeDelta(history);
    const deltaEl = document.getElementById('regime-score-delta');
    if (deltaEl) {
      deltaEl.textContent = delta.label;
      deltaEl.className = `market-pulse-delta ${delta.cls}`;
    }

    const chronologicalHist = [...history].reverse();

    // 1. A/D Ratio Sparkline
    const adSeries = chronologicalHist.map(h => ((h.advances || 0) / Math.max((h.advances || 0) + (h.declines || 0), 1)) * 100);
    const adCanvas = document.getElementById('spark-ad');
    if (adCanvas && adSeries.length >= 2) {
      renderSparkline(adCanvas, adSeries, adSeries[adSeries.length - 1] >= adSeries[0]);
    }

    // 2. MA Breadth Sparkline
    const maSeries = chronologicalHist.map(h => (((h.pctAboveSMA21 || 0) + (h.pctAboveSMA50 || 0)) / 2));
    const maCanvas = document.getElementById('spark-ma');
    if (maCanvas && maSeries.length >= 2) {
      renderSparkline(maCanvas, maSeries, maSeries[maSeries.length - 1] >= maSeries[0]);
    }

    // 3. 52W High Breadth Sparkline
    const hiSeries = chronologicalHist.map(h => h.pctNear52High || 0);
    const hiCanvas = document.getElementById('spark-52w');
    if (hiCanvas && hiSeries.length >= 2) {
      renderSparkline(hiCanvas, hiSeries, hiSeries[hiSeries.length - 1] >= hiSeries[0]);
    }
  } catch (err) {
    console.error('Error rendering sparklines:', err);
  }
}

// ── Dashboard Actionable Setups & Watchlist/Risk Pulse Helpers ──

window.inspectTickerOnDashboard = function(rawTicker) {
  if (!rawTicker) return;
  const clean = String(rawTicker).replace(/^(NSE:|BSE:)/i, '').trim().toUpperCase();
  const inScreener = (stocksData || []).find(s => (s.clean_ticker || '').toUpperCase() === clean);
  if (inScreener && typeof openTradeDrawer === 'function') {
    openTradeDrawer(inScreener.clean_ticker);
    return;
  }
  if (typeof watchlistDataMap !== 'undefined' && watchlistDataMap[clean]) {
    const wlItem = watchlistDataMap[clean];
    if (typeof stocksData !== 'undefined') {
      // Temporarily leverage openTradeDrawerFromRRG fallback if not in universe
      const inUni = (universeData || []).find(u => (u.ticker || u.clean_ticker || '').toUpperCase() === clean);
      if (inUni && typeof openTradeDrawerFromRRG === 'function') {
        openTradeDrawerFromRRG(clean);
        return;
      }
    }
    if (typeof openTradingView === 'function') {
      openTradingView(clean);
      return;
    }
  }
  const inUni = (universeData || []).find(u => (u.ticker || u.clean_ticker || '').toUpperCase() === clean);
  if (inUni && typeof openTradeDrawerFromRRG === 'function') {
    openTradeDrawerFromRRG(clean);
    return;
  }
  if (typeof openTradingView === 'function') {
    openTradingView(clean);
  }
};

function renderDashboardTopSetups() {
  const tbody = document.getElementById('dashboard-setups-tbody');
  const countEl = document.getElementById('dashboard-setups-count');
  if (!tbody) return;

  const list = [...(stocksData || [])];
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:1.25rem; color:#94a3b8;">No scanned setups loaded yet.</td></tr>';
    if (countEl) countEl.textContent = '0 setups';
    return;
  }

  const mode = window.dashboardSetupTab || 'elite';
  let filtered = list;
  if (mode === 'breakout') {
    filtered = list.filter(s => (s.setupLabel || '').includes('Breakout') || (s.setupTags || []).some(t => t.includes('Breakout')));
  } else if (mode === 'pullback') {
    filtered = list.filter(s => (s.setupLabel || '').includes('Pullback') || (s.setupTags || []).some(t => t.includes('Pullback')));
  } else if (mode === 'rvol') {
    filtered = list.filter(s => (parseFloat(s.relative_volume) || 0) >= 1.5 && (parseFloat(s.change) || 0) >= 0);
  } else {
    filtered = list.filter(s => ['elite', 'strong'].includes((s.swingband || '').toLowerCase()) || (parseFloat(s.swingscore) || 0) >= 6);
  }

  if (filtered.length === 0) {
    filtered = list;
  }

  const stageRank = (st) => (st === 'Stage 2' ? 3 : st === 'Stage 1' ? 2 : st === 'Stage 3' ? 1 : st === 'Stage 4' ? -1 : 0);

  filtered.sort((a, b) => {
    if (mode === 'rvol') {
      return (parseFloat(b.relative_volume) || 0) - (parseFloat(a.relative_volume) || 0);
    }
    if (mode === 'elite') {
      const stDiff = stageRank(b.stage_label) - stageRank(a.stage_label);
      if (stDiff !== 0) return stDiff;
    }
    const swingDiff = (parseFloat(b.swingscore) || 0) - (parseFloat(a.swingscore) || 0);
    if (swingDiff !== 0) return swingDiff;
    const rsDiff = (parseFloat(b.relative_strength_rating) || 0) - (parseFloat(a.relative_strength_rating) || 0);
    if (rsDiff !== 0) return rsDiff;
    return (parseFloat(b.relative_volume) || 0) - (parseFloat(a.relative_volume) || 0);
  });

  const topRows = filtered.slice(0, 7);
  if (countEl) countEl.textContent = `${filtered.length} matching · showing top ${topRows.length}`;

  tbody.innerHTML = topRows.map(s => {
    const chg = parseFloat(s.change) || 0;
    const chgCls = chg >= 0 ? 'val-up' : 'val-down';
    const chgSign = chg > 0 ? '+' : '';
    const rvol = parseFloat(s.relative_volume);
    const rvolStr = !isNaN(rvol) ? `${rvol.toFixed(2)}x` : '—';
    const rs = s.relative_strength_rating != null ? Math.round(s.relative_strength_rating) : '—';
    const stage = s.stage_label || 'Unknown';
    const stageClass = stage === 'Stage 2' ? 'stage-2-badge' : stage === 'Stage 1' ? 'stage-1-badge' : stage === 'Stage 3' ? 'stage-3-badge' : stage === 'Stage 4' ? 'stage-4-badge' : 'badge-neutral';
    const swingBand = (s.swingband || 'weak').toLowerCase();
    const swingCls = swingBand === 'elite' ? 'badge-swing-elite' : swingBand === 'strong' ? 'badge-swing-strong' : swingBand === 'watch' ? 'badge-swing-watch' : 'badge-swing-weak';
    const setupHtml = typeof makeSetupPill === 'function' ? makeSetupPill(s.setupLabel || 'Early Watch', s.setupConfidence || 0, s.setupTags || []) : escapeHtml(s.setupLabel || '—');
    const safeTicker = escapeHtml(s.clean_ticker || '');
    return `
      <tr data-ticker="${safeTicker}">
        <td>
          <div class="dash-ticker-cell">
            <span class="dash-ticker-sym">${safeTicker}</span>
            <span class="dash-ticker-sector">${escapeHtml(s.sector || 'NSE')}</span>
          </div>
        </td>
        <td class="num">₹${(parseFloat(s.close) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
        <td class="num ${chgCls}">${chgSign}${chg.toFixed(2)}%</td>
        <td class="num">${rvolStr}</td>
        <td class="num">${rs}</td>
        <td class="ctr"><span class="badge ${stageClass}">${escapeHtml(stage)}</span></td>
        <td class="ctr">${setupHtml}</td>
        <td class="ctr"><span class="badge ${swingCls}">${s.swingscore ?? '—'}/10</span></td>
        <td class="ctr">
          <div class="dash-row-actions">
            <button type="button" class="dash-icon-btn js-dash-chart" data-ticker="${safeTicker}" title="Open Chart in new tab" aria-label="Open chart for ${safeTicker}">
              <i data-lucide="external-link" style="width: 13px; height: 13px;"></i>
            </button>
            <button type="button" class="dash-icon-btn js-dash-wl" data-ticker="${safeTicker}" title="Add to Watchlist" aria-label="Add ${safeTicker} to Watchlist">
              <i data-lucide="plus" style="width: 13px; height: 13px;"></i>
            </button>
          </div>
        </td>
      </tr>`;
  }).join('');

  if (typeof window.initIcons === 'function') {
    window.initIcons(tbody);
  }

  if (tbody.dataset.boundClick !== '1') {
    tbody.dataset.boundClick = '1';
    tbody.addEventListener('click', (e) => {
      const chartBtn = e.target.closest('.js-dash-chart');
      if (chartBtn) {
        e.stopPropagation();
        if (typeof openTradingView === 'function') openTradingView(chartBtn.dataset.ticker, e);
        return;
      }
      const wlBtn = e.target.closest('.js-dash-wl');
      if (wlBtn) {
        e.stopPropagation();
        if (typeof addToWatchlist === 'function') addToWatchlist(wlBtn.dataset.ticker, e);
        return;
      }
      const row = e.target.closest('tr[data-ticker]');
      if (row && row.dataset.ticker) {
        window.inspectTickerOnDashboard(row.dataset.ticker);
      }
    });
  }
}

window.renderDashboardTopSetups = renderDashboardTopSetups;

function renderDashboardWatchlistPulse() {
  const openCountEl = document.getElementById('dash-open-trades-count');
  const openPnlEl = document.getElementById('dash-open-pnl');
  const wlCountEl = document.getElementById('dash-watchlist-count');
  const listEl = document.getElementById('wl-pulse-list');
  if (!listEl) return;

  const openTrades = (journalData || []).filter(t => t.status === 'open');
  let openPnl = 0;
  openTrades.forEach(t => {
    const clean = (t.ticker || '').replace(/^(NSE:|BSE:)/i, '').toUpperCase();
    const live = (stocksData || []).find(s => (s.clean_ticker || '').toUpperCase() === clean) ||
                 (typeof watchlistDataMap !== 'undefined' ? watchlistDataMap[clean] : null);
    const ltp = live && live.close ? parseFloat(live.close) : parseFloat(t.entry);
    if (!isNaN(ltp) && !isNaN(parseFloat(t.entry)) && !isNaN(parseFloat(t.qty))) {
      openPnl += (ltp - parseFloat(t.entry)) * parseFloat(t.qty);
    }
  });

  const wlRaw = Array.isArray(watchlistStocks) ? watchlistStocks : [];
  const cleanWl = Array.from(new Set(wlRaw.map(s => String(s).replace(/^(NSE:|BSE:)/i, '').trim().toUpperCase()).filter(Boolean)));

  if (openCountEl) openCountEl.textContent = String(openTrades.length);
  if (openPnlEl) {
    const sign = openPnl > 0 ? '+' : openPnl < 0 ? '-' : '';
    openPnlEl.textContent = `${sign}₹${Math.abs(Math.round(openPnl)).toLocaleString('en-IN')}`;
    openPnlEl.className = `wl-risk-value ${openPnl > 0 ? 'val-up' : openPnl < 0 ? 'val-down' : ''}`;
  }
  if (wlCountEl) wlCountEl.textContent = String(cleanWl.length);

  if (cleanWl.length === 0 && openTrades.length === 0) {
    listEl.innerHTML = '<div class="dash-empty-box">No watchlist symbols or open trades yet. Click <strong>+</strong> on any setup row to track it here.</div>';
    return;
  }

  const enriched = cleanWl.map(sym => {
    const sData = (stocksData || []).find(s => (s.clean_ticker || '').toUpperCase() === sym) ||
                  (typeof watchlistDataMap !== 'undefined' ? watchlistDataMap[sym] : null);
    const uData = !sData ? (universeData || []).find(u => (u.ticker || u.clean_ticker || '').toUpperCase() === sym) : null;
    const src = sData || uData;
    const isOpen = openTrades.some(t => (t.ticker || '').replace(/^(NSE:|BSE:)/i, '').toUpperCase() === sym);
    const rawSetup = sData ? sData.setupLabel : null;
    const cleanSetup = (rawSetup && rawSetup !== 'None' && rawSetup !== 'Early Watch')
      ? rawSetup
      : (src?.stage_label && src.stage_label !== 'Unknown'
          ? `${src.stage_label}${src.sector ? ' · ' + src.sector : ''}`
          : (src?.sector || 'Watchlist'));
    return {
      ticker: sym,
      close: src ? parseFloat(src.close) : null,
      change: src && src.change != null ? parseFloat(src.change) : null,
      setup: cleanSetup,
      swing: sData && sData.swingscore != null ? sData.swingscore : null,
      isOpen
    };
  }).sort((a, b) => {
    if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
    return Math.abs(b.change || 0) - Math.abs(a.change || 0);
  });

  const displayItems = enriched.slice(0, 6);
  listEl.innerHTML = displayItems.map(item => {
    const chgStr = item.change !== null && !isNaN(item.change)
      ? `${item.change > 0 ? '+' : ''}${item.change.toFixed(2)}%`
      : '—';
    const chgCls = item.change > 0 ? 'val-up' : item.change < 0 ? 'val-down' : '';
    const priceStr = item.close !== null && !isNaN(item.close) ? `₹${item.close.toFixed(2)}` : '—';
    return `
      <div class="wl-pulse-item" data-ticker="${escapeHtml(item.ticker)}" role="button" tabindex="0" title="Inspect ${escapeHtml(item.ticker)}">
        <div class="wl-pulse-left">
          <span class="wl-pulse-ticker">
            ${escapeHtml(item.ticker)}
            ${item.isOpen ? '<span class="badge badge-status-open" style="font-size:0.62rem; padding:1px 5px;">OPEN</span>' : ''}
            ${item.swing !== null ? `<span class="badge badge-neutral" style="font-size:0.62rem; padding:1px 5px;">${item.swing}/10</span>` : ''}
          </span>
          <span class="wl-pulse-meta">${escapeHtml(item.setup)}</span>
        </div>
        <div class="wl-pulse-right">
          <span class="wl-pulse-price">${priceStr}</span>
          <span class="wl-pulse-chg ${chgCls}">${chgStr}</span>
        </div>
      </div>`;
  }).join('');

  if (listEl.dataset.boundClick !== '1') {
    listEl.dataset.boundClick = '1';
    listEl.addEventListener('click', (e) => {
      const item = e.target.closest('.wl-pulse-item[data-ticker]');
      if (item && item.dataset.ticker) {
        window.inspectTickerOnDashboard(item.dataset.ticker);
      }
    });
    listEl.addEventListener('keydown', (e) => {
      const item = e.target.closest('.wl-pulse-item[data-ticker]');
      if (item && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        window.inspectTickerOnDashboard(item.dataset.ticker);
      }
    });
  }
}

window.renderDashboardWatchlistPulse = renderDashboardWatchlistPulse;

// Global sector strength scores cache
let sectorScores = {};

// Sector Strength Scorer
function calculateSectorScores(stocks) {
    if (!stocks || stocks.length === 0) {
        sectorScores = {};
        return;
    }
    
    // Group stocks by sector
    const sectorsMap = {};
    stocks.forEach(stock => {
        const sector = stock.sector;
        if (!sector) return;
        
        if (!sectorsMap[sector]) {
            sectorsMap[sector] = [];
        }
        sectorsMap[sector].push(stock);
    });
    
    const universeW = stocks.map(s => s.perf_w).filter(v => v != null && !isNaN(v));
    const universeM = stocks.map(s => s.perf_m).filter(v => v != null && !isNaN(v));
    const universe3M = stocks.map(s => s.perf_3m).filter(v => v != null && !isNaN(v));
    
    // Compute universe benchmarks (proxies for Nifty 50) using Median to align with RRG
    const avgUniverse1W = universeW.length > 0 ? getMedian(universeW) : 0;
    const avgUniverse1M = universeM.length > 0 ? getMedian(universeM) : 0;
    const avgUniverse3M = universe3M.length > 0 ? getMedian(universe3M) : 0;
    
    sectorScores = {};
    
    Object.keys(sectorsMap).forEach(sector => {
        const sectorStocks = sectorsMap[sector];
        const count = sectorStocks.length;
        
        // 1. Relative Strength vs Universe/Market (40 points)
        // 1. Relative Strength vs Universe/Market (40 points)
        const wValues = sectorStocks.map(s => s.perf_w).filter(v => v != null && !isNaN(v));
        const mValues = sectorStocks.map(s => s.perf_m).filter(v => v != null && !isNaN(v));
        const m3Values = sectorStocks.map(s => s.perf_3m).filter(v => v != null && !isNaN(v));
        
        const avgSector1W = wValues.length > 0 ? getMedian(wValues) : 0;
        const avgSector1M = mValues.length > 0 ? getMedian(mValues) : 0;
        const avgSector3M = m3Values.length > 0 ? getMedian(m3Values) : 0;
        
        const diff1W = avgSector1W - avgUniverse1W;
        const diff1M = avgSector1M - avgUniverse1M;
        const diff3M = avgSector3M - avgUniverse3M;
        
        const combinedRS = (diff1M * 1.5) + (diff3M * 1.0);
        const rsScore = Math.max(0, Math.min(40, 20 + (combinedRS * 2)));
        
        // 2. Breadth: Advances vs Declines (25 points)
        let advances = 0;
        sectorStocks.forEach(s => {
            if (s.change > 0) advances++;
        });
        const breadthPct = count > 0 ? (advances / count) : 0.5;
        const breadthScore = breadthPct * 25;
        
        // 3. Trend: close above SMA21 and SMA50 (20 points)
        let inTrend = 0;
        sectorStocks.forEach(s => {
            const close = parseFloat(s.close) || 0;
            const sma21 = parseFloat(s.SMA21) || 0;
            const sma50 = parseFloat(s.SMA50) || 0;
            if (close > sma21 && close > sma50) {
                inTrend++;
            }
        });
        const trendPct = count > 0 ? (inTrend / count) : 0.5;
        const trendScore = trendPct * 20;
        
        // 4. Leadership: stocks near 52W high (15 points)
        let leaders = 0;
        sectorStocks.forEach(s => {
            const close = parseFloat(s.close) || 0;
            const high52 = parseFloat(s.price_52_week_high || s.price52weekhigh) || 0;
            if (high52 > 0 && close >= (high52 * 0.96)) {
                leaders++;
            }
        });
        const leadershipPct = count > 0 ? (leaders / count) : 0.2;
        const leadershipScore = leadershipPct * 15;
        
        const totalScore = Math.round(rsScore + breadthScore + trendScore + leadershipScore);
        
        let quadrant = 'Lagging';
        if (diff1M > 0 && diff1W > 0) quadrant = 'Leading';
        else if (diff1M <= 0 && diff1W > 0) quadrant = 'Improving';
        else if (diff1M > 0 && diff1W <= 0) quadrant = 'Weakening';
        
        sectorScores[sector] = {
            score: totalScore,
            advances: advances,
            declines: count - advances,
            count: count,
            avg1W: avgSector1W,
            avg1M: avgSector1M,
            avg3M: avgSector3M,
            delta1W: diff1W,
            delta1M: diff1M,
            quadrant: quadrant,
            isTop3: false
        };
    });
    
    // Assign isTop3 flag to the top 3 valid sectors
    const validSectors = Object.keys(sectorScores).filter(s => sectorScores[s].count >= 2);
    validSectors.sort((a, b) => sectorScores[b].score - sectorScores[a].score);
    validSectors.slice(0, 3).forEach(s => {
        sectorScores[s].isTop3 = true;
    });
}

function applyImsSectorAdjustment(stock) {
    if (!stock.ims_breakdown || stock.intraday_score === undefined) return;
    
    const alignIdx = stock.ims_breakdown.findIndex(b => b.toLowerCase().includes("sector alignment"));
    if (alignIdx !== -1) {
        const line = stock.ims_breakdown[alignIdx];
        const alreadyHasPoint = line.includes('(+1)');
        
        const sect = stock.sector;
        const isStrongSector = !!(sect && sectorScores[sect] && sectorScores[sect].isTop3);
        
        if (isStrongSector && !alreadyHasPoint) {
            stock.intraday_score += 1;
        } else if (!isStrongSector && alreadyHasPoint) {
            stock.intraday_score -= 1;
        }
        
        if (isStrongSector) {
            stock.ims_breakdown[alignIdx] = `Strong sector alignment: ${sect} (${sectorScores[sect].score}/100) (+1)`;
        } else if (sect && sectorScores[sect]) {
            stock.ims_breakdown[alignIdx] = `Neutral/Weak sector alignment: ${sect} (${sectorScores[sect].score}/100) (+0)`;
        } else {
            stock.ims_breakdown[alignIdx] = `Sector alignment unknown (+0)`;
        }
        
        // Update IMS band
        if (stock.intraday_score >= 7) {
            stock.ims_band = "strong";
        } else if (stock.intraday_score >= 5) {
            stock.ims_band = "moderate";
        } else {
            stock.ims_band = "weak";
        }
    }
}

function applySwingSectorAdjustment(stock) {
    if (!stock.swingbreakdown || stock.swingscore === undefined) return;
    
    const alignIdx = stock.swingbreakdown.findIndex(b => b.toLowerCase().includes("sector alignment"));
    if (alignIdx !== -1) {
        const line = stock.swingbreakdown[alignIdx];
        const alreadyHasPoint = line.includes('(+1)');
        
        const sect = stock.sector;
        const isStrongSector = !!(sect && sectorScores[sect] && sectorScores[sect].isTop3);
        
        if (isStrongSector && !alreadyHasPoint) {
            stock.swingscore += 1;
        } else if (!isStrongSector && alreadyHasPoint) {
            stock.swingscore -= 1;
        }
        
        if (stock.swingscore > 10) stock.swingscore = 10;
        
        if (isStrongSector) {
            stock.swingbreakdown[alignIdx] = `Strong sector alignment: ${sect} (${sectorScores[sect].score}/100) (+1)`;
        } else if (sect && sectorScores[sect]) {
            stock.swingbreakdown[alignIdx] = `Neutral/Weak sector alignment: ${sect} (${sectorScores[sect].score}/100) (+0)`;
        } else {
            stock.swingbreakdown[alignIdx] = `Sector alignment unknown (+0)`;
        }
        
        if (stock.swingscore >= 8) stock.swingband = "elite";
        else if (stock.swingscore >= 6) stock.swingband = "strong";
        else if (stock.swingscore >= 4) stock.swingband = "watch";
        else stock.swingband = "weak";
    }
}

// Calculate summary stats
function calculateStats(stocks, calculateSectors = true) {
    if (stocks.length === 0) return;
    
    // Compute sector strength scores
    if (calculateSectors) {
        calculateSectorScores(stocks);
    }
    
    computeMarketBreadth(universeData.length > 0 ? universeData : stocks, filteredStocks ?? stocks);
    renderBreadthPanel();
    
    // Recalculate IMS and Swing Sector Alignment using real sector scores

    
    stocks.forEach(stock => {
        applyImsSectorAdjustment(stock);
        applySwingSectorAdjustment(stock);
        
        // Re-evaluate Sector Leader setup label based on valid sector scores
        if (stock.perf_w > 0 && stock.close > stock.SMA21) {
            const sect = stock.sector;
            if (sect && sectorScores[sect] && sectorScores[sect].isTop3) {
                if (stock.setupLabel !== "Breakout Ready" && stock.setupLabel !== "Pullback to MA" && stock.setupLabel !== "Inside Bar Coil") {
                    stock.setupLabel = "Sector Leader";
                }
                if (stock.setupTags && !stock.setupTags.includes("Sector Leader")) {
                    stock.setupTags.push("Sector Leader");
                }
            }
        }
        
    });
    
    // Accessibility: run after cards have been rendered
    if (typeof makeKeyboardClickable === 'function') {
        makeKeyboardClickable('.stat-card');
    }
}

// Show error message in table body
function showErrorState(message) {
    const visibleCount = columnsConfig.filter(c => c.isVisible).length;
    if (tableBody) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="${visibleCount + 1}" class="table-empty-state">
                    <i data-lucide="alert-circle" style="width: 40px; height: 40px; color: hsl(350, 80%, 55%); margin-bottom: 1rem;"></i>
                    <p style="color:var(--accent-red); font-weight:600;">Scan Failed</p>
                    <p style="font-size:0.85rem; max-width:500px; margin:0.5rem auto 0 auto;">${message}</p>
                </td>
            </tr>
        `;
        window.initIcons(tableBody);
    }
    if (showingText) showingText.textContent = "Scan failed";
}

// Helper to check if stock close is flirting with or between 10, 21, and 50 MA/EMA
function checkMaFlirtingOrBetween(stock) {
    const price = parseFloat(stock.close);
    // Prefer EMA, fall back to SMA
    const ma10 = parseFloat(stock.EMA10 !== undefined && stock.EMA10 !== null ? stock.EMA10 : stock.SMA10);
    const ma21 = parseFloat(stock.EMA21 !== undefined && stock.EMA21 !== null ? stock.EMA21 : stock.SMA21);
    const ma50 = parseFloat(stock.EMA50 !== undefined && stock.EMA50 !== null ? stock.EMA50 : stock.SMA50);
    const isEma = (stock.EMA10 !== undefined && stock.EMA10 !== null);
    const maType = isEma ? "EMA" : "SMA";
    
    if (isNaN(price) || isNaN(ma10) || isNaN(ma21) || isNaN(ma50)) {
        return { isMatch: false, tooltip: "" };
    }
    
    const limit = 0.015;
    const diff10 = Math.abs(price - ma10) / ma10;
    const diff21 = Math.abs(price - ma21) / ma21;
    const diff50 = Math.abs(price - ma50) / ma50;
    
    const isFlirting10 = diff10 <= limit;
    const isFlirting21 = diff21 <= limit;
    const isFlirting50 = diff50 <= limit;
    
    const minMa = Math.min(ma10, ma21, ma50);
    const maxMa = Math.max(ma10, ma21, ma50);
    const isBetween = price >= minMa && price <= maxMa;
    
    const isMatch = isFlirting10 || isFlirting21 || isFlirting50 || isBetween;
    
    let tooltip = "";
    if (isMatch) {
        const details = [];
        details.push(`Price: ₹${price.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`);
        details.push(`10 ${maType}: ₹${ma10.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`);
        details.push(`21 ${maType}: ₹${ma21.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`);
        details.push(`50 ${maType}: ₹${ma50.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`);
        
        let reasonStr = "";
        if (isBetween) {
            reasonStr = `Price is between the ${maType}s`;
        } else {
            const flirtTypes = [];
            if (isFlirting10) flirtTypes.push(`10 ${maType} (within ${(diff10 * 100).toFixed(2)}%)`);
            if (isFlirting21) flirtTypes.push(`21 ${maType} (within ${(diff21 * 100).toFixed(2)}%)`);
            if (isFlirting50) flirtTypes.push(`50 ${maType} (within ${(diff50 * 100).toFixed(2)}%)`);
            reasonStr = `Price is flirting with: ${flirtTypes.join(", ")}`;
        }
        tooltip = `MA Compression Alert (${maType})\n${reasonStr}\n\n${details.join("\n")}`;
    }
    
    return { isMatch, tooltip };
}

// Read current Screener filter inputs and chips into one snapshot
function getActiveScreenerFilterState() {
    const parseNum = (id) => {
        const val = parseFloat(document.getElementById(id)?.value);
        return isNaN(val) ? null : val;
    };
    return {
        searchVal: (searchInput?.value || '').toLowerCase().trim(),
        rawSearch: (searchInput?.value || '').trim(),
        stageFilter: document.querySelector('#stage-filter-chips .filter-chip.active')?.dataset.value || 'all',
        nearHighFilter: document.querySelector('#near-high-chips .filter-chip.active')?.dataset.value || 'all',
        setupFilter: typeof currentSetupFilter !== 'undefined' ? currentSetupFilter : 'all',
        mtfFilter: typeof currentMtfFilter !== 'undefined' ? currentMtfFilter : 'all',
        sectorVal: selectedSector || 'all',
        statFilter: activeStatFilter || null,
        rvolMin: parseNum('filter-rvol-min'),
        rvolMax: parseNum('filter-rvol-max'),
        changeMin: parseNum('filter-change-min'),
        changeMax: parseNum('filter-change-max'),
        peMin: parseNum('filter-pe-min'),
        peMax: parseNum('filter-pe-max'),
        rsiMin: parseNum('filter-rsi-min'),
        rsiMax: parseNum('filter-rsi-max'),
        rsRatingMin: parseNum('filter-rs-rating-min'),
        rsRatingMax: parseNum('filter-rs-rating-max'),
        delivMin: parseNum('filter-deliv-min'),
        delivMax: parseNum('filter-deliv-max'),
        imsFilter: document.getElementById('filter-ims')?.value || 'all',
        swingFilter: document.getElementById('filter-swing')?.value || 'all',
        candleFilter: document.getElementById('filter-candle')?.value || 'all',
        volumeFilter: document.getElementById('filter-volume-alert')?.value || 'all'
    };
}

// Keep Quick-Filter Rail & Sort toggle visuals synchronized with Screener filter state
function syncQuickFilterRail(f) {
    const activeFlags = {
        stage2: f.stageFilter === 'Stage 2',
        breakout: f.setupFilter === 'Breakout Ready',
        pullback: f.setupFilter === 'Pullback to MA',
        rs80: f.rsRatingMin !== null && f.rsRatingMin >= 80,
        near52w: f.nearHighFilter === 'yes',
        'swing-elite': f.swingFilter === 'elite'
    };

    document.querySelectorAll('#quick-filter-rail .quick-filter-pill[data-quick-filter]').forEach(pill => {
        const isActive = Boolean(activeFlags[pill.dataset.quickFilter]);
        pill.classList.toggle('active', isActive);
        pill.setAttribute('aria-pressed', String(isActive));
    });

    if (btnQuickSwing) {
        const isSwingSorted = currentTab === 'rr-setups'
            ? (typeof rrSortField !== 'undefined' && rrSortField === 'swingscore' && rrSortOrder === 'desc')
            : (currentSortField === 'swingscore' && currentSortOrder === 'desc');
        btnQuickSwing.classList.toggle('active', isSwingSorted);
    }
}

// Update Active Filters Count badge and quick-rail filter summary pills
function updateActiveFiltersCount(filterState) {
    const f = filterState || getActiveScreenerFilterState();
    const tags = [];

    if (f.rawSearch) tags.push(`Search: ${f.rawSearch}`);
    if (f.sectorVal !== 'all') tags.push(`Sector: ${f.sectorVal}`);
    if (f.statFilter && f.statFilter !== 'total') tags.push(`Lens: ${f.statFilter}`);
    if (f.stageFilter !== 'all') tags.push(f.stageFilter);
    if (f.setupFilter !== 'all') tags.push(f.setupFilter);
    if (f.nearHighFilter !== 'all') tags.push(`Near 52W: ${f.nearHighFilter}`);
    if (f.mtfFilter !== 'all') tags.push(`MTF ${f.mtfFilter}TF`);
    if (f.rvolMin !== null || f.rvolMax !== null) tags.push(`RVOL ${f.rvolMin ?? '0'}-${f.rvolMax ?? '∞'}`);
    if (f.changeMin !== null || f.changeMax !== null) tags.push(`Chg ${f.changeMin ?? ''}%..${f.changeMax ?? ''}%`);
    if (f.peMin !== null || f.peMax !== null) tags.push(`P/E ${f.peMin ?? ''}-${f.peMax ?? ''}`);
    if (f.rsiMin !== null || f.rsiMax !== null) tags.push(`RSI ${f.rsiMin ?? ''}-${f.rsiMax ?? ''}`);
    if (f.rsRatingMin !== null || f.rsRatingMax !== null) tags.push(`RS ${f.rsRatingMin ?? ''}-${f.rsRatingMax ?? ''}`);
    if (f.delivMin !== null || f.delivMax !== null) tags.push(`Deliv ${f.delivMin ?? '0'}-${f.delivMax ?? '100'}%`);
    if (f.imsFilter !== 'all') tags.push(`IMS: ${f.imsFilter}`);
    if (f.swingFilter !== 'all') tags.push(`Swing: ${f.swingFilter}`);
    if (f.candleFilter !== 'all') tags.push(f.candleFilter);
    if (f.volumeFilter !== 'all') tags.push(`Vol: ${f.volumeFilter}`);

    const count = tags.length;
    const badge = document.getElementById('active-filters-count');
    if (badge) {
        badge.textContent = count > 0 ? `${count} active` : '';
        badge.style.display = count > 0 ? 'inline-block' : 'none';
    }

    const clearBtn = document.getElementById('btn-clear-all-filters');
    if (clearBtn) {
        clearBtn.style.display = count > 0 ? 'inline-block' : 'none';
    }

    const quickResetBtn = document.getElementById('btn-quick-reset');
    if (quickResetBtn) {
        quickResetBtn.style.display = count > 0 ? 'inline-flex' : 'none';
    }

    const summaryEl = document.getElementById('active-filter-summary');
    if (summaryEl) {
        summaryEl.innerHTML = tags.slice(0, 4).map(t => `<span class="active-filter-tag">${escapeHtml(t)}</span>`).join('')
            + (tags.length > 4 ? `<span class="active-filter-tag">+${tags.length - 4} more</span>` : '');
    }

    syncQuickFilterRail(f);
}

// Shared Screener filter predicate used by both Overview and R:R Setups
function matchesScreenerFilters(stock, f) {
    const matchesSearch = !f.searchVal ||
                          (stock.clean_ticker && stock.clean_ticker.toLowerCase().includes(f.searchVal)) ||
                          (stock.description && stock.description.toLowerCase().includes(f.searchVal)) ||
                          (stock.setupLabel && stock.setupLabel.toLowerCase().includes(f.searchVal));
    const matchesSector = f.sectorVal === 'all' || stock.sector === f.sectorVal;

    const inRange = (val, min, max) => {
        if (min !== null && (val === null || val === undefined || val < min)) return false;
        if (max !== null && (val === null || val === undefined || val > max)) return false;
        return true;
    };

    if (!matchesSearch || !matchesSector) return false;
    if (!inRange(stock.relative_volume, f.rvolMin, f.rvolMax)) return false;
    if (!inRange(stock.change, f.changeMin, f.changeMax)) return false;
    if (!inRange(stock.pe_ratio, f.peMin, f.peMax)) return false;
    if (!inRange(stock.RSI, f.rsiMin, f.rsiMax)) return false;
    if (!inRange(stock.relative_strength_rating, f.rsRatingMin, f.rsRatingMax)) return false;
    if (!inRange(stock.delivery_pct, f.delivMin, f.delivMax)) return false;

    const imsBand = stock.ims_band || 'weak';
    if (f.imsFilter === 'strong' && imsBand !== 'strong') return false;
    if (f.imsFilter === 'moderate' && imsBand !== 'moderate' && imsBand !== 'strong') return false;
    if (f.imsFilter === 'weak' && imsBand !== 'weak') return false;

    const swingBand = stock.swingband || 'weak';
    if (f.swingFilter === 'elite' && swingBand !== 'elite') return false;
    if (f.swingFilter === 'strong' && swingBand !== 'elite' && swingBand !== 'strong') return false;
    if (f.swingFilter === 'watch' && swingBand !== 'elite' && swingBand !== 'strong' && swingBand !== 'watch') return false;

    if (f.candleFilter !== 'all') {
        const patterns = stock.candlestick_patterns || {};
        if (f.candleFilter === 'Bullish Engulfing' && patterns['Engulfing'] !== 100) return false;
        if (f.candleFilter === 'Bearish Engulfing' && patterns['Engulfing'] !== -100) return false;
        if (f.candleFilter !== 'Bullish Engulfing' && f.candleFilter !== 'Bearish Engulfing' &&
            (patterns[f.candleFilter] === undefined || patterns[f.candleFilter] === 0)) {
            return false;
        }
    }

    if (f.setupFilter !== 'all') {
        let matchesSetup = true;
        if (f.setupFilter === 'Earnings-Safe') {
            const eDate = stock.upcoming_earnings;
            if (eDate) {
                const [ey, em, ed] = eDate.split('-').map(Number);
                const diffDays = Math.round((new Date(ey, em - 1, ed) - new Date().setHours(0, 0, 0, 0)) / (1000 * 60 * 60 * 24));
                if (diffDays >= 0 && diffDays <= 5) matchesSetup = false;
            }
        } else if (f.setupFilter === 'Bullish Div') {
            const imsStrong = imsBand.toLowerCase() === 'strong';
            const swingStrong = ['strong', 'elite'].includes(swingBand.toLowerCase());
            matchesSetup = swingStrong && !imsStrong;
        } else if (f.setupFilter === 'vol_coil') {
            matchesSetup = stock.volDryUp === true;
        } else if (f.setupFilter === 'stage2_camp') {
            matchesSetup = Boolean(stock.setupLabel && stock.setupLabel.startsWith('Stage 2 Camp'));
        } else if (f.setupFilter === 'intel-high-grade') {
            const label = (stock.setupLabel || '').toUpperCase();
            matchesSetup = label.includes('[A]') || label.includes('[A+]');
        } else if (f.setupFilter === 'Delivery Breakout') {
            matchesSetup = (stock.delivery_signal === 'DELIVERY_BREAKOUT') ||
                           (Array.isArray(stock.setupTags) && stock.setupTags.some(t => typeof t === 'string' && t.toLowerCase().includes('delivery breakout'))) ||
                           (stock.delivery_pct >= 50 && (stock.relative_volume >= 1.5 || stock.volume_expansion >= 1.5 || stock.relative_volume_10d_calc >= 1.5));
        } else if (f.setupFilter === 'Stealth Accumulation') {
            matchesSetup = (stock.delivery_signal === 'STEALTH_ACCUMULATION') ||
                           (Array.isArray(stock.setupTags) && stock.setupTags.some(t => typeof t === 'string' && t.toLowerCase().includes('stealth accumulation'))) ||
                           (stock.delivery_pct >= 55 && (stock.accumulation_score >= 50 || stock.volDryUp || stock.is_inside_bar || Math.abs(stock.change || 0) <= 2.2));
        } else if (f.setupFilter === 'Episodic Surge') {
            matchesSetup = (stock.delivery_signal === 'EPISODIC_SURGE') ||
                           (Array.isArray(stock.setupTags) && stock.setupTags.some(t => typeof t === 'string' && t.toLowerCase().includes('episodic surge'))) ||
                           (stock.change >= 2.5 && stock.delivery_pct >= 48);
        } else {
            const sLabel = stock.setupLabel || '';
            const sTags = stock.setupTags || [];
            const sBand = swingBand.toLowerCase();
            matchesSetup = sLabel === f.setupFilter ||
                           sTags.includes(f.setupFilter) ||
                           (f.setupFilter === 'Pullback to MA' && (sLabel.includes('Pullback') || sTags.some(t => t.includes('Pullback')) || ['strong', 'elite'].includes(sBand))) ||
                           (f.setupFilter === 'Breakout Ready' && (sLabel.includes('Breakout') || sTags.some(t => t.includes('Breakout')) || ['strong', 'elite'].includes(sBand))) ||
                           (f.setupFilter === 'Inside Bar Coil' && (sLabel.includes('Coil') || stock.is_inside_bar || stock.volDryUp)) ||
                           (f.setupFilter === 'Sector Leader' && (sLabel.includes('Leader') || sTags.some(t => t.includes('Leader')))) ||
                           (f.setupFilter === 'Momentum Continuation' && (sLabel.includes('Momentum') || sTags.some(t => t.includes('Momentum'))));
        }
        if (!matchesSetup) return false;
    }

    if (f.stageFilter !== 'all' && (stock.stage_label || 'Unknown') !== f.stageFilter) {
        return false;
    }

    if (f.nearHighFilter !== 'all') {
        const high52 = stock.price_52_week_high;
        const close = stock.close;
        const isNear = (high52 && close) ? (close >= high52 * 0.95) : false;
        if ((f.nearHighFilter === 'yes' && !isNear) || (f.nearHighFilter === 'no' && isNear)) {
            return false;
        }
    }

    if (f.statFilter && f.statFilter !== 'total') {
        const sb = swingBand.toLowerCase();
        if (f.statFilter === 'elite' && sb !== 'elite') return false;
        if (f.statFilter === 'strong' && sb !== 'strong') return false;
        if (f.statFilter === 'leader' && stock.setupLabel !== 'Sector Leader') return false;
        if (f.statFilter === 'breakout' && stock.setupLabel !== 'Breakout Ready') return false;
    }

    if (f.volumeFilter !== 'all') {
        const selectedFilters = f.volumeFilter.split(',');
        const volMatch = (selectedFilters.includes('ppv') && stock.is_blue_bar) ||
                         (selectedFilters.includes('vol-surge') && stock.is_green_bar) ||
                         (selectedFilters.includes('dry-vol') && stock.is_orange_bar);
        if (!volMatch) return false;
    }

    if (f.mtfFilter !== 'all') {
        const mtfVal = stock.mtfScore !== undefined ? stock.mtfScore : 0;
        if (mtfVal !== parseInt(f.mtfFilter, 10)) return false;
    }

    return true;
}

function filterAndRender() {
    const filterState = getActiveScreenerFilterState();
    updateActiveFiltersCount(filterState);

    filteredStocks = stocksData.filter(stock => matchesScreenerFilters(stock, filterState));

    currentPage = 1;
    sortStocks();

    const activeWorkspace = document.querySelector('.workspace-tab.active')?.dataset.view;
    if (activeWorkspace === 'rrg') {
        if (typeof renderRRG === 'function') renderRRG();
    } else if (activeWorkspace === 'intraday' || currentTab === 'intraday') {
        if (typeof renderIntradayWorkspace === 'function') renderIntradayWorkspace();
    } else if (currentTab === 'rr-setups') {
        if (typeof runRRScreen === 'function') runRRScreen();
    } else if (currentTab === 'journal') {
        if (typeof renderJournal === 'function') renderJournal();
    } else {
        renderTable();
    }
}

// Handle sorting column triggers
function handleSort(field, clickedHeader) {
    if (isDraggingHeader) return; // Prevent sorting when dragging headers
    
    if (currentSortField === field) {
        // Toggle direction
        currentSortOrder = currentSortOrder === 'desc' ? 'asc' : 'desc';
    } else {
        currentSortField = field;
        currentSortOrder = 'desc'; // Default to high-to-low on change
    }
    
    currentPage = 1;
    sortStocks();
    syncQuickFilterRail(getActiveScreenerFilterState());
    renderTableHeader(); // Re-render headers to update indicators
    renderTable();       // Re-render table body with sorted items
}

// Sort filtered stocks list
function sortStocks() {
    filteredStocks.sort((a, b) => {
        let valA = a[currentSortField];
        let valB = b[currentSortField];
        
        if (currentSortField === 'day_range_pct') {
            if (valA === undefined || valA === null) {
                const h = parseFloat(a.high);
                const l = parseFloat(a.low);
                const c = parseFloat(a.close);
                valA = (!isNaN(h) && !isNaN(l) && h > l && !isNaN(c)) ? ((c - l) / (h - l)) * 100 : -1;
            }
            if (valB === undefined || valB === null) {
                const h = parseFloat(b.high);
                const l = parseFloat(b.low);
                const c = parseFloat(b.close);
                valB = (!isNaN(h) && !isNaN(l) && h > l && !isNaN(c)) ? ((c - l) / (h - l)) * 100 : -1;
            }
        }
        
        // Handle undefined or null values
        if (valA === undefined || valA === null) return 1;
        if (valB === undefined || valB === null) return -1;
        
        // String sort
        if (typeof valA === 'string') {
            return currentSortOrder === 'asc' 
                ? valA.localeCompare(valB) 
                : valB.localeCompare(valA);
        }
        
        // Numeric sort with secondary tiebreaker
        let res = currentSortOrder === 'asc' ? valA - valB : valB - valA;
        if (res === 0 && currentSortField === 'swingscore') {
             // secondary sort by 1W Perf if tied on swingscore
             let perfA = a['perf_w'] || 0;
             let perfB = b['perf_w'] || 0;
             res = currentSortOrder === 'asc' ? perfA - perfB : perfB - perfA;
        }
        return res;
    });
}

function destroyAllSparklines() {
  sparklineRegistry.forEach(chart => chart.destroy());
  sparklineRegistry.clear();
}

// ── Stat Card Filter click handler ──
window.applyStatFilter = function(filter) {
    if (activeStatFilter === filter) {
        // Toggle off if clicking the same active filter
        activeStatFilter = null;
    } else {
        activeStatFilter = filter;
    }
    
    // Update UI highlights
    document.querySelectorAll('.stat-card').forEach(card => card.classList.remove('active'));
    if (activeStatFilter) {
        const activeCard = document.getElementById(`card-${activeStatFilter}`);
        if (activeCard) activeCard.classList.add('active');
    }

    // Since this acts as a global top-level filter, we might want to clear other strict drop-downs, 
    // or let them compound. Let's let them compound for maximum flexibility.
    filterAndRender();
};

// Render data inside table
function renderTable() {
    function simBadge(stock) {
        return stock.growth_data_source === 'simulated'
            ? '<span class="sim-disclaimer" title="Simulated value" style="color:var(--color-warning,#f59e0b);font-size:.85em;margin-right:2px;cursor:help;">~</span>'
            : '';
    }
    const visibleCount = columnsConfig.filter(c => c.isVisible).length;
    
    if (filteredStocks.length === 0) {
        if (tableBody) {
            tableBody.innerHTML = `
                <tr>
                    <td colspan="${visibleCount + 1}">
                        <div class="empty-state-card">
                            <div class="empty-state-icon">
                                <i data-lucide="search" style="width: 48px; height: 48px;"></i>
                            </div>
                            <div class="empty-state-title">No matching instruments found</div>
                            <div class="empty-state-desc">We couldn't find any stocks meeting your active filters. Try broadening your criteria (e.g., lower the minimum relative volume or clear the search filters).</div>
                            <button class="btn btn-secondary empty-state-action" onclick="window.resetScreenerFilters()">Reset Filters</button>
                        </div>
                    </td>
                </tr>
            `;
            window.initIcons(tableBody);
        }
        showingText.textContent = "Showing 0 stocks";
        const pagControls = document.getElementById('pagination-controls');
        if (pagControls) pagControls.innerHTML = '';
        return;
    }
    
    // Pagination slicing
    const totalPages = Math.ceil(filteredStocks.length / itemsPerPage);
    if (currentPage > totalPages) {
        currentPage = totalPages;
    }
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = Math.min(startIndex + itemsPerPage, filteredStocks.length);
    const pageItems = filteredStocks.slice(startIndex, endIndex);

    let html = '';
    pageItems.forEach(stock => {
        const isStrongIms = (stock.intraday_score >= 7 || stock.ims_band === 'strong');
        let rowClass = isStrongIms ? 'ims-strong-row' : '';
        if (stock.scanDelta) {
            rowClass += ' row-highlight-change';
        }
        html += `<tr data-ticker="${stock.clean_ticker}" class="${rowClass.trim()}" onclick="openTradeDrawer('${stock.clean_ticker}')">`;
        
        // Checkbox cell for multi-select bulk actions
        const isChecked = window.selectedTickers && window.selectedTickers.has(stock.clean_ticker) ? 'checked' : '';
        html += `
            <td class="select-col" onclick="event.stopPropagation();">
                <input type="checkbox" class="stock-checkbox" data-ticker="${stock.clean_ticker}" ${isChecked} style="cursor:pointer; width: 14px; height: 14px; vertical-align: middle;" onchange="toggleTickerSelection('${stock.clean_ticker}', this.checked)">
            </td>
        `;
        
        columnsConfig.forEach(col => {
            if (!col.isVisible) return;
            
            if (col.id === 'ticker') {
                const signalDetails = [];
                const sect = stock.sector;
                if (sect && sectorScores[sect] && sectorScores[sect].isTop3) {
                    signalDetails.push(`Top-3 Sector: ${sect} (${sectorScores[sect].score}/100)`);
                }
                if (stock.is_inside_bar) {
                    const h = stock.high != null ? Number(stock.high).toFixed(2) : '-';
                    const l = stock.low != null ? Number(stock.low).toFixed(2) : '-';
                    const h1 = stock['high[1]'] != null ? Number(stock['high[1]']).toFixed(2) : '-';
                    const l1 = stock['low[1]'] != null ? Number(stock['low[1]']).toFixed(2) : '-';
                    signalDetails.push(`Inside Bar Coil (H ₹${h} < Prev ₹${h1}, L ₹${l} > Prev ₹${l1})`);
                }
                if (stock.volDryUp) {
                    signalDetails.push('Volume Dry-Up: RVOL < 0.8 with tight base contraction');
                }
                const maFlirtingInfo = checkMaFlirtingOrBetween(stock);
                if (maFlirtingInfo.isMatch) {
                    signalDetails.push(maFlirtingInfo.tooltip.split('\n')[0]);
                }

                const imsStrong = (stock.ims_band || '').toLowerCase() === 'strong';
                const swingStrong = ['strong', 'elite'].includes((stock.swingband || '').toLowerCase());
                if (swingStrong && !imsStrong) {
                    signalDetails.push('Stealth Swing Accumulation: strong daily structure, quiet intraday');
                } else if (imsStrong && !swingStrong) {
                    signalDetails.push('Caution: Strong intraday burst on weaker daily swing base');
                }

                let high52wTagHtml = '';
                const high52w = parseFloat(stock.price_52_week_high);
                const closePrice = parseFloat(stock.close);
                if (!isNaN(high52w) && !isNaN(closePrice) && high52w > 0 && closePrice >= 0.98 * high52w) {
                    const tip52 = `Near 52-Week High\nCurrent: ₹${closePrice.toFixed(2)} | 52W High: ₹${high52w.toFixed(2)}`;
                    high52wTagHtml = `<span class="high-52w-tag" data-tip="${escapeHtml(tip52)}">52W</span>`;
                }

                let changeRibbonHtml = '';
                if (stock.scanDelta && stock.scanDelta.message) {
                    changeRibbonHtml = `<div class="change-ribbon" data-tip="Scan update">${escapeHtml(stock.scanDelta.message)}</div>`;
                }

                const signalsBadgeHtml = signalDetails.length
                    ? `<span class="signal-badge-trigger" tabindex="0" aria-label="${signalDetails.length} technical signals" data-tip="${escapeHtml(signalDetails.join('\n'))}">${signalDetails.length} sig</span>`
                    : '';

                html += `
                    <td data-column="ticker" class="ticker-col">
                        ${changeRibbonHtml}
                        <div class="symbol-cell">
                            <span class="ticker-main">
                                <span class="ticker-box">${escapeHtml(stock.clean_ticker)}</span>
                                ${high52wTagHtml}
                                ${signalsBadgeHtml}
                            </span>
                            <div class="ticker-actions">
                                <button class="btn-add-watchlist-table" onclick="event.stopPropagation(); openTradingView('${stock.clean_ticker}', event)" title="Open Chart (Shift+Click for TradingView)">
                                    <i data-lucide="line-chart" style="width: 14px; height: 14px;"></i>
                                </button>
                                <button class="btn-add-watchlist-table" onclick="event.stopPropagation(); addToWatchlist('${stock.clean_ticker}', event)" title="Add to Watchlist">
                                    <i data-lucide="plus" style="width: 14px; height: 14px;"></i>
                                </button>
                            </div>
                        </div>
                    </td>
                `;
            } else if (col.id === 'sector') {
                html += `
                    <td data-column="sector" style="color:var(--color-text-secondary); text-align:left; font-size: 0.8rem; font-family: 'Outfit', sans-serif;">${stock.sector || '—'}</td>
                `;
            } else if (col.id === 'setupLabel') {
                let label = stock.setupLabel || 'Early Watch';
                if (['Delivery Breakout', 'Stealth Accumulation', 'Episodic Surge'].includes(currentSetupFilter)) {
                    if (Array.isArray(stock.setupTags) && stock.setupTags.includes(currentSetupFilter)) {
                        label = currentSetupFilter;
                    } else if (stock.delivery_signal) {
                        label = stock.delivery_signal.replace('_', ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
                    }
                } else if ((label === 'Early Watch' || !label) && stock.delivery_signal) {
                    label = stock.delivery_signal.replace('_', ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
                }
                const conf = stock.setupConfidence || 0;
                const setupPillHtml = makeSetupPill(label, conf, stock.setupTags);
                
                html += `
                    <td data-column="setupLabel" class="text-center">
                        ${setupPillHtml}
                    </td>
                `;
            } else if (col.id === 'stage') {
                const stage = stock.stage_label || 'Unknown';
                let badgeClass = 'badge-secondary';
                if (stage === 'Stage 1') badgeClass = 'stage-1-badge';
                else if (stage === 'Stage 2') badgeClass = 'stage-2-badge';
                else if (stage === 'Stage 3') badgeClass = 'stage-3-badge';
                else if (stage === 'Stage 4') badgeClass = 'stage-4-badge';
                
                html += `
                    <td data-column="stage" class="text-center">
                        <span class="badge ${badgeClass}" style="font-family: 'Outfit'; font-weight: 600;">${stage}</span>
                    </td>
                `;
            } else if (col.id === 'mtfScore') {
                let mtfScore = stock.mtfScore !== undefined ? stock.mtfScore : 0;
                let badgeClass = 'mtf-none';
                let label = '0TF';
                if (mtfScore === 2) { badgeClass = 'mtf-both'; label = '2TF'; }
                else if (mtfScore === 1) { badgeClass = 'mtf-partial'; label = '1TF'; }
                
                html += `
                    <td data-column="mtfScore" class="text-center">
                        <span class="badge ${badgeClass}" title="${stock.mtfLabel || 'None'}">${label}</span>
                    </td>
                `;

            } else if (col.id === 'description') {
                const description = stock.description || '';
                html += `
                    <td data-column="description" class="description-col" style="font-weight: 600; color: var(--color-text-primary); text-overflow: ellipsis; white-space: nowrap; overflow: hidden; max-width: 200px;" title="${escapeHtml(description)}">
                        ${description || '—'}
                    </td>
                `;
            } else if (col.id === 'close') {
                html += `
                    <td data-column="close" class="text-right" style="font-weight:700; color:var(--color-text-primary);">₹${stock.close.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</td>
                `;
            } else if (col.id === 'change') {
                const change = stock.change || 0;
                const changeClass = change >= 0 ? 'val-up' : 'val-down';
                const changeSign = change > 0 ? '+' : '';
                const arrow = change >= 0 ? '▲' : '▼';
                html += `
                    <td data-column="change" class="text-right ${changeClass}" aria-label="${changeSign}${change.toFixed(2)} percent change">
                        <span style="display:inline-flex;align-items:center;gap:2px;"><span class="colorblind-arrow">${arrow}</span>${changeSign}${change.toFixed(2)}%</span>
                    </td>
                `;
            } else if (col.id === 'day_range') {
                const high = stock.high !== null && stock.high !== undefined ? parseFloat(stock.high) : null;
                const low = stock.low !== null && stock.low !== undefined ? parseFloat(stock.low) : null;
                const closePrice = stock.close !== null && stock.close !== undefined ? parseFloat(stock.close) : null;
                let rangeHtml = '-';

                if (high !== null && low !== null && closePrice !== null && !isNaN(high) && !isNaN(low) && !isNaN(closePrice) && high > low) {
                    const range = high - low;
                    const pos = closePrice - low;
                    const pct = Math.max(0, Math.min(100, (pos / range) * 100));

                    rangeHtml = `
                        <div class="day-range-container" title="Low: ₹${low.toFixed(2)} | High: ₹${high.toFixed(2)} | Close: ₹${closePrice.toFixed(2)}">
                            <div class="day-range-bar">
                                <div class="day-range-fill" style="width: ${pct}%;"></div>
                                <div class="day-range-marker" style="left: ${pct}%;"></div>
                            </div>
                        </div>
                    `;
                }

                html += `
                    <td data-column="day_range" class="text-center">${rangeHtml}</td>
                `;
            } else if (col.id === 'volume') {
                const volume = stock.volume !== null && stock.volume !== undefined ? stock.volume : 0;
                let volContent = formatVolume(volume);
                const isBlueBar = stock.is_blue_bar === true;
                const isGreenBar = stock.is_green_bar === true;
                const isOrangeBar = stock.is_orange_bar === true;
                if (isBlueBar) {
                    volContent = `<span class="vol-capsule vol-capsule--ppv" title="Pocket Pivot (Blue Bar)">${volContent}</span>`;
                } else if (isGreenBar) {
                    volContent = `<span class="vol-capsule vol-capsule--vol-surge" title="Volume Surge (Green Bar)">${volContent}</span>`;
                } else if (isOrangeBar) {
                    volContent = `<span class="vol-capsule vol-capsule--dry-vol" title="Dry Volume (Orange Bar)">${volContent}</span>`;
                }
                html += `
                    <td data-column="volume" class="text-right" style="font-family: 'Outfit', sans-serif;">${volContent}</td>
                `;
            } else if (col.id === 'perf_w') {
                const perf_w = stock.perf_w !== null && stock.perf_w !== undefined ? stock.perf_w : 0;
                const perfWClass = perf_w >= 0 ? 'val-up' : 'val-down';
                const perfWSign = perf_w > 0 ? '+' : '';
                html += `
                    <td data-column="perf_w" class="text-right ${perfWClass}">${perfWSign}${perf_w.toFixed(2)}%</td>
                `;
            } else if (col.id === 'perf_m') {
                const perfMClass = stock.perf_m >= 0 ? 'val-up' : 'val-down';
                const perfMSign = stock.perf_m > 0 ? '+' : '';
                html += `
                    <td data-column="perf_m" class="text-right ${perfMClass}">${perfMSign}${stock.perf_m.toFixed(2)}%</td>
                `;
            } else if (col.id === 'perf_3m') {
                const perf_3m = stock.perf_3m !== null && stock.perf_3m !== undefined ? stock.perf_3m : 0;
                const perf3mClass = perf_3m >= 0 ? 'val-up' : 'val-down';
                const perf3mSign = perf_3m > 0 ? '+' : '';
                html += `
                    <td data-column="perf_3m" class="text-right ${perf3mClass}">${perf3mSign}${perf_3m.toFixed(2)}%</td>
                `;
            } else if (col.id === 'mkt_cap_cr') {
                const mkt_cap_cr = stock.mkt_cap_cr !== null && stock.mkt_cap_cr !== undefined ? stock.mkt_cap_cr : 0;
                html += `
                    <td data-column="mkt_cap_cr" class="text-right">₹${mkt_cap_cr.toLocaleString('en-IN', {maximumFractionDigits: 0})} Cr</td>
                `;
            } else if (col.id === 'atr_pct') {
                const atr_pct = stock.atr_pct !== null && stock.atr_pct !== undefined ? stock.atr_pct : 0;
                html += `
                    <td data-column="atr_pct" class="text-right" style="font-weight:600; color:var(--color-text-primary);">${atr_pct}%</td>
                `;
            } else if (col.id === 'relative_volume') {
                const relative_volume = stock.relative_volume !== null && stock.relative_volume !== undefined ? stock.relative_volume : 0;
                html += `
                    <td data-column="relative_volume" class="text-right" style="font-weight:600; color:var(--color-text-primary);">${relative_volume}</td>
                `;
            } else if (col.id === 'gap') {
                const gapClass = stock.gap != null ? (stock.gap >= 0 ? 'val-up' : 'val-down') : '';
                const gapSign = stock.gap > 0 ? '+' : '';
                html += `<td data-column="gap" class="text-right ${gapClass}">${stock.gap != null ? gapSign + stock.gap.toFixed(2) + '%' : '<span class="val-na">—</span>'}</td>`;
            } else if (col.id === 'change_from_open') {
                const cfoClass = stock.change_from_open != null ? (stock.change_from_open >= 0 ? 'val-up' : 'val-down') : '';
                const cfoSign = stock.change_from_open > 0 ? '+' : '';
                html += `<td data-column="change_from_open" class="text-right ${cfoClass}">${stock.change_from_open != null ? cfoSign + stock.change_from_open.toFixed(2) + '%' : '<span class="val-na">—</span>'}</td>`;
            } else if (col.id === 'vwap') {
                html += `<td data-column="vwap" class="text-right">${stock.VWAP != null ? '₹' + stock.VWAP.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2}) : '<span class="val-na">—</span>'}</td>`;
            } else if (col.id === 'rsi') {
                const rsiClass = stock.RSI != null ? (stock.RSI >= 70 ? 'val-up' : stock.RSI <= 30 ? 'val-down' : '') : '';
                html += `<td data-column="rsi" class="text-right ${rsiClass}" style="font-weight:600;">${renderFundVal(stock.RSI, 1)}</td>`;
            } else if (col.id === 'relative_strength_rating') {
                html += `<td data-column="relative_strength_rating" class="text-right">${renderFundVal(stock.relative_strength_rating, 0)}</td>`;
            } else if (col.id === 'pct_above_low') {
                const pct_above_low = stock.pct_above_low !== null && stock.pct_above_low !== undefined ? stock.pct_above_low : 0;
                html += `
                    <td data-column="pct_above_low" class="text-right" style="color:var(--accent-green); font-weight:600;">+${pct_above_low}%</td>
                `;
            } else if (col.id === 'turnover_m') {
                const turnover_m = stock.turnover_m !== null && stock.turnover_m !== undefined ? stock.turnover_m : 0;
                html += `
                    <td data-column="turnover_m" class="text-right">₹${turnover_m.toFixed(1)} Cr</td>
                `;
            } else if (col.id === 'ivf_score') {
                const ivfScore = stock.ivf_score ?? 0;
                const ivfLevel = stock.ivf_level ?? 'Normal';
                const ivfLabel = stock.ivf_label ?? '';
                const ivfColorMap = {
                    'Ultra-High':   { text: '#34d399', bg: 'rgba(16,185,129,0.20)', border: 'rgba(16,185,129,0.40)' },
                    'High':         { text: '#4ade80', bg: 'rgba(74,222,128,0.12)', border: 'rgba(74,222,128,0.30)' },
                    'Above Average':{ text: '#fbbf24', bg: 'rgba(251,191,36,0.12)', border: 'rgba(251,191,36,0.30)' },
                    'Normal':       { text: '#94a3b8', bg: 'rgba(148,163,184,0.08)', border: 'rgba(148,163,184,0.20)' },
                    'Anemic':       { text: '#f87171', bg: 'rgba(248,113,113,0.15)', border: 'rgba(248,113,113,0.35)' }
                };
                const ivfStyle = ivfColorMap[ivfLevel] || ivfColorMap['Normal'];
                html += `<td data-column="ivf_score" class="text-center" data-tip="${escapeHtml(ivfLabel || ivfLevel)}"><span style="display:inline-block;background:${ivfStyle.bg};color:${ivfStyle.text};border:1px solid ${ivfStyle.border};border-radius:4px;padding:2px 7px;font-size:0.72rem;font-weight:700;letter-spacing:0.02em;white-space:nowrap;">${ivfScore.toFixed(2)}</span></td>`;
            } else if (col.id === 'delivery_pct') {
                const delivPct = stock.delivery_pct;
                if (delivPct !== null && delivPct !== undefined && !isNaN(delivPct)) {
                    let color = '#94a3b8';
                    let bg = 'rgba(148,163,184,0.08)';
                    let border = 'rgba(148,163,184,0.20)';
                    if (delivPct >= 60) {
                        color = '#34d399';
                        bg = 'rgba(16,185,129,0.18)';
                        border = 'rgba(16,185,129,0.35)';
                    } else if (delivPct >= 45) {
                        color = '#60a5fa';
                        bg = 'rgba(59,130,246,0.14)';
                        border = 'rgba(59,130,246,0.30)';
                    }
                    html += `<td data-column="delivery_pct" class="text-right" data-tip="NSE Bhavcopy Delivery: ${delivPct.toFixed(1)}% (20d avg: ${(stock.delivery_20d_avg || 0).toFixed(1)}%)">
                        <span style="display:inline-block;background:${bg};color:${color};border:1px solid ${border};border-radius:4px;padding:2px 6px;font-size:0.75rem;font-weight:700;white-space:nowrap;">${delivPct.toFixed(1)}%</span>
                    </td>`;
                } else {
                    html += `<td data-column="delivery_pct" class="text-right" style="color:var(--color-text-secondary);">—</td>`;
                }
            } else if (col.id === 'accumulation_score') {
                const accScore = stock.accumulation_score ?? 0;
                let colClass = accScore >= 70 ? '#34d399' : accScore >= 50 ? '#60a5fa' : '#94a3b8';
                html += `<td data-column="accumulation_score" class="text-right" style="font-weight:700; color:${colClass};">${accScore.toFixed(0)}</td>`;
            } else if (col.id === 'composite_score') {
                const compScore = stock.composite_score ?? 50.0;
                let bg = 'rgba(99,102,241,0.12)';
                let color = '#818cf8';
                let border = 'rgba(99,102,241,0.3)';
                if (compScore >= 75) {
                    bg = 'rgba(16,185,129,0.2)';
                    color = '#34d399';
                    border = 'rgba(16,185,129,0.4)';
                } else if (compScore >= 60) {
                    bg = 'rgba(59,130,246,0.15)';
                    color = '#60a5fa';
                    border = 'rgba(59,130,246,0.3)';
                }
                html += `<td data-column="composite_score" class="text-right">
                    <span style="display:inline-block;background:${bg};color:${color};border:1px solid ${border};border-radius:4px;padding:2px 7px;font-size:0.75rem;font-weight:700;">${compScore.toFixed(0)}</span>
                </td>`;
            } else if (col.id === 'pe_ratio') {
                const peClass = stock.pe_ratio != null
                    ? (stock.pe_ratio < 15 ? 'val-up' : stock.pe_ratio > 40 ? 'val-down' : '')
                    : '';
                html += `<td data-column="pe_ratio" class="text-right ${peClass}" style="font-weight:600;">${renderFundVal(stock.pe_ratio, 1)}</td>`;
            } else if (col.id === 'ev_ebitda') {
                const evClass = stock.ev_ebitda != null
                    ? (stock.ev_ebitda < 10 ? 'val-up' : stock.ev_ebitda > 20 ? 'val-down' : '')
                    : '';
                html += `<td data-column="ev_ebitda" class="text-right ${evClass}">${renderFundVal(stock.ev_ebitda, 1)}</td>`;
            } else if (col.id === 'pb_ratio') {
                const pbClass = stock.pb_ratio != null
                    ? (stock.pb_ratio < 1.5 ? 'val-up' : stock.pb_ratio > 5 ? 'val-down' : '')
                    : '';
                html += `<td data-column="pb_ratio" class="text-right ${pbClass}">${renderFundVal(stock.pb_ratio, 2)}</td>`;
            } else if (col.id === 'ps_ratio') {
                html += `<td data-column="ps_ratio" class="text-right">${renderFundVal(stock.ps_ratio, 2)}</td>`;
            } else if (col.id === 'div_yield') {
                html += `<td data-column="div_yield" class="text-right">${renderFundVal(stock.div_yield, 2, '%')}</td>`;
            } else if (col.id === 'fcf_yield') {
                const fcfClass = stock.fcf_yield != null
                    ? (stock.fcf_yield >= 3 ? 'val-up' : stock.fcf_yield < 0 ? 'val-down' : '')
                    : '';
                html += `<td data-column="fcf_yield" class="text-right ${fcfClass}">${renderFundVal(stock.fcf_yield, 2, '%')}</td>`;
            } else if (col.id === 'ev_cr') {
                html += `<td data-column="ev_cr" class="text-right">${stock.ev_cr != null ? '₹' + stock.ev_cr.toLocaleString('en-IN', {maximumFractionDigits: 0}) + ' Cr' : '<span class=\"val-na\">—</span>'}</td>`;
            } else if (col.id === 'roe') {
                const roeClass = stock.roe != null ? (stock.roe >= 15 ? 'val-up' : stock.roe < 8 ? 'val-down' : '') : '';
                html += `<td data-column="roe" class="text-right ${roeClass}" style="font-weight:600;">${renderFundVal(stock.roe, 1, '%')}</td>`;
            } else if (col.id === 'roce') {
                const roceClass = stock.roce != null ? (stock.roce >= 15 ? 'val-up' : stock.roce < 8 ? 'val-down' : '') : '';
                html += `<td data-column="roce" class="text-right ${roceClass}" style="font-weight:600;">${renderFundVal(stock.roce, 1, '%')}</td>`;
            } else if (col.id === 'roa') {
                html += `<td data-column="roa" class="text-right">${renderFundVal(stock.roa, 1, '%')}</td>`;
            } else if (col.id === 'gross_margin') {
                html += `<td data-column="gross_margin" class="text-right">${renderFundVal(stock.gross_margin, 1, '%')}</td>`;
            } else if (col.id === 'ebitda_margin') {
                const lowMarginSectors = ['Trading', 'Distribution', 'Retail', 'FMCG'];
                const isLowMarginSector = lowMarginSectors.some(s => (stock.sector || '').includes(s));
                const emGreenThreshold  = isLowMarginSector ? 8  : 20;
                const emRedThreshold    = isLowMarginSector ? 3  : 10;
                const emClass = stock.ebitda_margin != null
                    ? (stock.ebitda_margin >= emGreenThreshold ? 'val-up' : stock.ebitda_margin < emRedThreshold ? 'val-down' : '')
                    : '';
                html += `<td data-column="ebitda_margin" class="text-right ${emClass}">${renderFundVal(stock.ebitda_margin, 1, '%')}</td>`;
            } else if (col.id === 'debt_to_equity') {
                const financialSectors = ['Banking', 'Finance', 'NBFC', 'Insurance'];
                const isFinancialSector = financialSectors.some(s => (stock.sector || '').includes(s));
                const deGreenThreshold = isFinancialSector ? 5  : 0.5;
                const deRedThreshold   = isFinancialSector ? 10 : 1.5;
                const deClass = stock.debt_to_equity != null
                    ? (stock.debt_to_equity <= deGreenThreshold ? 'val-up' : stock.debt_to_equity > deRedThreshold ? 'val-down' : '')
                    : '';
                html += `<td data-column="debt_to_equity" class="text-right ${deClass}" style="font-weight:600;">${renderFundVal(stock.debt_to_equity, 2)}</td>`;
            } else if (col.id === 'interest_coverage') {
                const icClass = stock.interest_coverage != null ? (stock.interest_coverage >= 3 ? 'val-up' : stock.interest_coverage < 1.5 ? 'val-down' : '') : '';
                html += `<td data-column="interest_coverage" class="text-right ${icClass}">${renderFundVal(stock.interest_coverage, 1, 'x')}</td>`;
            } else if (col.id === 'cfo_pat') {
                const cfoClass = stock.cfo_pat != null
                    ? (stock.cfo_pat >= 80 ? 'val-up' : stock.cfo_pat < 40 ? 'val-down' : '')
                    : '';
                html += `<td data-column="cfo_pat" class="text-right ${cfoClass}">${renderFundVal(stock.cfo_pat, 1, '%')}</td>`;
            } else if (col.id === 'net_income_cr') {
                const niClass = stock.net_income_cr != null ? (stock.net_income_cr >= 0 ? 'val-up' : 'val-down') : '';
                const net_income_cr = stock.net_income_cr !== null && stock.net_income_cr !== undefined ? stock.net_income_cr : null;
                html += `<td data-column="net_income_cr" class="text-right ${niClass}">₹${net_income_cr !== null ? net_income_cr.toLocaleString('en-IN', {maximumFractionDigits: 0}) + ' Cr' : '<span class="val-na">—</span>'}</td>`;
            } else if (col.id === 'fcf_cr') {
                const fcfCrClass = stock.fcf_cr != null ? (stock.fcf_cr >= 0 ? 'val-up' : 'val-down') : '';
                const fcf_cr = stock.fcf_cr !== null && stock.fcf_cr !== undefined ? stock.fcf_cr : null;
                html += `<td data-column="fcf_cr" class="text-right ${fcfCrClass}">₹${fcf_cr !== null ? fcf_cr.toLocaleString('en-IN', {maximumFractionDigits: 0}) + ' Cr' : '<span class="val-na">—</span>'}</td>`;
            } else if (col.id === 'cfo_ebitda') {
                const cfoEbClass = stock.cfo_ebitda != null ? (stock.cfo_ebitda >= 70 ? 'val-up' : stock.cfo_ebitda < 40 ? 'val-down' : '') : '';
                html += `<td data-column="cfo_ebitda" class="text-right ${cfoEbClass}">${renderFundVal(stock.cfo_ebitda, 1, '%')}</td>`;
            } else if (col.id === 'wc_intensity') {
                const wcClass = stock.wc_intensity != null ? (stock.wc_intensity <= 15 ? 'val-up' : stock.wc_intensity > 30 ? 'val-down' : '') : '';
                html += `<td data-column="wc_intensity" class="text-right ${wcClass}">${simBadge(stock)}${renderFundVal(stock.wc_intensity, 1, '%')}</td>`;
            } else if (col.id === 'revenue_growth_qoq') {
                const qoqClass = stock.revenue_growth_qoq != null
                    ? (stock.revenue_growth_qoq >= 5 ? 'val-up' : stock.revenue_growth_qoq < 0 ? 'val-down' : '')
                    : '';
                html += `<td data-column="revenue_growth_qoq" class="text-right ${qoqClass}" style="font-weight:600;">${renderFundVal(stock.revenue_growth_qoq, 1, '%')}</td>`;
            } else if (col.id === 'revenue_growth_yoy') {
                const yoyClass = stock.revenue_growth_yoy != null ? (stock.revenue_growth_yoy >= 15 ? 'val-up' : stock.revenue_growth_yoy < 8 ? 'val-down' : '') : '';
                html += `<td data-column="revenue_growth_yoy" class="text-right ${yoyClass}" style="font-weight:600;">${renderFundVal(stock.revenue_growth_yoy, 1, '%')}</td>`;
            } else if (col.id === 'revenue_growth_3y') {
                const y3Class = stock.revenue_growth_3y != null ? (stock.revenue_growth_3y >= 15 ? 'val-up' : stock.revenue_growth_3y < 8 ? 'val-down' : '') : '';
                html += `<td data-column="revenue_growth_3y" class="text-right ${y3Class}" style="font-weight:600;">${simBadge(stock)}${renderFundVal(stock.revenue_growth_3y, 1, '%')}</td>`;
            } else if (col.id === 'ebitda_cagr') {
                const ecClass = stock.ebitda_cagr != null ? (stock.ebitda_cagr >= 15 ? 'val-up' : stock.ebitda_cagr < 8 ? 'val-down' : '') : '';
                html += `<td data-column="ebitda_cagr" class="text-right ${ecClass}">${simBadge(stock)}${renderFundVal(stock.ebitda_cagr, 1, '%')}</td>`;
            } else if (col.id === 'eps_cagr') {
                const epClass = stock.eps_cagr != null ? (stock.eps_cagr >= 15 ? 'val-up' : stock.eps_cagr < 8 ? 'val-down' : '') : '';
                html += `<td data-column="eps_cagr" class="text-right ${epClass}" style="font-weight:600;">${simBadge(stock)}${renderFundVal(stock.eps_cagr, 1, '%')}</td>`;
            } else if (col.id === 'bv_growth') {
                const bvClass = stock.bv_growth != null ? (stock.bv_growth >= 12 ? 'val-up' : stock.bv_growth < 6 ? 'val-down' : '') : '';
                html += `<td data-column="bv_growth" class="text-right ${bvClass}">${renderFundVal(stock.bv_growth, 1, '%')}</td>`;
            } else if (col.id === 'order_growth') {
                const ogClass = stock.order_growth != null ? (stock.order_growth >= 15 ? 'val-up' : '') : '';
                html += `<td data-column="order_growth" class="text-right ${ogClass}">${stock.order_growth != null ? stock.order_growth.toFixed(1) + '%' : '<span class="val-na">—</span>'}</td>`;
            } else if (col.id === 'segment_growth') {
                html += `<td data-column="segment_growth" class="text-left" style="font-size:0.75rem; color:var(--color-text-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:180px;" title="${stock.segment_growth || ''}">${stock.segment_growth != null ? stock.segment_growth : '<span class="val-na">—</span>'}</td>`;
            } else if (col.id === 'intraday_score') {
                const imsScore = stock.intraday_score != null ? stock.intraday_score : 0;
                const imsBand = stock.ims_band || 'weak';
                const imsBadgeClass = imsBand === 'strong' ? 'ims-strong' : imsBand === 'moderate' ? 'ims-moderate' : 'ims-weak';
                const imsBreakdown = (stock.ims_breakdown || []).join('\n');
                html += `
                    <td data-column="intraday_score" class="text-center">
                        <span class="ims-badge ${imsBadgeClass}" title="${escapeHtml(imsBreakdown)}">${imsScore}/10</span>
                    </td>
                `;
            } else if (col.id === 'swingscore') {
                const swingScore = stock.swingscore != null ? stock.swingscore : 0;
                const swingBand = stock.swingband || 'weak';
                const swingBadgeClass = 'badge-swing-' + swingBand;
                const swingBreakdown = (stock.swingbreakdown || []).join('\n');
                html += `
                    <td data-column="swingscore" class="text-center">
                        <span class="badge ${swingBadgeClass}" title="${escapeHtml(swingBreakdown)}" style="padding: 0.3rem 0.6rem; font-size: 0.75rem;">${swingScore}/10</span>
                    </td>
                `;
            } else if (col.id === 'days_in_scan') {
                const days = stock.days_in_scan || 0;
                let badgeClass = 'badge-neutral';
                if (days >= 3) badgeClass = 'badge-persistent';
                else if (days > 0) badgeClass = 'badge-fresh';
                
                html += `<td data-column="${col.id}" class="text-center"><span class="badge ${badgeClass}">${days}</span></td>`;
            } else if (col.id === 'first_seen') {
                const seen = stock.first_seen || 'New';
                html += `<td data-column="${col.id}" class="text-center" style="color:var(--color-text-secondary); font-size: 0.85rem;">${seen}</td>`;
            } else if (col.id === 'times_seen_20d') {
                const count = stock.times_seen_20d || 0;
                html += `<td data-column="${col.id}" class="text-center" style="font-weight: 600; color:var(--color-text-primary);">${count}</td>`;
            } else if (col.id === 're_entry') {
                const isReEntry = stock.re_entry;
                const entryHtml = isReEntry ? `<span class="badge badge-fresh" title="Re-entry setup">Re-entry</span>` : '<span class="val-na">—</span>';
                html += `<td data-column="${col.id}" class="text-center">${entryHtml}</td>`;
            } else if (col.id === 'upcoming_earnings') {
                const eDate = stock.upcoming_earnings;
                if (!eDate) {
                    html += `<td data-column="${col.id}" class="text-center" style="color:var(--color-text-secondary); font-size: 0.85rem;">-</td>`;
                } else {
                    const today = new Date();
                    const target = new Date(eDate);
                    const diffTime = target - today;
                    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                    
                    const formatted = target.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
                    
                    if (diffDays >= 0 && diffDays <= 5) {
                        // High risk - 5 days or less
                        html += `<td data-column="${col.id}" class="text-center"><span class="badge" style="background-color: rgba(232, 175, 52, 0.2); color: #e8af34; border: 1px solid rgba(232, 175, 52, 0.4);" title="Earnings in ${diffDays} days — consider waiting for post-earnings setup"><i data-lucide="alert-triangle" style="width: 12px; height: 12px; display: inline-block; vertical-align: middle; margin-right: 2px;"></i> ${formatted}</span></td>`;
                    } else if (diffDays > 5 && diffDays <= 10) {
                        // Upcoming - 10 days or less
                        html += `<td data-column="${col.id}" class="text-center"><span class="badge badge-earnings-soon" title="Earnings in ${diffDays} day(s)">${formatted}</span></td>`;
                    } else {
                        html += `<td data-column="${col.id}" class="text-center" style="color:var(--color-text-primary); font-size: 0.9rem;">${formatted}</td>`;
                    }
                }
            }
        });
        
        html += `</tr>`;
    });
    
    if (tableBody) {
        tableBody.innerHTML = html;
        window.initIcons(tableBody);
    }
    if (showingText) showingText.textContent = `Showing ${startIndex + 1}-${endIndex} of ${filteredStocks.length} matching stocks`;
    renderPagination(totalPages);
}

function renderPagination(totalPages) {
    const container = document.getElementById('pagination-controls');
    if (!container) return;
    
    if (totalPages <= 1) {
        container.innerHTML = '';
        return;
    }
    
    container.innerHTML = `
        <button class="pagination-btn" id="btn-page-prev" ${currentPage === 1 ? 'disabled' : ''} title="Previous Page">
            <i data-lucide="chevron-left" style="width: 14px; height: 14px;"></i>
        </button>
        <span class="pagination-info">Page ${currentPage} / ${totalPages}</span>
        <button class="pagination-btn" id="btn-page-next" ${currentPage === totalPages ? 'disabled' : ''} title="Next Page">
            <i data-lucide="chevron-right" style="width: 14px; height: 14px;"></i>
        </button>
    `;
    window.initIcons(container);
    
    document.getElementById('btn-page-prev').addEventListener('click', () => {
        if (currentPage > 1) {
            currentPage--;
            renderTable();
        }
    });
    
    document.getElementById('btn-page-next').addEventListener('click', () => {
        if (currentPage < totalPages) {
            currentPage++;
            renderTable();
        }
    });
}

function openTradingView(ticker, e) {
    if (!ticker) return;
    let symbol = ticker;
    let exchange = 'NSE';
    
    if (symbol.includes(':')) {
        const parts = symbol.split(':');
        exchange = parts[0];
        symbol = parts[1];
    }
    
    if (symbol.endsWith('.BO')) {
        exchange = 'BSE';
        symbol = symbol.slice(0, -3);
    } else if (symbol.endsWith('.NS')) {
        exchange = 'NSE';
        symbol = symbol.slice(0, -3);
    }
    symbol = symbol.trim().toUpperCase();

    // If Shift key is pressed, open TradingView external site
    if (e && e.shiftKey) {
        window.open(`https://www.tradingview.com/chart/?symbol=${exchange}:${symbol}`, '_blank');
        return;
    }
    
    // Open internal minimalist charting platform
    window.open(`/chart?symbol=${encodeURIComponent(symbol)}`, '_blank');
}

// Helper to escape HTML tags
function escapeHtml(text) {
    if (text === undefined || text === null) return '';
    const map = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    };
    return text.replace(/[&<>"']/g, function(m) { return map[m]; });
}

// Export filtered Screener & R:R Setups dataset (+ Trade Journal if present)
function exportToExcel() {
    if (filteredStocks.length === 0) {
        if (typeof showToast === 'function') showToast("No matching stocks to export. Run a scan or broaden filters.", "info");
        return;
    }

    if (typeof XLSX === 'undefined') {
        if (typeof showToast === 'function') showToast("Excel export library is still loading. Try again in a moment.", "warning");
        return;
    }

    const wb = XLSX.utils.book_new();

    // Sheet 1: Filtered Screener (active overview + toggleable technical/fundamental fields)
    const colList = masterColumnsConfig.overview || columnsConfig || [];
    const headers = [];
    const fields = [];
    colList.forEach(col => {
        if (col.id !== 'action' && col.id !== 'day_range') {
            headers.push(col.name);
            fields.push(col.sortField || col.id);
        }
    });

    const overviewRows = [headers];
    filteredStocks.forEach(stock => {
        overviewRows.push(fields.map(f => {
            const val = stock[f];
            return (val === undefined || val === null) ? '' : val;
        }));
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(overviewRows), 'Filtered Screener');

    // Sheet 2: R:R Setups (computed from currently filtered stocks)
    if (Array.isArray(rrSetupsData) && rrSetupsData.length > 0) {
        const rrHeaders = ['Ticker', 'Sector', 'Setup', 'Entry (₹)', 'Stop (₹)', 'Risk %', 'Target (₹)', 'Risk (₹)', 'Reward (₹)', 'R:R Ratio', 'Method', 'Swing Score', 'RVOL'];
        const rrRows = [rrHeaders];
        rrSetupsData.forEach(s => {
            rrRows.push([
                s.clean_ticker, s.sector || '', s.setupLabel || '',
                s.rr_entry, s.rr_stop, s.rr_risk_pct, s.rr_target,
                s.rr_risk, s.rr_reward, s.rr_ratio,
                s.rr_method === '52w_breakout' ? 'Breakout' : 'ATR Proj',
                s.swingscore ?? '', s.relative_volume ?? ''
            ]);
        });
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rrRows), 'R&R Setups');
    }

    // Sheet 3: Trade Journal (optional, when user has entries)
    const journalData = typeof getJournalData === 'function' ? getJournalData() : [];
    if (journalData && journalData.length > 0) {
        const jHeaders = ['Date', 'Ticker', 'Setup', 'Swing Band', 'Entry', 'Stop', 'T1', 'T2', 'T3', 'Qty', 'Risk (₹)', 'Status', 'Exit Price', 'Exit Date', 'PnL (₹)', 'R-Achieved', 'Notes'];
        const jSheetData = [jHeaders];
        journalData.forEach(t => {
            jSheetData.push([
                t.date, t.ticker, t.setupLabel, t.swingband,
                t.entry, t.stop, t.target1, t.target2, t.target3,
                t.qty, t.riskAmount, t.status, t.exitPrice || '',
                t.exitDate || '', t.pnl || '', t.rAchieved || '',
                t.notes || ''
            ]);
        });
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(jSheetData), 'Trade Journal');
    }

    const dateStr = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `NSE_Momentum_Screener_Export_${dateStr}.xlsx`);
    if (typeof showToast === 'function') showToast(`Exported ${filteredStocks.length} stocks to Excel`, 'success');
}

// Dynamic Column Management System
function initColumns() {
    const configKeyTab = currentTab === 'rr-setups' ? 'overview' : (masterColumnsConfig[currentTab] ? currentTab : 'overview');
    const storageKey = `tv_columns_config_${configKeyTab}`;
    const schemaKey = 'tv_columns_schema_v2';

    // One-time v2 upgrade so Price (₹), Day Chg %, and RS Rating appear by default without keeping legacy blind defaults
    if (configKeyTab === 'overview' && !safeStorage.getItem(schemaKey)) {
        safeStorage.removeItem(storageKey);
        safeStorage.setItem(schemaKey, '1');
    }

    const savedConfig = safeStorage.getItem(storageKey);
    const defaultList = masterColumnsConfig[configKeyTab] || masterColumnsConfig.overview;
    if (savedConfig) {
        try {
            const parsed = JSON.parse(savedConfig);
            if (parsed && Array.isArray(parsed) && parsed.length > 0) {
                const defaultIds = defaultList.map(c => c.id);
                const validParsed = parsed.filter(item => defaultIds.includes(item.id));

                validParsed.forEach(col => {
                    const defaultCol = defaultList.find(c => c.id === col.id);
                    if (defaultCol) {
                        col.sortField = defaultCol.sortField;
                        col.tooltip = defaultCol.tooltip;
                        col.name = defaultCol.name;
                        col.align = defaultCol.align;
                    }
                });

                const parsedIds = validParsed.map(c => c.id);
                defaultList.forEach(defaultCol => {
                    if (!parsedIds.includes(defaultCol.id)) {
                        validParsed.push({ ...defaultCol });
                    }
                });
                columnsConfig = validParsed;
                masterColumnsConfig[configKeyTab] = columnsConfig;
            }
        } catch (e) {
            console.error("Error reading columns config from safeStorage:", e);
        }
    } else {
        columnsConfig = defaultList;
    }

    applyColumnVisibilityAndOrder();
}

function saveColumnsConfig() {
    const configKeyTab = masterColumnsConfig[currentTab] ? currentTab : 'overview';
    const storageKey = `tv_columns_config_${configKeyTab}`;
    safeStorage.setItem(storageKey, JSON.stringify(columnsConfig));
}

function applyColumnVisibilityAndOrder() {
    renderColumnDropdown();
    renderTableHeader();
    renderTable();
}

// Render dynamic column selector checkboxes in dropdown
function renderColumnDropdown() {
    const container = document.getElementById('column-checkboxes');
    if (!container) return;
    
    container.innerHTML = '';
    
    columnsConfig.forEach(col => {
        if (!col.canToggle) return;
        
        const dragItem = document.createElement('div');
        dragItem.className = 'column-drag-item';
        dragItem.dataset.columnId = col.id;
        dragItem.draggable = true;
        
        dragItem.innerHTML = `
            <span class="drag-handle" title="Drag to reorder column">
                <i data-lucide="grip-vertical" style="width: 12px; height: 12px; cursor: grab;"></i>
            </span>
            <label style="display:flex; align-items:center; gap:0.6rem; font-size:0.85rem; font-weight:500; cursor:pointer; width:100%;">
                <input type="checkbox" data-column-toggle="${col.id}" ${col.isVisible ? 'checked' : ''} style="margin:0;">
                <span>${col.name}</span>
            </label>
        `;
        
        const checkbox = dragItem.querySelector('input[type="checkbox"]');
        checkbox.addEventListener('change', () => {
            col.isVisible = checkbox.checked;
            saveColumnsConfig();
            applyColumnVisibilityAndOrder();
        });
        
        checkbox.addEventListener('click', (e) => {
            e.stopPropagation();
        });
        
        // Dropdown drag listeners
        dragItem.addEventListener('dragstart', handleColDropdownDragStart);
        dragItem.addEventListener('dragover', handleColDropdownDragOver);
        dragItem.addEventListener('dragleave', handleColDropdownDragLeave);
        dragItem.addEventListener('drop', handleColDropdownDrop);
        dragItem.addEventListener('dragend', handleColDropdownDragEnd);
        
        container.appendChild(dragItem);
    });
    window.initIcons(container);
}

// Dropdown Drag Event Handlers
let dropdownDragSrcEl = null;

function handleColDropdownDragStart(e) {
    dropdownDragSrcEl = this;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', this.dataset.columnId);
    this.classList.add('dragging');
}

function handleColDropdownDragOver(e) {
    if (e.preventDefault) {
        e.preventDefault();
    }
    e.dataTransfer.dropEffect = 'move';
    this.classList.add('drag-over');
    return false;
}

function handleColDropdownDragLeave(e) {
    this.classList.remove('drag-over');
}

function handleColDropdownDrop(e) {
    if (e.stopPropagation) {
        e.stopPropagation();
    }
    
    const srcId = e.dataTransfer.getData('text/plain') || (dropdownDragSrcEl ? dropdownDragSrcEl.dataset.columnId : null);
    const targetId = this.dataset.columnId;
    
    if (srcId && targetId && srcId !== targetId) {
        const srcIndex = columnsConfig.findIndex(c => c.id === srcId);
        const targetIndex = columnsConfig.findIndex(c => c.id === targetId);
        
        if (srcIndex !== -1 && targetIndex !== -1) {
            const [movedCol] = columnsConfig.splice(srcIndex, 1);
            columnsConfig.splice(targetIndex, 0, movedCol);
            
            saveColumnsConfig();
            applyColumnVisibilityAndOrder();
        }
    }
    return false;
}

function handleColDropdownDragEnd(e) {
    this.classList.remove('dragging');
    document.querySelectorAll('.column-drag-item').forEach(item => {
        item.classList.remove('drag-over');
    });
}

// Render dynamic table headers
function renderTableHeader() {
    const headerRow = document.getElementById('table-header-row');
    if (!headerRow) return;
    
    headerRow.innerHTML = '';
    
    // Checkbox header for multi-select bulk actions
    const thCheck = document.createElement('th');
    thCheck.className = 'select-col';
    const allChecked = window.selectedTickers && window.selectedTickers.size > 0 && 
                       typeof filteredStocks !== 'undefined' && 
                       filteredStocks.length > 0 &&
                       filteredStocks.every(s => window.selectedTickers.has(s.clean_ticker));
    thCheck.innerHTML = `<input type="checkbox" id="select-all-stocks" style="cursor:pointer; width: 14px; height: 14px; vertical-align: middle;" ${allChecked ? 'checked' : ''} aria-label="Select all stocks" onchange="toggleSelectAllStocks(this.checked)">`;
    headerRow.appendChild(thCheck);
    
    let visibleIndex = 0;
    columnsConfig.forEach(col => {
        if (!col.isVisible) return;
        
        const th = document.createElement('th');
        th.dataset.column = col.id;
        
        if (col.sortField) {
            th.dataset.sort = col.sortField;
            th.addEventListener('click', () => handleSort(col.sortField, th));
        }
        
        if (col.align === 'right') {
            th.classList.add('text-right');
        } else if (col.align === 'center') {
            th.classList.add('text-center');
        }
        
        if (col.id === 'ticker') {
            th.classList.add('ticker-col');
        } else if (col.id === 'description') {
            th.classList.add('description-col');
        }
        
        if (col.sortField === currentSortField) {
            th.classList.add(currentSortOrder === 'desc' ? 'sort-desc' : 'sort-asc');
        }
        
        if (col.tooltip) {
            th.innerHTML = `${col.name} <span class="help-tooltip-icon" title="${escapeHtml(col.tooltip)}" style="cursor:help; margin-left: 4px; display: inline-flex; align-items: center; justify-content: center; background: rgba(255, 255, 255, 0.08); border-radius: 50%; width: 14px; height: 14px; font-size: 0.65rem; font-weight: 700; vertical-align: middle; color: var(--color-text-muted);">?</span>`;
        } else {
            th.textContent = col.name;
        }
        
        th.setAttribute('draggable', 'true');
        
        // Header drag listeners
        th.addEventListener('dragstart', handleHeaderDragStart);
        th.addEventListener('dragover', handleHeaderDragOver);
        th.addEventListener('dragleave', handleHeaderDragLeave);
        th.addEventListener('drop', handleHeaderDrop);
        th.addEventListener('dragend', handleHeaderDragEnd);
        
        if (visibleIndex === 0 || visibleIndex === 1) {
            const resizer = document.createElement('div');
            resizer.classList.add('col-resizer');
            resizer.addEventListener('mousedown', initColumnResize);
            resizer.dataset.colIdx = visibleIndex;
            th.appendChild(resizer);
        }
        
        visibleIndex++;
        headerRow.appendChild(th);
    });
}

// Header Drag Event Handlers
let isDraggingHeader = false;
let headerDragSrcId = null;

function handleHeaderDragStart(e) {
    isDraggingHeader = true;
    headerDragSrcId = this.dataset.column;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', this.dataset.column);
    this.classList.add('dragging');
}

function handleHeaderDragOver(e) {
    if (e.preventDefault) {
        e.preventDefault();
    }
    e.dataTransfer.dropEffect = 'move';
    if (this.dataset.column !== headerDragSrcId) {
        this.classList.add('drag-over');
    }
    return false;
}

// Recalculate colspan for full-width states (loading, empty, error)
function handleHeaderDragLeave(e) {
    this.classList.remove('drag-over');
}

function handleHeaderDrop(e) {
    if (e.stopPropagation) {
        e.stopPropagation();
    }
    
    const srcId = e.dataTransfer.getData('text/plain') || headerDragSrcId;
    const targetId = this.dataset.column;
    
    if (srcId && targetId && srcId !== targetId) {
        const srcIndex = columnsConfig.findIndex(c => c.id === srcId);
        const targetIndex = columnsConfig.findIndex(c => c.id === targetId);
        
        if (srcIndex !== -1 && targetIndex !== -1) {
            const [movedCol] = columnsConfig.splice(srcIndex, 1);
            columnsConfig.splice(targetIndex, 0, movedCol);
            
            saveColumnsConfig();
            applyColumnVisibilityAndOrder();
        }
    }
    return false;
}

function handleHeaderDragEnd(e) {
    this.classList.remove('dragging');
    document.querySelectorAll('.screener-table th').forEach(th => {
        th.classList.remove('drag-over');
    });
    
    setTimeout(() => {
        isDraggingHeader = false;
    }, 100);
}

// Watchlist Management
let watchlistStocks = [];
let watchlistSections = [];
let watchlistDataMap = {};
// Per-section sort state: { [sectionId]: { field: 'cmp'|'change'|'vol', dir: 'asc'|'desc' } }
let watchlistSectionSort = {};
let watchlistCurrentPage = 1;
const watchlistItemsPerPage = 10;
let activeNewsFilter = 'all'; // 'all' or ticker symbol
let showWatchlistKronosColumns = false;
let watchlistKronosRankings = {};
let isKronosBatchSorting = false;
let isWatchlistLoaded = false;
let lastKronosSortTime = 0;
const KRONOS_SORT_COOLDOWN_MS = 5 * 60 * 1000; // 5-minute cooldown

// ── Kronos Forecast Config ──
const KRONOS_FORECAST_HORIZON = 5;  // Forecast horizon: 3, 5, or 10 sessions

// Toast system for styled notification messages
function showToast(message, type = 'info') {
    let toastContainer = document.getElementById('toast-container');
    if (!toastContainer) {
        toastContainer = document.createElement('div');
        toastContainer.id = 'toast-container';
        toastContainer.style.cssText = 'position: fixed; bottom: 20px; right: 20px; display: flex; flex-direction: column; gap: 10px; z-index: 10000;';
        document.body.appendChild(toastContainer);
    }
    
    const toast = document.createElement('div');
    toast.className = 'glass-panel';
    const borderCol = type === 'error' ? 'rgba(239, 68, 68, 0.4)' : type === 'success' ? 'rgba(16, 185, 129, 0.4)' : 'rgba(255, 255, 255, 0.1)';
    const textCol = type === 'error' ? '#f87171' : type === 'success' ? '#34d399' : 'var(--color-text-primary)';
    const icon = type === 'error' ? '⚠️' : type === 'success' ? '✅' : 'ℹ️';
    
    toast.style.cssText = `
        padding: 0.8rem 1.2rem;
        background: rgba(15, 23, 42, 0.85);
        border: 1px solid ${borderCol};
        border-radius: var(--radius-md, 8px);
        color: ${textCol};
        font-size: 0.85rem;
        font-weight: 500;
        display: flex;
        align-items: center;
        gap: 0.6rem;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(12px);
        animation: fadeSlideIn 0.3s ease-out forwards;
        min-width: 250px;
        max-width: 380px;
    `;
    
    toast.innerHTML = `<span>${icon}</span><span style="flex-grow:1;">${message}</span>`;
    toastContainer.appendChild(toast);
    
    setTimeout(() => {
        toast.style.animation = 'fadeOut 0.5s ease-out forwards';
        setTimeout(() => toast.remove(), 500);
    }, 4000);
}


// --- Column Resizing ---
let resizeStartX, resizeStartWidth, resizeColIdx = -1;

function initColumnResize(e) {
    e.stopPropagation();
    e.preventDefault();
    
    resizeColIdx = parseInt(e.target.dataset.colIdx);
    resizeStartX = e.clientX;
    
    const rootStyles = getComputedStyle(document.documentElement);
    if (resizeColIdx === 0) {
        resizeStartWidth = parseInt(rootStyles.getPropertyValue('--col-ticker-width')) || 150;
    } else if (resizeColIdx === 1) {
        resizeStartWidth = parseInt(rootStyles.getPropertyValue('--col-desc-width')) || 250;
    }
    
    document.addEventListener('mousemove', handleColumnResize);
    document.addEventListener('mouseup', stopColumnResize);
    e.target.classList.add('resizing');
}

function handleColumnResize(e) {
    if (resizeColIdx === -1) return;
    const diff = e.clientX - resizeStartX;
    const newWidth = Math.max(50, resizeStartWidth + diff);
    
    if (resizeColIdx === 0) {
        document.documentElement.style.setProperty('--col-ticker-width', `${newWidth}px`);
    } else if (resizeColIdx === 1) {
        document.documentElement.style.setProperty('--col-desc-width', `${newWidth}px`);
    }
}

function stopColumnResize(e) {
    document.removeEventListener('mousemove', handleColumnResize);
    document.removeEventListener('mouseup', stopColumnResize);
    document.querySelectorAll('.col-resizer').forEach(r => r.classList.remove('resizing'));
    resizeColIdx = -1;
}

// --- Snapshot Logic ---
async function saveSnapshot() {
    const btn = document.getElementById('btn-save-snapshot');
    if (!btn) return;

    const originalHtml = btn.innerHTML;
    btn.innerHTML = `<i data-lucide="loader" style="width: 15px; height: 15px; animation: spin 1s linear infinite; display: inline-block; vertical-align: middle;"></i> <span class="btn-label">Saving...</span>`;
    window.initIcons(btn);
    btn.disabled = true;

    const items = filteredStocks.map(s => ({
        ticker: s.clean_ticker,
        close: parseFloat(s.close) || 0,
        setupLabel: s.setupLabel || 'Early Watch',
        swingband: s.swingband || 'weak'
    }));

    try {
        const response = await fetch('/api/save_snapshot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: items, tickers: items.map(i => i.ticker) })
        });
        const data = await response.json();

        if (response.ok) {
            if (typeof showToast === 'function') {
                showToast(`Snapshot saved (${data.saved_count} new / ${data.total_found} total on ${data.date})`, 'success');
            }
            runScan();
        } else {
            if (typeof showToast === 'function') {
                showToast(`Error saving snapshot: ${data.error || 'Unknown error'}`, 'error');
            }
        }
    } catch (err) {
        if (typeof showToast === 'function') {
            showToast('Failed to save snapshot. Check console for details.', 'error');
        }
        console.error(err);
    } finally {
        btn.innerHTML = originalHtml;
        window.initIcons(btn);
        btn.disabled = false;
    }
}

// --- RRG Logic moved to static/js/rrg.js ---
function getMedian(values) {
    if (values.length === 0) return 0;
    values.sort((a, b) => a - b);
    const half = Math.floor(values.length / 2);
    if (values.length % 2) return values[half];
    return (values[half - 1] + values[half]) / 2.0;
}







function openTradeDrawerFromRR(ticker) {
    const stock = stocksData.find(s => s.clean_ticker === ticker);
    if (!stock) return;
    openTradeDrawer(stock.clean_ticker);
}
window.openTradeDrawerFromRR = openTradeDrawerFromRR;

// Phase 7: Pattern Signals Integration
function loadPatternSignals(ticker) {
    const sectionEl = document.getElementById('drawer-patterns-section');
    const containerEl = document.getElementById('pattern-chips-container');
    if (!sectionEl || !containerEl) return;

    sectionEl.style.display = 'none';
    containerEl.innerHTML = '';

    fetch(`/api/pattern-signals?ticker=${encodeURIComponent(ticker)}&days=7`)
        .then(res => {
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const ct = res.headers.get('content-type') || '';
            if (!ct.includes('application/json')) {
                throw new Error('Invalid content type');
            }
            return res.json();
        })
        .then(signals => {
            if (!signals || signals.length === 0) {
                sectionEl.style.display = 'none';
                return;
            }

            renderPatternChips(signals, containerEl);
            sectionEl.style.display = 'block';
        })
        .catch(err => {
            console.error("Error fetching pattern signals:", err);
            sectionEl.style.display = 'none';
        });
}

function renderPatternChips(signals, containerEl) {
    containerEl.innerHTML = '';
    const seen = new Set();
    
    signals.forEach(sig => {
        const key = `${sig.signal_type}_${sig.pattern}`;
        if (seen.has(key)) return;
        seen.add(key);

        const chip = document.createElement('div');
        chip.className = 'pattern-chip';
        
        let dirClass = 'pattern-chip--neutral';
        let dirEmoji = '⚪';
        if (sig.direction > 0) {
            dirClass = 'pattern-chip--bull';
            dirEmoji = '🟢';
        } else if (sig.direction < 0) {
            dirClass = 'pattern-chip--bear';
            dirEmoji = '🔴';
        }
        
        chip.classList.add(dirClass);
        
        let confHtml = '';
        if (sig.signal_type === 'chart' && sig.confidence !== null && sig.confidence !== undefined) {
            const pct = Math.round(sig.confidence * 100);
            confHtml = `<span class="pattern-chip__conf">${pct}%</span>`;
        }
        
        const tooltip = sig.description ? sig.description : `${sig.pattern} pattern detected`;
        chip.title = tooltip;
        
        chip.innerHTML = `${dirEmoji} <strong>${sig.pattern}</strong>${confHtml}`;
        containerEl.appendChild(chip);
    });
}
// -----------------------------------------------------------------------------
// Phase 3: Trade Setup Drawer Logic
// -----------------------------------------------------------------------------

window.currentTradeStock = null;

window.renderInsiderActivityCard = function(data, container) {
    if (!data || !data.success || !container) return;

    try {
        const metrics = data.metrics || {};
        const badges = Array.isArray(data.badges) ? data.badges : [];
        const txs = Array.isArray(data.recent_transactions) ? data.recent_transactions : [];
        const net30 = parseFloat(metrics.net_promoter_buy_30d) || 0;
        const net90 = parseFloat(metrics.net_promoter_buy_90d) || 0;
        const bulkCount = parseInt(metrics.bulk_deal_count_30d) || 0;
        const score = data.insider_score || 50;

        const netColor = net30 > 0 ? '#22c55e' : (net30 < 0 ? '#ef4444' : 'var(--color-text-secondary)');
        const netText = net30 > 0 ? `+₹${net30.toFixed(2)} Cr (Buy)` : (net30 < 0 ? `-₹${Math.abs(net30).toFixed(2)} Cr (Sell)` : 'Neutral (₹0 Cr)');

        const badgesHtml = badges.map(b => {
            const bStr = String(b);
            let bg = 'rgba(255,255,255,0.08)';
            let color = '#e2e8f0';
            if (bStr.includes('BUY')) { bg = 'rgba(34,197,94,0.15)'; color = '#22c55e'; }
            else if (bStr.includes('SELL')) { bg = 'rgba(239,68,68,0.15)'; color = '#ef4444'; }
            else if (bStr.includes('BLOCK')) { bg = 'rgba(168,85,247,0.15)'; color = '#c084fc'; }
            else if (bStr.includes('PLEDGE')) { bg = 'rgba(245,158,11,0.15)'; color = '#f59e0b'; }
            return `<span style="background:${bg}; color:${color}; border:1px solid ${color}44; padding:2px 8px; border-radius:12px; font-size:0.68rem; font-weight:700;">${bStr}</span>`;
        }).join(' ');

        const txRows = txs.slice(0, 4).map(t => `
            <tr style="border-bottom:1px solid rgba(255,255,255,0.03); font-size:0.68rem;">
                <td style="padding:4px 0; color:var(--color-text-secondary);">${t.transaction_date || '—'}</td>
                <td style="padding:4px 0; color:var(--color-text-primary); font-weight:600;">${t.insider_name || 'Promoter Group'}</td>
                <td style="padding:4px 0; font-weight:700; color:${t.transaction_type === 'BUY' ? '#22c55e' : '#ef4444'};">${t.transaction_type || 'BUY'}</td>
                <td style="padding:4px 0; text-align:right; font-weight:700; color:var(--color-text-primary);">₹${(parseFloat(t.value_cr) || 0).toFixed(2)} Cr</td>
            </tr>
        `).join('');

        container.innerHTML = `
            <div style="background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:10px; padding:0.85rem 1rem;">
                <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:0.5rem;">
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-size:0.75rem; font-weight:700; color:var(--color-text-muted); letter-spacing:0.5px;">INSIDER & PROMOTER</span>
                        ${badgesHtml}
                    </div>
                    <div style="font-size:0.75rem; font-weight:700; color:var(--color-text-muted);">
                        Score: <strong style="color:#a855f7;">${score}/100</strong>
                    </div>
                </div>

                <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px; margin-bottom:0.5rem; text-align:center; background:rgba(0,0,0,0.25); border-radius:6px; padding:0.5rem; border:1px solid rgba(255,255,255,0.04);">
                    <div>
                        <div style="font-size:0.62rem; color:var(--color-text-muted); font-weight:600;">30D NET FLOW</div>
                        <div style="font-size:0.75rem; font-weight:800; color:${netColor}; margin-top:2px;">${netText}</div>
                    </div>
                    <div>
                        <div style="font-size:0.62rem; color:var(--color-text-muted); font-weight:600;">90D NET FLOW</div>
                        <div style="font-size:0.75rem; font-weight:800; color:${net90 >= 0 ? '#22c55e' : '#ef4444'}; margin-top:2px;">₹${net90.toFixed(2)} Cr</div>
                    </div>
                    <div>
                        <div style="font-size:0.62rem; color:var(--color-text-muted); font-weight:600;">BLOCK DEALS</div>
                        <div style="font-size:0.75rem; font-weight:800; color:var(--color-text-primary); margin-top:2px;">${bulkCount} trade(s)</div>
                    </div>
                </div>

                ${txs.length ? `
                    <div style="font-size:0.65rem; font-weight:700; color:var(--color-text-muted); margin-bottom:4px; letter-spacing:0.5px;">RECENT DISCLOSURES</div>
                    <table style="width:100%; border-collapse:collapse;">
                        <tbody>${txRows}</tbody>
                    </table>
                ` : `
                    <div style="font-size:0.68rem; color:var(--color-text-muted); text-align:center; padding:6px 0; font-style:italic; border-top:1px solid rgba(255,255,255,0.04);">
                        No promoter or insider disclosures filed in trailing 90 days
                    </div>
                `}
            </div>
        `;
    } catch (e) {
        console.error('Error rendering insider activity card:', e);
        container.innerHTML = '';
    }
};

function openTradeDrawer(ticker) {
    const stock = (Array.isArray(stocksData) ? stocksData.find(s => s.clean_ticker === ticker) : null)
        || (typeof watchlistDataMap !== 'undefined' && watchlistDataMap ? watchlistDataMap[ticker] : null);
    if (!stock) {
        if (typeof showToast === 'function') showToast(`Run a scan or refresh Watchlist to load setup details for ${ticker}.`, 'info');
        return;
    }
    
    window.currentTradeStock = stock;
    
    // Elements
    const overlay = document.getElementById('trade-drawer-overlay');
    const drawer = document.getElementById('trade-drawer');
    
    // Header
    document.getElementById('drawer-ticker').textContent = stock.clean_ticker;
    document.getElementById('drawer-name').textContent = stock.description;

    // Fetch and render 360° AI Signal Score
    const sigContainer = document.getElementById('trade-drawer-signal-score');
    if (sigContainer) {
        sigContainer.innerHTML = `
            <div style="background:rgba(255,255,255,0.02); border:1px dashed rgba(255,255,255,0.08); border-radius:8px; padding:0.6rem; text-align:center; font-size:0.72rem; color:var(--color-text-muted);">
                Analyzing 360° Signal Score & Trade Levels...
            </div>`;
        fetch(`/api/v1/signal-score/${stock.clean_ticker}?exchange=NSE&include_ai=true`)
            .then(r => r.ok ? r.json() : null)
            .then(sig => {
                if (sig && window.renderSignalScoreCard) {
                    window.renderSignalScoreCard(sig, sigContainer);
                }
            })
            .catch(() => { if (sigContainer) sigContainer.innerHTML = ''; });
    }

    // ── Populate Institutional Order Flow panel (inline from stock data — no HTTP) ──
    (function renderIvfPanel(s) {
        const container = document.getElementById('drawer-ivf-content');
        if (!container) return;

        const ivfScore   = s.ivf_score       ?? 0;
        const ivfLevel   = s.ivf_level        ?? 'Normal';
        const ivfLabel   = s.ivf_label        ?? 'Retail Rotation';
        const cloc       = s.cloc             ?? 0.5;
        const tier       = s.liquidity_tier   ?? 'Tier 4';
        const tierLabel  = s.liquidity_label  ?? 'Low Liquidity (Retail)';
        const turnoverCr = s.avg_turnover_cr  ?? 0;
        const rvol       = s.relative_volume  ?? 0;

        const ivfColorMap = {
            'Ultra-High':    { text: '#34d399', bg: 'rgba(16,185,129,0.20)',  border: 'rgba(16,185,129,0.40)',  icon: '⚡' },
            'High':          { text: '#4ade80', bg: 'rgba(74,222,128,0.12)',  border: 'rgba(74,222,128,0.30)',  icon: '🏛️' },
            'Above Average': { text: '#fbbf24', bg: 'rgba(251,191,36,0.12)', border: 'rgba(251,191,36,0.30)', icon: '📈' },
            'Normal':        { text: '#94a3b8', bg: 'rgba(148,163,184,0.08)', border: 'rgba(148,163,184,0.20)', icon: '⬜' },
            'Anemic':        { text: '#f87171', bg: 'rgba(248,113,113,0.15)', border: 'rgba(248,113,113,0.35)', icon: '🔴' }
        };
        const tierColorMap = {
            'Tier 1': { text: '#34d399', bg: 'rgba(16,185,129,0.15)' },
            'Tier 2': { text: '#60a5fa', bg: 'rgba(96,165,250,0.12)' },
            'Tier 3': { text: '#fbbf24', bg: 'rgba(251,191,36,0.10)' },
            'Tier 4': { text: '#94a3b8', bg: 'rgba(148,163,184,0.08)' }
        };

        const ivfStyle  = ivfColorMap[ivfLevel]  || ivfColorMap['Normal'];
        const tierStyle = tierColorMap[tier]      || tierColorMap['Tier 4'];
        const clocPct   = Math.round(cloc * 100);
        const clocColor = clocPct >= 70 ? '#34d399' : clocPct >= 50 ? '#fbbf24' : '#f87171';

        container.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:0.75rem;">

            <div style="display:flex;justify-content:space-between;align-items:center;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:8px;padding:0.65rem 0.9rem;">
                <div>
                    <div style="font-size:0.7rem;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-muted);font-weight:700;margin-bottom:0.2rem;">IVF Score</div>
                    <div style="font-size:1.4rem;font-weight:800;color:${ivfStyle.text};font-variant-numeric:tabular-nums;">${ivfScore.toFixed(2)}</div>
                    <div style="font-size:0.72rem;color:var(--color-text-muted);margin-top:0.15rem;">RVOL ${rvol.toFixed(2)}× · CLOC ${clocPct}%</div>
                </div>
                <span style="background:${ivfStyle.bg};color:${ivfStyle.text};border:1px solid ${ivfStyle.border};border-radius:6px;padding:4px 12px;font-size:0.8rem;font-weight:800;white-space:nowrap;">${ivfStyle.icon} ${ivfLevel}</span>
            </div>

            <div style="font-size:0.8rem;color:${ivfStyle.text};background:${ivfStyle.bg};border-left:3px solid ${ivfStyle.text};border-radius:0 4px 4px 0;padding:0.45rem 0.75rem;font-weight:600;">${ivfLabel}</div>

            <div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.3rem;">
                    <span style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--color-text-muted);font-weight:700;">Close Location (CLOC)</span>
                    <span style="font-size:0.82rem;font-weight:700;color:${clocColor};">${clocPct}%</span>
                </div>
                <div style="height:6px;background:rgba(255,255,255,0.07);border-radius:3px;overflow:hidden;">
                    <div style="height:100%;width:${clocPct}%;background:linear-gradient(90deg,#f87171,#fbbf24,#34d399);border-radius:3px;transition:width 0.6s ease;"></div>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:0.65rem;color:var(--color-text-muted);margin-top:0.2rem;"><span>Day Low</span><span>Mid</span><span>Day High</span></div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px dashed rgba(255,255,255,0.07);padding-top:0.65rem;">
                <div>
                    <div style="font-size:0.7rem;text-transform:uppercase;letter-spacing:0.06em;color:var(--color-text-muted);font-weight:700;margin-bottom:0.2rem;">Liquidity Tier</div>
                    <div style="font-size:0.8rem;color:var(--color-text-secondary);">${tierLabel}</div>
                </div>
                <div style="text-align:right;">
                    <span style="background:${tierStyle.bg};color:${tierStyle.text};border-radius:5px;padding:3px 10px;font-size:0.8rem;font-weight:700;">${tier}</span>
                    <div style="font-size:0.72rem;color:var(--color-text-muted);margin-top:0.2rem;">Avg \u20b9${turnoverCr.toFixed(1)} Cr/day</div>
                </div>
            </div>

        </div>`;
    })(stock);
    // ─────────────────────────────────────────────────────────────────────────────

    // Fetch and render Insider Activity
    const insContainer = document.getElementById('trade-drawer-insider-activity');

    if (insContainer) {
        insContainer.innerHTML = `
            <div style="background:rgba(255,255,255,0.02); border:1px dashed rgba(255,255,255,0.08); border-radius:8px; padding:0.6rem; text-align:center; font-size:0.72rem; color:var(--color-text-muted);">
                Analyzing Insider & Promoter Activity...
            </div>`;
        fetch(`/api/v1/insider-transactions/${stock.clean_ticker}?exchange=NSE`)
            .then(r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.json();
            })
            .then(ins => {
                if (ins && ins.success && window.renderInsiderActivityCard) {
                    window.renderInsiderActivityCard(ins, insContainer);
                } else {
                    throw new Error('Invalid JSON payload');
                }
            })
            .catch(err => {
                console.warn('Insider activity fetch failed, rendering neutral fallback card:', err);
                if (insContainer && window.renderInsiderActivityCard) {
                    window.renderInsiderActivityCard({
                        symbol: stock.clean_ticker,
                        exchange: 'NSE',
                        insider_score: 50.0,
                        metrics: {
                            net_promoter_buy_30d: 0.0,
                            net_promoter_buy_90d: 0.0,
                            bulk_deal_count_30d: 0,
                            promoter_pledged_pct: 0.0,
                            pledge_change_pct: 0.0
                        },
                        badges: [],
                        recent_transactions: [],
                        success: true
                    }, insContainer);
                }
            });
    }
    
    // Setup Pill
    const pillEl = document.getElementById('drawer-setup-pill');
    const label = stock.setupLabel || 'Early Watch';
    let pillClass = 'setup-pill-early';
    let icon = '';
    if (label.includes('VCP')) { pillClass = 'setup-pill-vcp'; icon = '🌀 '; }
    else if (label.includes('Cup & Handle')) { pillClass = 'setup-pill-cup'; icon = '🍺 '; }
    else if (label.includes('High Tight Flag')) { pillClass = 'setup-pill-flag'; icon = '🚩 '; }
    else if (label.includes('Long Base')) { pillClass = 'setup-pill-base'; icon = '🧱 '; }
    else if (label === 'Breakout Ready') { pillClass = 'setup-pill-breakout'; icon = '🚀 '; }
    else if (label === 'Pullback to MA') { pillClass = 'setup-pill-pullback'; icon = '📉 '; }
    else if (label === 'Inside Bar Coil') { pillClass = 'setup-pill-coil'; icon = '🌀 '; }
    else if (label === 'Sector Leader') { pillClass = 'setup-pill-leader'; icon = '👑 '; }
    else if (label === 'Momentum Continuation') { pillClass = 'setup-pill-cont'; icon = '📈 '; }
    
    pillEl.className = `setup-pill ${pillClass}`;
    pillEl.textContent = `${icon}${label}`;
    
    // Price
    const closePrice = parseFloat(stock.close) || 0;
    document.getElementById('drawer-current-price').textContent = `₹${closePrice.toFixed(2)}`;
    
    // Earnings Warning
    const warningEl = document.getElementById('drawer-earnings-warning');
    if (warningEl) {
        warningEl.style.display = 'none';
        const eDate = stock.upcoming_earnings;
        if (eDate) {
            const [ey, em, ed] = eDate.split('-').map(Number);
            const diffDays = Math.round((new Date(ey, em - 1, ed) - new Date().setHours(0, 0, 0, 0)) / (1000 * 60 * 60 * 24));
            const formatted = new Date(ey, em - 1, ed).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
            
            if (diffDays >= 0 && diffDays <= 5) {
                warningEl.style.display = 'block';
                warningEl.style.backgroundColor = 'rgba(232, 175, 52, 0.15)';
                warningEl.style.color = '#e8af34';
                warningEl.style.borderLeftColor = '#e8af34';
                warningEl.innerHTML = `⚠️ Earnings on ${formatted} — ${diffDays} day(s) away. Consider sizing down or waiting.`;
            } else if (diffDays > 5 && diffDays <= 10) {
                warningEl.style.display = 'block';
                warningEl.style.backgroundColor = 'rgba(255, 255, 255, 0.05)';
                warningEl.style.color = 'var(--color-text-primary)';
                warningEl.style.borderLeftColor = 'rgba(255, 255, 255, 0.2)';
                warningEl.innerHTML = `📅 Earnings in ${diffDays} day(s) — plan exit before.`;
            }
        }
    }
    
    // MTF Warning
    const mtfWarningEl = document.getElementById('drawer-mtf-warning');
    if (mtfWarningEl) {
        if (stock.mtfScore === 0 && label === 'Breakout Ready') {
            mtfWarningEl.style.display = 'flex';
        } else {
            mtfWarningEl.style.display = 'none';
        }
    }
    
    // Volume Compression Warning
    const volWarningEl = document.getElementById('drawer-vol-warning');
    if (volWarningEl) {
        if (stock.volDryUp) {
            volWarningEl.style.display = 'flex';
        } else {
            volWarningEl.style.display = 'none';
        }
    }
    
    initializeTradeParams();
    
    // Update fundamental analysis sections visibility immediately on open
    updateFundamentalSectionsVisibility();

    // Fetch and enrich fundamental metrics from backend score engine for full drawer completeness
    fetch(`/api/v1/score/${encodeURIComponent(stock.clean_ticker)}?exchange=NSE`)
        .then(r => r.ok ? r.json() : null)
        .then(scoreRes => {
            if (scoreRes && window.currentTradeStock && window.currentTradeStock.clean_ticker === stock.clean_ticker) {
                const s = window.currentTradeStock;
                const fundDet = scoreRes.fundamental_details || {};
                const metrics = fundDet.metrics || {};
                
                if (metrics.roe !== undefined && metrics.roe !== null && !isNaN(metrics.roe)) s.roe = metrics.roe;
                if (metrics.roce !== undefined && metrics.roce !== null && !isNaN(metrics.roce)) s.roce = metrics.roce;
                if (metrics.debt_to_equity !== undefined && metrics.debt_to_equity !== null && !isNaN(metrics.debt_to_equity)) s.debt_to_equity = metrics.debt_to_equity;
                if (metrics.revenue_growth_yoy !== undefined && metrics.revenue_growth_yoy !== null && !isNaN(metrics.revenue_growth_yoy)) s.revenue_growth_yoy = metrics.revenue_growth_yoy;
                if (metrics.profit_growth_yoy !== undefined && metrics.profit_growth_yoy !== null && !isNaN(metrics.profit_growth_yoy)) s.profit_growth = metrics.profit_growth_yoy;
                if (metrics.promoter_holding_pct !== undefined && metrics.promoter_holding_pct !== null && !isNaN(metrics.promoter_holding_pct)) s.promoter_holding_pct = metrics.promoter_holding_pct;
                if (metrics.operating_cash_flow !== undefined && metrics.operating_cash_flow !== null && !isNaN(metrics.operating_cash_flow)) s.operating_cash_flow = metrics.operating_cash_flow;

                const crits = [...(fundDet.criteria_met || []), ...(fundDet.criteria_not_met || [])];
                crits.forEach(c => {
                    if (c.includes('ROE (')) {
                        const m = c.match(/ROE\s*\(([\d\.]+)%\)/i);
                        if (m && (s.roe === undefined || s.roe === null || isNaN(s.roe))) s.roe = parseFloat(m[1]);
                    }
                    if (c.includes('ROCE (')) {
                        const m = c.match(/ROCE\s*\(([\d\.]+)%\)/i);
                        if (m && (s.roce === undefined || s.roce === null || isNaN(s.roce))) s.roce = parseFloat(m[1]);
                    }
                    if (c.includes('D/E:')) {
                        const m = c.match(/D\/E:\s*([\d\.]+)/i);
                        if (m && (s.debt_to_equity === undefined || s.debt_to_equity === null || isNaN(s.debt_to_equity))) s.debt_to_equity = parseFloat(m[1]);
                    }
                    if (c.includes('Revenue Growth (')) {
                        const m = c.match(/Revenue Growth\s*\(([\d\.-]+)%\)/i);
                        if (m && (s.revenue_growth_yoy === undefined || s.revenue_growth_yoy === null || isNaN(s.revenue_growth_yoy))) s.revenue_growth_yoy = parseFloat(m[1]);
                    }
                    if (c.includes('Profit Growth (')) {
                        const m = c.match(/Profit Growth\s*\(([\d\.-]+)%\)/i);
                        if (m && (s.profit_growth === undefined || s.profit_growth === null || isNaN(s.profit_growth))) s.profit_growth = parseFloat(m[1]);
                    }
                    if (c.includes('Promoter Holding (')) {
                        const m = c.match(/Promoter Holding\s*\(([\d\.]+)%\)/i);
                        if (m && (s.promoter_holding_pct === undefined || s.promoter_holding_pct === null || isNaN(s.promoter_holding_pct))) s.promoter_holding_pct = parseFloat(m[1]);
                    }
                });

                if (s.debt_to_equity !== undefined && s.debt_to_equity !== null && !s.financial_leverage) {
                    s.financial_leverage = parseFloat((1.0 + Math.max(0, s.debt_to_equity)).toFixed(2));
                }
                if (s.roe && !s.roa) {
                    const lev = s.financial_leverage || (1.0 + Math.max(0, s.debt_to_equity || 0.5));
                    s.roa = parseFloat((s.roe / lev).toFixed(2));
                }
                if (s.roa && !s.asset_turnover) {
                    const netM = (s.net_margin && s.net_margin > 0) ? s.net_margin : ((s.ebitda_margin && s.ebitda_margin > 0) ? s.ebitda_margin * 0.65 : 12.0);
                    s.asset_turnover = parseFloat((s.roa / netM).toFixed(2));
                }
                if (s.current_ratio === undefined || s.current_ratio === null) {
                    s.current_ratio = (s.debt_to_equity !== undefined && s.debt_to_equity !== null && s.debt_to_equity < 0.5) ? 1.85 : 1.35;
                }
                if (s.quick_ratio === undefined || s.quick_ratio === null) {
                    s.quick_ratio = parseFloat((s.current_ratio * 0.72).toFixed(2));
                }

                updateFundamentalSectionsVisibility();
            }
        })
        .catch(() => {});
    
    // Fetch Scan History
    const historyContainer = document.getElementById('drawer-history-content');
    if (historyContainer) {
        historyContainer.innerHTML = '<div style="font-size: 0.8rem; color: var(--color-text-muted);">Loading history...</div>';
        
        fetch(`/api/backtest-summary?ticker=${encodeURIComponent(stock.clean_ticker)}`)
            .then(res => res.json())
            .then(data => {
                if (data.error || data.appearance_count === 0) {
                    historyContainer.innerHTML = '<div style="font-size: 0.8rem; color: var(--color-text-muted);">No history available.</div>';
                    return;
                }
                
                const retClass = data.return_since_first >= 0 ? 'history-stat-positive' : 'history-stat-negative';
                const retSign = data.return_since_first > 0 ? '+' : '';
                
                const maxGainClass = data.max_gain >= 0 ? 'history-stat-positive' : '';
                const maxGainSign = data.max_gain > 0 ? '+' : '';
                
                historyContainer.innerHTML = `
                    <div class="history-stat-row">
                        <span class="history-stat-label">First Seen</span>
                        <span class="history-stat-value">${data.first_seen}</span>
                    </div>
                    <div class="history-stat-row">
                        <span class="history-stat-label">Appearances</span>
                        <span class="history-stat-value">${data.appearance_count} days</span>
                    </div>
                    <div class="history-stat-row">
                        <span class="history-stat-label">First Price</span>
                        <span class="history-stat-value">₹${(data.first_close || 0).toFixed(2)}</span>
                    </div>
                    <div class="history-stat-row">
                        <span class="history-stat-label">Return Since First</span>
                        <span class="history-stat-value ${retClass}">${retSign}${data.return_since_first}%</span>
                    </div>
                    <div class="history-stat-row">
                        <span class="history-stat-label">Max Excursion</span>
                        <span class="history-stat-value ${maxGainClass}">${maxGainSign}${data.max_gain}%</span>
                    </div>
                `;
            })
            .catch(err => {
                console.error("History fetch error:", err);
                historyContainer.innerHTML = '<div style="font-size: 0.8rem; color: var(--accent-red);">Failed to load history.</div>';
            });
    }

    // Show drawer
    overlay.classList.add('open');
    drawer.classList.add('open');
    
    const rb = marketBreadth.regimeBand  ?? 'Neutral';
    const rs = marketBreadth.regimeScore ?? 50;
    const sizingMap = {
      'Bull Run':    { hint: 'Full size — bull conditions support aggressive positioning.', cls: 'regime-hint--bullish' },
      'Bullish':     { hint: 'Normal size — bullish market supports standard risk.',        cls: 'regime-hint--bullish' },
      'Neutral':     { hint: 'Half size — mixed market. Reduce risk per trade by 50%.',    cls: 'regime-hint--neutral' },
      'Bearish':     { hint: 'Quarter size only — high stop-out risk in bearish conditions.', cls: 'regime-hint--bearish' },
      'Bear Market': { hint: 'Avoid new longs — bear market conditions active.',            cls: 'regime-hint--danger' },
    };
    const sz = sizingMap[rb] ?? sizingMap['Neutral'];
    const hint = document.getElementById('drawer-regime-hint');
    if (hint) {
      hint.className = `drawer-regime-hint ${sz.cls}`;
      hint.innerHTML = `
        <span class="regime-hint-label">Market Regime</span>
        <span class="regime-hint-band">${rb} (${rs}/100)</span>
        <span class="regime-hint-guidance">${sz.hint}</span>
      `;
    }
    
    // Watchlist & Chart Action Buttons
    const btnChart = document.getElementById('btn-drawer-chart');
    if (btnChart) {
        btnChart.onclick = () => openTradingView(stock.clean_ticker);
    }
    const btnWatchlist = document.getElementById('btn-drawer-watchlist');
    if (btnWatchlist) {
        btnWatchlist.onclick = (e) => {
            addToWatchlist(stock.clean_ticker, e);
            // Optionally close drawer or just let them know
        };
    }

    // Screener Intelligence AI Setup Analysis fetch
    const intelSection = document.getElementById('drawer-intelligence-section');
    if (intelSection) {
        intelSection.style.display = 'block';
        document.getElementById('drawer-intel-pattern').textContent = 'Analyzing Pattern...';
        document.getElementById('drawer-intel-grade').textContent = '-';
        document.getElementById('drawer-intel-desc').textContent = 'Running pattern recognition scans on daily chart history...';
        document.getElementById('drawer-intel-checklist').innerHTML = '';
        
        // Reset Kronos elements
        const kronosForecastRow = document.getElementById('drawer-kronos-forecast-row');
        if (kronosForecastRow) {
            kronosForecastRow.style.display = 'none';
            document.getElementById('drawer-kronos-bias').textContent = '-';
            document.getElementById('drawer-kronos-score').textContent = '0%';
            document.getElementById('drawer-kronos-score-bar').style.width = '0%';
            const metricsEl = document.getElementById('drawer-kronos-metrics');
            if (metricsEl) { metricsEl.style.display = 'none'; metricsEl.innerHTML = ''; }
        }
        
        if (activeDrawerChart) {
            try {
                activeDrawerChart.remove();
            } catch (e) {
                console.error("Error removing chart:", e);
            }
            activeDrawerChart = null;
        }
        
        // Load active pattern signals (Phase 7 addition)
        loadPatternSignals(stock.clean_ticker);
        
        fetch(`/api/setup-analysis?ticker=${encodeURIComponent(stock.clean_ticker)}`)
        .then(res => {
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const ct = res.headers.get('content-type') || '';
            if (!ct.includes('application/json')) {
                throw new Error('Invalid content type');
            }
            return res.json();
        })
            .then(data => {
                if (data.error) {
                    document.getElementById('drawer-intel-pattern').textContent = 'Analysis Unavailable';
                    document.getElementById('drawer-intel-desc').textContent = `Could not analyze: ${data.error}`;
                    return;
                }
                
                document.getElementById('drawer-intel-pattern').textContent = data.pattern;
                document.getElementById('drawer-intel-grade').textContent = data.grade;
                document.getElementById('drawer-intel-desc').textContent = data.description;
                
                const gradeBadge = document.getElementById('drawer-intel-grade');
                if (gradeBadge) {
                    if (data.grade.includes('A')) {
                        gradeBadge.style.backgroundColor = 'rgba(16, 185, 129, 0.15)';
                        gradeBadge.style.color = '#4ade80';
                        gradeBadge.style.borderColor = 'rgba(16, 185, 129, 0.3)';
                    } else if (data.grade.includes('B')) {
                        gradeBadge.style.backgroundColor = 'rgba(168, 85, 247, 0.15)';
                        gradeBadge.style.color = '#c084fc';
                        gradeBadge.style.borderColor = 'rgba(168, 85, 247, 0.3)';
                    } else {
                        gradeBadge.style.backgroundColor = 'rgba(255, 255, 255, 0.05)';
                        gradeBadge.style.color = 'var(--color-text-muted)';
                        gradeBadge.style.borderColor = 'rgba(255, 255, 255, 0.1)';
                    }
                }
                
                // Populate Kronos AI Forecast elements
                if (kronosForecastRow) {
                    kronosForecastRow.style.display = 'block';
                    const biasBadge = document.getElementById('drawer-kronos-bias');
                    const bias = data.ai_forecast_bias ? normalizeBias(data.ai_forecast_bias) : null;

                    if (!bias) {
                        // Model did not run or threw an error — show neutral grey Unavailable badge
                        biasBadge.textContent = 'Unavailable';
                        biasBadge.style.backgroundColor = 'rgba(148, 163, 184, 0.12)';
                        biasBadge.style.color = '#94a3b8';
                        biasBadge.style.border = '1px solid rgba(148, 163, 184, 0.25)';
                        document.getElementById('drawer-kronos-score').textContent = '—';
                        document.getElementById('drawer-kronos-score-bar').style.width = '0%';
                    } else {
                        biasBadge.textContent = bias;

                        // 5-label badge colour mapping
                        const biasStyles = {
                            'Strong Breakout':      { bg: 'rgba(16, 185, 129, 0.25)',  color: '#34d399', border: 'rgba(16, 185, 129, 0.5)' },
                            'Bullish Continuation': { bg: 'rgba(16, 185, 129, 0.12)',  color: '#4ade80', border: 'rgba(16, 185, 129, 0.3)' },
                            'Sideways Consolidation':{ bg: 'rgba(245, 158, 11, 0.12)', color: '#fbbf24', border: 'rgba(245, 158, 11, 0.3)' },
                            'Bearish Pressure':     { bg: 'rgba(249, 115, 22, 0.15)',  color: '#fb923c', border: 'rgba(249, 115, 22, 0.35)' },
                            'Strong Downtrend':     { bg: 'rgba(239, 68, 68, 0.20)',   color: '#f87171', border: 'rgba(239, 68, 68, 0.45)' },
                        };
                        const style = biasStyles[bias] || biasStyles['Sideways Consolidation'];
                        biasBadge.style.backgroundColor = style.bg;
                        biasBadge.style.color = style.color;
                        biasBadge.style.border = `1px solid ${style.border}`;

                        document.getElementById('drawer-kronos-score').textContent = data.ai_confidence_score + '%';

                        // Smoothly animate progress bar
                        setTimeout(() => {
                            document.getElementById('drawer-kronos-score-bar').style.width = data.ai_confidence_score + '%';
                        }, 50);

                        // Render forecast metrics pills (return%, consistency%, drawdown%, breakout)
                        const metricsEl = document.getElementById('drawer-kronos-metrics');
                        const m = data.forecast_metrics;
                        if (metricsEl && m && Object.keys(m).length > 0) {
                            const retSign  = m.return_pct  >= 0 ? '+' : '';
                            const ddSign   = m.max_drawdown_pct >= 0 ? '+' : '';
                            const splSign  = m.momentum_split >= 0 ? '+' : '';
                            const retColor = m.return_pct  >= 0 ? '#4ade80' : '#f87171';
                            const ddColor  = m.max_drawdown_pct >= 0 ? '#4ade80' : '#f87171';
                            const splColor = m.momentum_split >= 0 ? '#4ade80' : '#f87171';
                            const brkColor = m.breakout_signal ? '#34d399' : '#94a3b8';
                            const brkText  = m.breakout_signal ? '🚀 New High' : '⬛ No Breakout';
                            metricsEl.innerHTML = `
                                <span style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:4px;padding:1px 6px;font-size:0.68rem;color:${retColor}">
                                    Return ${retSign}${m.return_pct}%
                                </span>
                                <span style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:4px;padding:1px 6px;font-size:0.68rem;color:var(--color-text-secondary)">
                                    Consist ${m.consistency_pct}%
                                </span>
                                <span style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:4px;padding:1px 6px;font-size:0.68rem;color:${ddColor}">
                                    DD ${ddSign}${m.max_drawdown_pct}%
                                </span>
                                <span style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:4px;padding:1px 6px;font-size:0.68rem;color:${splColor}">
                                    Split ${splSign}${m.momentum_split}%
                                </span>
                                <span style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:4px;padding:1px 6px;font-size:0.68rem;color:${brkColor}">
                                    ${brkText}
                                </span>
                            `;
                            metricsEl.style.display = 'flex';
                        }
                    }
                }
                
                const checklistEl = document.getElementById('drawer-intel-checklist');
                if (checklistEl && data.indicators) {
                    const checkItems = [
                        { label: 'Price > 21 SMA', val: data.indicators.price_above_21_sma },
                        { label: 'Price > 50 SMA', val: data.indicators.price_above_50_sma },
                        { label: 'Volume Dryup', val: data.indicators.vol_dryup_last_10d },
                        { label: 'Breakout Vol', val: data.indicators.volume_expansion_today },
                        { label: 'Tight Consol (<10%)', val: data.indicators.tightness_last_15d }
                    ];
                    
                    checklistEl.innerHTML = checkItems.map(item => `
                        <div style="display: flex; align-items: center; gap: 0.3rem;">
                            <span>${item.val ? '🟢' : '❌'}</span>
                            <span style="color: ${item.val ? 'var(--color-text-primary)' : 'var(--color-text-muted)'}">${item.label}</span>
                        </div>
                    `).join('');
                }
                
                if (data.chart_data && data.chart_data.length > 0) {
                    window.currentDrawerChartData = data.chart_data;
                    window.currentDrawerForecastData = data.forecast_data || [];
                    createTradeDrawerChart('drawer-tv-chart', data.chart_data, data.forecast_data || []);
                }

                // Reset interactive Kronos section
                const kronosSection = document.getElementById('drawer-kronos-section');
                if (kronosSection) {
                    kronosSection.style.display = 'none';
                    const tbody = document.getElementById('drawer-kronos-tbody');
                    if (tbody) tbody.innerHTML = '';
                    destroyKronosChart();
                }

                // Show/hide fundamental analysis sections based on active tab (inside .then() block)
                updateFundamentalSectionsVisibility();

                // Fetch interactive Kronos details (sample_count = 10 for envelope calculation)
fetch(`/api/kronos-forecast?ticker=${encodeURIComponent(stock.clean_ticker)}&pred_len=${KRONOS_FORECAST_HORIZON}&sample_count=10`)
        .then(res => {
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const ct = res.headers.get('content-type') || '';
            if (!ct.includes('application/json')) {
                throw new Error('Invalid content type');
            }
            return res.json();
        })
                    .then(kdata => {
                        if (kdata.error) {
                            console.error("Kronos forecast API error:", kdata.error);
                            return;
                        }
                        if (window.currentTradeStock && window.currentTradeStock.clean_ticker === kdata.ticker) {
                            renderKronosForecastPanel(kdata);
                        }
                    })
                    .catch(err => {
                        console.error("Kronos forecast fetch error:", err);
                    });
            })
            .catch(err => {
                document.getElementById('drawer-intel-pattern').textContent = 'Error';
                document.getElementById('drawer-intel-desc').textContent = `Pattern scan failed: ${err}`;
            });
    }
}

function initializeTradeParams() {
    if (!window.currentTradeStock) return;
    const stock = window.currentTradeStock;
    
    const entryEl = document.getElementById('drawer-entry-input');
    const stopEl = document.getElementById('drawer-stop-input');
    const riskEl = document.getElementById('drawer-risk-amount');
    
    const savedStr = safeStorage.getItem('tradeDrawerParams_' + stock.clean_ticker);
    let savedParams = null;
    if (savedStr) {
        try { savedParams = JSON.parse(savedStr); } catch(e){}
    }
    
    const label = stock.setupLabel || '';
    const closePrice = parseFloat(stock.close) || 0;
    const atr = parseFloat(stock.atr_pct) ? (closePrice * parseFloat(stock.atr_pct) / 100) : (closePrice * 0.03); // fallback 3%
    const sma21 = parseFloat(stock.SMA21) || closePrice;
    const sma50 = parseFloat(stock.SMA50) || closePrice;
    const high52 = parseFloat(stock.price_52_week_high) || closePrice;
    const highPrice = parseFloat(stock.high) || closePrice;
    const lowPrice = parseFloat(stock.low) || closePrice;
    
    let defaultEntry = closePrice;
    let entryType = 'Market Close';
    let defaultStop = closePrice - (1.5 * atr);
    let stopType = 'ATR (1.5)';
    
    // Entry Logic
    if (label === 'Breakout Ready') {
        defaultEntry = high52 * 1.002;
        entryType = '52W High Breakout';
    } else if (label === 'Pullback to MA') {
        entryType = 'Market / Retest Zone';
        const structStop = Math.min(sma21, sma50) * 0.995;
        if (structStop < defaultStop) {
            defaultStop = structStop;
            stopType = 'Below MA Structure';
        }
    } else if (label === 'Inside Bar Coil') {
        defaultEntry = highPrice * 1.002;
        entryType = 'IB High Breakout';
        const structStop = lowPrice * 0.998;
        if (structStop < defaultStop) {
            defaultStop = structStop;
            stopType = 'IB Low Structure';
        }
    } else if (label === 'Momentum Continuation') {
        entryType = 'Market Close';
    }
    
    if (defaultStop >= defaultEntry) defaultStop = defaultEntry * 0.95;
    
    entryEl.value = savedParams && savedParams.entry ? savedParams.entry : Number(defaultEntry).toFixed(2);
    stopEl.value = savedParams && savedParams.stop ? savedParams.stop : Number(defaultStop).toFixed(2);

    if (savedParams && savedParams.risk) {
        riskEl.value = savedParams.risk;
    } else if (!riskEl.value) {
        riskEl.value = 5000;
    }
    
    const notesEl = document.getElementById('drawer-notes');
    if (notesEl && savedParams && savedParams.notes) {
        notesEl.value = savedParams.notes;
    } else if (notesEl) {
        notesEl.value = '';
    }
    
    document.getElementById('drawer-entry-type').textContent = entryType;
    document.getElementById('drawer-stop-type').textContent = stopType;
    
    updateTradeParams();
}

function updateTradeParams() {
    if (!window.currentTradeStock) return;
    
    const entryEl = document.getElementById('drawer-entry-input');
    const stopEl = document.getElementById('drawer-stop-input');
    const riskEl = document.getElementById('drawer-risk-amount');
    
    const riskAmount = parseFloat(riskEl.value) || 1000;
    const entry = parseFloat(entryEl.value) || 0;
    const stop = parseFloat(stopEl.value) || 0;
    
    let riskPct = 0;
    if (entry <= 0 || stop >= entry) {
        document.getElementById('drawer-risk-per-share').textContent = '₹0.00';
        document.getElementById('drawer-risk-pct').textContent = '0.00%';
        document.getElementById('drawer-qty').textContent = '0';
        document.getElementById('drawer-capital-req').textContent = 'Capital Required: ₹0';
        document.getElementById('drawer-t1').textContent = '₹0.00';
        document.getElementById('drawer-t2').textContent = '₹0.00';
        document.getElementById('drawer-t3').textContent = '₹0.00';
        const rrEl = document.getElementById('tt-rr-multiple');
        if (rrEl) rrEl.textContent = '--';
        // Show inline errors
        const entryError = document.getElementById('entry-error');
        const stopError = document.getElementById('stop-error');
        if (entryError) entryError.style.display = entry <= 0 ? 'block' : 'none';
        if (stopError) stopError.style.display = stop >= entry ? 'block' : 'none';
    } else {
        const riskPerShare = entry - stop;
        riskPct = (riskPerShare / entry) * 100;
        let qty = Math.floor(riskAmount / riskPerShare);
        if (qty < 1) qty = 0;
        const capitalReq = qty * entry;
        const t1 = entry + (riskPerShare * 1.5);
        const t2 = entry + (riskPerShare * 2.0);
        const t3 = entry + (riskPerShare * 3.0);
        
        document.getElementById('drawer-risk-per-share').textContent = `₹${riskPerShare.toFixed(2)}`;
        document.getElementById('drawer-risk-pct').textContent = `${riskPct.toFixed(2)}%`;
        document.getElementById('drawer-qty').textContent = qty;
        document.getElementById('drawer-capital-req').textContent = `Capital Required: ₹${capitalReq.toLocaleString('en-IN', {maximumFractionDigits: 0})}`;
        document.getElementById('drawer-t1').textContent = `₹${t1.toFixed(2)}`;
        document.getElementById('drawer-t2').textContent = `₹${t2.toFixed(2)}`;
        document.getElementById('drawer-t3').textContent = `₹${t3.toFixed(2)}`;
        
        const rewardPerShare = Math.max(t1 - entry, 0);
        const rr = riskPerShare ? (rewardPerShare / riskPerShare) : 0;
        const rrEl = document.getElementById('tt-rr-multiple');
        if (rrEl) rrEl.textContent = rr ? rr.toFixed(2) + 'R' : '--';
    }
    // Hide inline validation errors when inputs are valid
    const entryError = document.getElementById('entry-error');
    const stopError = document.getElementById('stop-error');
    if (entryError) entryError.style.display = 'none';
    if (stopError) stopError.style.display = 'none';
    
    // Risk Warning Banner logic
    const bannerEl = document.getElementById('drawer-risk-banner');
    if (bannerEl) {
        bannerEl.innerHTML = '';
        bannerEl.style.display = 'none';
        
        const warnings = [];
        
        // 1. Stop loss risk > 15%
        if (riskPct > 15) {
            warnings.push(`Stop loss risk is extremely high (${riskPct.toFixed(2)}% > 15% safety floor). Tighten stop or reduce sizing!`);
        }
        
        // 2. Upcoming earnings within 5 days
        if (window.currentTradeStock && window.currentTradeStock.upcoming_earnings) {
            const eDate = window.currentTradeStock.upcoming_earnings;
            const [ey, em, ed] = eDate.split('-').map(Number);
            const diffDays = Math.round((new Date(ey, em - 1, ed) - new Date().setHours(0, 0, 0, 0)) / (1000 * 60 * 60 * 24));
            if (diffDays >= 0 && diffDays <= 5) {
                const formatted = new Date(ey, em - 1, ed).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
                warnings.push(`Upcoming Earnings in ${diffDays} day(s) (${formatted}). Consider reducing position size!`);
            }
        }

        // 3. Weekly Multi-Timeframe Alignment
        if (window.currentTradeStock && window.currentTradeStock.mtfScore !== undefined && window.currentTradeStock.mtfScore < 1) {
            warnings.push(`No weekly multi-timeframe trend alignment!`);
        }
        
        if (warnings.length > 0) {
            bannerEl.innerHTML = warnings.map(w => `<div class="risk-warning-item">⚠️ ${w}</div>`).join('');
            bannerEl.style.display = 'flex';
        }
    }
    
    const notesEl = document.getElementById('drawer-notes');
    const userParams = {
        entry: entryEl.value,
        stop: stopEl.value,
        risk: riskEl.value,
        notes: notesEl ? notesEl.value : ''
    };
    safeStorage.setItem('tradeDrawerParams_' + window.currentTradeStock.clean_ticker, JSON.stringify(userParams));
}

function closeTradeDrawer() {
    const overlay = document.getElementById('trade-drawer-overlay');
    const drawer = document.getElementById('trade-drawer');
    if (overlay) overlay.classList.remove('open');
    if (drawer) drawer.classList.remove('open');
    window.currentTradeStock = null;
    if (activeDrawerChart) {
        try {
            activeDrawerChart.remove();
        } catch (e) {
            console.error("Error removing chart:", e);
        }
        activeDrawerChart = null;
    }
    destroyKronosChart();
    const kronosSection = document.getElementById('drawer-kronos-section');
    if (kronosSection) kronosSection.style.display = 'none';
    const drawerBadge = document.getElementById('drawer-ensemble-conviction');
    if (drawerBadge) drawerBadge.remove();
}

window.openTradeDrawer = openTradeDrawer;
window.closeTradeDrawer = closeTradeDrawer;
window.initializeTradeParams = initializeTradeParams;
window.updateTradeParams = updateTradeParams;

// Event Listeners
document.addEventListener('DOMContentLoaded', () => {
    const overlay = document.getElementById('trade-drawer-overlay');
    const btnClose = document.getElementById('btn-close-drawer');
    const riskInput = document.getElementById('drawer-risk-amount');
    const entryInput = document.getElementById('drawer-entry-input');
    const stopInput = document.getElementById('drawer-stop-input');
    
    if (overlay) overlay.addEventListener('click', closeTradeDrawer);
    if (btnClose) btnClose.addEventListener('click', closeTradeDrawer);
    if (riskInput) riskInput.addEventListener('input', updateTradeParams);
    
    if (entryInput) {
        entryInput.addEventListener('input', () => {
            document.getElementById('drawer-entry-type').textContent = 'Custom';
            updateTradeParams();
        });
    }
    
    if (stopInput) {
        stopInput.addEventListener('input', () => {
            document.getElementById('drawer-stop-type').textContent = 'Custom';
            updateTradeParams();
        });
    }



    // Toggle button clicks for pred len in Trade Drawer
    document.querySelectorAll('#drawer-kronos-section .kronos-len-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#drawer-kronos-section .kronos-len-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            const len = parseInt(btn.dataset.len);
            if (window.currentTradeStock) {
fetch(`/api/kronos-forecast?ticker=${encodeURIComponent(window.currentTradeStock.clean_ticker)}&pred_len=${len}&sample_count=10`)
        .then(res => {
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const ct = res.headers.get('content-type') || '';
            if (!ct.includes('application/json')) {
                throw new Error('Invalid content type');
            }
            return res.json();
        })
                    .then(kdata => {
                        if (!kdata.error) {
                            renderKronosForecastPanel(kdata);
                        }
                    });
            }
        });
    });


});

// -----------------------------------------------------------------------------
// Phase 4: Saved Filter Presets Logic
// -----------------------------------------------------------------------------

const systemPresets = [
    // Core Strategies
    {
        id: "sys-stage2-rs-elite",
        name: "Stage 2 + RS Elite",
        group: "core",
        isSystem: true,
        filters: {
            setup: "all",
            stage: "Stage 2",
            rsRatingMin: 85,
            rvolMin: 1.2,
            changeMin: 0,
            ims: "strong",
            swing: "all"
        }
    },
    {
        id: "sys-mcs-stage2",
        name: "MCS + Stage 2",
        group: "core",
        isSystem: true,
        filters: {
            setup: "all",
            stage: "Stage 2",
            rvolMin: 1.0,
            swing: "strong",
            ims: "all"
        }
    },
    {
        id: "sys-breakout-confirmed",
        name: "Breakout Confirmation",
        group: "core",
        isSystem: true,
        filters: {
            setup: "Breakout Ready",
            stage: "Stage 2",
            rsRatingMin: 80,
            rvolMin: 1.5,
            ims: "strong",
            swing: "all"
        }
    },
    {
        id: "sys-pullback-uptrend",
        name: "Pullback in Uptrend",
        group: "core",
        isSystem: true,
        filters: {
            setup: "Pullback to MA",
            stage: "Stage 2",
            rsRatingMin: 70,
            changeMin: -2,
            changeMax: 1,
            ims: "all",
            swing: "all"
        }
    },
    {
        id: "sys-bull-regime",
        name: "Bull Regime Momentum",
        group: "core",
        isSystem: true,
        filters: {
            setup: "all",
            stage: "Stage 2",
            rsRatingMin: 70,
            rvolMin: 1.2,
            changeMin: 0,
            ims: "strong",
            swing: "all"
        }
    },
    // Classic Scans
    {
        id: "sys-breakout",
        name: "Breakout Hunter",
        group: "classic",
        isSystem: true,
        filters: {
            setup: "Breakout Ready",
            rvolMin: 1.2,
            changeMin: 0,
            ims: "strong",
            swing: "strong"
        }
    },
    {
        id: "sys-pullback",
        name: "Pullback Buy Zone",
        group: "classic",
        isSystem: true,
        filters: {
            setup: "Pullback to MA",
            ims: "all",
            swing: "all"
        }
    },
    {
        id: "sys-leader",
        name: "Sector Leaders",
        group: "classic",
        isSystem: true,
        filters: {
            setup: "Sector Leader",
            ims: "all",
            swing: "all"
        }
    },
    {
        id: "sys-momentum",
        name: "High RVOL Momentum",
        group: "classic",
        isSystem: true,
        filters: {
            setup: "Momentum Continuation",
            rvolMin: 2.0,
            ims: "strong",
            swing: "all"
        }
    }
];

function getUserPresets() {
    try {
        const data = safeStorage.getItem('tvFilterPresets_user');
        return data ? JSON.parse(data) : [];
    } catch (e) {
        return [];
    }
}

function saveUserPresets(presets) {
    safeStorage.setItem('tvFilterPresets_user', JSON.stringify(presets));
}

function getAllPresets() {
    return [...systemPresets, ...getUserPresets()];
}

function getCurrentFilters() {
    const numOrNull = (id) => {
        const v = parseFloat(document.getElementById(id)?.value);
        return isNaN(v) ? null : v;
    };
    return {
        setup: currentSetupFilter,
        stage: document.querySelector('#stage-filter-chips .filter-chip.active')?.dataset.value || 'all',
        mtf: currentMtfFilter,
        nearHigh: document.querySelector('#near-high-chips .filter-chip.active')?.dataset.value || 'all',
        rvolMin: numOrNull('filter-rvol-min'),
        rvolMax: numOrNull('filter-rvol-max'),
        changeMin: numOrNull('filter-change-min'),
        changeMax: numOrNull('filter-change-max'),
        rsiMin: numOrNull('filter-rsi-min'),
        rsiMax: numOrNull('filter-rsi-max'),
        rsRatingMin: numOrNull('filter-rs-rating-min'),
        rsRatingMax: numOrNull('filter-rs-rating-max'),
        peMin: numOrNull('filter-pe-min'),
        peMax: numOrNull('filter-pe-max'),
        delivMin: numOrNull('filter-deliv-min'),
        delivMax: numOrNull('filter-deliv-max'),
        ims: document.getElementById('filter-ims')?.value || 'all',
        swing: document.getElementById('filter-swing')?.value || 'all',
        candle: document.getElementById('filter-candle')?.value || 'all',
        volume: document.getElementById('filter-volume-alert')?.value || 'all',
        sector: selectedSector || 'all',
        statFilter: activeStatFilter || null
    };
}

function applyPreset(presetId) {
    const preset = getAllPresets().find(p => p.id === presetId);
    if (!preset) return;

    const f = preset.filters || {};

    currentSetupFilter = f.setup || 'all';
    document.querySelectorAll('#setup-filter-chips .filter-chip').forEach(chip => {
        chip.classList.toggle('active', chip.dataset.value === currentSetupFilter);
    });

    const targetStage = f.stage || 'all';
    document.querySelectorAll('#stage-filter-chips .filter-chip').forEach(chip => {
        chip.classList.toggle('active', chip.dataset.value === targetStage);
    });

    currentMtfFilter = f.mtf || 'all';
    document.querySelectorAll('#mtf-filter-chips .filter-chip').forEach(chip => {
        chip.classList.toggle('active', chip.dataset.value === String(currentMtfFilter));
    });

    const targetNearHigh = f.nearHigh || 'all';
    document.querySelectorAll('#near-high-chips .filter-chip').forEach(chip => {
        chip.classList.toggle('active', chip.dataset.value === targetNearHigh);
    });

    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val !== null && val !== undefined && !isNaN(val) ? val : '';
    };

    setVal('filter-rvol-min', f.rvolMin);
    setVal('filter-rvol-max', f.rvolMax);
    setVal('filter-change-min', f.changeMin);
    setVal('filter-change-max', f.changeMax);
    setVal('filter-pe-min', f.peMin);
    setVal('filter-pe-max', f.peMax);
    setVal('filter-rsi-min', f.rsiMin);
    setVal('filter-rsi-max', f.rsiMax);
    setVal('filter-rs-rating-min', f.rsRatingMin);
    setVal('filter-rs-rating-max', f.rsRatingMax);
    setVal('filter-deliv-min', f.delivMin);
    setVal('filter-deliv-max', f.delivMax);

    setSelect('filter-ims', 'selected-ims-label', f.ims || 'all');
    setSelect('filter-swing', 'selected-swing-label', f.swing || 'all');
    setSelect('filter-candle', 'selected-candle-label', f.candle || 'all');

    // Sync volume alert multi-select state
    const targetVol = f.volume || 'all';
    const volSelected = targetVol === 'all' ? [] : targetVol.split(',');
    const volInput = document.getElementById('filter-volume-alert');
    if (volInput) volInput.value = targetVol;
    const volLabels = [];
    document.querySelectorAll('#volume-filter-dropdown .select-dropdown-item').forEach(opt => {
        const checked = volSelected.includes(opt.dataset.value);
        opt.classList.toggle('active', checked);
        const chk = opt.querySelector('input[type="checkbox"]');
        if (chk) chk.checked = checked;
        if (checked) {
            if (opt.dataset.value === 'ppv') volLabels.push('PPV');
            else if (opt.dataset.value === 'vol-surge') volLabels.push('Surge');
            else if (opt.dataset.value === 'dry-vol') volLabels.push('Dry');
        }
    });
    if (selectedVolumeFilterLabel) {
        selectedVolumeFilterLabel.textContent = volLabels.length ? volLabels.join(' + ') : 'All Volume';
    }

    // Sync sector and stat-card lens
    selectedSector = f.sector || 'all';
    if (selectedSectorLabel) {
        selectedSectorLabel.textContent = selectedSector === 'all' ? 'All Sectors' : selectedSector;
    }
    document.querySelectorAll('#sectors-dropdown .select-dropdown-item').forEach(item => {
        item.classList.toggle('active', item.dataset.sector === selectedSector);
    });

    activeStatFilter = f.statFilter || null;
    document.querySelectorAll('.stat-card').forEach(card => {
        card.classList.toggle('active', activeStatFilter && card.id === `card-${activeStatFilter}`);
    });

    const presetLabel = document.getElementById('selected-preset-label');
    if (presetLabel) presetLabel.textContent = preset.name;
    document.querySelectorAll('#preset-dropdown .select-dropdown-item').forEach(item => {
        item.classList.toggle('active', item.dataset.value === preset.id);
    });

    filterAndRender();
}

window.applyPreset = applyPreset;

window.navigateToStage2RsElite = function(symbol) {
    // 1. Switch to screener tab if not active
    const screenerTab = document.querySelector('.workspace-tab[data-view="screener"]');
    if (screenerTab && document.getElementById('view-screener')?.classList.contains('active') === false) {
        screenerTab.click();
    }
    // 2. Apply Stage 2 + RS Elite preset
    if (typeof applyPreset === 'function') {
        applyPreset('sys-stage2-rs-elite');
    }
    // 3. Clear search input so all qualified preset stocks remain visible
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
        searchInput.value = '';
        filterAndRender();
    }
    // 4. If a target symbol was passed, smoothly scroll to it and highlight row
    if (symbol) {
        setTimeout(() => {
            const table = document.getElementById('screener-table');
            if (!table) return;
            const cleanSym = symbol.replace(/^NSE:/, '').toUpperCase();
            const rows = table.querySelectorAll('tbody tr');
            for (const row of rows) {
                const tickerCell = row.querySelector('.ticker-cell, [data-ticker]');
                const tickerText = (tickerCell ? tickerCell.textContent : row.textContent).toUpperCase();
                if (tickerText.includes(cleanSym)) {
                    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    row.classList.add('table-row-highlight-flash');
                    setTimeout(() => row.classList.remove('table-row-highlight-flash'), 2600);
                    break;
                }
            }
        }, 220);
    }
};

function renderPresetsDropdown() {
    const dropdown = document.getElementById('preset-dropdown');
    if (!dropdown) return;

    const corePresets = systemPresets.filter(p => p.group === 'core');
    const classicPresets = systemPresets.filter(p => p.group === 'classic');

    let html = `<div class="select-dropdown-item" data-value="reset">Reset to Default</div>`;

    if (corePresets.length > 0) {
        html += `<div style="font-size: 0.65rem; text-transform: uppercase; color: var(--color-text-muted); padding: 0.5rem 1rem 0.2rem; font-weight: 700;">Core Strategies</div>`;
        corePresets.forEach(p => {
            html += `<div class="select-dropdown-item" data-value="${p.id}">${escapeHtml(p.name)}</div>`;
        });
    }

    if (classicPresets.length > 0) {
        html += `<div style="font-size: 0.65rem; text-transform: uppercase; color: var(--color-text-muted); padding: 0.5rem 1rem 0.2rem; font-weight: 700;">Classic Scans</div>`;
        classicPresets.forEach(p => {
            html += `<div class="select-dropdown-item" data-value="${p.id}">${escapeHtml(p.name)}</div>`;
        });
    }

    const userPresets = getUserPresets();
    if (userPresets.length > 0) {
        html += `<div style="font-size: 0.65rem; text-transform: uppercase; color: var(--color-text-muted); padding: 0.5rem 1rem 0.2rem; font-weight: 700;">Your Presets</div>`;
        userPresets.forEach(p => {
            html += `
                <div class="select-dropdown-item preset-item-row" data-value="${p.id}" style="display: flex; justify-content: space-between; align-items: center;">
                    <span>${escapeHtml(p.name)}</span>
                    <button class="btn-delete-preset" data-id="${p.id}" style="background: none; border: none; color: var(--color-text-muted); cursor: pointer; padding: 2px;" title="Delete Preset">
                        <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
                    </button>
                </div>
            `;
        });
    }

    dropdown.innerHTML = html;
    window.initIcons(dropdown);

    dropdown.querySelectorAll('.select-dropdown-item').forEach(item => {
        item.addEventListener('click', (e) => {
            if (e.target.closest('.btn-delete-preset')) return;

            const val = item.dataset.value;
            if (val === 'reset') {
                window.resetAllScreenerFilters();
            } else {
                applyPreset(val);
            }
            dropdown.classList.add('hidden');
            const btnPresets = document.getElementById('btn-presets');
            if (btnPresets) btnPresets.setAttribute('aria-expanded', 'false');
        });
    });

    dropdown.querySelectorAll('.btn-delete-preset').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            deletePreset(btn.dataset.id);
        });
    });
}

function savePreset() {
    const nameInput = document.getElementById('preset-name-input');
    const name = nameInput ? nameInput.value.trim() : '';
    if (!name) return;

    const newPreset = {
        id: 'user-preset-' + Date.now(),
        name: name,
        isSystem: false,
        filters: getCurrentFilters()
    };

    const userPresets = getUserPresets();
    userPresets.push(newPreset);
    saveUserPresets(userPresets);

    renderPresetsDropdown();
    applyPreset(newPreset.id);
    closePresetModal();
    if (typeof showToast === 'function') showToast(`Saved preset "${name}"`, 'success');
}

function deletePreset(id) {
    const userPresets = getUserPresets();
    const target = userPresets.find(p => p.id === id);
    const updated = userPresets.filter(p => p.id !== id);
    saveUserPresets(updated);
    renderPresetsDropdown();
    const presetLabel = document.getElementById('selected-preset-label');
    if (presetLabel) presetLabel.textContent = 'Load Preset...';
    if (typeof showToast === 'function' && target) {
        showToast(`Deleted preset "${target.name}"`, 'info');
    }
}

// --- Intraday Workspace moved to static/js/intraday.js ---

function openPresetModal() {
    const overlay = document.getElementById('preset-modal-overlay');
    if (overlay) overlay.classList.remove('hidden');
    const nameInput = document.getElementById('preset-name-input');
    if (nameInput) {
        nameInput.value = '';
        nameInput.focus();
    }
}

function closePresetModal() {
    const overlay = document.getElementById('preset-modal-overlay');
    if (overlay) overlay.classList.add('hidden');
}

// Preset Event Listeners
document.addEventListener('DOMContentLoaded', () => {
    // Save Preset button in range filters
    const btnSavePreset = document.getElementById('btn-save-preset');
    if (btnSavePreset) btnSavePreset.addEventListener('click', openPresetModal);
    
    // Modal buttons
    const btnCancel = document.getElementById('btn-cancel-preset');
    const btnCloseModal = document.getElementById('btn-close-preset-modal');
    const btnConfirmSave = document.getElementById('btn-confirm-save-preset');
    
    if (btnCancel) btnCancel.addEventListener('click', closePresetModal);
    if (btnCloseModal) btnCloseModal.addEventListener('click', closePresetModal);
    if (btnConfirmSave) btnConfirmSave.addEventListener('click', savePreset);
    
    // Preset dropdown trigger
    const btnPresets = document.getElementById('btn-presets');
    const presetDropdown = document.getElementById('preset-dropdown');
    if (btnPresets && presetDropdown) {
        btnPresets.addEventListener('click', (e) => {
            e.stopPropagation();
            presetDropdown.classList.toggle('hidden');
        });
    }
    
    // Close dropdowns on outside click
    document.addEventListener('click', (e) => {
        if (presetDropdown && !e.target.closest('#preset-select-wrapper')) {
            presetDropdown.classList.add('hidden');
        }
    });
    
    // Initialize presets UI
    renderPresetsDropdown();

    // EP Understanding Modal Trigger
    const epHelpTrigger = document.getElementById('ep-detail-help-trigger');
    const epHelpModal = document.getElementById('ep-understanding-modal');
    if (epHelpTrigger && epHelpModal) {
        epHelpTrigger.addEventListener('click', (e) => {
            e.preventDefault();
            epHelpModal.classList.remove('hidden');
        });
    }

    // Global Modal Normalization (ESC & backdrop click to close)
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const openOverlay = document.querySelector('.modal-overlay:not(.hidden)');
            if (openOverlay) {
                const closeBtn = openOverlay.querySelector('.modal-close-btn');
                if (closeBtn) {
                    closeBtn.click();
                } else {
                    openOverlay.classList.add('hidden');
                }
            }
        }
    });
    
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                const closeBtn = overlay.querySelector('.modal-close-btn');
                if (closeBtn) {
                    closeBtn.click();
                } else {
                    overlay.classList.add('hidden');
                }
            }
        });
    });
});


/**
 * Calculates Simple Moving Average (SMA) client-side.
 * @param {Object[]} data - Array of OHLCV daily bars.
 * @param {number} period - SMA period.
 * @returns {Object[]} Array of { time, value } pairs.
 */
function calculateSMA(data, period) {
    const sma = [];
    for (let i = 0; i < data.length; i++) {
        if (i < period - 1) continue;
        let sum = 0;
        for (let j = 0; j < period; j++) {
            sum += data[i - j].close;
        }
        sma.push({
            time: data[i].date,
            value: sum / period
        });
    }
    return sma;
}

/**
 * Returns configuration options for TradingView Lightweight Charts based on the theme.
 * @param {string} theme - 'dark' or 'light'
 * @returns {Object} Chart options.
 */
function getChartThemeOptions(theme) {
    const isDark = theme !== 'light';
    return {
        layout: {
            background: {
                type: 'solid',
                color: isDark ? '#0b0e14' : '#ffffff'
            },
            textColor: isDark ? '#94a3b8' : '#475569',
        },
        grid: {
            vertLines: {
                color: isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(0, 0, 0, 0.04)'
            },
            horzLines: {
                color: isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(0, 0, 0, 0.04)'
            }
        },
        crosshair: {
            vertLine: {
                color: isDark ? '#334155' : '#cbd5e1',
                width: 1,
                style: 3, // dashed
            },
            horzLine: {
                color: isDark ? '#334155' : '#cbd5e1',
                width: 1,
                style: 3, // dashed
            }
        }
    };
}

/**
 * Initializes and renders TradingView Lightweight Charts inside the specified container.
 * @param {string} containerId - ID of target div element.
 * @param {Object[]} rawData - Array of daily bars with open, high, low, close, volume, date.
 * @param {Object[]} [forecastData=[]] - Optional forecasted price bars.
 */
function createTradeDrawerChart(containerId, rawData, forecastData = [], candlestickPatterns = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (activeDrawerChart) {
        try {
            activeDrawerChart.remove();
        } catch (e) {
            console.error("Error removing chart:", e);
        }
        activeDrawerChart = null;
    }

    const theme = document.body.getAttribute('data-theme') || 'dark';
    const themeOpts = getChartThemeOptions(theme);

    // Initialize Chart
    const chart = LightweightCharts.createChart(container, {
        width: container.clientWidth || 360,
        height: 200,
        layout: themeOpts.layout,
        grid: themeOpts.grid,
        crosshair: themeOpts.crosshair,
        timeScale: {
            borderVisible: false,
            timeVisible: false,
            secondsVisible: false,
        },
        rightPriceScale: {
            borderVisible: false,
            scaleMargins: {
                top: 0.1,
                bottom: 0.25, // room for volume at bottom
            },
        },
    });

    activeDrawerChart = chart;

    // 1. Candlestick Series
    const candleSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
        upColor: '#10b981',
        downColor: '#ef4444',
        borderVisible: false,
        wickUpColor: '#10b981',
        wickDownColor: '#ef4444',
    });

    const formattedCandles = rawData.map(d => ({
        time: d.date,
        open: d.open,
        high: d.high,
        low: d.low,
        close: d.close,
    }));
    candleSeries.setData(formattedCandles);

    // 1b. Forecast Candlestick Series & Path
    if (forecastData && forecastData.length > 0) {
        const forecastSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
            upColor: 'rgba(168, 85, 247, 0.45)', // soft transparent purple
            downColor: 'rgba(236, 72, 153, 0.45)', // soft transparent pink/crimson
            borderUpColor: 'rgba(168, 85, 247, 0.7)',
            borderDownColor: 'rgba(236, 72, 153, 0.7)',
            wickUpColor: 'rgba(168, 85, 247, 0.7)',
            wickDownColor: 'rgba(236, 72, 153, 0.7)',
            priceLineVisible: false,
            lastValueVisible: false,
        });

        const formattedForecast = forecastData.map(d => ({
            time: d.date,
            open: d.open,
            high: d.high,
            low: d.low,
            close: d.close,
        }));
        forecastSeries.setData(formattedForecast);

        // Path Series (Connecting line)
        const pathSeries = chart.addSeries(LightweightCharts.LineSeries, {
            color: '#a855f7',
            lineWidth: 2,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
        });

        const pathData = [
            { time: rawData[rawData.length - 1].date, value: rawData[rawData.length - 1].close }
        ].concat(forecastData.map(d => ({
            time: d.date,
            value: d.close,
        })));
        pathSeries.setData(pathData);
    }

    // 2. Volume Series Overlay
    const volumeSeries = chart.addSeries(LightweightCharts.HistogramSeries, {
        color: '#26a69a',
        priceFormat: {
            type: 'volume',
        },
        priceScaleId: '', // overlay
        scaleMargins: {
            top: 0.8, // lower 20%
            bottom: 0,
        },
    });

    const formattedVolume = rawData.map(d => {
        const isUp = d.close >= d.open;
        return {
            time: d.date,
            value: d.volume,
            color: isUp ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)',
        };
    });
    volumeSeries.setData(formattedVolume);

    // 3. Line Series for SMAs
    const sma10Data = calculateSMA(rawData, 10);
    const sma21Data = calculateSMA(rawData, 21);
    const sma50Data = calculateSMA(rawData, 50);

    const sma10Series = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#fbbf24', // Amber/Yellow
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
    });
    sma10Series.setData(sma10Data);

    const sma21Series = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#06b6d4', // Cyan
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
    });
    sma21Series.setData(sma21Data);

    const sma50Series = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#a855f7', // Purple
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
    });
    sma50Series.setData(sma50Data);

    // 4. Markers for Inside Bars and Breakouts
    const markers = [];
    for (let i = 0; i < rawData.length; i++) {
        const bar = rawData[i];
        if (i > 0) {
            const prevBar = rawData[i - 1];
            
            // Inside Bar: High <= PrevHigh and Low >= PrevLow
            if (bar.high <= prevBar.high && bar.low >= prevBar.low) {
                markers.push({
                    time: bar.date,
                    position: 'aboveBar',
                    color: '#f59e0b',
                    shape: 'circle',
                });
            }

            // Breakout: Close > Highest High of past 10 bars AND Volume expansion (Vol >= 1.4 * 50-day average Volume)
            const prevHighs = [];
            for (let k = Math.max(0, i - 10); k < i; k++) {
                prevHighs.push(rawData[k].high);
            }
            const highestHighOfPreceding = Math.max(...prevHighs);

            const volValues = [];
            for (let k = Math.max(0, i - 50); k < i; k++) {
                volValues.push(rawData[k].volume);
            }
            const avgVol = volValues.reduce((sumVal, v) => sumVal + v, 0) / volValues.length;

            if (bar.close > highestHighOfPreceding && bar.volume >= avgVol * 1.4) {
                markers.push({
                    time: bar.date,
                    position: 'belowBar',
                    color: '#10b981',
                    shape: 'arrowUp',
                });
            }
        }
    }

    // Add custom candlestick patterns on the last bar
    if (rawData.length > 0) {
        const lastBar = rawData[rawData.length - 1];
        Object.entries(candlestickPatterns).forEach(([patternName, value]) => {
            if (patternName === "Hammer" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'belowBar',
                    color: '#10b981',
                    shape: 'arrowUp',
                    text: 'Hammer 🔨',
                });
            }
            if (patternName === "Shooting Star" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'aboveBar',
                    color: '#ef4444',
                    shape: 'arrowDown',
                    text: 'Shooting Star 🌠',
                });
            }
            if (patternName === "Morning Star" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'belowBar',
                    color: '#10b981',
                    shape: 'arrowUp',
                    text: 'Morning Star 🌅',
                });
            }
            if (patternName === "Evening Star" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'aboveBar',
                    color: '#ef4444',
                    shape: 'arrowDown',
                    text: 'Evening Star 🌌',
                });
            }
            if (patternName === "Engulfing") {
                if (value > 0) {
                    markers.push({
                        time: lastBar.date,
                        position: 'belowBar',
                        color: '#10b981',
                        shape: 'arrowUp',
                        text: 'Bullish Engulfing 🟢',
                    });
                } else if (value < 0) {
                    markers.push({
                        time: lastBar.date,
                        position: 'aboveBar',
                        color: '#ef4444',
                        shape: 'arrowDown',
                        text: 'Bearish Engulfing 🔴',
                    });
                }
            }
            if (patternName === "Doji" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'aboveBar',
                    color: '#cbd5e1',
                    shape: 'circle',
                    text: 'Doji ⚖️',
                });
            }
        });

        // Add primary setup name if not Continuation
        if (window.currentTradeStock && window.currentTradeStock.pattern_name && window.currentTradeStock.pattern_name !== "Trend Continuation") {
            markers.push({
                time: lastBar.date,
                position: 'belowBar',
                color: '#fbbf24',
                shape: 'arrowUp',
                text: window.currentTradeStock.pattern_name,
            });
        }
    }

    LightweightCharts.createSeriesMarkers(candleSeries, markers);

    // Zoom view by default to focus on the last 120 bars + forecast bars
    if (rawData && rawData.length > 0) {
        const totalBars = rawData.length;
        const startIdx = Math.max(0, totalBars - 120);
        const startBarDate = rawData[startIdx].date;
        const endBarDate = (forecastData && forecastData.length > 0) ? forecastData[forecastData.length - 1].date : rawData[totalBars - 1].date;
        
        chart.timeScale().setVisibleRange({
            from: startBarDate,
            to: endBarDate
        });
    }

    // Auto Resize Support
    const resizeObserver = new ResizeObserver(entries => {
        if (entries.length === 0 || !entries[0].contentRect) return;
        const { width, height } = entries[0].contentRect;
        chart.resize(width, height);
    });
    resizeObserver.observe(container);
    container.resizeObserver = resizeObserver;
}

/**
 * Closes the full screen chart overlay modal and destroys the activeOverlayChart instance.
 */
function closeChartOverlay() {
    const modal = document.getElementById('chart-overlay-modal');
    if (modal) modal.classList.add('hidden');
    if (activeOverlayChart) {
        try {
            activeOverlayChart.remove();
        } catch (e) {
            console.error("Error removing overlay chart:", e);
        }
        activeOverlayChart = null;
    }
}

/**
 * Renders an expanded TradingView chart inside the modal overlay.
 * @param {string} containerId - Target container ID.
 * @param {Object[]} rawData - Historical chart data bars.
 * @param {Object[]} [forecastData=[]] - Optional forecasted price bars.
 */
function createOverlayChart(containerId, rawData, forecastData = [], candlestickPatterns = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (activeOverlayChart) {
        try {
            activeOverlayChart.remove();
        } catch (e) {
            console.error("Error removing overlay chart:", e);
        }
        activeOverlayChart = null;
    }

    const theme = document.body.getAttribute('data-theme') || 'dark';
    const themeOpts = getChartThemeOptions(theme);

    // Initialize Chart
    const chart = LightweightCharts.createChart(container, {
        width: container.clientWidth || 800,
        height: 400,
        layout: themeOpts.layout,
        grid: themeOpts.grid,
        crosshair: themeOpts.crosshair,
        timeScale: {
            borderVisible: true,
            timeVisible: true,
            secondsVisible: false,
        },
        rightPriceScale: {
            borderVisible: true,
            scaleMargins: {
                top: 0.1,
                bottom: 0.25, // room for volume at bottom
            },
        },
    });

    activeOverlayChart = chart;

    // 1. Candlestick Series
    const candleSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
        upColor: '#10b981',
        downColor: '#ef4444',
        borderVisible: false,
        wickUpColor: '#10b981',
        wickDownColor: '#ef4444',
    });

    const formattedCandles = rawData.map(d => ({
        time: d.date,
        open: d.open,
        high: d.high,
        low: d.low,
        close: d.close,
    }));
    candleSeries.setData(formattedCandles);

    // 1b. Forecast Candlestick Series & Path
    if (forecastData && forecastData.length > 0) {
        const forecastSeries = chart.addSeries(LightweightCharts.CandlestickSeries, {
            upColor: 'rgba(168, 85, 247, 0.45)', // soft transparent purple
            downColor: 'rgba(236, 72, 153, 0.45)', // soft transparent pink/crimson
            borderUpColor: 'rgba(168, 85, 247, 0.7)',
            borderDownColor: 'rgba(236, 72, 153, 0.7)',
            wickUpColor: 'rgba(168, 85, 247, 0.7)',
            wickDownColor: 'rgba(236, 72, 153, 0.7)',
            priceLineVisible: false,
            lastValueVisible: false,
        });

        const formattedForecast = forecastData.map(d => ({
            time: d.date,
            open: d.open,
            high: d.high,
            low: d.low,
            close: d.close,
        }));
        forecastSeries.setData(formattedForecast);

        // Path Series (Connecting line)
        const pathSeries = chart.addSeries(LightweightCharts.LineSeries, {
            color: '#a855f7',
            lineWidth: 2,
            lineStyle: LightweightCharts.LineStyle.Dashed,
            priceLineVisible: false,
            lastValueVisible: false,
        });

        const pathData = [
            { time: rawData[rawData.length - 1].date, value: rawData[rawData.length - 1].close }
        ].concat(forecastData.map(d => ({
            time: d.date,
            value: d.close,
        })));
        pathSeries.setData(pathData);
    }

    // 2. Volume Series Overlay
    const volumeSeries = chart.addSeries(LightweightCharts.HistogramSeries, {
        color: '#26a69a',
        priceFormat: {
            type: 'volume',
        },
        priceScaleId: '', // overlay
        scaleMargins: {
            top: 0.8, // lower 20%
            bottom: 0,
        },
    });

    const formattedVolume = rawData.map(d => {
        const isUp = d.close >= d.open;
        return {
            time: d.date,
            value: d.volume,
            color: isUp ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)',
        };
    });
    volumeSeries.setData(formattedVolume);

    // 3. Line Series for SMAs
    const sma10Data = calculateSMA(rawData, 10);
    const sma21Data = calculateSMA(rawData, 21);
    const sma50Data = calculateSMA(rawData, 50);

    const sma10Series = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#fbbf24', // Amber/Yellow
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
    });
    sma10Series.setData(sma10Data);

    const sma21Series = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#06b6d4', // Cyan
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
    });
    sma21Series.setData(sma21Data);

    const sma50Series = chart.addSeries(LightweightCharts.LineSeries, {
        color: '#a855f7', // Purple
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
    });
    sma50Series.setData(sma50Data);

    // 4. Markers for Inside Bars and Breakouts
    const markers = [];
    for (let i = 0; i < rawData.length; i++) {
        const bar = rawData[i];
        if (i > 0) {
            const prevBar = rawData[i - 1];
            
            // Inside Bar
            if (bar.high <= prevBar.high && bar.low >= prevBar.low) {
                markers.push({
                    time: bar.date,
                    position: 'aboveBar',
                    color: '#f59e0b',
                    shape: 'circle',
                });
            }

            // Breakout
            const prevHighs = [];
            for (let k = Math.max(0, i - 10); k < i; k++) {
                prevHighs.push(rawData[k].high);
            }
            const highestHighOfPreceding = Math.max(...prevHighs);

            const volValues = [];
            for (let k = Math.max(0, i - 50); k < i; k++) {
                volValues.push(rawData[k].volume);
            }
            const avgVol = volValues.reduce((sumVal, v) => sumVal + v, 0) / volValues.length;

            if (bar.close > highestHighOfPreceding && bar.volume >= avgVol * 1.4) {
                markers.push({
                    time: bar.date,
                    position: 'belowBar',
                    color: '#10b981',
                    shape: 'arrowUp',
                });
            }
        }
    }

    // Add custom candlestick patterns on the last bar
    if (rawData.length > 0) {
        const lastBar = rawData[rawData.length - 1];
        Object.entries(candlestickPatterns).forEach(([patternName, value]) => {
            if (patternName === "Hammer" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'belowBar',
                    color: '#10b981',
                    shape: 'arrowUp',
                    text: 'Hammer 🔨',
                });
            }
            if (patternName === "Shooting Star" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'aboveBar',
                    color: '#ef4444',
                    shape: 'arrowDown',
                    text: 'Shooting Star 🌠',
                });
            }
            if (patternName === "Morning Star" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'belowBar',
                    color: '#10b981',
                    shape: 'arrowUp',
                    text: 'Morning Star 🌅',
                });
            }
            if (patternName === "Evening Star" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'aboveBar',
                    color: '#ef4444',
                    shape: 'arrowDown',
                    text: 'Evening Star 🌌',
                });
            }
            if (patternName === "Engulfing") {
                if (value > 0) {
                    markers.push({
                        time: lastBar.date,
                        position: 'belowBar',
                        color: '#10b981',
                        shape: 'arrowUp',
                        text: 'Bullish Engulfing 🟢',
                    });
                } else if (value < 0) {
                    markers.push({
                        time: lastBar.date,
                        position: 'aboveBar',
                        color: '#ef4444',
                        shape: 'arrowDown',
                        text: 'Bearish Engulfing 🔴',
                    });
                }
            }
            if (patternName === "Doji" && value > 0) {
                markers.push({
                    time: lastBar.date,
                    position: 'aboveBar',
                    color: '#cbd5e1',
                    shape: 'circle',
                    text: 'Doji ⚖️',
                });
            }
        });

        // Add primary setup name if not Continuation
        if (window.currentTradeStock && window.currentTradeStock.pattern_name && window.currentTradeStock.pattern_name !== "Trend Continuation") {
            markers.push({
                time: lastBar.date,
                position: 'belowBar',
                color: '#fbbf24',
                shape: 'arrowUp',
                text: window.currentTradeStock.pattern_name,
            });
        }
    }

    LightweightCharts.createSeriesMarkers(candleSeries, markers);

    // Zoom view by default to focus on the last 120 bars + forecast bars
    if (rawData && rawData.length > 0) {
        const totalBars = rawData.length;
        const startIdx = Math.max(0, totalBars - 120);
        const startBarDate = rawData[startIdx].date;
        const endBarDate = (forecastData && forecastData.length > 0) ? forecastData[forecastData.length - 1].date : rawData[totalBars - 1].date;
        
        chart.timeScale().setVisibleRange({
            from: startBarDate,
            to: endBarDate
        });
    }

    // Auto Resize Support
    const resizeObserver = new ResizeObserver(entries => {
        if (entries.length === 0 || !entries[0].contentRect) return;
        const { width, height } = entries[0].contentRect;
        chart.resize(width, height);
    });
    resizeObserver.observe(container);
    container.resizeObserver = resizeObserver;
}

