const assert = require("node:assert/strict");
const test = require("node:test");
const Business = require("../src/business-metrics.js");

test("actual profit includes purchase, repair and transport and computes ROI/days", () => {
  const result = Business.actualOutcome({
    actualPurchasePrice: 10000, actualRepairCost: 1200, actualTransportCost: 300,
    actualResalePrice: 15000, daysToSell: 12
  });
  assert.equal(result.totalCost, 11500);
  assert.equal(result.profit, 3500);
  assert.ok(Math.abs(result.roi - 30.4347) < 0.001);
  assert.equal(result.daysToSell, 12);
});

test("missing actual costs remain unknown while confirmed zero costs are accepted", () => {
  assert.equal(Business.actualOutcome({ actualPurchasePrice: 9000, actualResalePrice: 12000 }), null);
  const outcome = Business.actualOutcome({ actualPurchasePrice: 9000, actualRepairCost: 0, actualTransportCost: 0, actualResalePrice: 12000 });
  assert.equal(outcome.totalCost, 9000);
  assert.equal(outcome.profit, 3000);
});

test("summary uses only complete sold records and exposes outcome sample sizes", () => {
  const listings = [
    { dealStatus: "sold", logModel: "ThinkPad T480", logCpu: "i5-8250U", logRamGb: 16, logStorageGb: 512, actualPurchasePrice: 8000, actualRepairCost: 500, actualTransportCost: 300, actualResalePrice: 12000, daysToSell: 8 },
    { dealStatus: "sold", logModel: "ThinkPad T480", logCpu: "i5-8250U", logRamGb: 16, logStorageGb: 512, actualPurchasePrice: 9000, actualRepairCost: 0, actualTransportCost: 300, actualResalePrice: 13000, daysToSell: 10 },
    { dealStatus: "sold", actualPurchasePrice: 1000, actualResalePrice: 3000 },
    { dealStatus: "purchased", actualPurchasePrice: 5000, actualRepairCost: 0, actualTransportCost: 0, actualResalePrice: 0 }
  ];
  const summary = Business.summarize(listings);
  assert.equal(summary.salesCount, 2);
  assert.equal(summary.incompleteSoldCount, 1);
  assert.equal(summary.totalProfit, 6900);
  assert.equal(summary.averageDaysToSell, 9);
  assert.equal(summary.byModel[0].label, "ThinkPad T480");
  assert.equal(summary.byModel[0].sampleSize, 2);
  assert.equal(summary.byCpu[0].sampleSize, 2);
});

test("purchase-price buckets are deterministic", () => {
  assert.equal(Business.priceBand(4999), "Under ₱5k");
  assert.equal(Business.priceBand(5000), "₱5k–₱9,999");
  assert.equal(Business.priceBand(10000), "₱10k–₱19,999");
  assert.equal(Business.priceBand(null), "Unknown purchase price");
});
