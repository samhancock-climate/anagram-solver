// Builds the offline data files used by both tabs from public datasets.
//   node tools/build-data.mjs <input-dir> <output-dir>
// Input dir (see tools/README.md; tools/refresh-data.sh fetches everything):
//   scowl-35.txt scowl-50.txt scowl-60.txt scowl-70.txt   SCOWL (British -ise spelling): common English, in 4 tiers
//   kaikki/{en,fr,es,de}.tsv                              Wiktionary entries, reduced by tools/reduce-kaikki.mjs
//   freq-{en,fr,es,de}.txt                                FrequencyWords ("<word> <count>" per line)
//   cities15000.txt admin1CodesASCII.txt admin2Codes.txt countryInfo.txt   GeoNames
//   enwikt-titles.gz                                      English Wiktionary page titles (idioms)
//   views-<yyyymmdd>.txt                                  Wikipedia pageviews per sample day (tools/aggregate-views.mjs)
// Also reads tools/extra-phrases.txt (hand-curated).
//
// Output:
//   lex/NN.txt   the shared word list, one file per word length (01-30). One word per line, best first:
//                "<tier><word>" or "<tier><word>\t<flags>". Tier: 1-4 English by commonness (SCOWL), 5 less common
//                English / well-known names, 6 rare English / common foreign / lesser names, 7 everything else.
//                Flags: e f s d = English / French / Spanish / German word (e alone is left out), n = proper noun.
//   phrases.txt  multi-word phrases and names (one display string per line, best first)
//   meta.json
import fs from "node:fs";
import zlib from "node:zlib";
import readline from "node:readline";

const [, , IN, OUT] = process.argv;
if (!IN || !OUT) throw new Error("usage: build-data.mjs <input-dir> <output-dir>");
fs.mkdirSync(`${OUT}/lex`, { recursive: true });

const MAX_LEN = 30; // same as MAX_LETTERS in core.js
const MIN_LEN_EXTRA = 3; // Wiktionary / foreign / name entries need 3+ letters; 1-2 letter words come from SCOWL only
const strip = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");
const FOLD = { "ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "đ": "d", "ł": "l", "ð": "d", "þ": "th" };
/** "Été" -> "ete", "Straße" -> "strasse": the letters-only form crosswords use. */
const keyOf = (w) => w.toLowerCase().replace(/[ßæœøđłðþ]/g, (c) => FOLD[c]).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]/g, "");

// Bits on each word's record.
const E = 1, F = 2, S = 4, D = 8; // which languages have it as an ordinary word
const NAME = 16, FAMOUS = 32, GIVEN = 64, SURNAME = 128, PLACE = 256;
const LANG_BIT = { en: E, fr: F, es: S, de: D };
const lex = new Map(); // key -> { scowl, bits, fame, ppmEn, ppmFor }
const rec = (k) => lex.get(k) || lex.set(k, { scowl: 0, bits: 0, fame: 0, ppmEn: 0, ppmFor: 0 }).get(k);

// ---------- 1. English: SCOWL tiers 1 (very common) .. 4 (obscure), sizes 35/50/60/70 ----------
const info = new Map(); // lower -> { lowerTier, anyTier }
[35, 50, 60, 70].forEach((size, ti) => {
  const lines = fs.readFileSync(`${IN}/scowl-${size}.txt`, "utf8").split("\n");
  for (const raw of lines.slice(lines.indexOf("---") + 1)) {
    if (!/^[A-Za-z]+$/.test(raw)) continue; // no apostrophes, hyphens, dots
    const lw = raw.toLowerCase();
    const isLower = raw === lw;
    if (!isLower && raw === raw.toUpperCase() && raw.length > 1) continue; // acronyms
    const e = info.get(lw) || { lowerTier: 0, anyTier: 0 };
    if (isLower && !e.lowerTier) e.lowerTier = ti + 1;
    if (!e.anyTier) e.anyTier = ti + 1;
    info.set(lw, e);
  }
});
const tierOf = new Map(); // word -> SCOWL tier, used to keep idioms to common words
for (const [w, e] of info) {
  const r = rec(w);
  // Capitalised-only entries are proper nouns: demote one tier so they rank below ordinary words.
  r.scowl = e.lowerTier || Math.min(e.anyTier + 1, 4);
  r.bits |= e.lowerTier ? E : NAME;
  tierOf.set(w, r.scowl);
}
console.log("SCOWL words:", info.size);

