const assert = require("node:assert/strict");
const test = require("node:test");
const DealLens = require("../src/scoring.js");

test("parses Philippine peso prices and shorthand", () => {
  assert.equal(DealLens.parsePrice("₱25,500"), 25500);
  assert.equal(DealLens.parsePrice("PHP 18.5k"), 18500);
  assert.equal(DealLens.parsePrice("No price"), null);
});

test("migrates legacy score thresholds to the 1–10 scale", () => {
  assert.equal(DealLens.normalizeMinimumScore(55), 5.5);
  assert.equal(DealLens.normalizeMinimumScore(9.46), 9.5);
  assert.equal(DealLens.normalizeMinimumScore(0), 1);
});

test("extracts common electronics specifications", () => {
  const specs = DealLens.extractSpecs("Lenovo i5-1135G7 RTX 3050 16GB RAM 512GB SSD");
  assert.equal(specs.ramGb, 16);
  assert.equal(specs.storageGb, 512);
  assert.equal(specs.cpu, "I5-1135G7");
  assert.equal(specs.gpu, "RTX 3050");
});

test("flags placeholder prices and suspicious language", () => {
  const listing = { id: "a", title: "Gaming laptop", text: "₱123 PM for price, deposit first", price: 123 };
  const analysis = DealLens.scoreListing(listing, [], {});
  assert.equal(analysis.placeholder.value, true);
  assert.ok(analysis.risk.score >= 20);
  assert.ok(analysis.score <= 4.9);
});

test("builds comparable trends and rewards an underpriced listing", () => {
  const listings = [
    { id: "target", title: "Lenovo Legion 5 RTX 3060", text: "16GB RAM 512GB SSD. Fully working and tested at meetup.", price: 30000 },
    { id: "b", title: "Lenovo Legion 5 RTX 3060", text: "16GB RAM 512GB SSD good condition", price: 42000 },
    { id: "c", title: "Lenovo Legion 5 RTX 3060", text: "16GB RAM 512GB SSD", price: 45000 },
    { id: "d", title: "Lenovo Legion 5 RTX 3060", text: "16GB RAM 512GB SSD", price: 44000 }
  ];
  const analysis = DealLens.scoreListing(listings[0], listings, { defaultCosts: 1000 });
  assert.equal(analysis.trend.count, 3);
  assert.equal(analysis.trend.median, 44000);
  assert.deepEqual(analysis.trend.comparableIds.sort(), ["b", "c", "d"]);
  assert.equal("comparables" in analysis.trend, false);
  assert.equal(analysis.expectedProfit, 13000);
  assert.ok(analysis.score >= 7);
});

test("does not compare unrelated electronics", () => {
  const laptop = { id: "a", title: "Acer Nitro 5 laptop RTX 3050", price: 30000 };
  const phone = { id: "b", title: "Samsung Galaxy A55 phone", price: 18000 };
  assert.equal(DealLens.findComparables(laptop, [laptop, phone]).length, 0);
});

test("uses per-listing costs and reports interests as a separate match score", () => {
  const target = { id: "a", title: "Gaming laptop", text: "working", price: 20000, manualReferencePrice: 30000, repairCost: 1000, transportCost: 500 };
  const analysis = DealLens.scoreListing(target, [target], { defaultCosts: 9000, keywords: "laptop, camera" });
  assert.equal(analysis.costs, 1500);
  assert.equal(analysis.expectedProfit, 8500);
  assert.ok(analysis.matchScore > 5);
});

test("personalization changes match score without changing financial Deal Score", () => {
  const laptop = { id: "a", title: "Lenovo gaming laptop RTX 3060", text: "16GB RAM", price: 30000 };
  const signals = DealLens.preferenceSignals(laptop);
  const positive = { weights: Object.fromEntries(signals.map(signal => [signal, 1])), feedbackCount: 8 };
  const negative = { weights: Object.fromEntries(signals.map(signal => [signal, -1])), feedbackCount: 8 };
  const boosted = DealLens.scoreListing(laptop, [laptop], {}, positive);
  const reduced = DealLens.scoreListing(laptop, [laptop], {}, negative);
  assert.ok(boosted.personalization.adjustment > 0);
  assert.ok(reduced.personalization.adjustment < 0);
  assert.equal(boosted.score, reduced.score);
  assert.ok(boosted.matchScore > reduced.matchScore);
});

