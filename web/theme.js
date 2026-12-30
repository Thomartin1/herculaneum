// The theme menu: saves the choice in a cookie and sets it on <html> at once. The server reads the same cookie and sets the theme on <html> in every page it sends, so a page never flashes.
(function () {
  var THEMES = ['auto', 'fresco-light', 'fresco-dark', 'minimal'];
  document.addEventListener('change', function (ev) {
    var el = ev.target;
    // The display switch on the link page: As made, Light or Dark, one choice per browser; the server reads it in the pages and puts it in the frame's address and the frame element's colours, so the link page reloads after this.
    if (el.matches && el.matches('select[data-look-menu]') && /^(light|dark|)$/.test(el.value)) {
      document.cookie = 'herc_look=' + el.value + '; Path=/; Max-Age=' + (el.value ? 31536000 : 0) + '; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
      return;
    }
    if (!el.matches || !el.matches('select[data-theme-menu]') || THEMES.indexOf(el.value) < 0) return;
    document.cookie = 'herc_theme=' + el.value + '; Path=/; Max-Age=31536000; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
    document.documentElement.setAttribute('data-theme', el.value);
    document.querySelectorAll('select[data-theme-menu]').forEach(function (s) { s.value = el.value; });
  });
})();
