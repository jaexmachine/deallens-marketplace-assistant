const assert = require("node:assert/strict");
const test = require("node:test");
const Storage = require("../src/storage.js");

test("sanitization drops recursively derived analysis and embedded images", () => {
  const listing = Storage.sanitizeListing({
    id: "1",
    title: "Laptop",
    image: "data:image/png;base64," + "x".repeat(10000),
    analysis: { trend: { comparables: [{ analysis: { huge: "x".repeat(10000) } }] } }
  });
  assert.equal(listing.image, "");
  assert.equal("analysis" in listing, false);
  assert.ok(JSON.stringify(listing).length < 1000);
});

test("history is bounded and prioritizes protected listings", () => {
  const listings = Array.from({ length: 8 }, (_, index) => ({ id: String(index), title: `Item ${index}`, capturedAt: `2026-01-0${index + 1}` }));
  const kept = Storage.pruneListings(listings, ["0"], 3);
  assert.equal(kept.length, 3);
  assert.ok(kept.some(item => item.id === "0"));
});

test("history pruning prioritizes saved deal edits over ordinary scan history", () => {
  const kept = Storage.pruneListings([{ id: "edited", capturedAt: "2020", repairCost: 0 }, { id: "sold", capturedAt: "2020", dealStatus: "sold" }, { id: "recent", capturedAt: "2026" }], [], 2);
  assert.deepEqual(new Set(kept.map(item => item.id)), new Set(["edited", "sold"]));
});

test("malformed audit arrays cannot interrupt storage sanitization", () => {
  const listing = Storage.sanitizeListing({ id: "bad-audit", localAiAudit: { detectedSpecs: "not an array", defects: { label: "bad" } }, visualAudit: { hardwareFlags: {}, possibleDefects: "bad" } });
  assert.deepEqual(listing.localAiAudit.detectedSpecs, []);
  assert.deepEqual(listing.localAiAudit.defects, []);
  assert.deepEqual(listing.visualAudit.hardwareFlags, []);
  assert.deepEqual(listing.visualAudit.possibleDefects, []);
});

test("new current-page cards cannot evict an older edited deal", () => {
  const rows = [{ id: "edited", capturedAt: "2020", repairCost: 1200 }, { id: "new1", capturedAt: "2026" }, { id: "new2", capturedAt: "2026" }];
  assert.ok(Storage.pruneListings(rows, ["new1", "new2"], 2).some(item => item.id === "edited"));
});

test("quota recovery atomically retries with less scan history, never removing stored data", async () => {
  let attempts = 0;
  let removed = false;
  const payloads = [];
  const area = {
    async set(payload) {
      payloads.push(payload);
      attempts += 1;
      if (attempts === 1) throw new Error("Resource::kQuotaBytes quota exceeded");
    },
    async remove(keys) {
      removed = keys.includes("dealLensListings");
    }
  };
  const rows = Array.from({ length: 8 }, (_, index) => ({ id: String(index), title: "Laptop", capturedAt: `2026-01-0${index + 1}` }));
  const result = await Storage.persist(area, rows);
  assert.equal(result.recovered, true);
  assert.equal(removed, false);
  assert.equal(attempts, 2);
  assert.equal(result.listings.length, 6);
  assert.equal(result.droppedCount, 2);
  assert.equal(Object.keys(payloads[1].dealLensListings).length, 6);
});

test("failed quota retries leave the previous snapshot intact", async () => {
  const previous = { dealLensListings: { saved: { id: "saved", repairCost: 1200 } } };
  let stored = previous;
  let attempts = 0;
  const area = {
    async set() { attempts += 1; throw new Error("quota exceeded"); },
    async remove() { stored = {}; }
  };
  const rows = Array.from({ length: 8 }, (_, index) => ({ id: String(index), title: "Laptop" }));
  await assert.rejects(Storage.persist(area, rows), /quota/);
  assert.equal(stored, previous);
  assert.equal(attempts, 4);
});