test("marks scores without market evidence as provisional instead of pretending they are valued", () => {
  const detailed = { id: "a", title: "Acer gaming laptop RTX 3050", text: "16GB RAM 512GB SSD tested and working with original charger", price: 28000, location: "Manila" };
  const sparse = { id: "b", title: "Laptop", text: "rush", price: 28000 };
  const detailedAnalysis = DealLens.scoreListing(detailed, [detailed], { maxPrice: 30000, keywords: "laptop" });
  const sparseAnalysis = DealLens.scoreListing(sparse, [sparse], { maxPrice: 30000, keywords: "camera" });
  assert.equal(detailedAnalysis.scoreStatus, "provisional");
  assert.equal(detailedAnalysis.components.value, null);
  assert.ok(detailedAnalysis.score <= 8.4);
  assert.notEqual(detailedAnalysis.score, sparseAnalysis.score);
});

test("provisional scores preserve differences instead of piling up at 6.9", () => {
  const listings = [
    { id: "a", title: "iPhone 14 128GB", text: "tested and working complete", price: 20000, descriptionComplete: true, location: "Manila" },
    { id: "b", title: "Laptop", text: "working", price: 15000 },
    { id: "c", title: "Laptop", text: "may issue needs battery", price: 9000 },
    { id: "d", title: "Laptop", text: "not working for parts", price: 4000 },
    { id: "e", title: "ThinkPad i5-8250U 16GB RAM", text: "fully working original charger 512GB SSD", price: 16000, descriptionComplete: true, location: "Quezon City" }
  ];
  const scores = listings.map(item => DealLens.scoreListing(item, [], {}).score);
  assert.ok(new Set(scores).size >= 4, `Expected varied scores, received ${scores.join(", ")}`);
  assert.ok(scores.some(score => score !== 6.9));
  assert.ok(scores[3] < scores[2], `Parts-only score ${scores[3]} should be below repairable battery score ${scores[2]}`);
});

test("a manual reference value unlocks a valued score", () => {
  const listing = { id: "a", title: "iPhone 14 128GB", text: "complete and working", price: 20000, manualReferencePrice: 30000 };
  const analysis = DealLens.scoreListing(listing, [listing], { defaultCosts: 500 });
  assert.equal(analysis.scoreStatus, "valued");
  assert.ok(Number.isFinite(analysis.components.value));
  assert.equal(analysis.referenceSource, "manual");
  assert.ok(analysis.confidence >= 60);
});

test("condition parsing distinguishes negated positive and negative phrases", () => {
  const healthy = DealLens.analyzeCondition({ title: "Laptop", text: "No issue, tested and working" });
  const broken = DealLens.analyzeCondition({ title: "Laptop", text: "Issue with screen, not working" });
  assert.ok(healthy.score > broken.score);
  assert.equal(healthy.contradictory, false);
  assert.equal(broken.contradictory, false);
});

test("one comparable cannot unlock fair-price or profit claims", () => {
  const target = { id: "a", title: "Gaming laptop RTX 3050", text: "16GB RAM", price: 20000 };
  const comp = { id: "b", title: "Gaming laptop RTX 3050", text: "16GB RAM", price: 50000 };
  const analysis = DealLens.scoreListing(target, [target, comp], {});
  assert.equal(analysis.scoreStatus, "provisional");
  assert.equal(analysis.trend.sufficient, false);
  assert.equal(analysis.fairPrice, null);
  assert.equal(analysis.expectedProfit, null);
});

test("price outliers are excluded before comparable sufficiency is decided", () => {
  const target = { id: "a", title: "Lenovo Legion laptop RTX 3060", text: "16GB RAM", price: 30000 };
  const listings = [target, 42000, 43000, 44000, 120000].map((value, index) => typeof value === "number"
    ? { id: String(index), title: "Lenovo Legion laptop RTX 3060", text: "16GB RAM", price: value }
    : value);
  const analysis = DealLens.scoreListing(target, listings, {});
  assert.equal(analysis.trend.rejectedCount, 1);
  assert.equal(analysis.trend.sufficient, true);
  assert.ok(analysis.trend.median < 50000);
});

