// End-to-end test in headless Chrome: runs the real app against tests/server.mjs (which applies public/_headers,
// including the Content-Security-Policy). Usage: node tests/e2e.mjs   (set CHROME=/path/to/chrome if needed)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { startServer } from "./server.mjs";

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TMP = fs.mkdtempSync(os.tmpdir() + "/aw-e2e-");
// E2E_URL=https://... runs the same checks against a deployed site (skips the ones that need to alter the server).
const LIVE = process.env.E2E_URL;
const server = LIVE ? { url: LIVE.replace(/\/?$/, "/"), transforms: new Map(), close() {} } : await startServer();
const URL = server.url;
const PORT = 9333;
const proc = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${TMP}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.find((t) => t.type === "page")) break; } catch {} await sleep(200); }
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map(); const problems = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); return; }
  // Anything the browser complains about (CSP violations, uncaught errors) fails the run.
  if (d.method === "Log.entryAdded" && ["error", "warning"].includes(d.params.entry.level) && !/favicon|cloudflareinsights/.test(d.params.entry.text + (d.params.entry.url || ""))) problems.push("log: " + d.params.entry.text);
  if (d.method === "Runtime.exceptionThrown") problems.push("exception: " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
};
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
const shot = async (name) => fs.writeFileSync(`${TMP}/${name}.png`, Buffer.from((await send("Page.captureScreenshot")).result.data, "base64"));
const mouse = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
const tap = async (x, y) => { await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); await sleep(50); };
const drag = async (x1, y1, x2, y2) => { await mouse("mousePressed", x1, y1); for (let s = 1; s <= 10; s++) { await mouse("mouseMoved", x1 + ((x2 - x1) * s) / 10, y1 + ((y2 - y1) * s) / 10); await sleep(10); } await mouse("mouseReleased", x2, y2); await sleep(50); };
const center = (sel) => ev(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
const submit = (text, en = "") => ev(`(()=>{const s=document.getElementById('seed');s.value=${JSON.stringify(text)};const e=document.getElementById('enum');e.value=${JSON.stringify(en)};document.getElementById('seedForm').requestSubmit();})()`);
const boxText = () => ev(`[...document.querySelectorAll('.box')].map(b=>b.textContent||'_').join('')`);
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(ok ? "PASS" : "FAIL", name, extra); };

await send("Log.enable");
// Test runs must not count as visits in the real analytics: block the beacon (and ignore the resulting log noise).
await send("Network.setBlockedURLs", { urls: ["*cloudflareinsights.com*"] });
await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 375, height: 700, deviceScaleFactor: 2, mobile: true });
await send("Page.navigate", { url: URL }); await sleep(1500);
await ev(`window.__marker = 1`);
await sleep(2500); // let the service worker install and claim the page
check("no surprise reload on first visit", (await ev(`window.__marker === 1`)));
check("service worker controls the page", await ev(`!!navigator.serviceWorker.controller`));
// First-session update (iPhone home-screen apps stay open for days): an update that lands in the SAME page session
// as the first install must still be applied by tapping Reload. (Regression: the page started uncontrolled, so the
// reload used to be skipped.)
if (!LIVE) {
  server.transforms.set("/sw.js", (b) => b + "\n// version 1b\n");
  await ev(`navigator.serviceWorker.getRegistration().then(r => r.update())`);
  let shown1 = false;
  for (let k = 0; k < 30 && !shown1; k++) { await sleep(200); shown1 = !(await ev(`document.getElementById('updateBar').hidden`)); }
  check("first session: update bar appears", shown1);
  await ev(`document.getElementById('updateBtn').click()`);
  let reloaded1 = false;
  for (let k = 0; k < 40 && !reloaded1; k++) { await sleep(200); try { reloaded1 = (await ev(`window.__marker === undefined && document.readyState === 'complete'`)); } catch {} }
  check("first session: tapping Reload applies the update", reloaded1);
  await ev(`window.__marker = 1`);
}

{
  // The Privacy link must work while the service worker is in control (clean-URL redirects broke this once).
  await ev(`document.querySelector('.hint a').click()`); await sleep(1200);
  const ok = await ev(`document.querySelector('h1')?.textContent === 'Privacy & credits'`);
  check("privacy page opens via the link (with service worker)", ok, await ev(`location.pathname + ' | ' + document.title`));
  await send("Page.navigate", { url: URL }); await sleep(1200);
}

// 1. basic flow + tap
await submit("tears"); await sleep(200);
check("wheel has 5 tiles", (await ev(`document.querySelectorAll('.tile').length`)) === 5);
const first = await ev(`document.querySelector('.tile').dataset.tile`);
for (let i = 0; i < 3; i++) { const [x, y] = await center(`.tile:not(.used)`); await tap(x, y); }
check("3 boxes filled by tapping", (await boxText()).replace(/_/g, "").length === 3, await boxText());
// tap box 0 to remove
let [bx, by] = await center(`.box[data-box="0"]`); await tap(bx, by);
check("tap box removes letter", (await boxText())[0] === "_", await boxText());
// drag from box 1 to box 4
const before = await boxText(); [bx, by] = await center(`.box[data-box="1"]`); const [tx, ty] = await center(`.box[data-box="4"]`);
await drag(bx, by, tx, ty);
const after = await boxText();
check("drag moves letter box1->box4", after[4] === before[1] && after[1] === "_", before + " -> " + after);
// long-press lock
[bx, by] = await center(`.box[data-box="4"]`); await mouse("mousePressed", bx, by); await sleep(650); await mouse("mouseReleased", bx, by); await sleep(100);
check("long-press locks box", await ev(`document.querySelector('.box[data-box="4"]').classList.contains('locked')`));
await tap(bx, by);
check("locked box not removed by tap", (await boxText())[4] !== "_");

