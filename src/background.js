importScripts("scoring.js", "storage.js");

const DEFAULT_SETTINGS = {
  maxPrice: 30000,
  minimumScore: 5.5,
  defaultCosts: 500,
  keywords: "laptop, phone, console, camera",
  buyerPriority: "balanced",
  liveAnalysis: false,
  theme: "system"
};

let storageQueue = Promise.resolve();
let snapshot = null;
let scoreRevision = Date.now();
let snapshotBuiltAt = 0;
chrome.storage.session?.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});

function queueStorage(task) {
  const result = storageQueue.then(task, task);
  storageQueue = result.then(() => undefined, () => undefined);
  return result;
}

function normalizeSettings(stored = {}) {
  const result = { ...DEFAULT_SETTINGS, ...stored };
  for (const key of ["maxPrice", "defaultCosts"]) {
    const value = Number(result[key]);
    result[key] = Number.isFinite(value) && value >= 0 ? Math.min(value, 100000000) : DEFAULT_SETTINGS[key];
  }
  result.minimumScore = DealLens.normalizeMinimumScore(result.minimumScore);
  result.keywords = String(result.keywords || "").slice(0, 1000);
  result.buyerPriority = ["balanced", "lowest-price", "profit", "condition", "low-risk", "specs"].includes(result.buyerPriority) ? result.buyerPriority : "balanced";
  result.liveAnalysis = result.liveAnalysis !== false;
  result.theme = ["system", "light", "dark"].includes(result.theme) ? result.theme : "system";
  return result;
}

// Page badges need a verdict, not complete comparable records or seller text.
function badgeScore(analysis) {
  const keys = ["score", "scoreStatus", "placeholder", "verdict", "criteria", "evidence", "fatalFlags", "reasons"];
  return Object.fromEntries(keys.filter(key => analysis[key] !== undefined).map(key => [key, analysis[key]]));
}

async function migrateStorage() {
  const stored = await chrome.storage.local.get(null);
  const migration = DealLensStorage.migrateStoredData(stored);
  const settings = normalizeSettings(stored.dealLensSettings);
  const changes = { ...migration, dealLensSettings: settings };
  if (Object.entries(changes).some(([key, value]) => JSON.stringify(stored[key]) !== JSON.stringify(value))) await chrome.storage.local.set(changes);
  if (stored.dealLensCurrentScan || stored.dealLensLastScan) await chrome.storage.local.remove(["dealLensCurrentScan", "dealLensLastScan"]);
}

async function compactStoredListings() {
  const stored = await chrome.storage.local.get(["dealLensListings", "dealLensWatchlist", "dealLensCurrentScans"]);
  const tabScanIds = Object.values(stored.dealLensCurrentScans || {}).flatMap(scan => scan?.ids || []);
  const protectedIds = [...(stored.dealLensWatchlist || []), ...tabScanIds];
  const rows = DealLensStorage.pruneListings(Object.values(stored.dealLensListings || {}), protectedIds);
  if (JSON.stringify(DealLensStorage.listingMap(rows)) !== JSON.stringify(stored.dealLensListings || {})) await DealLensStorage.persist(chrome.storage.local, rows, {}, { protectedIds });
}

queueStorage(async () => {
  const session = await chrome.storage.session?.get?.("dealBreakerScoreRevision");
  scoreRevision = Math.max(scoreRevision, Number(session?.dealBreakerScoreRevision) || 0);
  await migrateStorage();
  await compactStoredListings();
}).catch(error => console.error("Deal Breaker startup failed", error));

async function getSnapshot(refresh = false) {
  if (snapshot && !refresh && Date.now() - snapshotBuiltAt < 60000) return snapshot;
  const stored = await chrome.storage.local.get(null);
  const settings = normalizeSettings(stored.dealLensSettings);
  const preferenceModel = stored.dealLensPreferenceModel || { weights: {}, feedbackCount: 0 };
  const raw = Object.values(stored.dealLensListings || {}).map(DealLensStorage.sanitizeListing).filter(Boolean);
  const analyses = DealLens.scoreListings(raw, settings, preferenceModel);
  const listings = raw.map((item, index) => ({ ...item, analysis: analyses[index] }));
  scoreRevision = Math.max(scoreRevision + 1, Date.now());
  await chrome.storage.session?.set?.({ dealBreakerScoreRevision: scoreRevision });
  snapshotBuiltAt = Date.now();
  snapshot = {
    revision: scoreRevision, version: chrome.runtime.getManifest?.().version || "0.9.0",
    listings, settings, preferenceModel,
    scores: Object.fromEntries(listings.map(item => [item.id, badgeScore(item.analysis)])),
    watchlist: stored.dealLensWatchlist || [], dismissed: stored.dealLensDismissed || [],
    currentScans: stored.dealLensCurrentScans || {}, scanStatuses: stored.dealLensScanStatuses || {},
    selectedId: stored.dealLensSelectedId || null
  };
  return snapshot;
}

