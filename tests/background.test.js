const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function backgroundHarness(initial = {}, sessionData = {}) {
  const data = { ...initial };
  let messageListener;
  const events = { onInstalled: [], onRemoved: [] };
  const sent = [], notifications = [], badges = [];
  const local = {
    async get(keys) {
      if (keys === null) return structuredClone(data);
      const values = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(values.filter(key => key in data).map(key => [key, data[key]])));
    },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(keys) { (Array.isArray(keys) ? keys : [keys]).forEach(key => delete data[key]); }
  };
  const context = vm.createContext({
    console,
    URL,
    URLSearchParams,
    chrome: {
      storage: { local, session: {
        setAccessLevel: async () => {},
        get: async key => ({ [key]: sessionData[key] }),
        set: async values => { Object.assign(sessionData, values); }
      } },
      runtime: {
        getManifest: () => ({ version: "0.9.0" }),
        onInstalled: { addListener(listener) { events.onInstalled.push(listener); } },
        onMessage: { addListener(listener) { messageListener = listener; } },
        sendMessage: async message => { notifications.push(structuredClone(message)); return {}; }
      },
      tabs: {
        onRemoved: { addListener(listener) { events.onRemoved.push(listener); } },
        query: async () => [{ id: 4 }, { id: 7 }],
        sendMessage: async (tabId, message) => { sent.push({ tabId, message: structuredClone(message) }); return {}; }
      },
      sidePanel: { setPanelBehavior: async () => ({}) },
      action: { setBadgeBackgroundColor: async () => ({}), setBadgeText: async value => { badges.push(value); } }
    }
  });
  context.globalThis = context;
  context.importScripts = (...files) => files.forEach(file => {
    const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
    vm.runInContext(source, context, { filename: file });
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/background.js"), "utf8"), context, { filename: "background.js" });
  const call = (message, sender = { tab: { id: 4, url: "https://www.facebook.com/marketplace/search?query=laptop" } }) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`No response for ${message.type}`)), 1000);
    messageListener(message, sender, response => { clearTimeout(timeout); resolve(response); });
  });
  return { data, call, sent, notifications, badges, sessionData };
}

test("worker restart keeps score revisions newer than previously published scores", async () => {
  const session = { dealBreakerScoreRevision: Date.now() + 1000000 };
  const first = backgroundHarness({}, session);
  const a = await first.call({ type: "DEALLENS_GET_STATE" });
  const restarted = backgroundHarness(first.data, session);
  const b = await restarted.call({ type: "DEALLENS_GET_STATE" });
  assert.ok(b.revision > a.revision);
});

test("badge snapshot omits seller descriptions but keeps the same verdict and score", async () => {
  const app = backgroundHarness();
  await app.call(scan([sample]));
  const full = await app.call({ type: "DEALLENS_GET_STATE" });
  const badge = await app.call({ type: "DEALLENS_GET_STATE", view: "badges" });
  assert.equal(badge.listings, undefined);
  assert.equal(badge.revision, full.revision);
  assert.equal(JSON.stringify(badge.scores), JSON.stringify(full.scores));
});

test("restoring dismissed items preserves other intentional negative feedback", async () => {
  const app = backgroundHarness();
  await app.call(scan([sample, { ...sample, id: "456" }]));
  await app.call({ type: "DEALLENS_SET_PREFERENCE", listingId: "123", reason: "too-expensive", direction: -1 });
  await app.call({ type: "DEALLENS_DISMISS", listingId: "456", listing: { ...sample, id: "456" } });
  await app.call({ type: "DEALLENS_RESTORE_DISMISSED" });
  assert.equal(app.data.dealLensFeedback["123"].reason, "too-expensive");
  assert.equal(app.data.dealLensFeedback["456"], undefined);
});

test("toolbar counts only deals meeting the same budget and evidence criteria as the panel", async () => {
  const app = backgroundHarness();
  await app.call(scan([{ ...sample, description: "16GB RAM 512GB SSD, fully working and available to test at pickup", descriptionComplete: true }]));
  await app.call({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: "123", patch: { manualReferencePrice: 18000 } }] });
  assert.equal(app.badges.filter(value => value.tabId === 4).at(-1).text, "1");
  await app.call({ type: "DEALLENS_SAVE_SETTINGS", settings: { maxPrice: 1000 } });
  assert.equal(app.badges.filter(value => value.tabId === 4).at(-1).text, "");
});

