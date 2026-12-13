"""Playwright end‑to‑end test for the Watchlist view.

Ensures the Watchlist tab activates and core UI elements appear.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_watchlist_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context()
        page = context.new_page()
        # Load dashboard page
        page.goto(get_dashboard_url())
        # Click the Watchlist tab (data-view="watchlist")
        page.click('button[data-view="watchlist"]')
        # Verify Watchlist view is visible
        watch_view = page.locator("#view-watchlist")
        watch_view.wait_for(state="visible")
        assert watch_view.is_visible(), "Watchlist view did not become visible"
        # Check that the watchlist workspace grid exists
        grid = page.locator(".watchlist-workspace-grid")
        grid.wait_for(state="visible")
        assert grid.is_visible(), "Watchlist workspace grid missing"
        
        # Verify sidebar toggler is functional
        toggle_btn = page.locator("#btn-toggle-watchlist-sidebar")
        assert toggle_btn.is_visible(), "Sidebar toggle button missing"
        
        # Click to collapse
        toggle_btn.click()
        page.wait_for_timeout(500) # wait for animation
        classes = grid.evaluate("el => el.className")
        assert "sidebar-collapsed" in classes, "Grid should have sidebar-collapsed class after click"
        
        # Click to expand
        toggle_btn.click()
        page.wait_for_timeout(500)
        classes = grid.evaluate("el => el.className")
        assert "sidebar-collapsed" not in classes, "Grid should not have sidebar-collapsed class after double click"
        
        browser.close()


def test_watchlist_journal_redesign_flows():
    """Verify Watchlist & Trade Journal filter bar, analytics drawer, manual risk calc, quick-close status preservation, validation & mobile layout."""
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        try:
            page.goto(get_dashboard_url())
            page.click('button[data-view="watchlist"]')
            page.wait_for_selector("#view-watchlist.active")

            # Verify core controls exist
            assert page.locator("#journal-open-risk").is_visible()
            assert page.locator("#journal-search-input").is_visible()
            assert page.locator("#watchlist-search-input").is_visible()
            assert page.locator("#btn-refresh-watchlist").is_visible()
            assert page.locator("#journal-status-filters .journal-filter-pill").count() == 4

            # Verify analytics drawer toggles cleanly
            drawer = page.locator("#journal-analytics-drawer")
            assert not drawer.is_visible(), "Analytics drawer should be collapsed by default"
            page.click("#btn-toggle-journal-analytics")
            drawer.wait_for(state="visible")
            assert page.locator("#journal-r-curve-canvas").is_visible()
            assert page.locator("#journal-bias-cards").is_visible()

            # 1. Manual Qty Mode risk accuracy check
            page.click("#btn-open-manual-trade")
            page.wait_for_selector("#manual-trade-modal-overlay:not(.hidden)")
            page.fill("#manual-trade-ticker", "TESTE2E")
            page.fill("#manual-trade-setup", "VCP Breakout")
            page.fill("#manual-trade-entry", "100")
            page.fill("#manual-trade-stop", "90")
            page.fill("#manual-trade-risk", "5000")
            page.click("#manual-trade-qty-mode-btn")
            page.fill("#manual-trade-qty", "200")
            page.wait_for_timeout(150)

            assert "2,000" in page.locator("#preview-actual-risk").inner_text()
            page.click("#btn-add-manual-trade")
            page.locator("#manual-trade-modal-overlay").wait_for(state="hidden")

            row = page.locator("#journal-table-body tr", has_text="TESTE2E").first
            row.wait_for(state="visible")
            row_text = row.inner_text()
            assert "2,000" in row_text, f"Expected actual manual risk ₹2,000 in row, got: {row_text}"
            assert "OPEN" in row_text.upper()

            # 2. Quick Close Trade flow & reload persistence of hit-t1
            row.locator(".j-act-close").click()
            page.wait_for_selector("#close-trade-modal-overlay:not(.hidden)")
            page.locator("#close-price-chips button", has_text="@T1").click()
            assert page.locator("#close-trade-status").input_value() == "hit-t1"
            assert "+₹3,000" in page.locator("#close-preview-pnl").inner_text()
            page.click("#btn-confirm-close-trade")
            page.locator("#close-trade-modal-overlay").wait_for(state="hidden")

            row_after_close = page.locator("#journal-table-body tr", has_text="TESTE2E").first
            assert "HIT-T1" in row_after_close.inner_text().upper()

            # Reload and confirm backend preserved HIT-T1
            page.reload()
            page.click('button[data-view="watchlist"]')
            page.wait_for_selector("#view-watchlist.active")
            row_reloaded = page.locator("#journal-table-body tr", has_text="TESTE2E").first
            row_reloaded.wait_for(state="visible")
            assert "HIT-T1" in row_reloaded.inner_text().upper(), "Server clobbered hit-t1 status across reload!"

            # 3. Edit Trade stop >= entry validation check
            row_reloaded.locator(".btn-edit").click()
            page.wait_for_selector("#edit-trade-modal-overlay:not(.hidden)")
            page.fill("#edit-trade-stop", "110")
            page.click("#btn-save-edit-trade")
            page.wait_for_timeout(200)
            assert page.locator("#edit-trade-modal-overlay").is_visible(), "Edit modal should remain open on invalid stop >= entry"
            page.keyboard.press("Escape")
            page.locator("#edit-trade-modal-overlay").wait_for(state="hidden")

            # 4. Non-blocking double-click delete cleanup
            del_btn = page.locator("#journal-table-body tr", has_text="TESTE2E").first.locator(".btn-delete")
            del_btn.click()
            assert "confirming" in (del_btn.get_attribute("class") or "")
            del_btn.click()
            page.wait_for_timeout(500)
            assert page.locator("#journal-table-body tr", has_text="TESTE2E").count() == 0

            # 5. Desktop Light theme & Mobile (390x844) layout verification
            overflow_desktop = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            assert overflow_desktop <= 2, f"Desktop horizontal overflow detected: {overflow_desktop}px"

            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_timeout(250)
            overflow_mobile = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            assert overflow_mobile <= 2, f"Mobile horizontal overflow detected: {overflow_mobile}px"

            assert len(page_errors) == 0, f"Unexpected page errors: {page_errors}"
        finally:
            # Ensure TESTE2E cleanup even on partial test failure
            try:
                page.evaluate("""async () => {
                    const res = await fetch('/api/journal');
                    const data = await res.json();
                    const list = Array.isArray(data) ? data : (data.data || []);
                    for (const t of list) {
                        if (t.ticker === 'TESTE2E') {
                            await fetch('/api/journal/' + encodeURIComponent(t.id), { method: 'DELETE' });
                        }
                    }
                }""")
            except Exception:
                pass
            browser.close()

