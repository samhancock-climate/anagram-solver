import assert from "node:assert/strict";
import * as c from "../public/core.js";

assert.equal(c.normalise("Tears, é!"), "TEARSE");
assert.deepEqual(c.extractEnum("ice cream (3,5)"), { seed: "ice cream", enumStr: "3,5" });
assert.deepEqual(c.extractEnum("tears"), { seed: "tears", enumStr: "" });
assert.deepEqual(c.parseEnum("", 8).groups, [8]);
assert.deepEqual(c.parseEnum("3,5", 8).groups, [3, 5]);
assert.deepEqual(c.parseEnum("(3 5)", 8).groups, [3, 5]);
assert.deepEqual(c.parseEnum("35", 8).groups, [3, 5]);
assert.deepEqual(c.parseEnum("15", 15).groups, [15]);
assert.deepEqual(c.parseEnum("4,5", 8), { groups: [8], seps: [], ok: false });
assert.deepEqual(c.parseEnum("x", 8), { groups: [8], seps: [], ok: false });
assert.deepEqual([...c.breakBefore([3, 2, 3]).keys()], [3, 5]);
const h = c.parseEnum("3-3,5", 11);
assert.deepEqual(h.groups, [3, 3, 5]);
assert.deepEqual(h.seps, ["-", " "]);
assert.equal(c.formatEnum(h), "3-3,5");
assert.deepEqual(c.parseEnum("4, 4", 8).seps, [" "]);
assert.deepEqual(c.parseEnum("35", 8).seps, [" "]);
assert.deepEqual(c.extractEnum("x-ray (1-3)"), { seed: "x-ray", enumStr: "1-3" });
const hy = c.makeEntry("ABCDEFG", "3-4");
hy.boxes = hy.boxes.map((_, i) => i);
assert.equal(c.arrangement(hy), "ABC-DEFG");
// shuffleBoxes: permutes placed letters among unlocked boxes only
const sh = c.makeEntry("ABCDEF");
sh.boxes = [0, 1, 2, 3, 4, 5];
sh.locks[0] = true; sh.locks[5] = true;
for (let k = 0; k < 50; k++) {
  const before = sh.boxes.slice();
  assert.ok(c.shuffleBoxes(sh));
  assert.equal(sh.boxes[0], 0); assert.equal(sh.boxes[5], 5);
  assert.deepEqual([...sh.boxes].sort(), [0, 1, 2, 3, 4, 5]);
  assert.notDeepEqual(sh.boxes, before);
}
const em = c.makeEntry("ABCD");
assert.ok(c.shuffleBoxes(em)); // empty -> lays everything out
assert.ok(em.boxes.every((b) => b !== null));
const one = c.makeEntry("ABCD"); one.boxes[0] = 0;
assert.ok(!c.shuffleBoxes(one)); // single placed letter: nothing to shuffle

const e = c.makeEntry("TEARS", "");
assert.equal(e.order.length, 5);
assert.ok(c.tapWheelTile(e, 0));
assert.equal(e.boxes[0], 0);
assert.ok(c.tapWheelTile(e, 1));
assert.ok(c.placeTile(e, 1, 0)); // swap
assert.deepEqual(e.boxes.slice(0, 2), [1, 0]);
assert.ok(c.toggleLock(e, 0));
assert.ok(!c.placeTile(e, 4, 0)); // locked
assert.ok(!c.tapBox(e, 0));
c.clearUnlocked(e);
assert.deepEqual(e.boxes, [1, null, null, null, null]);
assert.equal(c.arrangement(e), "E····");
const e2 = c.makeEntry("AAA");
assert.equal(e2.order.length, 3); // no infinite loop on identical letters