async function publishSnapshot(current, sourceTabId) {
  // All open Marketplace tabs share the same evidence, not just the scanning tab.
  const ids = new Set(Object.keys(current.currentScans).map(Number));
  if (sourceTabId) ids.add(sourceTabId);
  try {
    const tabs = await chrome.tabs.query({ url: ["https://facebook.com/marketplace/*", "https://*.facebook.com/marketplace/*"] });
    tabs.forEach(tab => { if (tab.id) ids.add(tab.id); });
  } catch { /* A closing tab must not prevent other views from updating. */ }
  await Promise.all([...ids].map(async tabId => {
    const idsOnTab = new Set(current.currentScans[String(tabId)]?.ids || []);
    const promising = current.listings.filter(item => idsOnTab.has(item.id) && item.analysis.criteria?.qualifies === true).length;
    await Promise.allSettled([
      chrome.tabs.sendMessage(tabId, { type: "DEALLENS_SCORES", revision: current.revision, scores: current.scores, dismissed: current.dismissed, settings: current.settings }),
      chrome.action.setBadgeText({ tabId, text: promising ? String(Math.min(promising, 99)) : "" }),
      chrome.action.setBadgeBackgroundColor({ tabId, color: promising ? "#087c5c" : "#68756f" })
    ]);
  }));
  await chrome.runtime.sendMessage({ type: "DEALLENS_UPDATED", revision: current.revision }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  queueStorage(async () => {
    await migrateStorage();
    await compactStoredListings();
    snapshot = null;
  }).catch(error => console.error("DealLens installation migration failed", error));
});

async function mergeListings(incoming, currentScan = null) {
  const stored = await chrome.storage.local.get(["dealLensListings", "dealLensSettings", "dealLensDismissed", "dealLensPreferenceModel", "dealLensWatchlist", "dealLensCurrentScans", "dealLensScanStatuses"]);
  const scans = { ...(stored.dealLensCurrentScans || {}) };
  const mergedScans = currentScan ? DealLensStorage.mergeTabScan(scans, currentScan) : { value: scans, changed: false };
  const protectedIds = [...(stored.dealLensWatchlist || []), ...Object.values(mergedScans.value).flatMap(scan => scan?.ids || [])];
  const listings = DealLensStorage.listingMap(DealLensStorage.pruneListings(Object.values(stored.dealLensListings || {}), protectedIds));
  const settings = normalizeSettings(stored.dealLensSettings);
  const dismissed = new Set(stored.dealLensDismissed || []);
  let newCount = 0;

  incoming.filter(item => item?.id && !dismissed.has(String(item.id))).forEach(incomingItem => {
    const item = DealLensStorage.mergeScannedListing(listings[incomingItem.id], incomingItem, DealLens.extractSpecs);
    if (!item) return;
    if (!listings[item.id]) newCount += 1;
    listings[item.id] = item;
  });

  const rawRows = DealLensStorage.pruneListings(Object.values(listings), protectedIds);
  const updates = {};
  if (currentScan) {
    updates.dealLensCurrentScans = mergedScans.value;
    updates.dealLensScanStatuses = DealLensStorage.mergeTabStatus(stored.dealLensScanStatuses, {
      tabId: currentScan.tabId,
      pageKey: currentScan.pageKey,
      found: currentScan.visibleCount,
      newCount,
      scannedAt: currentScan.scannedAt
    });
  }
  const shouldPersist = incoming.length > 0 || mergedScans.changed || currentScan?.manual;
  const storageResult = shouldPersist
    ? await DealLensStorage.persist(chrome.storage.local, rawRows, updates, { protectedIds })
    : { recovered: false };
  return { listings: storageResult.listings || rawRows, settings, newCount, unchanged: !shouldPersist, currentChanged: mergedScans.changed, storageRecovered: storageResult.recovered };
}

