// Definitions: reading the compact stored form and showing it. Both tabs use this (the Pattern list and the anagram cheat).
//
// A word's definition is stored as senses joined by "¦"; each sense is <language letter><part-of-speech letter><text>,
// for example "enA large dog¦fnchat" (see tools/build-data.mjs). The words come back from the worker (worker.js "define").

const POS_NAME = { n: "noun", v: "verb", a: "adjective", r: "adverb", p: "name", o: "" };
const LANG_NAME = { e: "English", f: "French", s: "Spanish", d: "German" };

/** "enA dog¦fnchat" -> [{ lang: "e", pos: "noun", text: "A dog" }, { lang: "f", pos: "noun", text: "chat" }] */
export function parseSenses(raw) {
  if (!raw) return [];
  return raw.split("¦").filter((s) => s.length > 2).map((s) => ({ lang: s[0], pos: POS_NAME[s[1]] ?? "", text: s.slice(2) }));
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

/** Fills a ".def" box. status: "ok" | "none" (nothing known) | "offline" (not saved for offline use). */
export function showDefinition(box, raw, status = "ok") {
  box.textContent = "";
  box.classList.remove("open", "missing", "multi");
  const senses = parseSenses(raw);
  if (status === "offline") {
    box.classList.add("missing");
    box.appendChild(el("span", "sense", "Definition not saved for offline use"));
    box.hidden = false;
    return;
  }
  if (!senses.length) { box.hidden = true; return; }
  senses.forEach((s) => {
    const row = el("div", "sense");
    const tag = [s.lang !== "e" ? LANG_NAME[s.lang] : "", s.pos].filter(Boolean).join(" ");
    if (tag) row.appendChild(el("i", "tag", tag));
    row.appendChild(document.createTextNode(s.text));
    box.appendChild(row);
  });
  if (senses.length > 1) { // the other meanings stay folded away until the "more" button (or the row) is tapped
    box.classList.add("multi");
    const more = el("button", "more");
    more.type = "button";
    box.appendChild(more);
    updateMore(box);
  }
  box.hidden = false;
}

function updateMore(box) {
  const more = box.querySelector(".more");
  if (!more) return;
  const extra = box.querySelectorAll(".sense").length - 1;
  const open = box.classList.contains("open");
  more.textContent = open ? "less \u25B4" : `+${extra} more \u25BE`;
  more.setAttribute("aria-label", open ? "Show fewer meanings" : `Show ${extra} more ${extra === 1 ? "meaning" : "meanings"}`);
  more.setAttribute("aria-expanded", String(open));
}

/** Tap a definition (or its row, or its "more" button) to show all its senses instead of just the first. */
export function toggleDefinition(box) { if (box.hidden) return; box.classList.toggle("open"); updateMore(box); }

/**
 * Looks up definitions for [{ w, i, box }] (i = the word's line number in its list, from the search results) and fills
 * each box. ask(query) talks to the worker.
 */
export async function fillDefinitions(ask, entries) {
  if (!entries.length) return;
  const reply = await ask({ kind: "define", items: entries.map(({ w, i }) => ({ w, i })) });
  const defs = reply.result?.defs || {};
  const missing = new Set(reply.result?.missing || []);
  for (const { w, box } of entries) {
    if (!box.isConnected) continue; // the list was redrawn meanwhile
    showDefinition(box, defs[w], missing.has(w) ? "offline" : "ok");
  }
}