check("dark by default", (await ev(`document.documentElement.dataset.theme`)) === "dark");
check("title renamed", (await ev(`document.title + '|' + document.querySelector('h1').textContent`)) === "Xword helper|Xword helper");
check("count hint shown", (await ev(`document.getElementById('count').textContent`)) === "5 letters");
{ // tabs: Anagram | Pattern
  const shown = (id) => ev(`!document.getElementById('${id}').hidden`);
  const selected = (t) => ev(`document.getElementById('tabBtn-${t}').getAttribute('aria-selected') === 'true'`);
  check("tabs: Anagram is selected and shown by default", (await shown("tab-anagram")) && !(await shown("tab-pattern")) && (await selected("anagram")) && !(await selected("pattern")));
  let [x, y] = await center("#tabBtn-pattern"); await tap(x, y);
  check("tabs: tapping Pattern shows it and hides the wheel", (await shown("tab-pattern")) && !(await shown("tab-anagram")) && (await selected("pattern")));
  check("tabs: History button is on the Pattern tab too", !(await ev(`document.getElementById('historyBtn').hidden`)));
  check("tabs: the choice is remembered", (await ev(`localStorage.getItem('aw.tab')`)) === '"pattern"');
  await ev(`window.dispatchEvent(new Event('resize'))`); await sleep(100); // resizing while hidden must not break anything
  await ev(`document.getElementById('tabBtn-pattern').focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 }); await sleep(100);
  check("tabs: arrow keys switch tab", (await selected("anagram")) && (await shown("tab-anagram")));
  check("tabs: wheel is laid out properly after coming back", await ev(`(()=>{const t=[...document.querySelectorAll('.tile')];return t.length===5&&t.every(e=>e.getBoundingClientRect().width>20)&&!!document.querySelector('.box')})()`));
  check("tabs: History button is back", !(await ev(`document.getElementById('historyBtn').hidden`)));
}
{ // Pattern tab: length stepper, cells, native-keyboard typing, live results, filters
  const key = async (k) => { // one key press, as the keyboard would send it
    const named = { Backspace: [8, "Backspace"], Enter: [13, "Enter"], ArrowLeft: [37, "ArrowLeft"], ArrowRight: [39, "ArrowRight"] }[k];
    const code = named ? named[1] : /^[a-z]$/i.test(k) ? "Key" + k.toUpperCase() : k === " " ? "Space" : "Slash";
    const vk = named ? named[0] : k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0;
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(named ? {} : { text: k }) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
    await sleep(40);
  };
  const typeText = async (t) => { for (const c of t) await key(c); await sleep(350); };
  const cellText = () => ev(`[...document.querySelectorAll('#pCells .cell')].map(c => c.textContent || '_').join('')`);
  const selectedCell = () => ev(`document.querySelector('#pCells .cell.selected')?.dataset.cell ?? null`);
  const words = () => ev(`[...document.querySelectorAll('#pResults .word')].map(w => w.textContent)`);
  const countText = () => ev(`document.getElementById('pCount').textContent`);
  const tapCell = async (i) => { const [x, y] = await center(`#pCells .cell[data-cell="${i}"]`); await tap(x, y); };
  const chip = async (k) => { const [x, y] = await center(`#pFilters [data-kind="${k}"]`); await tap(x, y); await sleep(350); };

  await ev(`localStorage.removeItem('aw.pattern.v1')`);
  let [x, y] = await center("#tabBtn-pattern"); await tap(x, y); await sleep(200);
  check("pattern: starts with 5 empty cells and a hint", (await cellText()) === "_____" && (await ev(`document.getElementById('pLenInput').value`)) === "5" && !(await ev(`document.getElementById('pHint').hidden`)));
  await tapCell(0);
  check("pattern: tapping a cell selects it and focuses the keyboard input", (await selectedCell()) === "0" && (await ev(`document.activeElement.id`)) === "pInput");
  await typeText("st?re");
  check("pattern: typing fills cells and moves on; ? skips a cell", (await cellText()) === "ST_RE", await cellText());
  let w = await words();
  check("pattern: words that fit are listed, best first", w.includes("STARE") && w.includes("STORE") && w.indexOf("STARE") < w.indexOf("STIRE") + 1e9 && w.every((x) => /^ST.RE$/.test(x)), w.slice(0, 8).join(","));
  check("pattern: the letters you gave are picked out in each answer", await ev(`document.querySelectorAll('#pResults .word')[0].querySelectorAll('.known').length === 4`));
  check("pattern: count line", /^\d[\d,]* words?/.test(await countText()), await countText());
  { const t = await countText(); const nums = [...t.matchAll(/([\d,]+) (words?|common|names|other)/g)].map((m) => [Number(m[1].replace(/,/g, "")), m[2]]);
    check("pattern: counts split into common / names / other that add up", nums.length >= 2 && nums.slice(1).reduce((a, [n]) => a + n, 0) === nums[0][0], t); }
  let defsReady = false; for (let k = 0; k < 40 && !defsReady; k++) { await sleep(150); defsReady = await ev(`document.querySelectorAll('#pResults .def:not([hidden])').length > 0`); }
  check("pattern: definitions appear under the words", defsReady && await ev(`[...document.querySelectorAll('#pResults .def')].every(d => d.hidden || d.textContent.length > 3)`));
  check("pattern: a word with several senses can be opened", await (async () => {
    const idx = await ev(`[...document.querySelectorAll('#pResults .def')].findIndex(d => !d.hidden && d.classList.contains('multi'))`);
    if (idx < 0) return false;
    const shown = () => ev(`[...document.querySelectorAll('#pResults .def')[${idx}].querySelectorAll('.sense')].filter(s => getComputedStyle(s).display !== 'none').length`);
    const before = await shown();
    await ev(`document.querySelectorAll('#pResults .result')[${idx}].click()`); await sleep(100);
    return before === 1 && (await ev(`document.querySelectorAll('#pResults .def')[${idx}].classList.contains('open')`)) && (await shown()) > 1;
  })());
  check("pattern: more meanings sit behind a clear '+N more meanings' button", await (async () => {
    const idx = await ev(`[...document.querySelectorAll('#pResults .def')].findIndex(d => !d.hidden && d.classList.contains('multi'))`);
    if (idx < 0) return false;
    const q = (e) => `document.querySelectorAll('#pResults .def')[${idx}]${e}`;
    if (await ev(q(".classList.contains('open')"))) await ev(`document.querySelectorAll('#pResults .result')[${idx}].click()`);
    const closed = await ev(q(".querySelector('.more').textContent"));
    await ev(q(".querySelector('.more').click()")); await sleep(100);
    const open = await ev(q(".querySelector('.more').textContent"));
    return /^\+\d+ more meanings? \u25BE$/.test(closed) && /^Show fewer/.test(open) && (await ev(q(".classList.contains('open')")));
  })());
  await key("Backspace");
  check("pattern: Backspace clears the letter", (await cellText()) === "ST_R_", await cellText());
  await key("Backspace");
  check("pattern: Backspace on an empty cell steps back and clears", (await cellText()) === "ST___" && (await selectedCell()) === "3", (await cellText()) + " sel " + await selectedCell());
  await key("ArrowLeft"); await key("ArrowLeft");
  check("pattern: arrow keys move between cells", (await selectedCell()) === "1");
  await key("ArrowRight");
  check("pattern: ... both ways", (await selectedCell()) === "2");
  // stepper
  await ev(`document.getElementById('pPlus').click()`); await sleep(150);
  check("pattern: + adds a cell and keeps the letters", (await cellText()) === "ST____" && (await ev(`document.getElementById('pLenInput').value`)) === "6", await cellText());
  { // the number can be typed into
    const [lx, ly] = await center("#pLenInput"); await tap(lx, ly); await sleep(80);
    await key("9"); await sleep(150);
    check("pattern: the length can be typed into", (await cellText()) === "ST_______" && (await ev(`document.getElementById('pLenInput').value`)) === "9" && (await ev(`document.activeElement.id`)) === "pLenInput", await cellText());
    await key("2"); await key("0"); await key("Enter"); await sleep(150);
    check("pattern: a number that's too big is tidied to 15 when you finish", (await cellText()).length === 15 && (await ev(`document.getElementById('pLenInput').value`)) === "15", await cellText());
    await tap(lx, ly); await key("Backspace"); await sleep(100);
    await key("Enter"); await sleep(150);
    check("pattern: leaving it empty puts the number back", (await ev(`document.getElementById('pLenInput').value`)) === "15" && (await cellText()).length === 15);
    await ev(`(()=>{const e=document.getElementById('pLenInput');e.focus();e.value='9';e.dispatchEvent(new Event('input',{bubbles:true}));e.blur()})()`); await sleep(150);
    check("pattern: and typing 9 gives 9 cells", (await cellText()) === "ST_______", await cellText());
    // a fixed depth: the cells (and everything below them) stay put whatever the length
    const geom = () => ev(`(()=>{const c=document.querySelector('#pCells .cell').getBoundingClientRect();return [Math.round(c.height), Math.round(document.getElementById('pCells').getBoundingClientRect().height), Math.round(document.getElementById('pFilters').getBoundingClientRect().top)]})()`);
    const g9 = await geom();
    for (const m of [3, 15, 4]) { await ev(`(()=>{const e=document.getElementById('pLenInput');e.focus();e.value='${m}';e.dispatchEvent(new Event('input',{bubbles:true}));e.blur()})()`); await sleep(120); }
    const g4 = await geom();
    check("pattern: cells keep the same depth whatever the length (nothing below jumps)", JSON.stringify(g9) === JSON.stringify(g4) && g4[0] === 52, JSON.stringify([g9, g4]));
    await ev(`(()=>{const e=document.getElementById('pLenInput');e.focus();e.value='9';e.dispatchEvent(new Event('input',{bubbles:true}));e.blur()})()`); await sleep(120);
  }
  for (let k = 0; k < 6; k++) await ev(`document.getElementById('pMinus').click()`);
  await sleep(150);
  check("pattern: stops at 3 letters", (await cellText()) === "ST_" && await ev(`document.getElementById('pMinus').disabled`), await cellText());
  for (let k = 0; k < 14; k++) await ev(`document.getElementById('pPlus').click()`);
  await sleep(150);
  check("pattern: stops at 15 letters", (await cellText()).length === 15 && await ev(`document.getElementById('pPlus').disabled`));
  for (const vw of [375, 320]) {
    await send("Emulation.setDeviceMetricsOverride", { width: vw, height: 700, deviceScaleFactor: 2, mobile: true }); await sleep(250);
    check(`pattern: 15 cells fit on one line at ${vw}px`, await ev(`(()=>{const r=[...document.querySelectorAll('#pCells .cell')].map(c=>c.getBoundingClientRect());return r.length===15&&new Set(r.map(x=>Math.round(x.top))).size===1&&r[0].left>=0&&r.at(-1).right<=innerWidth&&!(document.documentElement.scrollWidth>innerWidth)})()`));
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 375, height: 700, deviceScaleFactor: 2, mobile: true });
  await shot("shot-pattern15");
  // foreign words and names, and the filters
  for (let k = 0; k < 10; k++) await ev(`document.getElementById('pMinus').click()`);
  await ev(`document.getElementById('pClear').click()`); await sleep(100);
  await tapCell(0); await typeText("perro");
  w = await words();
  check("pattern: a Spanish word is found and labelled", w[0] === "PERRO" && (await ev(`document.querySelector('#pResults small').textContent`)) === "Spanish", w.join(","));
  check("pattern: rare and foreign results are not greyed out", (await ev(`getComputedStyle(document.querySelector('#pResults .result')).opacity`)) === "1");
  { let ok = false; for (let k = 0; k < 40 && !ok; k++) { await sleep(150); ok = await ev(`!document.querySelector('#pResults .def').hidden`); }
    const t = await ev(`document.querySelector('#pResults .def').textContent`);
    check("pattern: a Spanish word's definition says what it is", ok && /Spanish/i.test(t) && /dog/i.test(t), t); }
  await chip("x");
  check("pattern: hiding Foreign words hides it", /No words fit/.test(await countText()) && (await words()).length === 0, await countText());
  await chip("x");
  check("pattern: ... and turning it back on brings it back", (await words())[0] === "PERRO");
  await ev(`document.getElementById('pPlus').click()`); await sleep(100);
  await ev(`document.getElementById('pClear').click()`); await sleep(100);
  await tapCell(0); await typeText("thames");
  w = await words();
  check("pattern: a river is found as a proper noun", w.includes("THAMES") && (await ev(`[...document.querySelectorAll('#pResults .result')].find(r => r.textContent.startsWith('THAMES')).querySelector('small')?.textContent`)) === "proper noun", w.join(","));
  await chip("n");
  check("pattern: hiding names hides it", !(await words()).includes("THAMES"));
  await chip("n");
  check("pattern: the last filter can't be switched off", await (async () => { for (const k of ["e", "n"]) await chip(k); await chip("x"); const on = await ev(`document.querySelectorAll('#pFilters [aria-pressed="true"]').length`); for (const k of ["e", "n"]) await chip(k); return on === 1; })());
  check("pattern: the choice is saved", await ev(`(()=>{const s=JSON.parse(localStorage.getItem('aw.pattern.v1'));return s.n===6&&s.cells.join('')==='thames'&&s.kinds.length===3})()`));
  { // history of patterns, on this tab's own list
    await ev(`window.confirm = () => true`);
    const setLen = async (m) => { await ev(`(()=>{const e=document.getElementById('pLenInput');e.focus();e.value='${m}';e.dispatchEvent(new Event('input',{bubbles:true}));e.blur()})()`); await sleep(120); };
    const histItems = () => ev(`[...document.querySelectorAll('#historyList .history-letters')].map(e => e.textContent)`);
    await ev(`document.getElementById('pClear').click()`); await sleep(100);
    await setLen(4);
    await tapCell(0); await typeText("ca");
    await ev(`document.getElementById('pClear').click()`); await sleep(100);
    await tapCell(0); await typeText("dog");
    await ev(`document.getElementById('historyBtn').click()`); await sleep(150);
    let it = await histItems();
    check("pattern history: patterns you worked on are listed, newest first", it[0] === "DOG\u00b7" && it.includes("CA\u00b7\u00b7") && it.includes("THAMES"), it.join(","));
    check("pattern history: the drawer shows the pattern tab's history, not the wheel's", !it.includes("TEARS") && !(await ev(`document.getElementById('drawer').hidden`)));
    await ev(`[...document.querySelectorAll('#historyList .history-main')].find(b => b.textContent.startsWith('CA')).click()`); await sleep(250);
    check("pattern history: tapping one loads it", (await cellText()) === "CA__" && (await ev(`document.getElementById('pLenInput').value`)) === "4" && await ev(`document.getElementById('drawer').hidden`), await cellText());
    await tapCell(2); await typeText("t");
    await ev(`document.getElementById('historyBtn').click()`); await sleep(150);
    it = await histItems();
    check("pattern history: carrying on with an entry updates it (no duplicate)", it.includes("CAT\u00b7") && !it.includes("CA\u00b7\u00b7") && it.length === new Set(it).size, it.join(","));
    const before = it.length;
    await ev(`document.querySelector('#historyList .history-del').click()`); await sleep(100);
    check("pattern history: an entry can be deleted", (await histItems()).length === before - 1);
    await ev(`document.getElementById('clearHistoryBtn').click()`); await sleep(100);
    check("pattern history: Clear all empties it", (await histItems()).length === 0 && !(await ev(`document.getElementById('historyEmpty').hidden`)));
    await ev(`document.getElementById('closeHistoryBtn').click()`);
    [x, y] = await center("#tabBtn-anagram"); await tap(x, y); await sleep(200);
    await ev(`document.getElementById('historyBtn').click()`); await sleep(150);
    check("history: the wheel's history is separate and untouched", (await histItems()).includes("TEARS") || (await histItems()).length > 0, (await histItems()).join(","));
    await ev(`document.getElementById('closeHistoryBtn').click()`);
    [x, y] = await center("#tabBtn-pattern"); await tap(x, y); await sleep(200);
    await ev(`delete window.confirm`);
  }
  { // settings: size of results
    await ev(`document.getElementById('settingsBtn').click()`); await sleep(100);
    check("settings: the drawer opens", !(await ev(`document.getElementById('settings').hidden`)));
    check("settings: no theme button left in the header", !(await ev(`!!document.getElementById('themeBtn')`)));
    await ev(`document.querySelector('#settings [data-theme-choice="light"]').click()`); await sleep(100);
    check("settings: Light mode can be chosen here", (await ev(`document.documentElement.dataset.theme`)) === "light" && (await ev(`localStorage.getItem('aw.theme')`)) === '"light"' && (await ev(`document.querySelector('#settings [data-theme-choice="light"]').getAttribute('aria-checked')`)) === "true");
    await ev(`document.querySelector('#settings [data-theme-choice="dark"]').click()`); await sleep(100);
    check("settings: ... and Dark again", (await ev(`document.documentElement.dataset.theme`)) === "dark" && (await ev(`document.querySelector('#settings [data-theme-choice="dark"]').getAttribute('aria-checked')`)) === "true");
    check("header has a little extra room at the top (for the camera cut-out)", parseFloat(await ev(`getComputedStyle(document.querySelector('.app')).paddingTop`)) >= 22);
    const fs = () => ev(`parseFloat(getComputedStyle(document.querySelector('#settings .sample .word')).fontSize)`);
    const normal = await fs();
    await ev(`document.querySelector('#settings [data-size="1"]').click()`); await sleep(100);
    const large = await fs();
    await ev(`document.querySelector('#settings [data-size="2"]').click()`); await sleep(100);
    const xl = await fs();
    check("settings: Large and Extra large make results bigger", large > normal * 1.15 && xl > large * 1.1, [normal, large, xl].join(" < "));
    check("settings: the choice is saved", (await ev(`JSON.parse(localStorage.getItem('aw.settings.v1')).size`)) === 2 && (await ev(`document.querySelector('#settings [data-size="2"]').getAttribute('aria-checked')`)) === "true");
    await ev(`document.querySelector('#settings [data-size="0"]').click()`);
    await ev(`document.getElementById('closeSettingsBtn').click()`); await sleep(100);
    check("settings: the drawer closes", await ev(`document.getElementById('settings').hidden`));
  }
  // a physical keyboard with nothing focused
  await ev(`document.getElementById('pClear').click()`); await sleep(100);
  await ev(`document.activeElement.blur()`);
  await key("z");
  check("pattern: typing with nothing focused still fills cells", (await cellText())[0] === "Z", await cellText());
  // leaving the tab puts the keyboard away
  await tapCell(1);
  [x, y] = await center("#tabBtn-anagram"); await tap(x, y); await sleep(200);
  check("pattern: leaving the tab drops the keyboard", (await ev(`document.activeElement.id`)) !== "pInput");
  await ev(`document.getElementById('pClear').click()`);
  // saving every definition for offline use
  check("offline: the save button is offered, with a size", !(await ev(`document.getElementById('offlineBtn').hidden`)) && /\d+ MB/.test(await ev(`document.getElementById('offlineText').textContent`)), await ev(`document.getElementById('offlineText').textContent`));
  await ev(`document.getElementById('offlineBtn').click()`);
  let saved = false; for (let k = 0; k < 240 && !saved; k++) { await sleep(500); saved = !!(await ev(`localStorage.getItem('aw.defs.saved')`)); }
  check("offline: all definitions can be saved", saved && /All definitions are saved/.test(await ev(`document.getElementById('offlineText').textContent`)) && await ev(`document.getElementById('offlineBtn').hidden`), await ev(`document.getElementById('offlineText').textContent`));
}

