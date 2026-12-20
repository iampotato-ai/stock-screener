"""
Screener.in Client — Direct HTTP client for fetching fundamental data.

Scrapes Screener.in company pages to extract:
  - Top ratios (PE, ROCE, ROE, Dividend Yield, Market Cap, etc.)
  - Quarterly results (revenue, net profit, EPS)
  - Annual P&L (multi-year revenue, expenses, profit trends)
  - Balance Sheet (debt, equity)
  - Cash Flow (operating, investing, financing)
  - Shareholding pattern (promoter %, FII %, DII %, pledge %)

This replaces the fragile inline scraping in legacy_routes._scrape_screener_in()
and fills the data gaps that leave ~7 out of 25 fundamental points unfilled.
"""

import re
import time
import logging
import threading
import requests
from typing import Dict, Any, Optional, List

logger = logging.getLogger(__name__)

# ─── In-memory TTL cache ────────────────────────────────────────────────────────
_SCREENER_CACHE: Dict[str, Any] = {}
_SCREENER_CACHE_LOCK = threading.Lock()
_GLOBAL_RATE_LOCK = threading.Lock()
_GLOBAL_LAST_REQUEST_TIME = 0.0
_DEFAULT_CACHE_TTL = 6 * 3600  # 6 hours


def _normalize_screener_symbol(symbol: str) -> str:
    """Strip NSE:/BSE: prefixes and .NS/.BO suffixes for Screener.in URLs."""
    s = (symbol or "").upper().strip()
    for pfx in ("NSE:", "BSE:", "BO:"):
        if s.startswith(pfx):
            s = s[len(pfx):]
    for sfx in (".NS", ".BO"):
        if s.endswith(sfx):
            s = s[:-len(sfx)]
    return s.strip()


def _clean(text: str) -> str:
    """Collapse whitespace and strip."""
    return re.sub(r"\s+", " ", text or "").strip()


def _parse_number_value(text: str) -> Optional[float]:
    """Parse a numeric string from Screener.in (handles commas, %, Cr.)."""
    if not text:
        return None
    cleaned = text.strip().replace(",", "").replace("%", "").replace("Cr.", "").strip()
    if not cleaned or cleaned == "—" or cleaned == "-":
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