test("quota trimming preserves manual costs and pipeline records", async () => {
  let attempts = 0;
  const rows = [{ id: "old", capturedAt: "2020", repairCost: 0 }, { id: "sold", capturedAt: "2020", dealStatus: "sold" }, ...Array.from({ length: 8 }, (_, index) => ({ id: String(index), capturedAt: "2026" }))];
  const result = await Storage.persist({ async set() { if (++attempts === 1) throw new Error("quota"); } }, rows);
  assert.ok(result.listings.some(item => item.id === "old"));
  assert.ok(result.listings.some(item => item.id === "sold"));
});

test("non-quota storage errors are not retried", async () => {
  let attempts = 0;
  await assert.rejects(Storage.persist({ async set() { attempts += 1; throw new Error("context invalidated"); } }, [{ id: "1" }]), /context invalidated/);
  assert.equal(attempts, 1);
});

test("quota cleanup protects watched rows supplied separately from mutation payload", async () => {
  let attempts = 0;
  const rows = [{ id: "watched", capturedAt: "2000" }, ...Array.from({ length: 8 }, (_, i) => ({ id: String(i), capturedAt: "2026" }))];
  const result = await Storage.persist({ async set() { if (++attempts === 1) throw new Error("quota"); } }, rows, {}, { protectedIds: ["watched"] });
  assert.ok(result.listings.some(item => item.id === "watched"));
});

test("current-page results accumulate on one search and reset after navigation", () => {
  const previous = { tabId: 4, pageKey: "/marketplace/search?query=laptop", ids: ["1", "2"] };
  const samePage = Storage.mergeCurrentScan(previous, { tabId: 4, pageKey: "/marketplace/search?query=laptop", ids: ["2", "3"] });
  assert.deepEqual(samePage.value.ids, ["1", "2", "3"]);
  assert.equal(samePage.changed, true);
  const nextPage = Storage.mergeCurrentScan(samePage.value, { tabId: 4, pageKey: "/marketplace/search?query=phone", ids: ["9"] });
  assert.deepEqual(nextPage.value.ids, ["9"]);
});

test("current-page results remain isolated between browser tabs", () => {
  let scans = Storage.mergeTabScan({}, { tabId: 4, pageKey: "/marketplace/search?query=laptop", ids: ["1"] }).value;
  scans = Storage.mergeTabScan(scans, { tabId: 7, pageKey: "/marketplace/search?query=phone", ids: ["9"] }).value;
  scans = Storage.mergeTabScan(scans, { tabId: 4, pageKey: "/marketplace/search?query=laptop", ids: ["2"] }).value;
  assert.deepEqual(Storage.scanForTab(scans, 4).ids, ["1", "2"]);
  assert.deepEqual(Storage.scanForTab(scans, 7).ids, ["9"]);
});

test("legacy current scan is used only for its original tab", () => {
  const legacy = { tabId: 4, pageKey: "/marketplace", ids: ["1"] };
  assert.equal(Storage.scanForTab({}, 4, legacy), legacy);
  assert.equal(Storage.scanForTab({}, 7, legacy), null);
});

test("storage migration creates versioned per-tab collections", () => {
  const legacy = { tabId: 4, pageKey: "/marketplace", ids: ["1"] };
  const migrated = Storage.migrateStoredData({ dealLensCurrentScan: legacy });
  assert.equal(migrated.dealLensSchemaVersion, Storage.SCHEMA_VERSION);
  assert.equal(migrated.dealLensCurrentScans["4"], legacy);
  assert.deepEqual(migrated.dealLensFeedback, {});
});

test("per-tab scan statuses do not overwrite another tab", () => {
  let statuses = Storage.mergeTabStatus({}, { tabId: 4, pageKey: "/marketplace/a", found: 10, newCount: 2, scannedAt: "2026-01-01" });
  statuses = Storage.mergeTabStatus(statuses, { tabId: 7, pageKey: "/marketplace/b", found: 5, newCount: 1, scannedAt: "2026-01-02" });
  assert.equal(Storage.statusForTab(statuses, 4).found, 10);
  assert.equal(Storage.statusForTab(statuses, 7).found, 5);
});

