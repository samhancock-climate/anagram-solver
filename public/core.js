// Pure logic: no DOM, no storage. Easy to unit-test and to port to a native app later.

/** Longest answer we accept. Keeps the wheel usable and stops a huge paste freezing the page. */
export const MAX_LETTERS = 30;

/** "Tears!" -> "TEARS" (A-Z only). */
export function normalise(str) {
  return (str || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
}

/** Splits a trailing enumeration off the seed: "tears (4,1)" -> { seed: "tears", enumStr: "4,1" }. */
export function extractEnum(text) {
  const m = /^(.*?)\s*\(([\d,\s.\-]+)\)\s*$/.exec(text || "");
  if (!m) return { seed: text || "", enumStr: "" };
  return { seed: m[1], enumStr: m[2].trim() };
}

/**
 * Parses an enumeration like "3,5", "3 5", "(3-5)" or "35" for n letters.
 * Always returns usable groups; `ok` is false when the input was non-empty but unusable.
 */
export function parseEnum(str, n) {
  const cleaned = (str || "").replace(/[()]/g, "").trim();
  if (!cleaned) return { groups: [n], seps: [], ok: true, empty: true };
  const fail = { groups: [n], seps: [], ok: false };
  if (!/^[\d\s,.\-]+$/.test(cleaned)) return fail;
  let tokens = cleaned.match(/\d+/g) || [];
  // What sits between the numbers: any "-" makes it a hyphen, anything else a word break.
  let seps = cleaned.split(/\d+/).slice(1, -1).map((s) => (s.includes("-") ? "-" : " "));
  // "35" with no separators: a single number if it matches n, otherwise one digit per word.
  if (tokens.length === 1 && tokens[0].length > 1 && Number(tokens[0]) !== n) {
    tokens = tokens[0].split("");
    seps = tokens.slice(1).map(() => " ");
  }
  const groups = tokens.map(Number);
  const sum = groups.reduce((a, b) => a + b, 0);
  if (!groups.length || groups.some((g) => g < 1) || sum !== n) return fail;
  return { groups, seps, ok: true, empty: false };
}

/** Canonical text form, e.g. { groups:[3,3,5], seps:["-"," "] } -> "3-3,5". */
export function formatEnum({ groups, seps }) {
  return groups.map((g, i) => (i === 0 ? "" : seps[i - 1] === "-" ? "-" : ",") + g).join("");
}

/** Map of box index -> separator ("-" or " ") that sits before that box. */
export function breakBefore(groups, seps = []) {
  const map = new Map();
  let pos = 0;
  groups.forEach((g, gi) => {
    if (gi > 0) map.set(pos, seps[gi - 1] || " ");
    pos += g;
  });
  return map;
}

/** Width in px of the word-gap / hyphen element that sits between answer boxes. */
export const SEP_WIDTH = { " ": 20, "-": 14 };

const BOX_MIN = 10; // never smaller than this
const BOX_COMFY = 34; // below this on one line (roughly a 10+ letter phrase on an iPhone) we wrap instead
const BOX_MAX_ONE_LINE = 56;
const BOX_MAX_WRAPPED = 44; // wrapped answers stay a bit smaller so they don't push the page down

/**
 * Works out how to lay the answer boxes out in `avail` px.
 * Everything stays on one line while the boxes would still be a comfortable size. Otherwise, if there is more than
 * one word, words (never single words) wrap onto as few lines as possible. A hyphen stays at the end of its line;
 * a word gap at a wrap point just disappears.
 * Returns { size, gap, lines } where each line is a list of box indexes plus "-" / " " separator markers.
 */
export function layoutBoxes(groups, seps, avail) {
  const n = groups.reduce((a, b) => a + b, 0);
  const gap = n > 12 ? 2 : 4; // tighter spacing for long answers so tiles stay readable
  const last = groups.length - 1;
  const sepAfter = (g) => (seps[g] === "-" ? "-" : " ");
  // Width of groups gs..ge on one line. A hyphen after ge is part of the line (it is never pushed to the next one).
  const width = (gs, ge, size) => {
    let boxes = 0;
    for (let g = gs; g <= ge; g++) boxes += groups[g];
    let seen = boxes; // boxes + separators on the line, for the flex gaps between them
    let w = boxes * size;
    for (let g = gs; g < ge; g++) { w += SEP_WIDTH[sepAfter(g)]; seen++; }
    if (ge < last && sepAfter(ge) === "-") { w += SEP_WIDTH["-"]; seen++; }
    return w + gap * (seen - 1);
  };
  // Greedy packing is optimal for fewest lines. null if some single word is too wide at this size.
  const pack = (size) => {
    const lines = [];
    for (let gs = 0; gs <= last; ) {
      if (width(gs, gs, size) > avail) return null;
      let ge = gs;
      while (ge < last && width(gs, ge + 1, size) <= avail) ge++;
      lines.push([gs, ge]);
      gs = ge + 1;
    }
    return lines;
  };

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const oneLine = clamp(Math.floor((avail - width(0, last, 0)) / n), BOX_MIN, BOX_MAX_ONE_LINE);
  let size = oneLine;
  let spans = [[0, last]];
  if (last > 0 && oneLine < BOX_COMFY) {
    const fewest = pack(BOX_COMFY); // the line count we can manage with comfortable boxes (null: a word is too long for that)
    for (let s = fewest ? BOX_MAX_WRAPPED : BOX_COMFY - 1; s >= BOX_MIN; s--) {
      const p = pack(s);
      if (p && (!fewest || p.length === fewest.length)) { size = s; spans = p; break; }
    }
  }

  let start = 0;
  const starts = groups.map((g) => { const s = start; start += g; return s; });
  const lines = spans.map(([gs, ge]) => {
    const line = [];
    for (let g = gs; g <= ge; g++) {
      for (let k = 0; k < groups[g]; k++) line.push(starts[g] + k);
      if (g < ge || (g < last && sepAfter(g) === "-")) line.push(sepAfter(g));
    }
    return line;
  });
  return { size, gap, lines };
}

export function shuffled(arr, rand = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Shuffle that tries hard to differ from the current order. */
export function reshuffle(order, letters, rand = Math.random) {
  const sig = (o) => o.map((id) => letters[id]).join("");
  const before = sig(order);
  let next = shuffled(order, rand);
  for (let i = 0; i < 8 && sig(next) === before && new Set(letters).size > 1; i++) {
    next = shuffled(order, rand);
  }
  return next;
}

let counter = 0;
export function makeEntry(letters, enumStr = "", rand = Math.random) {
  const ids = [...letters].map((_, i) => i);
  return {
    id: Date.now().toString(36) + (counter++).toString(36),
    letters,
    order: reshuffle(ids, letters, rand), // wheel position -> tile id
    boxes: ids.map(() => null), // box index -> tile id | null
    locks: ids.map(() => false),
    enumStr,
    updatedAt: Date.now(),
  };
}

/**
 * Validates one saved entry. Returns a clean copy, or null if it's malformed in any way.
 * Anything read back from localStorage is untrusted: it may be old, hand-edited or corrupted.
 */
export function sanitizeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { id, letters, order, boxes, locks, enumStr, updatedAt } = raw;
  if (typeof id !== "string" || id.length === 0 || id.length > 40) return null;
  if (typeof letters !== "string" || !/^[A-Z]+$/.test(letters) || letters.length > MAX_LETTERS) return null;
  const n = letters.length;
  const isIdArray = (a, allowNull) =>
    Array.isArray(a) && a.length === n && a.every((v) => (allowNull && v === null) || (Number.isInteger(v) && v >= 0 && v < n));
  const unique = (a) => new Set(a.filter((v) => v !== null)).size === a.filter((v) => v !== null).length;
  if (!isIdArray(order, false) || !unique(order)) return null; // must be a permutation of the tiles
  if (!isIdArray(boxes, true) || !unique(boxes)) return null;
  if (!Array.isArray(locks) || locks.length !== n || !locks.every((v) => typeof v === "boolean")) return null;
  if (locks.some((l, i) => l && boxes[i] === null)) return null; // a locked box must hold a tile
  return {
    id, letters, order: order.slice(), boxes: boxes.slice(), locks: locks.slice(),
    enumStr: typeof enumStr === "string" ? enumStr.slice(0, 60) : "",
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

/** Validates the whole saved history; drops bad entries and duplicates, caps the length. */
export function sanitizeHistory(raw, max = 200) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const r of raw) {
    const e = sanitizeEntry(r);
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
    if (out.length >= max) break;
  }
  return out;
}

/** Moves tile `id` into box `to` (swapping if needed). Returns true if state changed. */
export function placeTile(entry, id, to) {
  const { boxes, locks } = entry;
  if (locks[to]) return false;
  const from = boxes.indexOf(id);
  if (from === to) return false;
  if (from !== -1 && locks[from]) return false;
  const displaced = boxes[to];
  boxes[to] = id;
  if (from !== -1) boxes[from] = displaced; // swap (displaced may be null)
  return true;
}

/**
 * Tap on a wheel tile: remove it if placed, else drop it in box `into` (the one the user picked), or if that
 * isn't a free box, in the first free one.
 */
export function tapWheelTile(entry, id, into = -1) {
  const { boxes, locks } = entry;
  const from = boxes.indexOf(id);
  if (from !== -1) {
    if (locks[from]) return false;
    boxes[from] = null;
    return true;
  }
  const isFree = (i) => boxes[i] === null && !locks[i];
  const free = into >= 0 && into < boxes.length && isFree(into) ? into : boxes.findIndex((b, i) => isFree(i));
  if (free === -1) return false;
  boxes[free] = id;
  return true;
}

/** The next free, unlocked box after `from`, wrapping round to the start. -1 if there isn't one. */
export function nextFreeBox(entry, from = -1) {
  const n = entry.boxes.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + k) % n) + n) % n;
    if (entry.boxes[i] === null && !entry.locks[i]) return i;
  }
  return -1;
}

