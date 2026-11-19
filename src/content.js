(function initContentScanner() {
  "use strict";
  globalThis.__dealBreakerScanner?.dispose();
  const ITEM_PATH = "/marketplace/item/";
  const ITEM_SELECTOR = `a[href*="${ITEM_PATH}"]`;
  const UI_SELECTOR = "[data-deallens-ui], .deallens-badge, #deallens-scan-control";
  const fingerprints = new Map();
  const timers = new Set();
  let liveEnabled = true, disposed = false, debounceTimer, observer, scheduledAt = 0;
  let scoreRevision = 0, scores = {}, dismissed = new Set(), lastPageKey = "", lastVisibleIds = "";
  let textCache = new WeakMap(), containerCache = new WeakMap(), previousDetail = null;
  const version = chrome.runtime.getManifest().version;
  const clean = value => String(value || "").replace(/\s+/g, " ").trim();
  const itemId = value => String(value || "").match(/\/marketplace\/item\/(\d+)(?:[/?#]|$)/)?.[1];

  function dispose() {
    disposed = true;
    clearTimeout(debounceTimer);
    timers.forEach(clearTimeout);
    observer?.disconnect();
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { /* Old extension contexts are already disconnected. */ }
    window.removeEventListener("popstate", scheduleScan);
    window.removeEventListener("pageshow", scheduleScan);
    document.querySelector("#deallens-scan-control")?.remove();
    document.querySelectorAll(".deallens-badge").forEach(node => node.remove());
  }

  function later(task, delay) {
    const timer = setTimeout(() => { timers.delete(timer); if (!disposed) task(); }, delay);
    timers.add(timer);
  }

  async function runtimeMessage(payload) {
    try {
      if (disposed || !chrome.runtime?.id) throw new Error("Extension context invalidated.");
      const result = await chrome.runtime.sendMessage(payload);
      if (!result) throw new Error("Deal Breaker did not respond. Reload the extension and refresh Marketplace.");
      if (result.error) throw new Error(result.error);
      return result;
    } catch (error) {
      if (DealLensScan.isContextInvalidated(error)) dispose();
      throw error;
    }
  }

  function showStatus(text, state = "done") {
    const control = document.querySelector("#deallens-scan-control");
    if (!control) return;
    if (control.querySelector("small").textContent !== text) control.querySelector("small").textContent = text;
    control.dataset.state = state;
  }

  function automaticError(error) {
    if (!disposed) showStatus(error.message || "Scan failed — try again", "error");
  }

  function resetDomCache() { textCache = new WeakMap(); containerCache = new WeakMap(); }

  function visible(node) {
    if (!node || node.closest(`${UI_SELECTOR},[hidden],[aria-hidden="true"]`) || !node.getClientRects().length) return false;
    const style = getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse";
  }

  // Read only the listing's text. Never feed our own score back into the model.
  function listingText(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1 || node.matches(`${UI_SELECTOR},script,style,noscript,[hidden],[aria-hidden="true"],s,del`)) return "";
    if (textCache.has(node)) return textCache.get(node);
    if (node.tagName === "BR") return "\n";
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return "";
    const text = [...node.childNodes].map(listingText).join("");
    const result = /^(DIV|P|SECTION|ARTICLE|H[1-6]|LI)$/.test(node.tagName) ? `\n${text}\n` : text;
    textCache.set(node, result);
    return result;
  }

  function listingContainer(anchor) {
    if (containerCache.has(anchor)) return containerCache.get(anchor);
    const id = itemId(anchor.href);
    let node = anchor;
    for (let depth = 0; depth < 7 && node; depth += 1, node = node.parentElement) {
      const ids = new Set([...node.querySelectorAll(ITEM_SELECTOR)].map(link => itemId(link.href)).filter(Boolean));
      if ([...ids].some(other => other !== id)) break;
      const text = clean(listingText(node));
      if (text.length >= 8 && text.length <= 1800 && (extractPrice(text).value !== null || /^Free\b/i.test(text))) {
        containerCache.set(anchor, node);
        return node;
      }
    }
    containerCache.set(anchor, anchor);
    return anchor;
  }

  function extractPrice(text) {
    const match = text.match(/(?:₱|\bPHP|\bP)\s*(\d[\d,.]*(?:\s*[kKmM])?)/i);
    return match ? { label: clean(match[0]), value: DealLens.parsePrice(match[0]) } : { label: "", value: null };
  }

  function extractListing(anchor) {
    const id = itemId(anchor.href);
    if (!id) return null;
    const container = listingContainer(anchor);
    const lines = listingText(container).split(/\n+/).map(clean).filter(Boolean);
    const text = lines.join(" ");
    const price = extractPrice(text);
    const image = container.querySelector("img");
    const titleIndex = lines.findIndex(line => line.length > 2 && !/^(?:₱|PHP\s*|P\s*\d|Free\b|Sponsored\b)/i.test(line));
    const title = lines[titleIndex] || image?.alt || "Marketplace listing";
    const locationText = lines.slice(titleIndex + 1).filter(line => line !== price.label && /(?:,|Metro Manila|NCR|City|Cebu|Davao)/i.test(line)).pop() || "";
    return {
      id, url: `${location.origin}${ITEM_PATH}${id}/`, title: clean(title).slice(0, 180), text: text.slice(0, 1800),
      description: "", descriptionSource: "card-preview", descriptionComplete: false,
      price: price.value, priceLabel: price.label, image: image?.src || "", location: locationText.slice(0, 140),
      capturedAt: new Date().toISOString(), specs: DealLens.extractSpecs(text), category: DealLens.classifyCategory(text)
    };
  }

  function detailScope() {
    const candidates = [...document.querySelectorAll('[role="dialog"]'), ...document.querySelectorAll('[role="main"], main')];
    for (const node of candidates) {
      if (!visible(node)) continue;
      const heading = [...node.querySelectorAll('h1, [role="heading"][aria-level="1"]')].find(candidate => visible(candidate) && !candidate.closest(ITEM_SELECTOR)
        && clean(listingText(candidate)) && !/^Marketplace$/i.test(clean(listingText(candidate))));
      if (heading) return { node, heading };
    }
    return null;
  }

  function detailHeaderPrice(scope, heading) {
    const descriptionHeading = [...scope.querySelectorAll('h2,h3,span,div,[role="heading"],[aria-label]')].find(node => /^(?:Description|Item description|About this item|Details|Paglalarawan|Mga detalye)$/i.test(clean(node.textContent) || clean(node.getAttribute?.("aria-label"))) && visible(node));
    return [...scope.querySelectorAll("span,div")].find(node => {
      // Cheap checks first: do not recursively read every ancestor of the page.
      if (!/^(?:₱|PHP|P)\s*\d[\d,.]*(?:\s*[kKmM])?$/i.test(clean(node.textContent))) return false;
      if (!visible(node) || node.closest(`${ITEM_SELECTOR},s,del`)) return false;
      if (!(heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
      if (descriptionHeading && !(node.compareDocumentPosition(descriptionHeading) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
      return Boolean(clean(listingText(node)));
    });
  }

  function extractDetailListing() {
    const id = itemId(location.pathname);
    if (!id) return null;
    const detail = detailScope();
    const scope = detail?.node;
    const heading = detail?.heading;
    // A previous item's stale metadata must not become this item's title or price.
    if (!heading) return null;
    const title = clean(listingText(heading));
    if (!title || /^Marketplace$/i.test(title)) return null;
    const description = DealBreakerDescription.extractResult(document);
    const priceNode = detailHeaderPrice(scope, heading);
    const price = extractPrice(priceNode ? listingText(priceNode) : "");
    const text = description.text || title;
    const signature = JSON.stringify([title, price.value, text]);
    // Facebook changes the address before swapping the old item's DOM. Never
    // save that old heading/description under the newly navigated item's ID.
    if (previousDetail && previousDetail.id !== id && previousDetail.signature === signature) return null;
    previousDetail = { id, signature };
    const image = [...scope.querySelectorAll("img")].find(node => visible(node) && !node.closest(ITEM_SELECTOR)
      && !/profile|avatar/i.test(node.alt || "") && (node.naturalWidth >= 200 || node.width >= 200));
    return {
      id, url: `${location.origin}${ITEM_PATH}${id}/`, title: title.slice(0, 180), text: text.slice(0, 6000),
      description: description.text, descriptionSource: description.source, descriptionComplete: description.complete,
      price: price.value, priceLabel: price.label, image: image?.src || "", location: "",
      capturedAt: new Date().toISOString(), specs: DealLens.extractSpecs(`${title} ${text}`), category: DealLens.classifyCategory(`${title} ${text}`)
    };
  }

  function applyBadge(container, listing, analysis) {
    if (!container || dismissed.has(listing.id)) return;
    let badge = container.querySelector(".deallens-badge");
    if (badge && badge.dataset.id !== listing.id) { badge.remove(); badge = null; }
    if (!badge) {
      badge = document.createElement("button");
      badge.type = "button";
      badge.dataset.deallensUi = "true";
      const value = document.createElement("span"); value.className = "deallens-badge-value";
      const status = document.createElement("span"); status.className = "deallens-badge-status";
      badge.append(value, status);
      badge.addEventListener("click", event => {
        event.preventDefault(); event.stopPropagation();
        runtimeMessage({ type: "DEALLENS_OPEN_DETAILS", listingId: badge.dataset.id }).catch(automaticError);
      });
    }
    const view = DealBreakerScoreView.presentation(analysis);
    const className = `deallens-badge deallens-score-${view.tone}`;
    if (badge.className !== className) badge.className = className;
    badge.dataset.id = listing.id;
    badge.dataset.revision = String(scoreRevision);
    if (badge.querySelector(".deallens-badge-value").textContent !== view.label) badge.querySelector(".deallens-badge-value").textContent = view.label;
    if (badge.querySelector(".deallens-badge-status").textContent !== (view.statusLabel || "")) badge.querySelector(".deallens-badge-status").textContent = view.statusLabel || "";
    badge.title = `${view.title} · Click for details`;
    badge.setAttribute("aria-label", `${view.label}${view.statusLabel ? `, ${view.statusLabel}` : ""}. Open Deal Breaker details for ${listing.title}`);
    if (!badge.isConnected) { if (getComputedStyle(container).position === "static") container.style.position = "relative"; container.appendChild(badge); }
  }

  function repaint() {
    resetDomCache();
    document.querySelectorAll(".deallens-badge").forEach(badge => {
      if (!scores[badge.dataset.id] || dismissed.has(badge.dataset.id)) badge.remove();
    });
    const painted = new Set();
    document.querySelectorAll(ITEM_SELECTOR).forEach(anchor => {
      const id = itemId(anchor.href);
      if (scores[id] && !dismissed.has(id) && visible(anchor)) {
        const container = listingContainer(anchor);
        if ([...painted].some(existing => existing.contains(container) || container.contains(existing))) return;
        applyBadge(container, { id, title: clean(listingText(anchor)) }, scores[id]);
        painted.add(container);
      }
    });
  }

  function acceptScores(message) {
    if (!Number.isFinite(message.revision) || message.revision < scoreRevision) return;
    scoreRevision = message.revision;
    scores = message.scores || {};
    for (const id of fingerprints.keys()) if (!scores[id]) fingerprints.delete(id);
    if (message.dismissed) dismissed = new Set(message.dismissed);
    if (message.settings) liveEnabled = message.settings.liveAnalysis !== false;
    repaint();
  }

  const fingerprint = DealLensScan.listingFingerprint;
  async function performScan(force = false) {
    if (disposed) throw new Error("Refresh this Marketplace tab after updating Deal Breaker.");
    const pageKey = DealLensScan.marketplacePageKey(location.href);
    const isDetail = Boolean(itemId(location.pathname));
    // Opened listings are enriched automatically. Expanding only the exact
    // description section makes the follow-up scan rerate the same saved item.
    if (isDetail && DealBreakerDescription.expand(document)) await new Promise(resolve => setTimeout(resolve, 450));
    if (disposed || pageKey !== DealLensScan.marketplacePageKey(location.href)) return { found: 0, navigated: true };
    resetDomCache();
    ensureScanControl();
    const anchors = new Map();
    if (!isDetail) document.querySelectorAll(ITEM_SELECTOR).forEach(anchor => {
      const id = itemId(anchor.href);
      if (id && !anchors.has(id) && visible(anchor)) anchors.set(id, anchor);
    });
    const listings = [...anchors.values()].map(extractListing).filter(Boolean);
    const detail = isDetail ? extractDetailListing() : null;
    if (detail) {
      const index = listings.findIndex(item => item.id === detail.id);
      if (index < 0) listings.unshift(detail); else listings[index] = detail;
    }
    if (!listings.length && (!force || isDetail)) {
      showStatus(isDetail ? "Waiting for this listing to finish loading…" : "No products visible — scroll or open search results");
      return { found: 0, ignoredEmpty: true };
    }
    const visibleIds = listings.map(item => item.id).sort().join(",");
    const extracted = listings.filter(item => !dismissed.has(item.id) && (force || fingerprints.get(item.id) !== fingerprint(item)));
    repaint();
    if (!force && !extracted.length && lastPageKey === pageKey && lastVisibleIds === visibleIds) return { found: listings.length, analyzed: 0, newCount: 0 };
    extracted.forEach(item => { if (!scores[item.id] && anchors.has(item.id)) applyBadge(listingContainer(anchors.get(item.id)), item); });
    showStatus("Scanning loaded products…", "scanning");
    const saved = await DealLensScan.withTimeout(runtimeMessage({
      type: "DEALLENS_RESULTS", listings: extracted, visibleIds: listings.map(item => item.id),
      pageUrl: location.href, pageKey, manual: force, preserveCurrent: isDetail
    }), 15000, "Storage did not respond — click Scan to retry.");
    if (disposed) return { found: 0 };
    // Commit deduplication only AFTER the background confirms persistence.
    extracted.forEach(item => fingerprints.set(item.id, fingerprint(item)));
    lastPageKey = pageKey;
    lastVisibleIds = visibleIds;
    acceptScores(saved);
    if (pageKey === DealLensScan.marketplacePageKey(location.href)) showStatus(detail?.descriptionComplete
      ? `Description captured · ${detail.description.length} characters`
      : isDetail && detail?.description?.length ? `Description preview captured · ${detail.description.length} characters` : isDetail ? "Description unavailable · wait for the page to load, then scan again" : `${listings.length} card previews · open a listing for its description`);
    return { found: listings.length, analyzed: extracted.length, newCount: saved.newCount || 0, saved: saved.saved || 0,
      descriptionComplete: detail?.descriptionComplete === true, descriptionLength: detail?.description?.length || 0, storageRecovered: saved.storageRecovered === true };
  }
  const scanPage = DealLensScan.createScanQueue(performScan);

  function ensureScanControl() {
    if (document.querySelector("#deallens-scan-control") || !document.body || disposed) return;
    const control = document.createElement("div");
    control.id = "deallens-scan-control"; control.dataset.deallensUi = "true";
    control.innerHTML = '<button type="button"><span>◎</span> Scan with Deal Breaker</button><small>Ready</small>';
    const button = control.querySelector("button");
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await scanPage(true); } catch (error) { automaticError(error); } finally { button.disabled = false; }
    });
    document.body.appendChild(control);
  }

  function scheduleScan() {
    if (disposed) return;
    scheduledAt ||= Date.now();
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      scheduledAt = 0;
      if (disposed) return;
      if (liveEnabled) scanPage(false).catch(automaticError);
      else repaint();
    }, Math.max(0, Math.min(650, 1800 - (Date.now() - scheduledAt))));
  }

  function onMessage(message, sender, sendResponse) {
    if (disposed) return false;
    if (message?.type === "DEALLENS_PING") { sendResponse({ ready: true, version }); return false; }
    if (message?.type === "DEALLENS_SCAN") { scanPage(true).then(sendResponse).catch(error => sendResponse({ error: error.message })); return true; }
    if (message?.type === "DEALLENS_LIVE") { liveEnabled = Boolean(message.enabled); if (liveEnabled) scheduleScan(); sendResponse({ enabled: liveEnabled }); }
    if (message?.type === "DEALLENS_SCORES") { acceptScores(message); sendResponse({ updated: true, revision: scoreRevision }); }
    return false;
  }
  globalThis.__dealBreakerScanner = { dispose, scanPage };
  chrome.runtime.onMessage.addListener(onMessage);
  observer = new MutationObserver(mutations => {
    if (DealLensScan.hasMarketplaceMutation(mutations)) scheduleScan();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["href"] });
  window.addEventListener("popstate", scheduleScan);
  window.addEventListener("pageshow", scheduleScan);
  ensureScanControl();
  runtimeMessage({ type: "DEALLENS_GET_STATE", view: "badges" }).then(current => {
    if (disposed) return;
    acceptScores(current);
    if (liveEnabled) later(() => scanPage(false).catch(automaticError), 900);
  }).catch(automaticError);
})();