test("preference feedback is idempotent and reversible", () => {
  const signals = ["category:laptop", "gpu:rtx 3050"];
  const added = Storage.applyPreferenceFeedback({}, { weights: {}, feedbackCount: 0 }, "a", signals, 1);
  const repeated = Storage.applyPreferenceFeedback(added.feedback, added.preferenceModel, "a", signals, 1);
  assert.deepEqual(repeated.preferenceModel, added.preferenceModel);
  const removed = Storage.applyPreferenceFeedback(repeated.feedback, repeated.preferenceModel, "a", signals, 0);
  assert.deepEqual(removed.preferenceModel, { weights: {}, feedbackCount: 0 });
});

test("visual audit storage keeps findings but never image bytes or keys", () => {
  const listing = Storage.sanitizeListing({ id: "v", title: "Laptop", apiKey: "secret", imageBytes: "huge", visualAudit: { summary: "Possible damage", possibleDefects: [{ id: "1", label: "Hinge", evidence: "gap", suggestedCost: 2200, confirmed: true }] } });
  assert.equal(listing.visualAudit.possibleDefects[0].confirmed, true);
  assert.equal(listing.visualAudit.possibleDefects[0].suggestedCost, 2200);
  assert.equal("apiKey" in listing, false);
  assert.equal("imageBytes" in listing, false);
});

test("full descriptions survive sanitization with their source marker", () => {
  const description = "Issue details ".repeat(200);
  const listing = Storage.sanitizeListing({ id: "d", text: description, description, descriptionSource: "full-detail", descriptionComplete: true });
  assert.equal(listing.descriptionComplete, true);
  assert.equal(listing.descriptionSource, "full-detail");
  assert.ok(listing.description.length > 1800);
});

test("deal pipeline status and preference reason are sanitized", () => {
  const listing = Storage.sanitizeListing({ id: "p", dealStatus: "meetup", preferenceReason: "too-expensive" });
  assert.equal(listing.dealStatus, "meetup");
  assert.equal(listing.preferenceReason, "too-expensive");
  assert.equal(Storage.sanitizeListing({ id: "x", dealStatus: "invalid" }).dealStatus, "new");
});

test("deal-log fields survive sanitization while contact details and non-listing URLs are removed", () => {
  const listing = Storage.sanitizeListing({
    id: "log", url: "https://www.facebook.com/marketplace/item/123/?ref=share",
    logModel: "ThinkPad T480", logCpu: "i5-8250U", logRamGb: 16, logStorageGb: 512,
    conditionNote: "Battery weak; call 09171234567 or email seller@example.com",
    dealStatus: "inspected", actualPurchasePrice: 8000, actualRepairCost: 0, actualTransportCost: 250, daysToSell: 14
  });
  assert.equal(listing.url, "https://www.facebook.com/marketplace/item/123/");
  assert.equal(listing.logModel, "ThinkPad T480");
  assert.equal(listing.logRamGb, 16);
  assert.equal(listing.dealStatus, "inspected");
  assert.equal(listing.actualRepairCost, 0);
  assert.equal(listing.daysToSell, 14);
  assert.doesNotMatch(listing.conditionNote, /09171234567|seller@example/);
  assert.equal(Storage.sanitizeListing({ id: "external", url: "https://example.com/marketplace/item/123/" }).url, "");
});

test("unknown numeric values stay unknown instead of becoming free prices or zero costs", () => {
  for (const value of [null, undefined, "", "  ", false]) {
    const listing = Storage.sanitizeListing({ id: "unknown", price: value, repairCost: value, specs: { ramGb: value, storageGb: value } });
    assert.equal(listing.price, null);
    assert.equal("repairCost" in listing, false);
    assert.deepEqual(listing.specs, {});
  }
  assert.equal(Storage.sanitizeListing({ id: "free", price: 0, repairCost: 0 }).price, 0);
  assert.equal(Storage.sanitizeListing({ id: "free", price: 0, repairCost: 0 }).repairCost, 0);
});

