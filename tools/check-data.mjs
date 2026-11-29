// Sanity checks for public/data after a rebuild. Exits non-zero (and says why) if anything looks wrong.
// Usage: node tools/check-data.mjs [data-dir]
import fs from "node:fs";
import { buildIndex, addWords, solve, MAX_WORD_LEN, blockHash, DEFS_BLOCK } from "../public/search.js";
import { parseSenses } from "../public/defs.js";

const dir = process.argv[2] || new URL("../public/data/", import.meta.url).pathname;
const problems = [];
const expect = (ok, msg) => { if (!ok) problems.push(msg); };

// ---- the shared word list: one file per length, every line well formed ----
const entries = new Map(); // word -> { tier, flags }
const wordsByLen = new Map(); // length -> words in file order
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
    (wordsByLen.get(len) || wordsByLen.set(len, []).get(len)).push(m[2]);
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

// ---- definitions: every block must belong to its word list, line for line ----
const meta = JSON.parse(fs.readFileSync(`${dir}/meta.json`, "utf8"));
let defFiles = 0, defLines = 0, defWords = 0, defBytes = 0;
const defOf = (w) => { // the stored definition of a word, found the way the app finds it
  const i = wordsByLen.get(w.length).indexOf(w);
  const file = `${dir}/defs/${String(w.length).padStart(2, "0")}/${String(Math.floor(i / DEFS_BLOCK)).padStart(3, "0")}.txt`;
  return fs.readFileSync(file, "utf8").split("\n")[1 + (i % DEFS_BLOCK)];
};
for (const [len, words] of wordsByLen) {
  const nBlocks = Math.ceil(words.length / DEFS_BLOCK);
  expect((meta.defs.blocks[len] || 0) === nBlocks, `meta.json says ${meta.defs.blocks[len]} blocks for length ${len}, expected ${nBlocks}`);
  for (let b = 0; b < nBlocks; b++) {
    const name = `${dir}/defs/${String(len).padStart(2, "0")}/${String(b).padStart(3, "0")}.txt`;
    if (!fs.existsSync(name)) { problems.push(`missing ${name}`); continue; }
    const text = fs.readFileSync(name, "utf8");
    defFiles++; defBytes += text.length;
    const lines = text.split("\n");
    const block = words.slice(b * DEFS_BLOCK, (b + 1) * DEFS_BLOCK);
    if (lines[0] !== "#" + blockHash(block)) { problems.push(`${name}: fingerprint doesn't match the word list`); continue; }
    if (lines.length !== block.length + 2) { problems.push(`${name}: ${lines.length - 2} lines for ${block.length} words`); continue; }
    expect(text.length < 1e6, `${name} is ${text.length} bytes`);
    for (const line of lines.slice(1, -1)) {
      if (!line) continue;
      defWords++;
      if (!line.split("¦").every((x) => /^[efsd][nvarpo]\S/.test(x))) { if (++defLines <= 3) problems.push(`${name}: malformed definition ${JSON.stringify(line.slice(0, 60))}`); }
    }
  }
}
expect(defFiles === meta.defs.files, `${defFiles} definition files but meta.json says ${meta.defs.files}`);
expect(defWords > 0.9 * nWords, `only ${defWords} of ${nWords} words have a definition`);
expect(defBytes < 120e6, `definitions are ${defBytes} bytes (limit 120 MB)`);
const sense = (w) => parseSenses(defOf(w));
expect(/dictionary|reference work|book/i.test(sense("dictionary")[0]?.text || ""), "dictionary has no sensible definition");
expect(sense("perro").some((x) => x.lang === "s" && /dog/i.test(x.text)), "perro should be defined as a Spanish word for dog");
expect(sense("thames").some((x) => /river/i.test(x.text)), "thames should be described as a river");
expect(sense("devon").some((x) => /county|england/i.test(x.text)), "devon should be described as a county");
expect(sense("einstein").length > 0, "einstein has no definition");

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
console.log(`data ok: ${nWords} words, ${phrases.length} phrases, ${defWords} definitions in ${defFiles} files`);
