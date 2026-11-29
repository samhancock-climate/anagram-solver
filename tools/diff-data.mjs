// Summarises what changed between two builds. Usage: node tools/diff-data.mjs <old-dir> <new-dir>
import fs from "node:fs";
const [, , A, B] = process.argv;
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
// word -> "<tier><flags>"; reads the per-length lex/ files, or the older single words.txt
const words = (d) => {
  const m = new Map();
  const add = (l) => { const [w, flags = ""] = l.slice(1).split("\t"); m.set(w, l[0] + flags); };
  if (fs.existsSync(`${d}/lex`)) for (const f of fs.readdirSync(`${d}/lex`).sort()) lines(`${d}/lex/${f}`).forEach(add);
  else lines(`${d}/words.txt`).forEach(add);
  return m;
};
const show = (x) => x.slice(0, 20).join(" | ") || "-";
{
  const a = words(A), b = words(B);
  const added = [...b.keys()].filter((w) => !a.has(w)), removed = [...a.keys()].filter((w) => !b.has(w));
  const moved = [...b].filter(([w, v]) => a.has(w) && a.get(w) !== v);
  console.log(`\nwords: ${a.size} -> ${b.size}  (+${added.length} / -${removed.length}, ${moved.length} changed tier or flags)`);
  console.log("  removed (first 20):", show(removed));
}
{
  const a = new Set(lines(`${A}/phrases.txt`)), b = new Set(lines(`${B}/phrases.txt`));
  const added = [...b].filter((x) => !a.has(x)), removed = [...a].filter((x) => !b.has(x));
  console.log(`\nphrases.txt: ${a.size} -> ${b.size}  (+${added.length} / -${removed.length})`);
  console.log("  added (first 20):  ", show(added));
  console.log("  removed (first 20):", show(removed));
}