export function tapBox(entry, i) {
  if (entry.boxes[i] === null || entry.locks[i]) return false;
  entry.boxes[i] = null;
  return true;
}

export function toggleLock(entry, i) {
  if (entry.boxes[i] === null && !entry.locks[i]) return false;
  entry.locks[i] = !entry.locks[i];
  return true;
}

/**
 * Shuffle the answer: re-arrange the letters sitting in unlocked boxes among those boxes.
 * If nothing is placed yet there is nothing to shuffle, so lay out all letters in random order instead.
 */
export function shuffleBoxes(entry, rand = Math.random) {
  const { boxes, locks, letters } = entry;
  const slots = boxes.map((b, i) => i).filter((i) => boxes[i] !== null && !locks[i]);
  if (slots.length === 0) {
    const free = boxes.map((b, i) => i).filter((i) => boxes[i] === null && !locks[i]);
    const unused = shuffled(entry.order.filter((id) => !boxes.includes(id)), rand);
    free.forEach((i) => { if (unused.length) boxes[i] = unused.shift(); });
    return free.length > 0;
  }
  if (slots.length < 2) return false;
  const ids = slots.map((i) => boxes[i]);
  const sig = (a) => a.map((id) => letters[id]).join("");
  let next = shuffled(ids, rand);
  for (let t = 0; t < 8 && sig(next) === sig(ids) && new Set(sig(ids)).size > 1; t++) next = shuffled(ids, rand);
  slots.forEach((i, k) => { boxes[i] = next[k]; });
  return true;
}

