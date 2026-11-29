// Streams one language's Wiktionary extract (kaikki.org JSONL, from stdin) down to one compact line per entry.
//   curl -sL https://kaikki.org/dictionary/French/kaikki.org-dictionary-French.jsonl | node tools/reduce-kaikki.mjs > fr.tsv
// Output: tab-separated  <lang>  <display word>  <pos>  <glosses, " ; " between senses>  <categories, "," between>
// The raw files are huge (English alone is ~3.4 GB) and are never kept: only this reduced form is cached.
import readline from "node:readline";

const SKIP_POS = new Set([
  "prefix", "suffix", "infix", "affix", "interfix", "circumfix", "character", "symbol", "punct", "phrase", "proverb",
  "prep_phrase", "romanization", "postfix", "combining_form", "diacritic", "num_phrase", "adv_phrase", "det_phrase",
]);
const MAX_SENSES = 3;
const MAX_GLOSS = 120;
// Proper-noun categories worth keeping (rivers, counties, states, places ...); the rest are noise at this size.
const KEEP_CAT = /^(?!.*incorrect language header)(?=.*(river|count(y|ies)|state|province|region|capital|cit(y|ies)|town|countr|island|lake|mountain|sea\b|ocean|borough|district|surname|given name|female given|male given|deity|planet|constellation|^languages$|ethnonym|demonym|brand|company|newspaper|university)).*/i;

const tidy = (g) => {
  g = g.replace(/\s+/g, " ").trim();
  if (g.length <= MAX_GLOSS) return g;
  const cut = g.slice(0, MAX_GLOSS - 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).replace(/[,;:\s]+$/, "") + "…";
};

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let n = 0, kept = 0;
for await (const line of rl) {
  if (!line) continue;
  n++;
  let e;
  try { e = JSON.parse(line); } catch { continue; }
  const word = e.word;
  if (typeof word !== "string" || word.length > 40 || !/^[\p{L}][\p{L}'’\-]*$/u.test(word)) continue; // single tokens only
  if (SKIP_POS.has(e.pos)) continue;
  const glosses = [];
  const cats = new Set();
  for (const s of e.senses || []) {
    if ((s.tags || []).includes("misspelling")) continue;
    let g = (s.glosses || []).filter(Boolean).at(-1);
    // Wiktionary names the base word of an inflected form in a separate field ("form_of"); the gloss alone can be just
    // "first-person plural present indicative". Say which word it is a form of.
    const base = s.form_of?.[0]?.word || s.alt_of?.[0]?.word;
    if (g && base && !g.toLowerCase().includes(base.toLowerCase())) g = `${g} of ${base}`;
    if (g && glosses.length < MAX_SENSES && !glosses.includes(g)) glosses.push(tidy(g));
    if (e.pos === "name") for (const c of s.categories || []) { const name = typeof c === "string" ? c : c.name; if (name && KEEP_CAT.test(name)) cats.add(name.replace(/^en:/, "")); }
  }
  if (!glosses.length) continue;
  kept++;
  console.log([e.lang_code, word, e.pos, glosses.join(" ; "), [...cats].slice(0, 3).join(",")].join("\t"));
}
console.error(`reduced ${kept} of ${n} entries`);
