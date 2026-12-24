// Shared behaviour for the Skolo site: menu, scroll progress, reveals and gentle parallax.
// Pages work fully without it. Nothing is hidden unless this script is running.
(function () {
  var doc = document.documentElement;
  var all = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var calm = matchMedia('(prefers-reduced-motion: reduce)');

  // ---- phone menu ----
  var btn = document.querySelector('.menu-btn');
  var links = document.querySelector('.nav-links');
  if (btn && links) {
    var toggle = function (open) {
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      links.classList.toggle('open', open);
    };
    btn.addEventListener('click', function () { toggle(btn.getAttribute('aria-expanded') !== 'true'); });
    links.addEventListener('click', function (e) { if (e.target.closest('a')) toggle(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && links.classList.contains('open')) { toggle(false); btn.focus(); }
    });
    document.addEventListener('click', function (e) { if (!e.target.closest('.nav')) toggle(false); });
  }

  // ---- fade and slide things in as they arrive ----
  var items = all('[data-reveal]');
  if ('IntersectionObserver' in window && !calm.matches) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        // also show anything already scrolled past, e.g. after jumping to a link
        if (!en.isIntersecting && en.boundingClientRect.top > 0) return;
        en.target.classList.add('shown');
        en.target.classList.remove('wait');
        io.unobserve(en.target);
      });
    }, { rootMargin: '0px 0px -12% 0px' });
    items.forEach(function (el) {
      if (el.getBoundingClientRect().top < innerHeight * 0.88) return; // already on screen
      var side = el.getAttribute('data-reveal');
      if (side) el.classList.add('from-' + side);
      el.classList.add('wait');
      io.observe(el);
    });
  }

  // ---- how it works: the sum on the board follows the step being read ----
  var sum = document.querySelector('.sum');
  var steps = all('.steps li');
  // ---- the quote lights up word by word ----
  var quote = document.querySelector('.voice p');
  var words = [];
  if (quote && !calm.matches) {
    var text = quote.textContent.trim();
    quote.textContent = '';
    text.split(/\s+/).forEach(function (w, i) {
      if (i) quote.appendChild(document.createTextNode(' '));
      var s = document.createElement('span');
      s.className = 'w'; s.textContent = w;
      quote.appendChild(s); words.push(s);
    });
  }
  // ---- contents list on the terms and privacy pages ----
  var toc = all('.toc a');
  var heads = toc.map(function (a) { return document.getElementById(a.hash.slice(1)); });

  var bar = document.querySelector('.progress');
  var drift = all('[data-drift]');

  function frame() {
    queued = false;
    var vh = innerHeight, y = scrollY;
    // read positions first, then write, so scrolling stays smooth
    var mid = drift.map(function (el) { var r = el.parentNode.getBoundingClientRect(); return r.top + r.height / 2 - vh / 2; });
    var stepTops = sum ? steps.map(function (li) { return li.getBoundingClientRect(); }) : [];
    var q = words.length ? quote.getBoundingClientRect() : null;
    var headTops = heads.map(function (h) { return h ? h.getBoundingClientRect().top : Infinity; });
    var max = doc.scrollHeight - vh;

    if (bar) bar.style.transform = 'scaleX(' + (max > 0 ? Math.min(1, y / max) : 0).toFixed(4) + ')';

    if (!calm.matches) {
      drift.forEach(function (el, i) {
        if (innerWidth <= 860) { el.style.transform = ''; return; }
        if (Math.abs(mid[i]) > vh * 1.5) return;
        var by = Math.max(-60, Math.min(60, mid[i] * parseFloat(el.getAttribute('data-drift'))));
        el.style.transform = 'translate3d(0,' + by.toFixed(1) + 'px,0)';
      });
      if (sum) {
        var n = 0;
        stepTops.forEach(function (r, i) { if (r.top + r.height / 2 < vh * 0.82) n = i + 1; });
        if (sum.getAttribute('data-step') !== String(n)) sum.setAttribute('data-step', n);
      }
      if (q && q.top < vh && q.bottom > 0) {
        var p = (vh * 0.85 - q.top) / (vh * 0.5);
        words.forEach(function (w, i) {
          var o = Math.max(0.28, Math.min(1, (p * (words.length + 3) - i) / 3));
          w.style.setProperty('--o', o.toFixed(2));
        });
      }
    }
    if (toc.length) {
      var on = 0;
      headTops.forEach(function (t, i) { if (t < vh * 0.3) on = i; });
      if (y >= max - 4) { // at the very bottom, mark the link that was asked for, or the last one
        var asked = toc.findIndex(function (a) { return a.hash === location.hash; });
        on = asked > on ? asked : headTops.length - 1;
      }
      toc.forEach(function (a, i) {
        a.classList.toggle('on', i === on);
      });
    }
  }
  var queued = false;
  function queue() { if (!queued) { queued = true; requestAnimationFrame(frame); } }
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  queue();
})();
