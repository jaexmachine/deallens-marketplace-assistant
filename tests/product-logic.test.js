const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../src/scoring.js");
const { presentation } = require("../src/score-view.js");

const base = {
  id: "lead", title: "ThinkPad T480 laptop i5-8250U", price: 8000, manualReferencePrice: 14000,
  description: "16GB RAM 512GB SSD. Fully working. Keyboard and screen tested. Original charger included.", descriptionComplete: true
};
const settings = { defaultCosts: 500, minimumScore: 5.5, maxPrice: 10000, keywords: "laptop" };
const score = (patch = {}, options = {}) => S.scoreListing({ ...base, ...patch }, [], { ...settings, ...options });

test("ratings decrease as total purchase cost rises with identical evidence", () => {
  const results = [6000, 8000, 10000, 12000, 14000, 16000].map(price => score({ price }));
  for (let i = 1; i < results.length; i++) {
    assert.ok(results[i].score <= results[i - 1].score);
    assert.ok(results[i].expectedProfit < results[i - 1].expectedProfit);
  }
  assert.equal(results.at(-1).verdict.code, "overpriced");
});

test("losses, break-even and thin margins never qualify as a good flip", () => {
  for (const price of [15000, 13500, 12500]) {
    const a = score({ price }, { maxPrice: 0, minimumScore: 1 });
    assert.equal(a.criteria.qualifies, false);
    assert.ok(a.score <= 5.4);
    assert.ok(["overpriced", "low-margin"].includes(a.verdict.code));
  }
});

test("missing comparisons and details receive distinct non-danger labels without tilde", () => {
  const comparisons = score({ manualReferencePrice: undefined });
  const details = score({ description: "", text: "", descriptionComplete: false, manualReferencePrice: undefined });
  assert.equal(comparisons.verdict.code, "needs-comps");
  assert.equal(details.verdict.code, "needs-details");
  assert.ok(comparisons.score > details.score);
  for (const a of [comparisons, details]) {
    assert.ok(a.score <= 5.4);
    assert.equal(a.expectedProfit, null);
    assert.equal(a.criteria.qualifies, false);
    assert.match(presentation(a).label, /^\d\.\d$/);
    assert.doesNotMatch(presentation(a).label, /~/);
  }
});

test("card previews receive a title estimate instead of requiring a description", () => {
  const a = score({ description: "", text: "ThinkPad T480 i5-8250U ₱8,000", descriptionSource: "card-preview", descriptionComplete: false, manualReferencePrice: undefined });
  assert.equal(a.scoreMethod, "title-estimate");
  assert.match(a.verdict.code, /^title-/);
  assert.ok(a.score >= 1 && a.score <= 7.4);
});

test("opening a card and capturing its description reruns the full scoring method", () => {
  const card = score({ description: "", text: "ThinkPad T480 i5-8250U ₱8,000", descriptionSource: "card-preview", descriptionComplete: false, manualReferencePrice: undefined });
  const detail = score({ description: "ThinkPad T480 i5-8250U, 16GB RAM, 512GB SSD. Fully working with original charger.", descriptionSource: "full-detail", descriptionComplete: true, manualReferencePrice: undefined });
  assert.equal(card.scoreMethod, "title-estimate");
  assert.notEqual(detail.scoreMethod, "title-estimate");
  assert.equal(detail.verdict.code, "needs-comps");
});

test("specific product titles count as identity outside the laptop spec parser", () => {
  const a = score({ title: "Canon EOS M50 Mark II", description: "Complete and fully working. Can test during meetup.", text: "", descriptionComplete: true, manualReferencePrice: undefined });
  assert.equal(a.verdict.code, "needs-comps");
});

test("a resale reference does not make unknown condition a verified good deal", () => {
  const a = score({ description: "i5-8250U. 16GB RAM 512GB SSD, comes with original charger, available in Manila." });
  assert.equal(a.condition.status, "unknown");
  assert.equal(a.verdict.code, "needs-condition");
  assert.equal(a.criteria.qualifies, false);
  assert.ok(a.score < score().score);
});

test("rating exposes evidence for price, specs, condition, repair, risk, and asking-price comparisons", () => {
  const a = score({ manualReferencePrice: undefined, description: "i5-8250U 16GB RAM 512GB SSD. Needs battery." });
  assert.deepEqual(Object.keys(a.ratingFactors), ["price", "modelSpecs", "condition", "repairCosts", "risk", "comparables"]);
  assert.match(a.ratingFactors.modelSpecs, /i5-8250U|cpu/i);
  assert.match(a.ratingFactors.repairCosts, /₱/);
  assert.match(a.ratingFactors.comparables, /asking-price/);
  assert.match(a.ratingFactors.condition, /Reported issue|Seller claims|unknown/i);
});