test("recommends a fair price and conservative maximum flip purchase", () => {
  const listing = { id: "a", title: "iPhone 14 128GB", text: "complete and working", price: 20000, manualReferencePrice: 30000 };
  const analysis = DealLens.scoreListing(listing, [listing], { defaultCosts: 1000 });
  assert.equal(analysis.fairPrice, 30000);
  assert.equal(analysis.recommendedMaxBuyPrice, 20600);
  assert.equal(analysis.suggestedOffer, 18000);
});

test("on-device audit only applies a bounded adjustment for a quoted defect", () => {
  const base = { id: "a", title: "Gaming laptop RTX 3050", text: "Display turns green under load during games", price: 20000, manualReferencePrice: 30000 };
  const audited = {
    ...base,
    localAiAudit: {
      confidence: 0.9,
      liquidityTier: "low",
      contradictions: ["Condition claim conflicts with issue wording"],
      defects: [{ label: "display issue", evidence: "Display turns green under load", confidence: 0.9 }]
    }
  };
  const baseAnalysis = DealLens.scoreListing(base, [base], {});
  const auditedAnalysis = DealLens.scoreListing(audited, [audited], {});
  assert.equal(auditedAnalysis.scoreEngine, "hybrid-ai");
  assert.ok(auditedAnalysis.aiAdjustment >= -1.2 && auditedAnalysis.aiAdjustment < 0);
  assert.ok(auditedAnalysis.score < baseAnalysis.score);
  assert.equal(Number(auditedAnalysis.score.toFixed(1)), auditedAnalysis.score);
});

test("low-confidence AI audit cannot change the Deal Score", () => {
  const base = { id: "a", title: "Gaming laptop RTX 3050", text: "tested and working", price: 20000, manualReferencePrice: 30000 };
  const audited = { ...base, localAiAudit: { confidence: 0.3, liquidityTier: "low", contradictions: ["possible issue"], defects: [{ confidence: 0.8 }] } };
  const baseAnalysis = DealLens.scoreListing(base, [base], {});
  const auditedAnalysis = DealLens.scoreListing(audited, [audited], {});
  assert.equal(auditedAnalysis.aiAdjustment, 0);
  assert.equal(auditedAnalysis.score, baseAnalysis.score);
});

test("price bait uses the higher description price for financial calculations", () => {
  const listing = { id: "a", title: "Laptop ₱7,000", text: "Actual price PHP 9,000 fixed", price: 7000, manualReferencePrice: 15000 };
  const analysis = DealLens.scoreListing(listing, [listing], {});
  assert.equal(analysis.priceBait.detected, true);
  assert.equal(analysis.priceBait.effectivePrice, 9000);
  assert.equal(analysis.totalInvestment, 9000);
  assert.equal(analysis.expectedProfit, 6000);
  assert.ok(analysis.risk.score >= 28);
});

test("price bait prioritizes the captured full description over card preview text", () => {
  const listing = { id: "a", title: "Laptop", text: "Preview ₱7,000", description: "Actual cash price PHP 11,000 fixed", price: 7000 };
  const result = DealLens.priceBaitFor(listing);
  assert.equal(result.descriptionPrice, 11000);
});

test("fatal ownership and hardware flags cap the deal score", () => {
  const listing = { id: "a", title: "iPhone 13", text: "Activation lock need bypass", price: 5000, manualReferencePrice: 25000 };
  const analysis = DealLens.scoreListing(listing, [listing], {});
  assert.equal(analysis.scoreStatus, "hard-pass");
  assert.ok(analysis.score <= 1.5);
  assert.ok(analysis.fatalFlags.length);
});

test("Taglish repair downplaying is penalized and repair signals create ranges", () => {
  const listing = { id: "a", title: "Laptop", text: "Needs battery, papaayos lang kayo na magpaayos", price: 5000, manualReferencePrice: 15000 };
  const analysis = DealLens.scoreListing(listing, [listing], {});
  assert.equal(analysis.evasionDetected, true);
  assert.equal(analysis.repairSignals[0].category, "battery");
  assert.equal(analysis.repairReserve, 1400);
});

test("freshness is separate and does not change financial deal score", () => {
  const base = { id: "a", title: "Laptop", price: 10000, manualReferencePrice: 16000 };
  const fresh = DealLens.scoreListing({ ...base, text: "Listed 2 hours ago" }, [], {});
  const old = DealLens.scoreListing({ ...base, text: "Listed 35 days ago" }, [], {});
  assert.equal(fresh.freshness.score, 10);
  assert.equal(old.freshness.score, 1);
  assert.equal(fresh.score, old.score);
});

