// Phase-0 measurement: how big would the shared lexicon and its definitions be?
//   node tools/lex-report.mjs [kaikki-dir]      (default ~/.cache/a-ragman-solver/kaikki, from tools/fetch-kaikki.sh)
// Reads the reduced files (en.tsv fr.tsv es.tsv de.tsv) and public/data/words.txt; prints counts and brotli sizes.
import fs from "node:fs";
import os from "node:os";
import zlib from "node:zlib";

const DIR = process.argv[2] || `${os.homedir()}/.cache/a-ragman-solver/kaikki`;
const LANGS = ["en", "fr", "es", "de"].filter((l) => fs.existsSync(`${DIR}/${l}.tsv`));
const MIN = 3, MAX = 15;

const MAP = { "ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "đ": "d", "ł": "l", "ð": "d", "þ": "th" };
const key = (w) => w.toLowerCase().replace(/[ßæœøđłðþ]/g, (c) => MAP[c]).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]/g, "");
const br = (s) => zlib.brotliCompressSync(Buffer.from(s), { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: s.length } }).length;
const mb = (n) => (n / 1048576).toFixed(1) + " MB";

// word key -> { langs:Set, name:bool, entries:[{lang,word,pos,gloss,cats}] }
const lex = new Map();
const stats = {};
for (const lang of LANGS) {
  stats[lang] = { entries: 0, keys: new Set(), names: 0, forms: 0 };
  for (const line of fs.readFileSync(`${DIR}/${lang}.tsv`, "utf8").split("\n")) {
    if (!line) continue;
    const [code, word, pos, gloss, cats] = line.split("\t");
    const k = key(word);
    if (k.length < MIN || k.length > MAX) continue;
    const s = stats[lang];
    s.entries++; s.keys.add(k);
    if (pos === "name") s.names++;
    if (/\b(plural|past|present|participle|feminine|masculine|singular|inflection|form|conjugation|genitive|dative|accusative|nominative) (of|form of)\b|^(plural|feminine|masculine|inflection|simple past|past participle) /i.test(gloss)) s.forms++;
    const e = lex.get(k) || lex.set(k, { langs: new Set(), name: false, entries: [] }).get(k);
    e.langs.add(code);
    if (pos === "name") e.name = true;
    e.entries.push({ code, word, pos, gloss, cats });
  }
}

console.log("== per language (words of", MIN + "-" + MAX, "letters)");
for (const l of LANGS) console.log(l.padEnd(3), String(stats[l].entries).padStart(8), "entries", String(stats[l].keys.size).padStart(8), "unique words", String(stats[l].names).padStart(7), "proper nouns", String(stats[l].forms).padStart(8), "look like inflected forms");
console.log("combined unique words:", lex.size, " in >1 language:", [...lex.values()].filter((e) => e.langs.size > 1).length);

const byLen = new Map();
for (const [k, e] of lex) (byLen.get(k.length) || byLen.set(k.length, []).get(k.length)).push([k, e]);
console.log("== unique words by length:", [...byLen.keys()].sort((a, b) => a - b).map((l) => l + ":" + byLen.get(l).length).join("  "));

// Size estimates: word lists "<tier><word>\n" (tier is 1 digit) and definitions in two variants.
const oldWords = fs.existsSync("public/data/words.txt") ? fs.readFileSync("public/data/words.txt", "utf8").split("\n").filter(Boolean).map((l) => l.slice(1)) : [];
let listRaw = "", listBr = 0;
for (const [, arr] of byLen) { const t = arr.map(([k]) => "5" + k).sort().join("\n") + "\n"; listRaw += t; listBr += br(t); }
console.log("== word lists:", mb(listRaw.length), "raw,", mb(listBr), "brotli (per-length files; ordering by rank will compress somewhat worse)");

