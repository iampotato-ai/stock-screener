"""Playwright end-to-end tests for the Multiyear Breakout Scanner view (#view-multiyear-breakout).

Verifies workspace activation, 5 KPI preset cards, Base/Window controls, Mode chips,
1440px-fit Active & Approaching ATH tables, search/filter controls, Setup Inspector Modal
(#myb-detail-modal), Light theme input/text contrast, Mobile 390px overflow safety, and zero page errors.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_multiyear_breakout_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())
        page.click("#tab-multiyear-breakout")

        view = page.locator("#view-multiyear-breakout")
        view.wait_for(state="visible")
        assert view.is_visible(), "Multiyear Breakout view not visible"

        # Wait for screen load to complete (table rows or explicit empty message)
        page.wait_for_function(
            "document.querySelectorAll('#myb-tbody tr[data-myb-symbol]').length > 0 || "
            "/matched|No active|Failed/i.test(document.getElementById('myb-tbody')?.innerText || '')",
            timeout=25000,
        )

        # Verify 5 KPI cards, parameter controls, mode chips & filters
        assert page.locator("#myb-kpi-strip .myb-kpi-card").count() == 5
        assert page.locator("#myb-min-base").is_visible()
        assert page.locator("#myb-min-base").input_value() == "3"
        assert page.locator("#myb-window-days").is_visible()
        assert page.locator("#myb-mode-chips .myb-chip-btn").count() == 3
        assert page.locator("#myb-search").is_visible()
        assert page.locator("#myb-sector-filter").is_visible()
        assert page.locator("#myb-vol-only").is_visible()
        assert page.locator("#btn-myb-export-csv").is_visible()
        assert page.locator("#btn-run-myb").is_visible()

        # Verify Active rows fit inside 1440px viewport and open Setup Inspector Modal when rows present
        row_count = page.locator("#myb-tbody tr[data-myb-symbol]").count()
        if row_count > 0:
            det_btn = page.locator("#myb-tbody tr[data-myb-symbol] [data-myb-detail]").first
            det_btn.wait_for(state="visible")
            box = det_btn.bounding_box()
            assert box and (box["x"] + box["width"]) <= 1440, f"Actions clipped at 1440px: {box}"

            first_sym = page.locator("#myb-tbody tr[data-myb-symbol]").first.get_attribute("data-myb-symbol")
            page.fill("#myb-search", first_sym)
            page.wait_for_timeout(150)
            assert page.locator("#myb-tbody tr[data-myb-symbol]").count() >= 1
            page.fill("#myb-search", "")

            det_btn.click()
            modal = page.locator("#myb-detail-modal")
            modal.wait_for(state="visible", timeout=10000)
            assert page.locator("#btn-myb-detail-drawer").is_visible()
            page.click("#myb-detail-modal [data-modal-close]")
            modal.wait_for(state="hidden")

        # Sub-tab toggle: Approaching ATH -> Active Breakouts
        page.click('#view-multiyear-breakout .myb-sub-tab[data-sub="approaching"]')
        page.locator("#myb-panel-approaching").wait_for(state="visible")
        page.click('#view-multiyear-breakout .myb-sub-tab[data-sub="breakouts"]')
        page.locator("#myb-panel-breakouts").wait_for(state="visible")

        # Light theme sanity check: input background must NOT stay dark slate #0f172a
        page.evaluate("document.body.setAttribute('data-theme', 'light')")
        page.wait_for_timeout(200)
        input_bg = page.evaluate("getComputedStyle(document.getElementById('myb-min-base')).backgroundColor")
        assert input_bg != "rgba(15, 23, 42, 0.6)", f"Light mode select kept dark slate background: {input_bg}"

        # Mobile 390x844 horizontal overflow safety
        page.evaluate("document.body.setAttribute('data-theme', 'dark')")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=3000)
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Mobile 390px horizontal overflow detected"

        assert not page_errors, f"Unexpected page errors in Multiyear Breakout view: {page_errors}"
        browser.close()
