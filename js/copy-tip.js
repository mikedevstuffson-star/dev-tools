(function (global) {
  let tip = null;
  let hideTimer = 0;

  function ensureTip() {
    if (tip) return tip;
    tip = document.createElement("div");
    tip.id = "copy-tip";
    tip.className = "copy-tip";
    tip.setAttribute("role", "status");
    tip.setAttribute("aria-live", "polite");
    document.body.appendChild(tip);
    return tip;
  }

  function pointFromEvent(event) {
    if (!event) return null;
    if (typeof event.clientX === "number" && typeof event.clientY === "number") {
      return { x: event.clientX, y: event.clientY };
    }
    return null;
  }

  function showCopyTip(x, y, message) {
    if (typeof x !== "number" || typeof y !== "number") return;
    const el = ensureTip();
    window.clearTimeout(hideTimer);
    el.textContent = message || "Copied to clipboard";
    el.classList.remove("is-visible");

    const pad = 8;
    el.style.left = `${pad}px`;
    el.style.top = `${pad}px`;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const left = Math.min(Math.max(x, pad + width / 2), window.innerWidth - pad - width / 2);
    const top = Math.min(Math.max(y, pad + height + 12), window.innerHeight - pad);

    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    void el.offsetWidth;
    el.classList.add("is-visible");
    hideTimer = window.setTimeout(() => {
      el.classList.remove("is-visible");
    }, 1200);
  }

  global.pointFromEvent = pointFromEvent;
  global.showCopyTip = showCopyTip;
})(window);