// tap a box, then a wheel tile: the tile goes where you pointed, not the first free box
const sel = c.makeEntry("ABCDE");
assert.ok(c.tapWheelTile(sel, 3, 2));
assert.deepEqual(sel.boxes, [null, null, 3, null, null]);
assert.ok(c.tapWheelTile(sel, 4, 2)); // that box is taken now: falls back to the first free one
assert.deepEqual(sel.boxes, [4, null, 3, null, null]);
sel.locks[0] = true;
assert.ok(c.tapWheelTile(sel, 0, 0)); // locked: falls back too
assert.deepEqual(sel.boxes, [4, 0, 3, null, null]);
// boxes now: [4, 0, 3, _, _] with box 0 locked
assert.equal(c.nextFreeBox(sel, 1), 3);
assert.equal(c.nextFreeBox(sel, 3), 4);
sel.boxes[4] = 1;
assert.equal(c.nextFreeBox(sel, 4), 3); // wraps round to the start
sel.boxes[3] = 2;
assert.equal(c.nextFreeBox(sel, 0), -1); // nothing free

// layoutBoxes
const lay = (en, n, w) => { const p = c.parseEnum(en, n); return c.layoutBoxes(p.groups, p.seps, w); };
const flat = (l) => l.lines.flat();
const AVAIL = 355; // roughly an iPhone's usable width
{
  const short = lay("3,5", 8, AVAIL); // fits comfortably: one line, word gap kept
  assert.equal(short.lines.length, 1);
  assert.deepEqual(short.lines[0], [0, 1, 2, " ", 3, 4, 5, 6, 7]);
  const word = lay("", 14, AVAIL); // a single word can't wrap: one line, shrunk
  assert.equal(word.lines.length, 1);
  assert.ok(word.size < 34);
  const hy = lay("3-3,5", 11, AVAIL); // too small on one line -> wraps, hyphen stays with the line it ends
  assert.equal(hy.lines.length, 2);
  assert.deepEqual(hy.lines[0], [0, 1, 2, "-", 3, 4, 5]);
  assert.deepEqual(hy.lines[1], [6, 7, 8, 9, 10]); // the word gap at the wrap point is dropped
  assert.ok(hy.size >= 34);
  // A single word is never split, however small it gets; a hyphenated compound may break after its hyphen.
  const hyphenated = lay("10", 10, AVAIL);
  assert.equal(hyphenated.lines.length, 1);
  assert.deepEqual(hyphenated.lines[0], [...Array(10).keys()]);
  const bloody = lay("6-5", 11, AVAIL);
  assert.deepEqual(bloody.lines, [[0, 1, 2, 3, 4, 5, "-"], [6, 7, 8, 9, 10]]);
  const four = lay("3,5,6,3", 17, AVAIL);
  assert.ok(four.lines.length >= 2 && four.size >= 34);
  assert.deepEqual(flat(four).filter((x) => typeof x === "number"), [...Array(17).keys()]); // every box exactly once, in order
  const hyphenWrap = lay("5-5-5", 15, AVAIL); // wrap at a hyphen: it ends the line
  assert.ok(hyphenWrap.lines.length >= 2);
  assert.equal(hyphenWrap.lines[0].at(-1), "-");
  assert.notEqual(hyphenWrap.lines[1][0], "-");
  const longWord = lay("3,12", 15, AVAIL); // a word wider than comfortable: the biggest size at which every word still fits
  assert.equal(longWord.lines.length, 2);
  assert.ok(longWord.size < 34 && longWord.size >= lay("", 15, AVAIL).size);
}
for (const w of [300, 355, 480]) { // nothing ever overflows the width, whatever the answer
  for (const [en, n] of [["3,5", 8], ["3-3,5", 11], ["3,5,6,3", 17], ["5-5-5", 15], ["1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1", 20], ["10,10,10", 30], ["", 30]]) {
    const l = lay(en, n, w);
    for (const line of l.lines) {
      const boxes = line.filter((x) => typeof x === "number").length;
      const used = boxes * l.size + line.filter((x) => typeof x !== "number").reduce((a, x) => a + c.SEP_WIDTH[x], 0) + l.gap * (line.length - 1);
      if (l.size > 10) assert.ok(used <= w, `${en} @${w}: line is ${used}px`);
    }
  }
}
console.log("core ok");
