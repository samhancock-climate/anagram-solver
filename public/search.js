// Offline "cheat" search. Pure logic (no DOM), used by worker.js and by the Node tests.
//
// Data (built by tools/build-data.mjs):
//   lex/NN.txt  the shared word list, one file per word length. Each line is "<tier><word>" or "<tier><word>\t<flags>",
//               best first. Tier 1-4 = English, very common ... obscure; 5-7 = rarer English, well-known names, foreign
//               words and lesser names. Flags: e f s d = English/French/Spanish/German word, n = proper noun.
//   phrases.txt one display string per line ("Ice cream", "Isle of Wight"), best-known first
//
// We always know the full setup up front (all the letters, usually the word lengths, and any locked
// letters), so the search is:
//   1. phrases/names whose letters match exactly (a direct lookup by sorted letters),
//   2. single words (same lookup),
//   3. combinations of common words that fit the word lengths, slot by slot.

const sortLetters = (s) => [...s].sort().join("");
const lettersOnly = (s) => s.toLowerCase().replace(/[^a-z]/g, "");

/** "Isle of Wight" -> [4,2,5];  "hot-dog stand" -> [3,3,5] */
export function groupsOf(display) {
  return display.split(/[\s\-]+/).map((t) => lettersOnly(t).length).filter((n) => n > 0);
}

/** "Hot-dog stand" -> "3-3,5" (the word-lengths format the app uses). */
export function enumOf(display) {
  const tokens = display.match(/[^\s\-]+|[\s\-]+/g) || [];
  let out = "";
  let pendingSep = "";
  for (const t of tokens) {
    if (/^[\s\-]+$/.test(t)) { pendingSep = t.includes("-") ? "-" : ","; continue; }
    const n = lettersOnly(t).length;
    if (!n) continue;
    out += (out ? pendingSep || "," : "") + n;
    pendingSep = "";
  }
  return out;
}

/** Definitions are stored in blocks of this many words, in the same order as the word-list file of that length. */
export const DEFS_BLOCK = 2000;

