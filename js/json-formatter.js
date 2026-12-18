const input = document.querySelector("#input");
const output = document.querySelector("#output");
const highlight = document.querySelector("#highlight");
const gutter = document.querySelector("#gutter");
const markList = document.querySelector("#marks");
const editor = document.querySelector("#editor");
const viewer = document.querySelector("#viewer");
const status = document.querySelector("#status");
const stats = document.querySelector("#stats");
const warningList = document.querySelector("#warnings");
const warningPanel = document.querySelector("#warning-panel");
const orderButtons = document.querySelectorAll("#warning-panel [data-order]");
const warnKinds = document.querySelector("#warn-kinds");
const warningsEmpty = document.querySelector("#warnings-empty");
const warnCount = document.querySelector("#warn-count");
const tabs = [...document.querySelectorAll(".details [role='tab']")];
const markCount = document.querySelector("#mark-count");
const marksEmpty = document.querySelector("#marks-empty");
const markInvertButton = document.querySelector("#mark-invert");
const markClearButton = document.querySelector("#mark-clear");
const redactState = document.querySelector("#redact-state");
const toTop = document.querySelector("#to-top");
const unformatButton = document.querySelector("#unformat");
const wrapButton = document.querySelector("#wrap-lines");
const redactSwitch = document.querySelector("#redact");
const redactDefaults = document.querySelector("#redact-defaults");
const redactWords = document.querySelector("#redact-words");
const redactKeepDefaults = document.querySelector("#redact-keep-defaults");
const redactExact = document.querySelector("#redact-exact");
const redactReplacement = document.querySelector("#redact-replacement");
const copyButton = document.querySelector("#copy");
const minimap = document.querySelector("#minimap");
const minimapContent = document.querySelector("#minimap-content");
const minimapViewport = document.querySelector("#minimap-viewport");

const scrollRoot = document.scrollingElement || document.documentElement;
const MINIMAP_SCALE = 0.15;
const BLOCK_DEPTH_LIMIT = 200;
const POSITION_LIST_LIMIT = 10;
const WARNING_KINDS = {
  integer: { rank: 0, label: "Potentially incorrect integer" },
  float: { rank: 1, label: "Potentially incorrect float" },
  duplicate: { rank: 2, label: "Duplicate key" },
  sensitive: { rank: 3, label: "Potentially sensitive data" },
  note: { rank: 4, label: "Note" },
};
const SENSITIVE_PARTS = ["key", "id", "serial", "token", "bearer"];
const REDACT_DEFAULTS = [
  "key",
  "token",
  "bearer",
  "id",
  "secret",
  "password",
  "passwd",
  "auth",
  "credential",
  "session",
  "cookie",
  "private",
  "signature",
];
const REDACT_FALLBACK = "[REDACTED]";
let shownWarnings = [];
let warningOrder = "type";
// Warning kinds whose box is unchecked; their rows are left out of the list.
const hiddenKinds = new Set();
let markedLines = new Set();
// Name of each span of marked lines, by the span's first line.
let markNames = new Map();
let hoveredLine = 0;
// The value behind a block. Its formatted text is built when the block is copied.
const blockValue = new WeakMap();
let statusTimer = 0;
let baseStatus = "";
let baseKind = "";
let compact = false;
let minimapDrag = false;
let minimapDragOffset = 0;
let hotBlock = null;
let copiedMark = null;
const scrollRuns = new WeakMap();
const activeScrollRuns = new Set();
let flashTimer = 0;
let layoutQueued = false;
let syncedSize = "";
let layoutRows = [];
let minimapRows = [];
// The last input that parsed. Each mode keeps the view it already built, until the text changes.
let viewCache = null;
// Set from the paste event, which still has CRLF. The matching input keeps it; the next edit clears it.
let crlfNote = "";
let crlfFromPaste = false;
const TOKEN_COLORS = {
  "tok-key": "--key",
  "tok-string": "--string",
  "tok-number": "--number",
  "tok-bool": "--bool",
  "tok-null": "--null",
};

input.addEventListener("paste", notePastedLineEndings);
input.addEventListener("input", () => {
  if (!crlfFromPaste) crlfNote = "";
  crlfFromPaste = false;
  render(input.value);
});
copyButton.addEventListener("click", (event) => copyText(output.value, null, event));
unformatButton.addEventListener("click", toggleUnformat);
wrapButton.addEventListener("click", toggleWrap);
redactSwitch.addEventListener("change", toggleRedact);
for (const field of [redactWords, redactReplacement]) field.addEventListener("input", onRedactSettings);
for (const box of [redactKeepDefaults, redactExact]) box.addEventListener("change", onRedactSettings);
redactDefaults.textContent = `Default: ${REDACT_DEFAULTS.join(", ")}`;
for (const tab of tabs) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", onTabKeydown);
}
buildWarningKinds();
warnKinds.addEventListener("change", onWarningKindChange);
markInvertButton.addEventListener("click", invertMarks);
markClearButton.addEventListener("click", () => {
  clearMarks();
  applyMarks();
});
toTop.addEventListener("click", () => scrollToTop(300));
window.addEventListener("scroll", onPageScroll, { passive: true });
window.addEventListener("resize", scheduleLayout);
highlight.addEventListener("click", onHighlightClick);
gutter.addEventListener("click", onGutterClick);
gutter.addEventListener("mouseover", onGutterHover);
gutter.addEventListener("mouseout", onGutterHover);
markList.addEventListener("click", onMarkClick);
markList.addEventListener("input", onMarkName);
warningList.addEventListener("click", onWarningClick);
warningPanel.addEventListener("click", setWarningOrder);
for (const type of ["wheel", "touchstart", "keydown", "pointerdown"]) {
  window.addEventListener(type, stopScrollAnimations, { passive: true, capture: true });
}
highlight.addEventListener("mousemove", onHighlightMove);
highlight.addEventListener("mouseleave", clearHotBlock);
minimap.addEventListener("pointerdown", onMinimapPointerDown);
minimap.addEventListener("pointermove", onMinimapPointerMove);
minimap.addEventListener("pointerup", endMinimapDrag);
minimap.addEventListener("pointercancel", endMinimapDrag);
minimap.addEventListener("keydown", onMinimapKeydown);
new ResizeObserver(onEditorResize).observe(editor);
new MutationObserver(drawMinimap).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

render("");
syncScrollButton();

function render(text) {
  window.clearTimeout(statusTimer);
  clearCopiedMark();

  // An empty box has no size. JSON whitespace is not a value, but it does have a size.
  // trim() would also hide a BOM or a no-break space, and those are a parse error.
  if (!text || isJsonSpaceOnly(text)) {
    viewCache = null;
    clearView();
    setWarnings([]);
    setStatus("Paste JSON to format it.");
    setStats(text ? utf8Bytes(text) : null);
    return;
  }

  const bytes = utf8Bytes(text);

  if (!viewCache || viewCache.text !== text) {
    clearMarks();
    let value;
    try {
      // One leading U+FEFF is a file signature, not JSON whitespace. The box, the scan and the
      // byte count keep it, so a warning still points at the character in the input.
      const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
      value = JSON.parse(source);
    } catch (error) {
      viewCache = null;
      clearView();
      setWarnings([]);
      setStats(bytes, null);
      setStatus(error.message, "is-error");
      return;
    }
    const scan = scanJson(text);
    const blockView = scan.maxDepth <= BLOCK_DEPTH_LIMIT;
    viewCache = {
      text,
      value,
      scan,
      plain: blockView ? null : safeStringify(value),
      parked: new Map(),
      mode: null,
    };
  }

  const { value, scan, plain } = viewCache;
  const redactionKey = redactSettingsKey();
  if (viewCache.redactionKey !== redactionKey) {
    // Every parked view was built with the old words or replacement, so each is built again.
    // Redaction keeps every line where it was, so each view keeps its marked lines and their names.
    viewCache.keptMarks = new Map();
    if (viewCache.mode !== null) viewCache.keptMarks.set(viewCache.mode, { marks: markedLines, markNames });
    for (const [parkedMode, parked] of viewCache.parked) {
      viewCache.keptMarks.set(parkedMode, { marks: parked.marks, markNames: parked.markNames });
    }
    viewCache.mode = null;
    viewCache.parked = new Map();
    viewCache.outputSizes = null;
    viewCache.shown = null;
    viewCache.redactionKey = redactionKey;
  }
  // "lines": indented blocks; "compact": JSON.stringify(value) on one line; "raw": the input text itself.
  const mode = viewMode(value, scan.maxDepth, plain);
  if (viewCache.mode === mode) {
    setStats(bytes, scan.counts, viewCache.outputSizes);
    setStatus(baseStatus, baseKind);
    return;
  }

  const saved = viewCache.parked.get(mode);
  if (saved) {
    parkView();
    viewCache.parked.delete(mode);
    highlight.replaceChildren(saved.fragment);
    output.value = saved.output;
    markedLines = saved.marks;
    markNames = saved.markNames;
    renderMarks();
    setWarnings(saved.warnings);
    setStatus(saved.status, saved.kind);
    viewCache.mode = mode;
    setStats(bytes, scan.counts, viewCache.outputSizes);
    scheduleLayout();
    return;
  }

  // Warnings are built only for a mode that has no parked view. Restoring one keeps the list it had.
  const blockView = scan.maxDepth <= BLOCK_DEPTH_LIMIT;
  const rule = redactionKey && blockView ? redactRule() : null;
  if (rule && !viewCache.shown) viewCache.shown = redactValue(value, rule);
  const shown = rule ? viewCache.shown.value : value;
  const warnings = collectWarnings(scan, shown, mode);
  const kind = warnings.some((warning) => !warning.note) ? "is-warn" : "is-ok";
  parkView();
  const kept = viewCache.keptMarks && viewCache.keptMarks.get(mode);
  if (kept) {
    viewCache.keptMarks.delete(mode);
    markedLines = kept.marks;
    markNames = kept.markNames;
    renderMarks();
  }

  try {
    if (blockView) {
      output.value = compact ? JSON.stringify(shown) : JSON.stringify(shown, null, 2);
      paint(shown);
      const hint = compact
        ? "Valid JSON on one line."
        : "Valid JSON. Click a block to copy it.";
      setStatus(hint + redactStatus(rule, viewCache.shown), kind);
    } else {
      output.value = plain ?? text;
      paintPlain(output.value);
      setStatus(
        `Valid JSON, nested ${scan.maxDepth.toLocaleString("en-US")} levels deep. Shown on one line; collapsing and block copy are off.` +
          (redactionKey ? " Redaction is off for JSON this deep." : ""),
        kind
      );
    }
    setWarnings(warnings);
    viewCache.mode = mode;
    setStats(bytes, scan.counts, rememberOutputSizes(viewCache));
  } catch (error) {
    viewCache.mode = null;
    clearView();
    setWarnings([]);
    setStats(bytes, scan.counts);
    setStatus(`Valid JSON, but it could not be displayed: ${error.message}`, "is-error");
  }
}

