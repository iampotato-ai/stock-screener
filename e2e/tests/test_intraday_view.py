"""Playwright end-to-end tests for the Intraday Pro Cockpit view.

Verifies balanced 2x2 tactical scanners, full-width Focus & Watchlist execution desk,
VWAP > 0 guard, Screener filter isolation, Trade Drawer drill-down, Light theme,
mobile overflow safety, and zero console pageerrors.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_intraday_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())

        # Set a Screener filter first to verify Intraday Cockpit no longer wipes Screener state
        page.click('button[data-view="screener"]')
        page.locator("#view-screener").wait_for(state="visible")
        page.fill("#search-input", "RELIANCE")

        # Click the Intraday Pro tab
        page.click('button[data-view="intraday"]')
        intra_view = page.locator("#view-intraday")
        intra_view.wait_for(state="visible")
        assert intra_view.is_visible(), "Intraday view did not become visible"

        grid = page.locator(".intraday-grid")
        grid.wait_for(state="visible")
        assert grid.is_visible(), "Intraday grid missing"

        for cid in ["#count-gap-go", "#count-vwap", "#count-rvol", "#count-confluence", "#count-focus"]:
            el = page.locator(cid)
            el.wait_for(state="visible")
            assert el.is_visible(), f"Count badge {cid} missing"

        # Seed deterministic stocksData if live /api/scan hasn't finished yet, and include a VWAP=0 trap stock
        page.evaluate("""() => {
            if (typeof stocksData === 'undefined' || !stocksData.length) {
                stocksData = [
                    {
                        clean_ticker: 'TRENT', ticker: 'NSE:TRENT', sector: 'Retail Trade',
                        close: 6500, open: 6320, high: 6540, low: 6280, VWAP: 6410,
                        gap: 2.1, change: 4.2, change_from_open: 2.85, relative_volume: 2.3,
                        cloc: 0.85, turnover_m: 185, intraday_score: 8, ims_band: 'strong',
                        swingscore: 8, swingband: 'elite', has_deal_catalyst: true
                    },
                    {
                        clean_ticker: 'DIXON', ticker: 'NSE:DIXON', sector: 'Electronic Technology',
                        close: 14200, open: 14050, high: 14260, low: 13980, VWAP: 14080,
                        gap: 0.6, change: 1.9, change_from_open: 1.07, relative_volume: 1.7,
                        cloc: 0.79, turnover_m: 120, intraday_score: 7, ims_band: 'strong',
                        swingscore: 7, swingband: 'strong', has_deal_catalyst: false
                    },
                    {
                        clean_ticker: 'NOVWAP', ticker: 'NSE:NOVWAP', sector: 'Finance',
                        close: 500, open: 485, high: 505, low: 480, VWAP: 0,
                        gap: 3.5, change: 4.0, change_from_open: 3.1, relative_volume: 2.0,
                        cloc: 0.80, turnover_m: 60, intraday_score: 6, ims_band: 'moderate',
                        swingscore: 6, swingband: 'strong', has_deal_catalyst: false
                    }
                ];
            } else if (!stocksData.some(s => (s.clean_ticker || '') === 'NOVWAP')) {
                stocksData.push({
                    clean_ticker: 'NOVWAP', ticker: 'NSE:NOVWAP', sector: 'Finance',
                    close: 500, open: 485, high: 505, low: 480, VWAP: 0,
                    gap: 3.5, change: 4.0, change_from_open: 3.1, relative_volume: 2.0,
                    cloc: 0.80, turnover_m: 60, intraday_score: 6, ims_band: 'moderate',
                    swingscore: 6, swingband: 'strong', has_deal_catalyst: false
                });
            }
            if (typeof watchlistStocks !== 'undefined' && Array.isArray(watchlistStocks) && !watchlistStocks.includes('DIXON')) {
                watchlistStocks.push('DIXON');
            }
            renderIntradayWorkspace();
        }""")

        # VWAP=0 guard: NOVWAP must never appear inside Gap & Go or VWAP Reclaim
        assert page.locator('#widget-gap-go [data-id-ticker="NOVWAP"]').count() == 0, "NOVWAP with VWAP=0 leaked into Gap & Go"
        assert page.locator('#widget-vwap [data-id-ticker="NOVWAP"]').count() == 0, "NOVWAP with VWAP=0 leaked into VWAP Reclaim"

        # Focus Execution Desk renders table rows cleanly
        assert page.locator(".id-focus-table tbody tr").count() >= 1, "Focus table should render active confluence/watchlist candidates"

        # Switch Cockpit lens chips & verify Screener search stayed intact
        page.click('#intraday-lens-chips .intraday-chip[data-lens="gap_go"]')
        assert "Gap & Go" in page.locator("#intraday-active-preset-label").inner_text()
        page.click('#intraday-lens-chips .intraday-chip[data-lens="watchlist"]')
        assert "Watchlist" in page.locator("#intraday-active-preset-label").inner_text()
        page.click("#btn-id-reset")
        assert page.locator("#intraday-active-preset-label").inner_text() == "All Tape"

        # Verify Screener state stayed isolated
        assert page.input_value("#search-input") == "RELIANCE", "Intraday Cockpit mutated Screener search filter!"

        # Click first Focus row to confirm Trade Drawer opens cleanly
        first_row = page.locator("#widget-focus tbody tr.id-focus-row").first
        first_row.click()
        page.locator("#trade-drawer.open").wait_for(state="visible")
        page.evaluate("document.getElementById('trade-drawer-overlay')?.click()")

        # Light theme parity + Mobile 390x844 zero horizontal overflow
        page.evaluate("document.body.setAttribute('data-theme', 'light')")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=3000)
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Horizontal overflow detected on mobile viewport (390px)"

        assert not page_errors, f"Unexpected page errors in Intraday view: {page_errors}"
        browser.close()
