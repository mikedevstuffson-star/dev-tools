const editor = document.querySelector(".jwt-editor");
const input = document.querySelector("#input");
const highlight = document.querySelector("#highlight");
const status = document.querySelector("#status");
const clearButton = document.querySelector("#clear");
const headerJson = document.querySelector("#header-json");
const payloadJson = document.querySelector("#payload-json");
const signatureJson = document.querySelector("#signature-json");
const copyButtons = {
  header: document.querySelector('[data-copy="header"]'),
  payload: document.querySelector('[data-copy="payload"]'),
  signature: document.querySelector('[data-copy="signature"]'),
};

const INPUT_MIN_HEIGHT = 160;

let lastCopies = { header: "", payload: "", signature: "" };
let lastToken = null;
let statusTimer = 0;
let copiedTimer = 0;

input.addEventListener("input", onInput);
clearButton.addEventListener("click", clearAll);
window.addEventListener("resize", fitInputHeight);
for (const [key, button] of Object.entries(copyButtons)) {
  button.addEventListener("click", (event) => copyPart(key, event));
}

render("");

function onInput() {
  render(input.value);
}

function clearAll() {
  input.value = "";
  render("");
  input.focus();
}

function render(raw) {
  const text = String(raw || "");
  paintInput(text);
  fitInputHeight();
  lastToken = null;
  lastCopies = { header: "", payload: "", signature: "" };
  setDecoded("", "", "");
  setCopyEnabled(false);

  const trimmed = text.trim();
  if (!trimmed) {
    setStatus("");
    return;
  }

  try {
    const token = parseJwt(trimmed);
    lastToken = token;
    const headerText = JSON.stringify(token.header, null, 2);
    const payloadText = JSON.stringify(token.payload, null, 2);
    const signatureText = token.signature || "";
    lastCopies = {
      header: headerText,
      payload: payloadText,
      signature: signatureText,
    };
    setDecoded(headerText, payloadText, signatureText || "(empty)");
    setCopyEnabled(true);
    setStatus(statusFor(token), token.expired ? "is-warn" : "is-ok");
  } catch (error) {
    setStatus(error.message, "is-error");
  }
}

function paintInput(text) {
  if (!text) {
    highlight.innerHTML = "";
    return;
  }

  const compactMatch = text.match(/^(\s*)(\S+)(\s*)$/);
  if (!compactMatch) {
    highlight.innerHTML = `<span class="part-plain">${escapeHtml(text)}</span>\n`;
    return;
  }

  const [, leading, body, trailing] = compactMatch;
  const parts = body.split(".");
  const html = [];
  if (leading) html.push(`<span class="part-plain">${escapeHtml(leading)}</span>`);

  if (parts.length === 3) {
    html.push(`<span class="part-header">${escapeHtml(parts[0])}</span>`);
    html.push(`<span class="part-dot">.</span>`);
    html.push(`<span class="part-payload">${escapeHtml(parts[1])}</span>`);
    html.push(`<span class="part-dot">.</span>`);
    html.push(`<span class="part-signature">${escapeHtml(parts[2])}</span>`);
  } else {
    html.push(
      parts
        .map((part, index) => {
          const color =
            index === 0 ? "part-header" : index === 1 ? "part-payload" : "part-signature";
          const chunk = `<span class="${color}">${escapeHtml(part)}</span>`;
          return index === 0 ? chunk : `<span class="part-dot">.</span>${chunk}`;
        })
        .join("")
    );
  }

  if (trailing) html.push(`<span class="part-plain">${escapeHtml(trailing)}</span>`);
  highlight.innerHTML = `${html.join("")}\n`;
}

function fitInputHeight() {
  input.style.height = `${INPUT_MIN_HEIGHT}px`;
  const next = Math.max(INPUT_MIN_HEIGHT, input.scrollHeight);
  input.style.height = `${next}px`;
  editor.style.minHeight = `${next}px`;
}

function setDecoded(header, payload, signature) {
  headerJson.innerHTML = header ? highlightJson(header) : "";
  payloadJson.innerHTML = payload ? highlightJson(payload) : "";
  signatureJson.textContent = signature;
}

function setCopyEnabled(enabled) {
  for (const button of Object.values(copyButtons)) button.disabled = !enabled;
}

function highlightJson(pretty) {
  const escaped = pretty
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  return escaped.replace(
    /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (match, str, colon, word, num) => {
      if (str && colon) return `<span class="tok-key">${str}</span>${colon}`;
      if (str) return `<span class="tok-string">${str}</span>`;
      if (word === "null") return `<span class="tok-null">${word}</span>`;
      if (word) return `<span class="tok-bool">${word}</span>`;
      return `<span class="tok-number">${num}</span>`;
    }
  );
}