/** A short fingerprint of the words in one block, so definitions are only used with the word list they were built with. */
export function blockHash(words) {
  let h = 0x811c9dc5;
  for (const w of words) {
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 0x01000193);
    h = Math.imul(h ^ 10, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Longest word the app deals with (see MAX_LETTERS in core.js); there is one word-list file per length up to this. */
export const MAX_WORD_LEN = 30;

/** Adds one word-list file's text (any mix of lengths) to the index. Returns the index. */
export function addWords(index, text) {
  const lengths = new Set();
  for (const line of text.split("\n")) {
    if (line.length < 2) continue;
    const tab = line.indexOf("\t");
    const w = tab === -1 ? line.slice(1) : line.slice(1, tab);
    const at = index.counts.get(w.length) || 0;
    index.counts.set(w.length, at + 1);
    const entry = { w, t: line.charCodeAt(0) - 48, f: tab === -1 ? "" : line.slice(tab + 1), i: at }; // i = line number in its file (its rank)
    (index.byLen.get(w.length) || index.byLen.set(w.length, []).get(w.length)).push(entry);
    lengths.add(w.length);
  }
  for (const len of lengths) index.sigs.delete(len); // the letter-signature map for these lengths is out of date
  return index;
}

/** Forgets the words of one length (the worker keeps only a few lengths in memory at once). */
export function dropWords(index, len) {
  index.byLen.delete(len);
  index.sigs.delete(len);
  index.counts.delete(len);
}

/** sorted letters -> entries, for words of one length. Built the first time it's needed. */
function sigMap(index, len) {
  let m = index.sigs.get(len);
  if (!m) {
    m = new Map();
    for (const e of index.byLen.get(len) || []) {
      const sig = sortLetters(e.w);
      (m.get(sig) || m.set(sig, []).get(sig)).push(e);
    }
    index.sigs.set(len, m);
  }
  return m;
}

/** Adds the phrase list (one display string per line, best first) to the index. Returns the index. */
export function addPhrases(index, text) {
  for (const display of text.split("\n")) {
    if (!display) continue;
    const letters = lettersOnly(display);
    const p = { text: display, letters, groups: groupsOf(display) };
    const sig = sortLetters(letters);
    (index.phraseBySig.get(sig) || index.phraseBySig.set(sig, []).get(sig)).push(p); // file order = best first
  }
  return index;
}

export function buildIndex(wordsText, phrasesText) {
  const index = { byLen: new Map(), sigs: new Map(), counts: new Map(), phraseBySig: new Map() };
  addWords(index, wordsText || "");
  return addPhrases(index, phrasesText || "");
}

/** Which word lengths solve() will look at for this query, so the caller can load just those files. */
export function lengthsNeeded(query) {
  const n = lettersOnly(query.letters).length;
  const groups = query.groups && query.groups.reduce((a, b) => a + b, 0) === n ? query.groups : null;
  const lens = new Set(!groups || groups.length === 1 ? [n] : groups);
  return [...lens].filter((l) => l >= 1 && l <= MAX_WORD_LEN);
}

const LANG_NAME = { f: "French", s: "Spanish", d: "German" };
/** The short label shown next to a word in the results: "", "rare", "proper noun", "French" ... */
export function describeWord({ tier, flags = "" }) {
  const langs = [...flags].filter((c) => "efsd".includes(c));
  const english = !flags || langs.includes("e");
  if (english) return tier >= 3 ? "rare" : "";
  if (!langs.length) return "proper noun";
  return langs.map((c) => LANG_NAME[c]).join(" / ");
}

const sameGroups = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const matchesLocks = (letters, locks) => locks.every(({ pos, ch }) => letters[pos] === ch);

/**
 * query: { letters: "icecream", groups: [3,5] | null, locks: [{pos, ch}], includeRare: bool }
 * returns { phrases, words, combos, truncated }
 */
export function solve(index, query, { maxCombos = 150, maxPhrases = 100, maxWords = 200, budgetMs = 1500 } = {}) {
  const letters = lettersOnly(query.letters);
  const n = letters.length;
  const groups = query.groups && query.groups.reduce((a, b) => a + b, 0) === n ? query.groups : null;
  const locks = (query.locks || []).map((l) => ({ pos: l.pos, ch: l.ch.toLowerCase() }));
  const sig = sortLetters(letters);
  const out = { phrases: [], words: [], combos: [], truncated: false };
  if (!n) return out;

  // 1. phrases and names: direct lookup
  for (const p of index.phraseBySig.get(sig) || []) {
    if (groups && !sameGroups(groups, p.groups)) continue;
    if (!matchesLocks(p.letters, locks)) continue;
    if (out.phrases.length >= maxPhrases) { out.truncated = true; break; }
    out.phrases.push({ text: p.text, enum: enumOf(p.text) });
  }

  // 2. single words
  if (!groups || groups.length === 1) {
    const hits = (sigMap(index, n).get(sig) || []).filter((e) => matchesLocks(e.w, locks));
    hits.sort((a, b) => a.t - b.t || a.i - b.i); // tier, then the order the word list gives (most common first)
    out.words = hits.slice(0, maxWords).map((e) => ({ w: e.w, tier: e.t, flags: e.f, i: e.i }));
    if (hits.length > maxWords) out.truncated = true;
  }

  // 3. combinations of words, slot by slot (needs the word lengths)
  if (groups && groups.length > 1) {
    const maxTier = query.includeRare ? 4 : 2;
    const total = new Uint8Array(26);
    for (const c of letters) total[c.charCodeAt(0) - 97]++;
    const starts = [];
    let pos = 0;
    for (const g of groups) { starts.push(pos); pos += g; }

    const count = (w) => { const a = new Uint8Array(26); for (let i = 0; i < w.length; i++) a[w.charCodeAt(i) - 97]++; return a; };
    const slots = groups.map((len, si) => {
      const list = [];
      for (const e of index.byLen.get(len) || []) {
        if (e.t > maxTier) continue;
        let ok = true;
        for (const { pos: lp, ch } of locks) {
          const k = lp - starts[si];
          if (k >= 0 && k < len && e.w[k] !== ch) { ok = false; break; }
        }
        if (!ok) continue;
        const c = count(e.w);
        for (let i = 0; i < 26; i++) if (c[i] > total[i]) { ok = false; break; }
        if (ok) list.push({ w: e.w, t: e.t, c });
      }
      return list;
    });

    if (slots.every((s) => s.length)) {
      const rem = Uint8Array.from(total);
      const found = [];
      const deadline = performance.now() + budgetMs;
      let steps = 0;
      const dfs = (si, acc, score) => {
        if (out.truncated) return;
        if ((++steps & 1023) === 0 && performance.now() > deadline) { out.truncated = true; return; }
        if (si === groups.length) {
          if (rem.every((x) => x === 0)) found.push({ words: acc.slice(), score });
          return;
        }
        for (const f of slots[si]) {
          let ok = true;
          for (let j = 0; j < 26; j++) if (f.c[j] > rem[j]) { ok = false; break; }
          if (!ok) continue;
          for (let j = 0; j < 26; j++) rem[j] -= f.c[j];
          acc.push(f.w);
          dfs(si + 1, acc, score + f.t);
          acc.pop();
          for (let j = 0; j < 26; j++) rem[j] += f.c[j];
          if (out.truncated) return;
        }
      };
      dfs(0, [], 0);
      found.sort((a, b) => a.score - b.score);
      // Phrases already listed above don't need repeating as combinations.
      const listed = new Set(out.phrases.map((p) => p.text.toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ")));
      const fresh = found.filter((f) => !listed.has(f.words.join(" ")));
      if (fresh.length > maxCombos) out.truncated = true;
      out.combos = fresh.slice(0, maxCombos).map((f) => ({ text: f.words.join(" "), score: f.score }));
    }
  }
  return out;
}