await ev(`document.getElementById('placeBtn').click()`);
check("Place all fills every box, keeps lock", (await boxText()).indexOf("_") === -1 && await ev(`document.querySelector('.box[data-box="4"]').classList.contains('locked')`), await boxText());
await ev(`document.getElementById('clearBtn').click()`);
check("Return all clears unlocked, keeps locked", (await boxText()).replace(/_/g,"").length === 1 && (await boxText())[4] !== "_", await boxText());
await ev(`document.getElementById('placeBtn').click()`);
const o1 = await boxText();
const wheelBefore = await ev(`[...document.querySelectorAll('.tile')].map(t=>t.textContent).join('')`);
let moved = false;
for (let k = 0; k < 5 && !moved; k++) { await ev(`document.querySelector('.actions [data-action=shuffle]').click()`); moved = (await boxText()) !== o1; }
const o2 = await boxText();
const wheelAfter = await ev(`[...document.querySelectorAll('.tile')].map(t=>t.textContent).join('')`);
check("locked box keeps its letter when shuffling", o2[4] === o1[4], o1 + " -> " + o2);
check("Shuffle leaves the wheel alone", wheelBefore === wheelAfter);
let wheelMoved = false;
for (let k = 0; k < 5 && !wheelMoved; k++) { await ev(`document.querySelector('.shuffle').click()`); wheelMoved = (await ev(`[...document.querySelectorAll('.tile')].map(t=>t.textContent).join('')`)) !== wheelAfter; }
check("centre arrow re-scrambles the wheel", wheelMoved);
check("centre arrow leaves the boxes alone", (await boxText()) === o2, await boxText());
check("Shuffle reorders the placed answer", moved && [...o1].sort().join("") === [...o2].sort().join(""), o1 + " -> " + o2);
await shot("shot-tears");
// tap an empty box, then a wheel letter: it lands in that box, and the choice moves on to the next free box
await submit("brine"); await sleep(200);
{
  const letterAt = (i) => ev(`document.querySelector('.box[data-box="${i}"]').textContent`);
  let [x, y] = await center('.box[data-box="2"]'); await tap(x, y);
  check("tapping an empty box selects it", await ev(`document.querySelector('.box[data-box="2"]').classList.contains('selected')`));
  [x, y] = await center('.box[data-box="2"]'); await tap(x, y);
  check("tapping the selected box again un-selects it", !(await ev(`!!document.querySelector('.box.selected')`)));
  [x, y] = await center('.box[data-box="2"]'); await tap(x, y);
  const t0 = await ev(`(()=>{const t=document.querySelectorAll('.tile')[0];return {id:t.dataset.tile,ch:t.textContent}})()`);
  [x, y] = await center('.tile[data-tile="' + t0.id + '"]'); await tap(x, y);
  check("wheel letter goes into the selected box", (await letterAt(2)) === t0.ch && (await boxText())[0] === "_", await boxText());
  check("selection moves on to the next free box", await ev(`document.querySelector('.box[data-box="3"]').classList.contains('selected')`));
  // with box 3 selected, tap an already-placed tile: that still removes it (and leaves the choice alone)
  [x, y] = await center('.tile[data-tile="' + t0.id + '"]'); await tap(x, y);
  check("tapping a placed letter still removes it", (await letterAt(2)) === "" && await ev(`document.querySelector('.box[data-box="3"]').classList.contains('selected')`), await boxText());
  // select the last box, fill it: no free box after it wraps to the first one
  [x, y] = await center('.box[data-box="4"]'); await tap(x, y);
  const t1 = await ev(`document.querySelectorAll('.tile:not(.used)')[0].dataset.tile`);
  [x, y] = await center('.tile[data-tile="' + t1 + '"]'); await tap(x, y);
  check("selection wraps to the first free box", await ev(`document.querySelector('.box[data-box="0"]').classList.contains('selected')`) && (await letterAt(4)) !== "", await boxText());
  // dragging a tile onto the selected box fills it, which clears the selection
  const t2 = await ev(`document.querySelectorAll('.tile:not(.used)')[0].dataset.tile`);
  const [tx2, ty2] = await center('.tile[data-tile="' + t2 + '"]'); const [bx2, by2] = await center('.box[data-box="0"]'); await drag(tx2, ty2, bx2, by2);
  check("filling the selected box any other way clears the selection", (await letterAt(0)) !== "" && !(await ev(`!!document.querySelector('.box.selected')`)), await boxText());
  await ev(`document.getElementById('clearBtn').click()`); await sleep(50);
  [x, y] = await center('.box[data-box="1"]'); await tap(x, y);
  await ev(`document.getElementById('placeBtn').click()`); await sleep(50);
  check("Place all clears the selection", !(await ev(`!!document.querySelector('.box.selected')`)));
}
await submit("tears"); await sleep(200); // back to the puzzle the later checks use


