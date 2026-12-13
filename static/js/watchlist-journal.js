// MomentumScan Watchlist, Market Intelligence & Trade Journal Module
function fetchWatchlistFromBackend() {
    fetch('/api/watchlist')
        .then(res => res.json())
        .then(data => {
            const sectionsList = (data && data.success && Array.isArray(data.data)) ? data.data : (Array.isArray(data) ? data : null);
            if (sectionsList) {
                const savedOrder = safeStorage.getItem('tv_watchlist_sections_order');
                if (savedOrder) {
                    try {
                        const orderArray = JSON.parse(savedOrder);
                        sectionsList.sort((a, b) => {
                            const idxA = orderArray.indexOf(a.id);
                            const idxB = orderArray.indexOf(b.id);
                            if (idxA === -1 && idxB === -1) return 0;
                            if (idxA === -1) return 1;
                            if (idxB === -1) return -1;
                            return idxA - idxB;
                        });
                    } catch (e) {}
                }
                
                // Map the sections list to include 'stocks' key for frontend compatibility
                watchlistSections = sectionsList.map(sec => ({
                    id: sec.id,
                    name: sec.name,
                    stocks: sec.stocks || sec.items || [],
                    collapsed: sec.collapsed || false
                }));
                
                if (watchlistSections.length === 0) {
                    const defaultId = 'sec-main';
                    watchlistSections = [{
                        id: defaultId,
                        name: 'Main Watchlist',
                        stocks: [],
                        collapsed: false
                    }];
                    fetch('/api/watchlist/sections', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id: defaultId, name: 'Main Watchlist' })
                    });
                }
                syncWatchlistStocksFlat();
                renderWatchlist();
                renderAnnouncements();
                if (typeof renderDashboardWatchlistPulse === 'function') renderDashboardWatchlistPulse();
                
                isWatchlistLoaded = true;
                const btnKronosBatchSort = document.getElementById('btn-kronos-batch-sort');
                if (btnKronosBatchSort) {
                    btnKronosBatchSort.disabled = false;
                }
            } else {
                console.error("Invalid watchlist data format received from server:", data);
            }
        })
        .catch(err => {
            console.error("Error loading watchlist from backend:", err);
        });
}

function fetchJournalFromBackend() {
    fetch('/api/journal')
        .then(res => res.json())
        .then(data => {
            const entries = Array.isArray(data) ? data : (data && data.success && Array.isArray(data.data) ? data.data : null);
            if (entries) {
                journalData = entries;
                renderJournal();
                if (typeof renderDashboardWatchlistPulse === 'function') renderDashboardWatchlistPulse();
            }
        })
        .catch(err => console.error("Error loading journal from backend:", err));
}

function initWatchlist() {
    // Check if migration to SQLite backend is complete
    const migrationComplete = safeStorage.getItem('tv_migration_complete');
    if (!migrationComplete) {
        const legacySections = safeStorage.getItem('tv_watchlist_sections');
        const legacyJournal = safeStorage.getItem('tvTradeJournal');
        
        if (legacySections || legacyJournal) {
            const payload = {
                watchlist_sections: legacySections ? JSON.parse(legacySections) : [],
                journal: legacyJournal ? JSON.parse(legacyJournal) : []
            };
            
            fetch('/api/migrate-local-data', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            })
            .then(res => res.json())
            .then(resData => {
                if (resData.success) {
                    safeStorage.setItem('tv_migration_complete', 'true');
                    safeStorage.removeItem('tv_watchlist_sections');
                    safeStorage.removeItem('tv_watchlist_stocks');
                    safeStorage.removeItem('tvTradeJournal');
                    console.log("Migration of watchlists and journals to SQLite database complete.");
                }
                fetchWatchlistFromBackend();
                fetchJournalFromBackend();
            })
            .catch(err => {
                console.error("Migration error:", err);
                fetchWatchlistFromBackend();
                fetchJournalFromBackend();
            });
        } else {
            safeStorage.setItem('tv_migration_complete', 'true');
            fetchWatchlistFromBackend();
            fetchJournalFromBackend();
        }
    } else {
        fetchWatchlistFromBackend();
        fetchJournalFromBackend();
    }
    
    // Setup manual add button toggles
    const btnAddWatchlistManual = document.getElementById('btn-add-watchlist-manual');
    const watchlistAddBox = document.getElementById('watchlist-add-box');
    const btnSubmitWatchlistManual = document.getElementById('btn-submit-watchlist-manual');
    const watchlistManualInput = document.getElementById('watchlist-manual-input');
    
    if (btnAddWatchlistManual && watchlistAddBox) {
        btnAddWatchlistManual.addEventListener('click', (e) => {
            e.stopPropagation();
            watchlistAddBox.classList.toggle('hidden');
            if (!watchlistAddBox.classList.contains('hidden')) {
                watchlistManualInput.focus();
            }
        });
    }

    // Toggle AI columns button
    const btnKronosColumnToggle = document.getElementById('btn-kronos-column-toggle');
    if (btnKronosColumnToggle) {
        btnKronosColumnToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            showWatchlistKronosColumns = !showWatchlistKronosColumns;
            btnKronosColumnToggle.style.color = showWatchlistKronosColumns ? '#f59e0b' : 'var(--color-text-secondary)';
            renderWatchlist();
        });
    }

    // Kronos batch sort button
    const btnKronosBatchSort = document.getElementById('btn-kronos-batch-sort');
    if (btnKronosBatchSort) {
        if (!isWatchlistLoaded) {
            btnKronosBatchSort.disabled = true;
        }
        btnKronosBatchSort.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (isKronosBatchSorting) return;

            const now = Date.now();
            if (now - lastKronosSortTime < KRONOS_SORT_COOLDOWN_MS) {
                const remainingSecs = Math.ceil((KRONOS_SORT_COOLDOWN_MS - (now - lastKronosSortTime)) / 1000);
                const mins = Math.floor(remainingSecs / 60);
                const secs = remainingSecs % 60;
                if (typeof showToast === 'function') {
                    showToast(`Sort is on cooldown. Please wait ${mins}m ${secs}s before running again.`, "info");
                }
                return;
            }

            // 1. Immediately disable and set loading state to prevent double clicks
            btnKronosBatchSort.disabled = true;
            isKronosBatchSorting = true;
            showWatchlistKronosColumns = true;
            
            if (btnKronosColumnToggle) btnKronosColumnToggle.style.color = '#f59e0b';
            
            const originalSortBtnHtml = btnKronosBatchSort.innerHTML;
            btnKronosBatchSort.innerHTML = `<span class="btn-spinner"></span>`;
            
            renderWatchlist();

            try {
                const response = await fetch(`/api/watchlist/kronos-ranking?pred_len=${KRONOS_FORECAST_HORIZON}`);
                if (!response.ok) {
                    throw new Error(`Failed to fetch rankings: ${response.statusText}`);
                }
                const data = await response.json();
                
                if (data && data.sections) {
                    lastKronosSortTime = Date.now();
                    if (data.partial && typeof showToast === 'function') {
                        showToast(`Sort completed: ${data.missing_count} tickers timed out and moved to the bottom.`, "warning");
                    }
                    
                    // Reset stale rankings ONLY now, upon successful response
                    watchlistKronosRankings = {};
                    
                    data.sections.forEach(sec => {
                        sec.rankings.forEach(r => {
                            watchlistKronosRankings[r.ticker] = {
                                rank: r.rank,
                                predicted_return_pct: r.predicted_return_pct,
                                ai_forecast_bias: r.ai_forecast_bias,
                                ai_confidence_score: r.ai_confidence_score,
                                cache_hit: r.cache_hit
                            };
                        });

                        const section = watchlistSections.find(s => s.id === sec.id);
                        if (section && sec.rankings.length > 0) {
                            const apiOrder = sec.rankings.map(r => r.ticker);
                            const remaining = section.stocks.filter(s => !apiOrder.includes(s));
                            section.stocks = [...apiOrder, ...remaining];
                        }
                    });

                    // Trigger Smart Alert Engine for Kronos forecast spikes
                    if (typeof AlertEngine !== 'undefined') {
                        const wlSymbols = new Set((watchlistStocks || []).map(s => s.split(':').pop().toUpperCase()));
                        AlertEngine.checkKronosSpikes(watchlistKronosRankings, wlSymbols);
                    }

                    const saveFunc = window.saveWatchlistSections || (typeof saveWatchlistSections === 'function' ? saveWatchlistSections : null);
                    if (saveFunc) {
                        saveFunc(true);
                    } else {
                        throw new Error('[Kronos Sort] saveWatchlistSections is not defined');
                    }
                    
                    // Show last sorted timestamp suggestion
                    const lastSortedEl = document.getElementById('kronos-last-sorted');
                    if (lastSortedEl) {
                        const now = new Date();
                        const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                        lastSortedEl.textContent = `Last sorted: ${timeStr}`;
                        lastSortedEl.style.display = 'block';
                    }
                }
            } catch (err) {
                console.error("Kronos batch sorting error:", err);
                // Reset visual state so user knows the sort failed
                showWatchlistKronosColumns = false;
                if (btnKronosColumnToggle) {
                    btnKronosColumnToggle.style.color = 'var(--color-text-secondary)';
                }
                // Use inline toast/error badge instead of blocking alert()
                const errBadge = document.getElementById('kronos-sort-error-badge');
                if (errBadge) {
                    errBadge.textContent = 'Sort failed — retry';
                    errBadge.style.display = 'inline';
                    setTimeout(() => { errBadge.style.display = 'none'; }, 4000);
                } else {
                    showToast("Kronos sort failed: " + err.message, 'error');
                }
            } finally {
                isKronosBatchSorting = false;
                btnKronosBatchSort.disabled = false;
                btnKronosBatchSort.innerHTML = originalSortBtnHtml;
                renderWatchlist();
            }
        });
    }
    
    if (btnSubmitWatchlistManual) {
        btnSubmitWatchlistManual.addEventListener('click', () => {
            submitManualWatchlist();
        });
    }
    
    if (watchlistManualInput) {
        watchlistManualInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                submitManualWatchlist();
            }
        });
    }
    
    // Setup global Add Section controls
    const btnAddSectionGlobal = document.getElementById('btn-add-section-global');
    const globalAddSectionBox = document.getElementById('global-add-section-box');
    const btnSubmitGlobalSection = document.getElementById('btn-submit-global-section');
    const globalAddSectionInput = document.getElementById('global-add-section-input');
    
    if (btnAddSectionGlobal && globalAddSectionBox) {
        btnAddSectionGlobal.addEventListener('click', (e) => {
            e.stopPropagation();
            globalAddSectionBox.classList.toggle('hidden');
            if (!globalAddSectionBox.classList.contains('hidden')) {
                globalAddSectionInput.focus();
            }
        });
    }
    
    if (btnSubmitGlobalSection) {
        btnSubmitGlobalSection.addEventListener('click', () => {
            submitGlobalSection();
        });
    }
    
    if (globalAddSectionInput) {
        globalAddSectionInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                submitGlobalSection();
            }
        });
    }
    
    // News filter select listener
    const newsFilterSelect = document.getElementById('news-filter-select');
    if (newsFilterSelect) {
        newsFilterSelect.addEventListener('change', (e) => {
            activeNewsFilter = e.target.value;
            renderAnnouncements();
        });
    }

    // Close any floating popup menu on body click
    document.addEventListener('click', () => {
        const menu = document.getElementById('screener-add-to-section-menu');
        if (menu) {
            menu.remove();
        }
    });
} // Closing initWatchlist

function normalizeBias(rawBias) {
    if (!rawBias) return 'Sideways Consolidation';
    const lower = rawBias.toLowerCase();
    if (lower.includes('breakout')) return 'Strong Breakout';
    if (lower.includes('bullish') || lower.includes('continuation')) return 'Bullish Continuation';
    if (lower.includes('downtrend') || lower.includes('strong downtrend') || lower.includes('strong down')) return 'Strong Downtrend';
    if (lower.includes('bearish') || lower.includes('pressure')) return 'Bearish Pressure';
    return 'Sideways Consolidation';
}

async function saveWatchlistSections(force = false) {
    if (!isWatchlistLoaded) {
        console.warn('[Watchlist Save] Save skipped: Watchlist not loaded.');
        return;
    }
    if (isKronosBatchSorting && !force) {
        console.warn('[Watchlist Save] Save skipped: Kronos sort in progress.');
        return;
    }
    const order = watchlistSections.map(s => s.id);
    safeStorage.setItem('tv_watchlist_sections_order', JSON.stringify(order));
    syncWatchlistStocksFlat();
    
    try {
        await fetch('/api/watchlist/sections/reorder', {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ order })
        });
    } catch (err) {
        console.error('[Watchlist Sync] Failed to save section order to backend database:', err);
    }

    // Persist stock order per section to backend
    watchlistSections.forEach(sec => {
        if (sec.stocks && Array.isArray(sec.stocks)) {
            fetch(`/api/watchlist/sections/${sec.id}/reorder`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ stocks: sec.stocks })
            }).catch(err => console.error(`[WL] Failed to persist order for section ${sec.id}:`, err));
        }
    });
}
window.saveWatchlistSections = saveWatchlistSections;

function syncWatchlistStocksFlat() {
    const allSyms = new Set();
    watchlistSections.forEach(sec => {
        if (sec.stocks && Array.isArray(sec.stocks)) {
            sec.stocks.forEach(sym => allSyms.add(sym.toUpperCase()));
        }
    });
    watchlistStocks = Array.from(allSyms);
    safeStorage.setItem('tv_watchlist_stocks', JSON.stringify(watchlistStocks));
}

function safeExternalUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '#';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '#';
    try {
        const parsed = new URL(trimmed, window.location.origin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return parsed.href;
        }
    } catch (_) {
        return '#';
    }
    return '#';
}

function openSafeExternalUrl(rawUrl) {
    const safeUrl = safeExternalUrl(rawUrl);
    if (safeUrl && safeUrl !== '#') {
        window.open(safeUrl, '_blank', 'noopener,noreferrer');
    }
}
window.openSafeExternalUrl = openSafeExternalUrl;

function resolveLiveStockPrice(ticker) {
    if (!ticker) return null;
    const upper = String(ticker).trim().toUpperCase();
    const wlStock = (typeof watchlistDataMap !== 'undefined' && watchlistDataMap) ? watchlistDataMap[upper] : null;
    if (wlStock && wlStock.close != null && Number.isFinite(Number(wlStock.close))) {
        return Number(wlStock.close);
    }
    const scanStock = (Array.isArray(stocksData) ? stocksData.find(s => (s.clean_ticker || '').toUpperCase() === upper) : null);
    if (scanStock && scanStock.close != null && Number.isFinite(Number(scanStock.close))) {
        return Number(scanStock.close);
    }
    return null;
}

window._watchlistSearchQuery = '';
window.setWatchlistSearchQuery = function(q) {
    window._watchlistSearchQuery = (q || '').trim().toUpperCase();
    renderWatchlist();
};

function submitGlobalSection() {
    const input = document.getElementById('global-add-section-input');
    if (!input) return;
    const name = input.value.trim();
    if (!name) return;
    
    const newSecId = 'sec-' + Date.now();
    const newSec = {
        id: newSecId,
        name: name,
        stocks: [],
        collapsed: false
    };
    
    fetch('/api/watchlist/sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: newSecId, name: name })
    })
    .then(res => res.json())
    .then(resData => {
        if (resData.success) {
            watchlistSections.push(newSec);
            saveWatchlistSections();
            renderWatchlist();
            showToast(`Section "${name}" created.`, 'success');
        } else {
            showToast("Failed to create section: " + (resData.error || 'Unknown error'), 'error');
        }
    })
    .catch(err => {
        console.error("Error creating section:", err);
        showToast("Error creating watchlist section.", 'error');
    });
    
    input.value = '';
    const box = document.getElementById('global-add-section-box');
    if (box) box.classList.add('hidden');
}