// Moves the view on screen into the cache. A mode is parked only after it has been shown.
function parkView() {
  if (!viewCache || viewCache.mode === null) return;
  clearHotBlock();
  const fragment = document.createDocumentFragment();
  while (highlight.firstChild) fragment.append(highlight.firstChild);
  viewCache.parked.set(viewCache.mode, {
    fragment,
    output: output.value,
    warnings: shownWarnings,
    status: baseStatus,
    kind: baseKind,
    marks: markedLines,
    markNames,
  });
  markedLines = new Set();
  markNames = new Map();
  renderMarks();
  viewCache.mode = null;
}

function viewMode(value, maxDepth, plain) {
  if (maxDepth <= BLOCK_DEPTH_LIMIT && !compact && value !== null && typeof value === "object") return "lines";
  if (maxDepth > BLOCK_DEPTH_LIMIT && plain === null) return "raw";
  return "compact";
}

// The value is the one on screen. Redaction keeps its shape, so every path still leads somewhere.
function collectWarnings(scan, value, mode) {
  return [
    ...numberWarnings(scan.changedNumberList, value, mode),
    ...duplicateWarnings(scan.duplicateKeys, value, mode),
    ...sensitiveWarnings(scan.sensitiveKeys, value, mode),
    ...numberNotes(scan.notedNumberList, value, mode),
  ];
}

function setWarnings(warnings) {
  shownWarnings = warnings;
  warnCount.textContent = warnings.length ? formatLine(warnings.length) : "";
  renderWarnings();
}

// One box per kind, in rank order. Only the counts change after this.
function buildWarningKinds() {
  const kinds = Object.entries(WARNING_KINDS).sort((a, b) => a[1].rank - b[1].rank);
  warnKinds.replaceChildren(
    ...kinds.map(([kind, { label }]) => {
      const box = document.createElement("label");
      box.className = "warn-kind";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = true;
      check.dataset.kind = kind;
      const count = document.createElement("span");
      count.className = "warn-kind-count";
      box.append(check, textNode(` ${label} `), count);
      return box;
    })
  );
}

function onWarningKindChange(event) {
  const check = event.target.closest("input[data-kind]");
  if (!check) return;
  if (check.checked) hiddenKinds.delete(check.dataset.kind);
  else hiddenKinds.add(check.dataset.kind);
  renderWarnings();
}

function syncWarningKinds() {
  const counts = {};
  for (const warning of shownWarnings) {
    if (warning.kind) counts[warning.kind] = (counts[warning.kind] || 0) + 1;
  }
  for (const check of warnKinds.querySelectorAll("input[data-kind]")) {
    const count = counts[check.dataset.kind] || 0;
    const box = check.closest(".warn-kind");
    box.querySelector(".warn-kind-count").textContent = `(${formatLine(count)})`;
    box.classList.toggle("is-empty", count === 0);
  }
}

// "type": integers, floats, duplicate keys, sensitive keys, notes, each in input order.
// "appearance": input order. Kinds whose box is unchecked are left out.
function renderWarnings() {
  syncWarningKinds();
  const listed = shownWarnings.filter((warning) => warning.kind && !hiddenKinds.has(warning.kind));
  const rest = shownWarnings.filter((warning) => !warning.kind);
  if (!shownWarnings.length) warningsEmpty.textContent = "No warnings.";
  else if (!listed.length && !rest.length) warningsEmpty.textContent = "No warnings of the checked types.";
  else warningsEmpty.textContent = "";
  warningsEmpty.hidden = warningsEmpty.textContent === "";
  const rank = (warning) => (warningOrder === "type" ? WARNING_KINDS[warning.kind].rank : 0);
  listed.sort((a, b) => rank(a) - rank(b) || a.position - b.position);
  const items = [...listed, ...rest].map((warning) => {
    const item = document.createElement("tr");
    if (warning.note) item.className = "is-note";
    if (typeof warning === "string" || warning.text) {
      const cell = document.createElement("td");
      cell.colSpan = 3;
      cell.textContent = warning.text || warning;
      item.append(cell);
      return item;
    }
    const shownLine = warning.line || warning.inputLine;
    const lineCell = document.createElement("td");
    lineCell.className = "warn-line";
    const line = document.createElement("button");
    line.type = "button";
    line.className = "warn-line-link";
    line.textContent = `line ${formatLine(shownLine)}`;
    if (warning.line) {
      line.dataset.line = String(warning.line);
      line.title = `Show line ${formatLine(warning.line)} in the formatted JSON`;
    } else if (warning.offset !== undefined) {
      line.dataset.offset = String(warning.offset);
      line.title = "Show it in the formatted JSON";
    } else {
      line.dataset.index = String(warning.index);
      if (warning.length) line.dataset.length = String(warning.length);
      line.title = warning.length ? "Select this number in the input" : "Select this key in the input";
    }
    lineCell.append(line);
    const typeCell = document.createElement("td");
    typeCell.className = "warn-type";
    typeCell.textContent = WARNING_KINDS[warning.kind].label;
    const textCell = document.createElement("td");
    textCell.className = "warn-text";
    const key = document.createElement("span");
    key.className = "warn-key";
    key.textContent = warning.key;
    textCell.append(textNode(warning.before || ""), key, textNode(warning.after));
    item.append(lineCell, typeCell, textCell);
    return item;
  });
  warningList.replaceChildren(...items);
}

function selectTab(tab, focus = false) {
  for (const other of tabs) {
    const on = other === tab;
    other.setAttribute("aria-selected", String(on));
    other.tabIndex = on ? 0 : -1;
    document.getElementById(other.getAttribute("aria-controls")).hidden = !on;
  }
  if (focus) tab.focus();
}

function onTabKeydown(event) {
  const index = tabs.indexOf(event.currentTarget);
  let next = -1;
  if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
  else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = tabs.length - 1;
  if (next < 0) return;
  event.preventDefault();
  selectTab(tabs[next], true);
}

function setWarningOrder(event) {
  const button = event.target.closest("[data-order]");
  if (!button) return;
  warningOrder = button.dataset.order;
  for (const other of orderButtons) other.setAttribute("aria-pressed", String(other === button));
  renderWarnings();
}

function onWarningClick(event) {
  const origin = event.target.nodeType === 1 ? event.target : event.target.parentElement;
  const line = origin && origin.closest(".warn-line-link");
  if (!line) return;
  if (line.dataset.line) revealFormattedLine(Number(line.dataset.line));
  else if (line.dataset.offset) revealOutputOffset(Number(line.dataset.offset));
  else selectInput(Number(line.dataset.index), Number(line.dataset.length) || 0);
}

// For the one-line views: scroll both ways to the token starting at this offset in output.value.
function revealOutputOffset(offset) {
  const text = output.value;
  let rowIndex = 0;
  for (let at = text.indexOf("\n"); at !== -1 && at < offset; at = text.indexOf("\n", at + 1)) rowIndex += 1;
  const row = highlight.querySelectorAll(".row")[rowIndex];
  if (!row) return;
  let rest = offset - (text.lastIndexOf("\n", offset - 1) + 1);
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && rest >= node.length) {
    rest -= node.length;
    node = walker.nextNode();
  }
  if (!node) return;
  const range = document.createRange();
  range.setStart(node, rest);
  range.setEnd(node, rest + 1);
  const rect = range.getBoundingClientRect();
  const box = viewer.getBoundingClientRect();
  animateScroll(viewer, "scrollLeft", viewer.scrollLeft + rect.left - box.left - viewer.clientWidth / 2, 300);
  scrollPageTo(scrollRoot.scrollTop + rect.top - (window.innerHeight - rect.height) / 2, 300);
  flashTarget(node.parentElement === row ? row : node.parentElement);
}

function revealFormattedLine(line) {
  const row = highlight.querySelectorAll(".row")[line - 1];
  if (!row) return;
  for (let block = row.closest(".block.is-collapsed"); block; block = block.parentElement.closest(".block.is-collapsed")) {
    block.classList.remove("is-collapsed");
    const twist = block.querySelector(":scope > .head > .twist");
    twist.setAttribute("aria-expanded", "true");
    twist.setAttribute("aria-label", "Collapse block");
  }
  syncLayout();
  const rect = row.getBoundingClientRect();
  scrollPageTo(scrollRoot.scrollTop + rect.top - (window.innerHeight - rect.height) / 2, 300);
  flashTarget(row);
}

// One timer for all highlights, so an earlier click cannot end a later highlight early.
function flashTarget(element) {
  window.clearTimeout(flashTimer);
  highlight.querySelectorAll(".is-target").forEach((other) => other.classList.remove("is-target"));
  void element.offsetWidth;
  element.classList.add("is-target");
  flashTimer = window.setTimeout(() => element.classList.remove("is-target"), 1600);
}

// Without a length, the selection runs to the end of the JSON string starting at index.
function selectInput(index, length) {
  const text = input.value;
  let end = index + length;
  if (!length) {
    end = index + 1;
    while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
    end += 1;
  }
  input.focus({ preventScroll: true });
  input.setSelectionRange(index, end);
  const lineHeight = parseFloat(getComputedStyle(input).lineHeight) || 20;
  const line = text.slice(0, index).split("\n").length - 1;
  input.scrollTop = Math.max(0, line * lineHeight - input.clientHeight / 2);
  const rect = input.getBoundingClientRect();
  if (rect.top < 0 || rect.bottom > window.innerHeight) {
    window.scrollTo({ top: Math.max(0, scrollRoot.scrollTop + rect.top - 16) });
  }
}

function safeStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function paint(value) {
  if (compact || value === null || typeof value !== "object") {
    paintPlain(compact ? output.value : JSON.stringify(value));
    return;
  }
  clearHotBlock();
  highlight.replaceChildren(renderBlock(value, null, false));
  scheduleLayout();
}

function paintPlain(text) {
  clearHotBlock();
  const fragment = document.createDocumentFragment();
  for (const line of text.split("\n")) {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = highlightJson(line);
    fragment.append(row);
  }
  highlight.replaceChildren(fragment);
  scheduleLayout();
}