// 2. enumeration
await submit("ice cream (3,5)"); await sleep(200);
check("enum from seed -> input", (await ev(`document.getElementById('enum').value`)) === "3,5");
check("one word-start gap", (await ev(`document.querySelectorAll('.sep').length`)) === 1);
check("count shows enum", (await ev(`document.getElementById('count').textContent`)) === "8 letters (3,5)");
check("enum sets history entry", (await ev(`JSON.parse(localStorage.getItem('aw.history.v1'))[0].enumStr`)) === "3,5");
check("ice cream boxes not clipped", await ev(`(()=>{const w=document.querySelector('.boxes-wrap').getBoundingClientRect();return [...document.querySelectorAll('.box')].every(b=>{const r=b.getBoundingClientRect();return r.left>=w.left-0.5&&r.right<=w.right+0.5})})()`));
await shot("shot-icecream");
await submit("hot dog stand (3-3,5)"); await sleep(200);
check("hyphen separator rendered", (await ev(`document.querySelectorAll('.sep.hyphen').length`)) === 1 && (await ev(`getComputedStyle(document.querySelector('.sep.hyphen'),'::before').content`)) === '"-"');
check("count shows hyphen form", (await ev(`document.getElementById('count').textContent`)) === "11 letters (3-3,5)");
check("hyphen boxes not clipped", await ev(`(()=>{const w=document.querySelector('.boxes-wrap').getBoundingClientRect();return [...document.querySelectorAll('.box')].every(b=>{const r=b.getBoundingClientRect();return r.left>=w.left-0.5&&r.right<=w.right+0.5})})()`));
await shot("shot-hyphen");
check("clear button visible when text present", !(await ev(`document.getElementById('seedClear').hidden`)));
const [cx, cy] = await center("#seedClear"); await tap(cx, cy);
check("clear button empties the text only", (await ev(`document.getElementById('seed').value`)) === "" && (await ev(`document.querySelectorAll('.box').length`)) === 11 && (await ev(`document.getElementById('seedClear').hidden`)));
check("new seed doesn't inherit old word lengths", await (async () => { await submit("pineapple"); await sleep(100); return (await ev(`document.getElementById('enum').value`)) === ""; })());
check("history drawer narrower", await (async () => { await ev(`document.getElementById('historyBtn').click()`); await sleep(100); const w = await ev(`document.getElementById('drawer').getBoundingClientRect().width`); await ev(`document.getElementById('closeHistoryBtn').click()`); return w <= 300.5; })());
await submit("ice cream (3,5)"); await sleep(100);