function deleteSection(sectionId, triggerBtn = null) {
    const sec = watchlistSections.find(s => s.id === sectionId);
    if (!sec) return;

    const btn = triggerBtn || document.querySelector(`.watchlist-section-card[data-section-id="${sectionId}"] .btn-del-section`);
    if (btn && !btn.classList.contains('confirming')) {
        btn.classList.add('confirming');
        btn.title = 'Click again within 3s to confirm deleting section';
        showToast(`Click delete again to remove section "${sec.name}".`, 'info');
        setTimeout(() => {
            if (btn.isConnected) {
                btn.classList.remove('confirming');
                btn.title = 'Delete Section';
            }
        }, 3000);
        return;
    }
    if (btn) btn.classList.remove('confirming');

    fetch(`/api/watchlist/sections/${sectionId}`, {
        method: 'DELETE'
    })
    .then(res => res.json())
    .then(resData => {
        if (resData.success) {
            watchlistSections = watchlistSections.filter(s => s.id !== sectionId);
            if (watchlistSections.length === 0) {
                const defaultId = 'sec-main';
                const defaultSec = {
                    id: defaultId,
                    name: 'Main Watchlist',
                    stocks: [],
                    collapsed: false
                };
                fetch('/api/watchlist/sections', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: defaultId, name: 'Main Watchlist' })
                })
                .then(r => r.json())
                .then(d => {
                    if (d.success) {
                        watchlistSections.push(defaultSec);
                        saveWatchlistSections();
                        renderWatchlist();
                        renderAnnouncements();
                    }
                });
            } else {
                saveWatchlistSections();
                renderWatchlist();
                renderAnnouncements();
            }
            showToast(`Removed section "${sec.name}".`, 'info');
        } else {
            showToast("Failed to delete section: " + (resData.error || 'Unknown error'), 'error');
        }
    })
    .catch(err => {
        console.error("Error deleting section:", err);
        showToast("Error deleting section.", 'error');
    });
}

function moveSection(sectionId, direction) {
    if (!isWatchlistLoaded || isKronosBatchSorting) return;
    const index = watchlistSections.findIndex(s => s.id === sectionId);
    if (index === -1) return;
    
    if (direction === 'up' && index > 0) {
        const temp = watchlistSections[index];
        watchlistSections[index] = watchlistSections[index - 1];
        watchlistSections[index - 1] = temp;
    } else if (direction === 'down' && index < watchlistSections.length - 1) {
        const temp = watchlistSections[index];
        watchlistSections[index] = watchlistSections[index + 1];
        watchlistSections[index + 1] = temp;
    } else {
        return;
    }
    
    saveWatchlistSections();
    renderWatchlist();
}

function toggleSectionCollapse(sectionId, event) {
    if (event.target.closest('.section-actions') || event.target.closest('.section-add-box') || event.target.closest('input')) {
        return;
    }
    
    const sec = watchlistSections.find(s => s.id === sectionId);
    if (sec) {
        sec.collapsed = !sec.collapsed;
        saveWatchlistSections();
        renderWatchlist();
    }
}

