(() => {
  const start = Date.now();
  let visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  let activeMs = 0;
  let clicks = 0;
  const seen = new Set();
  const sections = [];

  function labelFor(el) {
    const h = el.querySelector('h1,h2,h3,summary');
    const txt = (h ? h.textContent : el.getAttribute('aria-label') || el.id || '').trim().replace(/\s+/g, ' ');
    return txt.slice(0, 60);
  }

  function recordSection(label) {
    if (!label || seen.has(label) || sections.length >= 25) return;
    seen.add(label);
    sections.push({ t: Math.round((Date.now() - start) / 100) / 10, s: label });
  }

  function flush() {
    const now = Date.now();
    const totalActive = activeMs + (visibleSince ? now - visibleSince : 0);
    const payload = JSON.stringify({ activeMs: Math.round(totalActive), clicks, sections });
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/_vt', new Blob([payload], { type: 'application/json' }));
    } else {
      fetch('/_vt', { method: 'POST', body: payload, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(() => {});
    }
  }

  document.addEventListener('click', () => { clicks += 1; }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (visibleSince) { activeMs += Date.now() - visibleSince; visibleSince = null; }
      flush();
    } else {
      visibleSince = Date.now();
    }
  });
  window.addEventListener('pagehide', flush);

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) recordSection(labelFor(e.target));
      }
    }, { threshold: 0.25 });
    document.querySelectorAll('section, details, article, .panel').forEach((el) => io.observe(el));
  }

  setTimeout(flush, 8000);
})();