test("price unknown, payment risk and ownership locks are explicit", () => {
  assert.equal(presentation(score({ price: 123 })).label, "Price?");
  for (const text of ["Payment first for delivery", "GPU Code 43 issue", "Activation lock"]) {
    const a = score({ price: 2000, description: `${base.description} ${text}` });
    assert.equal(a.verdict.code, "hard-pass");
    assert.equal(a.criteria.qualifies, false);
    assert.ok(a.score <= 3.5);
    assert.equal(presentation(a).tone, "low");
  }
});

test("component failure is not automatically a whole dead unit and includes a reserve", () => {
  const a = score({ description: "16GB RAM 512GB SSD. Battery not working, only works while plugged in." });
  assert.equal(a.nonWorkingDisclosure, false);
  assert.equal(a.verdict.code, "repair-risk");
  assert.equal(a.repairReserve, 1400);
  assert.equal(a.expectedProfit, 4100);
});

test("zero cost overrides work and separate budgets do not erase default transport", () => {
  const damaged = { description: "Needs battery. 16GB RAM 512GB SSD. Fully working on charger." };
  assert.equal(score(damaged).repairReserve, 1400);
  assert.equal(score({ ...damaged, repairCost: 0 }).repairReserve, 0);
  assert.equal(score({ repairCost: 1800 }).prepCosts, 500);
  assert.equal(score({ otherCost: 200 }).prepCosts, 700);
  assert.equal(score({ transportCost: 0, otherCost: 200 }).prepCosts, 200);
  assert.equal(score({ repairCost: null }).prepCosts, 500);
});

test("zero affordable purchase price never turns into a normal cash offer", () => {
  const a = score({ manualReferencePrice: 2000, repairCost: 5000 });
  assert.equal(a.recommendedMaxBuyPrice, 0);
  assert.equal(a.suggestedOffer, 0);
});

test("budget and product interests change qualification without altering financial score", () => {
  const normal = score();
  assert.equal(normal.criteria.qualifies, true);
  const expensive = score({}, { maxPrice: 5000 });
  const wrongCategory = score({}, { keywords: "camera" });
  for (const a of [expensive, wrongCategory]) {
    assert.equal(a.criteria.qualifies, false);
    assert.equal(a.score, normal.score);
    assert.equal(a.expectedProfit, normal.expectedProfit);
  }
  assert.equal(score({ title: "ThinkPad T480 i5-8250U" }).criteria.keywordMatch, true);
});

test("buyer priority personalizes match ordering without changing deal value", () => {
  const baseScore = score();
  for (const buyerPriority of ["lowest-price", "profit", "condition", "low-risk", "specs"]) {
    const personalized = score({}, { buyerPriority });
    assert.equal(personalized.buyerPriority, buyerPriority);
    assert.ok(personalized.priorityFit >= 0 && personalized.priorityFit <= 100);
    assert.notEqual(personalized.buyerPriorityLabel, "Balanced deal");
    assert.equal(personalized.score, baseScore.score);
    assert.equal(personalized.expectedProfit, baseScore.expectedProfit);
  }
  assert.equal(score({}, { buyerPriority: "unsupported" }).buyerPriority, "balanced");
});

test("unsupported AI claims and guessed demand cannot move scores", () => {
  const a = score({ localAiAudit: { confidence: 1, liquidityTier: "high", defects: [{ evidence: "made up defect", confidence: 1 }] } });
  assert.equal(a.aiAdjustment, 0);
  assert.equal(a.score, score().score);
});

test("AI evidence duplicates are counted once", () => {
  const source = { ...base, description: "Display turns green under load. 16GB RAM and 512GB SSD." };
  const defect = { evidence: "Display turns green under load", confidence: 0.9 };
  const one = S.scoreListing({ ...source, localAiAudit: { confidence: 0.9, defects: [defect] } });
  const repeated = S.scoreListing({ ...source, localAiAudit: { confidence: 0.9, defects: [defect, defect, defect] } });
  assert.equal(one.aiAdjustment, repeated.aiAdjustment);
  assert.equal(one.score, repeated.score);
});

test("rating range, one decimal and evidence language remain stable across price/cost boundaries", () => {
  for (const price of [null, 0, 1, 123, 2500, 5000, 8000, 14000, 30000]) for (const repairCost of [undefined, 0, 1400, 6000]) {
    const a = score({ price, repairCost });
    assert.ok(a.score >= 1 && a.score <= 10 && Number.isFinite(a.score));
    assert.equal(Number(a.score.toFixed(1)), a.score);
    assert.equal(a.condition.verified, false);
    assert.match(a.evidence.basis, /not an accuracy/);
    assert.ok(a.verdict.reason && a.verdict.nextStep);
  }
});