// ---------- 2. Wiktionary (English, French, Spanish, German): obscure words, foreign words, names ----------
const FAMOUS_CAT = /\b(rivers?|count(y|ies)|states of|countries|capitals?|cities in|islands|lakes|mountains|seas|oceans|provinces|constellations|planets|deities)\b/i;
let wiktEntries = 0;
for (const lang of ["en", "fr", "es", "de"]) {
  const file = `${IN}/kaikki/${lang}.tsv`;
  if (!fs.existsSync(file)) throw new Error(`missing ${file} (run tools/fetch-kaikki.sh)`);
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    const [, word, pos, , cats = ""] = line.split("\t");
    const k = keyOf(word);
    if (k.length < MIN_LEN_EXTRA || k.length > MAX_LEN) continue;
    const r = rec(k);
    wiktEntries++;
    if (pos !== "name") { r.bits |= LANG_BIT[lang]; continue; }
    r.bits |= NAME;
    if (/surnames?\b/i.test(cats)) r.bits |= SURNAME;
    if (/given names?\b/i.test(cats)) r.bits |= GIVEN;
    if (FAMOUS_CAT.test(cats)) r.bits |= FAMOUS;
    if (/(^|,)(Places|Towns|Villages|Municipalities|Boroughs|Districts)\b/i.test(cats)) r.bits |= PLACE;
  }
}
console.log("wiktionary entries used:", wiktEntries);

// ---------- 3. word frequency (ranks the rare English and the foreign words) ----------
for (const lang of ["en", "fr", "es", "de"]) {
  const counts = new Map();
  let total = 0;
  for (const line of fs.readFileSync(`${IN}/freq-${lang}.txt`, "utf8").split("\n")) {
    const sp = line.lastIndexOf(" ");
    if (sp < 1) continue;
    const w = line.slice(0, sp);
    const n = Number(line.slice(sp + 1));
    total += n;
    if (!/^\p{L}+$/u.test(w)) continue; // skip tokens with apostrophes, digits ...
    const k = keyOf(w);
    counts.set(k, (counts.get(k) || 0) + n);
  }
  for (const [k, n] of counts) {
    const r = lex.get(k);
    if (!r) continue;
    const ppm = (n / total) * 1e6;
    if (lang === "en") r.ppmEn = ppm; else r.ppmFor = Math.max(r.ppmFor, ppm);
  }
}

