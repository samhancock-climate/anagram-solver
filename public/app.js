import {
  MAX_LETTERS, SEP_WIDTH, sanitizeHistory, normalise, extractEnum, parseEnum, formatEnum, layoutBoxes, reshuffle, makeEntry,
  placeTile, tapWheelTile, nextFreeBox, tapBox, toggleLock, clearUnlocked, placeAll, shuffleBoxes, fillAnswer, arrangement,
} from "./core.js";
import { enumOf, describeWord, MAX_WORD_LEN } from "./search.js";
import { initPatternTab } from "./pattern-tab.js";
import { fillDefinitions, toggleDefinition } from "./defs.js";
import { initOfflineDefs } from "./offline-defs.js";

const KEY_HIST = "aw.history.v1";
const KEY_CUR = "aw.current.v1";
const KEY_THEME = "aw.theme";
const KEY_TAB = "aw.tab";
const KEY_SETTINGS = "aw.settings.v1";
const MAX_HISTORY = 200;

const $ = (id) => document.getElementById(id);
const els = {
  seed: $("seed"), enum: $("enum"), warn: $("enumWarn"), wheel: $("wheel"), boxes: $("boxes"),
  count: $("count"), place: $("placeBtn"), clear: $("clearBtn"), drawer: $("drawer"), scrim: $("scrim"),
  list: $("historyList"), empty: $("historyEmpty"),
};