function renderBlock(value, prefix, comma) {
  const array = Array.isArray(value);
  const open = array ? "[" : "{";
  const close = array ? "]" : "}";
  const block = document.createElement("div");
  block.className = "block";
  blockValue.set(block, value);

  const guide = document.createElement("span");
  guide.className = "guide";
  guide.setAttribute("aria-hidden", "true");

  const head = document.createElement("div");
  head.className = "row head";
  if (prefix) head.append(prefix);
  head.append(twistButton(), textNode(open), textSpan("fold", ` … ${close}${comma ? "," : ""}`));

  const body = document.createElement("div");
  body.className = "body";
  const entries = array ? value.map((item) => [null, item]) : Object.entries(value);
  entries.forEach(([key, child], index) => {
    const last = index === entries.length - 1;
    const keyPrefix = key === null ? null : keySpan(key);
    body.append(renderValue(child, keyPrefix, !last));
  });

  const foot = document.createElement("div");
  foot.className = "row foot";
  foot.append(textSpan("punct", close + (comma ? "," : "")));

  block.append(guide, head, body, foot);
  return block;
}

function renderValue(value, prefix, comma) {
  if (value !== null && typeof value === "object") return renderBlock(value, prefix, comma);
  const row = document.createElement("div");
  row.className = "row";
  if (prefix) row.append(prefix);
  row.append(primitiveSpan(value));
  if (comma) row.append(textNode(","));
  return row;
}

function keySpan(key) {
  const span = document.createElement("span");
  span.append(textSpan("tok-key", JSON.stringify(key)), textNode(": "));
  return span;
}

function primitiveSpan(value) {
  if (typeof value === "string") return textSpan("tok-string", JSON.stringify(value));
  if (typeof value === "number") return textSpan("tok-number", JSON.stringify(value));
  if (typeof value === "boolean") return textSpan("tok-bool", String(value));
  return textSpan("tok-null", "null");
}

const twistIcon = document.createElement("div");
twistIcon.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 4.1h7.6L6 9.1z" fill="currentColor"/></svg>';

function twistButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "twist";
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("aria-label", "Collapse block");
  button.append(twistIcon.firstChild.cloneNode(true));
  return button;
}

function textSpan(className, text) {
  const span = document.createElement("span");
  if (className) span.className = className;
  span.textContent = text;
  return span;
}

function textNode(text) {
  return document.createTextNode(text);
}

function toggleUnformat() {
  compact = !compact;
  unformatButton.textContent = compact ? "Format" : "Unformat";
  unformatButton.setAttribute("aria-pressed", String(compact));
  render(input.value);
}

function toggleWrap() {
  const wrapped = wrapButton.getAttribute("aria-pressed") !== "true";
  wrapButton.setAttribute("aria-pressed", String(wrapped));
  editor.classList.toggle("is-wrap", wrapped);
  scheduleLayout();
}

function toggleRedact() {
  redactState.textContent = redactSwitch.checked ? "on" : "";
  render(input.value);
}

function onRedactSettings() {
  if (redactSwitch.checked) render(input.value);
}

function redactWordList() {
  const custom = redactWords.value
    .split(/[\s,;]+/)
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);
  const words = redactKeepDefaults.checked ? [...REDACT_DEFAULTS, ...custom] : custom;
  return [...new Set(words)];
}

function redactReplacementText() {
  return redactReplacement.value === "" ? REDACT_FALLBACK : redactReplacement.value;
}

// Empty while redaction is off. Any change to it rebuilds the view.
function redactSettingsKey() {
  if (!redactSwitch.checked) return "";
  return JSON.stringify([redactWordList(), redactExact.checked, redactReplacementText()]);
}

// Case-insensitive. Exact compares the whole key; otherwise the key only has to contain the word.
function redactRule() {
  const words = redactWordList();
  const exact = redactExact.checked;
  return (key) => {
    const name = key.toLowerCase();
    return words.some((word) => (exact ? name === word : name.includes(word)));
  };
}

// A matching key keeps its name. Under it every string, number, boolean and null becomes the
// replacement; objects and arrays keep their keys and items, so every line stays where it was.
// "__proto__" is defined, not assigned, so it stays an own key as JSON.parse made it.
function redactValue(root, rule) {
  const replacement = redactReplacementText();
  let count = 0;
  const visit = (value, hidden) => {
    if (value === null || typeof value !== "object") return hidden ? replacement : value;
    if (Array.isArray(value)) return value.map((item) => visit(item, hidden));
    const out = {};
    for (const key of Object.keys(value)) {
      const match = !hidden && rule(key);
      if (match) count += 1;
      const next = visit(value[key], hidden || match);
      Object.defineProperty(out, key, { value: next, enumerable: true, writable: true, configurable: true });
    }
    return out;
  };
  const value = visit(root, false);
  return { value, count };
}

function redactStatus(rule, shown) {
  if (!rule) return "";
  if (!shown.count) return " Redact: no key matched.";
  return ` Redacted the values of ${formatCount(shown.count, "key", "keys")}.`;
}

function clearMarks() {
  markedLines = new Set();
  markNames = new Map();
  renderMarks();
}

// Consecutive marked lines, as [first, last] pairs in order.
function markSpans() {
  const lines = [...markedLines].sort((a, b) => a - b);
  const spans = [];
  for (const line of lines) {
    const last = spans[spans.length - 1];
    if (last && line === last[1] + 1) last[1] = line;
    else spans.push([line, line]);
  }
  return spans;
}

// A span keeps its name when it grows, shrinks, or merges: it takes the name of the first
// earlier span that started inside it.
function carryMarkNames(spans) {
  const names = new Map();
  for (const [first, last] of spans) {
    let name = markNames.get(first);
    if (name === undefined) {
      for (const [start, value] of markNames) {
        if (start >= first && start <= last) {
          name = value;
          break;
        }
      }
    }
    if (name) names.set(first, name);
  }
  markNames = names;
}

function renderMarks() {
  const spans = markSpans();
  carryMarkNames(spans);
  markList.hidden = spans.length === 0;
  const items = spans.map(([first, last]) => {
    const item = document.createElement("li");
    item.className = "mark-span";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mark-line";
    button.dataset.line = String(first);
    button.textContent = first === last
      ? `line ${formatLine(first)}`
      : `lines ${formatLine(first)}–${formatLine(last)}`;
    const name = document.createElement("input");
    name.type = "text";
    name.className = "mark-name";
    name.dataset.start = String(first);
    name.value = markNames.get(first) || "";
    name.placeholder = "Name";
    name.spellcheck = false;
    name.autocomplete = "off";
    name.setAttribute("aria-label", `Name for ${button.textContent}`);
    item.append(button, name);
    return item;
  });
  markList.replaceChildren(...items);
  markCount.textContent = markedLines.size ? formatLine(markedLines.size) : "";
  marksEmpty.hidden = spans.length > 0;
  markClearButton.disabled = spans.length === 0;
}

function onMarkName(event) {
  const field = event.target.closest(".mark-name");
  if (!field) return;
  const start = Number(field.dataset.start);
  if (field.value) markNames.set(start, field.value);
  else markNames.delete(start);
}

function formattedLineCount() {
  return output.value ? output.value.split("\n").length : 0;
}

function invertMarks() {
  const total = formattedLineCount();
  const next = new Set();
  for (let line = 1; line <= total; line += 1) {
    if (!markedLines.has(line)) next.add(line);
  }
  markedLines = next;
  markNames = new Map();
  applyMarks();
}

// Gutter buttons and rows that are on screen; rows inside a collapsed block get theirs on the next layout.
function applyMarks() {
  for (const button of gutter.querySelectorAll(".gutter-line")) {
    const on = markedLines.has(Number(button.dataset.line));
    button.classList.toggle("is-marked", on);
    button.setAttribute("aria-pressed", String(on));
  }
  for (const entry of layoutRows) entry.row.classList.toggle("is-marked", markedLines.has(entry.line));
  renderMarks();
  drawMinimap();
}

function gutterLineButton(node) {
  const element = node && node.nodeType === 1 ? node : node && node.parentElement;
  return element && element.closest(".gutter-line");
}

function onGutterClick(event) {
  const button = gutterLineButton(event.target);
  if (!button) return;
  toggleMark(Number(button.dataset.line));
}

function onGutterHover(event) {
  const button = gutterLineButton(event.target);
  if (!button) return;
  const leaving = event.type === "mouseout";
  const next = gutterLineButton(event.relatedTarget);
  if (leaving) {
    if (next) return;
    setHoveredLine(0);
    return;
  }
  setHoveredLine(Number(button.dataset.line));
}

function setHoveredLine(line) {
  if (hoveredLine && hoveredLine !== line) {
    const previous = layoutRows.find((item) => item.line === hoveredLine);
    if (previous) previous.row.classList.remove("is-line-hover");
  }
  hoveredLine = line;
  if (!line) return;
  const entry = layoutRows.find((item) => item.line === line);
  if (entry) entry.row.classList.add("is-line-hover");
}

function onMarkClick(event) {
  const button = event.target.closest(".mark-line");
  if (!button) return;
  revealFormattedLine(Number(button.dataset.line));
}

function toggleMark(line) {
  const on = !markedLines.has(line);
  if (on) markedLines.add(line);
  else markedLines.delete(line);
  const button = gutter.querySelector(`.gutter-line[data-line="${line}"]`);
  if (button) {
    button.classList.toggle("is-marked", on);
    button.setAttribute("aria-pressed", String(on));
  }
  const entry = layoutRows.find((item) => item.line === line);
  if (entry) entry.row.classList.toggle("is-marked", on);
  renderMarks();
  drawMinimap();
}