/**
 * Lays an answer (letters only, any case) into the boxes. Locked boxes keep their tiles; every other box
 * gets an unused tile with the right letter. Returns false (and changes nothing) if it can't be done.
 */
export function fillAnswer(entry, answer) {
  const want = answer.toUpperCase().replace(/[^A-Z]/g, "");
  const { letters, locks } = entry;
  if (want.length !== letters.length) return false;
  const used = new Set();
  for (let i = 0; i < want.length; i++) {
    if (!locks[i]) continue;
    const id = entry.boxes[i];
    if (id === null || letters[id] !== want[i]) return false;
    used.add(id);
  }
  const next = entry.boxes.slice();
  for (let i = 0; i < want.length; i++) {
    if (locks[i]) continue;
    let pick = -1;
    for (let k = 0; k < letters.length; k++) if (!used.has(k) && letters[k] === want[i]) { pick = k; break; }
    if (pick === -1) return false;
    used.add(pick);
    next[i] = pick;
  }
  entry.boxes = next;
  return true;
}

/** Fills every free, unlocked box with the unused tiles, in wheel order (clockwise from the top). */
export function placeAll(entry) {
  const unused = entry.order.filter((id) => !entry.boxes.includes(id));
  let changed = false;
  entry.boxes.forEach((b, i) => {
    if (b === null && !entry.locks[i] && unused.length) {
      entry.boxes[i] = unused.shift();
      changed = true;
    }
  });
  return changed;
}

export function clearUnlocked(entry) {
  entry.boxes = entry.boxes.map((b, i) => (entry.locks[i] ? b : null));
}

/** Human-readable arrangement for the history list, e.g. "ST·R EA". */
export function arrangement(entry) {
  const { groups, seps } = parseEnum(entry.enumStr, entry.letters.length);
  const breaks = breakBefore(groups, seps);
  return entry.boxes
    .map((id, i) => (breaks.get(i) || "") + (id === null ? "·" : entry.letters[id]))
    .join("");
}
