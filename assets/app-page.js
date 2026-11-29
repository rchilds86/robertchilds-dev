// Highlights the section-bar link for the section in view on app pages.
(function () {
  var links = Array.prototype.slice.call(document.querySelectorAll('.sec-nav a[href^="#"]'));
  if (!links.length || !('IntersectionObserver' in window)) return;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      links.forEach(function (a) { a.classList.toggle('on', a.getAttribute('href') === '#' + e.target.id); });
    });
  }, { rootMargin: '-40% 0px -55% 0px' });
  links.forEach(function (a) {
    var t = document.getElementById(a.getAttribute('href').slice(1));
    if (t) io.observe(t);
  });
})();
