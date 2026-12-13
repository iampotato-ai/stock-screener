"""
Tests for ScreenerInClient — Screener.in fundamental data fetcher.

Tests cover:
  - Top ratios parsing
  - Quarterly results parsing
  - Shareholding pattern parsing (including pledge detection)
  - Cash flow parsing
  - Profit & Loss parsing with YoY growth calculation
  - extract_for_fundamental_analyzer mapping
  - Cache hit/miss behavior
  - Timeout and network failure handling
  - Consolidated vs standalone fallback
"""

import time
import pytest
from unittest.mock import patch, MagicMock

from app.services.screener_in_client import (
    ScreenerInClient,
    _clean,
    _parse_number_value,
    _SCREENER_CACHE,
    _SCREENER_CACHE_LOCK,
)


# ─── Sample HTML fixtures ────────────────────────────────────────────────────────

SAMPLE_COMPANY_HTML = """
<html>
<body>
<ul id="top-ratios">
  <li><span class="name">Market Cap</span><span class="number">15,00,000 Cr.</span></li>
  <li><span class="name">Stock P/E</span><span class="number">28.5</span></li>
  <li><span class="name">ROCE</span><span class="number">22.3 %</span></li>
  <li><span class="name">ROE</span><span class="number">18.7 %</span></li>
  <li><span class="name">Debt to Equity</span><span class="number">0.25</span></li>
  <li><span class="name">Dividend Yield</span><span class="number">1.2 %</span></li>
  <li><span class="name">Book Value</span><span class="number">950</span></li>
  <li><span class="name">EPS</span><span class="number">85.5</span></li>
</ul>

<section id="quarters">
  <table>
    <thead>
      <tr>
        <th></th>
        <th>Jun 2025</th>
        <th>Sep 2025</th>
        <th>Dec 2025</th>
        <th>Mar 2026</th>
      </tr>
    </thead>
    <tbody>
      <tr><td>Sales</td><td>2,50,000</td><td>2,60,000</td><td>2,70,000</td><td>2,80,000</td></tr>
      <tr><td>Expenses</td><td>2,00,000</td><td>2,05,000</td><td>2,10,000</td><td>2,15,000</td></tr>
      <tr><td>OPM %</td><td>20%</td><td>21%</td><td>22%</td><td>23%</td></tr>
      <tr><td>Net Profit</td><td>30,000</td><td>32,000</td><td>34,000</td><td>36,000</td></tr>
      <tr><td>EPS</td><td>22.5</td><td>24.0</td><td>25.5</td><td>27.0</td></tr>
    </tbody>
  </table>
</section>

<section id="shareholding">
  <table>
    <thead>
      <tr><th></th><th>Jun 2025</th><th>Sep 2025</th><th>Dec 2025</th><th>Mar 2026</th></tr>
    </thead>
    <tbody>
      <tr><td>Promoters</td><td>50.2%</td><td>50.1%</td><td>50.1%</td><td>50.0%</td></tr>
      <tr><td>FIIs</td><td>23.5%</td><td>24.0%</td><td>24.2%</td><td>24.5%</td></tr>
      <tr><td>DIIs</td><td>15.0%</td><td>14.8%</td><td>14.6%</td><td>14.5%</td></tr>
      <tr><td>Public</td><td>11.3%</td><td>11.1%</td><td>11.1%</td><td>11.0%</td></tr>
      <tr><td>Pledge %</td><td>0%</td><td>0%</td><td>0%</td><td>0%</td></tr>
    </tbody>
  </table>
</section>

<section id="cash-flow">
  <table>
    <thead>
      <tr><th></th><th>Mar 2023</th><th>Mar 2024</th><th>Mar 2025</th><th>Mar 2026</th></tr>
    </thead>
    <tbody>
      <tr><td>Cash from Operating Activity</td><td>40,000</td><td>45,000</td><td>48,000</td><td>52,000</td></tr>
      <tr><td>Cash from Investing Activity</td><td>-20,000</td><td>-22,000</td><td>-24,000</td><td>-25,000</td></tr>
      <tr><td>Cash from Financing Activity</td><td>-15,000</td><td>-18,000</td><td>-20,000</td><td>-22,000</td></tr>
    </tbody>
  </table>
</section>

<section id="profit-loss">
  <table>
    <thead>
      <tr><th></th><th>Mar 2023</th><th>Mar 2024</th><th>Mar 2025</th><th>Mar 2026</th></tr>
    </thead>
    <tbody>
      <tr><td>Sales</td><td>8,00,000</td><td>9,00,000</td><td>10,00,000</td><td>10,60,000</td></tr>
      <tr><td>Expenses</td><td>6,40,000</td><td>7,00,000</td><td>7,80,000</td><td>8,20,000</td></tr>
      <tr><td>OPM %</td><td>20%</td><td>22%</td><td>22%</td><td>22.6%</td></tr>
      <tr><td>Net Profit</td><td>1,00,000</td><td>1,20,000</td><td>1,30,000</td><td>1,50,000</td></tr>
    </tbody>
  </table>
</section>

</body>
</html>
"""

