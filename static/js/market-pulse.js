/* static/js/market-pulse.js — Lightweight static-ring Market Regime Gauge */
class MarketPulse {
  constructor(containerId, options = {}) {
    this.container = document.getElementById(containerId);
    if (!this.container) return;

    this.svg = this.container.querySelector('.market-pulse-svg');
    this.scoreEl = this.container.querySelector('.market-pulse-score');
    this.deltaEl = this.container.querySelector('.market-pulse-delta');
    this.score = options.initialScore || 50;
    this.radius = 30;
    this.circumference = 2 * Math.PI * this.radius;

    this.updateARIAAttributes();

    this.container.setAttribute('tabindex', '0');
    this.container.addEventListener('keydown', (e) => {
      // Only trigger modal when keydown originates on the card container itself
      if (e.target !== this.container) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.container.click();
      }
    });

    window.marketPulse = this;
    this.init();
  }

  updateARIAAttributes() {
    this.container.setAttribute('aria-valuenow', this.score);
    const label = this.container.querySelector('.market-pulse-label')?.textContent || 'Market Regime';
    const scoreText = this.scoreEl ? this.scoreEl.textContent : '--';
    const bandEl = document.getElementById('regime-band');
    const bandText = bandEl ? bandEl.textContent : '';
    this.container.setAttribute('aria-label', `${label}: ${scoreText} out of 100, ${bandText}`);
  }

  init() {
    if (!this.svg) return;
    this.svg.setAttribute('viewBox', '0 0 72 72');
    this.svg.innerHTML = '';

    const track = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    track.setAttribute('cx', '36');
    track.setAttribute('cy', '36');
    track.setAttribute('r', String(this.radius));
    track.setAttribute('fill', 'none');
    track.setAttribute('stroke', 'var(--color-accent-track)');
    track.setAttribute('stroke-width', '6');
    this.svg.appendChild(track);

    this.arcElement = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    this.arcElement.setAttribute('class', 'market-pulse-arc');
    this.arcElement.setAttribute('cx', '36');
    this.arcElement.setAttribute('cy', '36');
    this.arcElement.setAttribute('r', String(this.radius));
    this.arcElement.setAttribute('fill', 'none');
    this.arcElement.setAttribute('stroke', 'var(--color-accent)');
    this.arcElement.setAttribute('stroke-width', '6');
    this.arcElement.setAttribute('stroke-linecap', 'round');
    this.arcElement.setAttribute('stroke-dasharray', this.circumference.toFixed(2));
    this.arcElement.setAttribute('transform', 'rotate(-90 36 36)');
    this.svg.appendChild(this.arcElement);

    this.render();
  }

  updateScore(score, delta) {
    this.score = Math.max(0, Math.min(100, Number(score) || 0));
    if (this.scoreEl) this.scoreEl.textContent = this.score;

    let accentColor = '#F59E0B';
    if (this.score >= 75) accentColor = '#10B981';
    else if (this.score >= 55) accentColor = '#14B8A6';
    else if (this.score >= 40) accentColor = '#F59E0B';
    else if (this.score >= 20) accentColor = '#F97316';
    else accentColor = '#EF4444';

    if (this.container) {
      this.container.style.setProperty('--color-accent', accentColor);
    }

    if (this.deltaEl && delta !== undefined && !Number.isNaN(delta)) {
      const absDelta = Math.abs(delta);
      this.deltaEl.textContent = delta > 0 ? `▲ ${absDelta}` : delta < 0 ? `▼ ${absDelta}` : '• 0';
      this.deltaEl.className = `market-pulse-delta ${delta > 0 ? 'positive' : delta < 0 ? 'negative' : 'flat'}`;
    }

    this.render();
    this.updateARIAAttributes();

    if (this.container) {
      this.container.dispatchEvent(new CustomEvent('market-pulse-update', {
        detail: { score: this.score, delta }
      }));
    }
  }

  render() {
    if (!this.arcElement) return;
    const offset = this.circumference * (1 - this.score / 100);
    this.arcElement.setAttribute('stroke-dashoffset', offset.toFixed(2));
  }

  destroy() {
    // No continuous animation loop to clean up
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const pulseContainer = document.getElementById('market-pulse');
  if (pulseContainer) {
    const initialScore = pulseContainer.getAttribute('data-initial-score') || 65;
    new MarketPulse('market-pulse', {
      initialScore: parseInt(initialScore, 10)
    });
  }
});
