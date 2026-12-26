import { test } from "node:test";
import assert from "node:assert/strict";
import { asGviz, firstHoles, frozenTotal, publicRows } from "../src/board.js";

const card = Array.from({ length: 18 }, (_, i) => ({ hole: i + 1, currentScore: 5, points: i + 1 }));

test("counts 14 holes from wherever the group started", () => {
  assert.deepEqual(firstHoles(card, 16).map((h) => h.hole), [16, 17, 18, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(frozenTotal("saturday", card, 1), 105);
  assert.equal(frozenTotal("sunday", card, 1, 9), 63);
});

const row = (name, total, thru) => ({ name, total, thru, cells: [null, 99, name, total, 20, 20, thru, 0, 0, null, null, 99] });
const rows = [row("Winner", 45, 18), row("Early", 30, 14), row("Waiting", 0, 0)];

test("hides the real total and place until the reveal", () => {
  const shown = publicRows("saturday", rows, new Map([["Winner", 28]]), -1);
  assert.deepEqual(shown.map((r) => [r.name, r.total, r.rank]), [["Early", 30, 1], ["Winner", 28, 2], ["Waiting", 0, null]]);
  const sent = asGviz({ freeze: {}, cols: [], rows: shown });
  assert.ok(!sent.includes("45") && !sent.includes("99"), "no real total or sheet rank goes out");
});

test("leaves a total blank rather than show it when a card can't be read", () => {
  const shown = publicRows("saturday", rows, new Map(), undefined);
  assert.equal(shown.find((r) => r.name === "Winner").total, null);
});

test("reveals from the bottom up", () => {
  assert.deepEqual(publicRows("saturday", rows, new Map(), 1).map((r) => r.name), ["Early", "Waiting"]);
  assert.deepEqual(publicRows("saturday", rows, new Map(), 0).map((r) => r.name), ["Winner", "Early", "Waiting"]);
});
