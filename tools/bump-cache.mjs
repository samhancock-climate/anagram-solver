// Bumps a cache version in public/sw.js so installed copies notice the update.
//   node tools/bump-cache.mjs         the app files (code, styles, pages)
//   node tools/bump-cache.mjs data    the word lists and definitions in public/data
import fs from "node:fs";
const data = process.argv[2] === "data";
const file = new URL("../public/sw.js", import.meta.url);
const src = fs.readFileSync(file, "utf8");
const name = data ? "xword-data-v" : "anagram-wheel-v";
const m = new RegExp(`${name}(\\d+)`).exec(src);
if (!m) throw new Error(`${name}N not found in public/sw.js`);
fs.writeFileSync(file, src.replace(m[0], `${name}${Number(m[1]) + 1}`));
console.log(`${data ? "data" : "app"} cache version: v${m[1]} -> v${Number(m[1]) + 1}`);
