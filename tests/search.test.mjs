import assert from "node:assert/strict";
import * as s from "../public/search.js";
import * as c from "../public/core.js";

assert.deepEqual(s.groupsOf("Isle of Wight"), [4, 2, 5]);
assert.deepEqual(s.groupsOf("Hot-dog stand"), [3, 3, 5]);
assert.equal(s.enumOf("Hot-dog stand"), "3-3,5");
assert.equal(s.enumOf("ice cream"), "3,5");
assert.equal(s.enumOf("Ocean's Eleven"), "6,6");

const words = ["1tears","2stare","2aster","3tares","4serta","1ice","1cream","1mica","2acre","1a","1cat","1act","3tac","1ream","2care","1crime","1ace","1sea","1the"].join("\n");
const phrases = ["Ice cream","Marie Cecca"].join("\n");
const idx = s.buildIndex(words, phrases);

let r = s.solve(idx, { letters: "TEARS", groups: null, locks: [] });
assert.deepEqual(r.words.map(w => w.w), ["tears", "stare", "aster", "tares", "serta"]); // tier, then the word list's own order
r = s.solve(idx, { letters: "TEARS", groups: [5], locks: [{ pos: 0, ch: "s" }] });
assert.deepEqual(r.words.map(w => w.w), ["stare", "serta"]);

r = s.solve(idx, { letters: "icecream", groups: [3, 5], locks: [] });
assert.deepEqual(r.phrases.map(p => p.text), ["Ice cream"]); // direct phrase lookup, exact lengths
assert.ok(r.combos.some(x => x.text === "ace crime"), JSON.stringify(r.combos)); // 3 + 5 letters
assert.ok(r.combos.every(x => x.text.split(" ")[0].length === 3));
r = s.solve(idx, { letters: "icecream", groups: [5, 3], locks: [] });
assert.deepEqual(r.phrases, []); // wrong lengths -> not a match
r = s.solve(idx, { letters: "icecream", groups: null, locks: [] });
assert.equal(r.phrases.length, 1); // no lengths -> any split
assert.deepEqual(r.combos, []);    // combos need lengths
r = s.solve(idx, { letters: "icecream", groups: [3, 5], locks: [{ pos: 3, ch: "c" }] });
assert.ok(r.combos.every(x => x.text.split(" ")[1][0] === "c"), JSON.stringify(r.combos));
// tier filter: "tac" is tier 3 -> hidden unless includeRare
r = s.solve(idx, { letters: "tacact", groups: [3, 3], locks: [] });
assert.ok(!r.combos.some(x => x.text.includes("tac")));
r = s.solve(idx, { letters: "tacact", groups: [3, 3], locks: [], includeRare: true });
assert.ok(r.combos.some(x => x.text.includes("tac")));

// word-list lines can carry flags; the index loads one length at a time and can forget a length again
{
  const lex = ["1tears", "5teras\tn", "6arest\tfs", "7taser\tsdn"].join("\n");
  const one = s.buildIndex("", "");
  s.addWords(one, lex);
  const hits = s.solve(one, { letters: "tears", groups: null, locks: [] }).words;
  assert.deepEqual(hits.map((h) => [h.w, h.tier, h.flags]), [["tears", 1, ""], ["teras", 5, "n"], ["arest", 6, "fs"], ["taser", 7, "sdn"]]);
  s.dropWords(one, 5);
  assert.deepEqual(s.solve(one, { letters: "tears", groups: null, locks: [] }).words, []);
  s.addWords(one, "1stare");
  assert.deepEqual(s.solve(one, { letters: "tears", groups: null, locks: [] }).words.map((h) => h.w), ["stare"]); // sig map rebuilt after a reload
}
assert.deepEqual(s.lengthsNeeded({ letters: "tears", groups: null }), [5]);
assert.deepEqual(s.lengthsNeeded({ letters: "icecream", groups: [3, 5] }), [3, 5]);
assert.deepEqual(s.lengthsNeeded({ letters: "aabbcc", groups: [2, 2, 2] }), [2]);
assert.deepEqual(s.lengthsNeeded({ letters: "icecream", groups: [4, 5] }), [8]); // lengths that don't add up are ignored
assert.deepEqual(s.lengthsNeeded({ letters: "tears", groups: [5] }), [5]);
assert.equal(s.describeWord({ tier: 1, flags: "" }), "");
assert.equal(s.describeWord({ tier: 3, flags: "" }), "rare");
assert.equal(s.describeWord({ tier: 6, flags: "e" }), "rare");
assert.equal(s.describeWord({ tier: 3, flags: "n" }), "proper noun");
assert.equal(s.describeWord({ tier: 6, flags: "s" }), "Spanish");
assert.equal(s.describeWord({ tier: 6, flags: "fsn" }), "French / Spanish");
assert.equal(s.describeWord({ tier: 1, flags: "efs" }), ""); // an everyday English word that also exists in French needs no label