function parseJwt(text) {
  const compact = text.replace(/\s+/g, "");
  const parts = compact.split(".");
  if (parts.length !== 3) {
    throw new Error("A JWT must have three parts separated by dots: header.payload.signature.");
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  if (!headerPart || !payloadPart) {
    throw new Error("Header or payload is missing.");
  }

  let header;
  let payload;
  try {
    header = decodeJsonPart(headerPart);
  } catch (error) {
    throw new Error(`Header is not valid base64url JSON: ${error.message}`);
  }
  try {
    payload = decodeJsonPart(payloadPart);
  } catch (error) {
    throw new Error(`Payload is not valid base64url JSON: ${error.message}`);
  }

  if (!header || typeof header !== "object" || Array.isArray(header)) {
    throw new Error("Header must be a JSON object.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Payload must be a JSON object.");
  }

  const now = Math.floor(Date.now() / 1000);
  const exp = numberClaim(payload.exp);
  const nbf = numberClaim(payload.nbf);
  const expired = exp !== null && now >= exp;
  const notYet = nbf !== null && now < nbf;

  return {
    header,
    payload,
    signature: signaturePart,
    alg: typeof header.alg === "string" ? header.alg : "",
    exp,
    nbf,
    now,
    expired,
    notYet,
  };
}

function decodeJsonPart(part) {
  const json = new TextDecoder().decode(base64UrlToBytes(part));
  return JSON.parse(json);
}

function base64UrlToBytes(part) {
  const normalized = part.replace(/-/g, "+").replace(/_/g, "/");
  const pad = (4 - (normalized.length % 4)) % 4;
  const base64 = normalized + "=".repeat(pad);
  let binary;
  try {
    binary = atob(base64);
  } catch (error) {
    throw new Error("invalid base64url");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function numberClaim(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return null;
}

function relativeToNow(target, now) {
  const delta = target - now;
  const abs = Math.abs(delta);
  const unit = formatDuration(abs);
  if (delta === 0) return "now";
  return delta > 0 ? `in ${unit}` : `${unit} ago`;
}

function formatDuration(seconds) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  if (seconds < 86400) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${hours}h ${minutes}m`;
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  return `${days}d ${hours}h`;
}

function statusFor(token) {
  const bits = ["Valid JWT structure"];
  if (token.alg) bits.push(`alg ${token.alg}`);
  if (token.expired) bits.push("token is expired");
  else if (token.notYet) bits.push("token is not valid yet (nbf)");
  else if (token.exp !== null) bits.push(`expires ${relativeToNow(token.exp, token.now)}`);
  return `${bits.join(" · ")}.`;
}

function setStatus(text, kind = "") {
  status.textContent = text;
  status.classList.remove("is-ok", "is-error", "is-warn");
  if (kind) status.classList.add(kind);
}

async function copyPart(key, event) {
  const text = lastCopies[key];
  if (!text) return;
  const button = copyButtons[key];
  const point = typeof pointFromEvent === "function" ? pointFromEvent(event) : null;
  try {
    await navigator.clipboard.writeText(text);
    markCopied(button);
    const message = `Copied ${key} to clipboard`;
    flashStatus(`${message}.`);
    if (point && typeof showCopyTip === "function") showCopyTip(point.x, point.y, message);
  } catch (error) {
    flashStatus("Could not copy to the clipboard.", "is-error");
  }
}

function markCopied(button) {
  clearCopiedMark();
  if (!button) return;
  button.classList.add("is-copied");
  const pane = button.closest(".decoded-pane");
  if (pane) pane.classList.add("is-copied");
  copiedTimer = window.setTimeout(clearCopiedMark, 1200);
}

function clearCopiedMark() {
  window.clearTimeout(copiedTimer);
  for (const button of Object.values(copyButtons)) {
    button.classList.remove("is-copied");
    const pane = button.closest(".decoded-pane");
    if (pane) pane.classList.remove("is-copied");
  }
}

function flashStatus(text, kind = "is-ok") {
  window.clearTimeout(statusTimer);
  setStatus(text, kind);
  statusTimer = window.setTimeout(() => {
    if (lastToken) setStatus(statusFor(lastToken), lastToken.expired ? "is-warn" : "is-ok");
    else if (!input.value.trim()) setStatus("");
  }, 1600);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
