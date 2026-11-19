const assert = require("node:assert/strict");
const test = require("node:test");
const Vision = require("../src/vision-auditor.js");

test("visual auditor normalizes findings as unconfirmed", () => {
  const result = Vision.normalize({ summary: "Review", possibleDefects: [{ label: "Crack", evidence: "line near hinge", confidence: 1.4, repairCategory: "hinge", suggestedCost: 2200, confirmed: true }] });
  assert.equal(result.possibleDefects[0].confirmed, false);
  assert.equal(result.possibleDefects[0].confidence, 1);
});

test("visual prompt contains limited listing context and cautious language", () => {
  const prompt = Vision.promptFor({ title: "Laptop", text: "working", price: 5000, seller: "private name", image: "secret-url" });
  assert.match(prompt, /POSSIBLE/);
  assert.doesNotMatch(prompt, /private name|secret-url/);
});
