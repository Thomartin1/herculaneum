// The theme menu: saves the choice in a cookie and sets it on <html> at once. The server reads the same cookie and sets the theme on <html> in every page it sends, so a page never flashes.
(function () {
  var THEMES = ['auto', 'fresco-light', 'fresco-dark', 'minimal'];
  document.addEventListener('change', function (ev) {
    var el = ev.target;
    if (!el.matches || !el.matches('select[data-theme-menu]') || THEMES.indexOf(el.value) < 0) return;
    document.cookie = 'herc_theme=' + el.value + '; Path=/; Max-Age=31536000; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    document.documentElement.setAttribute('data-theme', el.value);
    document.querySelectorAll('select[data-theme-menu]').forEach(function (s) { s.value = el.value; });
  });
  // The display switch on the link page: As made, Light or Dark, one choice per browser in a cookie the server reads, so the page loads again to show it.
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest && ev.target.closest('button[data-look-page]');
    if (!b || !/^(light|dark|)$/.test(b.getAttribute('data-look-page'))) return;
    var v = b.getAttribute('data-look-page');
    document.cookie = 'herc_look=' + v + '; Path=/; Max-Age=' + (v ? 31536000 : 0) + '; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    location.reload();
  });
})();