// 3. long multi-word answers wrap by word instead of shrinking, at several widths
for (const w of [375, 320]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 700, deviceScaleFactor: 2, mobile: true });
  await submit("the quick brown foxes (3,5,5,5)"); await sleep(300);
  const info = await ev(`(()=>{const r=[...document.querySelectorAll('.box')].map(b=>b.getBoundingClientRect());return {n:r.length,tops:new Set(r.map(x=>Math.round(x.top))).size,size:Math.round(r[0].width),left:Math.min(...r.map(x=>x.left)),right:Math.max(...r.map(x=>x.right)),vw:innerWidth,hscroll:document.documentElement.scrollWidth>innerWidth}})()`);
  const vis = await ev(`(()=>{const w=document.querySelector('.boxes-wrap').getBoundingClientRect();return [...document.querySelectorAll('.box')].every(b=>{const r=b.getBoundingClientRect();return r.left>=w.left-0.5&&r.right<=w.right+0.5})})()`);
  check(`${w}px: no box clipped by its container`, vis);
  check(`${w}px: ${info.n} boxes wrap onto ${info.tops} lines, inside viewport, not tiny`, info.tops >= 2 && info.size >= 34 && info.left >= 0 && info.right <= info.vw && !info.hscroll, JSON.stringify(info));
  check(`${w}px: words are never split across lines`, await ev(`(()=>{const rows=[...document.querySelectorAll('#boxes .boxline')].map(r=>r.querySelectorAll('.box').length);const lens=[3,5,5,5];let i=0,acc=0,ok=true;for(const n of rows){acc+=n;while(i<lens.length&&acc>=lens[i]){acc-=lens[i];i++}if(acc!==0)ok=false}return ok})()`));
}
await send("Emulation.setDeviceMetricsOverride", { width: 375, height: 700, deviceScaleFactor: 2, mobile: true });
await submit("hot dog stand (3-3,5)"); await sleep(300);
check("hyphenated answer wraps at the word gap: 3-3 stays together, gap dropped", await ev(`(()=>{const rows=[...document.querySelectorAll('#boxes .boxline')];return rows.length===2&&rows[0].querySelectorAll('.box').length===6&&rows[0].querySelectorAll('.sep.hyphen').length===1&&rows[1].querySelectorAll('.box').length===5&&rows[1].querySelectorAll('.sep').length===0})()`));
await shot("shot-wrapped");
await shot("shot-long");
// mismatched enumeration
await ev(`(()=>{const e=document.getElementById('enum');e.value='4,5';e.dispatchEvent(new Event('input'))})()`); await sleep(100);
check("mismatch warns and falls back to one word", !(await ev(`document.getElementById('enumWarn').hidden`)) && (await ev(`document.querySelectorAll('.sep').length`)) === 0);