// ---------- storage (every access guarded: Safari private mode etc.) ----------
const store = {
  get(k, fallback) { try { const v = localStorage.getItem(k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

// ---------- the search worker (worker.js): shared by the anagram cheat and the Pattern tab ----------
let worker = null;
let reqId = 0;
/** Sends one query to the worker; resolves with its reply ({result} or {error}). */
function ask(query) {
  worker ||= new Worker("worker.js", { type: "module" });
  const id = ++reqId;
  return new Promise((resolve) => {
    const onMsg = (ev) => {
      if (ev.data.id !== id) return;
      worker.removeEventListener("message", onMsg);
      resolve(ev.data);
    };
    worker.addEventListener("message", onMsg);
    worker.postMessage({ id, query });
  });
}

// Saved data is untrusted (old, corrupted or hand-edited): validate it so a bad value can never stop the app starting.
let history = sanitizeHistory(store.get(KEY_HIST, []), MAX_HISTORY);
let cur = history.find((e) => e.id === store.get(KEY_CUR, null)) || history[0] || null;

// The empty answer box the user has tapped to say "the next letter goes here" (null = none). Not saved.
let selected = null;

function save() {
  if (cur) {
    cur.updatedAt = Date.now();
    const i = history.findIndex((e) => e.id === cur.id);
    if (i === -1) history.unshift(cur);
    history = history.slice(0, MAX_HISTORY);
    store.set(KEY_CUR, cur.id);
  }
  store.set(KEY_HIST, history);
}

// ---------- rendering ----------
function render() {
  if ($("tab-anagram").hidden) return; // sizes can only be measured while the tab is showing; showTab() renders on return
  renderWheel();
  renderBoxes();
  renderCount();
}

/** "8 letters (3,5)" hint, plus a warning when the word lengths don't add up. */
function renderCount() {
  if (!cur) { els.count.textContent = ""; els.warn.hidden = true; return; }
  const n = cur.letters.length;
  const p = parseEnum(els.enum.value, n);
  els.count.textContent = n + " letters" + (p.ok && !p.empty ? " (" + formatEnum(p) + ")" : "");
  els.warn.hidden = p.ok;
  els.warn.textContent = "Word lengths must add up to " + n;
}

function renderWheel() {
  els.wheel.querySelectorAll(".tile").forEach((t) => t.remove());
  if (!cur) return;
  const n = cur.letters.length;
  const W = els.wheel.clientWidth;
  const tile = Math.max(24, Math.min(52, ((2 * Math.PI * W * 0.38) / n) * 0.88));
  const R = W / 2 - tile / 2 - 6;
  cur.order.forEach((id, p) => {
    const a = -Math.PI / 2 + (2 * Math.PI * p) / n;
    const t = document.createElement("div");
    t.className = "tile" + (cur.boxes.includes(id) ? " used" : "");
    t.dataset.tile = id;
    t.textContent = cur.letters[id];
    Object.assign(t.style, {
      width: tile + "px", height: tile + "px", fontSize: tile * 0.5 + "px",
      left: W / 2 + R * Math.cos(a) - tile / 2 + "px", top: W / 2 + R * Math.sin(a) - tile / 2 + "px",
    });
    els.wheel.appendChild(t);
  });
}

function renderBoxes() {
  els.boxes.textContent = "";
  if (!cur) return;
  // The chosen box only stays chosen while it is still free (it may have been filled by a drag, "Place all", etc.).
  if (selected !== null && (cur.boxes[selected] !== null || cur.locks[selected])) selected = null;
  const { groups, seps } = parseEnum(els.enum.value, cur.letters.length);
  const { size, gap, lines } = layoutBoxes(groups, seps, els.boxes.parentElement.clientWidth);
  els.boxes.style.setProperty("--gap", gap + "px");
  els.boxes.style.setProperty("--box", size + "px");
  lines.forEach((line) => {
    const row = document.createElement("div");
    row.className = "boxline";
    line.forEach((item) => {
      if (typeof item !== "number") {
        const s = document.createElement("div");
        s.className = "sep" + (item === "-" ? " hyphen" : "");
        s.style.width = SEP_WIDTH[item] + "px";
        s.setAttribute("aria-hidden", "true");
        row.appendChild(s);
        return;
      }
      const id = cur.boxes[item];
      const b = document.createElement("div");
      b.className = "box" + (id !== null ? " filled" : "") + (cur.locks[item] ? " locked" : "") + (item === selected ? " selected" : "");
      b.dataset.box = item;
      b.textContent = id === null ? "" : cur.letters[id];
      row.appendChild(b);
    });
    els.boxes.appendChild(row);
  });
}

// Grey ✕ inside the letters box: clears only the typed text (never boxes or history), then refocuses.
function syncSeedClear() { $("seedClear").hidden = els.seed.value === ""; }
els.seed.addEventListener("input", () => { syncSeedClear(); $("seedError").hidden = true; });
$("seedClear").addEventListener("pointerdown", (ev) => ev.preventDefault()); // keep keyboard open
$("seedClear").addEventListener("click", () => { els.seed.value = ""; syncSeedClear(); els.seed.focus(); });

function loadEntry(entry) {
  cur = entry;
  selected = null;
  els.seed.value = cur ? cur.letters : "";
  syncSeedClear();
  els.enum.value = cur ? cur.enumStr : "";
  save();
  render();
  renderHistory();
}

// ---------- gestures: tap, drag (move/swap), long-press (lock) ----------
let gesture = null;

document.addEventListener("pointerdown", (ev) => {
  const el = ev.target.closest("[data-tile], [data-box]");
  if (!el || !cur || gesture) return;
  const boxIdx = el.dataset.box !== undefined ? Number(el.dataset.box) : -1;
  const id = boxIdx >= 0 ? cur.boxes[boxIdx] : Number(el.dataset.tile);
  gesture = { el, boxIdx, id, x: ev.clientX, y: ev.clientY, pid: ev.pointerId, dragging: false, handled: false, ghost: null, timer: null };
  if (boxIdx >= 0 && id !== null) {
    gesture.timer = setTimeout(() => {
      if (gesture && !gesture.dragging && toggleLock(cur, boxIdx)) { gesture.handled = true; navigator.vibrate?.(15); changed(); }
    }, 500);
  }
});

document.addEventListener("pointermove", (ev) => {
  const g = gesture;
  if (!g || ev.pointerId !== g.pid) return;
  if (!g.dragging && !g.handled && g.id !== null && Math.hypot(ev.clientX - g.x, ev.clientY - g.y) > 8) {
    if (g.boxIdx >= 0 && cur.locks[g.boxIdx]) { g.handled = true; return; }
    g.dragging = true;
    clearTimeout(g.timer);
    const r = g.el.getBoundingClientRect();
    const ghost = document.createElement("div");
    ghost.className = "ghost";
    ghost.textContent = cur.letters[g.id];
    ghost.style.cssText = `width:${r.width}px;height:${r.width}px;font-size:${r.width * 0.5}px`;
    document.body.appendChild(ghost);
    g.ghost = ghost;
    g.el.classList.add("dragging");
  }
  if (g.dragging) {
    ev.preventDefault();
    g.ghost.style.left = ev.clientX + "px";
    g.ghost.style.top = ev.clientY + "px";
    document.querySelectorAll(".box.hover").forEach((b) => b.classList.remove("hover"));
    boxAt(ev.clientX, ev.clientY)?.classList.add("hover");
  }
}, { passive: false });

function boxAt(x, y) {
  return document.elementsFromPoint(x, y).map((e) => e.closest?.("[data-box]")).find(Boolean) || null;
}

function endGesture(ev, cancelled) {
  const g = gesture;
  if (!g || ev.pointerId !== g.pid) return;
  gesture = null;
  clearTimeout(g.timer);
  g.ghost?.remove();
  document.querySelectorAll(".box.hover").forEach((b) => b.classList.remove("hover"));
  let didChange = false;
  if (g.dragging && !cancelled) {
    const target = boxAt(ev.clientX, ev.clientY);
    if (target) didChange = placeTile(cur, g.id, Number(target.dataset.box));
    else if (g.boxIdx >= 0 && els.wheel.contains(document.elementFromPoint(ev.clientX, ev.clientY))) didChange = tapBox(cur, g.boxIdx); // dragged back to wheel
  } else if (!g.dragging && !g.handled && !cancelled) {
    if (g.boxIdx >= 0 && g.id === null) {
      selected = selected === g.boxIdx ? null : g.boxIdx; // tap an empty box to choose it (again to un-choose)
    } else if (g.boxIdx >= 0) {
      didChange = tapBox(cur, g.boxIdx);
    } else {
      const placing = !cur.boxes.includes(g.id);
      didChange = tapWheelTile(cur, g.id, selected ?? -1);
      // Letter went into the chosen box: move the choice on to the next free one, ready for the next letter.
      if (didChange && placing && selected !== null) { const next = nextFreeBox(cur, selected); selected = next === -1 ? null : next; }
    }
  }
  if (didChange) changed(); else render();
}
document.addEventListener("pointerup", (ev) => endGesture(ev, false));
document.addEventListener("pointercancel", (ev) => endGesture(ev, true));
// stop iOS scroll/rubber-banding while dragging
document.addEventListener("touchmove", (ev) => { if (gesture?.dragging) ev.preventDefault(); }, { passive: false });
document.addEventListener("contextmenu", (ev) => { if (ev.target.closest("[data-tile], [data-box]")) ev.preventDefault(); });

function changed() { save(); render(); renderHistory(); }

// ---------- controls ----------
$("seedForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const { seed, enumStr } = extractEnum(els.seed.value);
  const letters = normalise(seed);
  if (!letters) return;
  if (letters.length > MAX_LETTERS) {
    $("seedError").textContent = "That's " + letters.length + " letters. The most I can handle is " + MAX_LETTERS + ".";
    $("seedError").hidden = false;
    return;
  }
  $("seedError").hidden = true;
  // Word lengths only come from "(3,5)" typed with the letters; a previous puzzle's lengths never carry over.
  const existing = history.find((e) => e.letters === letters);
  if (existing) {
    if (enumStr) existing.enumStr = enumStr;
    loadEntry(existing);
  } else {
    const entry = makeEntry(letters, enumStr);
    history.unshift(entry);
    loadEntry(entry);
  }
  els.seed.blur();
});

els.enum.addEventListener("input", () => {
  if (!cur) return;
  cur.enumStr = els.enum.value.trim();
  save();
  render();
  renderHistory();
});

// "Shuffle" button: re-arranges the letters placed in the answer boxes.
document.querySelectorAll('[data-action="shuffle"]').forEach((b) => b.addEventListener("click", () => {
  if (cur && shuffleBoxes(cur)) changed();
}));
// ↻ in the middle of the wheel: re-scrambles the wheel's own letters (boxes untouched).
document.querySelectorAll('[data-action="wheel-shuffle"]').forEach((b) => b.addEventListener("click", () => {
  if (!cur) return;
  cur.order = reshuffle(cur.order, cur.letters);
  changed();
}));
els.place.addEventListener("click", () => { if (cur && placeAll(cur)) changed(); });
els.clear.addEventListener("click", () => { if (cur) { clearUnlocked(cur); changed(); } });

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]').content = t === "dark" ? "#0b0d10" : "#f6f7f8";
  document.querySelectorAll("[data-theme-choice]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.themeChoice === t)));
}
document.querySelectorAll("[data-theme-choice]").forEach((b) => b.addEventListener("click", () => {
  applyTheme(b.dataset.themeChoice);
  store.set(KEY_THEME, b.dataset.themeChoice);
}));
applyTheme(store.get(KEY_THEME, "dark") === "light" ? "light" : "dark"); // dark by default; the choice (in Settings) is remembered

// ---------- tabs ----------
const TABS = ["anagram", "pattern"];
const pattern = initPatternTab({ store, ask });
let activeTab = "anagram";
function showTab(name, { focus = false } = {}) {
  const tab = TABS.includes(name) ? name : "anagram";
  document.querySelectorAll("[data-tab]").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  TABS.forEach((t) => { $("tab-" + t).hidden = t !== tab; });
  activeTab = tab; // the History drawer shows this tab's history
  openDrawer(false);
  store.set(KEY_TAB, tab);
  if (tab === "pattern") pattern.show(); else pattern.hide();
  render();
}
document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
document.querySelector(".tabs").addEventListener("keydown", (ev) => { // arrow keys move between tabs
  const step = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
  if (!step) return;
  const i = TABS.findIndex((t) => document.getElementById("tabBtn-" + t).getAttribute("aria-selected") === "true");
  showTab(TABS[(i + step + TABS.length) % TABS.length], { focus: true });
  ev.preventDefault();
});

// ---------- history drawer ----------
function openDrawer(open, which = els.drawer) {
  els.drawer.hidden = true;
  $("cheat").hidden = true;
  $("settings").hidden = true;
  els.scrim.hidden = !open;
  if (open) which.hidden = false;
}
$("historyBtn").addEventListener("click", () => { renderHistory(); openDrawer(true); });
$("closeHistoryBtn").addEventListener("click", () => openDrawer(false));
els.scrim.addEventListener("click", () => openDrawer(false));
$("clearHistoryBtn").addEventListener("click", () => {
  if (activeTab === "pattern") {
    if (!pattern.history.list().length || !confirm("Delete all pattern history?")) return;
    pattern.history.clear();
    renderHistory();
    return;
  }
  if (!history.length || !confirm("Delete all history?")) return;
  history = [];
  store.set(KEY_CUR, null);
  loadEntry(null);
});

/** The History drawer lists the history of whichever tab is showing. */
function renderHistory() {
  if (activeTab === "pattern") return renderPatternHistory();
  els.empty.textContent = "No history yet. Enter some letters.";
  els.list.textContent = "";
  const sorted = history.slice().sort((a, b) => b.updatedAt - a.updatedAt);
  els.empty.hidden = sorted.length > 0;
  sorted.forEach((e) => {
    const li = document.createElement("li");
    li.className = "history-item" + (cur && e.id === cur.id ? " current" : "");
    const main = document.createElement("button");
    main.className = "history-main";
    main.innerHTML = '<div class="history-letters"></div><div class="history-arr"></div>';
    main.firstChild.textContent = e.letters;
    main.lastChild.textContent = arrangement(e);
    main.addEventListener("click", () => { loadEntry(e); openDrawer(false); });
    const del = document.createElement("button");
    del.className = "history-del";
    del.setAttribute("aria-label", "Delete " + e.letters);
    del.textContent = "×";
    del.addEventListener("click", () => {
      history = history.filter((x) => x.id !== e.id);
      if (cur && cur.id === e.id) loadEntry(history[0] || null); else { save(); renderHistory(); }
    });
    li.append(main, del);
    els.list.appendChild(li);
  });
}

function renderPatternHistory() {
  els.list.textContent = "";
  const items = pattern.history.list();
  els.empty.textContent = "No history yet. Type some letters on the Pattern tab.";
  els.empty.hidden = items.length > 0;
  items.forEach((e) => {
    const li = document.createElement("li");
    li.className = "history-item" + (e.current ? " current" : "");
    const main = document.createElement("button");
    main.className = "history-main";
    main.innerHTML = '<div class="history-letters"></div><div class="history-arr"></div>';
    main.firstChild.textContent = e.text;
    main.lastChild.textContent = e.n + " letters";
    main.addEventListener("click", () => { pattern.history.load(e.id); openDrawer(false); });
    const del = document.createElement("button");
    del.className = "history-del";
    del.setAttribute("aria-label", "Delete " + e.text);
    del.textContent = "×";
    del.addEventListener("click", () => { pattern.history.remove(e.id); renderHistory(); });
    li.append(main, del);
    els.list.appendChild(li);
  });
}

// ---------- settings ----------
const RESULT_SCALE = [1, 1.25, 1.5]; // Normal, Large, Extra large
function applyResultSize(i) {
  document.documentElement.style.setProperty("--rs", String(RESULT_SCALE[i]));
  document.querySelectorAll("[data-size]").forEach((b) => b.setAttribute("aria-checked", String(Number(b.dataset.size) === i)));
}
{
  const size = store.get(KEY_SETTINGS, {})?.size;
  applyResultSize(Number.isInteger(size) && size >= 0 && size < RESULT_SCALE.length ? size : 0);
}
document.querySelectorAll("[data-size]").forEach((b) => b.addEventListener("click", () => {
  const i = Number(b.dataset.size);
  applyResultSize(i);
  store.set(KEY_SETTINGS, { size: i });
}));
$("settingsBtn").addEventListener("click", () => openDrawer(true, $("settings")));
$("closeSettingsBtn").addEventListener("click", () => openDrawer(false));

// ---------- cheat: offline word / phrase / combination finder (runs in worker.js) ----------
const cheatBody = $("cheatBody");
let cheatSeq = 0; // only the newest cheat search may fill the panel

function cheatQuery() {
  const n = cur.letters.length;
  const p = parseEnum(els.enum.value, n);
  const locks = [];
  cur.locks.forEach((locked, i) => { if (locked && cur.boxes[i] !== null) locks.push({ pos: i, ch: cur.letters[cur.boxes[i]] }); });
  return { letters: cur.letters, groups: p.ok && !p.empty ? p.groups : null, locks, includeRare: $("rareToggle").checked };
}

function runCheat() {
  if (!cur) { cheatBody.textContent = ""; $("cheatInfo").textContent = "Enter some letters first."; return; }
  const q = cheatQuery();
  const lockText = q.locks.length ? " · locked: " + q.locks.map((l) => l.ch.toUpperCase() + "@" + (l.pos + 1)).join(" ") : "";
  $("cheatInfo").textContent = cur.letters + (q.groups ? " (" + formatEnum({ groups: q.groups, seps: parseEnum(els.enum.value, cur.letters.length).seps }) + ")" : "") + lockText;
  cheatBody.textContent = "Searching…";
  const mine = ++cheatSeq;
  ask(q).then((reply) => { if (mine === cheatSeq) renderCheat(reply); });
}

function resultSection(title, items, toNode) {
  if (!items.length) return;
  const h = document.createElement("h3");
  h.textContent = title;
  const ul = document.createElement("ul");
  ul.className = "results";
  items.forEach((it) => { const li = document.createElement("li"); li.appendChild(toNode(it)); ul.appendChild(li); });
  cheatBody.append(h, ul);
}

function resultButton(text, note, rare, onTap) {
  const b = document.createElement("button");
  b.className = "result" + (rare ? " rare" : "");
  const span = document.createElement("span");
  span.textContent = text;
  b.appendChild(span);
  if (note) { const s = document.createElement("small"); s.textContent = note; b.appendChild(s); }
  b.addEventListener("click", onTap);
  return b;
}

function chooseAnswer(text, enumStr) {
  if (!cur || !fillAnswer(cur, text)) return;
  // A multi-word answer fills in the word lengths if you hadn't entered any.
  if (/[,-]/.test(enumStr) && !els.enum.value.trim()) { cur.enumStr = enumStr; els.enum.value = enumStr; }
  openDrawer(false);
  changed();
}

function renderCheat({ result, error }) {
  cheatBody.textContent = "";
  if (error) { cheatBody.textContent = error; return; }
  const { phrases, words, combos, truncated } = result;
  const wanted = []; // words to look definitions up for
  resultSection("Phrases & names", phrases, (p) => resultButton(p.text, "(" + p.enum + ")", false, () => chooseAnswer(p.text, p.enum)));
  resultSection("Words", words, (w) => {
    const wrap = document.createElement("div");
    wrap.className = "result-wrap";
    const def = document.createElement("div");
    def.className = "def";
    def.hidden = true; // filled in a moment, if there is a definition. Tapping it shows more; tapping the word chooses it.
    def.addEventListener("click", () => toggleDefinition(def));
    wrap.append(resultButton(w.w.toUpperCase(), describeWord(w), w.tier >= 3, () => chooseAnswer(w.w, "")), def);
    wanted.push({ w: w.w, i: w.i, box: def });
    return wrap;
  });
  resultSection("Word combinations", combos, (c) => resultButton(c.text, "", false, () => chooseAnswer(c.text, enumOf(c.text))));
  fillDefinitions(ask, wanted);
  if (!phrases.length && !words.length && !combos.length) {
    const hasEnum = cheatQuery().groups;
    cheatBody.textContent = hasEnum || cur.letters.length < 4
      ? "Nothing found. Try ticking “Include rarer words”, or check the letters and lengths."
      : "Nothing found as a single word or phrase. Add word lengths (e.g. 3,5) to search for word combinations.";
  } else if (truncated) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Showing the best matches only. Lock letters or add word lengths to narrow it down.";
    cheatBody.appendChild(p);
  }
}

$("cheatBtn").addEventListener("click", () => { openDrawer(true, $("cheat")); runCheat(); });
$("closeCheatBtn").addEventListener("click", () => openDrawer(false));
$("rareToggle").addEventListener("change", runCheat);

// ---------- boot ----------
let raf = 0;
window.addEventListener("resize", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { render(); pattern.render(); }); });
loadEntry(cur);
showTab(store.get(KEY_TAB, "anagram"));
navigator.storage?.persist?.().catch(() => {});
setupServiceWorker();
initOfflineDefs({ store });

