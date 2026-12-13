"""Playwright end-to-end tests for the Screener view.

Verifies Screener layout, trader-first default columns, quick-filter rail and
canonical reset behavior, R:R Setups tab controls, and error-free rendering.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_screener_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())
        page.click('button[data-view="screener"]')

        screener_view = page.locator("#view-screener")
        screener_view.wait_for(state="visible")
        assert screener_view.is_visible(), "Screener view should be visible"

        # Lens strip preserves core card IDs
        card_total = page.locator("#card-total")
        card_total.wait_for(state="visible")
        assert card_total.is_visible(), "Stat card '#card-total' missing"

        # Default Overview columns include Price, Day Chg %, and RS; omit duplicate Action column
        page.wait_for_selector("#table-header-row th[data-column='ticker']")
        assert page.locator("#table-header-row th[data-column='close']").count() == 1, "Default columns should include Price (₹)"
        assert page.locator("#table-header-row th[data-column='change']").count() == 1, "Default columns should include Day Chg %"
        assert page.locator("#table-header-row th[data-column='relative_strength_rating']").count() == 1, "Default columns should include RS"
        assert page.locator("#table-header-row th[data-column='action']").count() == 0, "Redundant Action column should not appear"

        # Quick-Filter Rail syncs with Advanced Stage chip & Reset All
        stage2_pill = page.locator('.quick-filter-pill[data-quick-filter="stage2"]')
        stage2_pill.wait_for(state="visible")
        stage2_pill.click()
        assert stage2_pill.get_attribute("aria-pressed") == "true"
        assert "active" in page.locator("#stage-filter-chips .filter-chip[data-value='Stage 2']").get_attribute("class")
        assert page.locator("#btn-quick-reset").is_visible()
        assert "1 active" in page.locator("#active-filters-count").inner_text()

        # Expand drawer and test Delivery % filter count update
        page.click("#range-filter-toggle")
        page.fill("#filter-deliv-min", "50")
        assert "2 active" in page.locator("#active-filters-count").inner_text()

        # Reset All clears quick pills, drawer inputs, and active filter count
        page.click("#btn-quick-reset")
        assert stage2_pill.get_attribute("aria-pressed") == "false"
        assert page.input_value("#filter-deliv-min") == ""
        assert not page.locator("#btn-quick-reset").is_visible()

        # Dead #growth-disclaimer should be absent and R:R Setups tab should activate cleanly
        assert page.locator("#growth-disclaimer").count() == 0
        page.click('#screener-tabs .tab-btn[data-tab="rr-setups"]')
        rr_container = page.locator("#rr-setups-container")
        rr_container.wait_for(state="visible")
        assert rr_container.is_visible()

        # Verify sortable R:R headers toggle sort class cleanly when table is visible
        if page.locator("#rr-table").is_visible():
            entry_th = page.locator('#rr-table thead th[data-rr-sort="rr_entry"]')
            entry_th.click()
            assert "sort-" in (entry_th.get_attribute("class") or "")

        assert not page_errors, f"Uncaught page errors on Screener: {page_errors}"
        browser.close()