function clearView() {
  clearHotBlock();
  clearMarks();
  gutter.replaceChildren();
  highlight.replaceChildren();
  const placeholder = document.createElement("div");
  placeholder.className = "placeholder";
  placeholder.textContent = "Formatted JSON will appear here";
  highlight.append(placeholder);
  output.value = "";
  scheduleLayout();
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

function onHighlightClick(event) {
  const twist = event.target.closest(".twist");
  if (twist) {
    event.preventDefault();
    event.stopPropagation();
    const block = twist.closest(".block");
    const collapsed = block.classList.toggle("is-collapsed");
    twist.setAttribute("aria-expanded", String(!collapsed));
    twist.setAttribute("aria-label", collapsed ? "Expand block" : "Collapse block");
    scheduleLayout();
    return;
  }

  if (!output.value) return;
  const block = event.target.closest(".block");
  if (!block) {
    copyText(output.value, null, event);
    return;
  }
  event.preventDefault();
  // The root's text is already output.value. Any other block is formatted from its value,
  // so a collapsed block still copies the whole subtree.
  const text = block.parentElement === highlight ? output.value : JSON.stringify(blockValue.get(block), null, 2);
  copyText(text, block, event);
}

function onHighlightMove(event) {
  const block = event.target.closest(".block");
  if (block === hotBlock) return;
  clearHotBlock();
  hotBlock = block;
  if (hotBlock) hotBlock.classList.add("is-hover");
}

function clearHotBlock() {
  if (!hotBlock) return;
  hotBlock.classList.remove("is-hover");
  hotBlock = null;
}

function copyText(text, mark, event) {
  if (!text) return;
  const point = typeof pointFromEvent === "function" ? pointFromEvent(event) : null;

  const write = navigator.clipboard && window.isSecureContext
    ? navigator.clipboard.writeText(text)
    : Promise.reject(new Error("copy failed"));

  write.then(() => showCopied(mark, point)).catch(() => {
    try {
      copyWithFallback(text);
      showCopied(mark, point);
    } catch {
      setStatus("Could not copy to clipboard.", "is-error");
    }
  });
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

function showCopied(mark, point) {
  clearCopiedMark();
  const target = mark || editor;
  target.classList.add("is-copied");
  if (target === editor) copyButton.classList.add("is-copied");
  copiedMark = target;
  const message = target === editor ? "Copied to clipboard" : "Copied block to clipboard";
  setStatus(`${message}.`, "is-ok", false);
  if (point && typeof showCopyTip === "function") showCopyTip(point.x, point.y, message);
  statusTimer = window.setTimeout(() => {
    clearCopiedMark();
    setStatus(baseStatus, baseKind);
  }, 1200);
}

function clearCopiedMark() {
  window.clearTimeout(statusTimer);
  if (copiedMark) copiedMark.classList.remove("is-copied");
  copyButton.classList.remove("is-copied");
  copiedMark = null;
}

// Only valid for text that JSON.parse has already accepted.
// Counts are ready immediately. Paths, line positions and the "replaced" check are built
// on first read, and every match is included.
function scanJson(text) {
  const scan = scanDocument(text);
  let sensitive = null;
  const sensitiveOf = () => {
    if (sensitive) return sensitive;
    const found = collectSensitive(text);
    const wanted = [];
    for (const item of found.items) {
      item.replacedBy = replacedBy(item.frame);
      wanted.push(item.start);
      if (item.replacedBy) wanted.push(item.replacedBy.index);
    }
    const places = locateAll(text, wanted);
    sensitive = {
      total: found.total,
      keys: found.items.map((item) => {
        const segments = frameSegments(item.frame);
        return {
          key: item.key,
          parts: item.parts,
          path: segmentsPath(segments),
          segments,
          overwritten: item.replacedBy
            ? { key: item.replacedBy.key, own: false, place: places.get(item.replacedBy.index) }
            : null,
          place: places.get(item.start),
        };
      }),
    };
    return sensitive;
  };
  Object.defineProperty(scan, "sensitiveKeys", { get: () => sensitiveOf().keys });
  Object.defineProperty(scan, "sensitiveTotal", { get: () => sensitiveOf().total });
  return scan;
}

function scanDocument(text) {
  const counts = {
    object: 0,
    array: 0,
    string: 0,
    integer: 0,
    float: 0,
    boolean: 0,
    null: 0,
  };
  let maxDepth = 0;
  let changedNumbers = 0;
  let notedNumbers = 0;
  let duplicateTotal = 0;
  let i = 0;
  const length = text.length;
  const stack = [];
  const changed = [];
  const noted = [];

  while (i < length) {
    const code = text.charCodeAt(i);

    if (code === 0x22) {
      const start = i;
      let escaped = false;
      i += 1;
      while (i < length) {
        const c = text.charCodeAt(i);
        if (c === 0x5c) {
          escaped = true;
          i += 2;
        } else if (c === 0x22) break;
        else i += 1;
      }
      i += 1;
      let next = i;
      while (next < length && isJsonSpace(text.charCodeAt(next))) next += 1;
      if (text.charCodeAt(next) === 0x3a) {
        const frame = stack[stack.length - 1];
        const key = escaped ? JSON.parse(text.slice(start, i)) : text.slice(start + 1, i - 1);
        frame.key = key;
        frame.keyStart = start;
        if (!frame.keys) frame.keys = new Map();
        const first = frame.keys.get(key);
        if (first === undefined) {
          frame.keys.set(key, start);
        } else {
          if (!frame.duplicates) frame.duplicates = new Map();
          let group = frame.duplicates.get(key);
          if (!group) {
            duplicateTotal += 1;
            group = { key, frame, count: 1, last: first };
            frame.duplicates.set(key, group);
          }
          group.count += 1;
          group.last = start;
        }
      } else {
        countValue(stack);
        counts.string += 1;
      }
      continue;
    }

    if (code === 0x7b || code === 0x5b) {
      const isArray = code === 0x5b;
      if (isArray) counts.array += 1;
      else counts.object += 1;
      const parent = countValue(stack);
      stack.push({
        isArray,
        index: -1,
        key: null,
        keyStart: -1,
        keys: null,
        duplicates: null,
        parent: parent || null,
        parentKeyStart: parent && !parent.isArray ? parent.keyStart : -1,
        segment: parent ? (parent.isArray ? parent.index : parent.key) : null,
      });
      if (stack.length > maxDepth) maxDepth = stack.length;
      i += 1;
      continue;
    }

    if (code === 0x7d || code === 0x5d) {
      stack.pop().keys = null;
      i += 1;
      continue;
    }

    if (code === 0x74) {
      countValue(stack);
      counts.boolean += 1;
      i += 4;
      continue;
    }

    if (code === 0x66) {
      countValue(stack);
      counts.boolean += 1;
      i += 5;
      continue;
    }

    if (code === 0x6e) {
      countValue(stack);
      counts.null += 1;
      i += 4;
      continue;
    }

    if (code === 0x2d || (code >= 0x30 && code <= 0x39)) {
      countValue(stack);
      const start = i;
      let isFloat = false;
      while (i < length) {
        const c = text.charCodeAt(i);
        if (c === 0x2e || c === 0x65 || c === 0x45) isFloat = true;
        else if (c !== 0x2b && c !== 0x2d && (c < 0x30 || c > 0x39)) break;
        i += 1;
      }
      counts[isFloat ? "float" : "integer"] += 1;
      if (isFloat || i - start > 15 || (code === 0x2d && text.charCodeAt(start + 1) === 0x30)) {
        const literal = text.slice(start, i);
        const printed = JSON.stringify(Number(literal));
        if (printed !== literal) {
          let list = null;
          let kind = "";
          if (!sameDecimal(literal, printed)) {
            changedNumbers += 1;
            list = changed;
          } else if (code === 0x2d && printed === "0") {
            notedNumbers += 1;
            list = noted;
            kind = "sign";
          } else if (!isFloat && printed.includes("e")) {
            notedNumbers += 1;
            list = noted;
            kind = "notation";
          }
          if (list) {
            const parent = stack[stack.length - 1] || null;
            list.push({
              literal,
              printed,
              start,
              isFloat,
              kind,
              frame: parent,
              last: parent ? (parent.isArray ? parent.index : parent.key) : null,
              keyStart: parent && !parent.isArray ? parent.keyStart : -1,
            });
          }
        }
      }
      continue;
    }

    i += 1;
  }

  const scan = {
    counts,
    maxDepth,
    changedNumbers,
    notedNumbers,
    duplicateTotal,
  };
  let findings = null;
  const findingsOf = () => {
    if (findings) return findings;
    const groups = collectDuplicateGroups(text);
    for (const group of groups) group.replacedBy = replacedBy(group.frame);
    for (const item of [...changed, ...noted]) {
      item.replacedBy = item.frame ? replacedBy(item.frame) : null;
      if (!item.replacedBy && item.keyStart >= 0 && valueReplaced(item.frame, item.last, item.keyStart)) {
        item.replacedBy = { key: item.last, index: item.frame.duplicates.get(item.last).last, own: true };
      }
    }

    const wanted = [];
    for (const item of [...changed, ...noted]) wanted.push(item.start);
    for (const item of [...groups, ...changed, ...noted]) {
      if (item.replacedBy) wanted.push(item.replacedBy.index);
    }
    for (const group of groups) {
      group.shown = shownPositions(group);
      for (let i = 0; i < group.shown.length; i += 1) wanted.push(group.shown[i]);
    }
    const places = locateAll(text, wanted);
    const replacement = (by) => (by ? { key: by.key, own: Boolean(by.own), place: places.get(by.index) } : null);
    const describeNumber = (item) => {
      const segments = item.frame ? frameSegments(item.frame) : [];
      return {
        literal: item.literal,
        printed: item.printed,
        isFloat: item.isFloat,
        kind: item.kind,
        path: item.frame ? segmentsPath([...segments, item.last]) : "$",
        segments,
        last: item.last,
        overwritten: replacement(item.replacedBy),
        place: places.get(item.start),
      };
    };
    findings = {
      changedNumberList: changed.map(describeNumber),
      notedNumberList: noted.map(describeNumber),
      duplicateKeys: groups.map((group) => {
        const segments = frameSegments(group.frame);
        return {
          key: group.key,
          path: segmentsPath(segments),
          segments,
          count: group.count,
          hidden: group.count - group.shown.length,
          overwritten: replacement(group.replacedBy),
          places: group.shown.map((index) => places.get(index)),
        };
      }),
    };
    return findings;
  };
  Object.defineProperty(scan, "changedNumberList", { get: () => findingsOf().changedNumberList });
  Object.defineProperty(scan, "notedNumberList", { get: () => findingsOf().notedNumberList });
  Object.defineProperty(scan, "duplicateKeys", { get: () => findingsOf().duplicateKeys });
  return scan;
}

// A second walk, and only when the duplicate warnings are actually read. The scan itself only
// counts them, so a large file stays cheap until its warnings are shown.
function collectDuplicateGroups(text) {
  const groups = [];
  const stack = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const code = text.charCodeAt(i);
    if (code === 0x22) {
      const start = i;
      let escaped = false;
      i += 1;
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 0x5c) {
          escaped = true;
          i += 2;
        } else if (c === 0x22) break;
        else i += 1;
      }
      const end = i;
      i += 1;
      let next = i;
      while (next < n && isJsonSpace(text.charCodeAt(next))) next += 1;
      const frame = stack[stack.length - 1];
      if (text.charCodeAt(next) === 0x3a && frame && !frame.isArray) {
        const key = escaped ? JSON.parse(text.slice(start, end + 1)) : text.slice(start + 1, end);
        if (!frame.keys) frame.keys = new Map();
        const first = frame.keys.get(key);
        if (first === undefined) frame.keys.set(key, start);
        else noteDuplicateGroup(groups, frame, key, first, start);
        frame.key = key;
        frame.keyStart = start;
      } else if (frame && frame.isArray) frame.index += 1;
      continue;
    }
    if (code === 0x7b || code === 0x5b) {
      const isArray = code === 0x5b;
      const parent = stack[stack.length - 1] || null;
      if (parent && parent.isArray) parent.index += 1;
      stack.push({
        isArray,
        index: -1,
        key: null,
        keyStart: -1,
        keys: null,
        duplicates: null,
        parent,
        parentKeyStart: parent && !parent.isArray ? parent.keyStart : -1,
        segment: parent ? (parent.isArray ? parent.index : parent.key) : null,
      });
      i += 1;
      continue;
    }
    if (code === 0x7d || code === 0x5d) {
      const frame = stack.pop();
      if (frame) frame.keys = null;
      i += 1;
      continue;
    }
    if (code === 0x2c || code === 0x3a || isJsonSpace(code)) {
      i += 1;
      continue;
    }
    const frame = stack[stack.length - 1];
    if (frame && frame.isArray) frame.index += 1;
    i += 1;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (
        c === 0x2c || c === 0x5d || c === 0x7d || c === 0x5b || c === 0x7b || c === 0x22 || isJsonSpace(c)
      ) break;
      i += 1;
    }
  }
  return groups;
}

