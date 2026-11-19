(function initSidePanel() {
  "use strict";

  const DEFAULT_SETTINGS = { maxPrice: 30000, minimumScore: 5.5, defaultCosts: 500, keywords: "laptop, phone, console, camera", buyerPriority: "balanced", liveAnalysis: false, theme: "system" };
  let state = { listings: [], currentIds: new Set(), currentScan: null, currentStatus: null, watchlist: new Set(), dismissed: new Set(), preferenceModel: { weights: {}, feedbackCount: 0 }, settings: DEFAULT_SETTINGS };

  const $ = selector => document.querySelector(selector);
  const money = value => Number.isFinite(value) ? `₱${Math.round(value).toLocaleString("en-PH")}` : "—";
  const rating = value => Number.isFinite(Number(value)) ? Number(value).toFixed(1) : "—";
  const componentRating = value => Number.isFinite(Number(value)) ? (Number(value) / 10).toFixed(1) : "—";
  const dealStatusLabel = status => ({
    new: "New", watching: "Watching", contacted: "Contacted", meetup: "Meetup scheduled",
    inspected: "Inspected", purchased: "Purchased", passed: "Passed", sold: "Sold", rejected: "Rejected"
  }[status] || "New");
  const escapeHtml = value => String(value ?? "").replace(/[&<>'"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
  let loadTimer = null;
  let loadQueue = Promise.resolve();
  let loadRequest = 0;
  let stateRevision = -1;
  let settingsDirty = false;
  let detailId = null;
  let detailFingerprint = "";
  let scanRunning = false;
  let toastTimer = null;

  function listen(element, eventName, handler) {
    element.addEventListener(eventName, event => {
      try { Promise.resolve(handler(event)).catch(error => showToast(error?.message || "This action could not finish. Please try again.")); }
      catch (error) { showToast(error?.message || "This action could not finish. Please try again."); }
    });
  }

  const evidenceFor = item => JSON.stringify([item.title, item.description || item.text, item.price, item.specs]);
  const detailKey = item => JSON.stringify([item.analysis, item.description, item.text, item.localAiAudit, item.visualAudit]);

  function showToast(message) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 4500);
  }

  function applyTheme(theme = "system") {
    document.documentElement.dataset.theme = ["light", "dark"].includes(theme) ? theme : "system";
  }

  async function mutate(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (!response) throw new Error("Deal Breaker did not respond. Reload the extension and refresh Marketplace.");
    if (response.error) throw new Error(response.error);
    return response;
  }

  async function loadState() {
    const request = ++loadRequest;
    const [stored, tabs] = await Promise.all([
      mutate({ type: "DEALLENS_GET_STATE" }),
      chrome.tabs.query({ active: true, currentWindow: true })
    ]);
    if (request !== loadRequest) return false;
    if (!stored || !Array.isArray(stored.listings) || !Number.isFinite(stored.revision)) throw new Error("Deal Breaker could not load a synchronized snapshot. Reload the extension and refresh Marketplace.");
    if (stored.revision < stateRevision) return false;
    stateRevision = stored.revision;
    const [activeTab] = tabs;
    state.settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
    state.settings.minimumScore = DealLens.normalizeMinimumScore(state.settings.minimumScore);
    applyTheme(state.settings.theme);
    state.watchlist = new Set(stored.watchlist || []);
    state.dismissed = new Set(stored.dismissed || []);
    state.preferenceModel = stored.preferenceModel || { weights: {}, feedbackCount: 0 };
    state.currentScan = DealLensStorage.scanForTab(stored.currentScans, activeTab?.id);
    state.currentStatus = DealLensStorage.statusForTab(stored.scanStatuses, activeTab?.id);
    const activePageKey = DealLensScan.marketplacePageKey(activeTab?.url || "");
    const viewingItem = activePageKey.startsWith("/marketplace/item/");
    const scanMatchesPage = viewingItem || state.currentScan?.pageKey === activePageKey;
    state.currentIds = new Set(scanMatchesPage ? state.currentScan?.ids || [] : []);
    state.listings = stored.listings;
    render();
    fillSettings();
    syncOpenDetails();
    if (!scanRunning && scanMatchesPage && state.currentStatus) {
      const when = new Date(state.currentStatus.scannedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      setScanStatus(state.currentStatus.found ? "success" : "idle", state.currentStatus.found
        ? `Found ${state.currentStatus.found} visible cards · ${state.currentStatus.newCount} new · ${when}`
        : `Scan finished · no listing cards detected · ${when}`);
    } else if (!scanRunning) setScanStatus("idle", isMarketplaceUrl(activeTab?.url) ? "Ready to scan this Marketplace page" : "Open a Facebook Marketplace page to scan");
    if (stored.selectedId) {
      const selected = state.listings.find(item => item.id === stored.selectedId);
      await chrome.storage.local.remove(["dealLensSelectedId"]);
      if (request !== loadRequest) return false;
      if (selected) showDetails(selected);
    }
    return true;
  }

  function scheduleLoadState() {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => {
      loadQueue = loadQueue.catch(() => {}).then(loadState).catch(error => showToast(error.message));
    }, 120);
  }

  function filteredListings(watchOnly = false) {
    const needle = $("#filterInput")?.value?.trim().toLowerCase() || "";
    let rows = state.listings.filter(item => watchOnly ? state.watchlist.has(item.id) : state.currentIds.has(item.id));
    if (!watchOnly) {
      const scope = $("#scopeSelect")?.value || "current";
      if (scope === "history") rows = [...state.listings];
      if (scope === "pipeline") rows = state.listings.filter(item => ["watching", "contacted", "meetup", "inspected", "purchased"].includes(item.dealStatus));
      if (scope === "promising" || scope === "good") rows = rows.filter(qualifies);
      if (scope === "needs-checks") rows = rows.filter(needsChecks);
      if (scope === "flagged") rows = rows.filter(item => item.analysis?.placeholder?.value || item.analysis?.risk?.score >= 20 || item.analysis?.verdict?.tone === "low");
    }
    if (needle) rows = rows.filter(item => `${item.title} ${item.description || ""} ${item.text} ${item.category}`.toLowerCase().includes(needle));
    const sort = $("#sortSelect")?.value || "match";
    return rows.sort((a, b) => {
      if (sort === "match") return (b.analysis?.matchScore ?? -Infinity) - (a.analysis?.matchScore ?? -Infinity);
      if (sort === "priceLow") return (a.analysis?.priceBait?.effectivePrice ?? a.price ?? Infinity) - (b.analysis?.priceBait?.effectivePrice ?? b.price ?? Infinity);
      if (sort === "newest") return String(b.firstSeenAt).localeCompare(String(a.firstSeenAt));
      if (sort === "profit") return (b.analysis?.expectedProfit ?? -Infinity) - (a.analysis?.expectedProfit ?? -Infinity);
      if (sort === "risk") return (a.analysis?.risk.score ?? 100) - (b.analysis?.risk.score ?? 100);
      return (b.analysis?.score || 0) - (a.analysis?.score || 0);
    });
  }

  function qualifies(item) {
    const a = item.analysis;
    if (typeof a?.criteria?.qualifies === "boolean") return a.criteria.qualifies;
    return a?.scoreStatus === "valued" && !a.placeholder?.value && a.score >= state.settings.minimumScore &&
      a.expectedProfit > 0 && a.criteria?.withinBudget !== false && a.criteria?.keywordMatch !== false &&
      !["High risk", "Repair risk", "Overpriced", "Low margin"].includes(a.verdict?.label);
  }

  function needsChecks(item) {
    return !item.descriptionComplete || ["hard-pass", "repair-risk", "needs-price", "title-estimate", "title-weak", "needs-details", "needs-comps", "needs-condition"].includes(item.analysis?.verdict?.code);
  }

  function priceMarkup(item) {
    const price = item.analysis?.priceBait;
    const effective = price?.effectivePrice ?? item.price;
    const changed = Number.isFinite(price?.descriptionPrice) && price.descriptionPrice !== price.displayedPrice;
    return `${changed && Number.isFinite(price.displayedPrice) ? `<s class="old-price">${money(price.displayedPrice)}</s> ` : ""}${money(effective)}${changed ? '<span class="price-source">in description</span>' : ""}`;
  }

  function criteriaMarkup(analysis) {
    if (analysis.criteria?.withinBudget === false) return '<span class="flag warn">Over your budget</span>';
    if (analysis.criteria?.keywordMatch === false) return '<span class="flag">Outside your interests</span>';
    if (analysis.criteria?.meetsMinimumScore === false) return `<span class="flag">Below your ${rating(state.settings.minimumScore)} minimum</span>`;
    return "";
  }

  function card(item) {
    const analysis = item.analysis;
    if (!analysis) return "";
    const scoreView = DealBreakerScoreView.presentation(analysis);
    const scoreClass = scoreView.tone === "high" ? "" : scoreView.tone;
    const flags = [
      `<span class="flag">${escapeHtml(analysis.evidence?.label || (item.descriptionComplete ? "Some evidence" : "Limited evidence"))}</span>`,
      `<span class="flag fit-flag" title="Personalized ranking score, not a probability">${escapeHtml(analysis.buyerPriorityLabel || "Personal fit")} · ${Math.round((analysis.matchScore ?? 5) * 10)}/100</span>`,
      criteriaMarkup(analysis),
      item.localAiAudit ? '<span class="flag ai">AI audited</span>' : "",
      item.visualAudit ? '<span class="flag ai">Visual audit</span>' : "",
      item.dealStatus && item.dealStatus !== "new" ? `<span class="flag">${escapeHtml(dealStatusLabel(item.dealStatus))}</span>` : ""
    ].join("");
    return `
      <article class="listing-card" data-id="${escapeHtml(item.id)}" role="button" tabindex="0" aria-label="Open details for ${escapeHtml(item.title)}">
        <div class="listing-top">
          ${item.image ? `<img class="listing-image" src="${escapeHtml(item.image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '<div class="listing-image" aria-hidden="true"></div>'}
          <div><div class="listing-title">${escapeHtml(item.title)}</div><div class="listing-meta">${escapeHtml(item.location || analysis.category)}</div><div class="listing-price">${priceMarkup(item)}</div></div>
          <div class="score-bubble ${scoreClass}" title="${escapeHtml(scoreView.title)}" aria-label="${escapeHtml(scoreView.label)}${analysis.placeholder.value ? "" : " out of 10"}">${escapeHtml(scoreView.label)}</div>
        </div>
        <div class="listing-verdict ${scoreClass}"><strong>${escapeHtml(scoreView.statusLabel || analysis.verdict?.label || "Needs checks")}</strong><span>${escapeHtml(scoreView.reason || analysis.verdict?.reason || "Open details to review the available evidence.")}</span></div>
        ${Number.isFinite(analysis.expectedProfit) && !analysis.placeholder.value ? `<p class="card-estimate">Estimated net <strong>${money(analysis.expectedProfit)}</strong><span>Costs included · asking-price estimate</span></p>` : ""}
        <div class="flag-row">${flags}</div>
        <div class="card-actions">
          <button data-action="details">Details</button>
          <button data-action="watch" aria-pressed="${state.watchlist.has(item.id)}">${state.watchlist.has(item.id) ? "Saved" : "Save"}</button>
          <button data-action="dismiss">Remove</button>
        </div>
      </article>`;
  }

  function render() {
    const rows = filteredListings(false);
    const currentRows = state.listings.filter(item => state.currentIds.has(item.id));
    const promisingRows = currentRows.filter(qualifies);
    reconcileCards($("#listingList"), rows);
    $("#emptyState").style.display = rows.length ? "none" : "block";
    const hasCurrent = currentRows.length > 0;
    const hasHistory = state.listings.length > 0;
    const hasFilter = $("#filterInput").value.trim() || $("#scopeSelect").value !== "current";
    $("#emptyTitle").textContent = hasFilter && hasHistory ? "No listings match this view" : hasCurrent ? "No listings in this view" : hasHistory ? "Scan this Marketplace page" : "No listings scanned yet";
    $("#emptyMessage").textContent = hasFilter && hasHistory ? "Clear the text filter or choose All on this page. Qualifying deals must meet your budget, keywords and minimum score, with an estimated positive margin." : hasHistory ? "Your older scans are still available under All local history." : "Only Marketplace listings loaded in your browser are read. Open a listing to capture its full description.";
    const watches = filteredListings(true);
    reconcileCards($("#watchlistList"), watches);
    $("#watchEmpty").style.display = watches.length ? "none" : "block";
    $("#totalCount").textContent = currentRows.length;
    $("#dealCount").textContent = promisingRows.length;
    $("#riskCount").textContent = currentRows.filter(needsChecks).length;
    $("#dismissedCount").textContent = state.dismissed.size;
    $("#learningStatus").textContent = state.preferenceModel.feedbackCount ? `Learned from ${state.preferenceModel.feedbackCount} decision${state.preferenceModel.feedbackCount === 1 ? "" : "s"}` : "No feedback yet";
    $("#scanHeadline").textContent = hasCurrent ? `${currentRows.length} listings scanned` : "Find your next deal";
    $("#scanDetail").textContent = hasCurrent ? `${promisingRows.length} meet your current deal criteria` : "Choose what matters, then scan visible Marketplace listings.";
    renderBusinessSummary();
  }

  function outcomeGroupsMarkup(title, rows) {
    const sorted = (rows || []).filter(row => row.label !== "Not recorded" && row.label !== "Unknown purchase price").slice(0, 8);
    if (!sorted.length) return "";
    return `<article class="business-card"><h3>${escapeHtml(title)}</h3>${sorted.length ? `<table class="business-table"><thead><tr><th>Group</th><th>Sales</th><th>Avg profit</th><th>Avg days</th></tr></thead><tbody>${sorted.map(row => `<tr><td>${escapeHtml(row.label)}<br><small>${row.sampleSize === 1 ? "Early signal · one sale" : `Based on ${row.sampleSize} completed sales`}</small></td><td>${row.sampleSize}</td><td>${money(row.averageProfit)}</td><td>${row.averageDaysToSell === null ? "—" : `${row.averageDaysToSell.toFixed(1)} d`}</td></tr>`).join("")}</tbody></table>` : "<p>No completed sales in this group yet. Record a sold listing with actual costs and proceeds to build evidence.</p>"}</article>`;
  }

  function renderBusinessSummary() {
    const root = $("#businessSummary");
    if (!root || !globalThis.DealBreakerBusiness) return;
    const summary = DealBreakerBusiness.summarize(state.listings);
    if (!summary.salesCount && !summary.incompleteSoldCount) {
      root.innerHTML = '<article class="business-card results-empty"><div class="radar-icon" aria-hidden="true">↗</div><h3>Your first flip starts here</h3><p>When you sell a saved listing, record the paid price, actual costs, resale price, and time to sell. Deal Breaker will summarize your real results here.</p></article>';
      return;
    }
    root.innerHTML = `
      <article class="business-card"><h3>Realized results</h3><p>Only sold listings with complete actual prices and costs count as completed results.</p>
        <div class="business-metrics"><article><strong>${summary.salesCount}</strong><span>complete sales</span></article><article><strong>${money(summary.totalProfit)}</strong><span>realized net profit</span></article><article><strong>${money(summary.averageProfit)}</strong><span>average profit / sale</span></article><article><strong>${summary.overallRoi === null ? "—" : `${summary.overallRoi.toFixed(1)}%`}</strong><span>ROI on recorded total cost</span></article><article><strong>${summary.averageDaysToSell === null ? "—" : `${summary.averageDaysToSell.toFixed(1)} days`}</strong><span>average days to sell</span></article><article><strong>${summary.incompleteSoldCount}</strong><span>sold records missing actuals</span></article></div>
      </article>
      ${outcomeGroupsMarkup("Results by laptop model", summary.byModel)}
      ${outcomeGroupsMarkup("Results by CPU", summary.byCpu)}
      ${outcomeGroupsMarkup("Results by RAM", summary.byRam)}
      ${outcomeGroupsMarkup("Results by storage", summary.byStorage)}
      ${outcomeGroupsMarkup("Results by purchase-price range", summary.byPurchaseBand)}
      <p class="fine-print">These are your recorded outcomes, not general market claims. Groups show their sample counts; one sale is only an early signal. Marketplace comparables remain asking prices, not confirmed sales.</p>`;
  }

  function reconcileCards(container, rows) {
    const existing = new Map([...container.children].map(node => [node.dataset.id, node]));
    rows.forEach((item, index) => {
      const markup = card(item);
      let node = existing.get(item.id);
      existing.delete(item.id);
      if (!node || node.__markup !== markup) {
        const template = document.createElement("template");
        template.innerHTML = markup.trim();
        const replacement = template.content.firstElementChild;
        if (!replacement) return;
        const focused = node?.contains(document.activeElement) ? document.activeElement : null;
        const action = focused?.dataset?.action;
        if (node) node.replaceWith(replacement);
        node = replacement;
        node.__markup = markup;
        if (focused) (action ? node.querySelector(`[data-action="${action}"]`) : node)?.focus({ preventScroll: true });
      }
      if (container.children[index] !== node) container.insertBefore(node, container.children[index] || null);
    });
    existing.forEach(node => node.remove());
  }

  function bindCardActions(container) {
    listen(container, "click", event => {
      const cardElement = event.target.closest(".listing-card");
      const item = state.listings.find(row => row.id === cardElement?.dataset.id);
      if (!item) return;
      const button = event.target.closest("button");
      if (button) {
        const action = button.dataset.action;
        if (action === "details") return showDetails(item);
        if (action === "similar") return findSimilar(item);
        if (action === "negotiate") return negotiate(item);
        if (action === "watch") return toggleWatch(item.id);
        if (action === "dismiss") return dismissListing(item);
      } else showDetails(item);
    });
    listen(container, "keydown", event => {
      if (!event.target.matches(".listing-card") || !["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      const item = state.listings.find(row => row.id === event.target.dataset.id);
      if (item) showDetails(item);
    });
  }

  function messageFor(item) {
    const analysis = item.analysis;
    const specs = Object.values(analysis.specs || {}).filter(Boolean).join(", ");
    if (analysis.placeholder.value) return `Hi! What is the actual cash price for the ${item.title}? Is it still available? Please confirm the exact model, specifications${specs ? ` (${specs})` : ""}, condition, and any defects. Thank you.`;
    const offer = analysis.suggestedOffer ? ` I can offer ${money(analysis.suggestedOffer)} cash after testing` : " What is your best cash price";
    return `Hi! Is the ${item.title} still available?${offer}? Could you confirm its exact model/specifications, condition, included accessories, and any defects or repairs? Thank you.`;
  }

  async function negotiate(item) {
    await navigator.clipboard.writeText(messageFor(item));
    await chrome.tabs.create({ url: item.url });
    showToast("Offer copied — open Messenger and paste it");
  }

  function checklistFor(category) {
    const common = ["Confirm the serial/model number matches the listing", "Test all included accessories and ports", "Check proof of ownership before payment"];
    const categoryItems = {
      Laptop: ["Run a battery-health report", "Check keyboard, screen, Wi-Fi, webcam, and charger", "Verify CPU, RAM, storage, and GPU in system settings"],
      Phone: ["Check IMEI and account/activation locks", "Test cameras, speakers, charging, signal, and battery health", "Inspect the screen and frame for replacement parts"],
      Console: ["Test a game, controller, network connection, and disc drive", "Check account locks and included cables", "Listen for overheating or unusual fan noise"],
      Camera: ["Check shutter count and sensor condition", "Test autofocus, controls, card slot, flash, and battery", "Inspect lens glass for fungus or haze"]
    };
    return [...(categoryItems[category] || ["Test every major function before paying"]), ...common];
  }

  function aiAuditMarkup(audit) {
    if (!audit) return '<p class="ai-empty">No local AI audit has been run for this listing.</p>';
    const defects = audit.defects.length
      ? `<ul>${audit.defects.map(defect => `<li><strong>${escapeHtml(defect.label)}</strong>: “${escapeHtml(defect.evidence)}” <span class="flag">${escapeHtml(defect.repairCategory)}</span></li>`).join("")}</ul>`
      : "<p>No text-supported defects were identified.</p>";
    return `
      <div class="ai-verdict"><strong>${escapeHtml(audit.summary)}</strong><span>AI interpretation of seller text, not a verified inspection</span></div>
      <p><strong>Advisory liquidity:</strong> ${escapeHtml(audit.liquidityTier)} — ${escapeHtml(audit.liquidityReason || "No reliable reason provided")}</p>
      <h5>Evidence-backed defect signals</h5>${defects}
      ${audit.detectedSpecs.length ? `<h5>AI specification suggestions · review before saving</h5><ul>${audit.detectedSpecs.map(spec => `<li><strong>${escapeHtml(spec.field)}:</strong> ${escapeHtml(spec.value)} ${spec.evidence ? `— evidence: “${escapeHtml(spec.evidence)}”` : "— no quoted evidence; verify"} <span class="flag">${spec.confidence >= 0.75 ? "strong text support" : "verify"} · ${Math.round(spec.confidence * 100)}%</span></li>`).join("")}</ul>` : ""}
      ${audit.contradictions.length ? `<h5>Possible contradictions</h5><ul>${audit.contradictions.map(value => `<li>${escapeHtml(value)}</li>`).join("")}</ul>` : ""}
      ${audit.sellerQuestions.length ? `<h5>Questions to verify</h5><ul>${audit.sellerQuestions.map(value => `<li>${escapeHtml(value)}</li>`).join("")}</ul>` : ""}
      <p class="fine-print">Audited locally ${new Date(audit.auditedAt).toLocaleString()}. The bounded AI score adjustment is shown above; repair costs and reference values remain unchanged.</p>`;
  }

  function visualAuditMarkup(audit) {
    if (!audit) return '<p class="ai-empty">No cloud visual audit has been run. Selected images are sent only when you click Audit visuals.</p>';
    const defects = audit.possibleDefects?.length
      ? audit.possibleDefects.map(defect => `<label class="visual-finding"><input type="checkbox" data-visual-id="${escapeHtml(defect.id)}" ${defect.confirmed ? "checked" : ""}><span><strong>Possible: ${escapeHtml(defect.label)}</strong><br>${escapeHtml(defect.evidence)}${defect.suggestedCost ? ` · suggested reserve ${money(defect.suggestedCost)}` : ""}</span></label>`).join("")
      : "<p>No image-supported possible defects were returned.</p>";
    return `<div class="ai-verdict"><strong>${escapeHtml(audit.summary)}</strong><span>Visual condition ${componentRating(audit.visualConditionScore)}/10</span></div>${defects}${audit.hardwareFlags?.length ? `<h5>Hardware flags</h5><ul>${audit.hardwareFlags.map(value => `<li>${escapeHtml(value)}</li>`).join("")}</ul>` : ""}<p class="fine-print">Unchecked findings do not affect costs or scores. Confirm only what you can verify from the original photos or in person.</p>`;
  }

  function detailScoreMarkup(item) {
    const a = item.analysis;
    const view = DealBreakerScoreView.presentation(a);
    return `<div class="score-bubble ${view.tone === "high" ? "" : view.tone}" title="${escapeHtml(view.title)}">${escapeHtml(view.label)}</div><div><h3>${escapeHtml(item.title)}</h3><p class="listing-meta">${escapeHtml(a.category)} · ${priceMarkup(item)}</p><p class="detail-verdict">${escapeHtml(view.statusLabel || a.verdict?.label || "Needs checks")}</p><p class="listing-meta">${escapeHtml(a.evidence?.label || "Limited evidence")} · ${a.scoreEngine === "hybrid-ai" ? "Local AI + rules" : "Local rules"}</p></div>`;
  }

  function syncOpenDetails() {
    if (!$("#detailDialog").open || !detailId) return;
    const item = state.listings.find(row => row.id === detailId);
    if (!item) {
      $("#detailDialog").close();
      detailId = null;
      return;
    }
    if (detailKey(item) === detailFingerprint) return;
    $("#detailContent .detail-score").innerHTML = detailScoreMarkup(item);
    $("#detailContent .recommendation strong").textContent = item.analysis.verdict?.reason || item.analysis.recommendation;
    $("#detailContent .recommendation span").textContent = item.analysis.verdict?.nextStep || "Verify condition and ownership before paying.";
    $("#detailRefreshNotice").hidden = false;
    $("#detailRefreshNotice").style.removeProperty("display");
  }

  function showDetails(item) {
    detailId = item.id;
    detailFingerprint = detailKey(item);
    const a = item.analysis;
    const actual = DealBreakerBusiness.actualOutcome(item);
    const specs = Object.entries(a.specs || {}).map(([key, value]) => `<span class="flag">${escapeHtml(key)}: ${escapeHtml(value)}</span>`).join("") || '<span class="flag">No specifications detected</span>';
    $("#detailContent").innerHTML = `
      <div class="detail-score">${detailScoreMarkup(item)}</div>
      <div id="detailRefreshNotice" class="price-alert" hidden style="display:none"><p>The score above is current. Saved listing details changed while this window was open; your edits are still here.</p><button id="refreshDetails">Reload details (discards unsaved edits)</button></div>
      <div class="recommendation"><strong>${escapeHtml(a.verdict?.reason || a.recommendation)}</strong><span>${escapeHtml(a.verdict?.nextStep || "Verify condition and ownership before paying.")}</span></div>
      <div class="detail-quick-actions"><button id="openListing" class="primary-button secondary">${item.descriptionComplete ? "Open Marketplace listing" : "Open listing for full details"}</button><button id="detailsSimilar" class="primary-button secondary">Find comparable listings</button></div>
      ${a.priceBait.descriptionPrice && a.priceBait.descriptionPrice !== a.priceBait.displayedPrice ? `<div class="price-alert"><strong>${a.priceBait.detected ? "Possible price bait" : "Description price override"}</strong><span>Displayed ${money(a.priceBait.displayedPrice)} · description ${money(a.priceBait.descriptionPrice)}. Calculations use the explicitly stated price.</span></div>` : ""}
      <div class="metric-row"><div><strong>${money(a.referenceValue)}</strong><span>${a.referenceSource === "manual" ? "Manual reference" : "Comparable reference"}</span></div><div><strong>${money(a.priceBait.effectivePrice)}</strong><span>Effective buy price</span></div><div><strong>${money(a.repairReserve)}</strong><span>${a.repairReserveSource === "manual" ? "Manual repair" : "Suggested repair reserve"}</span></div><div><strong>${money(a.expectedProfit)}</strong><span>Projected net</span></div><div><strong>${a.roi === null ? "—" : `${a.roi.toFixed(1)}%`}</strong><span>Projected ROI</span></div></div>
      <p class="fine-print">${a.scoreMethod === "title-estimate" ? "Title estimate: this preliminary rating uses only the visible card. Opening the listing automatically reads its description and reruns the full formula." : a.scoreStatus === "provisional" ? "Price value is not established yet. This cautious score reflects only available listing evidence—not confirmed profit." : "Resale and profit use asking-price comparisons or your manual estimate, not completed sales."}</p>
      <details class="detail-section" open><summary>Why this score · calculation breakdown</summary><div class="component-grid">${Object.entries(a.components).map(([name, value]) => `<div><span>${escapeHtml(name)}</span><strong>${value === null ? "—" : componentRating(value)}</strong></div>`).join("")}</div><ul>${a.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join("")}</ul><h4>Evidence by factor</h4><dl class="factor-list">${Object.entries(a.ratingFactors || {}).map(([name, value]) => `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl><p class="fine-print">Personal fit ${rating(a.matchScore)}/10 is separate from financial value. ${(a.criteria?.reasons || []).map(escapeHtml).join(" · ")}</p></details>
      ${a.evidenceSnippets.length ? `<div class="detail-section"><h4>Exact seller wording that triggered checks</h4>${a.evidenceSnippets.map(value => `<blockquote>${escapeHtml(value)}</blockquote>`).join("")}</div>` : ""}
      <details class="detail-section" ${item.descriptionComplete ? "" : "open"}><summary>Listing details · ${item.descriptionComplete ? "captured and rerated" : item.description ? "preview captured" : "title/card estimate"}</summary><p class="seller-description">${escapeHtml(item.description || item.text || "No description captured yet.")}</p>${item.descriptionComplete ? '<p class="fine-print">Captured seller text is a claim, not proof of condition or ownership.</p>' : '<p class="fine-print">Open this listing and wait briefly. Deal Breaker automatically expands the description and rerates the item; Scan remains available as a manual retry.</p>'}</details>
      <div class="detail-section"><h4>Condition · ${componentRating(a.condition.score)}/10</h4><p><strong>${escapeHtml(a.condition.label)}</strong></p><ul>${a.condition.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join("")}</ul></div>
      <div class="detail-section"><h4>Scam and red-flag check · ${componentRating(a.risk.score)}/10 risk</h4>${a.risk.reasons.length ? `<ul>${a.risk.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>` : "<p>No explicit text-based red flags detected. Still verify ownership and inspect before paying.</p>"}</div>
      <details class="detail-section"><summary>Resale liquidity · ${componentRating(a.liquidity.score)}/10</summary><p><strong>${escapeHtml(a.liquidity.label)}</strong></p>${a.liquidity.reasons.length ? `<ul>${a.liquidity.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>` : "<p>Not enough model-specific evidence for a stronger liquidity classification.</p>"}<p class="fine-print">A category-based assumption, not a measured time-to-sale prediction.</p></details>
      <div class="detail-section"><h4>Detected specifications</h4><div class="flag-row">${specs}</div></div>
      ${a.categoryAudit.notes.length ? `<div class="detail-section"><h4>Category checks</h4><ul>${a.categoryAudit.notes.map(note => `<li>${escapeHtml(note)}</li>`).join("")}</ul></div>` : ""}
      ${a.repairSignals.length ? `<div class="detail-section"><h4>Suggested repair reserves</h4><ul>${a.repairSignals.map(signal => `<li>${escapeHtml(signal.label)}: ${money(signal.low)}–${money(signal.high)} (using ${money(signal.suggested)} until edited) · “${escapeHtml(signal.evidence)}”</li>`).join("")}</ul></div>` : ""}
      <div class="detail-section"><h4>Comparable asking-price evidence</h4><p>${a.trend.sufficient ? `${money(a.trend.low)} – ${money(a.trend.high)} from ${a.trend.count} locally scanned asking prices (${a.trend.exactCount} exact-spec matches; ${escapeHtml(a.trend.quality)} evidence).` : `${a.trend.count} usable asking-price comparable${a.trend.count === 1 ? "" : "s"}; at least ${DealLens.MIN_COMPARABLES} are required before Deal Breaker displays a market range. Scan more exact-model results.`}${a.trend.rejectedCount ? ` ${a.trend.rejectedCount} price outlier${a.trend.rejectedCount === 1 ? " was" : "s were"} excluded.` : ""}</p><p class="fine-print">These are listing asks, not completed sale prices. Capture age: ${a.trend.oldestDataAgeDays === null ? "unknown" : `oldest comparable scanned ${a.trend.oldestDataAgeDays} days ago`}. Confidence describes evidence coverage, not sale accuracy.</p>${Object.keys(a.trend.exclusionCounts).length ? `<p class="fine-print">Excluded from comparisons: ${Object.entries(a.trend.exclusionCounts).map(([reason, count]) => `${count} ${escapeHtml(reason)}`).join(" · ")}</p>` : ""}</div>
      <details class="detail-section ai-section"><summary>Local AI text audit <span class="local-pill">On-device</span></summary>
        <div id="aiAuditStatus" class="ai-status">Checking Chrome built-in AI availability…</div>
        <div id="aiAuditResult">${aiAuditMarkup(item.localAiAudit)}</div>
        <button id="runAiAudit" class="primary-button" disabled>${item.localAiAudit ? "Run audit again" : "Run local text audit"}</button>
        <p class="fine-print">Optional. Listing text stays on this device. Only quoted, text-supported defects can lower the score. AI cannot raise resale value or certify that an item is safe.</p>
      </details>
      <details class="detail-section ai-section"><summary>Optional photo audit <span class="cloud-pill">BYOK cloud</span></summary>
        <p class="warning-copy"><strong>Privacy warning:</strong> photos you choose will be uploaded to Google Gemini for analysis. Your key is kept only in Chrome session storage and is forgotten when Chrome ends. No images are saved by Deal Breaker.</p>
        <div class="edit-grid"><label>Gemini API key<input id="visionApiKey" type="password" autocomplete="off" placeholder="Session only"></label><label>Listing photos / screenshots<input id="visionFiles" type="file" accept="image/*" multiple></label></div>
        <div id="visualAuditResult">${visualAuditMarkup(item.visualAudit)}</div>
        <div class="card-actions"><button id="runVisualAudit">Audit visuals</button><button id="saveVisualConfirmations" ${item.visualAudit ? "" : "disabled"}>Save confirmations</button><button id="forgetVisionKey">Forget key</button></div>
        <div id="visionStatus" class="ai-status">AI findings are advisory until you confirm them.</div>
      </details>
      <div class="detail-section"><h4>Edit valuation and costs</h4><div class="edit-grid">
        <label>Reference value<input id="referencePrice" type="number" min="0" value="${item.manualReferencePrice || ""}" placeholder="${a.trend.median || ""}"></label>
        <label>Repair<input id="repairCost" type="number" min="0" value="${item.repairCost ?? ""}" placeholder="${a.repairReserve || 0}"></label>
        <label>Transport<input id="transportCost" type="number" min="0" value="${item.transportCost ?? ""}" placeholder="${state.settings.defaultCosts}"></label>
      </div><button id="saveEstimate" class="primary-button">Save estimate</button></div>
      <details class="detail-section"><summary>Inspection checklist</summary><ul>${checklistFor(a.category).map(value => `<li>${escapeHtml(value)}</li>`).join("")}</ul></details>
      <div class="detail-section"><h4>Laptop deal log</h4><p class="fine-print">Detected specs are prefilled; edit them if the listing is unclear. Condition notes are your own observations.</p><div class="edit-grid">
        <label>Model<input id="logModel" value="${escapeHtml(item.logModel || a.specs.model || item.title)}"></label>
        <label>CPU<input id="logCpu" value="${escapeHtml(item.logCpu || a.specs.cpu || "")}"></label>
        <label>RAM (GB)<input id="logRam" type="number" min="0" value="${item.logRamGb ?? a.specs.ramGb ?? ""}"></label>
        <label>Storage (GB)<input id="logStorage" type="number" min="0" value="${item.logStorageGb ?? a.specs.storageGb ?? ""}"></label>
        <label>Condition / inspection notes<textarea id="conditionNote" rows="3">${escapeHtml(item.conditionNote || "")}</textarea></label>
        <label>Status<select id="dealStatus"><option value="new">New</option><option value="watching">Watching</option><option value="contacted">Contacted</option><option value="meetup">Meetup scheduled</option><option value="inspected">Inspected</option><option value="purchased">Purchased</option><option value="passed">Passed</option><option value="sold">Sold</option><option value="rejected">Rejected (legacy)</option></select></label>
      </div><button id="saveDealStatus" class="primary-button secondary">Save deal log</button></div>
      <div class="detail-section"><h4>Teach personal Match Score</h4><p class="fine-print">These controls never change financial Deal Score.</p><div class="feedback-grid"><button data-feedback="not-interested">Not interested</button><button data-feedback="too-expensive">Too expensive</button><button data-feedback="wrong-product">Wrong product</button><button data-feedback="bad-condition">Bad condition</button></div></div>
      <div class="detail-section"><h4>Record your outcome</h4><div class="edit-grid">
        <label>Paid price<input id="actualPurchase" type="number" min="0" value="${item.actualPurchasePrice ?? ""}"></label>
        <label>Resale price<input id="actualResale" type="number" min="0" value="${item.actualResalePrice ?? ""}"></label>
        <label>Actual repair cost<input id="actualRepair" type="number" min="0" value="${item.actualRepairCost ?? ""}" placeholder="Enter 0 if none"></label>
        <label>Actual transport / prep<input id="actualTransport" type="number" min="0" value="${item.actualTransportCost ?? ""}" placeholder="Enter 0 if none"></label>
        <label>Days to sell<input id="daysToSell" type="number" min="0" value="${item.daysToSell ?? ""}"></label>
      </div><button id="saveOutcome" class="primary-button secondary">Save actual results</button>${actual ? `<p>Actual total cost: <strong>${money(actual.totalCost)}</strong> · realized profit: <strong>${money(actual.profit)}</strong> · ROI: <strong>${actual.roi === null ? "—" : `${actual.roi.toFixed(1)}%`}</strong></p>${Number.isFinite(a.expectedProfit) ? `<p class="fine-print">Estimate difference: actual profit is ${money(actual.profit - a.expectedProfit)} ${actual.profit >= a.expectedProfit ? "above" : "below"} the earlier projected profit.</p>` : ""}` : '<p class="fine-print">Profit stays blank until purchase, repair, transport, and resale amounts are all recorded. Enter 0 for a cost you confirmed was zero.</p>'}</div>
      <div class="detail-section"><h4>Suggested negotiation message</h4><div class="message-box">${escapeHtml(messageFor(item))}</div><div class="card-actions"><button id="negotiateNow">Copy offer & open listing</button><button id="copyMessage">Copy only</button></div></div>
      <p class="fine-print">Scores are estimates. Inspect the item, verify ownership and serial details, and do not pay before you are satisfied.</p>`;
    const latestItem = () => state.listings.find(row => row.id === item.id) || item;
    listen($("#openListing"), "click", () => chrome.tabs.create({ url: latestItem().url }));
    listen($("#detailsSimilar"), "click", () => findSimilar(latestItem()));
    listen($("#refreshDetails"), "click", () => showDetails(latestItem()));
    listen($("#copyMessage"), "click", async () => { await navigator.clipboard.writeText(messageFor(latestItem())); showToast("Message copied"); });
    listen($("#negotiateNow"), "click", () => negotiate(latestItem()));
    listen($("#runAiAudit"), "click", () => runLocalAiAudit(latestItem()));
    listen($("#runVisualAudit"), "click", () => runVisualAudit(latestItem()));
    listen($("#saveVisualConfirmations"), "click", () => saveVisualConfirmations(latestItem()));
    listen($("#forgetVisionKey"), "click", async () => { await chrome.storage.session.remove("dealBreakerGeminiKey"); $("#visionApiKey").value = ""; showToast("Session key forgotten"); });
    listen($("#saveEstimate"), "click", () => saveListingFields(item, {
      manualReferencePrice: Number($("#referencePrice").value) || null,
      repairCost: $("#repairCost").value === "" ? null : Number($("#repairCost").value),
      transportCost: $("#transportCost").value === "" ? null : Number($("#transportCost").value)
    }, "Estimate saved"));
    listen($("#saveOutcome"), "click", () => saveListingFields(item, {
      actualPurchasePrice: $("#actualPurchase").value === "" ? null : Number($("#actualPurchase").value),
      actualResalePrice: $("#actualResale").value === "" ? null : Number($("#actualResale").value),
      actualRepairCost: $("#actualRepair").value === "" ? null : Number($("#actualRepair").value),
      actualTransportCost: $("#actualTransport").value === "" ? null : Number($("#actualTransport").value),
      daysToSell: $("#daysToSell").value === "" ? null : Number($("#daysToSell").value)
    }, "Actual results saved"));
    $("#dealStatus").value = item.dealStatus || "new";
    listen($("#saveDealStatus"), "click", () => saveListingFields(item, {
      dealStatus: $("#dealStatus").value,
      logModel: $("#logModel").value.trim(),
      logCpu: $("#logCpu").value.trim(),
      logRamGb: $("#logRam").value === "" ? null : Number($("#logRam").value),
      logStorageGb: $("#logStorage").value === "" ? null : Number($("#logStorage").value),
      conditionNote: $("#conditionNote").value.trim()
    }, "Deal log saved"));
    document.querySelectorAll("[data-feedback]").forEach(button => listen(button, "click", () => setPreference(item, button.dataset.feedback)));
    if (!$("#detailDialog").open) $("#detailDialog").showModal();
    updateAiAvailability().catch(error => showToast(error.message));
    const keyInput = $("#visionApiKey");
    let keyEdited = false;
    keyInput.addEventListener("input", () => { keyEdited = true; });
    chrome.storage.session.get("dealBreakerGeminiKey").then(value => {
      if (keyInput.isConnected && !keyEdited) keyInput.value = value.dealBreakerGeminiKey || "";
    }).catch(error => showToast(error.message));
  }

  async function imageData(file) {
    if (!file.type.startsWith("image/")) throw new Error("Only image files can be audited.");
    if (file.size > 8 * 1024 * 1024) throw new Error(`${file.name} is larger than 8 MB.`);
    const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file); });
    return { mimeType: file.type, data: String(dataUrl).split(",")[1] };
  }

  async function runVisualAudit(item) {
    const expectedEvidence = evidenceFor(item);
    const button = $("#runVisualAudit");
    const status = $("#visionStatus");
    const apiKey = $("#visionApiKey").value.trim();
    const files = [...$("#visionFiles").files].slice(0, 4);
    button.disabled = true;
    status.removeAttribute("data-state");
    status.textContent = "Preparing selected images…";
    try {
      await DealBreakerVision.ensurePermission();
      await chrome.storage.session.set({ dealBreakerGeminiKey: apiKey });
      const images = await Promise.all(files.map(imageData));
      status.textContent = "Uploading selected images to Gemini for a cautious visual review…";
      const visualAudit = await DealBreakerVision.audit({ apiKey, listing: item, images });
      await mutate({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: item.id, expectedEvidence, patch: { visualAudit } }] });
      await loadState();
      if (button.isConnected) {
        $("#visualAuditResult").innerHTML = visualAuditMarkup(visualAudit);
        $("#saveVisualConfirmations").disabled = false;
        status.textContent = "Visual audit complete. Review possible findings before confirming them.";
        button.disabled = false;
      }
      showToast("Visual audit complete — review and confirm findings");
    } catch (error) {
      status.textContent = error?.message || "Visual audit failed.";
      status.dataset.state = "error";
      button.disabled = false;
    }
  }

  async function saveVisualConfirmations(item) {
    if (!item.visualAudit) return;
    const checked = new Set([...document.querySelectorAll("[data-visual-id]:checked")].map(input => input.dataset.visualId));
    const visualAudit = { ...item.visualAudit, possibleDefects: item.visualAudit.possibleDefects.map(defect => ({ ...defect, confirmed: checked.has(defect.id) })) };
    await mutate({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: item.id, patch: { visualAudit } }] });
    await loadState();
    showToast("Confirmed visual findings saved");
  }

  async function updateAiAvailability() {
    const button = $("#runAiAudit");
    const statusElement = $("#aiAuditStatus");
    if (!button || !statusElement) return;
    const availability = await DealLensAI.availability();
    if (!button.isConnected || !statusElement.isConnected) return;
    const messages = {
      available: "Local model ready.",
      downloadable: "Local model supported; Chrome will download it after you click Audit.",
      downloading: "Chrome is downloading the local model.",
      unavailable: "This device does not meet Chrome's local AI requirements.",
      unsupported: "Built-in AI is unavailable in this Chrome version or device."
    };
    statusElement.textContent = messages[availability] || `Local AI status: ${availability}`;
    statusElement.dataset.state = availability;
    button.disabled = availability === "unavailable" || availability === "unsupported";
  }

  async function runLocalAiAudit(item) {
    const button = $("#runAiAudit");
    const statusElement = $("#aiAuditStatus");
    button.disabled = true;
    statusElement.removeAttribute("data-state");
    button.textContent = "Preparing local model…";
    const expectedEvidence = evidenceFor(item);
    try {
      const audit = await DealLensAI.auditListing(item, {
        onProgress(percent) {
          if (statusElement) statusElement.textContent = `Downloading local model: ${percent}%`;
        },
        onStatus(status) {
          if (!statusElement) return;
          statusElement.textContent = status === "auditing" ? "Auditing listing text on this device…" : `Local AI: ${status}`;
        }
      });
      await mutate({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: item.id, expectedEvidence, patch: { localAiAudit: audit } }] });
      await loadState();
      if (button.isConnected) {
        $("#aiAuditResult").innerHTML = aiAuditMarkup(audit);
        statusElement.textContent = "Local AI audit complete.";
        button.disabled = false;
        button.textContent = "Run audit again";
      }
      showToast("Local AI audit complete");
    } catch (error) {
      statusElement.textContent = error.message || "The local AI audit failed.";
      statusElement.dataset.state = "error";
      button.disabled = false;
      button.textContent = item.localAiAudit ? "Run audit again" : "Run local text audit";
    }
  }

  async function saveListingFields(item, fields, confirmation) {
    await mutate({ type: "DEALLENS_UPDATE_LISTINGS", patches: [{ listingId: item.id, patch: fields }] });
    await loadState();
    $("#detailDialog").close();
    showToast(confirmation);
  }

  async function findSimilar(item) {
    const query = DealLens.buildSearchQuery(item);
    await chrome.tabs.create({ url: `https://www.facebook.com/marketplace/search?query=${encodeURIComponent(query)}` });
    showToast("Similar-item search opened");
  }

  async function toggleWatch(id) {
    const adding = !state.watchlist.has(id);
    await mutate({ type: "DEALLENS_SET_WATCH", listingId: id, watched: adding });
    await loadState();
  }

  async function setPreference(item, reason) {
    const directions = { "not-interested": -1, "too-expensive": -1, "wrong-product": -1, "bad-condition": -1 };
    await mutate({ type: "DEALLENS_SET_PREFERENCE", listingId: item.id, listing: item, reason, direction: directions[reason] || -1 });
    await loadState();
    showToast("Preference feedback saved");
  }

  async function dismissListing(item) {
    await mutate({ type: "DEALLENS_DISMISS", listingId: item.id, listing: item });
    await loadState();
    showToast("Removed and used as preference feedback");
  }

  function setScanStatus(status, message) {
    $("#scanStatus").dataset.state = status;
    $("#scanStatusText").textContent = message;
  }

  function isMarketplaceUrl(value) {
    try {
      const url = new URL(value);
      const isFacebook = url.hostname === "facebook.com" || url.hostname.endsWith(".facebook.com");
      return url.protocol === "https:" && isFacebook && (url.pathname === "/marketplace" || url.pathname.startsWith("/marketplace/"));
    } catch {
      return false;
    }
  }

  async function ensureContentScanner(tabId) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, { type: "DEALLENS_PING" });
      if (response?.ready && response.version === chrome.runtime.getManifest().version) return;
    } catch {
      // The tab may predate an extension reload, so install a fresh scanner below.
    }

    setScanStatus("scanning", "Connecting Deal Breaker to this Marketplace tab…");
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["styles/content.css"] }).catch(() => {});
    await chrome.scripting.executeScript({ target: { tabId }, files: ["src/scoring.js", "src/score-view.js", "src/description-extractor.js", "src/scan-coordinator.js", "src/content.js"] });
  }

  async function scanActiveTab() {
    if (scanRunning) return;
    scanRunning = true;
    const button = $("#scanButton");
    button.disabled = true;
    button.textContent = "Scanning…";
    setScanStatus("scanning", "Reading loaded Marketplace cards…");
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !isMarketplaceUrl(tab.url)) throw new Error("Open a Facebook Marketplace page first.");
      await ensureContentScanner(tab.id);
      const response = await chrome.tabs.sendMessage(tab.id, { type: "DEALLENS_SCAN" });
      if (!response) throw new Error("The scanner did not respond. Refresh this Marketplace tab and try again.");
      if (response?.error) throw new Error(response.error);
      await loadState();
      const storageNote = response?.storageRecovered ? " · storage cleaned" : "";
      const status = response?.descriptionComplete
        ? `Full description captured · ${response.descriptionLength} characters · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : response?.found
        ? `Found ${response.found} visible cards · ${response.newCount || 0} new${storageNote} · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : "Scan finished · no listing cards detected";
      setScanStatus(response?.found ? "success" : "idle", status);
      showToast(response?.descriptionComplete ? "Full seller description analyzed" : response?.found ? `Scan complete: ${response.found} analyzed` : "No listing cards found");
    } catch (error) {
      const message = String(error?.message || "");
      const friendlyMessage = message.includes("Receiving end does not exist")
        ? "Deal Breaker could not connect. Refresh the Marketplace tab once, then scan again."
        : message || "Could not scan this page";
      setScanStatus("error", friendlyMessage);
      showToast(friendlyMessage);
    } finally {
      scanRunning = false;
      button.disabled = false;
      button.textContent = "Scan this page";
    }
  }

  function fillSettings() {
    const form = $("#settingsForm");
    if (!settingsDirty) Object.entries(state.settings).forEach(([key, value]) => { if (form.elements[key]) form.elements[key].value = value; });
    $("#liveToggle").checked = state.settings.liveAnalysis !== false;
    $("#buyerPriority").value = state.settings.buyerPriority || "balanced";
  }

  document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
    document.querySelectorAll(".tab, .panel").forEach(element => element.classList.remove("active"));
    tab.classList.add("active");
    document.querySelectorAll(".tab").forEach(button => button.setAttribute("aria-current", button === tab ? "page" : "false"));
    $(`#${tab.dataset.tab}Panel`).classList.add("active");
  }));
  listen($("#scanButton"), "click", scanActiveTab);
  bindCardActions($("#listingList"));
  bindCardActions($("#watchlistList"));
  $("#filterInput").addEventListener("input", render);
  $("#scopeSelect").addEventListener("change", render);
  $("#sortSelect").addEventListener("change", render);
  listen($("#buyerPriority"), "change", async event => {
    const previous = state.settings.buyerPriority || "balanced";
    const buyerPriority = event.target.value;
    event.target.disabled = true;
    try {
      await mutate({ type: "DEALLENS_SAVE_SETTINGS", settings: { buyerPriority } });
      state.settings.buyerPriority = buyerPriority;
      await loadState();
      showToast("Buyer focus updated");
    } catch (error) {
      event.target.value = previous;
      throw error;
    } finally { event.target.disabled = false; }
  });
  listen($("#liveToggle"), "change", async event => {
    const enabled = event.target.checked;
    event.target.disabled = true;
    try {
      await mutate({ type: "DEALLENS_SAVE_SETTINGS", settings: { liveAnalysis: enabled } });
      state.settings.liveAnalysis = enabled;
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id) await chrome.tabs.sendMessage(tab.id, { type: "DEALLENS_LIVE", enabled }).catch(() => {});
    } catch (error) {
      event.target.checked = state.settings.liveAnalysis !== false;
      throw error;
    } finally { event.target.disabled = false; }
  });
  $("#settingsForm").addEventListener("input", () => { settingsDirty = true; });
  $("#settingsForm").addEventListener("change", () => { settingsDirty = true; });
  listen($("#settingsForm"), "submit", async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const settings = { ...state.settings, maxPrice: Number(data.get("maxPrice")), minimumScore: DealLens.normalizeMinimumScore(data.get("minimumScore")), defaultCosts: Number(data.get("defaultCosts")), keywords: String(data.get("keywords") || ""), theme: String(data.get("theme") || "system"), buyerPriority: $("#buyerPriority").value };
    await mutate({ type: "DEALLENS_SAVE_SETTINGS", settings });
    state.settings = settings;
    applyTheme(settings.theme);
    settingsDirty = false;
    await loadState();
    showToast("Settings saved");
  });
  listen($("#clearData"), "click", async () => {
    if (!confirm("Clear all locally saved listing history and watchlist items?")) return;
    await mutate({ type: "DEALLENS_CLEAR_DATA" });
    await loadState();
    showToast("Local listing data cleared");
  });
  listen($("#restoreDismissed"), "click", async () => {
    await mutate({ type: "DEALLENS_RESTORE_DISMISSED" });
    await loadState();
    showToast("Dismissed listings may appear on the next scan");
  });
  listen($("#resetLearning"), "click", async () => {
    await mutate({ type: "DEALLENS_RESET_LEARNING" });
    await loadState();
    showToast("Personalization reset");
  });
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "DEALLENS_UPDATED") scheduleLoadState();
    if (message?.type === "DEALLENS_SHOW_DETAILS" && message.listingId) {
      loadState().then(() => {
        const item = state.listings.find(value => value.id === message.listingId);
        if (item) showDetails(item);
      }).catch(error => showToast(error.message));
    }
  });
  chrome.tabs.onActivated.addListener(scheduleLoadState);
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.url || changeInfo.status === "complete")) scheduleLoadState();
  });
  loadState().catch(error => { setScanStatus("error", error.message); showToast(error.message); });
})();