MINIMAL_HTML = """
<html><body>
<section id="quarters">
  <table>
    <thead><tr><th></th><th>Mar 2026</th></tr></thead>
    <tbody>
      <tr><td>Sales</td><td>1,000</td></tr>
      <tr><td>Net Profit</td><td>100</td></tr>
    </tbody>
  </table>
</section>
</body></html>
"""


# ─── Helper tests ─────────────────────────────────────────────────────────────────

class TestHelpers:
    def test_clean_whitespace(self):
        assert _clean("  hello   world  ") == "hello world"
        assert _clean(None) == ""
        assert _clean("") == ""

    def test_parse_number_value(self):
        assert _parse_number_value("1,500") == 1500.0
        assert _parse_number_value("22.3 %") == 22.3
        assert _parse_number_value("15,00,000 Cr.") == 1500000.0
        assert _parse_number_value("-20,000") == -20000.0
        assert _parse_number_value("—") is None
        assert _parse_number_value("-") is None
        assert _parse_number_value("") is None
        assert _parse_number_value(None) is None
        assert _parse_number_value("abc") is None


# ─── Parsing tests ────────────────────────────────────────────────────────────────

class TestScreenerInClientParsing:
    """Tests for HTML parsing methods (no network calls)."""

    def setup_method(self):
        self.client = ScreenerInClient()

    def test_parse_top_ratios(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(SAMPLE_COMPANY_HTML, 'html.parser')
        ratios = self.client._parse_top_ratios(soup)

        assert ratios.get('pe') == 28.5
        assert ratios.get('roce') == 22.3
        assert ratios.get('roe') == 18.7
        assert ratios.get('debt_to_equity') == 0.25
        assert ratios.get('dividend_yield') == 1.2
        assert ratios.get('eps') == 85.5

    def test_parse_quarterly_results(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(SAMPLE_COMPANY_HTML, 'html.parser')
        quarters = self.client._parse_quarterly_results(soup)

        assert len(quarters) == 4
        # Check last quarter (Mar 2026)
        last_q = quarters[-1]
        assert last_q['quarter'] == 'Mar 2026'
        assert last_q['date_key'] == '2026-03-31'
        assert last_q['revenue'] == 280000.0
        assert last_q['net_profit'] == 36000.0
        assert last_q['eps'] == 27.0
        assert last_q['source'] == 'Screener.in'

    def test_parse_quarterly_results_empty(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup("<html><body></body></html>", 'html.parser')
        quarters = self.client._parse_quarterly_results(soup)
        assert quarters == []

    def test_parse_shareholding(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(SAMPLE_COMPANY_HTML, 'html.parser')
        sh = self.client._parse_shareholding(soup)

        assert sh['promoter_pct'] == 50.0  # Latest column
        assert sh['fii_pct'] == 24.5
        assert sh['dii_pct'] == 14.5
        assert sh['public_pct'] == 11.0
        assert sh['pledge_pct'] == 0.0

    def test_parse_shareholding_empty(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup("<html><body></body></html>", 'html.parser')
        sh = self.client._parse_shareholding(soup)
        assert sh['promoter_pct'] is None
        assert sh['pledge_pct'] is None

    def test_parse_cash_flow(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(SAMPLE_COMPANY_HTML, 'html.parser')
        cf = self.client._parse_cash_flow(soup)

        assert cf['operating'] == 52000.0  # Latest year
        assert cf['investing'] == -25000.0
        assert cf['financing'] == -22000.0

    def test_parse_cash_flow_empty(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup("<html><body></body></html>", 'html.parser')
        cf = self.client._parse_cash_flow(soup)
        assert cf['operating'] is None

    def test_parse_profit_loss_with_yoy_growth(self):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(SAMPLE_COMPANY_HTML, 'html.parser')
        pl = self.client._parse_profit_loss(soup)

        # Revenue: 10,00,000 -> 10,60,000 = 6% growth
        assert pl['revenue_latest'] == 1060000.0
        assert pl['revenue_prev'] == 1000000.0
        assert abs(pl['revenue_growth_yoy'] - 6.0) < 0.1

        # Net profit: 1,30,000 -> 1,50,000 = 15.38% growth
        assert pl['net_profit_latest'] == 150000.0
        assert pl['net_profit_prev'] == 130000.0
        assert abs(pl['profit_growth_yoy'] - 15.38) < 0.5

    def test_parse_complete_company_page(self):
        """Integration test: parse the full HTML and check all sections."""
        data = self.client._parse_company_page(SAMPLE_COMPANY_HTML, 'RELIANCE')

        assert data['symbol'] == 'RELIANCE'
        assert data['source'] == 'Screener.in'
        assert 'ratios' in data
        assert 'quarterly_results' in data
        assert 'shareholding' in data
        assert 'cash_flow' in data
        assert 'profit_loss' in data

        assert len(data['quarterly_results']) == 4
        assert data['ratios']['roce'] == 22.3
        assert data['shareholding']['promoter_pct'] == 50.0
        assert data['cash_flow']['operating'] == 52000.0

    def test_minimal_html_parsing(self):
        """Parse minimal HTML with only quarterly results."""
        data = self.client._parse_company_page(MINIMAL_HTML, 'TEST')

        assert len(data['quarterly_results']) == 1
        assert data['quarterly_results'][0]['revenue'] == 1000.0
        assert data['ratios'] == {}  # No ratios section
        assert data['shareholding']['promoter_pct'] is None


# ─── Extract for analyzer tests ───────────────────────────────────────────────────

class TestExtractForFundamentalAnalyzer:
    """Tests for mapping Screener.in data to FundamentalAnalyzer fields."""

    def setup_method(self):
        self.client = ScreenerInClient()

    def test_full_mapping(self):
        data = {
            'ratios': {'roce': 22.3, 'roe': 18.7, 'debt_to_equity': 0.25},
            'profit_loss': {
                'revenue_growth_yoy': 12.5,
                'profit_growth_yoy': 20.0,
                'operating_margin': 22.0,
            },
            'shareholding': {'promoter_pct': 50.0, 'pledge_pct': 0.0},
            'cash_flow': {'operating': 52000.0},
        }
        result = self.client.extract_for_fundamental_analyzer(data)

        assert result['revenue_growth_yoy'] == 12.5
        assert result['profit_growth_yoy'] == 20.0
        assert result['roce'] == 22.3
        assert result['roe'] == 18.7
        assert result['debt_to_equity'] == 0.25
        assert result['operating_cash_flow'] == 52000.0
        assert result['promoter_holding_pct'] == 50.0
        assert result['promoter_pledged_pct'] == 0.0
        assert result['operating_margin'] == 22.0

    def test_partial_data(self):
        data = {
            'ratios': {'roce': 15.0},
            'profit_loss': {},
            'shareholding': {},
            'cash_flow': {},
        }
        result = self.client.extract_for_fundamental_analyzer(data)
        assert result == {'roce': 15.0}

    def test_none_data(self):
        result = self.client.extract_for_fundamental_analyzer(None)
        assert result == {}

    def test_empty_data(self):
        result = self.client.extract_for_fundamental_analyzer({})
        assert result == {}


# ─── Cache tests ──────────────────────────────────────────────────────────────────

class TestScreenerInClientCache:
    """Tests for caching behavior."""

    def setup_method(self):
        ScreenerInClient.clear_cache()

    def teardown_method(self):
        ScreenerInClient.clear_cache()

    @patch('app.services.screener_in_client.ScreenerInClient._fetch_html')
    def test_cache_hit(self, mock_fetch):
        mock_fetch.return_value = SAMPLE_COMPANY_HTML
        client = ScreenerInClient(cache_ttl=3600)

        # First call — cache miss
        data1 = client.fetch_company_data('TCS')
        assert data1 is not None
        assert mock_fetch.call_count == 1

        # Second call — cache hit
        data2 = client.fetch_company_data('TCS')
        assert data2 is not None
        assert mock_fetch.call_count == 1  # No additional fetch

    @patch('app.services.screener_in_client.ScreenerInClient._fetch_html')
    def test_cache_expiry(self, mock_fetch):
        mock_fetch.return_value = SAMPLE_COMPANY_HTML
        client = ScreenerInClient(cache_ttl=1)  # 1 second TTL

        # First call
        client.fetch_company_data('INFY')
        assert mock_fetch.call_count == 1

        # Wait for cache to expire
        time.sleep(1.1)

        # Should fetch again
        client.fetch_company_data('INFY')
        assert mock_fetch.call_count == 2

    def test_clear_cache(self):
        with _SCREENER_CACHE_LOCK:
            _SCREENER_CACHE['TEST'] = {'timestamp': time.time(), 'data': {}}
        assert ScreenerInClient.cache_stats()['entries'] == 1

        ScreenerInClient.clear_cache()
        assert ScreenerInClient.cache_stats()['entries'] == 0


# ─── Network tests ────────────────────────────────────────────────────────────────

class TestScreenerInClientNetwork:
    """Tests for network behavior (all mocked)."""

    def setup_method(self):
        ScreenerInClient.clear_cache()

    def teardown_method(self):
        ScreenerInClient.clear_cache()

    @patch('app.services.screener_in_client.requests.get')
    def test_canonical_first(self, mock_get):
        """Should try canonical company URL first."""
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.text = SAMPLE_COMPANY_HTML
        mock_get.return_value = mock_resp

        client = ScreenerInClient()
        data = client.fetch_company_data('RELIANCE')

        assert data is not None
        # First call should be the canonical URL
        first_call = mock_get.call_args_list[0]
        assert first_call[0][0] == 'https://www.screener.in/company/RELIANCE/'

    @patch('app.services.screener_in_client.requests.get')
    def test_consolidated_fallback(self, mock_get):
        """Should fall back to consolidated if canonical returns 404."""
        canonical_resp = MagicMock()
        canonical_resp.status_code = 404

        consolidated_resp = MagicMock()
        consolidated_resp.status_code = 200
        consolidated_resp.text = SAMPLE_COMPANY_HTML

        mock_get.side_effect = [canonical_resp, consolidated_resp]

        client = ScreenerInClient()
        data = client.fetch_company_data('RELIANCE')

        assert data is not None
        assert mock_get.call_count == 2

    @patch('app.services.screener_in_client.requests.get')
    def test_all_urls_fail(self, mock_get):
        """Should return None if all URLs fail."""
        mock_resp = MagicMock()
        mock_resp.status_code = 500
        mock_get.return_value = mock_resp

        client = ScreenerInClient()
        data = client.fetch_company_data('INVALID')

        assert data is None


class TestScreenerExtendedParsing:
    """Tests for YoY growth row filtering and profile/document extraction."""

    def setup_method(self):
        self.client = ScreenerInClient()

    def test_quarterly_results_ignores_yoy_growth_row(self):
        from bs4 import BeautifulSoup
        html = """
        <html><body>
        <section id="quarters">
          <table>
            <thead>
              <tr><th></th><th>Dec 2025</th><th>Mar 2026</th><th>Jun 2026</th><th>Sep 2026</th></tr>
            </thead>
            <tbody>
              <tr><td>Sales+</td><td>480</td><td>520</td><td>547</td><td>647</td></tr>
              <tr><td>YoY Sales growth</td><td>10%</td><td>12%</td><td>13%</td><td>23%</td></tr>
              <tr><td>OPM %</td><td>25%</td><td>26%</td><td>26%</td><td>28%</td></tr>
              <tr><td>Net Profit+</td><td>58</td><td>65</td><td>71</td><td>96</td></tr>
              <tr><td>EPS in Rs</td><td>2.80</td><td>3.10</td><td>3.36</td><td>4.52</td></tr>
            </tbody>
          </table>
        </section>
        </body></html>
        """
        soup = BeautifulSoup(html, 'html.parser')
        quarters = self.client._parse_quarterly_results(soup)
        assert len(quarters) == 4
        assert quarters[-1]['quarter'] == 'Sep 2026'
        assert quarters[-1]['revenue'] == 647.0
        assert quarters[-2]['revenue'] == 547.0

    def test_parse_company_profile_and_docs(self):
        from bs4 import BeautifulSoup
        html = """
        <html><body>
        <div class="company-profile">
          <div class="about"><p>Incorporated in 1999, Sai Life Sciences Ltd executes CDMO contracts<sup><a href="#">[1]</a></sup></p></div>
        </div>
        <section id="peers">
          <p class="sub">Sector: <a href="/s/pharma">Pharmaceuticals &amp; Biotechnology</a> Industry: <a href="/i/cdmo">Pharmaceuticals</a></p>
        </section>
        <section id="documents">
          <div class="documents">
            <h3>Announcements</h3>
            <ul class="list-links">
              <li><a href="https://bse.example/all/corp-announcements/">All</a></li>
              <li><a href="https://bse.example/block14.pdf">Commencement Of Production Block
                <div class="ink-600 smaller"><time datetime="2026-12-01T14:59:53+05:30">1 Dec</time> - Block PB#14 commissioned at Bidar.</div>
              </a></li>
            </ul>
          </div>
          <div class="documents concalls">
            <h3>Concalls</h3>
            <ul>
              <li>
                <div>Nov 2026</div>
                <a href="https://bse.example/tr.pdf">Transcript</a>
                <a href="https://bse.example/ppt.pdf">PPT</a>
                <button data-url="/concalls/summary/999/">AI Summary</button>
              </li>
            </ul>
          </div>
        </section>
        </body></html>
        """
        soup = BeautifulSoup(html, 'html.parser')
        parsed = self.client._parse_company_profile_and_docs(soup)
        assert '[1]' not in parsed['about']
        assert 'Sai Life Sciences Ltd' in parsed['about']
        assert parsed['sector'] == 'Pharmaceuticals & Biotechnology'
        assert parsed['industry'] == 'Pharmaceuticals'
        assert len(parsed['announcements']) == 1
        assert parsed['announcements'][0]['date_iso'] == '2026-12-01'
        assert 'Block PB#14' in parsed['announcements'][0]['summary']
        assert len(parsed['concalls']) == 1
        assert parsed['concalls'][0]['quarter'] == 'Nov 2026'
        assert parsed['concalls'][0]['summary_url'] == 'https://www.screener.in/concalls/summary/999/'

    @patch('app.services.screener_in_client.requests.get')
    def test_timeout_handling(self, mock_get):
        """Should handle request timeouts gracefully."""
        import requests as req_lib
        mock_get.side_effect = req_lib.exceptions.Timeout("Connection timed out")

        client = ScreenerInClient()
        data = client.fetch_company_data('SLOW')

        assert data is None


class TestScreenerExtendedParsing:
    """Tests for YoY growth row filtering and profile/document extraction."""

    def setup_method(self):
        self.client = ScreenerInClient()

    def test_quarterly_results_ignores_yoy_growth_row(self):
        from bs4 import BeautifulSoup
        html = """
        <html><body>
        <section id="quarters">
          <table>
            <thead>
              <tr><th></th><th>Dec 2025</th><th>Mar 2026</th><th>Jun 2026</th><th>Sep 2026</th></tr>
            </thead>
            <tbody>
              <tr><td>Sales+</td><td>480</td><td>520</td><td>547</td><td>647</td></tr>
              <tr><td>YoY Sales growth</td><td>10%</td><td>12%</td><td>13%</td><td>23%</td></tr>
              <tr><td>OPM %</td><td>25%</td><td>26%</td><td>26%</td><td>28%</td></tr>
              <tr><td>Net Profit+</td><td>58</td><td>65</td><td>71</td><td>96</td></tr>
              <tr><td>EPS in Rs</td><td>2.80</td><td>3.10</td><td>3.36</td><td>4.52</td></tr>
            </tbody>
          </table>
        </section>
        </body></html>
        """
        soup = BeautifulSoup(html, 'html.parser')
        quarters = self.client._parse_quarterly_results(soup)
        assert len(quarters) == 4
        assert quarters[-1]['quarter'] == 'Sep 2026'
        assert quarters[-1]['revenue'] == 647.0
        assert quarters[-2]['revenue'] == 547.0

    def test_parse_company_profile_and_docs(self):
        from bs4 import BeautifulSoup
        html = """
        <html><body>
        <div class="company-profile">
          <div class="about"><p>Incorporated in 1999, Sai Life Sciences Ltd executes CDMO contracts<sup><a href="#">[1]</a></sup></p></div>
        </div>
        <section id="peers">
          <p class="sub">Sector: <a href="/s/pharma">Pharmaceuticals &amp; Biotechnology</a> Industry: <a href="/i/cdmo">Pharmaceuticals</a></p>
        </section>
        <section id="documents">
          <div class="documents">
            <h3>Announcements</h3>
            <ul class="list-links">
              <li><a href="https://bse.example/all/corp-announcements/">All</a></li>
              <li><a href="https://bse.example/block14.pdf">Commencement Of Production Block
                <div class="ink-600 smaller"><time datetime="2026-12-01T14:59:53+05:30">1 Dec</time> - Block PB#14 commissioned at Bidar.</div>
              </a></li>
            </ul>
          </div>
          <div class="documents concalls">
            <h3>Concalls</h3>
            <ul>
              <li>
                <div>Nov 2026</div>
                <a href="https://bse.example/tr.pdf">Transcript</a>
                <a href="https://bse.example/ppt.pdf">PPT</a>
                <button data-url="/concalls/summary/999/">AI Summary</button>
              </li>
            </ul>
          </div>
        </section>
        </body></html>
        """
        soup = BeautifulSoup(html, 'html.parser')
        parsed = self.client._parse_company_profile_and_docs(soup)
        assert '[1]' not in parsed['about']
        assert 'Sai Life Sciences Ltd' in parsed['about']
        assert parsed['sector'] == 'Pharmaceuticals & Biotechnology'
        assert parsed['industry'] == 'Pharmaceuticals'
        assert len(parsed['announcements']) == 1
        assert parsed['announcements'][0]['date_iso'] == '2026-12-01'
        assert 'Block PB#14' in parsed['announcements'][0]['summary']
        assert len(parsed['concalls']) == 1
        assert parsed['concalls'][0]['quarter'] == 'Nov 2026'
        assert parsed['concalls'][0]['summary_url'] == 'https://www.screener.in/concalls/summary/999/'

    @patch('app.services.screener_in_client.requests.get')
    def test_empty_html_ignored(self, mock_get):
        """Should ignore responses with very short HTML."""
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.text = "<html></html>"  # Too short (< 1000 chars)
        mock_get.return_value = mock_resp

        client = ScreenerInClient()
        data = client.fetch_company_data('EMPTY')

        assert data is None


class TestScreenerExtendedParsing:
    """Tests for YoY growth row filtering and profile/document extraction."""

    def setup_method(self):
        self.client = ScreenerInClient()

    def test_quarterly_results_ignores_yoy_growth_row(self):
        from bs4 import BeautifulSoup
        html = """
        <html><body>
        <section id="quarters">
          <table>
            <thead>
              <tr><th></th><th>Dec 2025</th><th>Mar 2026</th><th>Jun 2026</th><th>Sep 2026</th></tr>
            </thead>
            <tbody>
              <tr><td>Sales+</td><td>480</td><td>520</td><td>547</td><td>647</td></tr>
              <tr><td>YoY Sales growth</td><td>10%</td><td>12%</td><td>13%</td><td>23%</td></tr>
              <tr><td>OPM %</td><td>25%</td><td>26%</td><td>26%</td><td>28%</td></tr>
              <tr><td>Net Profit+</td><td>58</td><td>65</td><td>71</td><td>96</td></tr>
              <tr><td>EPS in Rs</td><td>2.80</td><td>3.10</td><td>3.36</td><td>4.52</td></tr>
            </tbody>
          </table>
        </section>
        </body></html>
        """
        soup = BeautifulSoup(html, 'html.parser')
        quarters = self.client._parse_quarterly_results(soup)
        assert len(quarters) == 4
        assert quarters[-1]['quarter'] == 'Sep 2026'
        assert quarters[-1]['revenue'] == 647.0
        assert quarters[-2]['revenue'] == 547.0

    def test_parse_company_profile_and_docs(self):
        from bs4 import BeautifulSoup
        html = """
        <html><body>
        <div class="company-profile">
          <div class="about"><p>Incorporated in 1999, Sai Life Sciences Ltd executes CDMO contracts<sup><a href="#">[1]</a></sup></p></div>
        </div>
        <section id="peers">
          <p class="sub">Sector: <a href="/s/pharma">Pharmaceuticals &amp; Biotechnology</a> Industry: <a href="/i/cdmo">Pharmaceuticals</a></p>
        </section>
        <section id="documents">
          <div class="documents">
            <h3>Announcements</h3>
            <ul class="list-links">
              <li><a href="https://bse.example/all/corp-announcements/">All</a></li>
              <li><a href="https://bse.example/block14.pdf">Commencement Of Production Block
                <div class="ink-600 smaller"><time datetime="2026-12-01T14:59:53+05:30">1 Dec</time> - Block PB#14 commissioned at Bidar.</div>
              </a></li>
            </ul>
          </div>
          <div class="documents concalls">
            <h3>Concalls</h3>
            <ul>
              <li>
                <div>Nov 2026</div>
                <a href="https://bse.example/tr.pdf">Transcript</a>
                <a href="https://bse.example/ppt.pdf">PPT</a>
                <button data-url="/concalls/summary/999/">AI Summary</button>
              </li>
            </ul>
          </div>
        </section>
        </body></html>
        """
        soup = BeautifulSoup(html, 'html.parser')
        parsed = self.client._parse_company_profile_and_docs(soup)
        assert '[1]' not in parsed['about']
        assert 'Sai Life Sciences Ltd' in parsed['about']
        assert parsed['sector'] == 'Pharmaceuticals & Biotechnology'
        assert parsed['industry'] == 'Pharmaceuticals'
        assert len(parsed['announcements']) == 1
        assert parsed['announcements'][0]['date_iso'] == '2026-12-01'
        assert 'Block PB#14' in parsed['announcements'][0]['summary']
        assert len(parsed['concalls']) == 1
        assert parsed['concalls'][0]['quarter'] == 'Nov 2026'
        assert parsed['concalls'][0]['summary_url'] == 'https://www.screener.in/concalls/summary/999/'
