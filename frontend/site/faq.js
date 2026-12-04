// FAQ record crate: topic tabs filter the shelf and the track list; a sleeve shows its
// answer (copied from the matching track-list item) under the title. The shelf leans
// gently toward the pointer while decorative motion is on.
(() => {
  const crate = document.getElementById('crate');
  if (!crate) return;
  const shelf = document.getElementById('crate-shelf');
  const stage = document.getElementById('crate-stage');
  const readout = document.getElementById('crate-readout');
  const kicker = document.getElementById('crate-kicker');
  const question = document.getElementById('crate-q');
  const answer = document.getElementById('crate-a');
  const sleeves = [...crate.querySelectorAll('.sleeve')];
  const tabs = [...crate.querySelectorAll('.crate-tab')];
  const items = [...document.querySelectorAll('#faq .faq-item')];
  const intro = [...answer.childNodes].map((node) => node.cloneNode(true));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motionAllowed = () => !reduced && !document.documentElement.classList.contains('motion-paused');

  const itemFor = (id) => items.find((item) => item.dataset.q === id);

  function show(sleeve) {
    sleeves.forEach((s) => s.setAttribute('aria-pressed', String(s === sleeve)));
    shelf.classList.toggle('has-pick', Boolean(sleeve));
    items.forEach((item) => item.classList.toggle('is-picked', Boolean(sleeve) && item.dataset.q === sleeve.dataset.q));
    const swap = () => {
      if (sleeve) {
        const item = itemFor(sleeve.dataset.q);
        const no = item.querySelector('.faq-no').textContent;
        kicker.textContent = `Track ${no} / ${sleeve.dataset.topic === 'data' ? 'your data' : sleeve.dataset.topic}`;
        question.textContent = item.querySelector('summary').lastChild.textContent.trim();
        question.hidden = false;
        answer.replaceChildren(...[...item.querySelectorAll(':scope > p')].map((p) => p.cloneNode(true)));
      } else {
        kicker.textContent = 'Before you start';
        question.hidden = true;
        answer.replaceChildren(...intro.map((node) => node.cloneNode(true)));
      }
      readout.classList.remove('is-swapping');
    };
    if (!motionAllowed()) return swap();
    readout.classList.add('is-swapping');
    setTimeout(swap, 180);
  }

  sleeves.forEach((sleeve) =>
    sleeve.addEventListener('click', () => show(sleeve.getAttribute('aria-pressed') === 'true' ? null : sleeve)),
  );

  tabs.forEach((tab) =>
    tab.addEventListener('click', () => {
      const topic = tab.dataset.topic;
      tabs.forEach((t) => t.setAttribute('aria-pressed', String(t === tab)));
      const fits = (el) => topic === 'all' || el.dataset.topic === topic;
      sleeves.forEach((s) => (s.hidden = !fits(s)));
      items.forEach((item) => (item.hidden = !fits(item)));
      const picked = sleeves.find((s) => s.getAttribute('aria-pressed') === 'true');
      if (picked && picked.hidden) show(null);
    }),
  );

  // Left and right arrows move between visible sleeves.
  shelf.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const visible = sleeves.filter((s) => !s.hidden);
    const at = visible.indexOf(document.activeElement);
    if (at < 0) return;
    event.preventDefault();
    visible[(at + (event.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length].focus();
  });

  let frame = 0;
  stage.addEventListener('pointermove', (event) => {
    if (!motionAllowed() || event.pointerType === 'touch') return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const box = stage.getBoundingClientRect();
      const tilt = ((event.clientX - box.left) / box.width) * 2 - 1;
      shelf.style.setProperty('--tilt', tilt.toFixed(3));
    });
  });
  stage.addEventListener('pointerleave', () => shelf.style.setProperty('--tilt', '0'));
})();