function noteDuplicateGroup(groups, frame, key, first, start) {
  if (!frame.duplicates) frame.duplicates = new Map();
  let group = frame.duplicates.get(key);
  if (!group) {
    group = { key, frame, count: 1, first, last: first, positions: null };
    groups.push(group);
    frame.duplicates.set(key, group);
  }
  group.count += 1;
  const previous = group.last;
  group.last = start;
  if (group.positions) {
    if (group.positions.length < POSITION_LIST_LIMIT) group.positions.push(start);
  } else if (group.count > 2) {
    group.positions = [group.first, previous];
    if (group.positions.length < POSITION_LIST_LIMIT) group.positions.push(start);
  }
}

// When there are more positions than fit, the first ones and the last (kept) one are shown.
function shownPositions(group) {
  const positions = group.positions;
  if (!positions) return [group.first, group.last];
  if (group.count <= positions.length) return positions;
  return [...positions.slice(0, POSITION_LIST_LIMIT - 1), group.last];
}

function frameSegments(frame) {
  if (frame.segmentPath) return frame.segmentPath;
  if (!frame.parent) {
    frame.segmentPath = [];
    return frame.segmentPath;
  }
  const segments = frameSegments(frame.parent).slice();
  segments.push(frame.segment);
  frame.segmentPath = segments;
  return segments;
}

function segmentsPath(segments) {
  return "$" + segments.map(pathSegment).join("");
}

// True when the value under `key` (written at `keyStart`) is not the last copy of that key.
function valueReplaced(frame, key, keyStart) {
  const group = frame.duplicates ? frame.duplicates.get(key) : undefined;
  return group !== undefined && group.last !== keyStart;
}

// The outermost object or array around this one (or this one) that a later duplicate replaces:
// its key and where that later duplicate starts. Fixing an inner one alone would not bring it back.
function replacedBy(frame) {
  if (frame.replacedCached) return frame.replacedValue;
  let found = frame.parent ? replacedBy(frame.parent) : null;
  if (!found && frame.parent && !frame.parent.isArray && valueReplaced(frame.parent, frame.segment, frame.parentKeyStart)) {
    found = { key: frame.segment, index: frame.parent.duplicates.get(frame.segment).last };
  }
  frame.replacedCached = true;
  frame.replacedValue = found;
  return found;
}

function countValue(stack) {
  const parent = stack[stack.length - 1];
  if (parent && parent.isArray) parent.index += 1;
  return parent;
}

function pathSegment(segment) {
  if (typeof segment === "number") return `[${segment}]`;
  if (/^[A-Za-z_$][\w$]*$/.test(segment)) return `.${segment}`;
  return `[${JSON.stringify(segment)}]`;
}

// One pass over the text for all wanted positions; columns count code points.
function locateAll(text, wanted) {
  const places = new Map();
  const sorted = [...new Set(wanted)].sort((a, b) => a - b);
  let line = 1;
  let column = 1;
  let pos = 0;
  for (const index of sorted) {
    for (; pos < index; pos += 1) {
      const c = text.charCodeAt(pos);
      if (c === 0x0a) {
        line += 1;
        column = 1;
      } else if (c < 0xd800 || c > 0xdbff) column += 1;
    }
    places.set(index, { index, line, column });
  }
  return places;
}

function numberWarnings(changedNumberList, value, mode) {
  const spans = { lines: new WeakMap(), chars: new WeakMap() };
  const lines = changedNumberList.map((item) => {
    const stored = Number(item.literal);
    const isZero = /^-?[0.]*(?:[eE].*)?$/.test(item.literal);
    let problem;
    let shown = (printed) => ` and is shown as ${printed}`;
    if (!Number.isFinite(stored)) problem = "is outside the range of JavaScript numbers (about ±1.8e308)";
    else if (stored === 0 && !isZero) problem = "is too close to zero for a JavaScript number";
    else if (storesExactly(item.literal, stored)) {
      problem = "is stored exactly, but JavaScript writes it differently";
      shown = (printed) => `, as ${printed}, which is a different number`;
    } else if (!item.isFloat) {
      const rounded = exactDecimal(stored);
      problem = `is beyond ±9,007,199,254,740,991, so JavaScript rounds it to ${shortText(rounded, 60)}`;
      shown = rounded === item.printed ? null : (printed) => ` and writes it as ${printed}`;
    } else {
      problem = "has more digits than a JavaScript number can hold, so JavaScript rounds it";
      shown = (printed) => ` and writes it as ${printed}`;
    }
    return numberWarning(item, problem, value, mode, spans, shown);
  });
  return lines;
}

// Same value, different text: shown muted, and they do not make the status a warning.
function numberNotes(notedNumberList, value, mode) {
  const spans = { lines: new WeakMap(), chars: new WeakMap() };
  const lines = notedNumberList.map((item) => {
    const problem = item.kind === "sign"
      ? "keeps its value but loses the minus sign of zero"
      : "keeps its value but is written in exponent notation";
    return { ...numberWarning(item, problem, value, mode, spans), kind: "note", note: true };
  });
  return lines;
}

function numberWarning(item, problem, value, mode, spans, shown = (printed) => ` and is shown as ${printed}`) {
  const scope = item.path === "$" ? "" : shortPath([...item.segments, item.last], 80);
  const tail = scope ? ` (at ${scope})` : "";
  const warning = {
    kind: item.isFloat ? "float" : "integer",
    inputLine: item.place.line,
    position: item.place.index,
    key: shortText(item.literal, 60),
    after: ` ${problem}`,
    index: item.place.index,
    length: item.literal.length,
    line: 0,
  };
  if (item.overwritten) {
    warning.after += `. It is not in the formatted output, because ${replacedText(item.overwritten, [item.place.line])}${tail}.`;
    return warning;
  }
  if (mode === "raw") {
    warning.offset = item.place.index;
    warning.after += `; it is shown as written, because this JSON is too deep to convert${tail}.`;
    return warning;
  }
  if (shown) warning.after += shown(shortText(item.printed, 60));
  if (mode === "lines") {
    warning.line = formattedLine(value, item.segments, item.last, spans.lines);
    warning.after += `, on formatted line ${formatLine(warning.line)}`;
  } else {
    warning.offset = item.path === "$" ? 0 : compactOffset(value, item.segments, item.last, false, spans.chars);
  }
  warning.after += `${tail}.`;
  return warning;
}

// The formatted line is given only when the value is shown as indented blocks.
function duplicateWarnings(duplicateKeys, value, mode) {
  const spans = { lines: new WeakMap(), chars: new WeakMap() };
  const lines = duplicateKeys.map((item) => {
    const shared = new Set();
    const seen = new Set();
    for (const place of item.places) {
      if (seen.has(place.line)) shared.add(place.line);
      seen.add(place.line);
    }
    const places = item.places.map((place) =>
      shared.has(place.line) ? `${formatLine(place.line)} (column ${formatLine(place.column)})` : formatLine(place.line)
    );
    const last = places.pop();
    const where = item.hidden
      ? `${places.join(", ")}, … and ${last} (${formatLine(item.hidden)} more in between)`
      : `${places.join(", ")} and ${last}`;
    const scope = shortPath(item.segments, 80);
    const tail = scope ? ` (in ${scope})` : "";
    const warning = {
      kind: "duplicate",
      inputLine: item.places[1].line,
      position: item.places[1].index,
      before: "Key ",
      key: shortJson(item.key, 60),
      after: ` appears ${formatLine(item.count)} times in one object, on input lines ${where}.`,
      index: item.places[item.places.length - 1].index,
      line: 0,
    };
    if (item.overwritten) {
      warning.after += ` Not in the formatted output, because ${replacedText(item.overwritten, item.places.map((place) => place.line))}${tail}.`;
      return warning;
    }
    warning.after += ` Kept: the last value, ${describeValue(childAt(value, item.segments, item.key))}`;
    if (mode === "lines") {
      warning.line = formattedLine(value, item.segments, item.key, spans.lines);
      warning.after += `, on formatted line ${formatLine(warning.line)}`;
    } else if (mode === "compact") {
      warning.offset = compactOffset(value, item.segments, item.key, true, spans.chars);
    } else {
      warning.offset = warning.index;
    }
    warning.after += `${tail}.`;
    return warning;
  });
  return lines;
}

// Names are collected apart from the main scan. The frame walk stops once every listed name
// has its object and no watched object is still open, so a long tail is not walked twice.
function collectSensitive(text) {
  const items = [];
  let total = 0;
  const n = text.length;
  for (let i = 0; i < n; i += 1) {
    if (text.charCodeAt(i) !== 0x22) continue;
    const start = i;
    i += 1;
    let escaped = false;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x5c) {
        escaped = true;
        i += 2;
      } else if (c === 0x22) break;
      else i += 1;
    }
    const end = i;
    const content = end - (start + 1);
    i += 1;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c !== 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09) break;
      i += 1;
    }
    if (text.charCodeAt(i) !== 0x3a) {
      i = end;
      continue;
    }
    if (!escaped && content === 2
      && (text.charCodeAt(start + 1) | 32) === 0x69
      && (text.charCodeAt(start + 2) | 32) === 0x64) {
      total += 1;
      items.push({ key: text.slice(start + 1, end), parts: ["id"], start, frame: null, keyStart: start });
      continue;
    }
    if (!escaped && content < 3) continue;
    const key = escaped ? JSON.parse(text.slice(start, end + 1)) : text.slice(start + 1, end);
    const parts = sensitiveParts(key);
    if (!parts) continue;
    total += 1;
    items.push({ key, parts, start, frame: null, keyStart: start });
  }
  if (items.length) assignSensitiveFrames(text, items);
  return { items, total };
}

