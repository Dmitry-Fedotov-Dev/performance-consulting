// Тема и фильтр ленты. Без зависимостей.
(function () {
  var root = document.documentElement;

  var toggle = document.querySelector('.theme-toggle');
  if (toggle) toggle.addEventListener('click', function () {
    var current = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    var next = current === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch (e) {}
  });

  // подсветка текущего раздела в оглавлении
  var tocLinks = document.querySelectorAll('.toc a');
  if (tocLinks.length && 'IntersectionObserver' in window) {
    var map = {};
    tocLinks.forEach(function (a) { map[a.getAttribute('href').slice(1)] = a; });
    var heads = Object.keys(map).map(function (id) { return document.getElementById(id); }).filter(Boolean);
    var io = new IntersectionObserver(function () {
      var current = heads[0];
      heads.forEach(function (h) { if (h.getBoundingClientRect().top < 120) current = h; });
      tocLinks.forEach(function (a) { a.classList.toggle('is-current', map[current.id] === a); });
    }, { rootMargin: '0px 0px -60% 0px' });
    heads.forEach(function (h) { io.observe(h); });
  }

  var chips = document.querySelectorAll('.filters .chip');
  if (!chips.length) return;
  var entries = document.querySelectorAll('.feed .entry');
  var months = document.querySelectorAll('.feed .month');
  var empty = document.querySelector('.feed-empty');

  function apply(filter) {
    var shown = 0;
    entries.forEach(function (el) {
      var ok = filter === 'all'
        || (filter.indexOf('kind:') === 0 && el.dataset.kind === filter.slice(5))
        || (filter.indexOf('tag:') === 0 && el.dataset.tags.split('|').indexOf(filter.slice(4)) !== -1);
      el.hidden = !ok;
      if (ok) shown++;
    });
    // прячем заголовок месяца, если под ним ничего не осталось
    months.forEach(function (m) {
      var n = m.nextElementSibling, any = false;
      while (n && !n.classList.contains('month')) { if (!n.hidden) { any = true; break; } n = n.nextElementSibling; }
      m.hidden = !any;
    });
    if (empty) empty.hidden = shown > 0;
    chips.forEach(function (c) { c.classList.toggle('is-active', c.dataset.filter === filter); c.setAttribute('aria-pressed', c.dataset.filter === filter); });
  }

  chips.forEach(function (c) { c.addEventListener('click', function () { apply(c.classList.contains('is-active') && c.dataset.filter !== 'all' ? 'all' : c.dataset.filter); }); });
})();
