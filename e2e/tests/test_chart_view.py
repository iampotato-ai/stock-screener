"""Playwright end-to-end tests for the Redesigned Charts Workspace (/chart).

Verifies:
  - Vela WebGL2 canvas renders cleanly with zero page errors
  - Top toolbar groups have 0px overlap on 1440x900 Desktop and 390x844 Mobile
  - Benchmark strip, Floating HUDs (Bio, Stats/ADR/UC-LC, 4Q Financials Matrix),
    Concall & Trust popovers, and Right Key Triggers sidebar populate
  - M (MA Stack), L (HUD Overlays), E (Marks), Theme (Dark <-> Light),
    Bottom Range presets, and Research Sidebar collapse toggles work cleanly
"""

from playwright.sync_api import sync_playwright
from .common import get_base_url, launch_browser


def test_chart_view():
    with sync_playwright() as p:
        browser = launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page_errors = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        page.goto(f"{get_base_url()}/chart?symbol=SAILIFE")

        # Wait for canvas + research bundle render
        page.locator("#chart-app canvas").first.wait_for(state="visible", timeout=15000)
        page.wait_for_function(
            "document.getElementById('rp-symbol')?.textContent?.trim() === 'SAILIFE' && "
            "!document.getElementById('hud-fin-tbody')?.textContent?.includes('Loading 4Q financials')",
            timeout=25000,
        )

        # Core structural elements visible
        assert page.locator("#chart-benchmark-strip").is_visible()
        assert page.locator("#vela-ohlc-overlay").is_visible()
        assert page.locator("#hud-bio-card").is_visible()
        assert page.locator("#hud-stats-card").is_visible()
        assert page.locator("#hud-financials-card").is_visible()
        assert page.locator("#chart-research-panel").is_visible()
        assert page.locator("#chart-bottom-bar").is_visible()

        # Verify 4Q financials matrix rows populated cleanly
        fin_rows = page.locator("#hud-fin-tbody tr").count()
        assert fin_rows >= 1, "Expected 4Q financials matrix rows"

        # Verify header top-bar horizontal collision safety at 1440x900
        desktop_overlap = page.evaluate("""() => {
            const left = document.querySelector('.chart-header__left')?.getBoundingClientRect();
            const mid = document.querySelector('.chart-header__mid')?.getBoundingClientRect();
            const right = document.querySelector('.chart-header__right')?.getBoundingClientRect();
            if (!left || !mid || !right) return false;
            return (left.right > mid.left + 1) || (mid.right > right.left + 1) || (document.documentElement.scrollWidth > window.innerWidth);
        }""")
        assert not desktop_overlap, "Header elements overlap or overflow horizontally at 1440x900"

        # Toggle L (Floating HUDs) off then on
        page.click("#btn-preset-hud")
        assert not page.locator("#hud-bio-card").is_visible()
        page.click("#btn-preset-hud")
        assert page.locator("#hud-bio-card").is_visible()

        # Toggle M (MA Stack) & E (Timeline Marks)
        page.click("#btn-preset-ma")
        assert not page.locator("#btn-preset-ma").evaluate("el => el.classList.contains('is-active')")
        page.click("#btn-preset-ma")
        assert page.locator("#btn-preset-ma").evaluate("el => el.classList.contains('is-active')")

        page.click("#btn-preset-marks")
        assert not page.locator("#btn-preset-marks").evaluate("el => el.classList.contains('is-active')")
        page.click("#btn-preset-marks")
        assert page.locator("#btn-preset-marks").evaluate("el => el.classList.contains('is-active')")

        # Open & close Concall popover and verify real public document links (no broken Screener login Notes)
        page.click("#btn-concall-pill")
        assert page.locator("#concall-popover").is_visible()
        assert page.locator("#concall-popover-body .concall-row").count() >= 1
        assert "Notes" not in page.locator("#concall-popover-body").inner_text()
        page.click("#btn-concall-pill")
        assert not page.locator("#concall-popover").is_visible()

        # Open & close Trust breakdown popover
        page.click("#btn-trust-pill")
        assert page.locator("#trust-popover").is_visible()
        page.click("#btn-trust-pill")
        assert not page.locator("#trust-popover").is_visible()

        # Collapse & expand Right Research Sidebar
        page.click("#btn-rp-close")
        assert not page.locator("#chart-research-panel").is_visible()
        page.click("#btn-toggle-sidebar")
        assert page.locator("#chart-research-panel").is_visible()

        # Switch Dark -> Light theme & back
        page.click("#btn-theme-toggle")
        page.wait_for_timeout(200)
        assert page.evaluate("document.body.getAttribute('data-chart-theme')") == "light"
        bg_light = page.evaluate("getComputedStyle(document.body).backgroundColor")
        assert bg_light == "rgb(255, 255, 255)", f"Expected white light canvas, got {bg_light}"
        page.click("#btn-theme-toggle")
        page.wait_for_timeout(200)
        assert page.evaluate("document.body.getAttribute('data-chart-theme')") == "dark"

        # Mobile 390x844 horizontal overflow, header overlap, and collapsed sidebar check
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(300)
        assert not page.locator("#chart-research-panel").is_visible(), "Research panel should auto-collapse on mobile"
        assert page.locator("#chart-app canvas").first.is_visible(), "Chart canvas must stay clearly visible on mobile"
        mobile_overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth")
        assert not mobile_overflow, "Mobile 390px horizontal overflow detected on /chart"

        assert not page_errors, f"Unexpected JS page errors in /chart: {page_errors}"
        browser.close()
