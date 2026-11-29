// Pattern search: "which words fit C _ _ S _ O _ D?" Pure logic (no DOM), used by worker.js and the Node tests.
// It runs over the shared word list (see search.js): the entries of one length, which are already in rank order
// (tier first, then commonness), so the first matches found are the best ones.

const cache = new Map();
/**
 * Which kinds of word a list entry counts as, from its flags: "e" English, "f" French, "s" Spanish, "d" German,
 * "n" a proper noun that isn't also an ordinary word. A word that is both a name and an ordinary word counts as
 * the ordinary word (so hiding names never hides "chat").
 */
export function categoriesOf(flags) {
  let c = cache.get(flags);
  if (!c) {
    c = [...flags].filter((x) => "efsd".includes(x));
    if (!c.length) c = flags.includes("n") ? ["n"] : ["e"];
    cache.set(flags, c);
  }
  return c;
}

/**
 * How a word is counted in the totals: "name" (a proper noun that isn't also an ordinary word), "common" (an everyday
 * English word: tiers 1-2, the ones the lists don't mark "rare") or "other" (rarer English, and French / Spanish / German).
 */
export function kindOf(tier, flags) {
  const c = categoriesOf(flags);
  if (c.length === 1 && c[0] === "n") return "name";
  return tier <= 2 && c.includes("e") ? "common" : "other";
}

/**
 * entries: the word list entries of one length ({w, t, f, i}); pattern: one item per cell, a lower-case letter or "".
 * cats: optional Set of enabled kinds (see categoriesOf). Returns { total, counts: {common, name, other}, items } where items are the first `limit` matches.
 */
export function matchPattern(entries, pattern, { cats = null, limit = 100 } = {}) {
  const fixed = [];
  pattern.forEach((c, i) => { if (c) fixed.push([i, c]); });
  const items = [];
  const counts = { common: 0, name: 0, other: 0 };
  let total = 0;
  for (const e of entries) {
    const w = e.w;
    let ok = w.length === pattern.length;
    for (let k = 0; ok && k < fixed.length; k++) if (w[fixed[k][0]] !== fixed[k][1]) ok = false;
    if (!ok) continue;
    if (cats && !categoriesOf(e.f).some((c) => cats.has(c))) continue;
    total++;
    counts[kindOf(e.t, e.f)]++;
    if (items.length < limit) items.push({ w, tier: e.t, flags: e.f, i: e.i });
  }
  return { total, counts, items };
}