function startRenameSection(sectionId, element) {
    const sec = watchlistSections.find(s => s.id === sectionId);
    if (!sec) return;
    
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'section-name-input';
    input.value = sec.name;
    
    element.replaceWith(input);
    input.focus();
    input.select();
    
    let finished = false;
    const saveRename = () => {
        if (finished) return;
        finished = true;
        const newName = input.value.trim();
        if (newName && newName !== sec.name) {
            fetch(`/api/watchlist/sections/${sectionId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newName })
            })
            .then(res => res.json())
            .then(resData => {
                if (resData.success) {
                    sec.name = newName;
                    saveWatchlistSections();
                    renderWatchlist();
                } else {
                    showToast("Failed to rename section: " + (resData.error || 'Unknown error'), 'error');
                    renderWatchlist();
                }
            })
            .catch(err => {
                console.error("Error renaming section:", err);
                renderWatchlist();
            });
        } else {
            renderWatchlist();
        }
    };
    
    input.addEventListener('blur', saveRename);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            saveRename();
        } else if (e.key === 'Escape') {
            finished = true;
            renderWatchlist();
        }
    });
}

function submitManualWatchlist() {
    const input = document.getElementById('watchlist-manual-input');
    if (!input) return;
    const ticker = input.value.trim().toUpperCase();
    if (!ticker) return;
    
    // Add to first section by default
    if (watchlistSections.length > 0) {
        addStockToSection(watchlistSections[0].id, ticker);
    }
    input.value = '';
    document.getElementById('watchlist-add-box').classList.add('hidden');
}

function addToWatchlist(ticker, event) {
    if (watchlistSections.length === 1) {
        addStockToSection(watchlistSections[0].id, ticker);
        return;
    }
    showAddToSectionMenu(ticker, event);
}

function showAddToSectionMenu(ticker, event) {
    const existingMenu = document.getElementById('screener-add-to-section-menu');
    if (existingMenu) existingMenu.remove();
    
    const menu = document.createElement('div');
    menu.id = 'screener-add-to-section-menu';
    menu.className = 'floating-add-menu glass-panel';
    
    const posX = event.clientX + window.scrollX;
    const posY = event.clientY + window.scrollY;
    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
    
    const safeTicker = escapeHtml(ticker);
    let html = `<div class="floating-menu-header">Add ${safeTicker} to:</div>`;
    watchlistSections.forEach(sec => {
        const safeSecId = escapeHtml(sec.id);
        html += `
            <div class="floating-menu-item" onclick="event.stopPropagation(); addStockToSection('${safeSecId}', '${safeTicker}'); document.getElementById('screener-add-to-section-menu').remove();">
                <span>${escapeHtml(sec.name)}</span>
                <span class="floating-menu-item-count">${sec.stocks.length}</span>
            </div>
        `;
    });
    menu.innerHTML = html;
    
    document.body.appendChild(menu);
    event.stopPropagation();
}

function addStockToSection(sectionId, ticker) {
    ticker = ticker.toUpperCase().trim();
    const sec = watchlistSections.find(s => s.id === sectionId);
    if (!sec) return;
    
    if (sec.stocks.includes(ticker)) {
        showToast(`${ticker} is already in this section.`, 'info');
        return;
    }
    
    const currentFlat = Array.from(new Set(watchlistSections.flatMap(s => s.stocks)));
    if (currentFlat.length >= 50 && !currentFlat.includes(ticker)) {
        showToast("Watchlist limit reached. You can add up to 50 unique stocks across all sections.", 'error');
        return;
    }
    
    fetch('/api/watchlist/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ section_id: sectionId, ticker: ticker })
    })
    .then(res => res.json())
    .then(resData => {
        if (resData.success) {
            sec.stocks.push(ticker);
            sec.collapsed = false;
            saveWatchlistSections();
            renderWatchlist();
            selectWatchlistStock(ticker);
            fetchWatchlistSingle(ticker);
            renderAnnouncements();
            showToast(`Successfully added ${ticker} to section "${sec.name}"!`, 'success');
        } else {
            showToast("Failed to add stock: " + (resData.error || 'Unknown error'), 'error');
        }
    })
    .catch(err => {
        console.error("Error adding stock to watchlist:", err);
        showToast("Error adding stock to watchlist.", 'error');
    });
}

function removeStockFromSection(sectionId, ticker) {
    const e = window.event;
    if (e && e.stopPropagation) {
        e.stopPropagation();
    }
    
    const sec = watchlistSections.find(s => s.id === sectionId);
    if (!sec) return;

    // Save scroll position of the watchlist panel before any DOM changes
    const wlPanel = document.getElementById('watchlist-sections');
    const savedScrollTop = wlPanel ? wlPanel.closest('.watchlist-scroll-area, .watchlist-body, [id="watchlist-sections"]')?.scrollTop ?? 0 : 0;
    const wlContainer = wlPanel ? wlPanel.parentElement : null;
    const containerScrollTop = wlContainer ? wlContainer.scrollTop : 0;
    
    // Save horizontal scroll position of the specific section list
    const secListDiv = document.querySelector(`.watchlist-section-card[data-section-id="${sectionId}"] .section-stocks-list`);
    const savedScrollLeft = secListDiv ? secListDiv.scrollLeft : 0;
    
    fetch('/api/watchlist/items', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ section_id: sectionId, ticker: ticker })
    })
    .then(res => res.json())
    .then(resData => {
        if (resData.success) {
            const originalLength = sec.stocks.length;
            sec.stocks = sec.stocks.filter(s => s.toUpperCase() !== ticker.toUpperCase());
            
            if (sec.stocks.length !== originalLength) {
                saveWatchlistSections();
                
                const row = document.querySelector(`.watchlist-row[data-symbol="${ticker}"][data-section-id="${sectionId}"]`);
                const doRender = () => {
                    renderWatchlist();
                    // Restore vertical and horizontal scroll positions after DOM layout is recalculated
                    setTimeout(() => {
                        const container = document.getElementById('watchlist-list-container');
                        if (container) container.scrollTop = containerScrollTop;
                        
                        const targetSecListDiv = document.querySelector(`.watchlist-section-card[data-section-id="${sectionId}"] .section-stocks-list`);
                        if (targetSecListDiv) targetSecListDiv.scrollLeft = savedScrollLeft;
                    }, 0);
                };
                if (row) {
                    row.style.transition = 'all 0.25s ease';
                    row.style.opacity = '0';
                    row.style.transform = 'translateX(20px)';
                    setTimeout(doRender, 250);
                } else {
                    doRender();
                }
                
                if (activeNewsFilter === ticker) {
                    resetWatchlistDetails();
                } else {
                    renderAnnouncements();
                }
            }
        } else {
            showToast("Failed to remove stock: " + (resData.error || 'Unknown error'), 'error');
        }
    })
    .catch(err => {
        console.error("Error removing stock from watchlist:", err);
        showToast("Error removing stock from watchlist.", 'error');
    });
}

async function updateWatchlistData() {
    if (watchlistStocks.length === 0) {
        renderWatchlist();
        renderAnnouncements();
        return;
    }

    const refreshBtn = document.getElementById('btn-refresh-watchlist');
    if (refreshBtn) {
        refreshBtn.disabled = true;
        refreshBtn.classList.add('spin-active');
    }

    try {
        const response = await fetch('/api/fetch_symbols', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ symbols: watchlistStocks })
        });
        
        if (response.ok) {
            const result = await response.json();
            const fetchedStocks = result.stocks || [];
            
            watchlistDataMap = {};
            fetchedStocks.forEach(stock => {
                applyImsSectorAdjustment(stock);
                watchlistDataMap[stock.clean_ticker] = stock;
            });
        }
    } catch (e) {
        console.error("Error fetching watchlist data:", e);
        showToast("Failed to refresh Watchlist prices.", 'error');
    } finally {
        if (refreshBtn) {
            refreshBtn.disabled = false;
            refreshBtn.classList.remove('spin-active');
        }
    }
    
    renderWatchlist();
    renderAnnouncements();
    if (typeof window.renderJournal === 'function') window.renderJournal();
    if (typeof renderDashboardWatchlistPulse === 'function') renderDashboardWatchlistPulse();
}
window.updateWatchlistData = updateWatchlistData;

function formatVolume(vol) {
    if (vol === undefined || vol === null) return '-';
    vol = parseFloat(vol);
    if (vol >= 1000000) {
        return (vol / 1000000).toFixed(2) + 'M';
    }
    if (vol >= 1000) {
        return (vol / 1000).toFixed(2) + 'K';
    }
    return vol.toString();
}

function buildWatchlistKronosCells(symbol) {
    let rankHtml = '<td class="watchlist-cell-center" style="color:var(--color-text-muted); font-size:0.7rem;">—</td>';
    let aiReturnHtml = '<td class="watchlist-cell-right" style="color:var(--color-text-muted); font-size:0.7rem;">—</td>';
    let biasHtml = '<td class="watchlist-cell-center" style="color:var(--color-text-muted); font-size:0.7rem;">—</td>';
    let confidenceHtml = '<td class="watchlist-cell-center" style="color:var(--color-text-muted); font-size:0.7rem;">—</td>';

    const rankData = watchlistKronosRankings[symbol];
    if (rankData) {
        const rankVal = rankData.rank != null ? `#${rankData.rank}` : '—';
        const originBadge = rankData.cache_hit
            ? '<span style="font-size:0.55rem; padding:0 2px; border-radius:2px; background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.1); color:var(--color-text-muted); margin-left:2px;" title="Cached Forecast">C</span>'
            : '<span style="font-size:0.55rem; padding:0 2px; border-radius:2px; background:rgba(245,158,11,0.1); border:1px solid rgba(245,158,11,0.2); color:#f59e0b; margin-left:2px;" title="Live Forecast">L</span>';

        rankHtml = `<td class="watchlist-cell-center" style="font-weight:600; color:var(--color-text-primary); font-size:0.7rem;">
            <span style="background:rgba(255,255,255,0.04); padding:1px 4px; border-radius:2px;">${rankVal}</span>
        </td>`;

        if (rankData.predicted_return_pct != null) {
            const retSign = rankData.predicted_return_pct >= 0 ? '+' : '';
            const retColor = rankData.predicted_return_pct >= 0 ? '#4ade80' : '#f87171';
            aiReturnHtml = `<td class="watchlist-cell-right" style="font-weight:700; color:${retColor}; font-size:0.7rem;">${retSign}${Number(rankData.predicted_return_pct).toFixed(2)}%${originBadge}</td>`;
        }

        if (rankData.ai_forecast_bias) {
            const bias = normalizeBias(rankData.ai_forecast_bias);
            const biasStyles = {
                'Strong Breakout':        { bg: 'rgba(16,185,129,0.1)',    color: '#10b981', border: 'rgba(16,185,129,0.2)' },
                'Bullish Continuation':   { bg: 'rgba(52,211,153,0.08)',   color: '#34d399', border: 'rgba(52,211,153,0.15)' },
                'Sideways Consolidation': { bg: 'rgba(148,163,184,0.08)',  color: '#94a3b8', border: 'rgba(148,163,184,0.15)' },
                'Bearish Pressure':       { bg: 'rgba(248,113,113,0.08)',  color: '#f87171', border: 'rgba(248,113,113,0.15)' },
                'Strong Downtrend':       { bg: 'rgba(239,68,68,0.1)',     color: '#ef4444', border: 'rgba(239,68,68,0.2)' }
            };
            const style = biasStyles[bias] || biasStyles['Sideways Consolidation'];
            const shortBias = bias === 'Strong Breakout' ? 'Str Break'
                : bias === 'Bullish Continuation' ? 'Bullish'
                : bias === 'Sideways Consolidation' ? 'Sideways'
                : bias === 'Bearish Pressure' ? 'Bearish' : 'Str Down';
            biasHtml = `<td class="watchlist-cell-center" style="font-size:0.6rem;">
                <span style="background:${style.bg}; color:${style.color}; border:1px solid ${style.border}; padding:1px 3px; border-radius:2px; font-weight:500; white-space:nowrap;">${shortBias}</span>
            </td>`;
        }

        if (rankData.ai_confidence_score) {
            const conf = Number(rankData.ai_confidence_score);
            const confClass = conf >= 70 ? 'val-up' : conf >= 50 ? 'val-warn' : 'val-down';
            confidenceHtml = `<td class="watchlist-cell-center" style="font-size:0.65rem; font-weight:600;">
                <div style="display:flex; flex-direction:column; align-items:center; gap:2px; min-width:30px; margin:0 auto;">
                    <span class="${confClass}">${conf}%</span>
                    <div style="width:100%; height:3px; background:rgba(255,255,255,0.08); border-radius:2px; overflow:hidden;">
                        <div style="width:${conf}%; height:100%; background:linear-gradient(90deg, #3b82f6, #10b981);"></div>
                    </div>
                </div>
            </td>`;
        }
    } else if (isKronosBatchSorting) {
        const spinCell = '<span class="small-spinner"></span>';
        rankHtml = `<td class="watchlist-cell-center">${spinCell}</td>`;
        aiReturnHtml = `<td class="watchlist-cell-right">${spinCell}</td>`;
        biasHtml = `<td class="watchlist-cell-center">${spinCell}</td>`;
        confidenceHtml = `<td class="watchlist-cell-center">${spinCell}</td>`;
    }

    return rankHtml + aiReturnHtml + biasHtml + confidenceHtml;
}

function buildWatchlistSignalsHtml(stock) {
    if (!stock) return '';
    const badges = [];

    if (stock.is_inside_bar) {
        const h = stock.high != null ? Number(stock.high).toFixed(2) : '-';
        const l = stock.low != null ? Number(stock.low).toFixed(2) : '-';
        badges.push(`<span class="wl-sig-pill wl-sig-ib" data-tip="Inside Bar contraction (High ₹${h}, Low ₹${l})">IB</span>`);
    }

    const imsStrongQS = (stock.ims_band || '').toLowerCase() === 'strong';
    const swingStrongQS = ['strong', 'elite'].includes((stock.swingband || '').toLowerCase());
    if (swingStrongQS && !imsStrongQS) {
        badges.push('<span class="wl-sig-pill wl-sig-bull" data-tip="Strong swing trend with quiet intraday (potential accumulation)">ACC</span>');
    } else if (imsStrongQS && !swingStrongQS) {
        badges.push('<span class="wl-sig-pill wl-sig-warn" data-tip="High intraday score on weak swing trend — monitor follow-through">POP</span>');
    } else if (stock.volDryUp) {
        badges.push('<span class="wl-sig-pill wl-sig-ib" data-tip="Volume Dry-Up: RVOL < 0.8 with tight range">VDU</span>');
    }

    if (stock.intraday_score != null && badges.length < 2) {
        const wlBand = stock.ims_band || 'weak';
        const wlClass = wlBand === 'strong' ? 'wl-sig-bull' : wlBand === 'moderate' ? 'wl-sig-warn' : 'wl-sig-bear';
        const wlTip = escapeHtml((stock.ims_breakdown || []).slice(0, 3).join(' · ') || 'Intraday Momentum Score');
        badges.push(`<span class="wl-sig-pill ${wlClass}" data-tip="IMS ${stock.intraday_score}/10 — ${wlTip}">${stock.intraday_score}</span>`);
    }

    return badges.slice(0, 2).join('');
}

function renderWatchlist() {
    const sectionsContainer = document.getElementById('watchlist-sections');
    const watchlistCount = document.getElementById('watchlist-count');
    if (!sectionsContainer) return;

    sectionsContainer.innerHTML = '';
    const searchQuery = window._watchlistSearchQuery || '';
    let matchedCountTotal = 0;

    watchlistSections.forEach((section, secIdx) => {
        const filteredSymbols = searchQuery
            ? section.stocks.filter(sym => {
                const st = watchlistDataMap[sym] || stocksData.find(s => s.clean_ticker === sym);
                const desc = (st && st.description ? st.description : '').toUpperCase();
                return sym.toUpperCase().includes(searchQuery) || desc.includes(searchQuery);
            })
            : [...section.stocks];
        matchedCountTotal += filteredSymbols.length;

        const secCard = document.createElement('div');
        secCard.className = 'watchlist-section-card';
        secCard.dataset.sectionId = section.id;

        const header = document.createElement('div');
        header.className = 'section-header';
        header.addEventListener('click', (e) => toggleSectionCollapse(section.id, e));

        const titleWrap = document.createElement('div');
        titleWrap.className = 'section-title-wrap';

        const toggleBtn = document.createElement('span');
        toggleBtn.className = `section-toggle-btn ${section.collapsed ? 'collapsed' : ''}`;
        toggleBtn.innerHTML = '<i data-lucide="chevron-down" style="width: 12px; height: 12px;"></i>';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'section-name';
        titleSpan.textContent = section.name;
        titleSpan.title = 'Double-click to rename';
        titleSpan.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            startRenameSection(section.id, titleSpan);
        });

        const countSpan = document.createElement('span');
        countSpan.className = 'section-count';
        countSpan.textContent = searchQuery
            ? `${filteredSymbols.length}/${section.stocks.length}`
            : String(section.stocks.length);

        titleWrap.appendChild(toggleBtn);
        titleWrap.appendChild(titleSpan);
        titleWrap.appendChild(countSpan);

        const actions = document.createElement('div');
        actions.className = 'section-actions';

        const btnAdd = document.createElement('button');
        btnAdd.className = 'section-act-btn btn-add-to-section';
        btnAdd.title = 'Add Stock';
        btnAdd.innerHTML = '<i data-lucide="plus" style="width: 14px; height: 14px;"></i>';
        btnAdd.addEventListener('click', (e) => {
            e.stopPropagation();
            const addBox = secCard.querySelector('.section-add-box');
            if (addBox) {
                addBox.classList.toggle('hidden');
                if (!addBox.classList.contains('hidden')) {
                    addBox.querySelector('.section-add-input').focus();
                }
            }
        });

        const btnRename = document.createElement('button');
        btnRename.className = 'section-act-btn btn-rename-section';
        btnRename.title = 'Rename Section';
        btnRename.innerHTML = '<i data-lucide="edit-2" style="width: 14px; height: 14px;"></i>';
        btnRename.addEventListener('click', (e) => {
            e.stopPropagation();
            startRenameSection(section.id, titleSpan);
        });

        const btnUp = document.createElement('button');
        btnUp.className = 'section-act-btn btn-move-sec-up';
        btnUp.title = 'Move Up';
        btnUp.innerHTML = '<i data-lucide="chevron-up" style="width: 14px; height: 14px;"></i>';
        if (secIdx === 0) btnUp.style.opacity = '0.35';
        btnUp.addEventListener('click', (e) => {
            e.stopPropagation();
            moveSection(section.id, 'up');
        });

        const btnDown = document.createElement('button');
        btnDown.className = 'section-act-btn btn-move-sec-down';
        btnDown.title = 'Move Down';
        btnDown.innerHTML = '<i data-lucide="chevron-down" style="width: 14px; height: 14px;"></i>';
        if (secIdx === watchlistSections.length - 1) btnDown.style.opacity = '0.35';
        btnDown.addEventListener('click', (e) => {
            e.stopPropagation();
            moveSection(section.id, 'down');
        });

        const btnDel = document.createElement('button');
        btnDel.className = 'section-act-btn btn-del-section section-delete-btn';
        btnDel.title = 'Delete Section';
        btnDel.innerHTML = '<i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>';
        btnDel.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteSection(section.id, btnDel);
        });

        actions.appendChild(btnAdd);
        actions.appendChild(btnRename);
        actions.appendChild(btnUp);
        actions.appendChild(btnDown);
        actions.appendChild(btnDel);

        header.appendChild(titleWrap);
        header.appendChild(actions);
        secCard.appendChild(header);

        const sAddBox = document.createElement('div');
        sAddBox.className = 'section-add-box hidden';

        const sAddInput = document.createElement('input');
        sAddInput.type = 'text';
        sAddInput.className = 'section-add-input';
        sAddInput.placeholder = 'Type NSE Ticker (e.g. INFY)...';
        sAddInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                const val = sAddInput.value.trim().toUpperCase();
                if (val) {
                    addStockToSection(section.id, val);
                    sAddInput.value = '';
                    sAddBox.classList.add('hidden');
                }
            }
        });

        const btnAddSubmit = document.createElement('button');
        btnAddSubmit.className = 'btn btn-primary btn-section-add-submit';
        btnAddSubmit.textContent = 'Add';
        btnAddSubmit.addEventListener('click', () => {
            const val = sAddInput.value.trim().toUpperCase();
            if (val) {
                addStockToSection(section.id, val);
                sAddInput.value = '';
                sAddBox.classList.add('hidden');
            }
        });

        sAddBox.appendChild(sAddInput);
        sAddBox.appendChild(btnAddSubmit);
        secCard.appendChild(sAddBox);

        const stocksListDiv = document.createElement('div');
        stocksListDiv.className = `section-stocks-list ${section.collapsed ? 'hidden' : ''}`;

        if (filteredSymbols.length === 0) {
            const emptyPlaceholder = document.createElement('div');
            emptyPlaceholder.className = 'section-empty-placeholder';
            emptyPlaceholder.innerHTML = searchQuery
                ? '<p>No matching symbols in this section.</p>'
                : '<p>Section is empty.</p><p style="font-size: 0.65rem; color: var(--color-text-muted); margin-top: 0.2rem;">Click + to add stocks.</p>';
            stocksListDiv.appendChild(emptyPlaceholder);
        } else {
            const table = document.createElement('table');
            table.className = 'watchlist-table';

            const sortState = watchlistSectionSort[section.id] || { field: null, dir: 'desc' };
            const mkSortTh = (label, field, align = 'right', extraStyle = '') => {
                const th = document.createElement('th');
                th.style.cssText = `text-align:${align}; padding-bottom:0.5rem; color:var(--color-text-muted); font-weight:500; font-size:0.72rem; cursor:pointer; user-select:none; white-space:nowrap; ${extraStyle}`;
                const isActive = sortState.field === field;
                const arrow = isActive ? (sortState.dir === 'asc' ? ' ▲' : ' ▼') : '';
                th.innerHTML = `${label}<span style="color:var(--accent-blue); font-size:0.65rem;">${arrow}</span>`;
                th.title = `Sort by ${label}`;
                th.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const cur = watchlistSectionSort[section.id] || { field: null, dir: 'desc' };
                    watchlistSectionSort[section.id] = {
                        field,
                        dir: cur.field === field ? (cur.dir === 'asc' ? 'desc' : 'asc') : 'desc'
                    };
                    renderWatchlist();
                });
                return th;
            };

            const thead = document.createElement('thead');
            const headerRow = document.createElement('tr');
            if (showWatchlistKronosColumns) {
                const thSym = document.createElement('th');
                thSym.style.cssText = 'text-align:left; padding-bottom:0.5rem; color:var(--color-text-muted); font-weight:500; font-size:0.7rem; min-width:60px;';
                thSym.textContent = 'Symbol';
                headerRow.appendChild(thSym);
                ['# Rank', 'AI Return', 'Bias', 'Conf.'].forEach(lbl => {
                    const th = document.createElement('th');
                    th.style.cssText = 'text-align:center; padding-bottom:0.5rem; color:var(--color-text-muted); font-weight:500; font-size:0.7rem;';
                    th.textContent = lbl;
                    headerRow.appendChild(th);
                });
                headerRow.appendChild(mkSortTh('CMP', 'cmp', 'right', 'font-size:0.7rem;'));
                headerRow.appendChild(mkSortTh('CHG%', 'change', 'right', 'font-size:0.7rem;'));
                const thAct = document.createElement('th');
                thAct.style.cssText = 'text-align:right; width:72px;';
                headerRow.appendChild(thAct);
            } else {
                const thSym = document.createElement('th');
                thSym.style.cssText = 'text-align:left; padding-bottom:0.5rem; color:var(--color-text-muted); font-weight:500; font-size:0.72rem;';
                thSym.textContent = 'Symbol';
                headerRow.appendChild(thSym);
                headerRow.appendChild(mkSortTh('CMP', 'cmp'));
                headerRow.appendChild(mkSortTh('CHG%', 'change'));
                headerRow.appendChild(mkSortTh('VOL', 'vol'));
                const thAct = document.createElement('th');
                thAct.style.cssText = 'text-align:right; width:76px;';
                headerRow.appendChild(thAct);
            }
            thead.appendChild(headerRow);
            table.appendChild(thead);

            const stocksToRender = [...filteredSymbols];
            if (sortState.field) {
                stocksToRender.sort((a, b) => {
                    const sa = watchlistDataMap[a] || stocksData.find(s => s.clean_ticker === a);
                    const sb = watchlistDataMap[b] || stocksData.find(s => s.clean_ticker === b);
                    let va = 0, vb = 0;
                    if (sortState.field === 'cmp') {
                        va = sa && sa.close != null ? (parseFloat(sa.close) || 0) : 0;
                        vb = sb && sb.close != null ? (parseFloat(sb.close) || 0) : 0;
                    } else if (sortState.field === 'change') {
                        va = sa && sa.change != null ? (parseFloat(sa.change) || 0) : -Infinity;
                        vb = sb && sb.change != null ? (parseFloat(sb.change) || 0) : -Infinity;
                    } else if (sortState.field === 'vol') {
                        va = sa && sa.volume != null ? (parseFloat(sa.volume) || 0) : 0;
                        vb = sb && sb.volume != null ? (parseFloat(sb.volume) || 0) : 0;
                    }
                    return sortState.dir === 'asc' ? va - vb : vb - va;
                });
            }

            const tbody = document.createElement('tbody');
            stocksToRender.forEach(symbol => {
                const stock = watchlistDataMap[symbol] || stocksData.find(s => s.clean_ticker === symbol);
                const safeSym = escapeHtml(symbol);
                const safeSecId = escapeHtml(section.id);

                const tr = document.createElement('tr');
                tr.className = 'watchlist-row';
                tr.dataset.symbol = symbol;
                tr.dataset.sectionId = section.id;
                tr.draggable = true;

                if (activeNewsFilter === symbol) {
                    tr.classList.add('active-row');
                }

                tr.addEventListener('click', () => {
                    selectWatchlistStock(symbol);
                    if (window.openTradeDrawer) window.openTradeDrawer(symbol);
                });

                const descText = stock && stock.description ? `<div class="wl-row-sub">${escapeHtml(stock.description)}</div>` : '';
                const sigHtml = buildWatchlistSignalsHtml(stock);
                const symbolCellHtml = `
                    <td class="watchlist-symbol">
                        <div class="wl-row-main">
                            <span class="wl-ticker-name">${safeSym}</span>
                            ${sigHtml}
                        </div>
                        ${descText}
                    </td>`;

                let cmpHtml = '<td class="watchlist-cell-right" style="color:var(--color-text-muted);">—</td>';
                let chgHtml = '<td class="watchlist-cell-right" style="color:var(--color-text-muted);">—</td>';
                let volHtml = '<td class="watchlist-cell-right" style="color:var(--color-text-muted);">—</td>';

                if (stock) {
                    const hasClose = stock.close != null && Number.isFinite(Number(stock.close));
                    const hasChange = stock.change != null && Number.isFinite(Number(stock.change));
                    const priceFormatted = hasClose
                        ? `₹${Number(stock.close).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : '—';
                    cmpHtml = `<td class="watchlist-cell-right" style="font-weight:700; color:var(--color-text-primary);">${priceFormatted}</td>`;

                    if (hasChange) {
                        const chgVal = Number(stock.change);
                        const chgClass = chgVal >= 0 ? 'val-up' : 'val-down';
                        const chgSign = chgVal > 0 ? '+' : '';
                        chgHtml = `<td class="watchlist-cell-right ${chgClass}">${chgSign}${chgVal.toFixed(2)}%</td>`;
                    }
                    volHtml = `<td class="watchlist-cell-right" style="color:var(--color-text-secondary);">${formatVolume(stock.volume)}</td>`;
                }

                const actionsHtml = `
                    <td class="text-right" onclick="event.stopPropagation();">
                        <div class="wl-row-actions">
                            <button type="button" class="wl-row-btn" onclick="event.stopPropagation(); openTradingView('${safeSym}', event)" title="Open Chart (Shift+Click for TradingView)">
                                <i data-lucide="line-chart" style="width: 12px; height: 12px;"></i>
                            </button>
                            <button type="button" class="wl-row-btn" onclick="event.stopPropagation(); window.openManualTradeForTicker('${safeSym}')" title="Log Trade in Journal">
                                <i data-lucide="plus-square" style="width: 12px; height: 12px;"></i>
                            </button>
                            <button type="button" class="wl-row-btn watchlist-remove-btn" onclick="event.stopPropagation(); removeStockFromSection('${safeSecId}', '${safeSym}')" title="Remove from Section">
                                <i data-lucide="trash-2" style="width: 12px; height: 12px;"></i>
                            </button>
                        </div>
                    </td>`;

                if (showWatchlistKronosColumns) {
                    tr.innerHTML = symbolCellHtml + buildWatchlistKronosCells(symbol) + cmpHtml + chgHtml + actionsHtml;
                } else {
                    tr.innerHTML = symbolCellHtml + cmpHtml + chgHtml + volHtml + actionsHtml;
                }

                tbody.appendChild(tr);
            });
            table.appendChild(tbody);
            stocksListDiv.appendChild(table);
        }

        secCard.appendChild(stocksListDiv);
        sectionsContainer.appendChild(secCard);
    });

    if (watchlistCount) {
        watchlistCount.textContent = searchQuery
            ? `${matchedCountTotal} / ${watchlistStocks.length}`
            : `${watchlistStocks.length} / 50`;
    }

    addDragAndDropListeners();
    window.initIcons(sectionsContainer);
}

function selectWatchlistStock(ticker) {
    document.querySelectorAll('.watchlist-row').forEach(row => {
        row.classList.remove('active-row');
    });
    const rows = document.querySelectorAll(`.watchlist-row[data-symbol="${ticker}"]`);
    rows.forEach(row => {
        row.classList.add('active-row');
    });
    
    // Automatically filter announcements to this stock
    const select = document.getElementById('news-filter-select');
    if (select) {
        select.value = ticker;
        activeNewsFilter = ticker;
        renderAnnouncements();
    }
}

function resetWatchlistDetails() {
    activeNewsFilter = 'all';
    const select = document.getElementById('news-filter-select');
    if (select) select.value = 'all';
    renderAnnouncements();
}

async function fetchWatchlistSingle(ticker) {
    try {
        const response = await fetch('/api/fetch_symbols', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ symbols: [ticker] })
        });
        
        if (response.ok) {
            const result = await response.json();
            const fetchedStocks = result.stocks || [];
            if (fetchedStocks.length > 0) {
                const stock = fetchedStocks[0];
                watchlistDataMap[stock.clean_ticker] = stock;
                
                if (activeNewsFilter === ticker) {
                    selectWatchlistStock(ticker);
                }
                
                renderWatchlist();
            }
        }
    } catch (e) {
        console.error("Error fetching single watchlist stock:", e);
    }
}

// Corporate Announcements are fetched from real NSE API via /api/announcements endpoint
// Events are fetched from real NSE Event Calendar via /api/events endpoint
// Deals are fetched from real NSE Bulk/Block Deals via /api/deals endpoint

function updateNewsFilterOptions() {
    const select = document.getElementById('news-filter-select');
    if (!select) return;
    
    const currentValue = select.value;
    select.innerHTML = '<option value="all">All Watchlist Stocks</option>';
    
    [...watchlistStocks].sort().forEach(ticker => {
        const opt = document.createElement('option');
        opt.value = ticker;
        opt.textContent = ticker;
        select.appendChild(opt);
    });
    
    if (watchlistStocks.includes(currentValue)) {
        select.value = currentValue;
        activeNewsFilter = currentValue;
    } else {
        select.value = 'all';
        activeNewsFilter = 'all';
    }
}

let loadedTimeline = { today: [], yesterday: [], last_week: [], earlier: [] };
let lastFetchedTimelineSymbol = '';
let isTimelineLoading = false;

let newsLoadingTickers = new Set();
let newsSentimentCache = {};

async function fetchGoogleNews(ticker) {
    if (!ticker) return [];
    
    // Check if loading or already cached
    if (newsLoadingTickers.has(ticker)) {
        return (newsSentimentCache[ticker] && newsSentimentCache[ticker].news) || [];
    }
    
    const cacheEntry = newsSentimentCache[ticker];
    const isFresh = cacheEntry && (Date.now() - cacheEntry.timestamp < 300000); // 5 minutes
    
    if (isFresh) {
        return cacheEntry.news;
    }
    
    newsLoadingTickers.add(ticker);
    
    try {
        const res = await fetch(`/api/news?symbol=${ticker}`);
        if (res.ok) {
            const data = await res.json();
            const payload = data.data || {};
            
            newsSentimentCache[ticker] = {
                news: payload.news || [],
                sentiment: payload.sentiment || 'sent-neutral',
                summary: payload.summary || 'No catalyst summary available.',
                timestamp: Date.now()
            };
            return payload.news || [];
        }
    } catch (e) {
        console.error("Error fetching news:", e);
    } finally {
        newsLoadingTickers.delete(ticker);
    }
    return [];
}

function renderNewsWithSentiment(symbol, news, sentiment, summary) {
    const feed = document.getElementById('announcements-feed');
    if (!feed) return;

    const safeSym = escapeHtml(symbol || '');
    const safeSummary = escapeHtml(summary || '');

    let sentimentDotColor = '#f59e0b';
    let sentimentLabel = 'Neutral';
    let sentimentStyle = 'background: rgba(245, 158, 11, 0.12); color: rgb(245, 158, 11); border: 1px solid rgba(245, 158, 11, 0.25);';

    if (sentiment === 'sent-positive') {
        sentimentDotColor = '#22c55e';
        sentimentLabel = 'Positive';
        sentimentStyle = 'background: rgba(34, 197, 94, 0.12); color: rgb(34, 197, 94); border: 1px solid rgba(34, 197, 94, 0.25);';
    } else if (sentiment === 'sent-negative') {
        sentimentDotColor = '#ef4444';
        sentimentLabel = 'Negative';
        sentimentStyle = 'background: rgba(239, 68, 68, 0.12); color: rgb(239, 68, 68); border: 1px solid rgba(239, 68, 68, 0.25);';
    }

    const catalystCardHtml = `
        <div class="sentiment-catalyst-card" style="padding: 0.85rem; background: rgba(148, 163, 184, 0.06); border: 1px solid rgba(148, 163, 184, 0.14); border-radius: 8px; margin-bottom: 0.85rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.55rem;">
                <span style="font-size: 0.72rem; font-weight: 700; color: var(--color-text-muted); text-transform: uppercase; letter-spacing: 0.05em;">AI Catalyst Analysis</span>
                <span class="sentiment-pill" style="font-size: 0.65rem; font-weight: 700; padding: 0.16rem 0.5rem; border-radius: 20px; display: inline-flex; align-items: center; gap: 5px; ${sentimentStyle}">
                    <span style="width:6px; height:6px; border-radius:50%; background:${sentimentDotColor};"></span>
                    ${sentimentLabel}
                </span>
            </div>
            <div style="font-size: 0.78rem; color: var(--color-text-primary); line-height: 1.45;">
                "${safeSummary}"
            </div>
        </div>
    `;

    let newsItemsHtml = '';
    if (!Array.isArray(news) || news.length === 0) {
        newsItemsHtml = `
            <div class="news-placeholder">
                <i data-lucide="alert-circle" style="width: 24px; height: 24px; color: var(--color-text-muted); margin-bottom: 0.5rem; display: inline-block;"></i>
                <p>No recent news found for ${safeSym}.</p>
            </div>
        `;
    } else {
        news.forEach(item => {
            const pubDate = escapeHtml(item.pub_date || 'Recent');
            const title = escapeHtml(item.title || '');
            const itemSummary = escapeHtml(item.summary || item.title || '');
            const source = escapeHtml(item.source || 'News');
            const safeHref = safeExternalUrl(item.link);
            const hasLink = safeHref && safeHref !== '#';
            const linkAttr = hasLink ? `onclick="openSafeExternalUrl('${escapeHtml(safeHref)}')"` : '';
            const cursorStyle = hasLink ? 'cursor: pointer;' : '';

            newsItemsHtml += `
                <div class="announcement-item" ${linkAttr} style="${cursorStyle} transition: background 0.2s; padding: 0.75rem; border-bottom: 1px solid rgba(148,163,184,0.1);">
                    <div class="announcement-meta" style="display: flex; justify-content: space-between; align-items: center; font-size: 0.7rem; color: var(--color-text-muted);">
                        <span class="announcement-ticker" style="font-weight: 700; color: var(--accent-blue);">${safeSym}</span>
                        <span>${pubDate}</span>
                    </div>
                    <div class="announcement-headline" style="color: var(--color-text-primary); font-weight: 500; margin-top: 0.35rem; font-size: 0.8rem; line-height: 1.35;">${title}</div>
                    <div style="font-size: 0.73rem; color: var(--color-text-muted); margin-top: 0.28rem; line-height: 1.35;">
                        ${itemSummary}
                    </div>
                    <div style="display: flex; justify-content: flex-end; font-size: 0.65rem; color: var(--color-text-muted); margin-top: 0.35rem;">
                        <span>Source: ${source}</span>
                    </div>
                </div>
            `;
        });
    }

    feed.innerHTML = `
        ${catalystCardHtml}
        <div class="announcements-divider" style="margin-top: 0.8rem; margin-bottom: 0.4rem; display: flex; align-items: center; justify-content: center; background: rgba(148,163,184,0.06); padding: 0.32rem; border-radius: 4px;">
            <span style="font-size: 0.68rem; font-weight: 700; color: var(--color-text-muted); letter-spacing: 0.05em; text-transform: uppercase;">Aggregated News Waterfall</span>
        </div>
        <div class="news-list-container">
            ${newsItemsHtml}
        </div>
    `;

    window.initIcons(feed);
}


function renderTimelineHtml() {
    const feed = document.getElementById('announcements-feed');
    if (!feed) return;

    const brackets = [
        { key: 'today', label: 'Today' },
        { key: 'yesterday', label: 'Yesterday' },
        { key: 'last_week', label: 'Last Week' },
        { key: 'earlier', label: 'Earlier' }
    ];

    let html = '';
    let totalItems = 0;

    brackets.forEach(bracket => {
        const items = loadedTimeline[bracket.key] || [];
        if (items.length === 0) return;

        totalItems += items.length;
        html += `<div class="announcements-divider" style="margin-top: 0.85rem; margin-bottom: 0.45rem; display: flex; align-items: center; justify-content: center; background: rgba(148,163,184,0.06); padding: 0.32rem; border-radius: 4px;"><span style="font-size: 0.68rem; font-weight: 700; color: var(--color-text-muted); letter-spacing: 0.05em; text-transform: uppercase;">${escapeHtml(bracket.label)}</span></div>`;

        items.forEach(item => {
            const isNews = item.type === 'news';
            let sentimentBadgeColor = 'var(--accent-amber, #f59e0b)';
            if (item.sentiment === 'Positive') {
                sentimentBadgeColor = 'var(--accent-green, #22c55e)';
            } else if (item.sentiment === 'Negative') {
                sentimentBadgeColor = 'var(--accent-red, #ef4444)';
            }

            const desc = escapeHtml(item.description || '');
            const whyItMatters = item.why_it_matters
                ? `<div class="event-why-it-matters" style="margin-top: 0.4rem; padding: 0.4rem 0.6rem; background: rgba(148,163,184,0.05); border-left: 2px solid ${sentimentBadgeColor}; font-size: 0.72rem; border-radius: 2px; color: var(--color-text-muted); line-height: 1.35;">
                     <strong>Why it matters:</strong> ${escapeHtml(item.why_it_matters)}
                   </div>`
                : '';

            const safeHref = isNews ? safeExternalUrl(item.url) : '#';
            const hasLink = isNews && safeHref !== '#';
            const clickAction = hasLink ? `onclick="openSafeExternalUrl('${escapeHtml(safeHref)}')"` : '';
            const pointerStyle = hasLink ? 'cursor: pointer;' : '';

            const safeSym = escapeHtml(item.symbol || '');
            const rawType = String(item.type || 'event');
            const typeLabel = escapeHtml(isNews ? 'News' : rawType);
            const typeSlug = rawType.toLowerCase().replace(/[^a-z0-9_-]/g, '');
            const typeBadgeClass = isNews ? 'event-board' : `event-${typeSlug}`;
            const sentText = escapeHtml(item.sentiment || 'Neutral');
            const sentConf = Number(item.sentiment_confidence || 0);
            const safeSource = escapeHtml(item.source || '');
            const safeTitle = escapeHtml(item.title || '');

            html += `
                <div class="announcement-item" ${clickAction} style="${pointerStyle} transition: background 0.2s; padding: 0.75rem; border-bottom: 1px solid rgba(148,163,184,0.1);">
                    <div class="announcement-meta" style="display: flex; justify-content: space-between; align-items: center; font-size: 0.7rem; color: var(--color-text-muted);">
                        <div style="display: flex; align-items: center; gap: 6px;">
                            <span class="announcement-ticker" onclick="event.stopPropagation(); openTradingView('${safeSym}', event)" style="font-weight: 700; color: var(--accent-blue); cursor: pointer;">${safeSym}</span>
                            <span class="announcement-badge ${typeBadgeClass}" style="padding: 0.1rem 0.35rem; border-radius: 3px; font-size: 0.65rem;">${typeLabel}</span>
                        </div>
                        <div style="display: flex; align-items: center; gap: 6px;">
                            <span style="font-weight: 600; font-size: 0.65rem; color: ${sentimentBadgeColor};">${sentText} (${sentConf}%)</span>
                            <span>${safeSource}</span>
                        </div>
                    </div>
                    <div class="announcement-headline" style="color: var(--color-text-primary); font-weight: 500; margin-top: 0.35rem; font-size: 0.8rem; line-height: 1.35;">${safeTitle}</div>
                    ${desc && !isNews ? `<div style="font-size: 0.73rem; color: var(--color-text-muted); margin-top: 0.28rem; line-height: 1.3;">${desc}</div>` : ''}
                    ${whyItMatters}
                </div>`;
        });
    });

    if (totalItems === 0) {
        feed.innerHTML = `
            <div class="news-placeholder">
                <i data-lucide="alert-circle" style="width: 24px; height: 24px; color: var(--color-text-muted); margin-bottom: 0.5rem; display: inline-block;"></i>
                <p>No recent timeline events found.</p>
            </div>`;
    } else {
        feed.innerHTML = html;
    }
    window.initIcons(feed);
}

async function renderAnnouncements(forceFetch = false) {
    const feed = document.getElementById('announcements-feed');
    if (!feed) return;
    
    updateNewsFilterOptions();
    
    if (watchlistStocks.length === 0) {
        feed.innerHTML = `
            <div class="news-placeholder">
                <i data-lucide="clock" style="width: 24px; height: 24px; color: var(--color-text-muted); margin-bottom: 0.5rem; display: inline-block;"></i>
                <p>Your watchlist is empty.</p>
                <p style="font-size:0.75rem; color:var(--color-text-muted); margin-top:0.2rem;">Add stocks to your watchlist to view dynamic announcements.</p>
            </div>
        `;
        window.initIcons(feed);
        return;
    }

    const symbolParam = activeNewsFilter === 'all' ? 'ALL' : activeNewsFilter;
    
    if (symbolParam === 'ALL') {
        const symbolChanged = lastFetchedTimelineSymbol !== symbolParam;
        if (forceFetch || symbolChanged || isTimelineLoading || Object.values(loadedTimeline).every(arr => arr.length === 0)) {
            if (isTimelineLoading) return;
            isTimelineLoading = true;
            
            feed.innerHTML = `
                <div class="news-placeholder">
                    <div style="border: 2px solid rgba(255,255,255,0.1); border-top: 2px solid var(--accent-blue); border-radius: 50%; width: 18px; height: 18px; animation: sector-pulse 1s linear infinite; margin-bottom: 0.5rem; display: inline-block;"></div>
                    <p style="font-size: 0.75rem; color: var(--color-text-muted);">Loading Market Intelligence feed...</p>
                </div>
            `;
            
            try {
                const res = await fetch(`/api/events?symbol=ALL&limit=30`);
                if (res.ok) {
                    const result = await res.json();
                    loadedTimeline = result.data || { today: [], yesterday: [], last_week: [], earlier: [] };
                    lastFetchedTimelineSymbol = 'ALL';
                }
            } catch (e) {
                console.error("Error fetching events timeline:", e);
                loadedTimeline = { today: [], yesterday: [], last_week: [], earlier: [] };
            } finally {
                isTimelineLoading = false;
            }
        }
        renderTimelineHtml();
    } else {
        if (newsLoadingTickers.has(symbolParam)) {
            return;
        }
        
        const cacheEntry = newsSentimentCache[symbolParam];
        const isFresh = cacheEntry && (Date.now() - cacheEntry.timestamp < 300000); // 5 minutes
        
        if (forceFetch || !isFresh) {
            newsLoadingTickers.add(symbolParam);
            
            feed.innerHTML = `
                <div class="news-placeholder">
                    <div style="border: 2px solid rgba(255,255,255,0.1); border-top: 2px solid var(--accent-blue); border-radius: 50%; width: 18px; height: 18px; animation: sector-pulse 1s linear infinite; margin-bottom: 0.5rem; display: inline-block;"></div>
                    <p style="font-size: 0.75rem; color: var(--color-text-muted);">Fetching news & AI catalysts...</p>
                </div>
            `;
            
            try {
                const res = await fetch(`/api/news?symbol=${symbolParam}`);
                if (res.ok) {
                    const data = await res.json();
                    const payload = data.data || {};
                    
                    newsSentimentCache[symbolParam] = {
                        news: payload.news || [],
                        sentiment: payload.sentiment || 'sent-neutral',
                        summary: payload.summary || 'No catalyst summary available.',
                        timestamp: Date.now()
                    };
                    lastFetchedTimelineSymbol = symbolParam;
                }
            } catch (e) {
                console.error("Error fetching news:", e);
                newsSentimentCache[symbolParam] = {
                    news: [],
                    sentiment: 'sent-neutral',
                    summary: 'Failed to fetch news and catalysts.',
                    timestamp: Date.now()
                };
            } finally {
                newsLoadingTickers.delete(symbolParam);
            }
        }
        
        const details = newsSentimentCache[symbolParam] || { news: [], sentiment: 'sent-neutral', summary: '' };
        renderNewsWithSentiment(symbolParam, details.news, details.sentiment, details.summary);
    }
}

// Watchlist Drag & Drop Reordering Logic
let dragSrcSymbol = null;
let dragSrcSectionId = null;

function handleDragStart(e) {
    if (!isWatchlistLoaded || isKronosBatchSorting) {
        e.preventDefault();
        return;
    }
    dragSrcSymbol = this.dataset.symbol;
    dragSrcSectionId = this.dataset.sectionId;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragSrcSymbol);
    this.classList.add('dragging');
}

function handleDragOver(e) {
    if (e.preventDefault) {
        e.preventDefault();
    }
    e.dataTransfer.dropEffect = 'move';
    
    const targetRow = e.target.closest('.watchlist-row');
    if (targetRow && targetRow.dataset.symbol !== dragSrcSymbol) {
        targetRow.classList.add('drag-over');
    }
    
    const targetCard = e.target.closest('.watchlist-section-card');
    if (targetCard) {
        targetCard.classList.add('drag-over');
    }
    
    return false;
}

function handleDragLeave(e) {
    const targetRow = e.target.closest('.watchlist-row');
    if (targetRow) {
        targetRow.classList.remove('drag-over');
    }
    
    const targetCard = e.target.closest('.watchlist-section-card');
    if (targetCard) {
        const rect = targetCard.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientX >= rect.right || e.clientY < rect.top || e.clientY >= rect.bottom) {
            targetCard.classList.remove('drag-over');
        }
    }
}

function handleDrop(e) {
    if (e.stopPropagation) {
        e.stopPropagation();
    }
    
    if (!isWatchlistLoaded || isKronosBatchSorting) {
        return false;
    }
    
    const targetRow = e.target.closest('.watchlist-row');
    const targetCard = e.target.closest('.watchlist-section-card');
    
    if (!targetCard) return false;
    
    const targetSectionId = targetCard.dataset.sectionId;
    const targetSymbol = targetRow ? targetRow.dataset.symbol : null;
    
    if (dragSrcSymbol && dragSrcSectionId) {
        const srcSec = watchlistSections.find(s => s.id === dragSrcSectionId);
        const targetSec = watchlistSections.find(s => s.id === targetSectionId);
        
        if (srcSec && targetSec) {
            const srcIdx = srcSec.stocks.indexOf(dragSrcSymbol);
            if (srcIdx !== -1) {
                srcSec.stocks.splice(srcIdx, 1);
            }
            
            if (targetSymbol) {
                const targetIdx = targetSec.stocks.indexOf(targetSymbol);
                if (targetIdx !== -1) {
                    targetSec.stocks.splice(targetIdx, 0, dragSrcSymbol);
                } else {
                    targetSec.stocks.push(dragSrcSymbol);
                }
            } else {
                targetSec.stocks.push(dragSrcSymbol);
            }
            
            targetSec.collapsed = false;
            
            saveWatchlistSections();
            renderWatchlist();
            renderAnnouncements();
        }
    }
    
    return false;
}

function handleDragEnd(e) {
    this.classList.remove('dragging');
    document.querySelectorAll('.watchlist-row').forEach(row => {
        row.classList.remove('drag-over');
    });
    document.querySelectorAll('.watchlist-section-card').forEach(card => {
        card.classList.remove('drag-over');
    });
}

function addDragAndDropListeners() {
    const rows = document.querySelectorAll('.watchlist-row');
    rows.forEach(row => {
        row.addEventListener('dragstart', handleDragStart, false);
        row.addEventListener('dragover', handleDragOver, false);
        row.addEventListener('dragleave', handleDragLeave, false);
        row.addEventListener('drop', handleDrop, false);
        row.addEventListener('dragend', handleDragEnd, false);
    });
    
    const cards = document.querySelectorAll('.watchlist-section-card');
    cards.forEach(card => {
        card.addEventListener('dragover', handleDragOver, false);
        card.addEventListener('dragleave', handleDragLeave, false);
        card.addEventListener('drop', handleDrop, false);
    });
}


// ==========================================
// TRADE JOURNAL LOGIC
// ==========================================

window.journalSortField = 'date'; // Default to sort by date
window.journalSortAsc = false;   // Default to descending (newest first)
window._journalStatusFilter = 'all';
window._journalSearchQuery = '';
window._journalAnalyticsOpen = false;

function isJournalTradeClosed(trade) {
    return String(trade && trade.status ? trade.status : 'open').toLowerCase() !== 'open';
}

function computeJournalMetrics(trade) {
    if (!trade) return { currentPrice: null, displayPnl: null, displayR: null, riskPerShare: 0 };
    const entry = parseFloat(trade.entry) || 0;
    const stop = parseFloat(trade.stop) || 0;
    const qty = parseInt(trade.qty, 10) || 0;
    const riskPerShare = entry - stop;
    const livePrice = resolveLiveStockPrice(trade.ticker);

    if (!isJournalTradeClosed(trade)) {
        if (livePrice !== null) {
            const openPnl = (livePrice - entry) * qty;
            const actualRisk = parseFloat(trade.riskAmount) > 0
                ? parseFloat(trade.riskAmount)
                : (riskPerShare > 0 ? riskPerShare * qty : 0);
            const openR = actualRisk > 0 ? (openPnl / actualRisk) : (riskPerShare > 0 ? (livePrice - entry) / riskPerShare : null);
            return { currentPrice: livePrice, displayPnl: openPnl, displayR: openR, riskPerShare };
        }
        return { currentPrice: null, displayPnl: null, displayR: null, riskPerShare };
    }

    const exitP = trade.exitPrice !== null && trade.exitPrice !== undefined && trade.exitPrice !== ''
        ? parseFloat(trade.exitPrice)
        : null;
    const pnl = trade.pnl !== null && trade.pnl !== undefined ? parseFloat(trade.pnl) : null;
    const rAch = trade.rAchieved !== null && trade.rAchieved !== undefined ? parseFloat(trade.rAchieved) : null;
    return { currentPrice: livePrice !== null ? livePrice : exitP, exitPrice: exitP, displayPnl: pnl, displayR: rAch, riskPerShare };
}

function getJournalSortValue(trade, field) {
    if (!trade) return null;
    const metrics = computeJournalMetrics(trade);
    switch (field) {
        case 'date':
            return trade.date || '';
        case 'ticker':
            return trade.ticker || '';
        case 'currentPrice':
            if (isJournalTradeClosed(trade)) {
                return trade.exitPrice ? parseFloat(trade.exitPrice) : (metrics.currentPrice || 0);
            }
            return metrics.currentPrice !== null ? metrics.currentPrice : (trade.exitPrice ? parseFloat(trade.exitPrice) : 0);
        case 'setup':
            return trade.setupLabel || '';
        case 'entry':
            return parseFloat(trade.entry) || 0;
        case 'stop':
            return parseFloat(trade.stop) || 0;
        case 'target1':
            return parseFloat(trade.target1) || 0;
        case 'qty':
            return parseInt(trade.qty, 10) || 0;
        case 'risk':
            return parseFloat(trade.riskAmount) || 0;
        case 'status':
            return trade.status || '';
        case 'pnl':
            return metrics.displayPnl !== null ? parseFloat(metrics.displayPnl) : -Infinity;
        case 'rAchieved':
            return metrics.displayR !== null ? parseFloat(metrics.displayR) : -Infinity;
        case 'notes':
            return trade.notes || '';
        default:
            return null;
    }
}

function getJournalData() {
    const data = [...(journalData || [])];
    if (window.journalSortField) {
        data.sort((a, b) => {
            const valA = getJournalSortValue(a, window.journalSortField);
            const valB = getJournalSortValue(b, window.journalSortField);

            if ((valA === null || valA === undefined || valA === '') && (valB === null || valB === undefined || valB === '')) return 0;
            if (valA === null || valA === undefined || valA === '') return 1;
            if (valB === null || valB === undefined || valB === '') return -1;

            let compare = 0;
            if (typeof valA === 'string' && typeof valB === 'string') {
                compare = valA.localeCompare(valB, undefined, { numeric: true, sensitivity: 'base' });
            } else {
                const numA = parseFloat(valA);
                const numB = parseFloat(valB);
                if (!isNaN(numA) && !isNaN(numB)) {
                    compare = numA < numB ? -1 : (numA > numB ? 1 : 0);
                } else {
                    compare = String(valA).localeCompare(String(valB), undefined, { numeric: true, sensitivity: 'base' });
                }
            }
            return window.journalSortAsc ? compare : -compare;
        });
    }
    return data;
}

function setJournalData(data) {
    journalData = data || [];
}

window.sortJournal = function(field) {
    if (window.journalSortField === field) {
        window.journalSortAsc = !window.journalSortAsc;
    } else {
        window.journalSortField = field;
        if (field === 'date' || field === 'pnl' || field === 'rAchieved' || field === 'currentPrice') {
            window.journalSortAsc = false;
        } else {
            window.journalSortAsc = true;
        }
    }
    updateJournalSortUI();
    renderJournal();
};

function updateJournalSortUI() {
    const headers = document.querySelectorAll('.journal-table th.sortable');
    headers.forEach(th => {
        const indicator = th.querySelector('.sort-indicator');
        if (!indicator) return;

        const onclickAttr = th.getAttribute('onclick') || '';
        const match = onclickAttr.match(/window\.sortJournal\('([^']+)'\)/);
        if (match && match[1]) {
            const field = match[1];
            if (field === window.journalSortField) {
                indicator.textContent = window.journalSortAsc ? ' ▲' : ' ▼';
                indicator.style.opacity = '1';
                th.classList.add('sorted');
            } else {
                indicator.textContent = '';
                indicator.style.opacity = '0.3';
                th.classList.remove('sorted');
            }
        }
    });
}

window.setJournalStatusFilter = function(status) {
    window._journalStatusFilter = status || 'all';
    document.querySelectorAll('#journal-status-filters .journal-filter-pill').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.status === window._journalStatusFilter);
    });
    renderJournal();
};

window.setJournalSearchQuery = function(q) {
    window._journalSearchQuery = (q || '').trim().toUpperCase();
    renderJournal();
};

window.toggleJournalAnalyticsDrawer = function() {
    window._journalAnalyticsOpen = !window._journalAnalyticsOpen;
    const drawer = document.getElementById('journal-analytics-drawer');
    const toggleBtn = document.getElementById('btn-toggle-journal-analytics');
    if (drawer) {
        drawer.classList.toggle('open', window._journalAnalyticsOpen);
        drawer.setAttribute('aria-hidden', window._journalAnalyticsOpen ? 'false' : 'true');
    }
    if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', window._journalAnalyticsOpen ? 'true' : 'false');
    }
    if (window._journalAnalyticsOpen) {
        renderJournalEquityCurve(getJournalData());
        fetchJournalBiasAnalysis();
    }
};

function renderJournalEquityCurve(journal) {
    const canvas = document.getElementById('journal-r-curve-canvas');
    const emptyEl = document.getElementById('journal-r-curve-empty');
    const metaEl = document.getElementById('journal-r-curve-meta');
    if (!canvas) return;

    const closedTrades = (journal || [])
        .filter(t => isJournalTradeClosed(t) && t.rAchieved !== null && t.rAchieved !== undefined && !isNaN(parseFloat(t.rAchieved)))
        .sort((a, b) => String(a.exitDate || a.date || '').localeCompare(String(b.exitDate || b.date || '')));

    if (metaEl) {
        const cumRTotal = closedTrades.reduce((acc, t) => acc + parseFloat(t.rAchieved), 0);
        const sign = cumRTotal > 0 ? '+' : '';
        metaEl.textContent = closedTrades.length > 0
            ? `${closedTrades.length} closed · ${sign}${cumRTotal.toFixed(2)}R`
            : '0 closed';
    }

    const ctx = canvas.getContext('2d');
    if (closedTrades.length < 2) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (emptyEl) emptyEl.style.display = 'flex';
        return;
    }
    if (emptyEl) emptyEl.style.display = 'none';

    const rect = canvas.parentElement.getBoundingClientRect();
    const width = Math.max(240, rect.width || 320);
    const height = Math.max(120, rect.height || 145);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    let runningR = 0;
    const series = [0];
    closedTrades.forEach(t => {
        runningR += parseFloat(t.rAchieved) || 0;
        series.push(runningR);
    });

    const minVal = Math.min(0, ...series);
    const maxVal = Math.max(0.5, ...series);
    const range = (maxVal - minVal) || 1;
    const padX = 12;
    const padY = 16;
    const plotW = width - padX * 2;
    const plotH = height - padY * 2;

    const xOf = i => padX + (i / (series.length - 1)) * plotW;
    const yOf = v => padY + ((maxVal - v) / range) * plotH;

    // 0R reference line
    const zeroY = yOf(0);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, zeroY);
    ctx.lineTo(width - padX, zeroY);
    ctx.stroke();
    ctx.restore();

    const finalR = series[series.length - 1];
    const lineColor = finalR >= 0 ? '#10b981' : '#ef4444';
    const fillTop = finalR >= 0 ? 'rgba(16, 185, 129, 0.25)' : 'rgba(239, 68, 68, 0.25)';

    // Area fill
    const grad = ctx.createLinearGradient(0, padY, 0, height - padY);
    grad.addColorStop(0, fillTop);
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.0)');
    ctx.beginPath();
    series.forEach((v, i) => {
        const x = xOf(i);
        const y = yOf(v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.lineTo(xOf(series.length - 1), zeroY);
    ctx.lineTo(xOf(0), zeroY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Curve line
    ctx.beginPath();
    series.forEach((v, i) => {
        const x = xOf(i);
        const y = yOf(v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Endpoint dot
    const endX = xOf(series.length - 1);
    const endY = yOf(finalR);
    ctx.beginPath();
    ctx.arc(endX, endY, 4, 0, Math.PI * 2);
    ctx.fillStyle = lineColor;
    ctx.fill();
}

async function fetchJournalBiasAnalysis() {
    const metaEl = document.getElementById('journal-bias-meta');
    const recsEl = document.getElementById('journal-bias-recs');

    const applySevPill = (id, sev) => {
        const el = document.getElementById(id);
        if (!el) return;
        const norm = String(sev || 'N/A').toUpperCase();
        el.textContent = norm;
        el.className = 'bias-sev-pill ' + (
            norm === 'LOW' ? 'bias-sev-low' :
            norm === 'MODERATE' ? 'bias-sev-moderate' :
            norm === 'HIGH' ? 'bias-sev-high' : 'bias-sev-na'
        );
    };

    try {
        const res = await fetch('/api/v1/journal/bias-analysis');
        if (!res.ok) return;
        const rawJson = await res.json();
        const data = (rawJson && rawJson.data) ? rawJson.data : rawJson;

        const total = data.total_trades_analyzed || 0;
        const closed = data.closed_trades || 0;
        if (metaEl) metaEl.textContent = `${total} analyzed · ${closed} closed`;

        const scores = data.bias_scores || {};
        if (!data.bias_scores || Object.keys(scores).length === 0) {
            ['disp', 'over', 'chase', 'anch'].forEach(k => {
                const vEl = document.getElementById(`bias-${k}-val`);
                if (vEl) vEl.textContent = '—';
                applySevPill(`bias-${k}-sev`, 'N/A');
            });
            if (recsEl) {
                recsEl.innerHTML = `<li>${escapeHtml(data.message || 'Log at least 5 trades to unlock behavioral diagnostics.')}</li>`;
            }
            return;
        }

        const setMetric = (key, valStr, sev) => {
            const vEl = document.getElementById(`bias-${key}-val`);
            if (vEl) vEl.textContent = valStr;
            applySevPill(`bias-${key}-sev`, sev);
        };

        const dispVal = scores.disposition_effect != null ? `${Number(scores.disposition_effect).toFixed(2)}x` : 'N/A';
        setMetric('disp', dispVal, scores.disposition_severity || 'N/A');
        setMetric('over', `${Number(scores.overtrading_score || 0).toFixed(2)}x pace`, scores.overtrading_severity || 'N/A');
        setMetric('chase', `${Math.round(Number(scores.momentum_chasing || 0) * 100)}% chased`, scores.momentum_chasing_severity || 'N/A');
        setMetric('anch', `${Number(scores.anchoring_bias || 0).toFixed(2)} CV`, scores.anchoring_severity || 'N/A');

        if (recsEl) {
            const recs = Array.isArray(data.recommendations) ? data.recommendations : [];
            if (recs.length > 0) {
                recsEl.innerHTML = recs.map(r => `<li>${escapeHtml(r)}</li>`).join('');
            } else {
                recsEl.innerHTML = `<li>${escapeHtml(data.summary || 'Disciplined execution across logged trades.')}</li>`;
            }
        }
    } catch (err) {
        console.error('Error loading journal bias analysis:', err);
    }
}

window.saveTradeToJournal = function() {
    if (!window.currentTradeStock) {
        showToast("No stock loaded in the trade drawer.", 'warning');
        return;
    }

    const entryEl = document.getElementById('drawer-entry-input');
    const stopEl = document.getElementById('drawer-stop-input');
    const riskEl = document.getElementById('drawer-risk-amount');
    const qtyEl = document.getElementById('drawer-qty');
    const t1El = document.getElementById('drawer-t1');
    const t2El = document.getElementById('drawer-t2');
    const t3El = document.getElementById('drawer-t3');
    const notesEl = document.getElementById('drawer-notes');

    const dateStr = new Date().toISOString().split('T')[0];
    const tradeId = `trade-${Date.now()}-${window.currentTradeStock.clean_ticker}`;

    const entryPrice = parseFloat(entryEl.value) || window.currentTradeStock.close;
    const stopPrice = parseFloat(stopEl.value) || 0;
    const qty = parseInt(qtyEl.textContent.replace(/,/g, ''), 10) || 0;
    const computedRisk = (entryPrice > stopPrice && qty > 0) ? Number(((entryPrice - stopPrice) * qty).toFixed(2)) : (parseFloat(riskEl.value) || 0);

    const trade = {
        id: tradeId,
        ticker: window.currentTradeStock.clean_ticker,
        name: window.currentTradeStock.description,
        date: dateStr,
        setupLabel: window.currentTradeStock.setupLabel || 'Early Watch',
        swingband: window.currentTradeStock.swingband || 'weak',
        entry: entryPrice,
        stop: stopPrice,
        target1: parseFloat(t1El.textContent.replace('₹', '').replace(/,/g, '')) || 0,
        target2: parseFloat(t2El.textContent.replace('₹', '').replace(/,/g, '')) || 0,
        target3: parseFloat(t3El.textContent.replace('₹', '').replace(/,/g, '')) || 0,
        riskAmount: computedRisk,
        qty: qty,
        status: 'open',
        exitPrice: null,
        exitDate: null,
        pnl: null,
        rAchieved: null,
        notes: notesEl ? notesEl.value : ''
    };

    fetch('/api/journal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(trade)
    })
    .then(res => res.json())
    .then(resData => {
        if (resData.success) {
            journalData.unshift(trade);
            window.lastJournalId = trade.id;
            switchWorkspace('watchlist');
            renderJournal();
            showToast(`Trade for ${trade.ticker} saved to Journal!`, "success");
            closeTradeDrawer();
        } else {
            showToast("Failed to save trade: " + (resData.error || 'Unknown error'), "error");
        }
    })
    .catch(err => {
        console.error("Error saving trade to journal:", err);
        showToast("Network error saving trade.", "error");
    });
};

function renderJournal() {
    updateJournalSortUI();
    const fullJournal = getJournalData();
    const tbody = document.getElementById('journal-table-body');
    const countEl = document.getElementById('journal-filter-count');
    if (!tbody) return;

    updateJournalStats(fullJournal);

    const statusFilter = window._journalStatusFilter || 'all';
    const searchQ = window._journalSearchQuery || '';

    const filteredJournal = fullJournal.filter(trade => {
        const st = String(trade.status || 'open').toLowerCase();
        if (statusFilter === 'open' && st !== 'open') return false;
        if (statusFilter === 'stopped' && st !== 'stopped') return false;
        if (statusFilter === 'closed' && (st === 'open' || st === 'stopped')) return false;

        if (searchQ) {
            const haystack = `${trade.ticker || ''} ${trade.name || ''} ${trade.setupLabel || ''} ${trade.notes || ''}`.toUpperCase();
            if (!haystack.includes(searchQ)) return false;
        }
        return true;
    });

    if (countEl) {
        countEl.textContent = filteredJournal.length === fullJournal.length
            ? `${fullJournal.length} trade${fullJournal.length === 1 ? '' : 's'}`
            : `${filteredJournal.length} of ${fullJournal.length} trades`;
    }

    if (!filteredJournal || filteredJournal.length === 0) {
        const emptyMsg = fullJournal.length === 0
            ? 'No trades logged yet. Click Log Trade or click + on any Watchlist row.'
            : 'No trades match the active filter.';
        tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding: 2rem; color: var(--color-text-secondary);">${escapeHtml(emptyMsg)}</td></tr>`;
        if (window._journalAnalyticsOpen) renderJournalEquityCurve(fullJournal);
        return;
    }

    const fmtAmt = (val) => {
        if (val === null || val === undefined || isNaN(val)) return '—';
        const num = Number(val);
        return num.toLocaleString('en-IN', { minimumFractionDigits: num % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
    };

    let html = '';
    filteredJournal.forEach(trade => {
        const metrics = computeJournalMetrics(trade);
        const stLower = String(trade.status || 'open').toLowerCase();
        const isClosed = stLower !== 'open';
        const safeId = escapeHtml(trade.id);
        const safeTicker = escapeHtml(trade.ticker);
        const safeDate = escapeHtml(trade.date);
        const safeSetup = escapeHtml(trade.setupLabel || 'Manual');
        const safeNotes = escapeHtml(trade.notes || '');

        let statusClass = 'j-status-neutral';
        let statusLabel = stLower.toUpperCase();
        if (stLower === 'open') {
            statusClass = 'j-status-open';
            statusLabel = 'OPEN';
        } else if (stLower === 'stopped') {
            statusClass = 'j-status-loss';
            statusLabel = 'STOPPED';
        } else if (stLower.startsWith('hit-') || (metrics.displayPnl !== null && metrics.displayPnl > 0)) {
            statusClass = 'j-status-win';
        } else if (metrics.displayPnl !== null && metrics.displayPnl < 0) {
            statusClass = 'j-status-loss';
        }

        const pnlColor = metrics.displayPnl > 0
            ? 'var(--color-success, #34d399)'
            : (metrics.displayPnl < 0 ? 'var(--color-danger, #f87171)' : 'var(--color-text-primary)');
        const pnlPrefix = metrics.displayPnl > 0 ? '+' : '';
        const pnlText = metrics.displayPnl !== null ? `${pnlPrefix}₹${fmtAmt(metrics.displayPnl)}` : '—';
        const rPrefix = metrics.displayR > 0 ? '+' : '';
        const rText = metrics.displayR !== null && !isNaN(metrics.displayR)
            ? `${rPrefix}${Number(metrics.displayR).toFixed(2)}R${!isClosed ? ' (Open)' : ''}`
            : (!isClosed ? 'Open' : '—');

        const cmpOrExitPrice = isClosed ? trade.exitPrice : metrics.currentPrice;
        const cmpOrExitText = cmpOrExitPrice !== null && cmpOrExitPrice !== undefined && !isNaN(cmpOrExitPrice)
            ? `₹${fmtAmt(cmpOrExitPrice)}`
            : '—';
        const cmpSubText = isClosed && trade.exitDate
            ? `Exit ${escapeHtml(trade.exitDate)}`
            : (!isClosed && metrics.currentPrice !== null ? 'CMP Live' : 'Pending');

        const rowHighlightClass = trade.id === window.lastJournalId
            ? 'journal-row--recent'
            : (stLower === 'open' ? 'j-row-open' : (metrics.displayPnl > 0 ? 'j-row-win' : (metrics.displayPnl < 0 ? 'j-row-loss' : '')));

        const t1Str = trade.target1 ? `T1 ₹${fmtAmt(trade.target1)}` : '—';
        const t23Parts = [];
        if (trade.target2) t23Parts.push(`T2 ₹${fmtAmt(trade.target2)}`);
        if (trade.target3) t23Parts.push(`T3 ₹${fmtAmt(trade.target3)}`);
        const t23Html = t23Parts.length > 0 ? `<span class="j-target-secondary">${t23Parts.join(' · ')}</span>` : '';

        const closeBtnHtml = !isClosed
            ? `<button type="button" class="j-act-btn j-act-close" onclick="window.openCloseTradeModal('${safeId}')" title="Close Trade (@T1/@Stop/@CMP)">Close</button>`
            : '';

        const noteTooltipAttr = safeNotes ? `data-tip="${safeNotes}"` : '';

        html += `<tr class="${rowHighlightClass}">
            <td class="text-left">${safeDate}</td>
            <td class="text-left">
                <div class="j-ticker-cell">
                    <button type="button" class="j-ticker-link" onclick="event.stopPropagation(); openTradingView('${safeTicker}', event)" title="Open Chart (Shift+Click for TradingView)">${safeTicker}</button>
                    ${safeNotes ? `<span class="j-sub-meta" ${noteTooltipAttr} style="max-width:96px; overflow:hidden; text-overflow:ellipsis;">${safeNotes}</span>` : ''}
                </div>
            </td>
            <td class="text-right">
                <div style="font-weight: 700;">${cmpOrExitText}</div>
                <div class="j-sub-meta">${cmpSubText}</div>
            </td>
            <td class="text-left"><span class="j-setup-pill" title="${safeSetup}">${safeSetup}</span></td>
            <td class="text-right">₹${fmtAmt(trade.entry)}</td>
            <td class="text-right">₹${fmtAmt(trade.stop)}</td>
            <td class="text-left">
                <div class="j-targets-stack">
                    <span class="j-target-primary">${t1Str}</span>
                    ${t23Html}
                </div>
            </td>
            <td class="text-right">₹${fmtAmt(trade.riskAmount)}</td>
            <td class="text-right" style="font-weight: 600;">${parseInt(trade.qty, 10) || 0}</td>
            <td class="text-center"><span class="j-status-badge ${statusClass}">${escapeHtml(statusLabel)}</span></td>
            <td class="text-right">
                <div class="j-pnl-stack" style="color: ${pnlColor}; font-weight: 700;">
                    <span>${pnlText}</span>
                    <span class="j-r-sub">${rText}</span>
                </div>
            </td>
            <td class="text-center">
                <div class="j-actions-row">
                    ${closeBtnHtml}
                    <button type="button" class="j-act-btn btn-edit" onclick="window.openEditTradeModal('${safeId}')" title="Edit Entry">
                        <i data-lucide="edit-2" style="width: 12px; height: 12px;"></i>
                    </button>
                    <button type="button" class="j-act-btn j-act-del btn-delete" onclick="window.removeTradeFromJournal('${safeId}', this)" title="Delete Entry">
                        <i data-lucide="trash-2" style="width: 12px; height: 12px;"></i>
                    </button>
                </div>
            </td>
        </tr>`;
    });

    tbody.innerHTML = html;
    window.initIcons(tbody);

    if (window._journalAnalyticsOpen) {
        renderJournalEquityCurve(fullJournal);
        fetchJournalBiasAnalysis();
    }
}

function updateJournalStats(journal) {
    const items = journal || [];
    const totalTrades = items.length;
    let openCount = 0;
    let closedCount = 0;
    let wins = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let totalR = 0;
    let rCount = 0;
    let bestR = null;
    let totalRealizedPnL = 0;
    let totalUnrealizedPnL = 0;
    let totalOpenRisk = 0;

    items.forEach(t => {
        const entry = parseFloat(t.entry) || 0;
        const stop = parseFloat(t.stop) || 0;
        const qty = parseInt(t.qty, 10) || 0;
        const isClosed = isJournalTradeClosed(t);

        if (isClosed && t.pnl !== null && t.pnl !== undefined) {
            closedCount++;
            const pnl = parseFloat(t.pnl) || 0;
            totalRealizedPnL += pnl;
            if (pnl > 0) {
                wins++;
                grossProfit += pnl;
            } else if (pnl < 0) {
                grossLoss += Math.abs(pnl);
            }
            if (t.rAchieved !== null && t.rAchieved !== undefined && !isNaN(parseFloat(t.rAchieved))) {
                const rVal = parseFloat(t.rAchieved);
                totalR += rVal;
                rCount++;
                if (bestR === null || rVal > bestR) bestR = rVal;
            }
        } else if (!isClosed) {
            openCount++;
            const posRisk = (entry > stop && qty > 0)
                ? (entry - stop) * qty
                : (parseFloat(t.riskAmount) || 0);
            totalOpenRisk += Math.max(0, posRisk);

            const cmp = resolveLiveStockPrice(t.ticker);
            if (cmp !== null) {
                totalUnrealizedPnL += (cmp - entry) * qty;
            }
        }
    });

    const winRate = closedCount > 0 ? ((wins / closedCount) * 100).toFixed(1) : '0';
    const avgR = rCount > 0 ? (totalR / rCount).toFixed(2) : '0.00';
    const profitFactorText = grossLoss > 0
        ? `PF ${(grossProfit / grossLoss).toFixed(2)}`
        : (grossProfit > 0 ? 'PF ∞' : 'PF —');
    const netPnL = totalRealizedPnL + totalUnrealizedPnL;

    const fmtInr = (val) => {
        const sign = val > 0 ? '+' : (val < 0 ? '-' : '');
        return `${sign}₹${Math.abs(val).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
    };
    const fmtCompactInr = (val) => {
        const sign = val > 0 ? '+' : (val < 0 ? '-' : '');
        const abs = Math.abs(val);
        if (abs >= 100000) return `${sign}₹${(abs / 100000).toFixed(2)}L`;
        if (abs >= 10000) return `${sign}₹${(abs / 1000).toFixed(1)}k`;
        return `${sign}₹${abs.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
    };

    const openRiskEl = document.getElementById('journal-open-risk');
    const openRiskSubEl = document.getElementById('journal-open-risk-sub');
    if (openRiskEl) openRiskEl.textContent = `₹${Math.round(totalOpenRisk).toLocaleString('en-IN')}`;
    if (openRiskSubEl) openRiskSubEl.textContent = `${openCount} open position${openCount === 1 ? '' : 's'}`;

    const totalEl = document.getElementById('journal-total-trades');
    const splitEl = document.getElementById('journal-trades-split');
    if (totalEl) totalEl.textContent = String(totalTrades);
    if (splitEl) splitEl.textContent = `${openCount} open · ${closedCount} closed`;

    const winEl = document.getElementById('journal-win-rate');
    const pfEl = document.getElementById('journal-profit-factor');
    if (winEl) winEl.textContent = `${winRate}%`;
    if (pfEl) pfEl.textContent = profitFactorText;

    const avgREl = document.getElementById('journal-avg-r');
    const bestREl = document.getElementById('journal-best-r');
    if (avgREl) avgREl.textContent = `${Number(avgR) > 0 ? '+' : ''}${avgR}R`;
    if (bestREl) bestREl.textContent = bestR !== null ? `Best ${bestR > 0 ? '+' : ''}${bestR.toFixed(2)}R` : 'Expectancy —';

    const pnlEl = document.getElementById('journal-total-pnl');
    const pnlSplitEl = document.getElementById('journal-pnl-split');
    if (pnlEl) {
        pnlEl.textContent = fmtInr(netPnL);
        pnlEl.style.color = netPnL > 0 ? 'var(--color-success, #34d399)' : (netPnL < 0 ? 'var(--color-danger, #f87171)' : '');
    }
    if (pnlSplitEl) {
        pnlSplitEl.textContent = `Rlzd ${fmtCompactInr(totalRealizedPnL)} · Open ${fmtCompactInr(totalUnrealizedPnL)}`;
    }
}

window.renderJournal = renderJournal;

window.exportJournalToExcel = function() {
    const journal = getJournalData();
    if (!journal || journal.length === 0) {
        showToast("No trades to export.", "info");
        return;
    }
    if (typeof XLSX === 'undefined') {
        showToast("Excel export library is still loading. Try again in a moment.", "warning");
        return;
    }

    const exportData = journal.map(trade => {
        const metrics = computeJournalMetrics(trade);
        return {
            "Date": trade.date,
            "Exit Date": trade.exitDate || '',
            "Ticker": trade.ticker,
            "Setup": trade.setupLabel,
            "Entry Price": trade.entry,
            "Stop Loss": trade.stop,
            "Current/Exit Price": trade.exitPrice || metrics.currentPrice || '',
            "Target 1": trade.target1,
            "Target 2": trade.target2,
            "Target 3": trade.target3,
            "Quantity": trade.qty,
            "Risk Amount": trade.riskAmount,
            "Status": trade.status,
            "PnL": metrics.displayPnl !== null ? Number(metrics.displayPnl).toFixed(2) : '',
            "R-Achieved": metrics.displayR !== null ? Number(metrics.displayR).toFixed(2) : '',
            "Notes": trade.notes
        };
    });

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Trade Journal");

    const today = new Date().toISOString().split('T')[0];
    XLSX.writeFile(wb, `Trade_Journal_${today}.xlsx`);
    showToast("Exported Trade Journal workbook.", "success");
};

window.removeTradeFromJournal = function(tradeId, triggerBtn = null) {
    if (triggerBtn && !triggerBtn.classList.contains('confirming')) {
        triggerBtn.classList.add('confirming');
        triggerBtn.title = 'Click again within 3s to confirm deletion';
        showToast("Click delete again to confirm removing trade.", "info");
        setTimeout(() => {
            if (triggerBtn.isConnected) {
                triggerBtn.classList.remove('confirming');
                triggerBtn.title = 'Delete Entry';
            }
        }, 3000);
        return;
    }
    if (triggerBtn) triggerBtn.classList.remove('confirming');

    fetch(`/api/journal/${tradeId}`, {
        method: 'DELETE'
    })
    .then(res => res.json())
    .then(resData => {
        if (resData.success) {
            journalData = journalData.filter(t => t.id !== tradeId);
            renderJournal();
            showToast("Trade removed from Journal.", "info");
        } else {
            showToast("Failed to delete trade: " + (resData.error || 'Unknown error'), "error");
        }
    })
    .catch(err => {
        console.error("Error deleting trade:", err);
        showToast("Network error deleting trade.", "error");
    });
};

window.openManualTradeForTicker = function(symbol) {
    window.openManualTradeModal();
    const clean = String(symbol || '').trim().toUpperCase();
    const tickerEl = document.getElementById('manual-trade-ticker');
    if (tickerEl && clean) {
        tickerEl.value = clean;
        window.fillManualEntryCmp({ silent: true });
    }
};

window.fillManualEntryCmp = function(opts = {}) {
    const ticker = (document.getElementById('manual-trade-ticker')?.value || '').trim().toUpperCase();
    if (!ticker) {
        if (!opts.silent) showToast("Type a ticker symbol first.", "info");
        return;
    }
    const cmp = resolveLiveStockPrice(ticker);
    if (cmp === null) {
        if (!opts.silent) showToast(`No live/cached price found for ${ticker}. Enter price manually.`, "warning");
        return;
    }
    const entryEl = document.getElementById('manual-trade-entry');
    if (entryEl) {
        entryEl.value = cmp.toFixed(2);
        window.updateManualTradeCalc();
    }
};

window.openManualTradeModal = function() {
    const overlay = document.getElementById('manual-trade-modal-overlay');
    if (!overlay) return;

    document.getElementById('manual-trade-date').value = new Date().toISOString().split('T')[0];
    document.getElementById('manual-trade-ticker').value = '';
    document.getElementById('manual-trade-setup').value = '';
    document.getElementById('manual-trade-entry').value = '';
    document.getElementById('manual-trade-stop').value = '';
    document.getElementById('manual-trade-notes').value = '';
    const qtyInput = document.getElementById('manual-trade-qty');
    if (qtyInput) {
        qtyInput.value = '';
        qtyInput.disabled = true;
        qtyInput.placeholder = 'Auto-calc';
        qtyInput.style.opacity = '0.6';
    }
    const modeBtn = document.getElementById('manual-trade-qty-mode-btn');
    if (modeBtn) {
        modeBtn.textContent = 'AUTO';
        modeBtn.classList.add('active');
    }
    window._manualQtyMode = 'auto';

    const preview = document.getElementById('manual-trade-calc-preview');
    if (preview) preview.style.display = 'none';

    overlay.classList.remove('hidden');
    window.initIcons(overlay);
    setTimeout(() => { const el = document.getElementById('manual-trade-ticker'); if (el) el.focus(); }, 50);
};

window.closeManualTradeModal = function() {
    const overlay = document.getElementById('manual-trade-modal-overlay');
    if (overlay) overlay.classList.add('hidden');
    window._manualQtyMode = 'auto';
};

window.toggleManualQtyMode = function() {
    const isAuto = (window._manualQtyMode || 'auto') === 'auto';
    window._manualQtyMode = isAuto ? 'manual' : 'auto';
    const qtyInput = document.getElementById('manual-trade-qty');
    const modeBtn = document.getElementById('manual-trade-qty-mode-btn');
    if (window._manualQtyMode === 'manual') {
        qtyInput.disabled = false;
        qtyInput.placeholder = 'Enter qty';
        qtyInput.style.opacity = '1';
        qtyInput.focus();
        if (modeBtn) {
            modeBtn.textContent = 'MANUAL';
            modeBtn.classList.remove('active');
        }
        window.updateManualTradeCalc();
    } else {
        qtyInput.disabled = true;
        qtyInput.style.opacity = '0.6';
        if (modeBtn) {
            modeBtn.textContent = 'AUTO';
            modeBtn.classList.add('active');
        }
        window.updateManualTradeCalc();
    }
};

window.onManualQtyInput = function() {
    if (window._manualQtyMode !== 'manual') return;
    window.updateManualTradeCalc();
};

window.updateManualTradeCalc = function() {
    const entry = parseFloat(document.getElementById('manual-trade-entry').value);
    const stop = parseFloat(document.getElementById('manual-trade-stop').value);
    const riskBudget = parseFloat(document.getElementById('manual-trade-risk').value) || 5000;
    const preview = document.getElementById('manual-trade-calc-preview');
    const qtyInput = document.getElementById('manual-trade-qty');

    if (!entry || !stop || isNaN(entry) || isNaN(stop) || stop >= entry) {
        if (preview) preview.style.display = 'none';
        if (qtyInput && (window._manualQtyMode || 'auto') === 'auto') qtyInput.value = '';
        return;
    }
    const riskPerShare = entry - stop;
    const autoQty = Math.max(1, Math.floor(riskBudget / riskPerShare));

    if ((window._manualQtyMode || 'auto') === 'auto' && qtyInput) {
        qtyInput.value = autoQty;
    }

    const manualQty = parseInt(qtyInput?.value, 10);
    const isManual = window._manualQtyMode === 'manual' && manualQty > 0;
    const displayQty = isManual ? manualQty : autoQty;
    const actualRisk = displayQty * riskPerShare;

    if (preview) preview.style.display = 'flex';
    const elQty = document.getElementById('preview-qty');
    const elPos = document.getElementById('preview-position');
    const elRps = document.getElementById('preview-risk-per-share');
    const elActRisk = document.getElementById('preview-actual-risk');
    const elRiskNote = document.getElementById('preview-risk-mode-note');
    const elT1 = document.getElementById('preview-t1');
    const elT2 = document.getElementById('preview-t2');
    const elT3 = document.getElementById('preview-t3');

    if (elQty) elQty.textContent = displayQty.toLocaleString('en-IN');
    if (elPos) elPos.textContent = '₹' + Math.round(displayQty * entry).toLocaleString('en-IN');
    if (elRps) elRps.textContent = '₹' + riskPerShare.toFixed(2);
    if (elActRisk) elActRisk.textContent = '₹' + Math.round(actualRisk).toLocaleString('en-IN');
    if (elRiskNote) {
        elRiskNote.textContent = isManual
            ? `Manual Qty (Planned ₹${Math.round(riskBudget).toLocaleString('en-IN')})`
            : 'Auto-sized to risk budget';
    }
    if (elT1) elT1.textContent = '₹' + (entry + riskPerShare * 1.5).toFixed(2);
    if (elT2) elT2.textContent = '₹' + (entry + riskPerShare * 2.0).toFixed(2);
    if (elT3) elT3.textContent = '₹' + (entry + riskPerShare * 3.0).toFixed(2);
};

window.saveManualTrade = function() {
    const ticker = document.getElementById('manual-trade-ticker').value.trim().toUpperCase();
    const date = document.getElementById('manual-trade-date').value;
    const setup = document.getElementById('manual-trade-setup').value.trim();
    const entry = parseFloat(document.getElementById('manual-trade-entry').value);
    const stop = parseFloat(document.getElementById('manual-trade-stop').value);
    const riskBudget = parseFloat(document.getElementById('manual-trade-risk').value) || 5000;
    const notes = document.getElementById('manual-trade-notes').value.trim();
    const manualQtyVal = parseInt(document.getElementById('manual-trade-qty')?.value, 10);

    if (!ticker || !entry || !stop || isNaN(entry) || isNaN(stop)) {
        showToast("Please provide a valid Ticker, Entry Price, and Stop Loss.", "warning");
        return;
    }

    if (stop >= entry) {
        showToast("Stop Loss must be strictly below Entry Price.", "error");
        return;
    }

    const riskPerShare = entry - stop;
    const isManualMode = window._manualQtyMode === 'manual';
    const qty = (isManualMode && manualQtyVal > 0)
        ? manualQtyVal
        : Math.max(Math.floor(riskBudget / riskPerShare), 1);

    // Record exact position risk in both modes (crucial when MANUAL qty overrides budget)
    const effectiveRiskAmount = isManualMode
        ? Number((riskPerShare * qty).toFixed(2))
        : Number(riskBudget.toFixed(2));

    const newTrade = {
        id: 'manual-' + Date.now() + '-' + ticker,
        ticker: ticker,
        name: ticker,
        date: date || new Date().toISOString().split('T')[0],
        setupLabel: setup || 'Manual Entry',
        swingband: 'manual',
        entry: entry,
        entryType: 'Manual',
        stop: stop,
        target1: Number((entry + riskPerShare * 1.5).toFixed(2)),
        target2: Number((entry + riskPerShare * 2.0).toFixed(2)),
        target3: Number((entry + riskPerShare * 3.0).toFixed(2)),
        riskAmount: effectiveRiskAmount,
        qty: qty,
        status: 'open',
        exitPrice: null,
        exitDate: null,
        pnl: null,
        rAchieved: null,
        notes: notes
    };

    const btn = document.getElementById('btn-add-manual-trade');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.7'; }

    fetch('/api/journal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newTrade)
    })
    .then(res => res.json())
    .then(resData => {
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
        if (resData.success) {
            journalData.unshift(newTrade);
            window.lastJournalId = newTrade.id;
            renderJournal();
            closeManualTradeModal();
            showToast(`Logged ${qty} shares of ${ticker} to Journal.`, "success");
        } else {
            showToast("Failed to save manual trade: " + (resData.error || 'Unknown error'), "error");
        }
    })
    .catch(err => {
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
        console.error("Error saving manual trade:", err);
        showToast("Network error saving trade.", "error");
    });
};

window.openEditTradeModal = function(tradeId) {
    const journal = getJournalData();
    const trade = journal.find(t => t.id === tradeId);
    if (!trade) return;

    document.getElementById('edit-trade-id').value = trade.id;
    document.getElementById('edit-trade-ticker').value = trade.ticker;
    document.getElementById('edit-trade-date').value = trade.date;
    document.getElementById('edit-trade-setup').value = trade.setupLabel || '';
    document.getElementById('edit-trade-entry').value = trade.entry;
    document.getElementById('edit-trade-stop').value = trade.stop;
    document.getElementById('edit-trade-qty').value = trade.qty;
    document.getElementById('edit-trade-t1').value = trade.target1 || '';
    document.getElementById('edit-trade-t2').value = trade.target2 || '';
    document.getElementById('edit-trade-t3').value = trade.target3 || '';
    document.getElementById('edit-trade-status').value = trade.status || 'open';
    document.getElementById('edit-trade-exit').value = trade.exitPrice != null ? trade.exitPrice : '';
    document.getElementById('edit-trade-exit-date').value = trade.exitDate || '';
    document.getElementById('edit-trade-notes').value = trade.notes || '';

    const overlay = document.getElementById('edit-trade-modal-overlay');
    if (overlay) {
        overlay.classList.remove('hidden');
        window.initIcons(overlay);
    }
};

window.closeEditTradeModal = function() {
    const overlay = document.getElementById('edit-trade-modal-overlay');
    if (overlay) overlay.classList.add('hidden');
};

window.saveEditedTrade = function() {
    const tradeId = document.getElementById('edit-trade-id').value;
    const ticker = document.getElementById('edit-trade-ticker').value.trim().toUpperCase();
    const date = document.getElementById('edit-trade-date').value;
    const setup = document.getElementById('edit-trade-setup').value.trim();
    const entry = parseFloat(document.getElementById('edit-trade-entry').value);
    const stop = parseFloat(document.getElementById('edit-trade-stop').value);
    const qty = parseInt(document.getElementById('edit-trade-qty').value, 10);
    const t1Input = parseFloat(document.getElementById('edit-trade-t1')?.value);
    const t2Input = parseFloat(document.getElementById('edit-trade-t2')?.value);
    const t3Input = parseFloat(document.getElementById('edit-trade-t3')?.value);
    const status = document.getElementById('edit-trade-status').value;
    const exitPriceStr = document.getElementById('edit-trade-exit').value;
    const exitDateInput = document.getElementById('edit-trade-exit-date')?.value || '';
    const notes = document.getElementById('edit-trade-notes').value.trim();

    if (!ticker || !entry || !stop || isNaN(entry) || isNaN(stop) || isNaN(qty) || qty <= 0) {
        showToast("Please provide valid Ticker, Entry, Stop, and Qty.", "warning");
        return;
    }
    if (stop >= entry) {
        showToast("Stop Loss must be strictly below Entry Price.", "error");
        return;
    }

    const index = journalData.findIndex(t => t.id === tradeId);
    if (index === -1) return;
    const trade = journalData[index];

    const riskPerShare = entry - stop;
    const target1 = !isNaN(t1Input) && t1Input > 0 ? t1Input : Number((entry + riskPerShare * 1.5).toFixed(2));
    const target2 = !isNaN(t2Input) && t2Input > 0 ? t2Input : Number((entry + riskPerShare * 2.0).toFixed(2));
    const target3 = !isNaN(t3Input) && t3Input > 0 ? t3Input : Number((entry + riskPerShare * 3.0).toFixed(2));
    const riskAmount = Number((riskPerShare * qty).toFixed(2));

    const exitPrice = parseFloat(exitPriceStr);
    if (status !== 'open' && (isNaN(exitPrice) || exitPrice <= 0)) {
        showToast("Provide an Exit Price when marking a trade closed/stopped.", "warning");
        return;
    }

    let exitPriceVal = null;
    let exitDateVal = null;
    let pnlVal = null;
    let rAchievedVal = null;

    if (status !== 'open' && !isNaN(exitPrice)) {
        exitPriceVal = exitPrice;
        exitDateVal = exitDateInput || trade.exitDate || new Date().toISOString().split('T')[0];
        pnlVal = Number(((exitPrice - entry) * qty).toFixed(2));
        rAchievedVal = riskAmount > 0 ? Number((pnlVal / riskAmount).toFixed(2)) : 0;
    }

    const updatedFields = {
        ticker,
        name: ticker,
        date,
        setupLabel: setup || 'Manual Entry',
        entry,
        stop,
        qty,
        status,
        notes,
        target1,
        target2,
        target3,
        riskAmount,
        exitPrice: exitPriceVal,
        exitDate: exitDateVal,
        pnl: pnlVal,
        rAchieved: rAchievedVal
    };

    fetch(`/api/journal/${tradeId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedFields)
    })
    .then(res => res.json())
    .then(resData => {
        if (resData.success) {
            Object.assign(trade, updatedFields);
            renderJournal();
            closeEditTradeModal();
            showToast(`Updated trade ${ticker}.`, "success");
        } else {
            showToast("Failed to save edited trade: " + (resData.error || 'Unknown error'), "error");
        }
    })
    .catch(err => {
        console.error("Error saving edited trade:", err);
        showToast("Network error saving edited trade.", "error");
    });
};

window.openCloseTradeModal = function(tradeId) {
    const trade = (journalData || []).find(t => t.id === tradeId);
    if (!trade) return;

    const overlay = document.getElementById('close-trade-modal-overlay');
    if (!overlay) return;

    document.getElementById('close-trade-id').value = trade.id;
    document.getElementById('close-trade-ticker-title').textContent = trade.ticker;
    document.getElementById('close-trade-entry-summary').textContent =
        `Entry ₹${Number(trade.entry).toFixed(2)} · Stop ₹${Number(trade.stop).toFixed(2)} · Qty ${trade.qty}`;
    document.getElementById('close-trade-exit-date').value = new Date().toISOString().split('T')[0];
    document.getElementById('close-trade-notes').value = trade.notes || '';

    const cmp = resolveLiveStockPrice(trade.ticker);
    const chipsWrap = document.getElementById('close-price-chips');
    const chips = [];
    if (cmp !== null) chips.push({ label: `@CMP ₹${cmp.toFixed(1)}`, price: cmp, outcome: cmp <= trade.stop ? 'stopped' : (trade.target1 && cmp >= trade.target1 ? 'hit-t1' : 'manual-exit') });
    if (trade.target1) chips.push({ label: `@T1 ₹${Number(trade.target1).toFixed(1)}`, price: Number(trade.target1), outcome: 'hit-t1' });
    if (trade.target2) chips.push({ label: `@T2 ₹${Number(trade.target2).toFixed(1)}`, price: Number(trade.target2), outcome: 'hit-t2' });
    if (trade.target3) chips.push({ label: `@T3 ₹${Number(trade.target3).toFixed(1)}`, price: Number(trade.target3), outcome: 'hit-t3' });
    if (trade.stop) chips.push({ label: `@Stop ₹${Number(trade.stop).toFixed(1)}`, price: Number(trade.stop), outcome: 'stopped' });

    if (chipsWrap) {
        chipsWrap.innerHTML = chips.map((c, idx) =>
            `<button type="button" class="wj-chip-btn ${c.outcome === 'stopped' ? 'chip-stop' : ''}" onclick="window.applyClosePriceChip(${Number(c.price).toFixed(2)}, '${c.outcome}')" data-chip-idx="${idx}">${escapeHtml(c.label)}</button>`
        ).join('');
    }

    const defaultPrice = cmp !== null ? cmp : (trade.target1 || trade.entry);
    const defaultOutcome = cmp !== null
        ? (cmp <= trade.stop ? 'stopped' : (trade.target1 && cmp >= trade.target1 ? 'hit-t1' : 'manual-exit'))
        : (trade.target1 ? 'hit-t1' : 'manual-exit');

    document.getElementById('close-trade-exit-price').value = Number(defaultPrice).toFixed(2);
    window.selectCloseOutcome(defaultOutcome);
    window.updateCloseTradePreview();

    overlay.classList.remove('hidden');
    window.initIcons(overlay);
};

window.closeCloseTradeModal = function() {
    const overlay = document.getElementById('close-trade-modal-overlay');
    if (overlay) overlay.classList.add('hidden');
};

window.selectCloseOutcome = function(outcome) {
    const hidden = document.getElementById('close-trade-status');
    if (hidden) hidden.value = outcome || 'manual-exit';
    document.querySelectorAll('#close-outcome-pills .wj-chip-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.outcome === outcome);
    });
};

window.applyClosePriceChip = function(price, outcome) {
    const input = document.getElementById('close-trade-exit-price');
    if (input) input.value = Number(price).toFixed(2);
    if (outcome) window.selectCloseOutcome(outcome);
    window.updateCloseTradePreview();
};

window.updateCloseTradePreview = function() {
    const tradeId = document.getElementById('close-trade-id')?.value;
    const trade = (journalData || []).find(t => t.id === tradeId);
    const exitPrice = parseFloat(document.getElementById('close-trade-exit-price')?.value);
    const pnlEl = document.getElementById('close-preview-pnl');
    const rEl = document.getElementById('close-preview-r');
    const pctEl = document.getElementById('close-preview-pct');
    if (!trade || !pnlEl || !rEl || !pctEl) return;

    if (isNaN(exitPrice) || exitPrice <= 0) {
        pnlEl.textContent = '—';
        rEl.textContent = '—';
        pctEl.textContent = '—';
        return;
    }

    const entry = parseFloat(trade.entry) || 0;
    const stop = parseFloat(trade.stop) || 0;
    const qty = parseInt(trade.qty, 10) || 0;
    const pnl = (exitPrice - entry) * qty;
    const risk = parseFloat(trade.riskAmount) > 0 ? parseFloat(trade.riskAmount) : Math.max(0, (entry - stop) * qty);
    const rMult = risk > 0 ? (pnl / risk) : 0;
    const retPct = entry > 0 ? ((exitPrice - entry) / entry) * 100 : 0;

    const col = pnl >= 0 ? 'var(--color-success, #34d399)' : 'var(--color-danger, #f87171)';
    const sign = pnl > 0 ? '+' : '';
    pnlEl.textContent = `${sign}₹${Math.round(pnl).toLocaleString('en-IN')}`;
    pnlEl.style.color = col;
    rEl.textContent = `${rMult > 0 ? '+' : ''}${rMult.toFixed(2)}R`;
    rEl.style.color = col;
    pctEl.textContent = `${retPct > 0 ? '+' : ''}${retPct.toFixed(1)}%`;
    pctEl.style.color = col;
};

window.submitCloseTrade = function() {
    const tradeId = document.getElementById('close-trade-id')?.value;
    const status = document.getElementById('close-trade-status')?.value || 'manual-exit';
    const exitPrice = parseFloat(document.getElementById('close-trade-exit-price')?.value);
    const exitDate = document.getElementById('close-trade-exit-date')?.value || new Date().toISOString().split('T')[0];
    const notes = document.getElementById('close-trade-notes')?.value.trim() || '';

    if (!tradeId || isNaN(exitPrice) || exitPrice <= 0) {
        showToast("Please enter a valid Exit Price.", "warning");
        return;
    }

    const trade = (journalData || []).find(t => t.id === tradeId);
    if (!trade) return;

    const entry = parseFloat(trade.entry) || 0;
    const stop = parseFloat(trade.stop) || 0;
    const qty = parseInt(trade.qty, 10) || 0;
    const pnl = Number(((exitPrice - entry) * qty).toFixed(2));
    const risk = parseFloat(trade.riskAmount) > 0 ? parseFloat(trade.riskAmount) : Math.max(0, (entry - stop) * qty);
    const rAchieved = risk > 0 ? Number((pnl / risk).toFixed(2)) : 0;

    const payload = {
        status,
        exitPrice,
        exitDate,
        pnl,
        rAchieved,
        notes
    };

    const btn = document.getElementById('btn-confirm-close-trade');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.7'; }

    fetch(`/api/journal/${tradeId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    })
    .then(res => res.json())
    .then(resData => {
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
        if (resData.success) {
            Object.assign(trade, payload);
            window.closeCloseTradeModal();
            renderJournal();
            showToast(`Closed ${trade.ticker} (${status.toUpperCase()}) at ₹${exitPrice.toFixed(2)}.`, "success");
        } else {
            showToast("Failed to close trade: " + (resData.error || 'Unknown error'), "error");
        }
    })
    .catch(err => {
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
        console.error("Error closing trade:", err);
        showToast("Network error closing trade.", "error");
    });
};

window.updateJournalLivePrices = async function(event) {
    const journal = getJournalData();
    const openTickers = [...new Set(journal.filter(t => !isJournalTradeClosed(t)).map(t => t.ticker))];

    if (openTickers.length === 0) {
        showToast("No open trades in the journal to refresh.", "info");
        return;
    }

    const btn = event ? event.currentTarget : document.getElementById('btn-refresh-journal-prices');
    let originalText = '';
    if (btn) {
        originalText = btn.innerHTML;
        btn.innerHTML = `<i data-lucide="loader-2" class="spin-active" style="width: 14px; height: 14px;"></i><span>Refreshing...</span>`;
        btn.disabled = true;
        window.initIcons(btn);
    }

    try {
        const response = await fetch('/api/fetch_symbols', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbols: openTickers })
        });

        if (!response.ok) {
            throw new Error(`Server returned ${response.status}`);
        }

        const data = await response.json();
        if (data.stocks && data.stocks.length > 0) {
            data.stocks.forEach(fetchedStock => {
                watchlistDataMap[fetchedStock.clean_ticker] = fetchedStock;
                const idx = stocksData.findIndex(s => s.clean_ticker === fetchedStock.clean_ticker);
                if (idx !== -1) {
                    stocksData[idx] = Object.assign(stocksData[idx], fetchedStock);
                } else {
                    stocksData.push(fetchedStock);
                }
            });
            renderJournal();
            showToast(`Refreshed live CMP for ${data.stocks.length} open ticker(s).`, "success");
        } else {
            showToast("No price data returned for open tickers.", "warning");
        }
    } catch (err) {
        console.error("Error refreshing live prices:", err);
        showToast("Failed to refresh live prices.", "error");
    } finally {
        if (btn) {
            btn.innerHTML = originalText;
            btn.disabled = false;
            window.initIcons(btn);
        }
    }
};