function assignSensitiveFrames(text, items) {
  const stack = [];
  let nextItem = 0;
  let watchedObjects = 0;
  const n = text.length;
  for (let i = 0; i < n; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x22) {
      const start = i;
      let escaped = false;
      i += 1;
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 0x5c) {
          escaped = true;
          i += 2;
        } else if (c === 0x22) break;
        else i += 1;
      }
      const end = i;
      let next = end + 1;
      while (next < n && isJsonSpace(text.charCodeAt(next))) next += 1;
      const frame = stack[stack.length - 1];
      if (text.charCodeAt(next) === 0x3a && frame && !frame.isArray) {
        frame.rawStart = start;
        frame.rawEnd = end;
        frame.rawEscaped = escaped;
        frame.key = null;
        frame.keyStart = start;
        if (frame.watched) noteSensitiveDuplicate(frame, readSensitiveKey(text, frame), start);
        if (nextItem < items.length && items[nextItem].start === start) {
          items[nextItem].frame = frame;
          nextItem += 1;
          for (let f = frame; f; f = f.parent) {
            if (f.watched) continue;
            f.watched = true;
            if (!f.isArray) {
              watchedObjects += 1;
              if (f.rawStart !== undefined) noteSensitiveDuplicate(f, readSensitiveKey(text, f), f.keyStart);
            }
          }
        }
        i = next;
      } else if (frame && frame.isArray) frame.index += 1;
      if (nextItem === items.length && watchedObjects === 0) return;
      continue;
    }
    if (code === 0x7b || code === 0x5b) {
      const isArray = code === 0x5b;
      const parent = stack[stack.length - 1] || null;
      if (parent && parent.isArray) parent.index += 1;
      if (parent && !parent.isArray && parent.rawStart !== undefined) readSensitiveKey(text, parent);
      stack.push({
        isArray,
        index: -1,
        key: null,
        keyStart: -1,
        duplicates: null,
        watched: false,
        parent,
        parentKeyStart: parent && !parent.isArray ? parent.keyStart : -1,
        segment: parent ? (parent.isArray ? parent.index : parent.key) : null,
      });
      continue;
    }
    if (code === 0x7d || code === 0x5d) {
      const frame = stack.pop();
      if (frame && frame.watched && !frame.isArray) watchedObjects -= 1;
      if (nextItem === items.length && watchedObjects === 0) return;
      continue;
    }
    if (code === 0x2c || isJsonSpace(code)) continue;
    const frame = stack[stack.length - 1];
    if (frame && frame.isArray) frame.index += 1;
    while (i + 1 < n) {
      const c = text.charCodeAt(i + 1);
      if (c === 0x2c || c === 0x5d || c === 0x7d || isJsonSpace(c)) break;
      i += 1;
    }
  }
}

function readSensitiveKey(text, frame) {
  if (frame.key !== null) return frame.key;
  frame.key = frame.rawEscaped
    ? JSON.parse(text.slice(frame.rawStart, frame.rawEnd + 1))
    : text.slice(frame.rawStart + 1, frame.rawEnd);
  return frame.key;
}

function noteSensitiveDuplicate(frame, key, start) {
  if (!frame.duplicates) frame.duplicates = new Map();
  const group = frame.duplicates.get(key);
  if (!group) frame.duplicates.set(key, { last: start });
  else group.last = start;
}

// Case fold is ASCII A–Z only: the marks themselves are lowercase ASCII.
function sensitiveParts(key) {
  const found = [];
  for (let p = 0; p < SENSITIVE_PARTS.length; p += 1) {
    if (keyHasPart(key, SENSITIVE_PARTS[p])) found.push(SENSITIVE_PARTS[p]);
  }
  return found.length ? found : null;
}

