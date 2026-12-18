const tools = [
  {
    id: "json-formatter",
    name: "JSON Formatter",
    href: "tools/json-formatter.html",
  },
  {
    id: "jwt-reader",
    name: "JWT Reader",
    href: "tools/jwt-reader.html",
  },
  {
    id: "base64",
    name: "Base64",
    href: "tools/base64.html",
  },
  {
    id: "csv-parser",
    name: "CSV Parser",
    href: "tools/csv-parser.html",
    badge: "Coming soon",
  },
];

const nav = document.querySelector("#tool-nav");
const frame = document.querySelector("#tool-frame");
const toggle = document.querySelector("#theme-toggle");
const themeLabel = document.querySelector("#theme-label");

function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function updateToggle(theme) {
  const switchingToLight = theme !== "light";
  themeLabel.textContent = switchingToLight ? "Light mode" : "Dark mode";
  toggle.setAttribute(
    "aria-label",
    switchingToLight ? "Switch to light mode" : "Switch to dark mode"
  );
}

function sendTheme(theme) {
  const frameWindow = frame.contentWindow;
  if (!frameWindow) return;
  try {
    const root = frame.contentDocument && frame.contentDocument.documentElement;
    if (root) root.dataset.theme = theme;
  } catch (error) {
    // A page opened from disk cannot reach into the tool document.
  }
  frameWindow.postMessage({ type: "devtools-theme", theme }, "*");
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  updateToggle(theme);
  sendTheme(theme);
}

function selectTool(tool) {
  frame.src = tool.href;
  frame.title = tool.name;
  for (const button of nav.querySelectorAll(".tool-link")) {
    const active = button.dataset.tool === tool.id;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

toggle.addEventListener("click", () => {
  setTheme(currentTheme() === "dark" ? "light" : "dark");
});

frame.addEventListener("load", () => {
  sendTheme(currentTheme());
});

for (const tool of tools) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "tool-link";
  button.dataset.tool = tool.id;
  button.append(document.createTextNode(tool.name));
  if (tool.badge) {
    const badge = document.createElement("span");
    badge.className = "tool-badge";
    badge.textContent = tool.badge;
    button.append(badge);
  }
  button.addEventListener("click", () => selectTool(tool));
  nav.appendChild(button);
}

updateToggle(currentTheme());
selectTool(tools[0]);
