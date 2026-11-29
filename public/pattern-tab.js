// The Pattern tab: pick a number of letters, fill in the ones you know, see every word that fits.
// Typing goes through one hidden <input> so the phone's own keyboard (or a physical one) works: each letter fills the
// chosen cell and moves on, Backspace steps back, arrow keys move around. The search itself runs in worker.js.
import { layoutBoxes, normalise } from "./core.js";
import { describeWord } from "./search.js";
import { fillDefinitions, toggleDefinition } from "./defs.js";

const KEY = "aw.pattern.v1";
const MIN_N = 3;
const MAX_N = 15;
const PAGE = 100; // results shown at a time
const KINDS = [["e", "English"], ["n", "Names"], ["f", "French"], ["s", "Spanish"], ["d", "German"]];
const SENTINEL = "​"; // the hidden input always holds this, so deleting it (Backspace on a soft keyboard) is noticed
const BLANKS = "?.*_-";

/** store: {get, set}; ask(query) -> Promise<{result} | {error}> (the worker). Returns {show, hide, render}. */
export function initPatternTab({ store, ask }) {
  const $ = (id) => document.getElementById(id);
  const saved = store.get(KEY, null);
  let n = Number.isInteger(saved?.n) && saved.n >= MIN_N && saved.n <= MAX_N ? saved.n : 5;
  let cells = Array.from({ length: n }, (_, i) => (/^[a-z]$/.test(saved?.cells?.[i]) ? saved.cells[i] : ""));
  const savedKinds = Array.isArray(saved?.kinds) ? saved.kinds.filter((k) => KINDS.some(([c]) => c === k)) : [];
  const kinds = new Set(savedKinds.length ? savedKinds : KINDS.map(([c]) => c));
  let sel = 0; // the cell the next letter goes into
  let limit = PAGE;
  let seq = 0;
  const inp = $("pInput");
  const lenSel = $("pLenSel");
  for (let k = MIN_N; k <= MAX_N; k++) lenSel.appendChild(new Option(String(k), String(k)));

  const persist = () => store.set(KEY, { n, cells, kinds: [...kinds] });
  const visible = () => !$("tab-pattern").hidden;

  // ---------- drawing ----------
  function drawCells() {
    const host = $("pCells");
    host.textContent = "";
    const { size, gap, lines } = layoutBoxes([n], [], host.parentElement.clientWidth);
    host.style.setProperty("--gap", gap + "px");
    host.style.setProperty("--box", size + "px");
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
    lenSel.value = String(n);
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
      const parts = [["common", counts.common], ["names", counts.name], ["other", counts.other]].filter(([, c]) => c > 0);
      if (parts.length > 1) count.append(" \u00b7 " + parts.map(([label, c]) => `${c.toLocaleString()} ${label}`).join(" \u00b7 "));
    }
    const wanted = [];
    items.forEach((it) => {
      const li = document.createElement("li");
      const row = document.createElement("div");
      row.className = "result static" + (it.tier >= 3 ? " rare" : "");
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
    const res = await ask({ kind: "pattern", pattern: cells.slice(), cats: [...kinds], limit });
    if (mine !== seq) return; // a newer search has been started since
    if (res.error) { $("pResults").textContent = ""; $("pMore").hidden = true; $("pCount").textContent = res.error; return; }
    drawResults(res.result, known);
  }

  function changed({ resetLimit = true } = {}) {
    if (resetLimit) limit = PAGE;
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
  lenSel.addEventListener("change", () => setLength(Number(lenSel.value)));
  $("pMinus").addEventListener("click", () => setLength(n - 1));
  $("pPlus").addEventListener("click", () => setLength(n + 1));
  $("pClear").addEventListener("click", () => { cells = cells.map(() => ""); sel = 0; changed(); });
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
    hide() { inp.blur(); },
  };
}