function keyHasPart(key, part) {
  const n = key.length;
  const m = part.length;
  if (n < m) return false;
  for (let i = 0; i <= n - m; i += 1) {
    let ok = true;
    for (let j = 0; j < m; j += 1) {
      let c = key.charCodeAt(i + j);
      if (c >= 0x41 && c <= 0x5a) c += 0x20;
      if (c !== part.charCodeAt(j)) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function sensitiveWarnings(sensitiveKeys, value, mode) {
  const spans = { lines: new WeakMap(), chars: new WeakMap() };
  return sensitiveKeys.map((item) => {
    const names = item.parts.map((part) => `"${part}"`);
    const quoted = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
    const scope = item.path === "$" ? "" : shortPath([...item.segments, item.key], 80);
    const tail = scope ? ` (at ${scope})` : "";
    const warning = {
      kind: "sensitive",
      inputLine: item.place.line,
      position: item.place.index,
      before: "Key ",
      key: shortJson(item.key, 60),
      after: ` may hold sensitive data because its name contains ${quoted}`,
      index: item.place.index,
      line: 0,
    };
    if (item.overwritten) {
      warning.after += `. Not in the formatted output, because ${replacedText(item.overwritten, [item.place.line])}${tail}.`;
      return warning;
    }
    if (mode === "raw") {
      warning.offset = item.place.index;
      warning.after += `; it is shown as written, because this JSON is too deep to convert${tail}.`;
      return warning;
    }
    if (mode === "lines") {
      warning.line = formattedLine(value, item.segments, item.key, spans.lines);
      warning.after += `, on formatted line ${formatLine(warning.line)}`;
    } else {
      warning.offset = compactOffset(value, item.segments, item.key, true, spans.chars);
    }
    warning.after += `${tail}.`;
    return warning;
  });
}

// Line numbers follow the block view, where an empty object or array takes two lines.
function formattedLine(root, segments, key, spans) {
  let line = 1;
  let node = root;
  for (const segment of [...segments, key]) {
    line += 1;
    if (Array.isArray(node)) {
      for (let index = 0; index < segment; index += 1) line += lineSpan(node[index], spans);
    } else {
      for (const name of Object.keys(node)) {
        if (name === segment) break;
        line += lineSpan(node[name], spans);
      }
    }
    node = node[segment];
  }
  return line;
}

// Offset in JSON.stringify(root) of the value at segments + last, or of its key when asKey is set.
function compactOffset(root, segments, last, asKey, chars) {
  const path = [...segments, last];
  let offset = 0;
  let node = root;
  path.forEach((segment, depth) => {
    offset += 1;
    if (Array.isArray(node)) {
      for (let index = 0; index < segment; index += 1) offset += charSpan(node[index], chars) + 1;
    } else {
      for (const name of Object.keys(node)) {
        if (name === segment) break;
        offset += JSON.stringify(name).length + 1 + charSpan(node[name], chars) + 1;
      }
      if (!asKey || depth < path.length - 1) offset += JSON.stringify(segment).length + 1;
    }
    node = node[segment];
  });
  return offset;
}

function charSpan(value, chars) {
  if (value === null || typeof value !== "object") return JSON.stringify(value).length;
  let span = chars.get(value);
  if (span === undefined) {
    span = JSON.stringify(value).length;
    chars.set(value, span);
  }
  return span;
}

function childAt(root, segments, key) {
  let node = root;
  for (const segment of segments) node = node[segment];
  return node[key];
}

function describeValue(value) {
  if (Array.isArray(value)) return value.length ? "an array" : "an empty array";
  if (value !== null && typeof value === "object") return Object.keys(value).length ? "an object" : "an empty object";
  return typeof value === "string" ? shortJson(value, 60) : shortText(JSON.stringify(value), 60);
}

// The column is given when the later duplicate is on a line the warning already names.
function replacedText(by, lines) {
  const key = shortJson(by.key, 60);
  const line = formatLine(by.place.line);
  const where = lines.includes(by.place.line) ? `${line} (column ${formatLine(by.place.column)})` : line;
  return by.own
    ? `a later ${key} on input line ${where} replaces it`
    : `it is inside ${key}, which a later ${key} on input line ${where} replaces`;
}

// No double has more than 767 significant digits, so a longer literal cannot be exact.
function storesExactly(literal, stored) {
  const canonical = canonicalDecimal(literal);
  if (canonical === null || canonical.replace(/^-/, "").split("e")[0].length > 767) return false;
  return canonicalDecimal(exactDecimal(stored)) === canonical;
}

// The exact decimal value of a finite double: mantissa × 2^exponent, written out in full.
function exactDecimal(number) {
  if (number === 0) return "0";
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, number);
  const bits = view.getBigUint64(0);
  const sign = bits >> 63n ? "-" : "";
  const biased = Number((bits >> 52n) & 0x7ffn);
  let mantissa = bits & ((1n << 52n) - 1n);
  if (biased !== 0) mantissa |= 1n << 52n;
  const exponent = biased === 0 ? -1074 : biased - 1075;
  if (exponent >= 0) return sign + (mantissa << BigInt(exponent)).toString();
  const digits = (mantissa * 5n ** BigInt(-exponent)).toString().padStart(1 - exponent, "0");
  const point = digits.length + exponent;
  const fraction = digits.slice(point).replace(/0+$/, "");
  return sign + digits.slice(0, point) + (fraction ? `.${fraction}` : "");
}

function formatLine(number) {
  return number.toLocaleString("en-US");
}

function lineSpan(value, spans) {
  if (value === null || typeof value !== "object") return 1;
  let span = spans.get(value);
  if (span !== undefined) return span;
  span = 2;
  for (const child of Array.isArray(value) ? value : Object.values(value)) span += lineSpan(child, spans);
  spans.set(value, span);
  return span;
}

// Shortening counts and cuts visible characters (grapheme clusters), so it never splits an emoji,
// a flag or a letter with its accent.
function shortText(text, max) {
  if (text.length <= max) return text;
  const half = Math.floor((max - 1) / 2);
  const head = headGraphemes(text, half);
  const tail = tailGraphemes(text, half);
  if (head.length + tail.length >= text.length) return text;
  return `${head}…${tail}`;
}

// Cuts the decoded string and encodes both ends, so an escape sequence is never cut.
function shortJson(string, max) {
  if (string.length + 2 <= max) {
    const encoded = JSON.stringify(string);
    if (encoded.length <= max) return encoded;
  }
  const half = Math.floor((max - 3) / 2);
  const head = headGraphemes(string, half);
  const tail = tailGraphemes(string, half);
  if (head.length + tail.length >= string.length) return JSON.stringify(string);
  return `${JSON.stringify(head).slice(0, -1)}…${JSON.stringify(tail).slice(1)}`;
}

// Keeps whole path segments from both ends; "$" and the leading dot are left out.
function shortPath(segments, max) {
  const parts = segments.map((segment) =>
    typeof segment === "string" && segment.length > max / 2 && !/^[A-Za-z_$][\w$]*$/.test(segment)
      ? `[${shortJson(segment, Math.floor(max / 2))}]`
      : pathSegment(segment)
  );
  const join = (list) => list.join("").replace(/^\./, "");
  const full = join(parts);
  if (full.length <= max || parts.length < 3) return parts.length < 3 ? shortText(full, max) : full;
  const head = [parts[0]];
  const tail = [parts[parts.length - 1]];
  let used = head[0].length + tail[0].length + 2;
  for (let front = 1, back = parts.length - 2; front <= back; ) {
    const next = head.length <= tail.length ? parts[front] : parts[back];
    if (used + next.length > max) break;
    used += next.length;
    if (head.length <= tail.length) head.push(parts[front++]);
    else tail.unshift(parts[back--]);
  }
  return shortText(`${join(head)}.…${join(tail)}`, max);
}

const graphemeSegmenter =
  typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function graphemes(text) {
  if (!graphemeSegmenter) return Array.from(text);
  return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
}

// Only a window at the start is segmented; it grows until it holds one more cluster than needed,
// because the last cluster in the window may be cut by the window edge. The edge must not split a
// surrogate pair: half an emoji would end the cluster before it too early.
function headGraphemes(text, count) {
  for (let size = count * 4; ; size *= 4) {
    const end = size < text.length && (text.charCodeAt(size) & 0xfc00) === 0xdc00 ? size + 1 : size;
    const parts = graphemes(text.slice(0, end));
    if (parts.length > count || end >= text.length) return parts.slice(0, count).join("");
  }
}

// Same from the end. Clusters are decided by looking left (joined emoji, flag pairs), so the window
// must start where a cluster certainly starts; otherwise the whole text is segmented.
function tailGraphemes(text, count) {
  for (let size = count * 4; ; size *= 4) {
    let start = Math.max(0, text.length - size);
    while (start > 0 && !isClusterStart(text, start)) start -= 1;
    const parts = graphemes(text.slice(start));
    if (parts.length >= count || start === 0) return parts.slice(-count).join("");
  }
}

// A cluster certainly starts here when the next character never attaches to the one before and the
// one before never attaches to the next. Flag letters pair up, so an even count must precede.
// Unsure cases answer false, which only makes the window larger.
function isClusterStart(text, index) {
  const code = text.charCodeAt(index);
  if ((code & 0xfc00) === 0xdc00 && (text.charCodeAt(index - 1) & 0xfc00) === 0xd800) return false;
  let start = index - 1;
  if ((text.charCodeAt(start) & 0xfc00) === 0xdc00 && start > 0 && (text.charCodeAt(start - 1) & 0xfc00) === 0xd800) start -= 1;
  const before = text.codePointAt(start);
  const next = text.codePointAt(index);
  if (before === 0x0d && next === 0x0a) return false;
  if (CLUSTER_EXTEND.test(String.fromCodePoint(next))) return false;
  if (isRegionalIndicator(before) && isRegionalIndicator(next)) {
    let count = 0;
    for (let at = index - 2; at >= 0 && isRegionalIndicator(text.codePointAt(at)); at -= 2) count += 1;
    return count % 2 === 0;
  }
  return !CLUSTER_GLUE.test(String.fromCodePoint(before));
}

function isRegionalIndicator(code) {
  return code >= 0x1f1e6 && code <= 0x1f1ff;
}

const CLUSTER_EXTEND = /[\p{M}\u0e33\u0eb3\u200c\u200d\uff9e\uff9f\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]/u;
const CLUSTER_GLUE = /[\p{M}\p{Cf}\u0600-\u0605\u06dd\u070f\u0890\u0891\u08e2\u0d4e\u1100-\u11ff\ua960-\ua97f\uac00-\ud7a3\ud7b0-\ud7ff\u{110bd}\u{110cd}\u{111c2}\u{111c3}\u{1193f}\u{11941}\u{11a3a}\u{11a84}-\u{11a89}\u{11d46}\u{11f02}]/u;

function isJsonSpace(code) {
  return code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09;
}

function isJsonSpaceOnly(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (!isJsonSpace(text.charCodeAt(i))) return false;
  }
  return true;
}

function sameDecimal(a, b) {
  const left = canonicalDecimal(a);
  const right = canonicalDecimal(b);
  return left !== null && left === right;
}

function canonicalDecimal(literal) {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
  if (!match) return null;
  const [, sign, whole, fraction = "", exponent = "0"] = match;
  let digits = (whole + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  let scale = BigInt(exponent) - BigInt(fraction.length);
  const trimmed = digits.replace(/0+$/, "");
  scale += BigInt(digits.length - trimmed.length);
  digits = trimmed;
  return `${sign}${digits}e${scale}`;
}

function utf8Bytes(text) {
  return new TextEncoder().encode(text).length;
}

// The visible form is measured from the string just built. The other form is stringified once
// and kept until the text changes. Above the block limit the indented string is not built,
// and a raw view is the input itself, so it adds no second number.
function rememberOutputSizes(cache) {
  if (cache.outputSizes) return cache.outputSizes;
  const sizes = { formatted: null, oneLine: null };
  if (cache.scan.maxDepth > BLOCK_DEPTH_LIMIT) {
    if (cache.plain != null) sizes.oneLine = utf8Bytes(cache.plain);
  } else {
    const value = cache.shown ? cache.shown.value : cache.value;
    const oneLine = JSON.stringify(value);
    if (output.value === oneLine) {
      sizes.oneLine = utf8Bytes(oneLine);
      sizes.formatted = utf8Bytes(JSON.stringify(value, null, 2));
    } else {
      sizes.formatted = utf8Bytes(output.value);
      sizes.oneLine = utf8Bytes(oneLine);
    }
  }
  cache.outputSizes = sizes;
  return sizes;
}

function setStats(bytes, counts, sizes) {
  if (bytes == null) {
    stats.replaceChildren();
    return;
  }

  const size = [["Input", formatCount(bytes, "byte", "bytes")]];
  if (sizes && sizes.formatted != null) size.push(["Formatted", formatCount(sizes.formatted, "byte", "bytes")]);
  if (sizes && sizes.oneLine != null) size.push(["One line", formatCount(sizes.oneLine, "byte", "bytes")]);
  const tables = [statsTable("Size", "stats-size", size)];
  if (counts) {
    tables.push(
      statsTable("Value types", "stats-types", [
        ["Objects", formatLine(counts.object)],
        ["Arrays", formatLine(counts.array)],
        ["Strings", formatLine(counts.string)],
        ["Integers", formatLine(counts.integer)],
        ["Floats", formatLine(counts.float)],
        ["Booleans", formatLine(counts.boolean)],
        ["Nulls", formatLine(counts.null)],
      ])
    );
  }
  stats.replaceChildren(...tables);
}

// One column per entry: the label in the head row, its value under it.
function statsTable(caption, className, entries) {
  const table = document.createElement("table");
  table.className = `stats-table ${className}`;
  const title = document.createElement("caption");
  title.textContent = caption;
  const head = document.createElement("tr");
  const body = document.createElement("tr");
  for (const [label, value] of entries) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    const td = document.createElement("td");
    td.textContent = value;
    head.append(th);
    body.append(td);
  }
  const thead = document.createElement("thead");
  thead.append(head);
  const tbody = document.createElement("tbody");
  tbody.append(body);
  table.append(title, thead, tbody);
  return table;
}

function formatCount(count, singular, plural) {
  const label = count === 1 ? singular : plural;
  return `${count.toLocaleString("en-US")} ${label}`;
}

// Each CRLF pair the textarea turns into LF is one byte. Counted from the clipboard, not from
// the lines now in the box, so an LF file is left unchanged.
function notePastedLineEndings(event) {
  const data = event.clipboardData;
  const pasted = data ? data.getData("text/plain") : "";
  const lost = pasted ? (pasted.match(/\r\n/g) || []).length : 0;
  crlfNote = lost
    ? ` Pasted text used CRLF line endings, so it is ${formatCount(lost, "byte", "bytes")} shorter here.`
    : "";
  crlfFromPaste = lost > 0;
}

function setStatus(message, kind, remember = true) {
  if (remember && crlfNote && !message.endsWith(crlfNote)) message += crlfNote;
  if (remember) {
    baseStatus = message;
    baseKind = kind;
  }
  status.textContent = message;
  status.classList.remove("is-error", "is-ok", "is-warn");
  if (kind) status.classList.add(kind);
}

function syncScrollButton() {
  toTop.classList.toggle("is-visible", scrollRoot.scrollTop > 120);
}

function scrollToTop(duration) {
  scrollPageTo(0, duration);
}

function scrollPageTo(target, duration) {
  animateScroll(scrollRoot, "scrollTop", target, duration, syncScrollButton);
}

// The user's own wheel, touch, key or press stops every running animation, so the next frame
// does not pull the page back. A click starts its animation after its own press, so it keeps it.
function stopScrollAnimations() {
  for (const runs of activeScrollRuns) {
    for (const prop of Object.keys(runs)) runs[prop] += 1;
  }
  activeScrollRuns.clear();
}

// A newer animation of the same element and axis cancels the running one.
function animateScroll(element, prop, target, duration, done = () => {}) {
  const max = prop === "scrollTop"
    ? element.scrollHeight - element.clientHeight
    : element.scrollWidth - element.clientWidth;
  const start = element[prop];
  const end = Math.min(Math.max(0, max), Math.max(0, target));
  if (!scrollRuns.has(element)) scrollRuns.set(element, {});
  const runs = scrollRuns.get(element);
  const run = (runs[prop] || 0) + 1;
  runs[prop] = run;
  if (end === start) return;

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    element[prop] = end;
    done();
    return;
  }

  const started = performance.now();
  activeScrollRuns.add(runs);

  function frame(now) {
    if (runs[prop] !== run) return;
    const progress = Math.min(1, (now - started) / duration);
    const eased = 1 - (1 - progress) ** 3;
    element[prop] = start + (end - start) * eased;
    if (progress < 1) requestAnimationFrame(frame);
    else done();
  }

  requestAnimationFrame(frame);
}

function onPageScroll() {
  syncScrollButton();
  positionMinimap();
}

// Several requests in one frame (resize, observer, clicks) become one sync.
function scheduleLayout() {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => {
    layoutQueued = false;
    syncLayout();
  });
}

function syncLayout() {
  syncGutter();
  syncMinimap();
  const box = editor.getBoundingClientRect();
  syncedSize = `${box.width}x${box.height}`;
}

// The editor resizes itself when the gutter or minimap changes; that size is already synced.
function onEditorResize(entries) {
  const box = entries[entries.length - 1].borderBoxSize?.[0];
  if (box && `${box.inlineSize}x${box.blockSize}` === syncedSize) return;
  syncLayout();
}