test("legacy Intel CPUs warn without mislabelling core count", () => {
  const listing = { id: "a", title: "Laptop i7-4710HQ", text: "working", price: 5000 };
  const analysis = DealLens.scoreListing(listing, [], {});
  assert.ok(analysis.categoryAudit.notes.some(note => note.includes("4th-generation")));
  assert.ok(analysis.categoryAudit.notes.every(note => !note.includes("dual-core")));
});

test("old iPhones with unusually high battery health receive a verification note", () => {
  const listing = { id: "a", title: "iPhone 11 128GB", text: "98% battery health", price: 10000 };
  const analysis = DealLens.scoreListing(listing, [], {});
  assert.ok(analysis.categoryAudit.notes.some(note => note.includes("Unusually high")));
  assert.equal(analysis.specs.storageGb, 128);
  assert.equal(analysis.specs.ramGb, undefined);
});

test("only confirmed visual findings add repair reserve", () => {
  const defect = { id: "v1", label: "Possible line", evidence: "line", suggestedCost: 3000, confirmed: false };
  const base = { id: "a", title: "Laptop", text: "working", price: 10000, manualReferencePrice: 20000, visualAudit: { possibleDefects: [defect] } };
  assert.equal(DealLens.scoreListing(base, [], {}).repairReserve, 0);
  assert.equal(DealLens.scoreListing({ ...base, visualAudit: { possibleDefects: [{ ...defect, confirmed: true }] } }, [], {}).repairReserve, 3000);
});

test("classifies actual, installment, downpayment, swap, and bundle prices", () => {
  const listing = { price: 123, description: "Actual cash price ₱18,000. Installment 2k monthly. DP ₱5,000. Swap value 20k. Bundle ₱25,000." };
  const mentions = DealLens.extractPriceMentions(listing);
  assert.ok(mentions.some(item => item.value === 18000 && item.type === "actual"));
  assert.ok(mentions.some(item => item.value === 2000 && item.type === "installment"));
  assert.ok(mentions.some(item => item.value === 5000 && item.type === "downpayment"));
  assert.ok(mentions.some(item => item.value === 20000 && item.type === "swap"));
  assert.ok(mentions.some(item => item.value === 25000 && item.type === "bundle"));
  assert.equal(DealLens.priceBaitFor(listing).effectivePrice, 18000);
});

test("explicit description cash price can override a higher displayed price", () => {
  const result = DealLens.priceBaitFor({ price: 12000, description: "Actual cash price: ₱10,500 fixed" });
  assert.equal(result.detected, false);
  assert.equal(result.effectivePrice, 10500);
});

test("comparable filtering excludes financing, wanted, accessories, broken units, bundles, and duplicates", () => {
  const target = { id: "a", title: "Lenovo laptop i5-8250U", text: "8GB RAM", price: 10000, location: "Manila" };
  const rows = [
    target,
    { id: "good", title: "Lenovo laptop i5-8250U", text: "8GB RAM working", price: 15000, location: "QC" },
    { id: "duplicate", title: "Lenovo laptop i5-8250U", text: "8GB RAM working", price: 15000, location: "QC" },
    { id: "monthly", title: "Lenovo laptop i5-8250U", text: "2k monthly installment", price: 2000 },
    { id: "wanted", title: "Looking for Lenovo laptop i5-8250U", text: "WTB", price: 10000 },
    { id: "part", title: "Lenovo charger only", text: "accessory", price: 1500 },
    { id: "broken", title: "Lenovo laptop i5-8250U", text: "no power for parts", price: 3000 },
    { id: "bundle", title: "Lenovo laptop i5-8250U bundle", text: "take all", price: 18000 }
  ];
  const comps = DealLens.findComparables(target, rows, 0.2);
  assert.deepEqual(comps.map(item => item.id), ["good"]);
});

test("liquidity is reported independently from freshness and match", () => {
  const listing = { id: "a", title: "iPhone 14 128GB", text: "working", price: 20000 };
  const analysis = DealLens.scoreListing(listing, [], {});
  assert.ok(analysis.liquidity.score >= 70);
  assert.equal(typeof analysis.freshness.score, "number");
  assert.equal(typeof analysis.matchScore, "number");
});

