// Cycles auto (follow the system) → light → dark. Auto is the default: nothing is stored until the
// visitor picks a side, and picking auto again forgets the choice.
(function () {
  var root = document.documentElement;
  var system = matchMedia('(prefers-color-scheme: dark)');
  var order = ['auto', 'light', 'dark'];
  var button;

  function read() {
    try { return localStorage.getItem('theme') || 'auto'; } catch (error) { return 'auto'; }
  }

  function apply(choice) {
    root.dataset.theme = choice === 'auto' ? (system.matches ? 'dark' : 'light') : choice;
    root.style.colorScheme = root.dataset.theme;
    if (button) button.textContent = 'theme: ' + choice;
  }

  apply(read());
  system.addEventListener('change', function () {
    if (read() === 'auto') apply('auto');
  });

  document.addEventListener('DOMContentLoaded', function () {
    var style = document.createElement('style');
    style.textContent = '.theme-toggle{position:fixed;top:.5rem;right:.6rem;padding:.35rem .5rem;border:0;background:none;color:inherit;font:inherit;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;opacity:.7;cursor:pointer}.theme-toggle:hover,.theme-toggle:focus-visible{opacity:.9}';
    document.head.append(style);

    button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-toggle';
    button.textContent = 'theme: ' + read();
    button.addEventListener('click', function () {
      var next = order[(order.indexOf(read()) + 1) % order.length];
      try {
        next === 'auto' ? localStorage.removeItem('theme') : localStorage.setItem('theme', next);
      } catch (error) { /* private mode: this visit only */ }
      apply(next);
    });
    document.body.append(button);
  });
})();
