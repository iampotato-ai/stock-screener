/**
 * India Fear & Greed Index Component
 */
(function() {
  'use strict';

  function getBadgeClass(score) {
    if (score <= 24) return 'fg-label-extreme-fear';
    if (score <= 44) return 'fg-label-fear';
    if (score <= 55) return 'fg-label-neutral';
    if (score <= 75) return 'fg-label-greed';
    return 'fg-label-extreme-greed';
  }

  function getScoreColor(score) {
    if (score <= 24) return '#ef4444';
    if (score <= 44) return '#f97316';
    if (score <= 55) return '#eab308';
    if (score <= 75) return '#84cc16';
    return '#10b981';
  }

  function formatSubScore(val) {
    if (val === undefined || val === null || Number.isNaN(Number(val))) return '--';
    return Math.round(Number(val));
  }

  function updateTileUI(data) {
    const score = (data && typeof data.score === 'number') ? data.score : 50;
    const label = (data && data.label) ? data.label : 'Neutral';

    const numEl = document.getElementById('fg-score-num');
    const badgeEl = document.getElementById('fg-label-badge');
    const progressFill = document.getElementById('fg-progress-fill');
    const subText = document.getElementById('fg-sub-text');

    if (numEl) {
      numEl.textContent = score;
      numEl.style.color = getScoreColor(score);
    }

    if (badgeEl) {
      badgeEl.textContent = label;
      badgeEl.className = 'fg-badge ' + getBadgeClass(score);
    }

    if (progressFill) {
      progressFill.style.width = score + '%';
      progressFill.style.backgroundColor = getScoreColor(score);
    }

    if (subText) {
      subText.textContent = `${label} sentiment`;
    }

    const subs = (data && (data.subIndicators || data.sub_indicators)) || {};
    const momentumVal = document.getElementById('fg-detail-momentum');
    const strengthVal = document.getElementById('fg-detail-strength');
    const breadthVal = document.getElementById('fg-detail-breadth');
    const vixVal = document.getElementById('fg-detail-vix');
    const adVal = document.getElementById('fg-detail-ad');
    const inlineVix = document.getElementById('fg-inline-vix');
    const inlineMomentum = document.getElementById('fg-inline-momentum');

    if (momentumVal) momentumVal.textContent = (subs.momentum !== undefined ? subs.momentum : '--');
    if (strengthVal) strengthVal.textContent = (subs.strength !== undefined ? subs.strength : '--');
    if (breadthVal) breadthVal.textContent = (subs.breadth !== undefined ? subs.breadth : '--');
    if (vixVal) vixVal.textContent = (subs.volatility !== undefined ? subs.volatility : '--');
    if (adVal) adVal.textContent = (subs.adMomentum !== undefined ? subs.adMomentum : (subs.ad_momentum !== undefined ? subs.ad_momentum : '--'));
    if (inlineVix) inlineVix.textContent = formatSubScore(subs.volatility);
    if (inlineMomentum) inlineMomentum.textContent = formatSubScore(subs.momentum);
  }

  function bindAccessibleToggle() {
    const card = document.getElementById('fg-tile-card');
    if (!card || card.dataset.fgBound === '1') return;
    card.dataset.fgBound = '1';

    const setOpen = (isOpen) => {
      card.classList.toggle('is-open', isOpen);
      card.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    };

    card.addEventListener('click', (e) => {
      e.stopPropagation();
      setOpen(!card.classList.contains('is-open'));
    });

    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setOpen(!card.classList.contains('is-open'));
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    });

    document.addEventListener('click', (e) => {
      if (!card.contains(e.target)) {
        setOpen(false);
      }
    });
  }

  async function fetchFearGreedIndex() {
    try {
      const resp = await fetch('/api/v1/fear-greed-index');
      if (!resp.ok) {
        console.warn('Fear & Greed Index API status:', resp.status);
        return;
      }
      const result = await resp.json();
      if (result.success && result.data) {
        updateTileUI(result.data);
      }
    } catch (err) {
      console.warn('Failed to fetch Fear & Greed Index:', err);
    }
  }

  document.addEventListener('DOMContentLoaded', function() {
    bindAccessibleToggle();
    fetchFearGreedIndex();
    setInterval(fetchFearGreedIndex, 5 * 60 * 1000);
  });

  window.refreshFearGreedTile = fetchFearGreedIndex;
})();