test("warning evidence preserves exact seller wording", () => {
  const snippets = DealLens.evidenceSnippetsFor({ description: "Smooth unit. Actual price is ₱9,000 fixed. May lines sa screen sometimes." });
  assert.deepEqual(snippets, ["Actual price is ₱9,000 fixed.", "May lines sa screen sometimes."]);
});

test("generic HP RAM and disk listings never manufacture a resale value", () => {
  const target = { id: "target", title: "HP LAPTOP |12gb RAM|1TB storage", price: 4999, text: "working" };
  const unrelated = [12000, 18000, 25000].map((price, index) => ({
    id: `other-${index}`, title: "HP laptop 12GB RAM 1TB storage", price, text: "Good condition"
  }));
  const score = DealLens.scoreListing(target, [target, ...unrelated]);
  assert.equal(score.specs.storageGb, 1024);
  assert.equal(score.trend.count, 0);
  assert.equal(score.scoreStatus, "provisional");
  assert.equal(score.fairPrice, null);
  assert.equal(score.expectedProfit, null);
  assert.equal(score.roi, null);
});

test("exact phone variants and capacities are required for comparables", () => {
  const target = { id: "target", title: "iPhone 12 128GB", price: 10000 };
  const rows = [
    { id: "good", title: "iPhone 12 128GB", price: 15000 },
    { id: "small", title: "iPhone 12 64GB", price: 12000 },
    { id: "pro", title: "iPhone 12 Pro 128GB", price: 20000 },
    { id: "unknown", title: "iPhone 12", price: 14000 }
  ];
  assert.deepEqual(DealLens.findComparables(target, rows).map(row => row.id), ["good"]);
});

test("CPU/GPU/model conflicts cannot qualify as comparable laptops", () => {
  const target = { id: "target", title: "ThinkPad T480 laptop i5-8250U 8GB RAM 256GB SSD", price: 10000 };
  const rows = [
    { ...target, id: "good", price: 15000 },
    { ...target, id: "other-cpu", title: "ThinkPad T480 laptop i5-7300U 8GB RAM 256GB SSD", price: 14000 },
    { ...target, id: "other-model", title: "ThinkPad L480 laptop i5-8250U 8GB RAM 256GB SSD", price: 13000 },
    { ...target, id: "missing-cpu", title: "ThinkPad T480 laptop 8GB RAM 256GB SSD", price: 12000 }
  ];
  assert.deepEqual(DealLens.findComparables(target, rows).map(row => row.id), ["good"]);
});

test("damaged and price-bait comparables cannot inflate the normal-condition baseline", () => {
  const target = { id: "target", title: "ThinkPad T480 laptop i5-8250U", price: 10000 };
  const rows = [
    { ...target, id: "good", text: "No cracks. Fully working", price: 15000 },
    { ...target, id: "lines", description: "May lines sa screen", price: 7000 },
    { ...target, id: "battery", description: "Needs battery", price: 8000 },
    { ...target, id: "bait", description: "Actual cash price ₱25k", price: 9000 }
  ];
  assert.deepEqual(DealLens.findComparables(target, rows).map(row => row.id), ["good"]);
});

test("all scoring paths use full descriptions instead of a stale preview", () => {
  const listing = {
    id: "full", title: "ThinkPad laptop", text: "Fully working i5-8250U 8GB RAM 256GB SSD",
    description: "i5-7300U 16GB RAM 1TB SSD. GPU Code 43. May lines sa screen. Actual cash price ₱9k.",
    specs: { cpu: "I5-8250U", ramGb: 8, storageGb: 256 }, price: 7000, manualReferencePrice: 15000
  };
  const analysis = DealLens.scoreListing(listing);
  assert.equal(analysis.specs.cpu, "I5-7300U");
  assert.equal(analysis.specs.ramGb, 16);
  assert.equal(analysis.specs.storageGb, 1024);
  assert.equal(analysis.priceBait.effectivePrice, 9000);
  assert.equal(analysis.repairReserve, 3000);
  assert.equal(analysis.scoreStatus, "hard-pass");
  assert.ok(analysis.condition.score < 55);
  assert.equal(analysis.components.safety, 100 - analysis.risk.score);
});

