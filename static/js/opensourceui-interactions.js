/**
 * MomentumScan × OpenSourceUI Interactions Controller
 * High-performance Vanilla JS implementations for:
 * - Signal Notification Banner (delivery-notification)
 * - Toast Notification System
 * - Spotlight ⌘K Command Palette
 * - Sliding Segmented Control
 * - Download Button with States
 * - Copy to Clipboard
 * - Slide to Confirm
 * - Terminal Log Console
 */

(function () {
  'use strict';

  // =========================================================================
  // 1. Signal Notification Banner (OpenSourceUI delivery-notification)
  // =========================================================================
  const MomentumAlerts = {
    mountId: 'signal-notification-mount',

    getMount() {
      let mount = document.getElementById(this.mountId);
      if (!mount) {
        mount = document.createElement('div');
        mount.id = this.mountId;
        document.body.appendChild(mount);
      }
      return mount;
    },

    /**
     * Display a delivery-notification style breakout banner
     * @param {Object} options
     * @param {string} options.symbol - e.g. "RELIANCE"
     * @param {string} options.status - e.g. "EP Breakout Triggered"
     * @param {string} options.details - e.g. "+3.8% • 3.2x Vol • Near 52W High"
     * @param {string} options.badge - e.g. "HIGH CONVICTION"
     * @param {string} options.alertId - e.g. "#4821"
     * @param {string} options.type - "bull" | "ep" | "alert" | "info"
     * @param {string} options.actionLabel - e.g. "View Chart →"
     * @param {Function} options.onAction - callback when action button clicked
     * @param {number} options.duration - ms before auto dismiss (default 7000)
     */
    showSignal({
      symbol = 'NIFTY',
      status = 'Signal Triggered',
      details = 'Breakout confirmed on high volume',
      badge = 'BREAKOUT',
      alertId = '#SIG-' + Math.floor(1000 + Math.random() * 9000),
      type = 'bull',
      actionLabel = 'Inspect Setup →',
      onAction = null,
      duration = 7500
    } = {}) {
      const mount = this.getMount();

      const banner = document.createElement('output');
      banner.className = `signal-notification-banner type-${type} phase-entering`;
      banner.setAttribute('role', 'status');
      banner.setAttribute('aria-live', 'polite');

      // Icon determination
      let iconName = 'zap';
      if (type === 'bull') iconName = 'trending-up';
      else if (type === 'ep') iconName = 'layers';
      else if (type === 'alert') iconName = 'bell';

      banner.innerHTML = `
        <button type="button" class="signal-banner-close-btn" aria-label="Dismiss alert">
          <i data-lucide="x" style="width: 12px; height: 12px;"></i>
        </button>
        <div class="signal-banner-icon-wrap">
          <i data-lucide="${iconName}" style="width: 20px; height: 20px;"></i>
        </div>
        <div class="signal-banner-content">
          <div class="signal-banner-header">
            <h4 class="signal-banner-status">${status}</h4>
            ${badge ? `<span class="signal-banner-badge">${badge}</span>` : ''}
          </div>
          <p class="signal-banner-meta"><strong>${symbol}</strong>: ${details}</p>
          <div class="signal-banner-footer">
            <span class="signal-banner-id">${alertId}</span>
            ${actionLabel ? `<button type="button" class="signal-banner-action-btn">${actionLabel}</button>` : ''}
          </div>
        </div>
      `;

      mount.appendChild(banner);
      if (window.lucide) window.lucide.createIcons({ root: banner });

      // Animate entry
      requestAnimationFrame(() => {
        banner.classList.remove('phase-entering');
      });

      let dismissTimer = null;

      const dismiss = () => {
        if (dismissTimer) clearTimeout(dismissTimer);
        banner.classList.add('phase-closing');
        setTimeout(() => {
          if (banner.parentNode) banner.parentNode.removeChild(banner);
          // Show collapsed pill trigger matching OpenSourceUI delivery notification pattern
          let existingPill = mount.querySelector('.signal-pill-trigger');
          if (!existingPill) {
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'signal-pill-trigger';
            pill.title = 'Click to show latest momentum signal banner';
            pill.innerHTML = `<span>⚡</span> <span>1 Breakout Signal Active</span>`;
            pill.onclick = () => {
              pill.remove();
              MomentumAlerts.showSignal({ symbol, status, details, badge, alertId, type, actionLabel, onAction, duration: 8000 });
            };
            mount.appendChild(pill);
          }
        }, 260);
      };

      banner.querySelector('.signal-banner-close-btn').addEventListener('click', dismiss);

      if (actionLabel && onAction) {
        const actionBtn = banner.querySelector('.signal-banner-action-btn');
        if (actionBtn) {
          actionBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            onAction({ symbol, status, details });
            dismiss();
          });
        }
      }

      if (duration > 0) {
        dismissTimer = setTimeout(dismiss, duration);
      }

      return banner;
    },

    // =======================================================================
    // 2. Toast Notification System
    // =======================================================================
    toastMountId: 'toast-container',

    getToastMount() {
      let mount = document.getElementById(this.toastMountId);
      if (!mount) {
        mount = document.createElement('div');
        mount.id = this.toastMountId;
        document.body.appendChild(mount);
      }
      return mount;
    },

    toast(message, {
      type = 'success', // 'success' | 'error' | 'info'
      actionLabel = null,
      onAction = null,
      duration = 3800
    } = {}) {
      const mount = this.getToastMount();

      const toastEl = document.createElement('div');
      toastEl.className = `ms-toast type-${type} entering`;

      let icon = 'check';
      if (type === 'error') icon = 'alert-triangle';
      if (type === 'info') icon = 'info';

      toastEl.innerHTML = `
        <div class="ms-toast-icon">
          <i data-lucide="${icon}" style="width: 14px; height: 14px;"></i>
        </div>
        <div class="ms-toast-msg">${message}</div>
        ${actionLabel ? `<button type="button" class="ms-toast-undo">${actionLabel}</button>` : ''}
      `;

      mount.appendChild(toastEl);
      if (window.lucide) window.lucide.createIcons({ root: toastEl });

      requestAnimationFrame(() => {
        toastEl.classList.remove('entering');
      });

      const dismiss = () => {
        toastEl.classList.add('exiting');
        setTimeout(() => {
          if (toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
        }, 220);
      };

      if (actionLabel && onAction) {
        const undoBtn = toastEl.querySelector('.ms-toast-undo');
        if (undoBtn) {
          undoBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            onAction();
            dismiss();
          });
        }
      }

      setTimeout(dismiss, duration);
    }
  };

  window.MomentumAlerts = MomentumAlerts;

  // Platform Detection
  const isMac = typeof navigator !== 'undefined' && 
    ((navigator.platform && navigator.platform.toUpperCase().indexOf('MAC') >= 0) ||
     (navigator.userAgent && navigator.userAgent.toUpperCase().indexOf('MAC') >= 0));

  // Infallible workspace navigation helper
  function navigateToWorkspace(viewName) {
    if (typeof window.switchWorkspace === 'function') {
      try {
        window.switchWorkspace(viewName);
      } catch (err) {
        console.warn('switchWorkspace failed:', err);
      }
    }
    const tab = document.querySelector(`.workspace-tab[data-view="${viewName}"]`);
    if (tab) {
      tab.click();
    }
  }
  window.navigateToWorkspace = navigateToWorkspace;

  // =========================================================================
  // 3. Global Spotlight Bar / ⌘K Command Palette (OpenSourceUI spotlight-bar)
  // =========================================================================
  const SpotlightSearch = {
    isOpen: false,
    activeIndex: 0,
    items: [],
    _modalKeyHandler: null,

    getDefaultItems() {
      return [
        { id: 'view-dashboard', label: 'Go to Dashboard & Market Pulse', category: 'Navigation', icon: 'layout-dashboard', shortcut: isMac ? '⌥1' : 'Alt+D', action: () => navigateToWorkspace('dashboard') },
        { id: 'view-screener', label: 'Open Momentum Screener', category: 'Navigation', icon: 'crosshair', shortcut: isMac ? '⌥2' : 'Alt+S', action: () => navigateToWorkspace('screener') },
        { id: 'view-watchlist', label: 'Watchlist & Trade Journal', category: 'Navigation', icon: 'bookmark', shortcut: isMac ? '⌥3' : 'Alt+W', action: () => navigateToWorkspace('watchlist') },
        { id: 'view-rrg', label: 'RRG Relative Rotation Graph', category: 'Navigation', icon: 'refresh-cw', shortcut: isMac ? '⌥4' : 'Alt+R', action: () => navigateToWorkspace('rrg') },
        { id: 'view-intraday', label: 'Intraday Pro Momentum', category: 'Navigation', icon: 'activity', shortcut: isMac ? '⌥5' : 'Alt+I', action: () => navigateToWorkspace('intraday') },
        { id: 'view-ipo', label: 'IPO Momentum Radar', category: 'Navigation', icon: 'zap', shortcut: isMac ? '⌥6' : 'Alt+O', action: () => navigateToWorkspace('ipo') },
        { id: 'view-ep', label: 'EP (Episodic Pivot) Screener', category: 'Navigation', icon: 'layers', shortcut: isMac ? '⌥7' : 'Alt+E', action: () => navigateToWorkspace('ep') },
        { id: 'view-bull-snort', label: 'Bull Snort Setups', category: 'Navigation', icon: 'star', shortcut: isMac ? '⌥8' : 'Alt+B', action: () => navigateToWorkspace('bull-snort') },
        { id: 'view-multiyear', label: 'Multiyear Breakouts', category: 'Navigation', icon: 'mountain', shortcut: isMac ? '⌥9' : 'Alt+M', action: () => navigateToWorkspace('multiyear-breakout') },
        { id: 'view-mcs', label: 'MCS™ Momentum Composite Score', category: 'Navigation', icon: 'trending-up', shortcut: isMac ? '⌥0' : 'Alt+C', action: () => navigateToWorkspace('momentum-score') },
        { id: 'act-export', label: 'Export Current Screener to CSV/Excel', category: 'Action', icon: 'download', shortcut: isMac ? '⌘E' : 'Alt+X', action: () => (document.getElementById('btn-export') || document.getElementById('btn-export-csv'))?.click() },
        { id: 'act-copy-tv', label: 'Copy Symbols for TradingView Import', category: 'Action', icon: 'copy', shortcut: isMac ? '⌘C' : 'Alt+Y', action: () => window.copyTradingViewSymbols?.() },
        { id: 'act-test-signal', label: 'Show Stage 2 + RS Elite Signal', category: 'Signals', icon: 'bell', shortcut: 'Ctrl+B', action: () => triggerPresetSignal() },
        { id: 'act-rescan', label: 'Run Immediate Market Rescan', category: 'Action', icon: 'refresh-cw', shortcut: isMac ? '⌘R' : 'Alt+Shift+R', action: () => (document.getElementById('btn-scan') || document.getElementById('btn-refresh'))?.click() },
        { id: 'act-terminal', label: 'Toggle Live Scanner Engine Console', category: 'Action', icon: 'terminal', shortcut: isMac ? '⌘T' : 'Alt+T', action: () => TerminalLog.toggle() },
        { id: 'act-shortcuts', label: 'Show Keyboard Shortcuts Cheatsheet', category: 'Help', icon: 'command', shortcut: '?', action: () => KeyboardShortcutsModal.open() }
      ];
    },

    init() {
      this.items = this.getDefaultItems();

      // Universal keyboard listener for Windows laptops and Mac
      document.addEventListener('keydown', (e) => {
        const isEditing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) &&
                          document.activeElement?.id !== 'spotlight-input';

        // 1. ESC closes Spotlight or Shortcuts Modal
        if (e.key === 'Escape') {
          if (this.isOpen) {
            e.preventDefault();
            this.close();
            return;
          }
          const shortcutsModal = document.getElementById('shortcuts-modal');
          if (shortcutsModal && shortcutsModal.style.display === 'flex') {
            shortcutsModal.style.display = 'none';
            return;
          }
        }

        // 2. Spotlight toggle: Ctrl+K or ⌘K
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          this.toggle();
          return;
        }

        // 3. Quick open with '/' when not editing
        if (e.key === '/' && !isEditing && !this.isOpen) {
          e.preventDefault();
          this.open();
          return;
        }

        // 4. Shortcuts guide with '?'
        if (e.key === '?' && !isEditing && !this.isOpen) {
          e.preventDefault();
          KeyboardShortcutsModal.open();
          return;
        }

        if (isEditing) return;

        // 5. Function keys F1 - F10 (Supported directly, including on Windows laptops with Fn keys)
        const fKeyMap = {
          'F1': 'dashboard',
          'F2': 'screener',
          'F3': 'watchlist',
          'F4': 'rrg',
          'F6': 'ipo',
          'F7': 'ep',
          'F8': 'bull-snort',
          'F9': 'multiyear-breakout',
          'F10': 'momentum-score'
        };
        if (fKeyMap[e.key]) {
          e.preventDefault();
          if (this.isOpen) this.close();
          navigateToWorkspace(fKeyMap[e.key]);
          return;
        }

        // 6. Alt + Number (Alt+1 .. Alt+9, Alt+0)
        const altNumMap = {
          '1': 'dashboard',
          '2': 'screener',
          '3': 'watchlist',
          '4': 'rrg',
          '5': 'intraday',
          '6': 'ipo',
          '7': 'ep',
          '8': 'bull-snort',
          '9': 'multiyear-breakout',
          '0': 'momentum-score'
        };
        if (e.altKey && altNumMap[e.key]) {
          e.preventDefault();
          if (this.isOpen) this.close();
          navigateToWorkspace(altNumMap[e.key]);
          return;
        }

        // 7. Alt + Letter navigation (Alt+D, Alt+S, Alt+W, Alt+R, Alt+I, Alt+O, Alt+E, Alt+B, Alt+M, Alt+C)
        const altLetterMap = {
          'd': 'dashboard',
          's': 'screener',
          'w': 'watchlist',
          'r': 'rrg',
          'i': 'intraday',
          'o': 'ipo',
          'e': 'ep',
          'b': 'bull-snort',
          'm': 'multiyear-breakout',
          'c': 'momentum-score'
        };
        if (e.altKey && !e.shiftKey && altLetterMap[e.key.toLowerCase()]) {
          e.preventDefault();
          if (this.isOpen) this.close();
          navigateToWorkspace(altLetterMap[e.key.toLowerCase()]);
          return;
        }

        // 8. Action shortcuts:
        // Alt+T or Ctrl+Shift+T or Ctrl+` -> Toggle Live Terminal
        if ((e.altKey && e.key.toLowerCase() === 't') || 
            ((e.ctrlKey || e.metaKey) && (e.shiftKey && e.key.toLowerCase() === 't' || e.key === '`'))) {
          e.preventDefault();
          if (this.isOpen) this.close();
          TerminalLog.toggle();
          return;
        }

        // Ctrl+B -> Preset Signal
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
          e.preventDefault();
          if (this.isOpen) this.close();
          triggerPresetSignal();
          return;
        }

        // Alt+X or Ctrl+Shift+E -> Export Screener
        if ((e.altKey && e.key.toLowerCase() === 'x') || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'e')) {
          e.preventDefault();
          (document.getElementById('btn-export') || document.getElementById('btn-export-csv'))?.click();
          return;
        }

        // Alt+Y or Ctrl+Shift+C -> Copy Symbols
        if ((e.altKey && e.key.toLowerCase() === 'y') || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c')) {
          e.preventDefault();
          window.copyTradingViewSymbols?.();
          return;
        }

        // Alt+Shift+R or Ctrl+Shift+R -> Rescan
        if ((e.shiftKey && e.altKey && e.key.toLowerCase() === 'r') || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'r')) {
          e.preventDefault();
          (document.getElementById('btn-scan') || document.getElementById('btn-refresh'))?.click();
          return;
        }
      });
    },

    open() {
      if (this.isOpen) return;
      this.isOpen = true;
      this.activeIndex = 0;

      const overlay = document.createElement('div');
      overlay.id = 'spotlight-overlay';
      overlay.className = 'spotlight-overlay';
      overlay.innerHTML = `
        <div class="spotlight-dialog" role="dialog" aria-modal="true" aria-label="Quick Navigation and Command Search">
          <div class="spotlight-search-header">
            <i data-lucide="search" style="width: 18px; height: 18px; color: #64748b;"></i>
            <input type="text" class="spotlight-input" id="spotlight-input" placeholder="Type a ticker symbol, workspace, or command..." autocomplete="off" />
            <span class="spotlight-kbd-badge">ESC to close</span>
          </div>
          <ul class="spotlight-results-list" id="spotlight-results"></ul>
          <div class="spotlight-footer">
            <span>Use <strong>↑</strong> <strong>↓</strong> to navigate • <strong>ENTER</strong> to select</span>
            <span>Quick: <strong>Alt+1..9</strong> or <strong>Fn/F1..F10</strong></span>
          </div>
        </div>
      `;

      document.body.appendChild(overlay);
      if (window.lucide) window.lucide.createIcons({ root: overlay });

      const input = document.getElementById('spotlight-input');
      if (input) input.focus();

      this.renderResults('');

      if (input) {
        input.addEventListener('input', (e) => {
          this.activeIndex = 0;
          this.renderResults(e.target.value.trim().toLowerCase());
        });
      }

      // Dialog-level and window-level key handler so arrows, enter, escape work even if focus blurs
      this._modalKeyHandler = (e) => {
        if (!this.isOpen) return;
        const currentInput = document.getElementById('spotlight-input');
        const query = currentInput ? currentInput.value.trim().toLowerCase() : '';
        const results = this.getFiltered(query);

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          this.activeIndex = (this.activeIndex + 1) % (results.length || 1);
          this.updateActiveItem();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          this.activeIndex = (this.activeIndex - 1 + results.length) % (results.length || 1);
          this.updateActiveItem();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const selected = results[this.activeIndex];
          if (selected) {
            this.execute(selected);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.close();
        }
      };

      window.addEventListener('keydown', this._modalKeyHandler, true);

      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) this.close();
      });
    },

    close() {
      if (this._modalKeyHandler) {
        window.removeEventListener('keydown', this._modalKeyHandler, true);
        this._modalKeyHandler = null;
      }
      const overlay = document.getElementById('spotlight-overlay');
      if (!overlay) {
        this.isOpen = false;
        return;
      }
      overlay.classList.add('closing');
      setTimeout(() => {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        this.isOpen = false;
      }, 180);
    },

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    },

    getFiltered(query) {
      if (!query) return this.items;
      return this.items.filter(item =>
        item.label.toLowerCase().includes(query) ||
        item.category.toLowerCase().includes(query) ||
        (item.shortcut && item.shortcut.toLowerCase().includes(query))
      );
    },

    renderResults(query) {
      const list = document.getElementById('spotlight-results');
      if (!list) return;

      const filtered = this.getFiltered(query);
      if (filtered.length === 0) {
        list.innerHTML = `
          <li style="padding: 24px; text-align: center; color: #64748b; font-size: 13px;">
            No matching commands or tickers found. Press <kbd>ESC</kbd> to return.
          </li>
        `;
        return;
      }

      list.innerHTML = filtered.map((item, idx) => `
        <li class="spotlight-item ${idx === this.activeIndex ? 'active' : ''}" data-idx="${idx}">
          <div class="spotlight-item-left">
            <span class="spotlight-item-icon">
              <i data-lucide="${item.icon || 'sparkles'}" style="width: 16px; height: 16px;"></i>
            </span>
            <span class="spotlight-item-title">${item.label}</span>
            <span class="spotlight-item-sub">• ${item.category}</span>
          </div>
          ${item.shortcut ? `<span class="spotlight-item-shortcut">${item.shortcut}</span>` : ''}
        </li>
      `).join('');

      if (window.lucide) window.lucide.createIcons({ root: list });

      list.querySelectorAll('.spotlight-item').forEach(el => {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = parseInt(el.getAttribute('data-idx'), 10);
          const selected = filtered[idx];
          if (selected) this.execute(selected);
        });
      });
    },

    updateActiveItem() {
      const items = document.querySelectorAll('.spotlight-item');
      items.forEach((el, idx) => {
        if (idx === this.activeIndex) {
          el.classList.add('active');
          el.scrollIntoView({ block: 'nearest' });
        } else {
          el.classList.remove('active');
        }
      });
    },

    execute(item) {
      this.close();
      if (typeof item.action === 'function') {
        try {
          item.action();
        } catch (err) {
          console.error('Error executing spotlight action:', err);
        }
      }
    }
  };

  window.SpotlightSearch = SpotlightSearch;

  // =========================================================================
  // 4. Sliding Segmented Control (OpenSourceUI segmented-toggle-button)
  // =========================================================================
  const SegmentedControl = {
    init(wrapEl, onChange) {
      if (!wrapEl) return;
      const btns = wrapEl.querySelectorAll('.seg-btn');
      if (!btns.length) return;

      let thumb = wrapEl.querySelector('.segmented-slider-thumb');
      if (!thumb) {
        thumb = document.createElement('div');
        thumb.className = 'segmented-slider-thumb';
        wrapEl.prepend(thumb);
      }

      const updateThumb = (activeBtn) => {
        if (!activeBtn) return;
        thumb.style.left = `${activeBtn.offsetLeft}px`;
        thumb.style.width = `${activeBtn.offsetWidth}px`;
      };

      const currentActive = wrapEl.querySelector('.seg-btn.active') || btns[0];
      if (currentActive) {
        currentActive.classList.add('active');
        setTimeout(() => updateThumb(currentActive), 50);
      }

      btns.forEach(btn => {
        btn.addEventListener('click', () => {
          btns.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          updateThumb(btn);
          if (typeof onChange === 'function') {
            onChange(btn.getAttribute('data-val') || btn.textContent.trim());
          }
        });
      });

      window.addEventListener('resize', () => {
        const active = wrapEl.querySelector('.seg-btn.active');
        if (active) updateThumb(active);
      });
    },

    bindAll() {
      document.querySelectorAll('.segmented-control-wrap').forEach(el => {
        this.init(el, (val) => {
          el.dispatchEvent(new CustomEvent('change', { detail: { value: val } }));
        });
      });
    }
  };

  window.SegmentedControl = SegmentedControl;

  // =========================================================================
  // 5. Download Button with States (OpenSourceUI download-button)
  // =========================================================================
  const DownloadStateButton = {
    wrap(buttonEl, asyncExportFn) {
      if (!buttonEl) return;

      const originalHtml = buttonEl.innerHTML;

      buttonEl.addEventListener('click', async (e) => {
        e.preventDefault();
        if (buttonEl.classList.contains('state-loading') || buttonEl.classList.contains('state-done')) {
          return;
        }

        // Loading state
        buttonEl.classList.add('state-loading');
        buttonEl.innerHTML = `
          <div class="btn-download-spinner"></div>
          <span>Exporting...</span>
        `;

        try {
          if (typeof asyncExportFn === 'function') {
            await asyncExportFn();
          } else {
            await new Promise(r => setTimeout(r, 900));
          }

          // Done state
          buttonEl.classList.remove('state-loading');
          buttonEl.classList.add('state-done');
          buttonEl.innerHTML = `
            <i data-lucide="check" style="width: 14px; height: 14px;"></i>
            <span>Exported!</span>
          `;
          if (window.lucide) window.lucide.createIcons({ root: buttonEl });

          MomentumAlerts.toast('Data exported successfully!', { type: 'success' });
        } catch (err) {
          buttonEl.classList.remove('state-loading');
          MomentumAlerts.toast('Export failed: ' + err.message, { type: 'error' });
        } finally {
          setTimeout(() => {
            buttonEl.classList.remove('state-done', 'state-loading');
            buttonEl.innerHTML = originalHtml;
            if (window.lucide) window.lucide.createIcons({ root: buttonEl });
          }, 2400);
        }
      });
    }
  };

  window.DownloadStateButton = DownloadStateButton;

  // =========================================================================
  // 6. Copy to Clipboard Button (OpenSourceUI copy-button)
  // =========================================================================
  const CopyButton = {
    bindAll() {
      document.querySelectorAll('.btn-copy-clipboard').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const targetText = btn.getAttribute('data-copy') || btn.textContent.trim();
          if (!targetText) return;

          navigator.clipboard.writeText(targetText).then(() => {
            const originalHtml = btn.innerHTML;
            btn.classList.add('copied');
            btn.innerHTML = `<i data-lucide="check" style="width: 12px; height: 12px;"></i> Copied!`;
            if (window.lucide) window.lucide.createIcons({ root: btn });

            MomentumAlerts.toast(`Copied "${targetText}" to clipboard`, { type: 'info', duration: 2500 });

            setTimeout(() => {
              btn.classList.remove('copied');
              btn.innerHTML = originalHtml;
              if (window.lucide) window.lucide.createIcons({ root: btn });
            }, 2000);
          }).catch(err => {
            MomentumAlerts.toast('Copy failed: ' + err, { type: 'error' });
          });
        });
      });
    }
  };

  window.CopyButton = CopyButton;

  // =========================================================================
  // 7. Slide to Confirm Button (OpenSourceUI slide-to-confirm-button)
  // =========================================================================
  const SlideToConfirm = {
    init(trackEl, onConfirm) {
      if (!trackEl) return;
      const knob = trackEl.querySelector('.slide-confirm-knob');
      if (!knob) return;

      let isDragging = false;
      let startX = 0;
      let currentX = 0;
      const maxSlide = trackEl.clientWidth - knob.clientWidth - 8;

      const onStart = (clientX) => {
        if (trackEl.classList.contains('confirmed')) return;
        isDragging = true;
        startX = clientX - currentX;
      };

      const onMove = (clientX) => {
        if (!isDragging) return;
        const x = Math.max(0, Math.min(clientX - startX, maxSlide));
        currentX = x;
        knob.style.left = `${4 + x}px`;
      };

      const onEnd = () => {
        if (!isDragging) return;
        isDragging = false;
        if (currentX >= maxSlide * 0.85) {
          knob.style.left = `${4 + maxSlide}px`;
          trackEl.classList.add('confirmed');
          if (typeof onConfirm === 'function') onConfirm();
        } else {
          currentX = 0;
          knob.style.transition = 'left 0.2s ease';
          knob.style.left = '4px';
          setTimeout(() => { knob.style.transition = ''; }, 200);
        }
      };

      knob.addEventListener('mousedown', (e) => onStart(e.clientX));
      window.addEventListener('mousemove', (e) => onMove(e.clientX));
      window.addEventListener('mouseup', onEnd);

      knob.addEventListener('touchstart', (e) => onStart(e.touches[0].clientX));
      window.addEventListener('touchmove', (e) => onMove(e.touches[0].clientX));
      window.addEventListener('touchend', onEnd);
    }
  };

  window.SlideToConfirm = SlideToConfirm;

  // =========================================================================
  // 8. Terminal Log Console (OpenSourceUI terminal-log)
  // =========================================================================
  const TerminalLog = {
    logs: [],
    isOpen: false,

    append(message, type = 'info') {
      const now = new Date();
      const timeStr = now.toTimeString().split(' ')[0];
      this.logs.push({ time: timeStr, text: message, type });

      const body = document.getElementById('terminal-log-body');
      if (body) {
        const line = document.createElement('div');
        line.className = `terminal-log-line log-${type}`;
        line.innerHTML = `
          <span class="terminal-timestamp">[${timeStr}]</span>
          <span class="terminal-msg">${message}</span>
        `;
        body.appendChild(line);
        body.scrollTop = body.scrollHeight;
      }
    },

    toggle() {
      let modal = document.getElementById('terminal-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'terminal-modal';
        modal.className = 'spotlight-overlay';
        modal.innerHTML = `
          <div class="terminal-log-card" style="width: 680px; max-width: 92vw;">
            <div class="terminal-header">
              <div class="terminal-dots">
                <span class="terminal-dot dot-red" id="btn-close-terminal" style="cursor: pointer;"></span>
                <span class="terminal-dot dot-yellow"></span>
                <span class="terminal-dot dot-green"></span>
              </div>
              <span class="terminal-title">MomentumScan Scanner Engine • Live Socket Daemon</span>
              <span style="font-size: 10px; color: #27c93f; font-family: monospace;">● ONLINE</span>
            </div>
            <div class="terminal-body" id="terminal-log-body" style="height: 280px;">
              <div class="terminal-log-line log-info">
                <span class="terminal-timestamp">[SYSTEM]</span>
                <span>MomentumScan engine socket daemon initialized</span>
              </div>
              <div class="terminal-log-line log-success">
                <span class="terminal-timestamp">[FEED]</span>
                <span>TradingView Realtime Stream: 500+ NSE symbols synchronized</span>
              </div>
            </div>
          </div>
        `;
        document.body.appendChild(modal);

        modal.querySelector('#btn-close-terminal').addEventListener('click', () => {
          modal.style.display = 'none';
          this.isOpen = false;
        });

        modal.addEventListener('click', (e) => {
          if (e.target === modal) {
            modal.style.display = 'none';
            this.isOpen = false;
          }
        });
      }

      this.isOpen = !this.isOpen;
      modal.style.display = this.isOpen ? 'flex' : 'none';
    }
  };

  window.TerminalLog = TerminalLog;

  // =========================================================================
  // 9. Keyboard Shortcuts Cheatsheet Modal (OpenSourceUI keyboard-shortcuts)
  // =========================================================================
  const KeyboardShortcutsModal = {
    open() {
      let modal = document.getElementById('shortcuts-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'shortcuts-modal';
        modal.className = 'spotlight-overlay';
        modal.innerHTML = `
          <div class="spotlight-dialog" style="width: 560px; max-width: 95vw; padding: 22px; max-height: 85vh; overflow-y: auto;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
              <h3 style="margin: 0; font-family: var(--font-heading); font-size: 16px; color: #fff;">Keyboard Shortcuts Cheatsheet</h3>
              <span class="spotlight-kbd-badge" id="btn-close-shortcuts" style="cursor: pointer;">ESC to close</span>
            </div>
            
            <div style="display: flex; flex-direction: column; gap: 8px; font-size: 13px; color: #cbd5e1;">
              <div style="font-weight: 600; color: var(--accent-teal, #2dd4bf); margin-top: 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Navigation & Command Search</div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Open Spotlight Command Search</span>
                <kbd class="spotlight-item-shortcut">Ctrl+K / ⌘K</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Quick Search / Command Bar</span>
                <kbd class="spotlight-item-shortcut">/</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Show Shortcuts Cheatsheet</span>
                <kbd class="spotlight-item-shortcut">?</kbd>
              </div>

              <div style="font-weight: 600; color: #38bdf8; margin-top: 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Workspaces (Windows Laptop / Fn Keys)</div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Dashboard & Market Pulse</span>
                <kbd class="spotlight-item-shortcut">F1 or Alt+D or Alt+1</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Momentum Screener</span>
                <kbd class="spotlight-item-shortcut">F2 or Alt+S or Alt+2</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Watchlist & Trade Journal</span>
                <kbd class="spotlight-item-shortcut">F3 or Alt+W or Alt+3</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>RRG Relative Rotation Graph</span>
                <kbd class="spotlight-item-shortcut">F4 or Alt+R or Alt+4</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Intraday Pro Momentum</span>
                <kbd class="spotlight-item-shortcut">Alt+I or Alt+5</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>IPO Momentum Radar</span>
                <kbd class="spotlight-item-shortcut">F6 or Alt+O or Alt+6</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>EP (Episodic Pivot) Screener</span>
                <kbd class="spotlight-item-shortcut">F7 or Alt+E or Alt+7</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Bull Snort Setups</span>
                <kbd class="spotlight-item-shortcut">F8 or Alt+B or Alt+8</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Multiyear Breakouts</span>
                <kbd class="spotlight-item-shortcut">F9 or Alt+M or Alt+9</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>MCS™ Composite Score</span>
                <kbd class="spotlight-item-shortcut">F10 or Alt+C or Alt+0</kbd>
              </div>

              <div style="font-weight: 600; color: #a855f7; margin-top: 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;">Actions & Table Tools</div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Toggle Live Scanner Engine Console</span>
                <kbd class="spotlight-item-shortcut">Alt+T or Ctrl+Shift+T</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Trigger Stage 2 + RS Signal</span>
                <kbd class="spotlight-item-shortcut">Ctrl+B</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Export Screener Table (CSV)</span>
                <kbd class="spotlight-item-shortcut">Alt+X or Ctrl+Shift+E</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Copy Symbols for TradingView</span>
                <kbd class="spotlight-item-shortcut">Alt+Y or Ctrl+Shift+C</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,0.06);">
                <span>Screener Row Navigation</span>
                <kbd class="spotlight-item-shortcut">↑ / ↓ + ENTER</kbd>
              </div>
              <div style="display: flex; justify-content: space-between; padding: 5px 0;">
                <span>Close any Modal or Spotlight</span>
                <kbd class="spotlight-item-shortcut">ESC</kbd>
              </div>
            </div>
          </div>
        `;
        document.body.appendChild(modal);

        modal.querySelector('#btn-close-shortcuts').addEventListener('click', () => {
          modal.style.display = 'none';
        });

        modal.addEventListener('click', (e) => {
          if (e.target === modal) modal.style.display = 'none';
        });
      }

      modal.style.display = 'flex';
    }
  };

  window.KeyboardShortcutsModal = KeyboardShortcutsModal;

  // Helper to copy all current symbols for TradingView import
  window.copyTradingViewSymbols = function() {
    let list = [];
    if (Array.isArray(window.filteredStocks) && window.filteredStocks.length > 0) {
      list = window.filteredStocks.map(s => s.clean_ticker || s.ticker || s.symbol).filter(Boolean);
    } else {
      document.querySelectorAll('.ticker-box, .watchlist-symbol, .myb-symbol-pill').forEach(el => {
        const text = el.textContent.trim().replace('.NS', '');
        if (text && !list.includes(text)) list.push(text);
      });
    }
    if (!list.length) {
      MomentumAlerts.toast('No stocks found to copy', { type: 'info' });
      return;
    }
    const csv = list.join(', ');
    navigator.clipboard.writeText(csv).then(() => {
      MomentumAlerts.toast(`Copied ${list.length} symbols for TradingView import!`, { type: 'success' });
    }).catch(() => {
      MomentumAlerts.toast('Clipboard write permission denied', { type: 'error' });
    });
  };

  // Initialize all components when DOM is ready
  document.addEventListener('DOMContentLoaded', () => {
    document.body.classList.add('dark-midnight-mesh-canvas');
    if (window.lucide) window.lucide.createIcons();
    SpotlightSearch.init();
    SegmentedControl.bindAll();
    CopyButton.bindAll();

    // Auto-hook download buttons
    ['btn-export', 'btn-export-regime-csv', 'btn-export-mcs', 'btn-ep-watchlist-export'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.classList.add('btn-download-state');
        el.addEventListener('click', () => {
          if (el.classList.contains('state-loading') || el.classList.contains('state-done')) return;
          el.classList.add('state-loading');
          setTimeout(() => {
            el.classList.remove('state-loading');
            el.classList.add('state-done');
            setTimeout(() => {
              el.classList.remove('state-done');
            }, 2200);
          }, 900);
        });
      }
    });

    // Check if scan data was already loaded before DOMContentLoaded
    if (window.stocksData && window.stocksData.length > 0) {
      updateBreakoutSignalsFromPreset(window.stocksData, true);
    } else {
      // Fallback: poll or trigger as soon as initial scan returns
      const checkScanData = setInterval(() => {
        if (window.stocksData && window.stocksData.length > 0) {
          clearInterval(checkScanData);
          updateBreakoutSignalsFromPreset(window.stocksData, true);
        }
      }, 300);
      // Timeout after 6s to avoid hanging interval
      setTimeout(() => clearInterval(checkScanData), 6000);
    }
  });

  // =========================================================================
  // Real Stage 2 + RS Elite Signal Engine
  // =========================================================================
  let cachedStage2RsEliteCandidates = [];

  function getStage2RsEliteCandidates(stocks) {
    if (!Array.isArray(stocks) || stocks.length === 0) return [];
    return stocks.filter(stock => {
      const matchesStage = (stock.stage_label || 'Unknown') === 'Stage 2';
      const rs = parseFloat(stock.relative_strength_rating);
      const matchesRs = !isNaN(rs) && rs >= 85;
      const rvol = parseFloat(stock.relative_volume);
      const matchesRvol = !isNaN(rvol) && rvol >= 1.2;
      const chg = parseFloat(stock.change);
      const matchesChg = !isNaN(chg) && chg >= 0;
      const imsBand = (stock.ims_band || 'weak').toLowerCase();
      const matchesIms = imsBand === 'strong';
      return matchesStage && matchesRs && matchesRvol && matchesChg && matchesIms;
    }).sort((a, b) => {
      const rsDiff = (parseFloat(b.relative_strength_rating) || 0) - (parseFloat(a.relative_strength_rating) || 0);
      if (rsDiff !== 0) return rsDiff;
      return (parseFloat(b.relative_volume) || 0) - (parseFloat(a.relative_volume) || 0);
    });
  }

  function renderDashboardSignalHero(candidates, totalCount = 0) {
    const hero = document.getElementById('dashboard-signal-hero');
    if (!hero) return;

    const inspectFn = (ticker) =>
      `if(window.inspectTickerOnDashboard) { window.inspectTickerOnDashboard('${ticker}'); } else if(window.navigateToStage2RsElite) { window.navigateToStage2RsElite('${ticker}'); }`;

    if (candidates && candidates.length > 0) {
      const top = candidates[0];
      const chg = parseFloat(top.change) || 0;
      const chgStr = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%';
      const rvolStr = (parseFloat(top.relative_volume) || 1).toFixed(2) + 'x';
      const priceStr = top.close ? `₹${parseFloat(top.close).toFixed(2)}` : 'N/A';
      const setupName = top.pattern_name || top.setupLabel || 'Stage 2 Expansion';
      const rsScore = top.relative_strength_rating || 85;

      hero.style.display = 'flex';
      hero.innerHTML = `
        <div class="dsh-left">
          <div class="dsh-icon-wrap" style="background: rgba(16, 185, 129, 0.15); border-color: rgba(16, 185, 129, 0.35); color: #10b981;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline>
              <polyline points="16 7 22 7 22 13"></polyline>
            </svg>
          </div>
          <div class="dsh-content">
            <div class="dsh-header">
              <span class="dsh-title">Stage 2 + RS Elite Radar</span>
              <span class="dsh-badge" style="background: rgba(16,185,129,0.18); border-color: rgba(16,185,129,0.35); color: #34d399;">${candidates.length} Active</span>
              <span class="dsh-timestamp">RS ${rsScore} · RVOL ${rvolStr} · IMS Strong</span>
            </div>
            <p class="dsh-desc">
              <strong style="color: #f8fafc;">${top.clean_ticker}</strong> <strong style="color: #10b981;">${chgStr}</strong> on <strong style="color: #38bdf8;">${rvolStr}</strong> vol · <strong>${priceStr}</strong> · ${setupName}
            </p>
            ${candidates.length > 1 ? `
              <div class="dsh-other-candidates" style="display: flex; gap: 6px; align-items: center; margin-top: 6px; flex-wrap: wrap;">
                <span style="font-size: 11px; color: #94a3b8; font-weight: 600;">More:</span>
                ${candidates.slice(1, 6).map(c => `
                  <button type="button" class="dsh-candidate-pill" onclick="${inspectFn(c.clean_ticker)}" title="Inspect ${c.clean_ticker} in Trade Drawer">
                    <strong>${c.clean_ticker}</strong> <span style="color: #34d399;">+${parseFloat(c.change).toFixed(1)}%</span>
                  </button>
                `).join('')}
              </div>
            ` : ''}
          </div>
        </div>
        <div class="dsh-actions">
          <button type="button" class="dash-btn-primary" onclick="${inspectFn(top.clean_ticker)}">
            <span>Inspect ${top.clean_ticker}</span>
          </button>
          <button type="button" class="dash-btn-secondary" onclick="if(window.navigateToStage2RsElite) window.navigateToStage2RsElite('${top.clean_ticker}')">
            <span>Screener →</span>
          </button>
          <button type="button" class="header-action-btn" onclick="document.getElementById('dashboard-signal-hero').style.display='none'" style="width: 26px; height: 26px; border: none; background: transparent; color: #94a3b8;" title="Dismiss banner" aria-label="Dismiss signal radar">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      `;
    } else {
      hero.style.display = 'flex';
      hero.innerHTML = `
        <div class="dsh-left">
          <div class="dsh-icon-wrap" style="background: rgba(56, 189, 248, 0.12); border-color: rgba(56, 189, 248, 0.25); color: #38bdf8;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"></circle>
              <line x1="12" y1="8" x2="12" y2="12"></line>
              <line x1="12" y1="16" x2="12.01" y2="16"></line>
            </svg>
          </div>
          <div class="dsh-content">
            <div class="dsh-header">
              <span class="dsh-title">Stage 2 + RS Elite Radar</span>
              <span class="dsh-badge" style="background: rgba(56,189,248,0.15); border-color: rgba(56,189,248,0.3); color: #38bdf8;">0 Matches</span>
              <span class="dsh-timestamp">${totalCount || '230+'} symbols scanned</span>
            </div>
            <p class="dsh-desc" style="color: #94a3b8;">
              No stocks meet all 5 elite rules (Stage 2, RS ≥ 85, RVOL ≥ 1.2x, Chg ≥ 0%, IMS Strong). See top near-elite setups below.
            </p>
          </div>
        </div>
        <div class="dsh-actions">
          <button type="button" class="dash-btn-secondary" onclick="if(window.navigateToStage2RsElite) window.navigateToStage2RsElite()">
            <span>Open Preset in Screener →</span>
          </button>
          <button type="button" class="header-action-btn" onclick="document.getElementById('dashboard-signal-hero').style.display='none'" style="width: 26px; height: 26px; border: none; background: transparent; color: #94a3b8;" title="Dismiss banner" aria-label="Dismiss signal radar">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      `;
    }
  }

  function updateBreakoutSignalsFromPreset(stocksData, autoShowBanner = false) {
    const candidates = getStage2RsEliteCandidates(stocksData);
    cachedStage2RsEliteCandidates = candidates;

    renderDashboardSignalHero(candidates, stocksData ? stocksData.length : 0);

    // Update notification bell status indicator in header
    const bellBtn = document.querySelector('.btn-bell');
    const badgeDot = bellBtn ? bellBtn.querySelector('.btn-badge-dot') : null;
    if (badgeDot) {
      if (candidates.length > 0) {
        badgeDot.style.display = 'block';
        badgeDot.title = `${candidates.length} Stage 2 + RS Elite Setups Active`;
      } else {
        badgeDot.style.display = 'none';
      }
    }

    // Avoid duplicate corner toast when the Dashboard radar banner is already visible
    const isDashboardActive = document.getElementById('view-dashboard')?.classList.contains('active');
    if (autoShowBanner && !isDashboardActive && candidates.length > 0) {
      const top = candidates[0];
      const chg = parseFloat(top.change) || 0;
      const chgStr = (chg >= 0 ? '+' : '') + chg.toFixed(1) + '%';
      const rvolStr = (parseFloat(top.relative_volume) || 1).toFixed(1) + 'x';
      const rsScore = top.relative_strength_rating || 85;

      MomentumAlerts.showSignal({
        symbol: top.clean_ticker,
        status: 'Stage 2 + RS Elite Setup',
        details: `${chgStr} • ${rvolStr} Vol • RS ${rsScore} • High Conviction`,
        badge: 'STAGE 2 ELITE',
        type: 'bull',
        actionLabel: 'Inspect Setup →',
        duration: 8500,
        onAction: () => {
          if (typeof window.navigateToStage2RsElite === 'function') {
            window.navigateToStage2RsElite(top.clean_ticker);
          }
        }
      });
    }
  }

  function triggerPresetSignal() {
    if (cachedStage2RsEliteCandidates && cachedStage2RsEliteCandidates.length > 0) {
      const top = cachedStage2RsEliteCandidates[0];
      const chg = parseFloat(top.change) || 0;
      const chgStr = (chg >= 0 ? '+' : '') + chg.toFixed(1) + '%';
      const rvolStr = (parseFloat(top.relative_volume) || 1).toFixed(1) + 'x';
      const rsScore = top.relative_strength_rating || 85;

      MomentumAlerts.showSignal({
        symbol: top.clean_ticker,
        status: '⭐ Stage 2 + RS Elite Setup',
        details: `${chgStr} • ${rvolStr} Vol • RS ${rsScore} • High Conviction`,
        badge: 'STAGE 2 ELITE',
        type: 'bull',
        actionLabel: 'Inspect Setup →',
        duration: 9000,
        onAction: () => {
          if (typeof window.navigateToStage2RsElite === 'function') {
            window.navigateToStage2RsElite(top.clean_ticker);
          }
        }
      });
    } else {
      MomentumAlerts.toast('Stage 2 + RS Elite Radar: No tickers currently meet all 5 criteria.', { type: 'info' });
    }
  }

  window.getStage2RsEliteCandidates = getStage2RsEliteCandidates;
  window.updateBreakoutSignalsFromPreset = updateBreakoutSignalsFromPreset;
  window.triggerPresetSignal = triggerPresetSignal;

})();
