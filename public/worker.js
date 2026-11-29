// Runs the searches (anagram cheat, and the Pattern tab) off the main thread so the UI never janks while the word data loads/indexes.
import { buildIndex, addWords, addPhrases, dropWords, lengthsNeeded, solve } from "./search.js";
import { matchPattern } from "./pattern.js";

const KEEP_LENGTHS = 8; // word-list files are big; keep only the most recently used lengths in memory
let index = null;
let phrases = null; // promise: the phrase list is loaded once, and only for anagram searches
const loaded = new Map(); // length -> promise, settled once that length's words are in the index (one load per length)
const recent = []; // lengths in the index, least recently used first

const get = (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(url); return r.text(); });
const load = (len) => {
  if (!loaded.has(len)) {
    loaded.set(len, get(`data/lex/${String(len).padStart(2, "0")}.txt`).then((text) => addWords(index, text)).catch((err) => { loaded.delete(len); throw err; }));
  }
  return loaded.get(len);
};

async function ensureLengths(lens) {
  await Promise.all(lens.map(load));
  for (const l of lens) { const i = recent.indexOf(l); if (i !== -1) recent.splice(i, 1); recent.push(l); } // mark as just used
  while (recent.length > KEEP_LENGTHS) { const old = recent.shift(); loaded.delete(old); dropWords(index, old); }
}

self.onmessage = async (e) => {
  const { id, query } = e.data;
  try {
    index ||= buildIndex("", "");
    if (query.kind === "pattern") { // which words fit these letters?
      const n = query.pattern.length;
      await ensureLengths([n]);
      postMessage({ id, result: matchPattern(index.byLen.get(n) || [], query.pattern, { cats: new Set(query.cats), limit: query.limit }) });
      return;
    }
    await (phrases ||= get("data/phrases.txt").then((text) => addPhrases(index, text)));
    await ensureLengths(lengthsNeeded(query));
    postMessage({ id, result: solve(index, query) });
  } catch (err) {
    phrases = null; // allow a retry (e.g. once back online if the data was never cached)
    postMessage({ id, error: "The word lists aren't available yet. Open this once while online so they can be saved for offline use." });
  }
};
