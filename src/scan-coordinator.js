(function initDealLensScanCoordinator(root) {
  "use strict";

  function createSingleFlight(task) {
    let active = null;
    return function runSingleFlight(...args) {
      if (!active) {
        active = Promise.resolve()
          .then(() => task(...args))
          .finally(() => { active = null; });
      }
      return active;
    };
  }

  // A mutation or manual click during an in-flight save must not disappear into
  // the previous page's promise. Coalesce those requests into one latest pass.
  function createScanQueue(task) {
    let active = false;
    let queued = null;
    async function drain(batch) {
      active = true;
      try {
        const result = await task(batch.force);
        batch.waiters.forEach(waiter => waiter.resolve(result));
      } catch (error) {
        batch.waiters.forEach(waiter => waiter.reject(error));
      } finally {
        const next = queued;
        queued = null;
        if (next) drain(next);
        else active = false;
      }
    }
    return function queueScan(force = false) {
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject };
        if (!active) drain({ force: Boolean(force), waiters: [waiter] });
        else {
          queued ||= { force: false, waiters: [] };
          queued.force ||= Boolean(force);
          queued.waiters.push(waiter);
        }
      });
    };
  }

  function withTimeout(promise, milliseconds, message = "Operation timed out") {
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), milliseconds);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  function marketplacePageKey(value) {
    try {
      const url = new URL(value);
      const item = url.pathname.match(/\/marketplace\/item\/(\d+)/);
      if (item) return `/marketplace/item/${item[1]}`;
      const meaningful = ["query", "category_id", "minPrice", "maxPrice", "sortBy", "daysSinceListed", "exact", "radius", "latitude", "longitude", "deliveryMethod", "itemCondition", "availability"];
      const params = new URLSearchParams();
      meaningful.forEach(key => {
        if (url.searchParams.has(key)) params.set(key, url.searchParams.get(key));
      });
      return `${url.pathname}${params.size ? `?${params}` : ""}`;
    } catch {
      return String(value || "").split("#")[0];
    }
  }

  function isContextInvalidated(error) {
    return /extension context invalidated/i.test(String(error?.message || error || ""));
  }

  function isDealLensNode(node) {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    const selector = '[data-deallens-ui], #deallens-scan-control, .deallens-badge';
    return Boolean(element?.matches?.(selector) || element?.closest?.(selector));
  }

  function hasMarketplaceMutation(mutations) {
    return mutations.some(mutation => {
      if (isDealLensNode(mutation.target)) return false;
      if (mutation.type === "characterData" || mutation.type === "attributes") return true;
      const changedNodes = [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])];
      return changedNodes.some(node => !isDealLensNode(node));
    });
  }

  function stableImageKey(value) {
    try {
      const url = new URL(String(value));
      return `${url.origin}${url.pathname}`;
    } catch { return String(value || "").split(/[?#]/)[0]; }
  }

  function listingFingerprint(listing) {
    return JSON.stringify([listing.title, listing.text, listing.description, listing.descriptionSource,
      listing.descriptionComplete, listing.price, stableImageKey(listing.image), listing.location]);
  }

  const api = { createSingleFlight, createScanQueue, withTimeout, marketplacePageKey, isContextInvalidated, isDealLensNode, hasMarketplaceMutation, stableImageKey, listingFingerprint };
  root.DealLensScan = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
