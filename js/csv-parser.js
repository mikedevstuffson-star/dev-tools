const input = document.querySelector("#input");
const status = document.querySelector("#status");
const table = document.querySelector("#table");
const empty = document.querySelector("#empty");

const delimiterNames = {
  ",": "comma",
  ";": "semicolon",
  "\t": "tab",
};

input.addEventListener("input", () => render(input.value));
render("");

function render(text) {
  const source = text.replace(/^\uFEFF/, "");
  if (!source.trim()) {
    clearTable();
    setStatus("Paste CSV to parse it.");
    return;
  }

  const delimiter = detectDelimiter(source);
  const parsed = parseCsv(source, delimiter);
  const rows = parsed.rows.filter((row) => row.some((cell) => cell.trim() !== ""));

  if (!rows.length) {
    clearTable();
    setStatus("No rows to show.", "is-error");
    return;
  }

  paint(rows);
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const dataRows = Math.max(0, rows.length - 1);
  const summary = `${columns} columns · ${dataRows} data rows · ${delimiterNames[delimiter]} separator`;
  if (parsed.unclosed) setStatus(`${summary}. Unclosed quote.`, "is-error");
  else setStatus(summary, "is-ok");
}

function detectDelimiter(text) {
  const candidates = [",", ";", "\t"];
  let best = ",";
  let bestScore = 0;
  for (const candidate of candidates) {
    const score = delimiterScore(text, candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

function delimiterScore(text, delimiter) {
  let inQuotes = false;
  let lineHits = 0;
  const counts = [];
  let lines = 0;

  for (let index = 0; index < text.length && lines < 30; index++) {
    const char = text[index];
    if (char === '"') {
      if (inQuotes && text[index + 1] === '"') {
        index += 1;
        continue;
      }
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (char === "\n") {
      counts.push(lineHits);
      lineHits = 0;
      lines += 1;
      continue;
    }
    if (char === delimiter) lineHits += 1;
  }

  if (lineHits || !text.endsWith("\n")) counts.push(lineHits);
  const used = counts.filter((count) => count > 0);
  if (!used.length) return 0;
  const expected = used[0];
  const total = used.reduce((sum, count) => sum + count, 0);
  const consistent = used.every((count) => count === expected);
  return consistent ? total + used.length * 5 : total;
}

function parseCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      continue;
    }

    if (char === delimiter) {
      row.push(field);
      field = "";
      continue;
    }

    if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }

    field += char;
  }

  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }

  return { rows, unclosed: inQuotes };
}

function paint(rows) {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");

  for (let column = 0; column < width; column++) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = rows[0][column] ?? "";
    headRow.appendChild(cell);
  }

  head.appendChild(headRow);
  const body = document.createElement("tbody");

  for (const row of rows.slice(1)) {
    const tableRow = document.createElement("tr");
    for (let column = 0; column < width; column++) {
      const cell = document.createElement("td");
      cell.textContent = row[column] ?? "";
      tableRow.appendChild(cell);
    }
    body.appendChild(tableRow);
  }

  table.replaceChildren(head, body);
  table.hidden = false;
  empty.hidden = true;
}

function clearTable() {
  table.replaceChildren();
  table.hidden = true;
  empty.hidden = false;
}

function setStatus(message, kind) {
  status.textContent = message;
  status.classList.remove("is-error", "is-ok");
  if (kind) status.classList.add(kind);
}
