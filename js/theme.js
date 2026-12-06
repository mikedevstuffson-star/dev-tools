(function () {
  function applyTheme(theme) {
    if (theme !== "light" && theme !== "dark") return;
    document.documentElement.dataset.theme = theme;
  }

  if (!document.documentElement.dataset.theme) applyTheme("light");

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    if (!event.data || event.data.type !== "devtools-theme") return;
    applyTheme(event.data.theme);
  });
})();