// ---------- 4. names and phrases ----------
const WIKI_MAX = 110000; // most-viewed Wikipedia titles to consider
const WIKT_MAX_TIER = 3; // idioms must be made of reasonably common words (SCOWL size <= 60)
const phrases = new Map(); // key -> { display, score, wikt }
const lettersOf = (s) => s.replace(/[^A-Za-z]/g, "");
/** A one-word name (Wikipedia title, city ...). Ordinary English words are left alone ("Table" is the furniture). */
function addName(display, fame, bits = 0) {
  const k = keyOf(display);
  if (k.length < MIN_LEN_EXTRA || k.length > MAX_LEN) return;
  const r = lex.get(k);
  if (r && (r.bits & E) && !(r.bits & NAME)) return;
  const x = rec(k);
  x.bits |= NAME | bits;
  x.fame += fame;
}
function add(display, score, { wikt = false } = {}) {
  display = strip(display).replace(/\s+/g, " ").trim();
  if (!/^[A-Za-z][A-Za-z '\-.,&!]*$/.test(display)) return;
  const tokens = display.split(/[\s\-]+/).filter(Boolean);
  if (tokens.length === 1) { addName(display, score); return; } // one-word names live in the shared word list
  const letters = lettersOf(display);
  if (letters.length < 4 || letters.length > 22) return;
  if (tokens.length > 6) return;
  const key = display.toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ");
  const prev = phrases.get(key);
  if (prev) {
    prev.score += score;
    if (wikt && !prev.wikt) { prev.display = display; prev.wikt = true; } // lowercase idiom form wins
  } else phrases.set(key, { display, score, wikt });
}

// GeoNames: countries, states / provinces, counties and districts (names that are a single word)
{
  const rows = (f) => fs.readFileSync(`${IN}/${f}`, "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));
  for (const c of rows("countryInfo.txt")) if (c[4] && !/\s/.test(c[4].trim())) addName(strip(c[4]), 0, FAMOUS | PLACE);
  for (const c of rows("admin1CodesASCII.txt")) if (c[2] && !/\s/.test(c[2].trim())) addName(c[2], 0, FAMOUS | PLACE);
  const GENERIC = /\s+(County|District|Province|Region|Municipality|Borough|Parish|Department|Prefecture|Governorate|Canton|Oblast|Raion)$/i;
  for (const c of rows("admin2Codes.txt")) {
    const name = (c[2] || c[1] || "").replace(GENERIC, "").replace(/^(County|City|Borough) of /i, "").trim();
    if (name && !/\s/.test(name)) addName(name, 0, /^(GB|IE)\./.test(c[0]) ? FAMOUS | PLACE : PLACE);
  }
}

// Wikipedia: pageviews averaged over several sample days (views-<yyyymmdd>.txt, lines "<Title> <count>").
const viewsDays = fs.readdirSync(IN).filter((f) => /^views-\d+\.txt$/.test(f)).sort();
{
  if (!viewsDays.length) throw new Error(`no views-<date>.txt files in ${IN}`);
  const views = new Map();
  const SKIP = /^(List|Lists|Index|Outline|Timeline|Deaths|Wikipedia|Main_Page|Portal|Template|Special|Help)(_|$)/;
  for (const file of viewsDays) {
    const rl = readline.createInterface({ input: fs.createReadStream(`${IN}/${file}`) });
    for await (const line of rl) {
      const sp = line.lastIndexOf(" ");
      let t = line.slice(0, sp);
      if (t.includes(":") || SKIP.test(t) || /[0-9]/.test(t)) continue;
      try { t = decodeURIComponent(t); } catch { continue; }
      t = t.replace(/_\(.*\)$/, "").replace(/_/g, " ");
      views.set(t, (views.get(t) || 0) + Number(line.slice(sp + 1)));
    }
  }
  const top = [...views].sort((a, b) => b[1] - a[1]).slice(0, WIKI_MAX);
  let surnames = 0;
  for (const [t, v] of top) {
    const daily = v / viewsDays.length; // average daily views
    add(t, daily);
    // "Albert Einstein" makes "Einstein" a famous surname: credit it with the views of the people who carry it.
    const parts = t.split(" ");
    if (parts.length === 2) {
      const g = lex.get(keyOf(parts[0])), s = lex.get(keyOf(parts[1]));
      if (g && s && g.bits & GIVEN && s.bits & SURNAME) { s.fame += daily; surnames++; }
    }
  }
  console.log(`wikipedia titles kept: ${top.length} (from ${viewsDays.length} days) | lowest avg daily views: ${Math.round(top.at(-1)[1] / viewsDays.length)} | famous-person surname credits: ${surnames}`);
}

// GeoNames: towns and cities with population >= 15,000.
for (const line of fs.readFileSync(`${IN}/cities15000.txt`, "utf8").split("\n")) {
  const f = line.split("\t");
  if (f.length < 15) continue;
  const name = f[2] || f[1];
  const pop = Number(f[14]);
  // Multi-word cities are ranked among the phrases by population. A one-word city's fame is capped, or the very
  // big (mostly Chinese) cities would outrank genuinely famous names that Wikipedia readers look up far more.
  if (/[\s\-]/.test(name.trim())) add(name, pop / 50); else addName(strip(name), Math.min(500, pop / 20000));
}

// Wiktionary: multi-word lowercase entries whose every word is a known English word (idioms, phrasal verbs).
{
  const rl = readline.createInterface({ input: fs.createReadStream(`${IN}/enwikt-titles.gz`).pipe(zlib.createGunzip()) });
  let kept = 0;
  for await (const t of rl) {
    if (!/^[a-z]+(_[a-z]+){1,2}$/.test(t)) continue; // 2-3 words
    const toks = t.split("_");
    if (!toks.every((w) => (tierOf.get(w) || 9) <= WIKT_MAX_TIER)) continue;
    if (toks.join("").length > 18) continue;
    add(toks.join(" "), 30, { wikt: true });
    kept++;
  }
  console.log("wiktionary idioms kept:", kept);
}

// Hand-curated answers (tools/extra-phrases.txt): always kept, and ranked above everything else.
{
  const extra = fs.existsSync(new URL("./extra-phrases.txt", import.meta.url))
    ? fs.readFileSync(new URL("./extra-phrases.txt", import.meta.url), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    : [];
  extra.forEach((p) => add(p, 1e12, { wikt: true }));
  console.log("curated phrases:", extra.length);
}

const ranked = [...phrases.values()].sort((a, b) => b.score - a.score || a.display.localeCompare(b.display));
fs.writeFileSync(`${OUT}/phrases.txt`, ranked.map((p) => p.display).join("\n") + "\n");
console.log("phrases:", ranked.length);

// ---------- 5. tiers, order and output ----------
// How many words get the better tier. Chosen by looking at the data (see tools/lex-report.mjs).
const EN_TIER5 = 60000; // rarer English words that are still seen in text
const FOREIGN_TIER6 = 40000; // everyday French / Spanish / German words
const FAME_TIER5 = 25000; // the best-known names
const ranksOf = (sel) => { // rank (0 = best) of each key among those the selector scores > 0
  const order = [...lex].map(([k, r]) => [k, sel(r)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  return new Map(order.map(([k], i) => [k, i]));
};
const enRank = ranksOf((r) => (r.scowl || !(r.bits & E) ? 0 : r.ppmEn));
const foreignRank = ranksOf((r) => (r.scowl || !(r.bits & (F | S | D)) ? 0 : r.ppmFor));
const fameRank = ranksOf((r) => (r.bits & NAME && !r.scowl ? r.fame : 0));

const byLen = new Map();
const tierCounts = new Array(8).fill(0);
for (const [k, r] of lex) {
  if (k.length > MAX_LEN || (k.length < MIN_LEN_EXTRA && !r.scowl)) continue;
  let tier = r.scowl;
  if (!tier) {
    const options = [];
    if (r.bits & E) options.push((enRank.get(k) ?? 1e9) < EN_TIER5 ? 5 : 6);
    if (r.bits & NAME) options.push(r.bits & FAMOUS || (fameRank.get(k) ?? 1e9) < FAME_TIER5 ? 5 : r.bits & (GIVEN | PLACE) || r.fame > 0 ? 6 : 7);
    if (r.bits & (F | S | D)) options.push((foreignRank.get(k) ?? 1e9) < FOREIGN_TIER6 ? 6 : 7);
    if (!options.length) continue;
    tier = Math.min(...options);
  }
  // Order within a tier: the best of its English frequency, its foreign frequency (a little lower) and its fame as a name.
  const score = Math.max(
    r.bits & E ? Math.log10(r.ppmEn + 0.001) : -9,
    r.bits & (F | S | D) ? Math.log10(r.ppmFor + 0.001) - 0.7 : -9,
    r.bits & NAME ? Math.log10(r.fame + 1) - 2 : -9, // fame is views per day, ppm is per million words: -2 lines them up
  );
  const flags = (r.bits & E ? "e" : "") + (r.bits & F ? "f" : "") + (r.bits & S ? "s" : "") + (r.bits & D ? "d" : "") + (r.bits & NAME ? "n" : "");
  tierCounts[tier]++;
  (byLen.get(k.length) || byLen.set(k.length, []).get(k.length)).push({ k, tier, score, flags: flags === "e" ? "" : flags });
}
let total = 0;
for (let len = 1; len <= MAX_LEN; len++) {
  const arr = (byLen.get(len) || []).sort((a, b) => a.tier - b.tier || b.score - a.score || (a.k < b.k ? -1 : 1));
  total += arr.length;
  fs.writeFileSync(`${OUT}/lex/${String(len).padStart(2, "0")}.txt`, arr.map((x) => x.tier + x.k + (x.flags ? "\t" + x.flags : "")).join("\n") + (arr.length ? "\n" : ""));
}
console.log("words:", total, "| by tier:", tierCounts.slice(1).map((n, i) => `${i + 1}:${n}`).join(" "));
fs.writeFileSync(`${OUT}/meta.json`, JSON.stringify({
  built: new Date().toISOString().slice(0, 10), viewsDays: viewsDays.map((f) => f.slice(6, -4)),
  words: total, phrases: ranked.length,
}, null, 2) + "\n");
console.log("top 15 phrases:", ranked.slice(0, 15).map((p) => p.display).join(" | "));
