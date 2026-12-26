import { test } from "node:test";
import assert from "node:assert/strict";
import { leaderAlerts, liveDay, teeAlerts, teeMinutes } from "../src/alerts.js";

const when = (text) => Date.parse(`${text}+10:00`);
const sheets = { saturday: [{ teeTime: "9:10", hole: 1, players: ["b", "a"] }, { teeTime: "", players: ["c"] }], friday: [{ teeTime: "1:00", players: ["d"] }] };

test("reads the ways tee times get typed", () => {
  assert.equal(teeMinutes("9:10"), 550);
  assert.equal(teeMinutes("0910"), 550);
  assert.equal(teeMinutes("1:00"), 780);
  assert.equal(teeMinutes("12.30 pm"), 750);
  assert.equal(teeMinutes("tbc"), null);
});

test("reminds a group half an hour out, and only then", () => {
  assert.equal(teeAlerts(when("2027-08-07T08:35:00"), sheets).length, 0);
  const [alert] = teeAlerts(when("2027-08-07T08:40:00"), sheets);
  assert.equal(alert.title, "You tee off at 9:10 am");
  assert.deepEqual(alert.players, ["a", "b"]);
  assert.equal(teeAlerts(when("2027-08-07T08:55:00"), sheets).length, 0);
  assert.equal(teeAlerts(when("2027-08-06T12:30:00"), sheets)[0].title, "You tee off at 1:00 pm");
});

test("keeps one key while nothing changes", () => {
  const a = teeAlerts(when("2027-08-07T08:40:00"), sheets)[0].key;
  assert.equal(teeAlerts(when("2027-08-07T08:45:00"), sheets)[0].key, a);
});

test("announces a leader, not every point", () => {
  const rows = [{ name: "Sam", points: 20, thru: 10 }, { name: "Alex", points: 18, thru: 9 }, { name: "Kim", points: 15, thru: 11 }];
  const [alert] = leaderAlerts("saturday", rows);
  assert.equal(alert.body, "Sam leads on 20 points.");
  assert.equal(leaderAlerts("saturday", [{ ...rows[0], points: 24 }, rows[1], rows[2]])[0].key, alert.key);
  assert.equal(leaderAlerts("saturday", rows.slice(0, 2)).length, 0);
  assert.equal(leaderAlerts("sunday", [{ name: "Team A", nett: 62, thru: 18 }, { name: "Team B", nett: 60, thru: 12 }])[0].body, "Team A set the mark with a nett 62 through 14 holes.");
});

test("only watches the board during play", () => {
  assert.equal(liveDay(when("2027-08-07T12:00:00")), "saturday");
  assert.equal(liveDay(when("2027-08-07T22:00:00")), null);
  assert.equal(liveDay(when("2026-12-23T12:00:00")), null);
});
