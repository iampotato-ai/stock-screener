"""Playwright end-to-end tests for the Dashboard view.

Verifies Dashboard layout visibility, interactive widgets, keyboard accessibility,
modal/stage toggles, and click-through navigation to Screener.
"""

from .common import get_dashboard_url, launch_browser
from playwright.sync_api import sync_playwright


def test_dashboard_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())
        view = page.locator("#view-dashboard")
        view.wait_for(state="visible")
        assert view.is_visible(), "Dashboard view not visible"

        # Core Dashboard components
        for selector in [
            "#market-pulse",
            "#fg-tile-card",
            "#dashboard-top-setups-panel",
            "#dashboard-sector-panel",
            "#dashboard-stage-panel",
            "#dashboard-watchlist-pulse",
            "#alert-log-panel",
        ]:
            loc = page.locator(selector)
            loc.wait_for(state="visible")
            assert loc.is_visible(), f"Missing dashboard element: {selector}"

        # Fear & Greed keyboard accessibility toggle
        fg_card = page.locator("#fg-tile-card")
        fg_card.focus()
        page.keyboard.press("Enter")
        assert fg_card.get_attribute("aria-expanded") == "true"
        page.keyboard.press("Escape")
        assert fg_card.get_attribute("aria-expanded") == "false"

        # Stage Cycle Snapshot vs 30D Trend toggle
        page.click("#dashboard-stage-view-toggle button[data-stage-view='history']")
        page.locator("#stage-pane-history").wait_for(state="visible")
        assert not page.locator("#stage-pane-snapshot").is_visible()
        page.click("#dashboard-stage-view-toggle button[data-stage-view='snapshot']")
        page.locator("#stage-pane-snapshot").wait_for(state="visible")

        # Regime History modal opens when clicking Market Pulse card
        page.click("#market-pulse")
        modal = page.locator("#regime-history-modal")
        modal.wait_for(state="visible")
        assert page.locator("#regime-history-chart").is_visible()
        page.click("#close-regime-history")
        modal.wait_for(state="hidden")

        # Clicking a Stage card switches to Screener and applies Stage 2 filter
        page.click(".stage-card-2")
        page.locator("#view-screener.active").wait_for(state="visible")
        assert "active" in page.locator("#stage-filter-chips .filter-chip[data-value='Stage 2']").get_attribute("class")

        assert not page_errors, f"Uncaught page errors on Dashboard: {page_errors}"
        browser.close()
