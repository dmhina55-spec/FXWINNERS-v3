/* ==========================================================================
   FXWINNERS v3 — Motion, Reveal & Controlled Scroll Lightning Engine
   - Eliminates ALL unwanted idle glitches, trembling, pinching & jitter
   - Smooth scroll-triggered reveals that settle stably (NO feedback loops!)
   - Controlled, subtle electric-blue lightning flashes & SVG bolts during
     real upward/downward scrolling (~120ms-200ms fade, quiet when idle)
   - Strictly respects prefers-reduced-motion
   - Strictly never touches live candle chart canvases
   ========================================================================== */

(function () {
  const mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const prefersReduced = () => mqReduce.matches;

  /* ---------- 1. Controlled Scroll Lightning Layer ---------- */
  let lightningLayer = null;
  let lastBoltAt = 0;
  let boltToggle = 0;

  function ensureLightningLayer() {
    if (lightningLayer || prefersReduced()) return lightningLayer;
    const wrap = document.createElement('div');
    wrap.className = 'fx-lightning-layer';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML = `
      <div class="fx-lightning-flash"></div>
      <svg class="fx-lightning-bolt left" viewBox="0 0 80 320" preserveAspectRatio="none">
        <path d="M44 0 L18 118 L48 118 L12 248 L60 156 L30 156 L58 0" />
      </svg>
      <svg class="fx-lightning-bolt right" viewBox="0 0 80 320" preserveAspectRatio="none">
        <path d="M34 0 L62 112 L30 112 L68 250 L20 154 L48 154 L22 0" />
      </svg>
    `;
    document.body.appendChild(wrap);
    lightningLayer = wrap;
    return wrap;
  }

  function triggerScrollLightning(dir) {
    if (prefersReduced()) return;
    const now = performance.now();
    // Rate-limit cleanly so flashes feel intentional, never flickering
    if (now - lastBoltAt < 420) return;
    lastBoltAt = now;

    const layer = ensureLightningLayer();
    if (!layer) return;
    const flash = layer.querySelector('.fx-lightning-flash');
    const leftBolt = layer.querySelector('.fx-lightning-bolt.left');
    const rightBolt = layer.querySelector('.fx-lightning-bolt.right');

    // Subtle edge flash (120ms peak fade) and clean up class after completion
    clearTimeout(flash._t);
    flash.classList.remove('active', 'up', 'down');
    void flash.offsetWidth;
    flash.classList.add('active', dir < 0 ? 'up' : 'down');
    flash._t = setTimeout(() => flash.classList.remove('active', 'up', 'down'), 240);

    // Alternating left/right electric bolt positioned vertically near viewport band
    boltToggle = 1 - boltToggle;
    const bolt = boltToggle === 0 ? leftBolt : rightBolt;
    const topPct = dir < 0 ? 12 + Math.random() * 24 : 28 + Math.random() * 26;
    bolt.style.top = topPct.toFixed(1) + '%';
    clearTimeout(bolt._t);
    bolt.classList.remove('strike');
    void bolt.offsetWidth;
    bolt.classList.add('strike');
    bolt._t = setTimeout(() => bolt.classList.remove('strike'), 260);
  }

  /* ---------- 2. Scroll Progress Laser & Direction Tracking ---------- */
  const header = document.querySelector('.site-header');
  let lastY = window.scrollY || 0;
  let scrollAccum = 0;

  function updateScroll(fromUserScroll) {
    const y = window.scrollY || 0;
    const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const p = Math.min(1, Math.max(0, y / max));
    const delta = y - lastY;
    const dir = delta >= 0 ? 1 : -1;

    document.documentElement.style.setProperty('--scroll-p', p.toFixed(4));
    document.documentElement.style.setProperty('--scroll-dir', String(dir));
    if (header) header.classList.toggle('scrolled', y > 18);

    // Fire controlled scroll lightning only on meaningful real scrolling
    if (fromUserScroll && !prefersReduced() && document.getElementById('home')?.classList.contains('on')) {
      scrollAccum += Math.abs(delta);
      if (scrollAccum >= 180) {
        scrollAccum = 0;
        triggerScrollLightning(dir);
      }
    }

    lastY = y;
  }

  let ticking = false;
  window.addEventListener('scroll', () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(() => {
        updateScroll(true);
        ticking = false;
      });
    }
  }, { passive: true });

  /* ---------- 3. Stable Scroll-Triggered Reveals (NO Oscillation Glitch!) ---------- */
  function initReveals() {
    const items = document.querySelectorAll('[data-reveal]');
    if (prefersReduced() || !('IntersectionObserver' in window)) {
      items.forEach((el) => el.classList.add('in-view'));
      return;
    }

    // FIX: Reveal once when scrolled into view and LEAVE settled.
    // Previously, removing .in-view + applying scale(0.95)/translateY(46px)
    // shifted the element's bounding box across the observer threshold,
    // causing pinching, shaking, and flickering loops at viewport edges.
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('in-view');
            entry.target.classList.remove('is-above');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -24px 0px' }
    );

    items.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.top < window.innerHeight * 0.96 && r.bottom > 0) {
        el.classList.add('in-view');
      } else {
        observer.observe(el);
      }
    });

    window.__fxwRefreshReveals = () => {
      document.querySelectorAll('[data-reveal]').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.top < window.innerHeight * 0.98 && r.bottom > 0) {
          el.classList.add('in-view');
          el.classList.remove('is-above');
        }
      });
    };
  }

  /* ---------- 4. Subtle Academy Golden Dust Motes (Pauses When Off-Tab!) ---------- */
  let disciplineRaf = null;
  function initDisciplineParticles() {
    const cv = document.getElementById('discipline-particles');
    if (!cv || prefersReduced()) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    let W = 0, H = 0;
    const resize = () => {
      const r = cv.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = r.width; H = r.height;
      cv.width = W * dpr; cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    window.addEventListener('resize', resize);

    const makeMote = (w, h) => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.28,
      vy: -(0.18 + Math.random() * 0.42),
      r: 0.9 + Math.random() * 1.8,
      alpha: 0.2 + Math.random() * 0.5,
      life: Math.random() * 200,
      maxLife: 180 + Math.random() * 140,
    });
    let particles = [];

    function start() {
      if (disciplineRaf || prefersReduced()) return;
      resize();
      if (!particles.length) {
        particles = Array.from({ length: 28 }, () => makeMote(W || 320, H || 480));
      }
      const step = () => {
        const academyOn = document.getElementById('academy')?.classList.contains('on');
        if (!academyOn || document.hidden || prefersReduced()) {
          disciplineRaf = null;
          return;
        }
        if (W > 0 && H > 0) {
          ctx.clearRect(0, 0, W, H);
          for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            p.x += p.vx + Math.sin(p.life * 0.03) * 0.16;
            p.y += p.vy;
            p.life++;
            const fade = Math.sin((p.life / p.maxLife) * Math.PI);
            if (p.life >= p.maxLife || p.y < -8) {
              particles[i] = makeMote(W, H);
              particles[i].y = H + 6;
              continue;
            }
            ctx.save();
            ctx.globalAlpha = Math.max(0, p.alpha * fade);
            ctx.fillStyle = '#ffe08a';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
        disciplineRaf = requestAnimationFrame(step);
      };
      disciplineRaf = requestAnimationFrame(step);
    }

    function stop() {
      if (disciplineRaf) {
        cancelAnimationFrame(disciplineRaf);
        disciplineRaf = null;
      }
    }

    window.__fxwDisciplineParticles = { start, stop, resize };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else if (document.getElementById('academy')?.classList.contains('on')) start();
    });
    if (document.getElementById('academy')?.classList.contains('on')) start();
  }

  /* ---------- Init ---------- */
  document.addEventListener('DOMContentLoaded', () => {
    initReveals();
    initDisciplineParticles();
    updateScroll(false);
  });
})();