async function updateListings(patches) {
  const stored = await chrome.storage.local.get(["dealLensListings", "dealLensWatchlist", "dealLensCurrentScans"]);
  const listings = { ...(stored.dealLensListings || {}) };
  (patches || []).forEach(({ listingId, patch, expectedEvidence }) => {
    if (!listingId || !listings[listingId] || !patch || typeof patch !== "object") return;
    for (const key of ["manualReferencePrice", "repairCost", "transportCost", "otherCost", "actualPurchasePrice", "actualResalePrice", "actualRepairCost", "actualTransportCost", "daysToSell", "logRamGb", "logStorageGb"]) {
      if (patch[key] != null && (!Number.isFinite(Number(patch[key])) || Number(patch[key]) < 0)) throw new Error("Prices and costs must be zero or a positive number.");
    }
    const current = listings[listingId];
    if (expectedEvidence !== undefined && expectedEvidence !== JSON.stringify([current.title, current.description || current.text, current.price, current.specs])) {
      throw new Error("Listing evidence changed during the audit. Refresh details and run the audit again.");
    }
    listings[listingId] = DealLensStorage.sanitizeListing({ ...listings[listingId], ...patch, id: listingId });
  });
  const protectedIds = [...(stored.dealLensWatchlist || []), ...Object.values(stored.dealLensCurrentScans || {}).flatMap(scan => scan?.ids || [])];
  await DealLensStorage.persist(chrome.storage.local, DealLensStorage.pruneListings(Object.values(listings), protectedIds), {}, { protectedIds });
  return mergeListings([]);
}

async function setFeedback(listingId, direction, fallbackListing = null, reason = "general") {
  const stored = await chrome.storage.local.get(["dealLensListings", "dealLensFeedback", "dealLensPreferenceModel"]);
  const item = stored.dealLensListings?.[listingId] || fallbackListing;
  const previous = stored.dealLensFeedback?.[listingId];
  let signals = item ? DealLens.preferenceSignals(item) : previous?.signals || [];
  if (reason === "too-expensive") signals = signals.filter(signal => signal.startsWith("priceBand:"));
  if (reason === "wrong-product") signals = signals.filter(signal => /^(?:category|model|token):/.test(signal));
  if (reason === "bad-condition") signals = [];
  const result = DealLensStorage.applyPreferenceFeedback(stored.dealLensFeedback, stored.dealLensPreferenceModel, listingId, signals, direction, reason);
  await chrome.storage.local.set({ dealLensFeedback: result.feedback, dealLensPreferenceModel: result.preferenceModel });
  if (item && stored.dealLensListings?.[listingId]) await updateListings([{ listingId, patch: { preferenceReason: reason } }]);
  return result;
}

async function setWatch(listingId, watched) {
  const stored = await chrome.storage.local.get(["dealLensWatchlist"]);
  const watchlist = new Set(stored.dealLensWatchlist || []);
  watched ? watchlist.add(listingId) : watchlist.delete(listingId);
  await chrome.storage.local.set({ dealLensWatchlist: [...watchlist] });
  await setFeedback(listingId, watched ? 1 : 0);
  return mergeListings([]);
}

async function dismissListing(listingId, fallbackListing) {
  const stored = await chrome.storage.local.get(["dealLensListings", "dealLensDismissed", "dealLensWatchlist", "dealLensCurrentScans"]);
  const listings = { ...(stored.dealLensListings || {}) };
  delete listings[listingId];
  const dismissed = new Set(stored.dealLensDismissed || []);
  dismissed.add(listingId);
  const watchlist = new Set(stored.dealLensWatchlist || []);
  watchlist.delete(listingId);
  const scans = { ...(stored.dealLensCurrentScans || {}) };
  Object.values(scans).forEach(scan => { scan.ids = (scan.ids || []).filter(id => id !== listingId); });
  await setFeedback(listingId, -1, fallbackListing);
  await DealLensStorage.persist(chrome.storage.local, Object.values(listings), {
    dealLensDismissed: [...dismissed],
    dealLensWatchlist: [...watchlist],
    dealLensCurrentScans: scans
  });
  return mergeListings([]);
}

async function restoreDismissed() {
  const stored = await chrome.storage.local.get(["dealLensFeedback", "dealLensPreferenceModel", "dealLensDismissed"]);
  const dismissed = new Set(stored.dealLensDismissed || []);
  let feedback = stored.dealLensFeedback || {};
  let model = stored.dealLensPreferenceModel || { weights: {}, feedbackCount: 0 };
  Object.entries({ ...feedback }).forEach(([id, entry]) => {
    if (!dismissed.has(id) || Number(entry.direction) >= 0) return;
    const result = DealLensStorage.applyPreferenceFeedback(feedback, model, id, entry.signals, 0);
    feedback = result.feedback;
    model = result.preferenceModel;
  });
  await chrome.storage.local.set({ dealLensDismissed: [], dealLensFeedback: feedback, dealLensPreferenceModel: model });
}

