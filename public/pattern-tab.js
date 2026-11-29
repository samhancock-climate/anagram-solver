// The Pattern tab: pick a number of letters, fill in the ones you know, see every word that fits.
// Typing goes through one hidden <input> so the phone's own keyboard (or a physical one) works: each letter fills the
// chosen cell and moves on, Backspace steps back, arrow keys move around. The search itself runs in worker.js.
import { layoutBoxes, normalise } from "./core.js";
import { describeWord } from "./search.js";
import { catsOf, normaliseKinds, patternText, sanitizePatternHistory } from "./pattern.js";
import { fillDefinitions, toggleDefinition } from "./defs.js";

const KEY = "aw.pattern.v1";
const KEY_HIST = "aw.pattern.history.v1";
const MAX_HISTORY = 100;
const MIN_N = 3;
const MAX_N = 15;
const PAGE = 100; // results shown at a time
const CELL_HEIGHT = 52; // every cell is this tall whatever the length, so the page below never jumps
const CELL_MAX_WIDTH = 46;
const SENTINEL = "​"; // the hidden input always holds this, so deleting it (Backspace on a soft keyboard) is noticed
const BLANKS = "?.*_-";

/** store: {get, set}; ask(query) -> Promise<{result} | {error}> (the worker). Returns {show, hide, render, history}. */
export function initPatternTab({ store, ask }) {
  const $ = (id) => document.getElementById(id);
  const saved = store.get(KEY, null);
  let n = Number.isInteger(saved?.n) && saved.n >= MIN_N && saved.n <= MAX_N ? saved.n : 5;
  let cells = Array.from({ length: n }, (_, i) => (/^[a-z]$/.test(saved?.cells?.[i]) ? saved.cells[i] : ""));
  const kinds = new Set(normaliseKinds(saved?.kinds)); // e = English, n = proper nouns, x = foreign words
  let history = sanitizePatternHistory(store.get(KEY_HIST, []), MAX_HISTORY);
  let curId = history.some((e) => e.id === saved?.curId) ? saved.curId : null; // the history entry being worked on
  let sel = 0; // the cell the next letter goes into
  let limit = PAGE;
  let seq = 0;
  const inp = $("pInput");
  const lenInp = $("pLenInput");

  const persist = () => { store.set(KEY, { n, cells, kinds: [...kinds], curId }); store.set(KEY_HIST, history); };
  const visible = () => !$("tab-pattern").hidden;

  // ---------- drawing ----------
  function drawCells() {
    const host = $("pCells");
    host.textContent = "";
    const { size, gap, lines } = layoutBoxes([n], [], host.parentElement.clientWidth);
    const width = Math.min(size, CELL_MAX_WIDTH);
    host.style.setProperty("--gap", gap + "px");
    host.style.setProperty("--box", width + "px");
    host.style.setProperty("--cell-h", CELL_HEIGHT + "px");
    host.style.setProperty("--cell-font", Math.round(Math.min(28, width * 0.75)) + "px");
    lines.forEach((line) => {
      const row = document.createElement("div");
      row.className = "boxline";
      line.forEach((i) => {
        const c = document.createElement("div");
        c.className = "cell" + (cells[i] ? " filled" : "") + (i === sel ? " selected" : "");
        c.dataset.cell = i;
        c.textContent = cells[i].toUpperCase();
        row.appendChild(c);
      });
      host.appendChild(row);
    });
  }

  function render() {
    if (!visible()) return; // sizes can only be measured while the tab is showing
    if (document.activeElement !== lenInp) lenInp.value = String(n);
    $("pMinus").disabled = n <= MIN_N;
    $("pPlus").disabled = n >= MAX_N;
    document.querySelectorAll("#pFilters [data-kind]").forEach((b) => b.setAttribute("aria-pressed", String(kinds.has(b.dataset.kind))));
    drawCells();
  }

  function drawResults({ total, counts, items }, known) {
    const list = $("pResults");
    list.textContent = "";
    $("pHint").hidden = true;
    const count = $("pCount");
    count.textContent = "";
    if (total === 0) count.textContent = "No words fit. Check the letters, or turn on more of the filters above.";
    else {
      const strong = document.createElement("strong");
      strong.textContent = total.toLocaleString();
      count.append(strong, total === 1 ? " word" : " words");
      const parts = [["common", counts.common], ["proper nouns", counts.name], ["other", counts.other]].filter(([, c]) => c > 0);
      if (parts.length > 1) count.append(" · " + parts.map(([label, c]) => `${c.toLocaleString()} ${label}`).join(" · "));
    }
    const wanted = [];
    items.forEach((it) => {
      const li = document.createElement("li");
      const row = document.createElement("div");
      row.className = "result static";
      const top = document.createElement("div");
      top.className = "rtop";
      const word = document.createElement("span");
      word.className = "word";
      [...it.w.toUpperCase()].forEach((ch, i) => {
        const s = document.createElement("span");
        if (known[i]) s.className = "known"; // the letters you gave, picked out in the answer
        s.textContent = ch;
        word.appendChild(s);
      });
      top.appendChild(word);
      const note = describeWord(it);
      if (note) { const s = document.createElement("small"); s.textContent = note; top.appendChild(s); }
      const def = document.createElement("div");
      def.className = "def";
      def.hidden = true; // filled in a moment, if there is a definition
      row.append(top, def);
      row.addEventListener("click", () => toggleDefinition(def));
      li.appendChild(row);
      list.appendChild(li);
      wanted.push({ w: it.w, i: it.i, box: def });
    });
    $("pMore").hidden = items.length >= total;
    fillDefinitions(ask, wanted);
  }

  async function search() {
    const mine = ++seq;
    const known = cells.map(Boolean);
    if (!known.some(Boolean)) { // with no letters every word of that length fits, which isn't useful
      $("pResults").textContent = "";
      $("pCount").textContent = "";
      $("pMore").hidden = true;
      $("pHint").hidden = false;
      return;
    }
    const res = await ask({ kind: "pattern", pattern: cells.slice(), cats: catsOf(kinds), limit });
    if (mine !== seq) return; // a newer search has been started since
    if (res.error) { $("pResults").textContent = ""; $("pMore").hidden = true; $("pCount").textContent = res.error; return; }
    drawResults(res.result, known);
  }

  // ---------- history ----------
  /** Keeps the history in step with what's on screen: one entry per puzzle, updated in place as you work on it. */
  function record() {
    const entry = history.find((e) => e.id === curId);
    if (!cells.some(Boolean)) { // everything rubbed out: that puzzle's entry goes too
      if (entry) history = history.filter((e) => e !== entry);
      curId = null;
      return;
    }
    const e = entry || { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), n, cells: [], updatedAt: 0 };
    if (!entry) { history.unshift(e); curId = e.id; }
    e.n = n;
    e.cells = cells.slice();
    e.updatedAt = Date.now();
    const same = (x) => x.n === n && x.cells.join("") === cells.join("");
    history = history.filter((x) => x === e || !same(x)).slice(0, MAX_HISTORY); // the same pattern twice is one entry
  }

  function changed({ resetLimit = true } = {}) {
    if (resetLimit) limit = PAGE;
    record();
    persist();
    render();
    search();
  }

  // ---------- editing ----------
  const advance = () => { if (sel < n - 1) sel++; };
  function type(ch) { // ch: one character the user typed
    const letter = normalise(ch);
    if (letter.length === 1) { cells[sel] = letter.toLowerCase(); advance(); }
    else if (ch === " " || BLANKS.includes(ch)) { if (ch !== " ") cells[sel] = ""; advance(); } // skip over a cell (and blank it for ? . * _)
    else return false;
    return true;
  }
  function back() { // Backspace: clear this cell, or step back and clear the previous one
    if (cells[sel]) cells[sel] = "";
    else if (sel > 0) { sel--; cells[sel] = ""; }
  }
  const resetInput = () => { inp.value = SENTINEL; try { inp.setSelectionRange(1, 1); } catch { /* ignore */ } };

  inp.addEventListener("focus", resetInput);
  inp.addEventListener("input", () => {
    const v = inp.value;
    resetInput();
    if (v === "") { back(); changed(); return; } // the sentinel was deleted: that's a Backspace
    let any = false;
    for (const ch of v.replace(/​/g, "")) any = type(ch) || any;
    if (any) changed();
  });

  /** Keys that aren't letters; shared by the hidden input and by a physical keyboard when nothing has focus. */
  function controlKey(ev) {
    const move = (to) => { sel = Math.max(0, Math.min(n - 1, to)); render(); ev.preventDefault(); };
    switch (ev.key) {
      case "Backspace": back(); changed(); ev.preventDefault(); return true;
      case "Delete": cells[sel] = ""; changed(); ev.preventDefault(); return true;
      case "ArrowLeft": move(sel - 1); return true;
      case "ArrowRight": move(sel + 1); return true;
      case "Home": move(0); return true;
      case "End": move(n - 1); return true;
      case "Enter": case "Escape": inp.blur(); ev.preventDefault(); return true;
      default: return false;
    }
  }
  inp.addEventListener("keydown", (ev) => { if (!ev.metaKey && !ev.ctrlKey) controlKey(ev); });
  document.addEventListener("keydown", (ev) => { // a physical keyboard with nothing focused: just start typing
    if (!visible() || document.activeElement !== document.body || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (controlKey(ev)) return;
    if (ev.key.length === 1 && type(ev.key)) { ev.preventDefault(); changed(); }
  });

  $("pCells").addEventListener("click", (ev) => {
    const c = ev.target.closest("[data-cell]");
    if (!c) return;
    sel = Number(c.dataset.cell);
    render();
    inp.focus({ preventScroll: true }); // must happen inside the tap for iOS to show its keyboard
  });

  // ---------- controls ----------
  function setLength(next) {
    next = Math.max(MIN_N, Math.min(MAX_N, next));
    if (next === n) return;
    n = next;
    cells = Array.from({ length: n }, (_, i) => cells[i] || "");
    sel = Math.min(sel, n - 1);
    changed();
  }
  // The number between - and + can be typed into: a valid number applies at once, anything else is tidied when you leave it.
  lenInp.addEventListener("focus", () => lenInp.select());
  lenInp.addEventListener("input", () => {
    lenInp.value = lenInp.value.replace(/\D/g, "").slice(0, 2);
    const v = Number(lenInp.value);
    if (lenInp.value && v >= MIN_N && v <= MAX_N) setLength(v);
  });
  lenInp.addEventListener("blur", () => {
    const v = Number(lenInp.value);
    if (lenInp.value) setLength(v); // clamps to 3-15
    lenInp.value = String(n);
    render();
  });
  lenInp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); lenInp.blur(); } });
  $("pMinus").addEventListener("click", () => setLength(n - 1));
  $("pPlus").addEventListener("click", () => setLength(n + 1));
  $("pClear").addEventListener("click", () => { curId = null; cells = cells.map(() => ""); sel = 0; changed(); }); // what was there stays in the history
  $("pFilters").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-kind]");
    if (!b) return;
    const k = b.dataset.kind;
    if (kinds.has(k)) { if (kinds.size > 1) kinds.delete(k); } else kinds.add(k); // at least one kind stays on
    changed();
  });
  $("pMore").addEventListener("click", () => { limit += PAGE; changed({ resetLimit: false }); });

  return {
    render,
    show() { render(); search(); },
    hide() { inp.blur(); lenInp.blur(); },
    /** For the History drawer. */
    history: {
      list: () => history.slice().sort((a, b) => b.updatedAt - a.updatedAt).map((e) => ({ id: e.id, text: patternText(e.cells), n: e.n, current: e.id === curId })),
      load(id) {
        const e = history.find((x) => x.id === id);
        if (!e) return;
        n = e.n; cells = e.cells.slice(); curId = e.id; sel = Math.min(sel, n - 1);
        changed();
      },
      remove(id) { history = history.filter((e) => e.id !== id); if (curId === id) curId = null; persist(); },
      clear() { history = []; curId = null; persist(); },
    },
  };
}
