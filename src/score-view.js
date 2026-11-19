(function initScoreView(root) {
  "use strict";
  // Used by both the panel and every Marketplace badge. Never calculate a score here.
  function presentation(analysis) {
    if (!analysis || !Number.isFinite(analysis.score)) return { label: "…", tone: "pending", statusLabel: "Analyzing", statusCode: "pending", reason: "Waiting for a synchronized rating", nextStep: "Wait for the scan to finish", title: "Waiting for a synchronized rating" };
    const severe = analysis.verdict?.code === "hard-pass" || analysis.scoreStatus === "hard-pass" || analysis.fatalFlags?.length;
    const missingPrice = analysis.placeholder?.value;
    const unvalued = analysis.scoreStatus === "provisional";
    const fallback = severe
      ? { code: "hard-pass", label: "High risk", tone: "low", reason: "A serious disclosed issue needs verification", nextStep: "Review the warning evidence before contacting the seller" }
      : missingPrice ? { code: "needs-price", label: "Needs price", tone: "mid", reason: "The actual cash price is unknown", nextStep: "Ask the seller for the full cash price" }
      : unvalued ? { code: "needs-comps", label: "Needs comparisons", tone: "mid", reason: "Market value is not established", nextStep: "Scan similar items with the same model and specifications" }
      : { code: "rated", label: analysis.score >= 7.5 ? "Worth checking" : analysis.score >= 5.5 ? "Fair potential" : "Weak deal", tone: analysis.score >= 7.5 ? "high" : analysis.score >= 5.5 ? "mid" : "low", reason: (analysis.reasons || [])[0] || "Review the listing evidence", nextStep: "Open details before deciding" };
    const verdict = analysis.verdict || fallback;
    const tone = ["high", "mid", "low", "pending"].includes(verdict.tone) ? verdict.tone : fallback.tone;
    // A low numeric score plus an explicit risk label must outrank Price?.
    const label = missingPrice && !severe ? "Price?" : analysis.score.toFixed(1);
    return {
      label, tone, statusLabel: verdict.label, statusCode: verdict.code,
      reason: verdict.reason, nextStep: verdict.nextStep,
      title: `${verdict.label} · ${verdict.reason} · ${verdict.nextStep}`
    };
  }
  root.DealBreakerScoreView = { presentation };
  if (typeof module !== "undefined" && module.exports) module.exports = root.DealBreakerScoreView;
})(typeof globalThis !== "undefined" ? globalThis : this);