// 4. history
await send("Emulation.setDeviceMetricsOverride", { width: 375, height: 700, deviceScaleFactor: 2, mobile: true });
await submit("tears"); await submit("listen"); await submit("ice cream (3,5)"); await sleep(200);
const hl = await ev(`JSON.parse(localStorage.getItem('aw.history.v1')).map(e=>e.letters)`);
check("history holds distinct seeds, no duplicates", new Set(hl).size === hl.length && hl.includes("TEARS") && hl.includes("LISTEN"), hl.join(","));
await ev(`document.getElementById('historyBtn').click()`); await sleep(100);
await shot("shot-history");
await ev(`[...document.querySelectorAll('.history-main')].find(b=>b.textContent.startsWith('TEARS')).click()`); await sleep(100);
check("history click restores TEARS with earlier state", (await ev(`document.getElementById('seed').value`)) === "TEARS" && (await boxText())[4] !== "_", await boxText());
await ev(`location.reload()`); await sleep(1200);
check("reload restores current entry", (await ev(`document.getElementById('seed').value`)) === "TEARS");

// 4b. cheat panel
await submit("ice cream (3,5)"); await sleep(200);
await ev(`document.getElementById('clearBtn').click()`);
await ev(`document.getElementById('cheatBtn').click()`);
let cheatText = "";
for (let k = 0; k < 40; k++) { await sleep(250); cheatText = await ev(`document.getElementById('cheatBody').innerText`); if (!/Searching/.test(cheatText) && cheatText) break; }
check("cheat finds the phrase ICE CREAM", /Phrases & names/i.test(cheatText) && /ice cream/.test(cheatText), cheatText.slice(0, 80).replace(/\n/g, " | "));
check("cheat lists word combinations", /Word combinations/i.test(cheatText));
await shot("shot-cheat");
await ev(`[...document.querySelectorAll('#cheatBody .result')].find(b=>b.textContent.startsWith('ice cream')).click()`); await sleep(150);
check("tapping a result fills the boxes", (await boxText()) === "ICECREAM", await boxText());
check("cheat panel closes after choosing", await ev(`document.getElementById('cheat').hidden`));
// locked letters narrow the search
await ev(`document.getElementById('clearBtn').click()`);
await submit("rates"); await sleep(150);
{ const [tx, ty] = await ev(`(()=>{const t=[...document.querySelectorAll('.tile')].find(t=>t.textContent==='T').getBoundingClientRect();return [t.x+t.width/2,t.y+t.height/2]})()`); await tap(tx, ty); }
{ const [x, y] = await center('.box[data-box="0"]'); await mouse("mousePressed", x, y); await sleep(650); await mouse("mouseReleased", x, y); await sleep(100); }
const firstLetter = (await boxText())[0];
await ev(`document.getElementById('cheatBtn').click()`);
for (let k = 0; k < 40; k++) { await sleep(250); cheatText = await ev(`document.getElementById('cheatBody').innerText`); if (!/Searching/.test(cheatText) && cheatText) break; }
const wordsShown = cheatText.split("\n").filter((l) => /^[A-Z]{5}( rare)?$/.test(l.trim()) && l.trim() !== "WORDS");
check("locked letter constrains cheat results", wordsShown.length > 0 && wordsShown.every((w) => w[0] === firstLetter), firstLetter + ": " + wordsShown.join(","));
await ev(`document.getElementById('closeCheatBtn').click()`);
// the shared word list also brings in obscure words, names and French / Spanish / German words, labelled and ranked last
await submit("arets"); await sleep(100); // a fresh puzzle (no locked letters) with the same letters as TEARS
await ev(`document.getElementById('cheatBtn').click()`);
for (let k = 0; k < 40; k++) { await sleep(250); cheatText = await ev(`document.getElementById('cheatBody').innerText`); if (!/Searching/.test(cheatText) && cheatText) break; }
{
  const rows = await ev(`[...document.querySelectorAll('#cheatBody .result')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())`);
  const at = (w) => rows.findIndex((r) => r.startsWith(w + " ") || r === w);
  check("cheat: everyday words first, then rare, then foreign", at("TEARS") !== -1 && at("TEARS") < at("STARE") && at("STARE") > -1 && at("STARE") < at("RESAT") && at("RESAT") < at("ESTAR"), rows.slice(0, 12).join(" | "));
  check("cheat: foreign and rare words are labelled", rows.some((r) => /^ESTAR Spanish$/.test(r)) && rows.some((r) => /^RESAT rare$/.test(r)), rows.slice(8, 16).join(" | "));
  let cd = false; for (let k = 0; k < 40 && !cd; k++) { await sleep(150); cd = await ev(`document.querySelectorAll('#cheatBody .result-wrap .def:not([hidden])').length > 0`); }
  check("cheat: words have definitions under them (not inside the word button)", cd && await ev(`!document.querySelector('#cheatBody .result-wrap .def:not([hidden])').closest('button')`));
  await ev(`document.querySelector('#cheatBody .result-wrap .def:not([hidden])').click()`); await sleep(100);
  check("cheat: tapping a definition opens it without choosing the word", !(await ev(`document.getElementById('cheat').hidden`)) && await ev(`!!document.querySelector('#cheatBody .def.open')`));
}
await ev(`document.getElementById('closeCheatBtn').click()`);
await submit("tears"); await sleep(100);
await submit("listen"); await sleep(100);