test("rescans preserve user financial edits, pipeline status and visual confirmations", () => {
  const existing = { id: "1", title: "Laptop", price: 5000, manualReferencePrice: 9000, repairCost: 0, transportCost: 120, otherCost: 300, actualPurchasePrice: 4000, actualResalePrice: 8000, actualRepairCost: 600, actualTransportCost: 200, daysToSell: 11, logModel: "ThinkPad T480", logCpu: "i5-8250U", logRamGb: 16, logStorageGb: 512, conditionNote: "Screen good", dealStatus: "sold", preferenceReason: "too-expensive", visualAudit: { possibleDefects: [{ id: "a", confirmed: true }] } };
  const result = Storage.mergeScannedListing(existing, { id: "1", title: "Laptop", price: 5500, dealStatus: "new", repairCost: 99000, visualAudit: { possibleDefects: [] } });
  for (const key of ["manualReferencePrice", "repairCost", "transportCost", "otherCost", "actualPurchasePrice", "actualResalePrice", "actualRepairCost", "actualTransportCost", "daysToSell", "logModel", "logCpu", "logRamGb", "logStorageGb", "conditionNote", "dealStatus", "preferenceReason"]) assert.equal(result[key], existing[key]);
  assert.equal(result.visualAudit.possibleDefects[0].confirmed, true);
  assert.equal(result.price, 5500);
});

test("card previews cannot overwrite enriched descriptions or their specs", () => {
  const existing = { id: "1", title: "ThinkPad", text: "ThinkPad, battery dead, i5-8250U", description: "Battery dead", descriptionSource: "full-detail", descriptionComplete: true, price: 5000, specs: { cpu: "i5-8250U" }, localAiAudit: { summary: "Needs battery" } };
  const result = Storage.mergeScannedListing(existing, { id: "1", title: "ThinkPad", text: "ThinkPad", description: "", descriptionSource: "card-preview", descriptionComplete: false, price: 5000, specs: {} });
  assert.equal(result.text, existing.text);
  assert.equal(result.description, existing.description);
  assert.equal(result.descriptionComplete, true);
  assert.deepEqual(result.specs, existing.specs);
  assert.equal(result.localAiAudit.summary, "Needs battery");
});

test("updated effective text or price invalidates old AI findings", () => {
  const existing = { id: "1", title: "Laptop", text: "Laptop i5", price: 5000, specs: { cpu: "i5" }, localAiAudit: { summary: "Old evidence" } };
  const priceChanged = Storage.mergeScannedListing(existing, { id: "1", price: 6000 });
  assert.equal("localAiAudit" in priceChanged, false);
  const textChanged = Storage.mergeScannedListing(existing, { id: "1", text: "Phone now", specs: { model: "phone" } });
  assert.equal("localAiAudit" in textChanged, false);
  assert.deepEqual(textChanged.specs, { model: "phone" });
  const noSpecs = Storage.mergeScannedListing(existing, { id: "1", text: "Unknown computer" });
  assert.deepEqual(noSpecs.specs, {});
});

test("merged specifications are derived from the retained full description", () => {
  const existing = { id: "1", title: "Laptop", description: "i5-8250U 8GB RAM", descriptionComplete: true, specs: { cpu: "stale" } };
  let source;
  const result = Storage.mergeScannedListing(existing, { id: "1", title: "Laptop", text: "Laptop", specs: {} }, value => { source = value; return { cpu: "i5-8250U", ramGb: 8 }; });
  assert.ok(source.includes("i5-8250U 8GB RAM"));
  assert.deepEqual(result.specs, { ramGb: 8, cpu: "i5-8250U" });
});

test("scanner defaults do not erase prior observations or inject new user-owned values", () => {
  const result = Storage.mergeScannedListing({ id: "1", title: "Laptop", price: 5000, image: "https://example.com/a.jpg", capturedAt: "2026-01-01", firstSeenAt: "2026-01-01" }, { id: "1", title: "", price: null, image: "", capturedAt: "2026-01-02" });
  assert.equal(result.title, "Laptop");
  assert.equal(result.price, 5000);
  assert.equal(result.firstSeenAt, "2026-01-01");
  assert.equal(result.lastSeenAt, "2026-01-02");
  assert.equal(Storage.mergeScannedListing(null, { id: "x", repairCost: 9000, dealStatus: "sold" }).dealStatus, "new");
  assert.equal("repairCost" in Storage.mergeScannedListing(null, { id: "x", repairCost: 9000 }), false);
  assert.equal(Storage.mergeScannedListing({ id: "a" }, { id: "b" }), null);
});