class ScreenerInClient:
    """
    Synchronous HTTP client for Screener.in company pages.
    Fetches and parses fundamental data with caching and rate-limiting.
    """

    BASE_URL = "https://www.screener.in"
    DEFAULT_HEADERS = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/120.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-IN,en;q=0.9",
    }

    def __init__(self, timeout: float = 3.0, cache_ttl: int = _DEFAULT_CACHE_TTL,
                 rate_limit_ms: int = 200):
        """
        Initialize the Screener.in client.

        Args:
            timeout: HTTP request timeout in seconds
            cache_ttl: Cache time-to-live in seconds (default 6 hours)
            rate_limit_ms: Minimum milliseconds between HTTP requests
        """
        self.timeout = timeout
        self.cache_ttl = cache_ttl
        self.rate_limit_delay = rate_limit_ms / 1000.0

    def fetch_company_data(self, symbol: str, prefer_consolidated: bool = False) -> Optional[Dict[str, Any]]:
        """
        Fetch comprehensive fundamental data for a symbol from Screener.in.

        Args:
            symbol: NSE/BSE stock symbol (e.g., 'RELIANCE', 'TCS', 'TIMEX.NS')
            prefer_consolidated: When True, checks `/consolidated/` before standalone.

        Returns:
            Dictionary with structured fundamental data, or None on failure.
            Keys: 'ratios', 'quarterly_results', 'shareholding',
                  'cash_flow', 'profit_loss', 'source', 'about',
                  'sector', 'industry', 'announcements', 'concalls'
        """
        clean_sym = _normalize_screener_symbol(symbol)
        if not clean_sym:
            return None
        cache_key = f"{clean_sym}:cons" if prefer_consolidated else clean_sym
        now = time.time()

        # Check cache
        with _SCREENER_CACHE_LOCK:
            if cache_key in _SCREENER_CACHE:
                cached = _SCREENER_CACHE[cache_key]
                if now - cached['timestamp'] < self.cache_ttl:
                    logger.debug(f"Screener.in cache hit for {cache_key}")
                    return cached['data']

        # Fetch from Screener.in
        html = self._fetch_html(clean_sym, prefer_consolidated=prefer_consolidated)
        if not html:
            return None

        try:
            data = self._parse_company_page(html, clean_sym)

            # Cache the result
            with _SCREENER_CACHE_LOCK:
                _SCREENER_CACHE[cache_key] = {
                    'timestamp': time.time(),
                    'data': data
                }

            logger.info(f"Screener.in data fetched for {cache_key}")
            return data

        except Exception as e:
            logger.error(f"Error parsing Screener.in data for {clean_sym}: {e}")
            return None

    def _paced_get(self, url: str) -> Any:
        """Execute a globally rate-limited GET request to Screener.in with 429 retry."""
        global _GLOBAL_LAST_REQUEST_TIME
        import requests

        for attempt in range(2):
            with _GLOBAL_RATE_LOCK:
                elapsed = time.time() - _GLOBAL_LAST_REQUEST_TIME
                if elapsed < self.rate_limit_delay:
                    time.sleep(self.rate_limit_delay - elapsed)
                _GLOBAL_LAST_REQUEST_TIME = time.time()

            resp = requests.get(url, headers=self.DEFAULT_HEADERS, timeout=self.timeout)
            if resp.status_code == 429 and attempt == 0:
                try:
                    retry_after = float(resp.headers.get("Retry-After", 1.2))
                except (TypeError, ValueError):
                    retry_after = 1.2
                time.sleep(min(2.5, max(0.5, retry_after)))
                continue
            return resp
        return resp

    def _is_usable_html(self, html: str, url: str, symbol: str) -> bool:
        """Reject short error pages and empty consolidated stubs for standalone-only stocks."""
        if not html or len(html) <= 1000:
            return False
        if url.endswith('/consolidated/'):
            if 'id="quarters"' not in html:
                return False
            from bs4 import BeautifulSoup
            stub_soup = BeautifulSoup(html, 'html.parser')
            stub_ratios = self._parse_top_ratios(stub_soup)
            if (
                stub_ratios.get('market_cap') is None
                and stub_ratios.get('current_price') is None
                and stub_ratios.get('pe') is None
            ):
                logger.debug("Skipping empty consolidated stub for %s; trying standalone.", symbol)
                return False
        return True

    def _fetch_html(self, symbol: str, prefer_consolidated: bool = False) -> Optional[str]:
        """Fetch HTML for a symbol, handling consolidated stubs, 429 backoff, and slug aliases."""
        from urllib.parse import quote

        encoded = quote(symbol, safe="-&")
        if prefer_consolidated:
            urls = [
                f"{self.BASE_URL}/company/{encoded}/consolidated/",
                f"{self.BASE_URL}/company/{encoded}/",
            ]
        else:
            urls = [
                f"{self.BASE_URL}/company/{encoded}/",
                f"{self.BASE_URL}/company/{encoded}/consolidated/",
            ]

        saw_404 = False
        for url in urls:
            try:
                resp = self._paced_get(url)
                if resp.status_code == 200 and self._is_usable_html(resp.text, url, symbol):
                    return resp.text
                if resp.status_code == 404:
                    saw_404 = True
                    continue
                logger.debug(f"Screener.in returned {resp.status_code} for {url}")
            except Exception as e:
                logger.debug(f"Screener.in request failed for {url}: {e}")

        # Slug fallback via Screener search API only when direct URLs returned 404
        if saw_404:
            try:
                search_resp = self._paced_get(f"{self.BASE_URL}/api/company/search/?q={quote(symbol)}")
                if search_resp.status_code == 200:
                    hits = search_resp.json() if hasattr(search_resp, 'json') else []
                    if isinstance(hits, list) and hits:
                        hit_url = hits[0].get('url', '')
                        if hit_url:
                            full_hit = hit_url if hit_url.startswith('http') else f"{self.BASE_URL}{hit_url}"
                            resp = self._paced_get(full_hit)
                            if resp.status_code == 200 and self._is_usable_html(resp.text, full_hit, symbol):
                                return resp.text
            except Exception as e:
                logger.debug(f"Screener.in search slug fallback failed for {symbol}: {e}")

        logger.warning(f"All Screener.in URLs failed for {symbol}")
        return None

    def _parse_company_page(self, html: str, symbol: str) -> Dict[str, Any]:
        """Parse a complete Screener.in company page."""
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(html, 'html.parser')

        profile_docs = self._parse_company_profile_and_docs(soup)
        result = {
            'symbol': symbol,
            'source': 'Screener.in',
            'ratios': self._parse_top_ratios(soup),
            'quarterly_results': self._parse_quarterly_results(soup),
            'shareholding': self._parse_shareholding(soup),
            'cash_flow': self._parse_cash_flow(soup),
            'profit_loss': self._parse_profit_loss(soup),
            'about': profile_docs.get('about', ''),
            'sector': profile_docs.get('sector', ''),
            'industry': profile_docs.get('industry', ''),
            'indices': profile_docs.get('indices', []),
            'announcements': profile_docs.get('announcements', []),
            'concalls': profile_docs.get('concalls', []),
            'credit_ratings': profile_docs.get('credit_ratings', []),
        }

        return result

    def _parse_top_ratios(self, soup) -> Dict[str, Optional[float]]:
        """
        Parse the top ratios bar from a Screener.in company page.
        Returns keys: market_cap, pe, pb, roce, roe, dividend_yield,
                      book_value, face_value, debt_to_equity, etc.
        """
        ratios = {}

        # Screener.in uses a <ul id="top-ratios"> or <div class="company-ratios">
        # with list items containing <span class="name"> and <span class="value">
        top_section = soup.find('ul', id='top-ratios')
        if not top_section:
            top_section = soup.find('div', class_='company-ratios')

        if not top_section:
            # Fallback: try finding ratio items by class
            ratio_items = soup.select('.company-info .flex-row li, .company-info .ratio-list li')
        else:
            ratio_items = top_section.find_all('li')

        # Map of known Screener.in ratio label patterns to our keys
        ratio_map = {
            'market cap': 'market_cap',
            'current price': 'current_price',
            'stock p/e': 'pe',
            'p/e': 'pe',
            'book value': 'book_value',
            'face value': 'face_value',
            'roce': 'roce',
            'roe': 'roe',
            'dividend yield': 'dividend_yield',
            'debt to equity': 'debt_to_equity',
            'promoter holding': 'promoter_holding',
            'eps': 'eps',
            'price to book': 'pb',
            'industry pe': 'industry_pe',
            'intrinsic value': 'intrinsic_value',
            'high / low': 'high_low',
        }

        for li in ratio_items:
            spans = li.find_all('span')
            if len(spans) >= 2:
                name = _clean(spans[0].get_text()).lower()
                value_text = _clean(spans[-1].get_text())

                for pattern, key in ratio_map.items():
                    if pattern in name:
                        val = _parse_number_value(value_text)
                        ratios[key] = val
                        break

        # Also try the newer Screener.in layout with <span class="name"> <span class="number">
        for item in soup.select('#top-ratios .flex li, .company-ratios li'):
            name_el = item.find('span', class_='name')
            number_el = item.find('span', class_='number')
            if not name_el or not number_el:
                continue
            name = _clean(name_el.get_text()).lower()
            value_text = _clean(number_el.get_text())
            for pattern, key in ratio_map.items():
                if pattern in name:
                    ratios[key] = _parse_number_value(value_text)
                    break

        return ratios

    def _parse_quarterly_results(self, soup) -> List[Dict[str, Any]]:
        """Parse quarterly results table (section id='quarters')."""
        section = soup.find('section', id='quarters')
        if not section:
            return []

        table = section.find('table')
        if not table:
            return []

        # Parse column headers (quarter names like "Jun 2026", "Mar 2026")
        thead = table.find('thead')
        if not thead:
            return []

        header_row = thead.find('tr')
        if not header_row:
            return []
        cols = [_clean(th.get_text()) for th in header_row.find_all('th')]
        if len(cols) <= 1:
            return []
        quarter_names = cols[1:]

        # Parse data rows
        tbody = table.find('tbody')
        if not tbody:
            return []
        rows = tbody.find_all('tr')

        sales_row = None
        profit_row = None
        eps_row = None
        opm_row = None

        for row in rows:
            tds = row.find_all('td')
            if not tds:
                continue
            label = re.sub(r'[^a-z0-9]', '', _clean(tds[0].get_text()).lower())
            values = [_clean(td.get_text()).replace(',', '').replace('%', '') for td in tds[1:]]

            if ('sales' in label or 'revenue' in label) and 'growth' not in label and sales_row is None:
                sales_row = values
            elif 'netprofit' in label and 'growth' not in label and profit_row is None:
                profit_row = values
            elif ('eps' in label or 'earningspershare' in label) and 'growth' not in label and eps_row is None:
                eps_row = values
            elif ('opm' in label or 'operatingprofitmargin' in label or 'financingmargin' in label) and 'growth' not in label and opm_row is None:
                opm_row = values

        if not sales_row and not profit_row:
            return []

        # Build quarterly results list
        results = []
        month_map = {
            'mar': (3, 31), 'jun': (6, 30), 'sep': (9, 30), 'dec': (12, 31)
        }

        for i, raw_q_name in enumerate(quarter_names):
            try:
                q_name = re.sub(r'\s*\([^)]*\)', '', raw_q_name).replace('*', '').strip()
                parts = q_name.split()
                if len(parts) < 2:
                    continue
                m_str, y_str = parts[0], parts[1]
                year = int(y_str)
                m_info = month_map.get(m_str.lower()[:3])
                if not m_info:
                    continue
                month, day = m_info
                date_key = f"{year:04d}-{month:02d}-{day:02d}"
                q_name = f"{m_str[:3].title()} {year}"
            except Exception:
                continue

            q = {
                'quarter': q_name,
                'date_key': date_key,
                'result_date': date_key,
                'revenue': None,
                'net_profit': None,
                'eps': None,
                'opm': None,
                'source': 'Screener.in',
            }

            if sales_row and i < len(sales_row):
                q['revenue'] = _parse_number_value(sales_row[i])
            if profit_row and i < len(profit_row):
                q['net_profit'] = _parse_number_value(profit_row[i])
            if eps_row and i < len(eps_row):
                q['eps'] = _parse_number_value(eps_row[i])
            if opm_row and i < len(opm_row):
                q['opm'] = _parse_number_value(opm_row[i])

            if q['revenue'] is not None or q['net_profit'] is not None:
                results.append(q)

        results.sort(key=lambda x: x['date_key'])
        return results[-8:]  # Last 8 quarters

    def _parse_company_profile_and_docs(self, soup) -> Dict[str, Any]:
        """Parse company bio, sector/index membership, announcements, concalls, and ratings."""
        out: Dict[str, Any] = {
            'about': '',
            'sector': '',
            'industry': '',
            'indices': [],
            'announcements': [],
            'concalls': [],
            'credit_ratings': [],
        }

        prof = soup.select_one('.company-profile')
        if prof:
            about_el = prof.select_one('.about')
            if about_el:
                # Clone text without citation superscripts like [1]
                about_parts = []
                for p in about_el.find_all('p') or [about_el]:
                    for sup in p.find_all('sup'):
                        sup.decompose()
                    txt = _clean(p.get_text(' '))
                    if txt and 'run queries' not in txt.lower():
                        about_parts.append(txt)
                out['about'] = ' '.join(about_parts).strip()

            # Check Business Profile key points if About is short
            key_pts = prof.select_one('.commentary')
            if key_pts and len(out['about']) < 180:
                for p in key_pts.find_all('p'):
                    for sup in p.find_all('sup'):
                        sup.decompose()
                    txt = _clean(p.get_text(' '))
                    if txt and txt not in out['about']:
                        out['about'] = f"{out['about']} {txt}".strip() if out['about'] else txt
                        break

        peers = soup.find('section', id='peers')
        if peers:
            # Breadcrumb sector/industry links appear before index dropdown
            for p_sub in peers.select('p.sub'):
                links = [_clean(a.get_text()) for a in p_sub.find_all('a') if _clean(a.get_text())]
                if links and not out['sector']:
                    out['sector'] = links[0]
                    if len(links) > 1:
                        out['industry'] = links[-1]
                    break
            idx_links = peers.select('.dropdown-content a')
            out['indices'] = [_clean(a.get_text()) for a in idx_links if _clean(a.get_text())][:10]

        docs = soup.find('section', id='documents')
        if not docs:
            return out

        def _abs_url(href: str) -> str:
            if not href:
                return ''
            return href if href.startswith('http') else f"{self.BASE_URL}{href}"

        for block in docs.select('.documents, .concalls'):
            heading_el = block.find(['h3', 'h4'])
            heading = _clean(heading_el.get_text()).lower() if heading_el else ''

            if 'announcement' in heading:
                for li in block.select('ul.list-links li, li')[:12]:
                    a = li.find('a')
                    if not a:
                        continue
                    href = _abs_url(a.get('href', ''))
                    if 'corp-announcements' in href or _clean(a.get_text()).lower() == 'all':
                        continue
                    sub_el = a.select_one('.ink-600, .smaller')
                    date_iso = ''
                    date_label = ''
                    summary = ''
                    if sub_el:
                        time_el = sub_el.find('time')
                        if time_el:
                            date_iso = (time_el.get('datetime') or '')[:10]
                            date_label = _clean(time_el.get_text())
                        sub_txt = _clean(sub_el.get_text(' '))
                        if date_label and sub_txt.startswith(date_label):
                            summary = sub_txt[len(date_label):].lstrip(' -–—').strip()
                        else:
                            summary = sub_txt
                        sub_el.extract()
                    title = _clean(a.get_text(' '))
                    if title or summary:
                        out['announcements'].append({
                            'title': title,
                            'summary': summary,
                            'date_iso': date_iso,
                            'date_label': date_label,
                            'url': href,
                        })

            elif 'concall' in heading:
                for li in block.select('li')[:8]:
                    divs = li.find_all('div', recursive=False)
                    quarter_label = _clean(divs[0].get_text()) if divs else ''
                    if not quarter_label:
                        continue
                    entry: Dict[str, Any] = {'quarter': quarter_label}
                    for a in li.find_all('a'):
                        label = _clean(a.get_text()).lower()
                        href = _abs_url(a.get('href', ''))
                        if 'transcript' in label:
                            entry['transcript_url'] = href
                        elif 'ppt' in label:
                            entry['ppt_url'] = href
                        elif 'rec' in label:
                            entry['rec_url'] = href
                    btn = li.find('button')
                    if btn and btn.get('data-url'):
                        entry['summary_url'] = _abs_url(btn.get('data-url'))
                    out['concalls'].append(entry)

            elif 'credit rating' in heading:
                for li in block.select('li')[:5]:
                    a = li.find('a')
                    if not a:
                        continue
                    sub_el = a.select_one('.ink-600, .smaller')
                    sub_txt = _clean(sub_el.get_text(' ')) if sub_el else ''
                    if sub_el:
                        sub_el.extract()
                    out['credit_ratings'].append({
                        'title': _clean(a.get_text(' ')),
                        'meta': sub_txt,
                        'url': _abs_url(a.get('href', '')),
                    })

        return out

    def _parse_shareholding(self, soup) -> Dict[str, Optional[float]]:
        """
        Parse shareholding pattern from section id='shareholding'.
        Returns: promoter_pct, fii_pct, dii_pct, public_pct, pledge_pct
        """
        shareholding = {
            'promoter_pct': None,
            'fii_pct': None,
            'dii_pct': None,
            'public_pct': None,
            'pledge_pct': None,
            'promoter_change_pct': None,
            'fii_change_pct': None,
            'dii_change_pct': None,
        }

        section = soup.find('section', id='shareholding')
        if not section:
            return shareholding

        table = section.find('table')
        if not table:
            return shareholding

        tbody = table.find('tbody')
        if not tbody:
            return shareholding

        rows = tbody.find_all('tr')
        for row in rows:
            tds = row.find_all('td')
            if not tds:
                continue
            label = _clean(tds[0].get_text()).lower()
            values = [_clean(td.get_text()).replace(',', '').replace('%', '') for td in tds[1:]]
            parsed_series = [p for v in values for p in [_parse_number_value(v)] if p is not None]
            latest_val = parsed_series[-1] if parsed_series else None
            prev_val = parsed_series[-2] if len(parsed_series) >= 2 else None

            if 'promoter' in label and 'pledge' not in label:
                shareholding['promoter_pct'] = latest_val
                if latest_val is not None and prev_val is not None:
                    shareholding['promoter_change_pct'] = round(latest_val - prev_val, 2)
            elif 'fii' in label or 'foreign' in label:
                shareholding['fii_pct'] = latest_val
                if latest_val is not None and prev_val is not None:
                    shareholding['fii_change_pct'] = round(latest_val - prev_val, 2)
            elif 'dii' in label or 'domestic' in label:
                shareholding['dii_pct'] = latest_val
                if latest_val is not None and prev_val is not None:
                    if prev_val > 0:
                        shareholding['dii_change_pct'] = round(((latest_val - prev_val) / prev_val) * 100.0, 2)
                    else:
                        shareholding['dii_change_pct'] = round(latest_val - prev_val, 2)
            elif 'public' in label or 'others' in label:
                shareholding['public_pct'] = latest_val

        # Look for pledge info — may be in a separate annotation or row
        pledge_note = section.find(string=re.compile(r'pledge', re.IGNORECASE))
        if pledge_note:
            parent = pledge_note.parent if pledge_note.parent else None
            if parent:
                text = parent.get_text()
                match = re.search(r'(\d+(?:\.\d+)?)\s*%', text)
                if match:
                    shareholding['pledge_pct'] = float(match.group(1))

        # Also check for an explicit pledge row in the table
        for row in rows:
            tds = row.find_all('td')
            if not tds:
                continue
            label = _clean(tds[0].get_text()).lower()
            if 'pledge' in label:
                values = [_clean(td.get_text()).replace(',', '').replace('%', '') for td in tds[1:]]
                for v in reversed(values):
                    parsed = _parse_number_value(v)
                    if parsed is not None:
                        shareholding['pledge_pct'] = parsed
                        break

        # Default pledge to 0 if we have promoter data but no pledge info
        if shareholding['promoter_pct'] is not None and shareholding['pledge_pct'] is None:
            shareholding['pledge_pct'] = 0.0

        return shareholding

    def _parse_cash_flow(self, soup) -> Dict[str, Optional[float]]:
        """
        Parse cash flow statement from section id='cash-flow'.
        Returns: operating, investing, financing (latest year)
        """
        cash_flow = {
            'operating': None,
            'investing': None,
            'financing': None,
        }

        section = soup.find('section', id='cash-flow')
        if not section:
            return cash_flow

        table = section.find('table')
        if not table:
            return cash_flow

        tbody = table.find('tbody')
        if not tbody:
            return cash_flow

        rows = tbody.find_all('tr')
        for row in rows:
            tds = row.find_all('td')
            if not tds:
                continue
            label = re.sub(r'[^a-z0-9]', '', _clean(tds[0].get_text()).lower())
            # Get latest year value (last column)
            values = [_clean(td.get_text()).replace(',', '') for td in tds[1:]]
            latest_val = None
            for v in reversed(values):
                parsed = _parse_number_value(v)
                if parsed is not None:
                    latest_val = parsed
                    break

            if 'cashfromoperating' in label or 'operatingactivity' in label or label == 'cashfromoperatingactivity':
                cash_flow['operating'] = latest_val
            elif 'cashfrominvesting' in label or 'investingactivity' in label:
                cash_flow['investing'] = latest_val
            elif 'cashfromfinancing' in label or 'financingactivity' in label:
                cash_flow['financing'] = latest_val

        return cash_flow

    def _parse_profit_loss(self, soup) -> Dict[str, Optional[float]]:
        """
        Parse profit & loss statement from section id='profit-loss'.
        Computes YoY revenue and profit growth from the latest two years.
        """
        pl = {
            'revenue_latest': None,
            'revenue_prev': None,
            'revenue_growth_yoy': None,
            'net_profit_latest': None,
            'net_profit_prev': None,
            'profit_growth_yoy': None,
            'operating_margin': None,
        }

        section = soup.find('section', id='profit-loss')
        if not section:
            return pl

        table = section.find('table')
        if not table:
            return pl

        tbody = table.find('tbody')
        if not tbody:
            return pl

        rows = tbody.find_all('tr')
        for row in rows:
            tds = row.find_all('td')
            if not tds:
                continue
            label = re.sub(r'[^a-z0-9]', '', _clean(tds[0].get_text()).lower())
            values = [_parse_number_value(_clean(td.get_text())) for td in tds[1:]]

            # Filter out None values from the end
            clean_values = [v for v in values if v is not None]

            if ('sales' in label or 'revenue' in label) and 'growth' not in label:
                if len(clean_values) >= 2:
                    pl['revenue_latest'] = clean_values[-1]
                    pl['revenue_prev'] = clean_values[-2]
                elif len(clean_values) == 1:
                    pl['revenue_latest'] = clean_values[0]
            elif 'netprofit' in label:
                if len(clean_values) >= 2:
                    pl['net_profit_latest'] = clean_values[-1]
                    pl['net_profit_prev'] = clean_values[-2]
                elif len(clean_values) == 1:
                    pl['net_profit_latest'] = clean_values[0]
            elif 'opm' in label or 'operatingprofitmargin' in label:
                if clean_values:
                    pl['operating_margin'] = clean_values[-1]

        # Compute YoY growth
        if pl['revenue_latest'] is not None and pl['revenue_prev'] is not None and pl['revenue_prev'] != 0:
            pl['revenue_growth_yoy'] = (
                (pl['revenue_latest'] - pl['revenue_prev']) / abs(pl['revenue_prev'])
            ) * 100.0

        if pl['net_profit_latest'] is not None and pl['net_profit_prev'] is not None and pl['net_profit_prev'] != 0:
            pl['profit_growth_yoy'] = (
                (pl['net_profit_latest'] - pl['net_profit_prev']) / abs(pl['net_profit_prev'])
            ) * 100.0

        return pl

    def extract_for_fundamental_analyzer(self, data: Dict[str, Any]) -> Dict[str, Any]:
        """
        Map parsed Screener.in data to the fields expected by FundamentalAnalyzer.

        This is the bridge between raw Screener.in data and the scoring system.
        Fields: revenue_growth_yoy, profit_growth_yoy, roce, roe,
                debt_to_equity, operating_cash_flow, promoter_holding_pct,
                promoter_pledged_pct
        """
        if not data:
            return {}

        result = {}
        ratios = data.get('ratios', {})
        pl = data.get('profit_loss', {})
        shareholding = data.get('shareholding', {})
        cash_flow = data.get('cash_flow', {})

        # Revenue growth YoY (percentage)
        if pl.get('revenue_growth_yoy') is not None:
            result['revenue_growth_yoy'] = pl['revenue_growth_yoy']

        # Profit growth YoY (percentage)
        if pl.get('profit_growth_yoy') is not None:
            result['profit_growth_yoy'] = pl['profit_growth_yoy']

        # ROCE from top ratios
        if ratios.get('roce') is not None:
            result['roce'] = ratios['roce']

        # ROE from top ratios
        if ratios.get('roe') is not None:
            result['roe'] = ratios['roe']

        # Debt to Equity from top ratios
        if ratios.get('debt_to_equity') is not None:
            result['debt_to_equity'] = ratios['debt_to_equity']

        # Operating Cash Flow (from cash flow statement, in Cr.)
        if cash_flow.get('operating') is not None:
            result['operating_cash_flow'] = cash_flow['operating']

        # Promoter Holding %
        if shareholding.get('promoter_pct') is not None:
            result['promoter_holding_pct'] = shareholding['promoter_pct']

        # Promoter Pledge %
        if shareholding.get('pledge_pct') is not None:
            result['promoter_pledged_pct'] = shareholding['pledge_pct']

        # Institutional (FII / DII-MF / Promoter QoQ trends)
        if shareholding.get('fii_pct') is not None:
            result['fii_holding_pct'] = shareholding['fii_pct']
        if shareholding.get('dii_change_pct') is not None:
            result['mf_holding_change_pct'] = shareholding['dii_change_pct']
        elif shareholding.get('fii_change_pct') is not None and shareholding.get('fii_change_pct', 0) > 0:
            result['mf_holding_change_pct'] = shareholding['fii_change_pct']
        if shareholding.get('promoter_change_pct') is not None:
            result['promoter_holding_change_pct'] = shareholding['promoter_change_pct']
        if shareholding.get('fii_change_pct') is not None and shareholding.get('fii_change_pct', 0) > 0:
            # Estimate positive FII flow tier when Screener shows quarterly accumulation
            result.setdefault('fii_net_buy_cr', round(shareholding['fii_change_pct'] * 40.0, 2))

        # Operating margin
        if pl.get('operating_margin') is not None:
            result['operating_margin'] = pl['operating_margin']
        elif ratios.get('operating_margin') is not None:
            result['operating_margin'] = ratios['operating_margin']

        return result

    @staticmethod
    def clear_cache():
        """Clear the in-memory cache (useful for testing and forced refresh)."""
        with _SCREENER_CACHE_LOCK:
            _SCREENER_CACHE.clear()
        logger.info("Screener.in cache cleared")

    @staticmethod
    def cache_stats() -> Dict[str, int]:
        """Return cache statistics."""
        with _SCREENER_CACHE_LOCK:
            return {
                'entries': len(_SCREENER_CACHE),
                'symbols': list(_SCREENER_CACHE.keys()),
            }