const firstGloss = (e, max) => { const x = e.entries.find((v) => v.code === "en") || e.entries[0]; return (x.gloss.split(" ; ")[0] || "").slice(0, max); };
const variant = (label, fn) => {
  let raw = 0, comp = 0;
  for (const [, arr] of byLen) {
    // blocks of 2000 lines, like the real files, so the compression figure is realistic
    for (let i = 0; i < arr.length; i += 2000) { const t = arr.slice(i, i + 2000).map(([, e]) => fn(e)).join("\n"); raw += t.length; comp += br(t); }
  }
  console.log(label.padEnd(58), mb(raw).padStart(9), "raw", mb(comp).padStart(9), "brotli");
};
console.log("== definitions (blocks of 2000):");
variant("A: one gloss (80 chars) for every word", (e) => `${[...e.langs].join("")}|${firstGloss(e, 80)}`);
variant("B: up to 2 glosses (120 chars), English; 1 short for foreign", (e) => {
  const en = e.entries.filter((v) => v.code === "en");
  const parts = en.length ? en.slice(0, 2).map((v) => v.gloss.split(" ; ")[0]) : [firstGloss(e, 60)];
  return `${[...e.langs].join("")}|${parts.join(" ; ")}`;
});
variant("C: B, but nothing for inflected forms (just 'of X' pointers)", (e) => {
  const x = e.entries[0];
  if (/^(plural|past|present|feminine|masculine|inflection|simple past|past participle|third-person|genitive|dative|accusative|nominative|first|second)\b.* of \S+/i.test(x.gloss) && x.gloss.length < 70) return `${[...e.langs].join("")}|${x.gloss.slice(0, 40)}`;
  return `${[...e.langs].join("")}|${firstGloss(e, 100)}`;
});

// Coverage probes
const probe = (label, words) => {
  const miss = words.filter((w) => !lex.has(w));
  console.log(label.padEnd(26), `${words.length - miss.length}/${words.length}`, miss.length ? "missing: " + miss.join(" ") : "");
};
console.log("== coverage probes (key present in lexicon):");
probe("rivers", "thames severn nile amazon danube rhine tyne trent mersey avon exe tamar clyde tweed wye ouse volga ganges indus mekong niger congo zambezi seine loire rhone elbe oder thames hudson yukon ohio missouri colorado".split(" "));
probe("English counties", "devon kent essex norfolk suffolk surrey sussex dorset somerset cornwall cumbria durham rutland berkshire hampshire lancashire yorkshire shropshire cheshire derbyshire wiltshire".split(" "));
probe("US states", "alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada ohio oklahoma oregon pennsylvania tennessee texas utah vermont virginia washington wisconsin wyoming".split(" "));
probe("cities / countries", "paris london madrid berlin rome vienna oslo lima cairo delhi tokyo beijing sydney france spain germany italy norway sweden poland egypt peru chile brazil".split(" "));
probe("obscure English", "zyzzyva quotidian sesquipedalian floccinaucinihilipilification tmesis pulchritude apophthegm logorrhoea susurrus".split(" "));
probe("French", "chat chien maison bonjour merci fromage oiseau ecole liberte".split(" "));
probe("Spanish", "perro gato casa hola gracias sombrero mañana".split(" ").map(key));
probe("German", "haus hund katze danke schadenfreude strasse kindergarten zeitgeist".split(" "));
if (oldWords.length) {
  const miss = oldWords.filter((w) => w.length >= MIN && w.length <= MAX && !lex.has(w));
  console.log(`== existing SCOWL words (${MIN}-${MAX}) missing from the Wiktionary data: ${miss.length} of ${oldWords.filter((w) => w.length >= MIN && w.length <= MAX).length} (e.g. ${miss.slice(0, 12).join(" ")})`);
}
// Sample proper-noun categories
const cats = new Map();
for (const [, e] of lex) for (const x of e.entries) if (x.cats) for (const c of x.cats.split(",")) cats.set(c, (cats.get(c) || 0) + 1);
console.log("== most common proper-noun categories kept:", [...cats].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([c, n]) => `${c} (${n})`).join("; "));