// fillAnswer
const e = c.makeEntry("TEARS");
assert.ok(c.fillAnswer(e, "stare"));
assert.equal(c.arrangement(e), "STARE");
e.locks[0] = true; // S locked
assert.ok(c.fillAnswer(e, "SATER") === true);
assert.equal(c.arrangement(e), "SATER");
assert.ok(!c.fillAnswer(e, "tears")); // locked S in the wrong place -> refuse
assert.equal(c.arrangement(e), "SATER"); // unchanged
assert.ok(!c.fillAnswer(e, "teary")); // letters we don't have
const dup = c.makeEntry("ICECREAM");
assert.ok(c.fillAnswer(dup, "ice cream"));
assert.equal(c.arrangement(dup), "ICECREAM");
console.log("search ok");

// ---- pattern search ----
{
  const p = await import("../public/pattern.js");
  assert.deepEqual(p.categoriesOf(""), ["e"]);
  assert.deepEqual(p.categoriesOf("efsdn"), ["e", "f", "s", "d"]); // a word that is also a name counts as the word
  assert.deepEqual(p.categoriesOf("n"), ["n"]);
  assert.deepEqual(p.categoriesOf("sd"), ["s", "d"]);
  const lex = ["1store", "1stare", "3stire\tn", "4stove", "6stira\tfs", "7stora\tn", "1tears", "1patio\tefsd"].join("\n");
  const idx = s.addWords(s.buildIndex("", ""), lex);
  const five = idx.byLen.get(5);
  const pat = (str) => [...str].map((c) => (c === "?" ? "" : c));
  let r = p.matchPattern(five, pat("st?re"));
  assert.deepEqual(r.items.map((x) => x.w), ["store", "stare", "stire"]); // in the word list's own (best-first) order
  assert.equal(r.total, 3);
  r = p.matchPattern(five, pat("st?re"), { limit: 2 });
  assert.deepEqual([r.items.length, r.total], [2, 3]); // total counts everything, items are capped
  r = p.matchPattern(five, pat("?????"));
  assert.equal(r.total, five.length); // no letters known: everything fits
  assert.equal(p.matchPattern(five, pat("zzzzz")).total, 0);
  assert.equal(p.matchPattern(five, pat("st?r?")).total, 5);
  assert.equal(p.matchPattern(idx.byLen.get(4) || [], pat("st??")).total, 0); // nothing of that length loaded
  const only = (...c) => new Set(c);
  assert.deepEqual(p.matchPattern(five, pat("st???"), { cats: only("e") }).items.map((x) => x.w), ["store", "stare", "stove"]);
  assert.deepEqual(p.matchPattern(five, pat("st???"), { cats: only("n") }).items.map((x) => x.w), ["stire", "stora"]); // names only
  assert.deepEqual(p.matchPattern(five, pat("st???"), { cats: only("f") }).items.map((x) => x.w), ["stira"]);
  assert.deepEqual(p.matchPattern(five, pat("?????"), { cats: only("d") }).items.map((x) => x.w), ["patio"]); // patio is also German
  assert.equal(p.matchPattern(five, pat("t????"), { cats: only("e", "n", "f", "s", "d") }).items[0].w, "tears");
}
// counts: common (everyday English, tiers 1-2) / name (proper noun only) / other (rarer English, foreign)
{
  const p = await import("../public/pattern.js");
  assert.equal(p.kindOf(1, ""), "common");
  assert.equal(p.kindOf(2, "ef"), "common");
  assert.equal(p.kindOf(3, ""), "other"); // tier 3+ is what the lists label "rare"
  assert.equal(p.kindOf(1, "n"), "name");
  assert.equal(p.kindOf(5, "n"), "name");
  assert.equal(p.kindOf(1, "en"), "common"); // an everyday word that is also a name is just a word
  assert.equal(p.kindOf(6, "sd"), "other");
  const idx = s.addWords(s.buildIndex("", ""), ["1store", "2stare", "3stire\tn", "4stove", "6stira\tfs", "7stora\tn"].join("\n"));
  const r = p.matchPattern(idx.byLen.get(5), ["s", "t", "", "r", "e"]);
  assert.deepEqual(r.counts, { common: 2, name: 1, other: 0 }); // store+stare / stire (stove, stira and stora don't fit st?re)
  assert.equal(r.counts.common + r.counts.name + r.counts.other, r.total);
  assert.deepEqual(r.items.map((x) => x.i), [0, 1, 2]); // each result knows its line number in the list (for its definition)
  const names = p.matchPattern(idx.byLen.get(5), ["s", "t", "", "", ""], { cats: new Set(["n"]) });
  assert.deepEqual(names.counts, { common: 0, name: 2, other: 0 }); // counts follow the filters
}
// definitions
{
  const d = await import("../public/defs.js");
  assert.deepEqual(d.parseSenses("enA large dog¦fnchat¦spmal"), [
    { lang: "e", pos: "noun", text: "A large dog" }, { lang: "f", pos: "noun", text: "chat" }, { lang: "s", pos: "name", text: "mal" }]);
  assert.deepEqual(d.parseSenses(""), []);
  assert.deepEqual(d.parseSenses(undefined), []);
  assert.deepEqual(d.parseSenses("eo"), []); // a sense with no text is ignored
  assert.equal(d.parseSenses("eoof")[0].pos, ""); // "other" parts of speech get no label
  assert.equal(s.blockHash(["a", "b"]), s.blockHash(["a", "b"]));
  assert.notEqual(s.blockHash(["a", "b"]), s.blockHash(["b", "a"]));
  assert.notEqual(s.blockHash(["ab"]), s.blockHash(["a", "b"])); // word boundaries count
  assert.equal(s.DEFS_BLOCK, 2000);
  // the word list's line numbers: per length, counting from 0, restarting when a length is reloaded
  const idx = s.addWords(s.buildIndex("", ""), ["1the", "1and", "1cat", "1on"].join("\n"));
  assert.deepEqual(idx.byLen.get(3).map((e) => e.i), [0, 1, 2]);
  assert.equal(idx.byLen.get(3).length, 3);
  s.dropWords(idx, 3);
  s.addWords(idx, "1the\n1and");
  assert.deepEqual(idx.byLen.get(3).map((e) => e.i), [0, 1]);
  assert.deepEqual(s.solve(idx, { letters: "the", groups: null, locks: [] }).words.map((x) => x.i), [0]);
}
// filters and history
{
  const p = await import("../public/pattern.js");
  assert.deepEqual(p.catsOf(["e", "n", "x"]), ["e", "n", "f", "s", "d"]);
  assert.deepEqual(p.catsOf(["x"]), ["f", "s", "d"]);
  assert.deepEqual(p.catsOf(["n"]), ["n"]);
  assert.deepEqual(p.normaliseKinds(["e", "n", "f", "s", "d"]), ["e", "n", "x"]); // saved by the earlier five-way filters
  assert.deepEqual(p.normaliseKinds(["e", "s"]), ["e", "x"]);
  assert.deepEqual(p.normaliseKinds(["n"]), ["n"]);
  assert.deepEqual(p.normaliseKinds(["x", "e"]), ["e", "x"]);
  assert.deepEqual(p.normaliseKinds(undefined), ["e", "n", "x"]);
  assert.deepEqual(p.normaliseKinds([]), ["e", "n", "x"]);
  assert.deepEqual(p.normaliseKinds(["zzz"]), ["e", "n", "x"]);
  assert.equal(p.patternText(["s", "t", "", "r", "e"]), "ST·RE");
  const good = { id: "a1", n: 5, cells: ["s", "t", "", "r", "e"], updatedAt: 5 };
  const clean = p.sanitizePatternHistory([good, good, { ...good, id: "b" }, { ...good, id: "c", n: 9 }, { ...good, id: "d", cells: ["", "", "", "", ""] },
    { ...good, id: "e", cells: ["S", "t", "", "r", "e"] }, { ...good, id: "f", n: 2, cells: ["a", "b"] }, null, 5, { id: 3 }, { ...good, id: "g", updatedAt: "x" }]);
  assert.deepEqual(clean.map((e) => e.id), ["a1", "b", "g"]); // duplicates, wrong lengths, empty patterns and junk are dropped
  assert.equal(clean[2].updatedAt, 0);
  assert.deepEqual(p.sanitizePatternHistory("nope"), []);
  assert.equal(p.sanitizePatternHistory(Array.from({ length: 10 }, (_, i) => ({ ...good, id: "x" + i })), 4).length, 4);
}
console.log("pattern ok");
