const assert = require("node:assert/strict");
const test = require("node:test");
const auditor = require("../src/ai-auditor.js");

test("builds a privacy-limited prompt without image or seller fields", () => {
  const prompt = auditor.buildPrompt({
    title: "Laptop",
    price: 10000,
    text: "Needs battery",
    category: "Laptop",
    specs: { ramGb: 16 },
    sellerName: "Private Seller",
    image: "https://example.com/private.jpg"
  });
  assert.match(prompt, /Needs battery/);
  assert.match(prompt, /never provide a peso amount/i);
  assert.doesNotMatch(prompt, /Private Seller/);
  assert.doesNotMatch(prompt, /private\.jpg/);
});

test("normalizes and limits structured audit output", () => {
  const audit = auditor.normalizeAudit({
    summary: "Possible battery issue.",
    detectedSpecs: [{ field: "RAM", value: "16 GB", evidence: "16GB RAM", confidence: 0.91 }],
    defects: [{ label: "Battery", evidence: "Needs battery", confidence: 1.7, repairCategory: "battery" }],
    contradictions: [],
    liquidityTier: "impossible-tier",
    liquidityReason: "Older unit",
    sellerQuestions: ["Does it power on without the charger?"],
    confidence: -2
  });
  assert.equal(audit.defects[0].confidence, 1);
  assert.equal(audit.confidence, 0);
  assert.equal(audit.liquidityTier, "unknown");
  assert.equal(audit.engine, "Chrome built-in AI");
  assert.deepEqual(audit.detectedSpecs[0], { field: "RAM", value: "16 GB", evidence: "16GB RAM", confidence: 0.91 });
});

test("legacy ungrounded AI spec strings remain visible as uncertain suggestions", () => {
  const audit = auditor.normalizeAudit({
    summary: "Review specs.",
    detectedSpecs: ["16GB RAM"],
    defects: [], contradictions: [], liquidityTier: "unknown",
    liquidityReason: "", sellerQuestions: [], confidence: 0.4
  });
  assert.equal(audit.detectedSpecs[0].evidence, "");
  assert.equal(audit.detectedSpecs[0].confidence, 0.5);
});

test("reports unsupported when LanguageModel is absent", async () => {
  assert.equal(await auditor.availability(), "unsupported");
});
