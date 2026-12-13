"""Playwright end-to-end tests for the Bull Snort Screener view (#view-bull-snort).

Verifies workspace activation, 5 KPI preset cards, threshold controls, 1440px-fit
active & coil tables, search/filter controls, Setup Inspector Modal (#bull-snort-detail-modal),
Light theme input/text contrast, Mobile 390px overflow safety, and zero page errors.
"""

from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_bull_snort_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(get_dashboard_url())
        page.click("#tab-bull-snort")

        view = page.locator("#view-bull-snort")
        view.wait_for(state="visible")
        assert view.is_visible(), "Bull Snort view not visible"

        # Wait for screen load to complete (table has rows or explicit empty message)
        page.wait_for_function(
            "document.querySelectorAll('#bull-snort-tbody tr[data-bs-symbol]').length > 0 || "
            "/qualified|No Bull Snort/i.test(document.getElementById('bull-snort-tbody')?.innerText || '')",
            timeout=25000,
        )

        # Verify KPI strip, params bar, freshness & sync button
        assert page.locator("#bs-kpi-strip .bs-kpi-card").count() == 5
        assert page.locator("#bs-vol-period").is_visible()
        assert page.locator("#bs-vol-surge").is_visible()
        assert page.locator("#bs-min-gap").is_visible()
        assert page.locator("#bs-max-gap").is_visible()
        assert page.locator("#bs-close-pos").is_visible()
        assert page.locator("#btn-run-bull-snort").is_visible()
        assert page.locator("#btn-bs-sync-eod").is_visible()

        # Verify Active rows fit inside 1440px viewport and open Setup Inspector Modal when present
        row_count = page.locator("#bull-snort-tbody tr[data-bs-symbol]").count()
        if row_count > 0:
            det_btn = page.locator("#bull-snort-tbody tr[data-bs-symbol] [data-bs-detail]").first
            det_btn.wait_for(state="visible")
            box = det_btn.bounding_box()
            assert box and (box["x"] + box["width"]) <= 1440, f"Actions clipped at 1440px: {box}"

            first_sym = page.locator("#bull-snort-tbody tr[data-bs-symbol]").first.get_attribute("data-bs-symbol")
            page.fill("#bs-search", first_sym)
            page.wait_for_timeout(150)
            assert page.locator("#bull-snort-tbody tr[data-bs-symbol]").count() >= 1
            page.fill("#bs-search", "")

            det_btn.click()
            modal = page.locator("#bull-snort-detail-modal")
            modal.wait_for(state="visible", timeout=10000)
            assert page.locator("#btn-bs-detail-drawer").is_visible()
            page.click("#bull-snort-detail-modal [data-modal-close]")
            modal.wait_for(state="hidden")

        # Sub-tab toggle: Coiling Near 200 DMA -> Active Snorts
        page.click('#view-bull-snort .bs-sub-tab[data-sub="coils"]')
        page.locator("#bs-panel-coils").wait_for(state="visible")
        page.click('#view-bull-snort .bs-sub-tab[data-sub="active"]')
        page.locator("#bs-panel-active").wait_for(state="visible")

        # Light theme sanity check: input background must NOT stay dark slate #0f172a
        page.evaluate("document.body.setAttribute('data-theme', 'light')")
        page.wait_for_timeout(200)
        input_bg = page.evaluate("getComputedStyle(document.getElementById('bs-vol-surge')).backgroundColor")
        assert input_bg != "rgba(15, 23, 42, 0.6)", f"Light mode input kept dark slate background: {input_bg}"

        # Mobile 390x844 horizontal overflow safety
        page.evaluate("document.body.setAttribute('data-theme', 'dark')")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.documentElement.scrollWidth <= window.innerWidth", timeout=3000)
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), "Mobile 390px horizontal overflow detected"

        assert not page_errors, f"Unexpected page errors in Bull Snort view: {page_errors}"
        browser.close()
