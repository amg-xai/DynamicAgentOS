// Typography motion: split display headlines into characters for a staggered entrance, add an
// outlined echo behind the hero headline, ghost words behind sections, and a gentle weight and
// drift shift on scroll. Each heading keeps its full text for assistive tech (aria-label); the
// split spans and the echo are hidden from it. Reduced motion: no splitting, no scroll effects.
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const heads = [...document.querySelectorAll('.hero h1, .question h2, .lab h2, .method h2, .live-intro h2, .closing h2')];
  const ghosts = { 'question-title': 'SIGNAL', 'lab-title': 'TRACE', 'method-title': 'METHOD', 'live-title': 'LIVE' };
  heads.forEach(h => { if (ghosts[h.id]) h.dataset.ghost = ghosts[h.id]; });
  const closing = document.querySelector('.closing h2');
  if (closing) closing.dataset.ghost = 'NEXT';

  const hero = document.getElementById('hero-title');
  if (hero && !hero.querySelector('.type-echo')) {
    hero.setAttribute('aria-label', hero.textContent.replace(/\s+/g, ' ').trim());
    const echo = document.createElement('span');
    echo.className = 'type-echo';
    echo.setAttribute('aria-hidden', 'true');
    echo.innerHTML = hero.innerHTML;
    hero.append(echo);
  }
  if (reduce) return;

  const split = h => {
    if (!h.hasAttribute('aria-label')) h.setAttribute('aria-label', h.textContent.replace(/\s+/g, ' ').trim());
    let i = 0;
    const walk = node => {
      [...node.childNodes].forEach(child => {
        if (child.nodeType === Node.TEXT_NODE) {
          const frag = document.createDocumentFragment();
          child.textContent.split(/(\s+)/).forEach(part => {
            if (!part) return;
            if (/^\s+$/.test(part)) { frag.append(document.createTextNode(' ')); return; }
            const word = document.createElement('span');
            word.className = 'type-word';
            word.setAttribute('aria-hidden', 'true');
            for (const ch of part) {
              const c = document.createElement('span');
              c.className = 'type-char';
              c.style.setProperty('--i', i++);
              c.textContent = ch;
              word.append(c);
            }
            frag.append(word);
          });
          child.replaceWith(frag);
        } else if (child.nodeType === Node.ELEMENT_NODE && !child.classList.contains('type-echo')) walk(child);
      });
    };
    walk(h);
    h.classList.add('type-split');
  };
  heads.forEach(split);
  const io = new IntersectionObserver((entries, obs) => entries.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('type-in'); obs.unobserve(e.target); }
  }), { threshold: 0.2 });
  heads.forEach(h => io.observe(h));

  // Scroll: the headline nearest the reading line gets heavier; ghost words drift sideways.
  let raf = 0;
  const onScroll = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      heads.forEach(h => {
        const r = h.getBoundingClientRect();
        const mid = (r.top + r.height / 2) / innerHeight;
        if (mid < -0.5 || mid > 1.5) return;
        const focus = 1 - Math.min(1, Math.abs(mid - 0.45) * 1.6);
        h.style.setProperty('--wght', String(Math.round(580 + focus * 260)));
        h.style.setProperty('--drift', String(Math.round((mid - 0.5) * 120)));
      });
    });
  };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
