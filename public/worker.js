// Runs the searches (anagram cheat, and the Pattern tab) off the main thread so the UI never janks while the word data loads/indexes.
import { buildIndex, addWords, addPhrases, dropWords, lengthsNeeded, solve, blockHash, DEFS_BLOCK } from "./search.js";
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

// ---------- definitions ----------
const blocks = new Map(); // "len/block" -> Promise<string[] | null> (the block's lines, or null if it can't be used)
const blockUrl = (len, b) => `data/defs/${String(len).padStart(2, "0")}/${String(b).padStart(3, "0")}.txt`;
function loadBlock(len, b) {
  const key = `${len}/${b}`;
  if (!blocks.has(key)) {
    blocks.set(key, get(blockUrl(len, b)).then((text) => {
      const lines = text.split("\n");
      // The block only fits the word list it was built with: check its fingerprint against the words we have.
      const words = (index.byLen.get(len) || []).slice(b * DEFS_BLOCK, (b + 1) * DEFS_BLOCK).map((x) => x.w);
      return lines[0] === "#" + blockHash(words) ? lines : null;
    }).catch(() => null).then((lines) => { if (!lines) blocks.delete(key); return lines; })); // failures aren't remembered, so a retry can work
    if (blocks.size > 60) blocks.delete(blocks.keys().next().value); // keep a bounded number of blocks in memory
  }
  return blocks.get(key);
}

/** items: [{ w, i }] (word and its line number in its length's list) -> { defs: { word: stored text }, missing: [word] } */
async function define(items) {
  const lens = [...new Set(items.map(({ w }) => w.length))];
  await ensureLengths(lens);
  const defs = {};
  const missing = [];
  await Promise.all(items.map(async ({ w, i }) => {
    const b = Math.floor(i / DEFS_BLOCK);
    const lines = await loadBlock(w.length, b);
    if (!lines) missing.push(w);
    else defs[w] = lines[1 + (i % DEFS_BLOCK)] || "";
  }));
  return { defs, missing };
}

self.onmessage = async (e) => {
  const { id, query } = e.data;
  try {
    index ||= buildIndex("", "");
    if (query.kind === "define") { postMessage({ id, result: await define(query.items) }); return; }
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
