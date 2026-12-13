"""Playwright end-to-end tests for the IPO Momentum view (#view-ipo).

Covers IPO Base stage cards, Scatter Canvas sizing, Search/RS/Sort controls,
Cards vs List table toggle, Trade Drawer drill-down, All IPOs dual-listing
deduplication, independent Exchange & Age filter chips, Light theme parity,
mobile overflow safety, and zero pageerrors.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_ipo_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())

        # Activate IPO Momentum tab
        page.click("#tab-ipo")
        view = page.locator("#view-ipo")
        view.wait_for(state="visible")
        assert view.is_visible(), "IPO view not visible"

        wrapper = page.locator(".ipo-workspace-wrapper")
        wrapper.wait_for(state="visible")
        assert wrapper.is_visible(), "IPO workspace wrapper missing"

        # Wait for IPO Base listings & scatter canvas to finish initial load
        page.wait_for_function(
            """() => {
                const cards = document.querySelectorAll('#ipo-base-cards-grid .ipo-base-card');
                const note = document.getElementById('ipo-scatter-count-note');
                return cards.length > 0 && note && /sectors plotted/i.test(note.textContent || '');
            }""",
            timeout=20000,
        )

        # Scatter canvas renders with non-zero box
        canvas = page.locator("#ipo-scatter-canvas")
        canvas.wait_for(state="visible")
        box = canvas.bounding_box()
        assert box and box["width"] > 200 and box["height"] > 200, f"Unexpected scatter canvas size: {box}"

        # Stage card switching (Forming -> Fresh Breakout -> Climbing -> Forming)
        page.click('#ipo-stage-fresh')
        assert page.locator('#ipo-stage-fresh.active').count() == 1
        assert "Fresh Breakouts" in page.locator("#ipo-base-cards-title").inner_text()
        page.click('#ipo-stage-climbing')
        assert page.locator('#ipo-stage-climbing.active').count() == 1
        page.click('#ipo-stage-forming')
        assert page.locator('#ipo-stage-forming.active').count() == 1

        # Pick first stage that has at least 1 card so filtering/drawer checks work reliably
        if page.locator("#ipo-base-cards-grid .ipo-base-card").count() == 0:
            for st_id in ["#ipo-stage-fresh", "#ipo-stage-climbing", "#ipo-stage-played"]:
                page.click(st_id)
                if page.locator("#ipo-base-cards-grid .ipo-base-card").count() > 0:
                    break

        initial_cards = page.locator("#ipo-base-cards-grid .ipo-base-card").count()
        assert initial_cards > 0, "Expected at least one IPO Base card in one of the lifecycle stages"

        # Test List table toggle -> .ipo-list-table renders -> toggle back to Cards
        page.click("#ipo-base-view-list")
        page.locator("#ipo-base-cards-grid .ipo-list-table").wait_for(state="visible")
        assert page.locator("#ipo-base-cards-grid .ipo-list-table tbody tr").count() == initial_cards
        page.click("#ipo-base-view-cards")
        page.locator("#ipo-base-cards-grid .ipo-base-card").first.wait_for(state="visible")

        # Test Search / Min-RS / Sort controls
        first_ticker = page.locator("#ipo-base-cards-grid .ipo-base-card .ticker-box").first.inner_text().strip()
        page.fill("#ipo-base-search", first_ticker)
        assert page.locator("#ipo-base-cards-grid .ipo-base-card").count() >= 1
        page.fill("#ipo-base-search", "")
        page.select_option("#ipo-base-min-rs", "70")
        page.select_option("#ipo-base-min-rs", "0")
        page.select_option("#ipo-base-sort", "pivot")
        page.select_option("#ipo-base-sort", "rs")

        # Clicking an IPO Base card opens #trade-drawer
        page.locator("#ipo-base-cards-grid .ipo-base-card").first.click()
        page.locator("#trade-drawer.open").wait_for(state="visible")
        page.evaluate("document.getElementById('trade-drawer-overlay')?.click()")

        # Switch to All IPOs subtab
        page.click("#ipo-subtab-all")
        page.locator("#ipo-all-content.active").wait_for(state="visible")
        page.wait_for_function(
            "document.querySelectorAll('#ipo-table-body tr[data-ipo-ticker]').length > 0",
            timeout=15000,
        )

        # Verify clicking Age filter preserves active Exchange filter chip (regression check)
        assert page.locator('#ipo-exchange-filters .filter-chip.active').count() == 1
        page.click('#ipo-age-filters .filter-chip[data-val="1y"]')
        page.wait_for_timeout(400)
        assert page.locator('#ipo-exchange-filters .filter-chip.active').count() == 1, "Age filter cleared Exchange active chip!"
        assert page.locator('#ipo-age-filters .filter-chip.active').count() == 1
        page.click('#ipo-age-filters .filter-chip[data-val="all"]')
        page.wait_for_function(
            "document.querySelectorAll('#ipo-table-body tr[data-ipo-ticker]').length > 0",
            timeout=10000,
        )

        # Verify no dual-listed NSE+BSE duplicates appear together under Exchange=All
        tickers = page.evaluate(
            """() => Array.from(document.querySelectorAll('#ipo-table-body tr[data-ipo-ticker]'))
                .map(tr => tr.getAttribute('data-ipo-ticker') || '')"""
        )
        base_symbols = [t.rsplit(".", 1)[0].upper() for t in tickers if t]
        assert len(base_symbols) == len(set(base_symbols)), "Duplicate NSE/BSE base tickers found when Exchange=All!"

        # Test All IPOs search & Export CSV button visibility & row drawer click
        page.locator("#btn-ipo-export-csv").wait_for(state="visible")
        row_ticker = tickers[0].rsplit(".", 1)[0]
        page.fill("#ipo-all-search", row_ticker)
        assert page.locator("#ipo-table-body tr[data-ipo-ticker]").count() >= 1
        page.locator("#ipo-table-body tr[data-ipo-ticker]").first.click()
        page.locator("#trade-drawer.open").wait_for(state="visible")
        page.evaluate("document.getElementById('trade-drawer-overlay')?.click()")
        page.fill("#ipo-all-search", "")

        # Light theme parity + Mobile 390x844 zero horizontal overflow across both subtabs
        page.evaluate("document.body.setAttribute('data-theme', 'light')")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=3000)
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Horizontal overflow on All IPOs mobile (390px)"

        page.click("#ipo-subtab-base")
        page.locator("#ipo-base-content.active").wait_for(state="visible")
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=3000)
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Horizontal overflow on IPO Base mobile (390px)"

        assert not page_errors, f"Unexpected page errors in IPO view: {page_errors}"
        browser.close()
