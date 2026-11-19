const assert = require("node:assert/strict");
const test = require("node:test");
const { presentation } = require("../src/score-view.js");
const scoring = require("../src/scoring.js");

test("badge and panel share one decimal and explicit evidence labels without tilde", () => {
  assert.equal(presentation({ score: 8.44, scoreStatus: "valued" }).label, "8.4");
  assert.equal(presentation({ score: 8.4, scoreStatus: "valued" }).tone, "high");
  assert.equal(presentation({ score: 8.4, scoreStatus: "provisional" }).label, "8.4");
  assert.equal(presentation({ score: 8.4, scoreStatus: "provisional" }).statusLabel, "Needs comparisons");
  assert.equal(presentation({ score: 8.4, scoreStatus: "provisional" }).tone, "mid");
  assert.equal(presentation({ score: 5, scoreStatus: "valued" }).tone, "low");
});

test("missing evidence never becomes a fabricated numeric or free-item score", () => {
  assert.equal(presentation().label, "…");
  assert.equal(presentation({ score: NaN }).label, "…");
  assert.equal(presentation({ score: 2, placeholder: { value: true } }).label, "Price?");
});

test("serious risk remains explicit even when the cash price is missing", () => {
  const view = presentation({ score: 1.5, placeholder: { value: true }, verdict: { code: "hard-pass", label: "High risk", tone: "low", reason: "Ownership lock disclosed", nextStep: "Verify ownership" } });
  assert.equal(view.label, "1.5");
  assert.equal(view.statusLabel, "High risk");
  assert.equal(view.tone, "low");
});

test("cached batch scorer preserves individual analysis results", () => {
  const rows = [7000, 11000, 11500, 12000].map((price, i) => ({ id: String(i), title: "ThinkPad L480 i5-8250U", text: "16GB RAM 512GB SSD fully working", price }));
  const expected = rows.map(item => scoring.scoreListing(item, rows));
  assert.deepEqual(scoring.scoreListings(rows), expected);
});