test("invalid settings are normalized before they reach the scorer", async () => {
  const app = backgroundHarness();
  const result = await app.call({ type: "DEALLENS_SAVE_SETTINGS", settings: { maxPrice: -1, defaultCosts: "NaN", theme: "unexpected", buyerPriority: "unexpected", minimumScore: 99 } });
  assert.equal(result.settings.maxPrice, 30000);
  assert.equal(result.settings.defaultCosts, 500);
  assert.equal(result.settings.theme, "system");
  assert.equal(result.settings.buyerPriority, "balanced");
  assert.ok(result.settings.minimumScore >= 1 && result.settings.minimumScore <= 10);
});

test("invalid financial edits fail clearly and preserve the last saved estimate", async () => {
  const app = backgroundHarness();
  await app.call(scan([sample]));
  const result = await app.call({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: "123", patch: { repairCost: -500 } }] });
  assert.match(result.error, /zero or a positive number/);
  assert.equal(app.data.dealLensListings["123"].repairCost, undefined);
});

const sample = { id: "123", title: "ThinkPad L480 i5-8250U", text: "16GB RAM 512GB SSD working", price: 8000, capturedAt: "2026-10-10T00:00:00Z" };
const scan = listings => ({ type: "DEALLENS_RESULTS", listings, visibleIds: listings.map(item => item.id), pageKey: "/marketplace/search?query=laptop", pageUrl: "https://www.facebook.com/marketplace/search?query=laptop", manual: true });

test("scan response, every Marketplace tab and panel receive the same canonical score revision", async () => {
  const app = backgroundHarness();
  const result = await app.call(scan([sample]));
  const panel = await app.call({ type: "DEALLENS_GET_STATE" });
  assert.equal(panel.revision, result.revision);
  for (const [key, value] of Object.entries(result.scores["123"])) assert.equal(JSON.stringify(panel.listings[0].analysis[key]), JSON.stringify(value), key);
  assert.equal(result.scores["123"].trend, undefined, "badge payload omits expensive full comparisons");
  for (const tabId of [4, 7]) {
    const update = app.sent.filter(entry => entry.tabId === tabId).at(-1).message;
    assert.equal(update.revision, panel.revision);
    assert.equal(JSON.stringify(update.scores), JSON.stringify(panel.scores));
  }
});

test("manual valuation and settings changes refresh both tabs and the authoritative snapshot", async () => {
  const app = backgroundHarness();
  const initial = await app.call(scan([sample]));
  const changed = await app.call({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: "123", patch: { manualReferencePrice: 18000, repairCost: 1000 } }] });
  assert.ok(changed.revision > initial.revision);
  assert.equal(changed.scores["123"].scoreStatus, "valued");
  assert.notEqual(changed.scores["123"].score, initial.scores["123"].score);
  const settings = await app.call({ type: "DEALLENS_SAVE_SETTINGS", settings: { minimumScore: 8.5, liveAnalysis: false } });
  const panel = await app.call({ type: "DEALLENS_GET_STATE" });
  assert.equal(panel.revision, settings.revision);
  assert.equal(panel.settings.minimumScore, 8.5);
  assert.equal(app.sent.at(-1).message.settings.liveAnalysis, false);
  assert.equal(JSON.stringify(panel.scores), JSON.stringify(app.sent.at(-1).message.scores));
});

test("rescans preserve full detail and manual costs while using fresh price", async () => {
  const app = backgroundHarness();
  await app.call(scan([{ ...sample, description: "i5-8250U 16GB RAM 512GB SSD needs battery", descriptionComplete: true, descriptionSource: "full-detail" }]));
  await app.call({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: "123", patch: { manualReferencePrice: 16000, repairCost: 1900, dealStatus: "meetup" } }] });
  await app.call(scan([{ ...sample, text: "generic preview", description: "", descriptionComplete: false, descriptionSource: "card-preview", price: 7500 }]));
  const panel = await app.call({ type: "DEALLENS_GET_STATE" });
  const item = panel.listings[0];
  assert.match(item.description, /needs battery/);
  assert.equal(item.repairCost, 1900);
  assert.equal(item.dealStatus, "meetup");
  assert.equal(item.price, 7500);
  assert.equal(item.manualReferencePrice, 16000);
});

test("dismiss and clear broadcast removals; another tab cannot restore dismissed rows", async () => {
  const app = backgroundHarness();
  await app.call(scan([sample]));
  const removed = await app.call({ type: "DEALLENS_DISMISS", listingId: "123", listing: sample });
  assert.equal(removed.scores["123"], undefined);
  assert.ok(removed.dismissed.includes("123"));
  await app.call(scan([sample]), { tab: { id: 7, url: "https://web.facebook.com/marketplace/" } });
  assert.equal((await app.call({ type: "DEALLENS_GET_STATE" })).listings.length, 0);
  await app.call({ type: "DEALLENS_RESTORE_DISMISSED" });
  await app.call(scan([sample]));
  const cleared = await app.call({ type: "DEALLENS_CLEAR_DATA" });
  assert.equal(Object.keys(cleared.scores).length, 0);
  assert.equal(Object.keys(app.sent.at(-1).message.scores).length, 0);
});