// ---------- offline + updates ----------
function setupServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  let waiting = null;
  let updateRequested = false; // only reload for an update the user asked for (the first install also fires controllerchange)
  const offerUpdate = (sw) => { waiting = sw; $("updateBar").hidden = false; };
  $("updateBtn").addEventListener("click", async () => {
    updateRequested = true;
    $("updateBtn").disabled = true;
    $("updateBtn").textContent = "Updating…";
    // Use the registration's current waiting worker: the one we were told about may since have been replaced.
    const reg = await navigator.serviceWorker.getRegistration().catch(() => null);
    const sw = reg?.waiting || waiting;
    sw?.postMessage("SKIP_WAITING");
    // Safety net: iOS can be slow to (or never) fire controllerchange. Reload anyway; with nothing waiting, right away.
    setTimeout(reload, sw ? 2500 : 0);
  });
  let reloading = false;
  const reload = () => { if (!reloading) { reloading = true; location.reload(); } };

  navigator.serviceWorker.register("sw.js").then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const sw = reg.installing;
      sw?.addEventListener("statechange", () => {
        if (sw.state === "installed" && navigator.serviceWorker.controller) offerUpdate(sw);
      });
    });
    // Look for a new version whenever the app comes back to the foreground.
    document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
    // Save the word lists for offline use once the app is up and the browser is idle (not during install).
    navigator.serviceWorker.ready.then(() => {
      const lex = Array.from({ length: MAX_WORD_LEN }, (_, i) => `data/lex/${String(i + 1).padStart(2, "0")}.txt`);
      const warm = () => ["data/phrases.txt", ...lex].forEach((u) => fetch(u).catch(() => {}));
      "requestIdleCallback" in window ? requestIdleCallback(warm, { timeout: 5000 }) : setTimeout(warm, 3000);
    });
  }).catch(() => {});

  navigator.serviceWorker.addEventListener("controllerchange", () => { if (updateRequested) reload(); });
}
