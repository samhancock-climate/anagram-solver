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
//   defs/NN/BBB.txt  definitions for the words of lex/NN.txt, in blocks of DEFS_BLOCK words, line for line.
//                First line "#<fingerprint of the block's words>"; then one line per word: its senses joined by "¦",
//                each sense = <language letter e/f/s/d><part of speech n/v/a/r/p/o><text>. Blank = nothing known.
//   phrases.txt  multi-word phrases and names (one display string per line, best first)
//   meta.json
import fs from "node:fs";
import zlib from "node:zlib";
import readline from "node:readline";
import os from "node:os";
import path from "node:path";
import { blockHash, DEFS_BLOCK } from "../public/search.js";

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
const rec = (k) => lex.get(k) || lex.set(k, { scowl: 0, bits: 0, fame: 0, ppmEn: 0, ppmFor: 0, defs: null, geo: "" }).get(k);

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
const POS_LETTER = { noun: "n", verb: "v", adj: "a", adv: "r", name: "p" }; // anything else is "o"
const LANG_LETTER = { en: "e", fr: "f", es: "s", de: "d" };
const clip = (t, max) => (t.length <= max ? t : t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…").replace(/[\t\n¦]/g, " ");
const FORM_WORDS = /person|singular|plural|tense|participle|subjunctive|indicative|imperative|infinitive|gerund|feminine|masculine|neuter|inflection|genitive|dative|accusative|nominative|comparative|superlative|diminutive|conditional|preterite|present|past|future/i;
/** "second-person singular imperfect subjunctive of embestir" is long and says little: keep just "form of embestir". */
function shortForm(gloss, keepUpTo) {
  const m = /^[^,;:]+ of ([\p{L}'\-]+)$/u.exec(gloss);
  return m && gloss.length > keepUpTo && FORM_WORDS.test(gloss) ? `form of ${m[1]}` : gloss;
}
// Wiktionary gives an inflected word only as a pointer ("plural of frat"). For everyday words we also quote what the
// base word means, so "frats" reads "plural of frat — Shortened form of fraternity" rather than just "plural of frat".
const FORM_OF = /^([^,;:]+) of ([\p{L}'\-]+)\.?$/u;
const FORM_HINT = /person|singular|plural|tense|participle|subjunctive|indicative|imperative|infinitive|gerund|feminine|masculine|neuter|inflection|genitive|dative|accusative|nominative|comparative|superlative|diminutive|conditional|preterite|present|past|future|\bform\b|spelling|alternative|obsolete|dated|archaic|variant/i;
const isFormOf = (text) => { const m = FORM_OF.exec(text); return !!m && FORM_HINT.test(m[1]); };
function withMeaning(def) {
  const [letter, pos] = def;
  const m = FORM_OF.exec(def.slice(2));
  if (!m || !FORM_HINT.test(m[1])) return def;
  const base = lex.get(keyOf(m[2]));
  if (!base?.defs) return def;
  const ok = base.defs.filter((x) => x[0] === letter && !isFormOf(x.slice(2)));
  // The base word's sense with the same part of speech. A plural may borrow another non-verb sense, but a verb form
  // must not borrow a noun's meaning ("lemons" as a verb is not "a yellowish citrus fruit").
  const pick = ok.find((x) => x[1] === pos) || (pos === "v" ? null : ok.find((x) => x[1] !== "v"));
  if (!pick || pick.slice(2).toLowerCase() === m[2].toLowerCase()) return def; // nothing to add ("plural of nova" + "nova")
  const how = m[1].replace(/third-person singular simple present indicative/i, "3rd person singular present");
  return letter + pos + clip(`${how} of ${m[2]} \u2014 ${pick.slice(2)}`, letter === "e" ? 130 : 80);
}
/**
 * English entries are collected first (r.en) and chosen afterwards by finishEnglish(): one sense per part of speech, so a
 * word that is both a noun and a verb gets both. Foreign words keep one very short sense per language.
 */
function addDefinition(r, lang, pos, gloss) {
  const letter = LANG_LETTER[lang];
  const p = POS_LETTER[pos] || "o";
  const glosses = gloss.split(" ; ").filter(Boolean).map((g) => shortForm(g, lang === "en" ? 60 : 32));
  if (!glosses.length) return;
  if (lang === "en") { (r.en ||= []).push({ p, glosses }); return; }
  r.defs ||= [];
  if (r.defs.length < 3 && !r.defs.some((d) => d[0] === letter)) r.defs.push(letter + p + clip(glosses[0], 50));
}
/** Picks up to two English senses (3 senses in all, English first). */
function finishEnglish(r) {
  const es = r.en;
  r.en = null;
  const senses = [];
  const seen = new Set();
  for (const e of es) {
    if (senses.length >= 2 || seen.has(e.p)) continue; // one sense per part of speech
    seen.add(e.p);
    senses.push("e" + e.p + clip(e.glosses[0], senses.length ? 80 : 110));
  }
  if (senses.length === 1 && es[0].glosses[1] && es[0].p !== "p") { // only one part of speech: a second meaning of it
    const second = "e" + es[0].p + clip(es[0].glosses[1], 80);
    if (!senses.includes(second)) senses.push(second);
  }
  r.defs = [...senses, ...(r.defs || [])].slice(0, 3);
}
let wiktEntries = 0;
for (const lang of ["en", "fr", "es", "de"]) {
  const file = `${IN}/kaikki/${lang}.tsv`;
  if (!fs.existsSync(file)) throw new Error(`missing ${file} (run tools/fetch-kaikki.sh)`);
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    const [, word, pos, gloss = "", cats = ""] = line.split("\t");
    const k = keyOf(word);
    if (k.length < MIN_LEN_EXTRA || k.length > MAX_LEN) continue;
    const r = rec(k);
    wiktEntries++;
    addDefinition(r, lang, pos, gloss);
    if (pos !== "name") { r.bits |= LANG_BIT[lang]; continue; }
    r.bits |= NAME;
    if (/surnames?\b/i.test(cats)) r.bits |= SURNAME;
    if (/given names?\b/i.test(cats)) r.bits |= GIVEN;
    if (FAMOUS_CAT.test(cats)) r.bits |= FAMOUS;
    if (/(^|,)(Places|Towns|Villages|Municipalities|Boroughs|Districts)\b/i.test(cats)) r.bits |= PLACE;
  }
}
for (const r of lex.values()) if (r.en) finishEnglish(r);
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
function addName(display, fame, bits = 0, geo = "") {
  const k = keyOf(display);
  if (k.length < MIN_LEN_EXTRA || k.length > MAX_LEN) return;
  const r = lex.get(k);
  if (r && (r.bits & E) && !(r.bits & NAME)) return;
  const x = rec(k);
  x.bits |= NAME | bits;
  x.fame += fame;
  if (geo && !x.geo) x.geo = geo; // a plain description of where it is, used if Wiktionary has none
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
const countryName = new Map(); // ISO code -> country name
{
  const rows = (f) => fs.readFileSync(`${IN}/${f}`, "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));
  const CONTINENT = { AF: "Africa", AS: "Asia", EU: "Europe", NA: "North America", SA: "South America", OC: "Oceania", AN: "Antarctica" };
  for (const c of rows("countryInfo.txt")) {
    countryName.set(c[0], c[4]);
    if (c[4] && !/\s/.test(c[4].trim())) addName(strip(c[4]), 0, FAMOUS | PLACE, `country in ${CONTINENT[c[8]] || "the world"}`);
  }
  const of = (code) => countryName.get(code.split(".")[0]) || "";
  for (const c of rows("admin1CodesASCII.txt")) {
    if (c[2] && !/\s/.test(c[2].trim())) addName(c[2], 0, FAMOUS | PLACE, `state or region of ${of(c[0])}`.replace(/ of $/, ""));
  }
  const GENERIC = /\s+(County|District|Province|Region|Municipality|Borough|Parish|Department|Prefecture|Governorate|Canton|Oblast|Raion)$/i;
  for (const c of rows("admin2Codes.txt")) {
    const name = (c[2] || c[1] || "").replace(GENERIC, "").replace(/^(County|City|Borough) of /i, "").trim();
    if (name && !/\s/.test(name)) addName(name, 0, /^(GB|IE)\./.test(c[0]) ? FAMOUS | PLACE : PLACE, `county or district in ${of(c[0])}`.replace(/ in $/, ""));
  }
}

// Wikipedia: pageviews averaged over several sample days (views-<yyyymmdd>.txt, lines "<Title> <count>").
const viewsDays = fs.readdirSync(IN).filter((f) => /^views-\d+\.txt$/.test(f)).sort();
const WIKI_DESC_MAX = 25000; // how many well-known names / people get a short description from Wikipedia
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Short descriptions ("Irish-born British figurative painter (1909-1992)") from Wikipedia's public API, cached on disk. */
async function wikiDescriptions(titles) {
  const cacheFile = process.env.AW_WIKIDESC || `${os.homedir()}/.cache/a-ragman-solver/wikidesc.json`;
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, "utf8")); } catch { /* first run */ }
  const missing = titles.filter((t) => !(t in cache));
  const save = () => { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(cache)); };
  if (missing.length && !process.env.AW_NO_WIKIDESC) {
    console.log(`wikipedia descriptions: fetching ${missing.length} (${titles.length - missing.length} already cached)`);
    let failed = 0;
    const request = async (batch) => { // one API call for up to 50 titles; null if it keeps failing
      const params = new URLSearchParams({ action: "query", format: "json", formatversion: "2", prop: "description", maxlag: "5", titles: batch.join("|") });
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const r = await fetch("https://en.wikipedia.org/w/api.php?" + params, { headers: { "User-Agent": "xword-helper-data-build/1.0" } });
          const j = r.ok ? await r.json() : null;
          if (j && !j.error) return j;
        } catch { /* try again */ }
        await sleep(2000 * (attempt + 1));
      }
      return null;
    };
    const record = (batch, data) => {
      const normalized = new Map((data.query.normalized || []).map((n) => [n.from, n.to]));
      const pages = new Map(data.query.pages.map((pg) => [pg.title, pg]));
      for (const t of batch) { const pg = pages.get(normalized.get(t) || t); cache[t] = pg && !pg.missing && pg.description ? pg.description : ""; }
    };
    for (let i = 0; i < missing.length; i += 50) { // 50 titles per request; one request at a time, politely
      const batch = missing.slice(i, i + 50);
      const data = await request(batch);
      if (data) record(batch, data);
      else for (const t of batch) { // one odd title can sink a whole batch: go one by one, and give up on any title that still fails
        const one = await request([t]);
        if (one) record([t], one); else { cache[t] = ""; failed++; }
      }
      if (i % 1000 === 0) { save(); process.stdout.write(`  ${Math.min(i + 50, missing.length)}/${missing.length}\r`); }
      await sleep(150);
    }
    save();
    console.log(`  done${failed ? `, ${failed} titles skipped (no answer from the API)` : ""}`);
  }
  return cache;
}
{
  if (!viewsDays.length) throw new Error(`no views-<date>.txt files in ${IN}`);
  const SKIP = /^(List|Lists|Index|Outline|Timeline|Deaths|Wikipedia|Main_Page|Portal|Template|Special|Help)(_|$)/;
  /** "Francis_Bacon_(artist) 780" -> { t: "Francis Bacon", raw: "Francis Bacon (artist)", count: 780 } */
  const parseViews = (line) => {
    const sp = line.lastIndexOf(" ");
    let t = line.slice(0, sp);
    if (t.includes(":") || SKIP.test(t) || /[0-9]/.test(t)) return null;
    try { t = decodeURIComponent(t); } catch { return null; }
    return { t: t.replace(/_\(.*\)$/, "").replace(/_/g, " "), raw: t.replace(/_/g, " "), count: Number(line.slice(sp + 1)) };
  };
  const eachViewsLine = async (fn) => {
    for (const file of viewsDays) {
      const rl = readline.createInterface({ input: fs.createReadStream(`${IN}/${file}`) });
      for await (const line of rl) { const v = parseViews(line); if (v) fn(v); }
    }
  };
  const views = new Map();
  await eachViewsLine(({ t, count }) => views.set(t, (views.get(t) || 0) + count));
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

  // Titles with their bracketed type kept ("Titanic (1997 film)", "Francis Bacon (artist)"), for one- and two-word titles.
  const topSet = new Set(top.map(([t]) => t));
  const rawViews = new Map();
  await eachViewsLine(({ t, raw, count }) => { if (topSet.has(t) && t.split(" ").length <= 2) rawViews.set(raw, (rawViews.get(raw) || 0) + count); });
  const plain = (title) => title.replace(/ \(.*\)$/, "");
  const singles = new Map(); // one-word name key -> its most-viewed title
  const bearers = new Map(); // surname key -> the people who carry it
  for (const [title, total] of rawViews) {
    const daily = total / viewsDays.length;
    const parts = plain(title).split(" ");
    if (parts.length === 1) {
      const k = keyOf(parts[0]);
      const r = lex.get(k);
      if (!r || !(r.bits & NAME) || (r.bits & E && title === parts[0])) continue; // "Bacon" the article is the food, which Wiktionary covers
      if (!singles.has(k) || daily > singles.get(k).daily) singles.set(k, { title, daily });
    } else {
      const g = lex.get(keyOf(parts[0])), sk = keyOf(parts[1]), s = lex.get(sk);
      if (g && s && g.bits & GIVEN && s.bits & SURNAME) (bearers.get(sk) || bearers.set(sk, []).get(sk)).push({ title, daily });
    }
  }
  for (const list of bearers.values()) list.sort((a, b) => b.daily - a.daily).splice(3); // the three best-known people per surname
  const wanted = new Map(); // title -> views
  for (const { title, daily } of singles.values()) wanted.set(title, daily);
  for (const list of bearers.values()) for (const { title, daily } of list) wanted.set(title, daily);
  const chosen = [...wanted].sort((a, b) => b[1] - a[1]).slice(0, WIKI_DESC_MAX).map(([t]) => t);
  const desc = await wikiDescriptions(chosen);
  const chosenSet = new Set(chosen);
  const tidy = (d) => d.replace(/\s*\([^()]*\d{3,4}[^()]*\)\s*$/, "").trim(); // drop "(born 1958)" and "(1909-1992)"
  let described = 0, bearerWords = 0;
  for (const [k, { title }] of singles) { const d = chosenSet.has(title) && desc[title]; if (d) { lex.get(k).wikidesc = tidy(d); described++; } }
  for (const [k, list] of bearers) {
    const people = list.filter(({ title }) => chosenSet.has(title) && desc[title]).map(({ title }) => `${plain(title)}, ${tidy(desc[title]).slice(0, 60)}`);
    if (people.length) { lex.get(k).bearers = people; bearerWords++; }
  }
  console.log(`wikipedia descriptions used: ${described} names, ${bearerWords} surnames with famous bearers`);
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
let defCount = 0, defBytes = 0, defFiles = 0;
const blocks = {}; // length -> number of definition blocks
fs.rmSync(`${OUT}/defs`, { recursive: true, force: true });
for (let len = 1; len <= MAX_LEN; len++) {
  const arr = (byLen.get(len) || []).sort((a, b) => a.tier - b.tier || b.score - a.score || (a.k < b.k ? -1 : 1));
  total += arr.length;
  fs.writeFileSync(`${OUT}/lex/${String(len).padStart(2, "0")}.txt`, arr.map((x) => x.tier + x.k + (x.flags ? "\t" + x.flags : "")).join("\n") + (arr.length ? "\n" : ""));

  // definitions, line for line with the word list, in blocks
  const lines = arr.map((x) => {
    const r = lex.get(x.k);
    let defs = r.defs ? r.defs.slice() : [];
    if (x.tier <= 5) defs = defs.map(withMeaning); // everyday inflected forms say what the base word means
    // Rare words (tiers 6-7) get one short sense per language: there are a million of them and they are looked at least.
    if (x.tier >= 6) defs = defs.filter((d, i) => defs.findIndex((e) => e[0] === d[0]) === i);
    // What a well-known name is: a Wikipedia type ("1997 film") if it's famous or Wiktionary has nothing, else where it is.
    if (!defs.length && r.geo) defs.push("ep" + clip(r.geo, 60));
    // What a well-known name or surname is, from Wikipedia's short descriptions ("Francis Bacon, Irish-born British figurative painter").
    if (r.wikidesc && !defs.some((d) => d.slice(2) === r.wikidesc) && (!defs.some((d) => d[1] === "p") || r.fame >= 200) && defs.length < 3) {
      defs.push("ep" + clip(r.wikidesc, 100));
    }
    if (r.bearers) { // famous bearers of a surname replace Wiktionary's bare "A surname."
      defs = defs.filter((d) => !(d[1] === "p" && /^(an? )?(surname|family name)\b/i.test(d.slice(2))));
      defs.push("ep" + clip("Surname of " + r.bearers.join("; "), 190));
      defs = defs.slice(-3);
    }
    // "perro" is a Spanish word before it is someone's surname: ordinary meanings first, unless the name is famous.
    if (r.fame < 200) defs.sort((a, b) => (a[1] === "p") - (b[1] === "p"));
    if (defs.length) defCount++;
    return defs.join("¦");
  });
  if (!arr.length) continue;
  fs.mkdirSync(`${OUT}/defs/${String(len).padStart(2, "0")}`, { recursive: true });
  let nb = 0;
  for (let b = 0; b * DEFS_BLOCK < arr.length; b++, nb++) {
    const from = b * DEFS_BLOCK;
    const text = `#${blockHash(arr.slice(from, from + DEFS_BLOCK).map((x) => x.k))}\n` + lines.slice(from, from + DEFS_BLOCK).join("\n") + "\n";
    fs.writeFileSync(`${OUT}/defs/${String(len).padStart(2, "0")}/${String(b).padStart(3, "0")}.txt`, text);
    defBytes += zlib.brotliCompressSync(Buffer.from(text), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }).length;
    defFiles++;
  }
  blocks[len] = nb;
}
console.log("words:", total, "| by tier:", tierCounts.slice(1).map((n, i) => `${i + 1}:${n}`).join(" "));
console.log(`definitions: ${defCount} words have one | ${defFiles} block files | ~${(defBytes / 1048576).toFixed(1)} MB compressed`);
fs.writeFileSync(`${OUT}/meta.json`, JSON.stringify({
  built: new Date().toISOString().slice(0, 10), viewsDays: viewsDays.map((f) => f.slice(6, -4)),
  words: total, phrases: ranked.length,
  defs: { block: DEFS_BLOCK, words: defCount, files: defFiles, compressedBytes: defBytes, blocks },
}, null, 2) + "\n");
console.log("top 15 phrases:", ranked.slice(0, 15).map((p) => p.display).join(" | "));
