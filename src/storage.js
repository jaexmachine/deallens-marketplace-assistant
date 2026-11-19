(function initDealLensStorage(root) {
  "use strict";

  const MAX_LISTINGS = 350;
  const SCHEMA_VERSION = 5;

  function text(value, limit) {
    return String(value || "").slice(0, limit);
  }

  function number(value) {
    if (value === null || value === undefined || typeof value === "boolean" || (typeof value === "string" && !value.trim())) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function sanitizeImage(value) {
    const image = text(value, 1400);
    return /^https:\/\//i.test(image) ? image : "";
  }

  function sanitizeMarketplaceUrl(value) {
    try {
      const url = new URL(text(value, 1200));
      if (!/(^|\.)facebook\.com$/i.test(url.hostname) || !/^\/marketplace\/item\/\d+\/?$/.test(url.pathname)) return "";
      return `https://www.facebook.com${url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`}`;
    } catch { return ""; }
  }

  function redactContactDetails(value, limit) {
    return text(value, limit)
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[contact removed]")
      .replace(/(?:\+?63|0)\s*9(?:[\s.-]*\d){9}\b/g, "[contact removed]")
      .replace(/\b(?:viber|whatsapp|telegram|messenger)\s*[:@]?\s*[+\d][\d\s().-]{7,}\b/gi, "[contact removed]");
  }

  function list(value) {
    return Array.isArray(value) ? value : [];
  }

  function sanitizeAudit(audit) {
    if (!audit || typeof audit !== "object") return undefined;
    return {
      summary: text(audit.summary, 600),
      confidence: number(audit.confidence) || 0,
      liquidityTier: text(audit.liquidityTier, 60),
      liquidityReason: text(audit.liquidityReason, 500),
      detectedSpecs: list(audit.detectedSpecs).slice(0, 20).map(value => typeof value === "string"
        ? { field: "Specification", value: text(value, 120), evidence: "", confidence: 0.5 }
        : { field: text(value?.field, 60) || "Specification", value: text(value?.value, 120), evidence: text(value?.evidence, 240), confidence: Math.max(0, Math.min(1, number(value?.confidence) || 0)) }).filter(value => value.value),
      contradictions: list(audit.contradictions).slice(0, 12).map(value => text(value, 300)),
      sellerQuestions: list(audit.sellerQuestions).slice(0, 12).map(value => text(value, 300)),
      defects: list(audit.defects).slice(0, 12).map(defect => ({
        label: text(defect?.label, 120),
        confidence: number(defect?.confidence) || 0,
        evidence: text(defect?.evidence, 300),
        repairCategory: text(defect?.repairCategory, 100)
      })),
      auditedAt: text(audit.auditedAt, 40)
    };
  }

  function sanitizeVisualAudit(audit) {
    if (!audit || typeof audit !== "object") return undefined;
    return {
      summary: text(audit.summary, 600),
      visualConditionScore: Math.max(0, Math.min(100, number(audit.visualConditionScore) || 0)),
      hardwareFlags: list(audit.hardwareFlags).slice(0, 12).map(value => text(value, 240)),
      verifiedText: list(audit.verifiedText).slice(0, 12).map(value => text(value, 240)),
      modelHints: list(audit.modelHints).slice(0, 8).map(value => text(value, 160)),
      possibleDefects: list(audit.possibleDefects).slice(0, 12).map((defect, index) => ({
        id: text(defect?.id || `visual-${index + 1}`, 80),
        label: text(defect?.label, 120),
        evidence: text(defect?.evidence, 400),
        confidence: Math.max(0, Math.min(1, number(defect?.confidence) || 0)),
        repairCategory: text(defect?.repairCategory, 80),
        suggestedCost: Math.max(0, Math.min(100000, number(defect?.suggestedCost) || 0)),
        confirmed: defect?.confirmed === true
      })),
      auditedAt: text(audit.auditedAt, 40),
      model: text(audit.model, 80)
    };
  }

  function sanitizeListing(item) {
    if (!item?.id) return null;
    const clean = {
      id: text(item.id, 160),
      url: sanitizeMarketplaceUrl(item.url),
      title: redactContactDetails(item.title, 180),
      text: redactContactDetails(item.text, 6000),
      description: redactContactDetails(item.description, 6000),
      descriptionSource: text(item.descriptionSource, 40),
      descriptionComplete: item.descriptionComplete === true,
      price: number(item.price),
      priceLabel: text(item.priceLabel, 50),
      image: sanitizeImage(item.image),
      location: redactContactDetails(item.location, 140),
      capturedAt: text(item.capturedAt, 40),
      firstSeenAt: text(item.firstSeenAt, 40),
      lastSeenAt: text(item.lastSeenAt, 40),
      category: text(item.category, 60),
      dealStatus: ["new", "watching", "contacted", "meetup", "inspected", "purchased", "passed", "sold", "rejected"].includes(item.dealStatus) ? item.dealStatus : "new",
      preferenceReason: text(item.preferenceReason, 40),
      logModel: redactContactDetails(item.logModel, 120),
      logCpu: redactContactDetails(item.logCpu, 100),
      logRamGb: number(item.logRamGb) !== null ? Math.max(0, Math.min(1024, number(item.logRamGb))) : null,
      logStorageGb: number(item.logStorageGb) !== null ? Math.max(0, Math.min(100000, number(item.logStorageGb))) : null,
      conditionNote: redactContactDetails(item.conditionNote, 1000),
      specs: {
        ...(number(item.specs?.ramGb) !== null ? { ramGb: number(item.specs.ramGb) } : {}),
        ...(number(item.specs?.storageGb) !== null ? { storageGb: number(item.specs.storageGb) } : {}),
        ...(item.specs?.cpu ? { cpu: text(item.specs.cpu, 80) } : {}),
        ...(item.specs?.gpu ? { gpu: text(item.specs.gpu, 80) } : {}),
        ...(item.specs?.model ? { model: text(item.specs.model, 100) } : {})
      }
    };
    ["manualReferencePrice", "repairCost", "transportCost", "otherCost", "actualPurchasePrice", "actualResalePrice", "actualRepairCost", "actualTransportCost", "daysToSell"].forEach(key => {
      const value = number(item[key]);
      if (value !== null) clean[key] = value;
    });
    const audit = sanitizeAudit(item.localAiAudit);
    if (audit) clean.localAiAudit = audit;
    const visualAudit = sanitizeVisualAudit(item.visualAudit);
    if (visualAudit) clean.visualAudit = visualAudit;
    return clean;
  }

  // Scans contain observations, never edits to a user's costs, pipeline or audits.
  // Inspect raw incoming fields before sanitizing so absent values do not become
  // defaults that erase richer observations made on an earlier visit.
  function mergeScannedListing(existing, incoming, extractSpecs = null) {
    if (!incoming?.id || (existing?.id && String(existing.id) !== String(incoming.id))) return null;
    const previous = existing?.id ? sanitizeListing(existing) : null;
    const observed = sanitizeListing(incoming);
    const merged = { ...(previous || {}), id: observed.id };
    const has = key => Object.prototype.hasOwnProperty.call(incoming, key);
    const detailRank = item => item?.descriptionComplete ? 2 : item?.descriptionSource === "full-detail" ? 1 : 0;
    const keepDetail = previous && detailRank(previous) > detailRank(observed);
    const contentFields = new Set(["text", "description", "descriptionSource", "descriptionComplete", "category", "specs"]);
    const scannerFields = ["url", "title", "text", "description", "descriptionSource", "descriptionComplete", "price", "priceLabel", "image", "location", "capturedAt", "category", "specs"];
    scannerFields.forEach(key => {
      if (!has(key) || (keepDetail && contentFields.has(key))) return;
      // Empty placeholders in an asynchronously loading page are not evidence
      // that an earlier observed price/title/description has disappeared.
      if (observed[key] === "" || observed[key] === null) return;
      merged[key] = observed[key];
    });
    const evidenceChanged = previous && ["title", "text", "description"].some(key => previous[key] !== (merged[key] || ""));
    if (typeof extractSpecs === "function") {
      merged.specs = extractSpecs([merged.title, merged.text, merged.description].filter(Boolean).join("\n"));
    } else if (evidenceChanged && !keepDetail) {
      // A changed description must not inherit, for example, yesterday's CPU
      // when today's extraction no longer supports it.
      merged.specs = has("specs") ? observed.specs : {};
    }
    merged.firstSeenAt = previous?.firstSeenAt || previous?.capturedAt || observed.capturedAt;
    merged.lastSeenAt = observed.capturedAt || previous?.lastSeenAt || previous?.capturedAt;
    const clean = sanitizeListing(merged);
    const auditEvidence = item => JSON.stringify([item.title, item.text, item.description, item.price, item.specs]);
    if (previous && auditEvidence(previous) !== auditEvidence(clean)) delete clean.localAiAudit;
    return clean;
  }

  function hasUserData(item) {
    return (item.dealStatus && item.dealStatus !== "new") || item.preferenceReason || item.localAiAudit || item.visualAudit
      || ["manualReferencePrice", "repairCost", "transportCost", "otherCost", "actualPurchasePrice", "actualResalePrice", "actualRepairCost", "actualTransportCost", "daysToSell"].some(key => Object.prototype.hasOwnProperty.call(item, key))
      || ["logModel", "logCpu", "conditionNote"].some(key => Boolean(item[key]))
      || ["logRamGb", "logStorageGb"].some(key => number(item[key]) !== null);
  }

  function pruneListings(items, protectedIds = [], maximum = MAX_LISTINGS) {
    const protectedSet = new Set(protectedIds || []);
    return (items || [])
      .map(sanitizeListing)
      .filter(Boolean)
      .sort((a, b) => {
        const priority = item => hasUserData(item) ? 2 : protectedSet.has(item.id) ? 1 : 0;
        const protection = priority(b) - priority(a);
        if (protection) return protection;
        return String(b.lastSeenAt || b.capturedAt).localeCompare(String(a.lastSeenAt || a.capturedAt));
      })
      .slice(0, maximum);
  }

  function listingMap(items) {
    return Object.fromEntries((items || []).map(item => [item.id, item]));
  }

  function isQuotaError(error) {
    return /quota|kQuotaBytes/i.test(String(error?.message || error || ""));
  }

  async function persist(storageArea, items, extraUpdates = {}, options = {}) {
    const rows = (items || []).map(sanitizeListing).filter(Boolean);
    const save = values => storageArea.set({ ...extraUpdates, dealLensListings: listingMap(values) });
    try {
      await save(rows);
      return { recovered: false, listings: rows, droppedCount: 0 };
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      // Never remove the last good snapshot: each replacement is one atomic set.
      // Preserve watched/edited/pipeline rows; shed only older scan history.
      const protectedIds = new Set([...(options.protectedIds || []), ...(extraUpdates.dealLensWatchlist || [])]);
      Object.values(extraUpdates.dealLensCurrentScans || {}).forEach(scan => (scan?.ids || []).forEach(id => protectedIds.add(id)));
      const protectedRows = rows.filter(item => protectedIds.has(item.id) || hasUserData(item));
      const preserve = new Set(protectedRows.map(item => item.id));
      const history = rows.filter(item => !preserve.has(item.id)).sort((a, b) => String(b.lastSeenAt || b.capturedAt).localeCompare(String(a.lastSeenAt || a.capturedAt)));
      let lastError = error;
      let lastCount = rows.length;
      for (const fraction of [0.75, 0.5, 0.25]) {
        const keptHistory = history.slice(0, Math.max(protectedRows.length ? 0 : 1, Math.floor(history.length * fraction)));
        const kept = [...protectedRows, ...keptHistory];
        if (kept.length >= lastCount) continue;
        lastCount = kept.length;
        try {
          await save(kept);
          return { recovered: true, listings: kept, droppedCount: rows.length - kept.length };
        } catch (retryError) {
          if (!isQuotaError(retryError)) throw retryError;
          lastError = retryError;
        }
      }
      throw lastError;
    }
  }

  function mergeCurrentScan(previous, next) {
    if (!next) return { value: previous || null, changed: false };
    const samePage = previous?.tabId === next.tabId && previous?.pageKey && previous.pageKey === next.pageKey;
    const ids = samePage ? [...new Set([...(previous.ids || []), ...(next.ids || [])])] : [...new Set(next.ids || [])];
    const value = { ...next, ids };
    const changed = !previous
      || previous.tabId !== value.tabId
      || previous.pageKey !== value.pageKey
      || ids.length !== (previous.ids || []).length
      || ids.some((id, index) => id !== previous.ids[index]);
    return { value, changed };
  }

  function mergeTabScan(scans, next) {
    const values = { ...(scans || {}) };
    if (!next?.tabId) return { value: values, scan: null, changed: false };
    const key = String(next.tabId);
    const merged = mergeCurrentScan(values[key], next);
    values[key] = merged.value;
    return { value: values, scan: merged.value, changed: merged.changed };
  }

  function scanForTab(scans, tabId, legacyScan = null) {
    if (!tabId) return null;
    return scans?.[String(tabId)] || (legacyScan?.tabId === tabId ? legacyScan : null);
  }

  function statusForTab(statuses, tabId) {
    if (!tabId) return null;
    return statuses?.[String(tabId)] || null;
  }

  function mergeTabStatus(statuses, status) {
    const values = { ...(statuses || {}) };
    if (!status?.tabId) return values;
    values[String(status.tabId)] = {
      tabId: status.tabId,
      pageKey: text(status.pageKey, 700),
      found: Math.max(0, Number(status.found) || 0),
      newCount: Math.max(0, Number(status.newCount) || 0),
      scannedAt: text(status.scannedAt, 40)
    };
    return values;
  }

  function migrateStoredData(stored = {}) {
    const scans = { ...(stored.dealLensCurrentScans || {}) };
    if (stored.dealLensCurrentScan?.tabId && !scans[String(stored.dealLensCurrentScan.tabId)]) {
      scans[String(stored.dealLensCurrentScan.tabId)] = stored.dealLensCurrentScan;
    }
    return {
      dealLensSchemaVersion: SCHEMA_VERSION,
      dealLensCurrentScans: scans,
      dealLensScanStatuses: { ...(stored.dealLensScanStatuses || {}) },
      dealLensFeedback: { ...(stored.dealLensFeedback || {}) }
    };
  }

  function applyPreferenceFeedback(feedbackMap, preferenceModel, listingId, signals, direction, reason = "general") {
    const feedback = { ...(feedbackMap || {}) };
    const weights = { ...(preferenceModel?.weights || {}) };
    const previous = feedback[listingId] || { direction: 0, signals: [] };
    const adjust = (values, amount) => (values || []).forEach(signal => {
      const strength = String(signal).startsWith("category:") ? 1.2 : 0.45;
      weights[signal] = Math.max(-5, Math.min(5, (Number(weights[signal]) || 0) + amount * strength));
      if (Math.abs(weights[signal]) < 0.0001) delete weights[signal];
    });
    adjust(previous.signals, -Number(previous.direction || 0));
    if (direction) {
      const uniqueSignals = [...new Set(signals || [])];
      adjust(uniqueSignals, Number(direction));
      feedback[listingId] = { direction: Number(direction), signals: uniqueSignals, reason: text(reason, 40) };
    } else delete feedback[listingId];
    return { feedback, preferenceModel: { weights, feedbackCount: Object.keys(feedback).length } };
  }

  const api = { MAX_LISTINGS, SCHEMA_VERSION, sanitizeListing, sanitizeAudit, sanitizeVisualAudit, mergeScannedListing, pruneListings, listingMap, isQuotaError, persist, mergeCurrentScan, mergeTabScan, scanForTab, statusForTab, mergeTabStatus, migrateStoredData, applyPreferenceFeedback };
  root.DealLensStorage = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