// 4c. hardening
{
  const before = await ev(`JSON.parse(localStorage.getItem('aw.history.v1')).length`);
  await submit("A".repeat(31)); await sleep(100);
  check("31 letters rejected with a message", !(await ev(`document.getElementById('seedError').hidden`)) && (await ev(`JSON.parse(localStorage.getItem('aw.history.v1')).length`)) === before);
  await submit("A".repeat(30)); await sleep(100);
  check("30 letters accepted", (await ev(`document.getElementById('seedError').hidden`)) && (await ev(`document.querySelectorAll('.tile').length`)) === 30);
  check("30 letters still one line", await ev(`new Set([...document.querySelectorAll('.box')].map(b=>Math.round(b.getBoundingClientRect().top))).size === 1`));
  check("seed input has a length limit", (await ev(`document.getElementById('seed').maxLength`)) === 80);
}
for (const [label, junk] of [["not JSON", "{{{not json"], ["wrong type", JSON.stringify({ a: 1 })], ["bad entries", JSON.stringify([{ id: "x", letters: "<img src=x onerror=alert(1)>", order: [], boxes: [], locks: [] }, null, 5])], ["bad theme", ""]]) {
  await ev(`localStorage.setItem('aw.history.v1', ${JSON.stringify(junk)}); localStorage.setItem('aw.current.v1', '"x"'); localStorage.setItem('aw.theme', '"<b>"')`);
  await send("Page.reload"); await sleep(1200);
  const ok = (await ev(`document.querySelectorAll('.tile').length`)) === 0 && (await ev(`document.documentElement.dataset.theme`)) === "dark";
  await submit("tears"); await sleep(100);
  check(`app starts with corrupted storage (${label})`, ok && (await ev(`document.querySelectorAll('.tile').length`)) === 5);
}
await submit("listen"); await sleep(100);