test("outdated AI audit cannot overwrite newly scanned evidence", async () => {
  const app = backgroundHarness();
  await app.call(scan([sample]));
  const item = (await app.call({ type: "DEALLENS_GET_STATE" })).listings[0];
  const expectedEvidence = JSON.stringify([item.title, item.description || item.text, item.price, item.specs]);
  await app.call(scan([{ ...sample, price: 9500 }]));
  const result = await app.call({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: "123", expectedEvidence, patch: { localAiAudit: { summary: "stale", confidence: 1 } } }] });
  assert.match(result.error, /evidence changed/i);
  assert.equal(app.data.dealLensListings["123"].localAiAudit, undefined);
});

test("detail scans preserve both tabs' search result collections", async () => {
  const app = backgroundHarness();
  await app.call(scan([sample]));
  await app.call(scan([{ ...sample, id: "456" }]), { tab: { id: 7, url: "https://web.facebook.com/marketplace/" } });
  await app.call({ ...scan([{ ...sample, description: "Full updated listing text" }]), preserveCurrent: true });
  const panel = await app.call({ type: "DEALLENS_GET_STATE" });
  assert.equal(JSON.stringify(panel.currentScans["4"].ids), '["123"]');
  assert.equal(JSON.stringify(panel.currentScans["7"].ids), '["456"]');
  assert.equal(panel.listings.length, 2);
});

test("background serializes scans and stores status per tab", async () => {
  const app = backgroundHarness();
  const listing = { id: "1", title: "Lenovo laptop RTX 3050", text: "16GB RAM 512GB SSD", price: 20000, capturedAt: "2026-01-01T00:00:00Z" };
  const response = await app.call({
    type: "DEALLENS_RESULTS",
    listings: [listing],
    visibleIds: ["1"],
    pageKey: "/marketplace/search?query=laptop",
    pageUrl: "https://www.facebook.com/marketplace/search?query=laptop",
    manual: true
  });
  assert.equal(response.error, undefined);
  assert.equal(app.data.dealLensSchemaVersion, 5);
  assert.equal(app.data.dealLensScanStatuses["4"].found, 1);
  assert.ok(app.data.dealLensListings["1"]);
});

test("deal log status updates support inspected, purchased, passed, and sold states", async () => {
  const app = backgroundHarness();
  await app.call(scan([{ ...sample }]));
  for (const dealStatus of ["inspected", "purchased", "passed", "sold"]) {
    const response = await app.call({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: "123", patch: { dealStatus } }] });
    assert.equal(response.error, undefined);
    assert.equal(app.data.dealLensListings["123"].dealStatus, dealStatus);
  }
});

test("watch feedback is applied once and reverses when unwatched", async () => {
  const listing = { id: "1", title: "Lenovo laptop RTX 3050", text: "16GB RAM", price: 20000, capturedAt: "2026-01-01T00:00:00Z" };
  const app = backgroundHarness({ dealLensListings: { "1": listing } });
  await app.call({ type: "DEALLENS_SET_WATCH", listingId: "1", watched: true });
  const once = JSON.stringify(app.data.dealLensPreferenceModel);
  await app.call({ type: "DEALLENS_SET_WATCH", listingId: "1", watched: true });
  assert.equal(JSON.stringify(app.data.dealLensPreferenceModel), once);
  assert.equal(app.data.dealLensPreferenceModel.feedbackCount, 1);
  await app.call({ type: "DEALLENS_SET_WATCH", listingId: "1", watched: false });
  assert.equal(JSON.stringify(app.data.dealLensPreferenceModel), JSON.stringify({ weights: {}, feedbackCount: 0 }));
});

test("reason-specific feedback targets price signals without changing deal data", async () => {
  const listing = { id: "1", title: "Lenovo laptop RTX 3050", text: "16GB RAM", price: 22000, capturedAt: "2026-01-01T00:00:00Z" };
  const app = backgroundHarness({ dealLensListings: { "1": listing } });
  const response = await app.call({ type: "DEALLENS_SET_PREFERENCE", listingId: "1", listing, reason: "too-expensive", direction: -1 });
  assert.equal(response.error, undefined);
  assert.equal(app.data.dealLensFeedback["1"].reason, "too-expensive");
  assert.ok(app.data.dealLensFeedback["1"].signals.every(signal => signal.startsWith("priceBand:")));
  assert.equal(app.data.dealLensListings["1"].preferenceReason, "too-expensive");
});
