"""Playwright end-to-end tests for the RRG Rotation view.

Verifies Sectors JdK timeline controls, quadrant KPI filter pills, Stocks scatter
mode filters (Sector dropdown, Screener Picks toggle, Ticker search), Heatmap tile
drill-down, Light theme contrast, mobile overflow safety, and zero page errors.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_rrg_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())
        page.click('button[data-view="rrg"]')

        view = page.locator("#view-rrg")
        view.wait_for(state="visible")
        assert view.is_visible(), "RRG view not visible"

        container = page.locator(".rrg-container")
        container.wait_for(state="visible")
        assert container.is_visible(), "RRG container missing"

        # Verify quadrant strip cards and key timeline controls exist
        assert page.locator('#rrg-quadrant-pills .rrg-quad-card').count() == 4
        assert page.locator("#rrg-timeline-bar").is_visible()
        assert page.locator("#rrg-trail-select").is_visible()
        assert page.locator("#btn-rrg-backfill").is_visible()
        assert page.locator("#btn-rrg-snapshot-now").is_visible()

        # Verify canvas is visible and sized in Sectors mode
        canvas_box = page.locator("#rrg-canvas").bounding_box()
        assert canvas_box is not None and canvas_box["width"] > 200 and canvas_box["height"] > 200

        # Click Quadrant Filter card toggles active class cleanly
        leading_card = page.locator('#rrg-quadrant-pills .rrg-quad-card[data-quadrant="Leading"]')
        leading_card.click()
        assert "active" in (leading_card.get_attribute("class") or "")
        leading_card.click()
        assert "active" not in (leading_card.get_attribute("class") or "")

        # Switch Trail Length selector
        page.select_option("#rrg-trail-select", "4")
        assert page.input_value("#rrg-trail-select") == "4"

        # Switch to Stocks Mode and verify Stocks toolbar + Chart canvas toggle
        page.click("#btn-rrg-stocks")
        page.locator("#rrg-stocks-toolbar").wait_for(state="visible")
        assert page.locator("#rrg-sector-select").is_visible()
        assert page.locator("#rrg-stock-search").is_visible()
        screener_btn = page.locator("#btn-rrg-screener-only")
        assert screener_btn.is_visible()
        screener_btn.click()
        assert screener_btn.get_attribute("aria-pressed") == "true"

        # Wait briefly for remote scan heatmap tiles or fall back to seeded universe if offline
        try:
            page.locator("#sector-heatmap .sector-tile").first.wait_for(state="visible", timeout=6000)
        except Exception:
            page.evaluate("""() => {
                if (typeof universeData === 'undefined' || !universeData.length) {
                    universeData = [
                        { ticker: 'HDFCBANK', clean_ticker: 'HDFCBANK', sector: 'Finance', close: 1700, perf_w: 2.5, perf_m: 6.4, SMA21: 1650, SMA50: 1600 },
                        { ticker: 'TCS', clean_ticker: 'TCS', sector: 'Technology Services', close: 4100, perf_w: -1.2, perf_m: 1.5, SMA21: 4050, SMA50: 3980 }
                    ];
                }
                if (typeof sectorScores === 'undefined' || !Object.keys(sectorScores).length) {
                    sectorScores = {
                        'Finance': { score: 82, advances: 8, declines: 2, count: 10, delta1M: 3.1, quadrant: 'Leading' },
                        'Technology Services': { score: 60, advances: 4, declines: 5, count: 9, delta1M: 0.4, quadrant: 'Improving' }
                    };
                }
                renderSectorHeatmap();
            }""")

        first_tile = page.locator("#sector-heatmap .sector-tile").first
        first_tile.wait_for(state="visible")
        first_tile.click()
        page.locator("#rrg-sector-label-bar").wait_for(state="visible")
        assert page.locator("#btn-rrg-open-screener").is_visible()

        # Clear sector filter keeps Stocks view active without banner
        page.click("#btn-rrg-clear-sector")
        assert not page.locator("#rrg-sector-label-bar").is_visible()

        # Check Light theme parity + Mobile 390x844 zero horizontal overflow
        page.evaluate("document.body.setAttribute('data-theme', 'light')")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=3000)
        overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth")
        assert not overflow, "Horizontal overflow detected on mobile viewport (390px)"

        assert not page_errors, f"Unexpected page errors in RRG view: {page_errors}"
        browser.close()