chrome.tabs.onRemoved.addListener(tabId => {
  queueStorage(async () => {
    const stored = await chrome.storage.local.get(["dealLensCurrentScans", "dealLensScanStatuses"]);
    const scans = { ...(stored.dealLensCurrentScans || {}) };
    const statuses = { ...(stored.dealLensScanStatuses || {}) };
    delete scans[String(tabId)];
    delete statuses[String(tabId)];
    await chrome.storage.local.set({ dealLensCurrentScans: scans, dealLensScanStatuses: statuses });
    snapshot = null;
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const respond = (task, mutates = true) => {
    queueStorage(async () => {
      const result = await task();
      if (mutates) {
        const current = await getSnapshot(!result?.unchanged);
        await publishSnapshot(current, sender.tab?.id);
        return { ...result, revision: current.revision, scores: current.scores, dismissed: current.dismissed, settings: current.settings };
      }
      return result;
    }).then(sendResponse).catch(error => {
      snapshot = null;
      console.error("DealLens operation failed", error);
      sendResponse({ error: DealLensStorage.isQuotaError(error) ? "DealLens storage is full and could not be cleaned automatically." : error?.message || "DealLens operation failed" });
    });
    return true;
  };

  if (message?.type === "DEALLENS_GET_STATE") return respond(async () => {
    const current = await getSnapshot();
    if (message.view === "badges") return { revision: current.revision, version: current.version, scores: current.scores, settings: current.settings, dismissed: current.dismissed };
    // Selection is transient UI state; do not invalidate the score revision for it.
    const selected = await chrome.storage.local.get(["dealLensSelectedId"]);
    return { ...current, selectedId: selected.dealLensSelectedId || null };
  }, false);

  if (message?.type === "DEALLENS_RESULTS") {
    const currentScan = message.preserveCurrent ? null : {
      tabId: sender.tab?.id || null,
      url: message.pageUrl || sender.tab?.url || "",
      pageKey: message.pageKey || message.pageUrl || sender.tab?.url || "",
      ids: [...new Set(message.visibleIds || (message.listings || []).map(item => item.id))],
      visibleCount: (message.visibleIds || []).length,
      manual: Boolean(message.manual),
      scannedAt: new Date().toISOString()
    };
    return respond(async () => {
      const result = await mergeListings(message.listings || [], currentScan);
      return { saved: message.listings?.length || 0, newCount: result.newCount, total: result.listings.length, storageRecovered: result.storageRecovered, unchanged: result.unchanged };
    });
  }
  if (message?.type === "DEALLENS_RECALCULATE") return respond(async () => ({ count: (await mergeListings([])).listings.length }));
  if (message?.type === "DEALLENS_UPDATE_LISTINGS") return respond(async () => ({ count: (await updateListings(message.patches || [])).listings.length }));
  if (message?.type === "DEALLENS_SET_WATCH") return respond(async () => ({ count: (await setWatch(message.listingId, Boolean(message.watched))).listings.length }));
  if (message?.type === "DEALLENS_SET_PREFERENCE") return respond(async () => {
    const direction = Math.max(-1, Math.min(1, Number(message.direction) || 0));
    await setFeedback(message.listingId, direction, message.listing, message.reason || "general");
    return { count: (await mergeListings([])).listings.length };
  });
  if (message?.type === "DEALLENS_DISMISS") return respond(async () => ({ count: (await dismissListing(message.listingId, message.listing)).listings.length }));
  if (message?.type === "DEALLENS_SAVE_SETTINGS") return respond(async () => {
    const stored = await chrome.storage.local.get(["dealLensSettings"]);
    const settings = normalizeSettings({ ...(stored.dealLensSettings || {}), ...(message.settings || {}) });
    await chrome.storage.local.set({ dealLensSettings: settings });
    await mergeListings([]);
    return { settings };
  });
  if (message?.type === "DEALLENS_RESTORE_DISMISSED") return respond(async () => { await restoreDismissed(); return { restored: true }; });
  if (message?.type === "DEALLENS_RESET_LEARNING") return respond(async () => {
    await chrome.storage.local.set({ dealLensPreferenceModel: { weights: {}, feedbackCount: 0 }, dealLensFeedback: {} });
    await mergeListings([]);
    return { reset: true };
  });
  if (message?.type === "DEALLENS_CLEAR_DATA") return respond(async () => {
    await chrome.storage.local.remove(["dealLensListings", "dealLensWatchlist", "dealLensCurrentScans", "dealLensScanStatuses", "dealLensSelectedId"]);
    return { cleared: true };
  });
  if (message?.type === "DEALLENS_OPEN_DETAILS" && sender.tab?.id && message.listingId) {
    const storeSelection = chrome.storage.local.set({ dealLensSelectedId: message.listingId });
    const openPanel = chrome.sidePanel.open({ tabId: sender.tab.id }).catch(() => {});
    Promise.all([storeSelection, openPanel]).then(() => {
      chrome.runtime.sendMessage({ type: "DEALLENS_SHOW_DETAILS", listingId: message.listingId }).catch(() => {});
      sendResponse({ opened: true });
    }).catch(error => sendResponse({ error: error.message }));
    return true;
  }
  return false;
});