test("negated defects and reset screens are not ownership-lock or hardware failures", () => {
  const listing = {
    title: "iPhone 12 128GB", price: 10000,
    description: "No activation lock. iCloud password available. Hello screen after factory reset. No cracks. No power issues."
  };
  assert.deepEqual(DealLens.fatalFlagsFor(listing), []);
  assert.equal(DealLens.analyzeCondition(listing).contradictory, false);
  assert.equal(DealLens.comparableExclusionFor(listing), "");
  assert.equal(DealLens.scoreListing(listing).nonWorkingDisclosure, false);
  assert.equal(DealLens.fatalFlagsFor({ title: "Laptop", text: "No Code 43. But no power and board issue." }).length, 1);
});

test("negated positive condition claims do not boost the condition score", () => {
  assert.equal(DealLens.analyzeCondition({ title: "Laptop", text: "Not fully working" }).score, 55);
  assert.equal(DealLens.analyzeCondition({ title: "Laptop", text: "Hindi maayos" }).score, 55);
  assert.ok(DealLens.analyzeCondition({ title: "Laptop", text: "Fully working" }).score > 55);
});

test("storage accepts terabytes without confusing large RAM capacities", () => {
  assert.equal(DealLens.extractSpecs("12GB RAM 1TB storage").storageGb, 1024);
  assert.equal(DealLens.extractSpecs("128GB RAM 2TB SSD").storageGb, 2048);
  assert.equal(DealLens.extractSpecs("RAM: 128GB").storageGb, undefined);
  assert.equal(DealLens.extractSpecs("iPhone 12 128GB").ramGb, undefined);
});

test("currency shorthand and labelled bare prices retain exact amounts", () => {
  assert.equal(DealLens.parsePrice("₱9.5k"), 9500);
  for (const description of ["Actual price ₱9k fixed", "Actual cash price PHP 9,000", "9,000 actual price", "P 9000 fixed"]) {
    assert.equal(DealLens.priceBaitFor({ price: 7000, description }).effectivePrice, 9000, description);
  }
});

test("original retail and repair costs are not treated as the current asking price", () => {
  const listing = { price: 9000, description: "Original price ₱40k. Repair cost ₱12,000. Now ₱9k cash. i5-8250U 512GB SSD." };
  const result = DealLens.priceBaitFor(listing);
  assert.equal(result.detected, false);
  assert.equal(result.effectivePrice, 9000);
  assert.ok(result.mentions.some(row => row.value === 40000 && row.type === "reference"));
  assert.ok(result.mentions.every(row => row.value !== 8250 && row.value !== 512));
});

test("explicit cash prices resolve placeholder cards without using installment payments", () => {
  const listing = { id: "price", title: "iPhone 12 128GB", price: 123, description: "Cash ₱18k or installment ₱2k monthly", manualReferencePrice: 20000 };
  const analysis = DealLens.scoreListing(listing);
  assert.equal(analysis.priceBait.effectivePrice, 18000);
  assert.equal(analysis.placeholder.value, false);
  assert.equal(analysis.placeholder.resolvedByDescription, true);
  assert.equal(analysis.expectedProfit, 2000);
});

test("repair reserves are category-specific and do not charge twice for the same panel", () => {
  const laptop = { title: "Laptop", text: "screen lines", visualAudit: { possibleDefects: [{ id: "panel", confirmed: true, repairCategory: "display", suggestedCost: 3000 }] } };
  assert.equal(DealLens.scoreListing(laptop).repairReserve, 3000);
  assert.equal(DealLens.scoreListing({ title: "iPhone 12", text: "cracked screen" }).repairReserve, 2500);
  assert.equal(DealLens.scoreListing({ title: "iPhone 12", text: "no charger" }).repairReserve, 0);
  assert.equal(DealLens.scoreListing({ title: "Digicam camera", text: "camera missing charger" }).repairReserve, 600);
  assert.equal(DealLens.scoreListing({ title: "Laptop", text: "plug and play" }).repairReserve, 0);
});

test("rush today is not evidence of the actual listing age", () => {
  assert.equal(DealLens.freshnessFor({ text: "Rush today only!" }).hours, null);
  assert.equal(DealLens.freshnessFor({ text: "Listed today" }).score, 10);
});
