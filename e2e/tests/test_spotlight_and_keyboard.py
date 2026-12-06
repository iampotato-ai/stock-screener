import time
from playwright.sync_api import sync_playwright
from .common import get_dashboard_url, launch_browser


def test_spotlight_click_navigation():
    with sync_playwright() as p:
        browser = launch_browser(p)
        page = browser.new_page()
        page.goto(get_dashboard_url())
        page.wait_for_selector(".workspace-tab[data-view='dashboard']")

        # Open Spotlight via the search trigger
        page.click(".spotlight-header-search")
        page.wait_for_selector("#spotlight-overlay")

        # Click on "Watchlist & Trade Journal" in spotlight results
        watchlist_item = page.locator(".spotlight-item:has-text('Watchlist & Trade Journal')")
        watchlist_item.wait_for(state="visible")
        watchlist_item.click()

        # Wait for overlay to disappear
        page.locator("#spotlight-overlay").wait_for(state="detached")

        # Verify the Watchlist tab and view are now active
        assert "active" in page.locator(".workspace-tab[data-view='watchlist']").get_attribute("class")
        assert "active" in page.locator("#view-watchlist").get_attribute("class")
        browser.close()


def test_spotlight_keyboard_enter_navigation():
    with sync_playwright() as p:
        browser = launch_browser(p)
        page = browser.new_page()
        page.goto(get_dashboard_url())
        page.wait_for_selector(".workspace-tab[data-view='dashboard']")

        # Press / to open Spotlight
        page.keyboard.press("/")
        page.wait_for_selector("#spotlight-overlay")

        # Type "screener" to filter
        page.fill("#spotlight-input", "screener")
        time.sleep(0.3)

        # Press Enter on the filtered result
        page.keyboard.press("Enter")
        page.locator("#spotlight-overlay").wait_for(state="detached")

        # Verify the Screener tab and view are now active
        assert "active" in page.locator(".workspace-tab[data-view='screener']").get_attribute("class")
        assert "active" in page.locator("#view-screener").get_attribute("class")
        browser.close()


def test_windows_keyboard_shortcuts():
    with sync_playwright() as p:
        browser = launch_browser(p)
        page = browser.new_page()
        page.goto(get_dashboard_url())
        page.wait_for_selector(".workspace-tab[data-view='dashboard']")

        # Test Alt+3 for Watchlist
        page.keyboard.press("Alt+3")
        page.wait_for_selector("#view-watchlist.active")
        assert "active" in page.locator(".workspace-tab[data-view='watchlist']").get_attribute("class")

        # Test Alt+4 for RRG
        page.keyboard.press("Alt+4")
        page.wait_for_selector("#view-rrg.active")
        assert "active" in page.locator(".workspace-tab[data-view='rrg']").get_attribute("class")

        # Test F1 for Dashboard
        page.keyboard.press("F1")
        page.wait_for_selector("#view-dashboard.active")
        assert "active" in page.locator(".workspace-tab[data-view='dashboard']").get_attribute("class")

        # Test Alt+S for Screener
        page.keyboard.press("Alt+s")
        page.wait_for_selector("#view-screener.active")
        assert "active" in page.locator(".workspace-tab[data-view='screener']").get_attribute("class")
        browser.close()
