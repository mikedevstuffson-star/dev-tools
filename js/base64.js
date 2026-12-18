const left = document.querySelector("#left");
const right = document.querySelector("#right");
const leftLabel = document.querySelector("#left-label");
const rightLabel = document.querySelector("#right-label");
const status = document.querySelector("#status");
const urlSafe = document.querySelector("#url-safe");
const swapButton = document.querySelector("#swap");
const clearButton = document.querySelector("#clear");
const copyButton = document.querySelector("#copy");
const directionButtons = [...document.querySelectorAll("[data-direction]")];

const CHUNK = 0x8000;
const MIN_HEIGHT = 160;

let direction = "encode";
let copiedTimer = 0;

left.addEventListener("input", update);
urlSafe.addEventListener("change", update);
swapButton.addEventListener("click", swap);
clearButton.addEventListener("click", clearAll);
copyButton.addEventListener("click", copyResult);
window.addEventListener("resize", fitHeights);
for (const button of directionButtons) {
  button.addEventListener("click", () => setDirection(button.dataset.direction));
}

setDirection("encode");

function setDirection(next) {
  direction = next;
  for (const button of directionButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.direction === next));
  }
  const encoding = next === "encode";
  leftLabel.textContent = encoding ? "Text" : "Base64";
  rightLabel.textContent = encoding ? "Base64" : "Text";
  left.placeholder = encoding ? "Type or paste text to encode." : "Paste Base64 to decode.";
  right.placeholder = encoding ? "The Base64 result appears here." : "The decoded text appears here.";
  update();
}

// The result becomes the input, so a round trip is one click.
function swap() {
  const result = right.value;
  left.value = result;
  setDirection(direction === "encode" ? "decode" : "encode");
  left.focus();
}

function clearAll() {
  left.value = "";
  update();
  left.focus();
}

function update() {
  const text = left.value;
  if (!text) {
    setResult("");
    setStatus("");
    return;
  }
  if (direction === "encode") {
    const bytes = new TextEncoder().encode(text);
    const encoded = encodeBytes(bytes, urlSafe.checked);
    setResult(encoded);
    setStatus(`${formatCount(bytes.length, "byte", "bytes")} → ${formatCount(encoded.length, "character", "characters")}.`, "is-ok");
    return;
  }

  const decoded = decodeBase64(text);
  if (decoded.error) {
    setResult("");
    setStatus(decoded.error, "is-error");
    return;
  }
  try {
    const textOut = new TextDecoder("utf-8", { fatal: true }).decode(decoded.bytes);
    setResult(textOut);
    setStatus(`Decoded ${formatCount(decoded.bytes.length, "byte", "bytes")} of UTF-8 text.`, "is-ok");
  } catch {
    setResult(toHex(decoded.bytes));
    setStatus(
      `Decoded ${formatCount(decoded.bytes.length, "byte", "bytes")}, but they are not UTF-8 text, so they are shown as hex.`,
      "is-warn"
    );
  }
}

function encodeBytes(bytes, safe) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  const encoded = btoa(binary);
  return safe ? encoded.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : encoded;
}

// Accepts both alphabets, missing padding, and line breaks or spaces between characters.
function decodeBase64(text) {
  let clean = text.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const firstPad = clean.indexOf("=");
  if (firstPad !== -1 && !/^=*$/.test(clean.slice(firstPad))) {
    return { error: "Not valid Base64: “=” can only appear at the end." };
  }
  const bad = clean.replace(/=+$/, "").search(/[^A-Za-z0-9+/]/);
  if (bad !== -1) {
    const char = clean.replace(/=+$/, "")[bad];
    return { error: `Not valid Base64: “${char}” is not a Base64 character.` };
  }
  clean = clean.replace(/=+$/, "");
  if (clean.length % 4 === 1) {
    return { error: "Not valid Base64: the length is one character too long or too short." };
  }
  clean += "=".repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { bytes };
}

function toHex(bytes) {
  const parts = [];
  for (const byte of bytes) parts.push(byte.toString(16).padStart(2, "0"));
  return parts.join(" ");
}

function setResult(text) {
  right.value = text;
  copyButton.disabled = !text;
  swapButton.disabled = !text;
  fitHeights();
}

// Both boxes get the height the taller text needs, so neither one scrolls.
// Shrinking both for a moment would pull the page up, so its scroll position is put back.
function fitHeights() {
  const scrollTop = window.scrollY;
  left.style.height = `${MIN_HEIGHT}px`;
  right.style.height = `${MIN_HEIGHT}px`;
  const need = (field) => field.scrollHeight + field.offsetHeight - field.clientHeight;
  const height = Math.max(MIN_HEIGHT, need(left), need(right));
  left.style.height = `${height}px`;
  right.style.height = `${height}px`;
  if (window.scrollY !== scrollTop) window.scrollTo(0, scrollTop);
}

function setStatus(text, kind = "") {
  status.textContent = text;
  status.classList.remove("is-ok", "is-error", "is-warn");
  if (kind) status.classList.add(kind);
}

function formatCount(count, singular, plural) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? singular : plural}`;
}

async function copyResult(event) {
  const text = right.value;
  if (!text) return;
  const point = typeof pointFromEvent === "function" ? pointFromEvent(event) : null;
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else copyWithFallback(text);
  } catch {
    try {
      copyWithFallback(text);
    } catch {
      setStatus("Could not copy to the clipboard.", "is-error");
      return;
    }
  }
  window.clearTimeout(copiedTimer);
  copyButton.classList.add("is-copied");
  copiedTimer = window.setTimeout(() => copyButton.classList.remove("is-copied"), 1200);
  if (point && typeof showCopyTip === "function") showCopyTip(point.x, point.y, "Copied to clipboard");
}

function copyWithFallback(text) {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.left = "-9999px";
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("copy failed");
}