// Without wrapping every row is one 20px line, so the gutter buttons are not measured.
// With wrapping, all heights are read first (one layout) and then written at once.
// The gutter width is set before measuring, so writing the numbers does not rewrap the rows.
// The rows it numbers are kept for the minimap; with wrapping they carry their measured box.
function syncGutter() {
  const rows = numberedRows();
  layoutRows = rows;
  const last = rows.length ? rows[rows.length - 1].line : 0;
  gutter.style.setProperty("--digits", String(Math.max(3, String(last).length)));
  const wrapped = editor.classList.contains("is-wrap");
  if (wrapped) {
    const origin = highlight.getBoundingClientRect().top;
    for (const entry of rows) {
      const box = entry.row.getBoundingClientRect();
      entry.top = box.top - origin;
      entry.height = box.height;
    }
  }
  const fragment = document.createDocumentFragment();
  for (const entry of rows) {
    const marked = markedLines.has(entry.line);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "gutter-line";
    button.tabIndex = -1;
    button.dataset.line = String(entry.line);
    button.textContent = String(entry.line);
    button.setAttribute("aria-pressed", String(marked));
    if (marked) button.classList.add("is-marked");
    if (wrapped) button.style.height = `${entry.height}px`;
    entry.row.classList.toggle("is-marked", marked);
    entry.row.classList.toggle("is-line-hover", entry.line === hoveredLine);
    fragment.append(button);
  }
  gutter.replaceChildren(fragment);
}

// Every row in order with its real line number and nesting depth; rows inside a collapsed block
// are left out.
function numberedRows() {
  const rows = [];
  let line = 0;
  const visit = (parent, visible, depth) => {
    for (const node of parent.children) {
      if (node.classList.contains("row")) {
        line += 1;
        if (visible) rows.push({ row: node, line, depth });
      } else if (node.classList.contains("block")) {
        const open = !node.classList.contains("is-collapsed");
        for (const part of node.children) {
          if (part.classList.contains("head")) {
            line += 1;
            if (visible) rows.push({ row: part, line, depth });
          } else if (part.classList.contains("body")) {
            visit(part, visible && open, depth + 1);
          } else if (part.classList.contains("foot")) {
            line += 1;
            if (visible && open) rows.push({ row: part, line, depth });
          }
        }
      }
    }
  };
  visit(highlight, true, 0);
  return rows;
}

function jsonScroll() {
  const rect = editor.getBoundingClientRect();
  const height = Math.max(editor.offsetHeight, 1);
  const view = window.innerHeight;
  const maxScroll = Math.max(0, height - view);
  const scrolled = Math.min(maxScroll, Math.max(0, -rect.top));
  return { height, view, maxScroll, scrolled };
}

function syncMinimap() {
  const contentH = Math.max(highlight.offsetHeight, 1);
  const frame = Math.max(48, Math.min(window.innerHeight - 16, contentH));
  minimap.style.height = `${frame}px`;
  minimapRows = layoutRows.map((entry) => ({ ...entry, runs: tokenRuns(entry.row) }));
  drawMinimap();
  positionMinimap();
}

// Each row as runs of [color variable, character count], in the order they are shown.
// Collapse buttons have no text; the "… }" of a head row only shows while its block is collapsed.
function tokenRuns(row) {
  const runs = [];
  const visit = (node, color) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const length = Array.from(child.data).length;
        if (!length) continue;
        const lastRun = runs[runs.length - 1];
        if (lastRun && lastRun[0] === color) lastRun[1] += length;
        else runs.push([color, length]);
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.classList.contains("twist")) continue;
        if (child.classList.contains("fold") && !row.parentElement.classList.contains("is-collapsed")) continue;
        visit(child, TOKEN_COLORS[child.classList[0]] || color);
      }
    }
  };
  visit(row, "--code");
  return runs;
}

// The canvas uses the same scale and offsets as the formatted view, so a row is drawn exactly
// where the viewport box says it is. Rows narrower than a pixel blend, so dense parts look darker.
function drawMinimap() {
  const context = minimapContent.getContext("2d");
  if (!context) return;
  const ratio = window.devicePixelRatio || 1;
  const width = minimap.clientWidth;
  const height = minimap.clientHeight;
  minimapContent.width = Math.max(1, Math.round(width * ratio));
  minimapContent.height = Math.max(1, Math.round(height * ratio));
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  if (!minimapRows.length) return;

  const view = getComputedStyle(highlight);
  const padTop = parseFloat(view.paddingTop) || 0;
  const padLeft = parseFloat(view.paddingLeft) || 0;
  const lineHeight = parseFloat(view.lineHeight) || 20;
  const body = highlight.querySelector(".body");
  const indent = body ? parseFloat(getComputedStyle(body).paddingLeft) || 0 : 0;
  context.font = `${view.fontSize} ${view.fontFamily}`;
  const charWidth = context.measureText("0").width || 7.8;
  const wrapped = editor.classList.contains("is-wrap");
  const textWidth = highlight.clientWidth - padLeft - (parseFloat(view.paddingRight) || 0);

  const root = getComputedStyle(document.documentElement);
  const colors = {};
  for (const name of new Set(Object.values(TOKEN_COLORS)).add("--code")) {
    colors[name] = root.getPropertyValue(name).trim() || view.color;
  }

  const scale = mapScale();
  const bar = lineHeight * 0.6;
  context.globalAlpha = 0.85;
  minimapRows.forEach((entry, index) => {
    const measured = wrapped && entry.top !== undefined;
    const top = measured ? entry.top : padTop + index * lineHeight;
    const lines = measured ? Math.max(1, Math.round(entry.height / lineHeight)) : 1;
    const left = padLeft + entry.depth * indent;
    const columns = measured ? Math.max(1, Math.floor((textWidth - entry.depth * indent) / charWidth)) : Infinity;
    let line = 0;
    let column = 0;
    for (const [color, count] of entry.runs) {
      context.fillStyle = colors[color];
      let rest = count;
      while (rest > 0) {
        const take = Math.min(rest, columns - column);
        const y = top + Math.min(line, lines - 1) * lineHeight + (lineHeight - bar) / 2;
        context.fillRect((left + column * charWidth) * scale, y * scale, take * charWidth * scale, bar * scale);
        rest -= take;
        column += take;
        if (column >= columns) {
          line += 1;
          column = 0;
        }
      }
    }
  });
  if (!markedLines.size) return;
  const mark = root.getPropertyValue("--number").trim() || view.color;
  context.globalAlpha = 0.9;
  context.fillStyle = mark;
  minimapRows.forEach((entry, index) => {
    if (!markedLines.has(entry.line)) return;
    const measured = wrapped && entry.top !== undefined;
    const top = measured ? entry.top : padTop + index * lineHeight;
    const y = top * scale + (lineHeight * scale) / 2;
    context.beginPath();
    context.arc(6, y, 3, 0, Math.PI * 2);
    context.fill();
  });
}

function mapScale() {
  const contentH = Math.max(highlight.offsetHeight, 1);
  const contentW = Math.max(highlight.scrollWidth, 1);
  const mapH = Math.max(minimap.clientHeight, 1);
  const mapW = Math.max(minimap.clientWidth, 1);
  const containWidth = compact && !editor.classList.contains("is-wrap");
  const scaleY = mapH / contentH;
  return containWidth
    ? Math.min(MINIMAP_SCALE, scaleY, mapW / contentW)
    : Math.min(MINIMAP_SCALE, scaleY);
}

function minimapThumb() {
  const scale = mapScale();
  const contentH = Math.max(highlight.offsetHeight, 1);
  const { view, maxScroll, scrolled, height } = jsonScroll();
  const trackH = contentH * scale;
  const thumbH = Math.min(trackH, Math.max(14, (Math.min(view, height) / contentH) * trackH));
  const maxTop = Math.max(0, trackH - thumbH);
  const top = maxScroll === 0 ? 0 : (scrolled / maxScroll) * maxTop;
  return { contentH, trackH, thumbH, maxTop, top, maxScroll, scrolled, view, height, scale };
}

function positionMinimap() {
  const { thumbH, top, maxScroll, scrolled } = minimapThumb();
  minimapViewport.style.height = `${thumbH}px`;
  minimapViewport.style.transform = `translateY(${top}px)`;
  const value = maxScroll === 0 ? 0 : Math.round((scrolled / maxScroll) * 100);
  minimap.setAttribute("aria-valuenow", String(value));
  minimap.setAttribute("aria-valuemax", "100");
}

function editorPageTop() {
  return scrollRoot.scrollTop + editor.getBoundingClientRect().top;
}

function scrollEditorTo(scrolled) {
  const { maxScroll } = jsonScroll();
  const top = editorPageTop();
  const next = Math.min(maxScroll, Math.max(0, scrolled));
  scrollRoot.scrollTop = Math.min(top + maxScroll, Math.max(0, top + next));
}

// Click outside the focused thumb: bring that content into view (centered).
function seekMinimap(clientY) {
  const rect = minimap.getBoundingClientRect();
  const { height, view } = jsonScroll();
  const mapH = Math.max(minimap.clientHeight, 1);
  const y = Math.min(Math.max(0, clientY - rect.top), mapH);
  const contentY = (y / mapH) * height;
  scrollEditorTo(contentY - view / 2);
}

// Drag the focused thumb: map thumb top → editor scroll.
function dragMinimap(clientY) {
  const rect = minimap.getBoundingClientRect();
  const { maxTop, maxScroll } = minimapThumb();
  if (maxScroll === 0 || maxTop === 0) return;
  let thumbTop = clientY - rect.top - minimapDragOffset;
  thumbTop = Math.min(maxTop, Math.max(0, thumbTop));
  scrollEditorTo((thumbTop / maxTop) * maxScroll);
}

function onMinimapPointerDown(event) {
  if (event.button !== 0) return;
  // Keep focus/scroll-into-view from jumping the whole page.
  event.preventDefault();
  const rect = minimap.getBoundingClientRect();
  const y = event.clientY - rect.top;
  const thumb = minimapThumb();
  const inside = y >= thumb.top && y <= thumb.top + thumb.thumbH;

  if (inside) {
    minimapDragOffset = y - thumb.top;
  } else {
    seekMinimap(event.clientY);
    const after = minimapThumb();
    minimapDragOffset = Math.min(after.thumbH, Math.max(0, event.clientY - rect.top - after.top));
  }

  minimapDrag = true;
  minimap.setPointerCapture(event.pointerId);
}

function onMinimapPointerMove(event) {
  if (!minimapDrag) return;
  event.preventDefault();
  dragMinimap(event.clientY);
}

function endMinimapDrag() {
  minimapDrag = false;
  minimapDragOffset = 0;
}

function onMinimapKeydown(event) {
  const line = 40;
  const page = window.innerHeight * 0.9;
  if (event.key === "ArrowDown") scrollRoot.scrollTop += line;
  else if (event.key === "ArrowUp") scrollRoot.scrollTop -= line;
  else if (event.key === "PageDown") scrollRoot.scrollTop += page;
  else if (event.key === "PageUp") scrollRoot.scrollTop -= page;
  else if (event.key === "Home") scrollRoot.scrollTop = 0;
  else if (event.key === "End") scrollRoot.scrollTop = scrollRoot.scrollHeight;
  else return;
  event.preventDefault();
}