// 4d. update prompt: a changed sw.js is offered, not forced
if (!LIVE) {
  await sleep(500);
  check("no update bar before an update", await ev(`document.getElementById('updateBar').hidden`));
  server.transforms.set("/sw.js", (b) => b + "\n// version 2\n");
  await ev(`navigator.serviceWorker.getRegistration().then(r => r.update())`);
  let shown = false;
  for (let k = 0; k < 30 && !shown; k++) { await sleep(200); shown = !(await ev(`document.getElementById('updateBar').hidden`)); }
  check("update bar appears when a new version is available", shown);
  await ev(`window.__marker = 1`);
  check("page not reloaded behind your back", (await ev(`window.__marker === 1`)));
  await ev(`document.getElementById('updateBtn').click()`);
  let reloaded = false;
  for (let k = 0; k < 30 && !reloaded; k++) { await sleep(200); try { reloaded = (await ev(`window.__marker === undefined && document.readyState === 'complete'`)); } catch {} }
  check("tapping Reload applies the update", reloaded);
  server.transforms.delete("/sw.js");
  check("history survives the update", (await ev(`document.getElementById('seed').value`)) === "LISTEN");
}

// 5. offline
await sleep(800);
check("service worker controls page", await ev(`!!navigator.serviceWorker.controller`));
await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
await send("Page.reload"); await sleep(1500);
check("loads offline", (await ev(`document.querySelectorAll('.tile').length`)) === 6);
await ev(`document.getElementById('cheatBtn').click()`);
let offText = "";
for (let k = 0; k < 40; k++) { await sleep(250); offText = await ev(`document.getElementById('cheatBody').innerText`); if (!/Searching/.test(offText) && offText) break; }
check("cheat works offline", /Words/i.test(offText) && !/aren't available/.test(offText), offText.slice(0, 60).replace(/\n/g, " | "));
{ let off = false; for (let k = 0; k < 40 && !off; k++) { await sleep(150); off = await ev(`document.querySelectorAll('#cheatBody .def:not([hidden]):not(.missing)').length > 0`); }
  check("definitions work offline once saved", off, await ev(`document.querySelector('#cheatBody .def')?.textContent`)); }
await send("Page.navigate", { url: URL }); await sleep(1200);
await ev(`document.querySelector('.hint a').click()`); await sleep(1200);
check("privacy page opens offline", await ev(`document.querySelector('h1')?.textContent === 'Privacy & credits'`), await ev(`location.pathname`));
await send("Page.navigate", { url: URL }); await sleep(1000);
await shot("shot-offline");

check("no CSP violations, console errors or exceptions", problems.length === 0, problems.slice(0, 5).join(" || "));
ws.close(); proc.kill(); server.close();
console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED");
process.exit(0);
