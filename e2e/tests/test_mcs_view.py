"""Playwright end-to-end tests for the Momentum Confidence Score™ view (#view-momentum-score).

Verifies workspace activation, Classic/Swing toggle, 5 clickable KPI cards,
1440px-fit leaderboard (zero horizontal clipping), Search/Sector/Badge filters,
Score Distribution & Regime sub-tab, Slide-Over Drawer (#mcs-drawer),
Light theme contrast, Mobile 390px overflow safety, and zero page errors.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_mcs_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())
        page.click("#tab-momentum-score")

        view = page.locator("#view-momentum-score")
        view.wait_for(state="visible")
        assert view.is_visible(), "MCS view not visible"

        # Wait for leaderboard load to complete
        page.wait_for_function(
            "document.querySelectorAll('#mcs-tbody tr[data-mcs-symbol]').length > 0 || "
            "/matched|Failed/i.test(document.getElementById('mcs-tbody')?.innerText || '')",
            timeout=25000,
        )

        # Verify 5 KPI cards, mode switcher, filters & action buttons
        assert page.locator("#mcs-kpi-strip .mcs-kpi-card").count() == 5
        assert page.locator("#mcs-mode-classic").is_visible()
        assert page.locator("#mcs-mode-swing").is_visible()
        assert page.locator("#mcs-filter-min-score").is_visible()
        assert page.locator("#mcs-badge-chips .mcs-chip-btn").count() == 5
        assert page.locator("#mcs-search").is_visible()
        assert page.locator("#mcs-sector-filter").is_visible()
        assert page.locator("#btn-mcs-refresh").is_visible()
        assert page.locator("#btn-calculate-all-mcs").is_visible()
        assert page.locator("#btn-export-mcs").is_visible()

        # Verify zero horizontal clipping at 1440px desktop
        dims = page.evaluate("""() => {
            const tbl = document.getElementById('mcs-table');
            const wrap = tbl?.parentElement;
            return { tblW: tbl?.scrollWidth || 0, wrapW: wrap?.clientWidth || 0 };
        }""")
        assert dims["tblW"] <= dims["wrapW"] + 2, f"MCS table clipped horizontally at 1440px: {dims}"

        # Test Classic -> Swing toggle -> Classic
        page.click("#mcs-mode-swing")
        assert page.locator("#mcs-mode-swing.swing-active").count() == 1
        page.click("#mcs-mode-classic")
        assert page.locator("#mcs-mode-classic.classic-active").count() == 1

        # Open Slide-Over Inspector Drawer if scored rows exist
        row_count = page.locator("#mcs-tbody tr[data-mcs-symbol]").count()
        if row_count > 0:
            first_sym = page.locator("#mcs-tbody tr[data-mcs-symbol]").first.get_attribute("data-mcs-symbol")
            page.fill("#mcs-search", first_sym)
            page.wait_for_timeout(150)
            assert page.locator("#mcs-tbody tr[data-mcs-symbol]").count() >= 1
            page.fill("#mcs-search", "")

            page.locator("#mcs-tbody tr[data-mcs-symbol]").first.click()
            drawer = page.locator("#mcs-drawer")
            drawer.wait_for(state="visible", timeout=10000)
            page.wait_for_function("document.querySelectorAll('#mcs-drawer-score-ring .mcs-dual-rings').length === 1", timeout=10000)
            assert page.locator("#btn-mcs-drawer-rescore").is_visible()
            assert page.locator("#btn-mcs-drawer-trade").is_visible()
            assert page.locator("#btn-mcs-drawer-tv").is_visible()
            page.click("#mcs-drawer-close")
            drawer.wait_for(state="hidden", timeout=5000)

        # Sub-tab toggle: Score Distribution & Regime -> Leaderboard
        page.click('#view-momentum-score .mcs-sub-tab[data-sub="distribution"]')
        page.locator("#mcs-panel-distribution").wait_for(state="visible")
        assert page.locator("#mcs-panel-distribution .mcs-dist-grid").is_visible()
        page.click('#view-momentum-score .mcs-sub-tab[data-sub="leaderboard"]')
        page.locator("#mcs-panel-leaderboard").wait_for(state="visible")

        # Light theme sanity check: mode toggle & select must NOT stay dark slate
        page.evaluate("document.body.setAttribute('data-theme', 'light')")
        page.wait_for_timeout(200)
        sel_bg = page.evaluate("getComputedStyle(document.getElementById('mcs-filter-min-score')).backgroundColor")
        assert sel_bg != "rgba(0, 0, 0, 0.3)", f"Light mode select kept dark translucent bg: {sel_bg}"

        # Mobile 390x844 horizontal overflow safety
        page.evaluate("document.body.setAttribute('data-theme', 'dark')")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=4000)
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Mobile 390px horizontal overflow detected"

        assert not page_errors, f"Unexpected page errors in MCS view: {page_errors}"
        browser.close()
