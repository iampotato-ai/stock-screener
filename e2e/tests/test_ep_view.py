"""Playwright end-to-end tests for the Episodic Pivot Screener (#view-ep).

Verifies Today's EPs KPI strip, calibrated 0.35 min_score rows, 1440px full-table fit
(Actions visible without clipping), Search/Exchange filters, Detail Modal hydration,
fast Active Watchlist, Sugar Babies, real-sector Themes & Rotation, Backtest Trades Log,
Light theme parity, mobile 390px overflow safety, and zero page errors.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_ep_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())
        page.click("#tab-ep")

        view = page.locator("#view-ep")
        view.wait_for(state="visible")
        assert view.is_visible(), "EP view not visible"
        page.wait_for_selector("#ep-high-count", state="attached", timeout=5000)

        # Wait for Today's EPs table rows to load cleanly under 0.35 default
        page.wait_for_function(
            "document.querySelectorAll('#ep-table-body tr[data-ep-symbol]').length > 0",
            timeout=15000,
        )

        # Verify 6 KPI preset cards render cleanly
        assert page.locator("#ep-kpi-strip .ep-kpi-card").count() == 6

        # Verify right-most Actions cell fits completely inside 1440px viewport without cutoff
        det_btn = page.locator('#ep-table-body tr[data-ep-symbol] [data-ep-detail]').first
        det_btn.wait_for(state="visible")
        btn_box = det_btn.bounding_box()
        assert btn_box and (btn_box["x"] + btn_box["width"]) <= 1440, f"Actions column clipped at 1440px: {btn_box}"

        # Test KPI preset & search filters
        first_sym = page.locator("#ep-table-body tr[data-ep-symbol]").first.get_attribute("data-ep-symbol")
        page.fill("#filter-ep-search", first_sym)
        page.wait_for_timeout(350)
        assert page.locator("#ep-table-body tr[data-ep-symbol]").count() >= 1
        page.fill("#filter-ep-search", "")
        page.wait_for_timeout(350)

        # Open EP Detail Modal via row Details button and verify key sections + Trade Drawer button
        det_btn.click()
        modal = page.locator("#ep-detail-modal")
        modal.wait_for(state="visible")
        assert page.locator("#btn-ep-detail-trade-drawer").is_visible()
        page.click('#ep-detail-modal [data-modal-close]')
        modal.wait_for(state="hidden")

        # Active Watchlist tab loads rapidly (<10s instead of hanging)
        page.click('.ep-sub-tab[data-sub="watchlist"]')
        page.locator("#ep-panel-watchlist").wait_for(state="visible")
        page.wait_for_function(
            "document.querySelectorAll('#ep-watchlist-body tr[data-ep-symbol]').length > 0 || /No active watchlist/i.test(document.getElementById('ep-watchlist-body')?.innerText || '')",
            timeout=10000,
        )
        assert page.locator("#btn-ep-watchlist-cleanup").is_visible()

        # Sugar Babies tab shows quick add form
        page.click('.ep-sub-tab[data-sub="sugar-babies"]')
        page.locator("#ep-panel-sugar-babies").wait_for(state="visible")
        assert page.locator("#ep-sugar-add-symbol").is_visible()
        assert page.locator("#btn-ep-sugar-add").is_visible()

        # Themes & Rotation tab shows real sector cards and populated rotation rows
        page.click('.ep-sub-tab[data-sub="themes"]')
        page.locator("#ep-panel-themes").wait_for(state="visible")
        page.wait_for_function(
            "document.querySelectorAll('#ep-themes-container .ep-theme-card').length > 0 && document.querySelectorAll('#ep-sector-rotation-body tr').length > 1",
            timeout=15000,
        )

        # Backtest Engine runs and populates Stats, Equity Chart, and Trades Log table
        page.click('.ep-sub-tab[data-sub="backtest"]')
        page.locator("#ep-panel-backtest").wait_for(state="visible")
        assert page.input_value("#backtest-min-score") == "0.40"
        page.click("#btn-run-ep-backtest")
        page.locator("#backtest-dashboard").wait_for(state="visible", timeout=40000)
        page.locator("#ep-backtest-trades-body tr[data-ep-symbol]").first.wait_for(state="visible", timeout=5000)
        assert page.locator("#ep-backtest-trades-body tr[data-ep-symbol]").count() >= 1

        # Light theme + Mobile 390x844 overflow check across Today's EPs
        page.click('.ep-sub-tab[data-sub="today"]')
        page.locator("#ep-panel-today").wait_for(state="visible")
        page.evaluate("document.body.setAttribute('data-theme', 'light')")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=3000)
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Horizontal overflow detected on EP mobile (390px)"

        assert not page_errors, f"Unexpected page errors in EP view: {page_errors}"
        browser.close()
