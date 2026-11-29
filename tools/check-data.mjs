// Sanity checks for public/data after a rebuild. Exits non-zero (and says why) if anything looks wrong.
// Usage: node tools/check-data.mjs [data-dir]
import fs from "node:fs";
import { buildIndex, addWords, solve, MAX_WORD_LEN } from "../public/search.js";

const dir = process.argv[2] || new URL("../public/data/", import.meta.url).pathname;
const problems = [];
const expect = (ok, msg) => { if (!ok) problems.push(msg); };

// ---- the shared word list: one file per length, every line well formed ----
const entries = new Map(); // word -> { tier, flags }
let nWords = 0, totalBytes = 0;
const index = buildIndex("", fs.readFileSync(`${dir}/phrases.txt`, "utf8"));
for (let len = 1; len <= MAX_WORD_LEN; len++) {
  const name = `${dir}/lex/${String(len).padStart(2, "0")}.txt`;
  if (!fs.existsSync(name)) { problems.push(`missing ${name}`); continue; }
  const text = fs.readFileSync(name, "utf8");
  totalBytes += text.length;
  expect(text.length < 6e6, `${name} is ${text.length} bytes (limit 6 MB per file)`);
  let bad = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    const m = /^([1-7])([a-z]+)(?:\t([efsdn]+))?$/.exec(line);
    if (!m || m[2].length !== len) { if (++bad <= 3) problems.push(`${name}: malformed line ${JSON.stringify(line)}`); continue; }
    entries.set(m[2], { tier: Number(m[1]), flags: m[3] || "" });
    nWords++;
  }
  addWords(index, text);
}
expect(nWords > 1_500_000 && nWords < 3_500_000, `word count ${nWords} outside 1.5M-3.5M`);
expect(totalBytes < 45e6, `lex/ is ${totalBytes} bytes (limit 45 MB)`);

// Known words must be there, with sensible tiers and flags (a broken download or filter usually loses these first).
const want = (w, test, what) => { const e = entries.get(w); expect(e && test(e), `${w}: expected ${what}, got ${JSON.stringify(e)}`); };
for (const w of ["the", "about", "table", "house"]) want(w, (e) => e.tier === 1, "tier 1");
for (const w of ["thames", "severn", "nile", "amazon", "devon", "kent", "essex", "alabama", "texas", "ohio", "paris", "london"]) want(w, (e) => e.tier <= 5, "a well-known name (tier <= 5)");
for (const w of ["einstein", "picasso", "shakespeare", "titanic"]) want(w, (e) => e.tier <= 5, "a famous name (tier <= 5)");
for (const w of ["zyzzyva", "sejugal", "blandoid"]) want(w, (e) => e.tier >= 5, "an obscure English word");
want("chat", (e) => e.flags.includes("f"), "a French word too");
want("perro", (e) => e.flags.includes("s") && e.tier >= 6, "Spanish, tier 6+");
want("haus", (e) => e.flags.includes("d") && e.tier >= 6, "German, tier 6+");
want("pinilla", (e) => e.flags === "n" && e.tier === 7, "an obscure surname (tier 7)");

// ---- phrases: multi-word only now (one-word names live in the word list) ----
const phrases = fs.readFileSync(`${dir}/phrases.txt`, "utf8").split("\n").filter(Boolean);
expect(phrases.length > 150_000 && phrases.length < 450_000, `phrase count ${phrases.length} outside 150k-450k`);
expect(phrases.every((l) => /^[A-Za-z][A-Za-z '\-.,&!]*$/.test(l)), "phrases.txt has a malformed line");
expect(phrases.every((l) => /[\s\-]/.test(l)), "phrases.txt has a one-word line (those belong in lex/)");
expect(phrases.join("\n").length < 6e6, "phrases.txt is over 6 MB");

const L = (s) => s.replace(/[^a-z]/gi, "");
const phraseCases = [["Ice cream", [3, 5]], ["Marilyn Monroe", [7, 6]], ["Isle of Wight", [4, 2, 5]], ["New York City", [3, 4, 4]], ["hot dog stand", [3, 3, 5]]];
for (const [p, groups] of phraseCases) {
  const r = solve(index, { letters: L(p), groups, locks: [] });
  expect(r.phrases.some((x) => x.text.toLowerCase() === p.toLowerCase()), `phrase not found: ${p}`);
}
for (const w of ["dormitory", "listen", "silent", "tears", "stare"]) {
  const r = solve(index, { letters: w, groups: null, locks: [] });
  expect(r.words.some((x) => x.w === w), `word not found: ${w}`);
}
if (problems.length) { console.error("DATA CHECK FAILED:\n - " + problems.join("\n - ")); process.exit(1); }
console.log(`data ok: ${nWords} words, ${phrases.length} phrases`);
