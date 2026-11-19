(function initDealLensScoring(root) {
  "use strict";

  const PLACEHOLDER_PRICES = new Set([0, 1, 12, 99, 100, 123, 1234]);
  const PRICE_TERMS = [
    /\b(?:pm|message|inbox|dm)\s+(?:me\s+)?(?:for\s+)?(?:the\s+)?price\b/i,
    /\bprice\s+(?:varies|depends)\b/i,
    /\b(?:monthly|per\s+month|installment|down\s*payment|deposit|dp\s*only)\b/i,
    /\b(?:starts?|starting)\s+(?:at|from)\b/i
  ];
  const RISK_RULES = [
    { re: /\b(?:deposit|down\s*payment|reservation\s*fee)\b/i, points: 16, label: "Requests an advance payment" },
    { re: /\b(?:rush|urgent|today\s+only|first\s+to\s+pay)\b/i, points: 10, label: "Uses urgency language" },
    { re: /\b(?:telegram|whatsapp|viber)\b/i, points: 8, label: "Moves the conversation off-platform" },
    { re: /https?:\/\/(?!www\.facebook\.com)/i, points: 12, label: "Contains an external link" },
    { re: /\b(?:no\s+meetup|shipping\s+only|payment\s+first)\b/i, points: 20, label: "Avoids inspection or requires payment first" },
    { re: /\b(?:sealed|brand\s+new)\b/i, points: 3, label: "High-value condition claim should be verified" }
  ];
  const MIN_COMPARABLES = 3;
  const REPAIR_COST_RANGES = {
    battery: { label: "Laptop battery", low: 1200, high: 1800, suggested: 1400 },
    keyboard: { label: "Keyboard / top case", low: 1200, high: 2200, suggested: 1500 },
    display: { label: "Laptop display panel", low: 2500, high: 4500, suggested: 3000 },
    hinge: { label: "Hinge / shell repair", low: 1800, high: 3200, suggested: 2200 },
    iphoneCamera: { label: "iPhone camera module", low: 3200, high: 4500, suggested: 3800 },
    iphoneScreen: { label: "iPhone screen", low: 2200, high: 4500, suggested: 2500 },
    laptopCharger: { label: "Laptop charger", low: 600, high: 1200, suggested: 800 },
    digicamPower: { label: "Digicam battery / charger", low: 400, high: 900, suggested: 600 }
  };
  const FATAL_DEFECT_RULES = [
    { re: /\b(code\s*43|error\s*43)\b/i, label: "GPU or device Code 43 is disclosed" },
    { re: /\b(driver\s*issue\s*(?:sa\s*)?(?:gpu|graphics)|di\s*ma-?detect\s*(?:ang\s*)?(?:dedicated|gpu))\b/i, label: "Dedicated graphics may not be detected" },
    { re: /\b(nakalimutan\s*(?:ang\s*)?(?:apple\s*id|icloud)|need\s*(?:ipa-?)?bypass|icloud\s*(?:lock(?:ed)?|issue)|activation\s*lock|locked\s*to\s*owner)\b/i, label: "Activation or ownership lock is disclosed" },
    { re: /\b(no\s+power|dead\s+board|motherboard\s+(?:issue|dead)|board\s+issue)\b/i, label: "Possible board-level or no-power failure" }
  ];
  const EVASION_RULES = [
    /\bkayo\s+na\s+magpaayos\b/i, /\bpapaayos\s+lang\b/i, /\bsimpleng\s+repair\s+lang\b/i,
    /\bminsan\s+lang\s+naman\b/i, /\bfor\s+tech(?:nician)?\s+only\b/i, /\bbawal\s+sa\s+maarte\b/i
  ];
  const CONDITION_NEGATIVE = [
    { re: /\b(?:not\s+working|does(?:n'?t|\s+not)\s+work|won'?t\s+(?:turn\s+on|boot)|no\s+power|for\s+parts|parts\s+only|broken|defective|dead\s+unit)\b/i, delta: -30, label: "Seller describes a non-working or parts-only item" },
    { re: /\b(?:may\s+issue|with\s+issue|has\s+(?:an?\s+)?issue|issue\s+(?:sa|with)|damaged?|crack(?:ed|s)?|dented|missing|needs?\s+repair)\b/i, delta: -16, label: "Possible defect, repair, or missing component" },
    { re: /\b(?:hindi|di|ayaw)\s+(?:gumagana|mag\s*on|bumukas)|\b(?:sira|basag|may\s+lines?|needs?\s+battery)\b/i, delta: -24, label: "Possible defect described in Filipino or Taglish" }
  ];
  const CONDITION_POSITIVE = [
    { re: /\b(?:no\s+issues?|without\s+issues?|fully\s+working|tested\s+and\s+working|works?\s+properly|good\s+condition)\b/i, delta: 9, label: "Seller claims working condition" },
    { re: /\b(?:walang\s+issue|maayos|gumagana\s+nang\s+maayos)\b/i, delta: 9, label: "Seller claims working condition in Filipino or Taglish" },
    { re: /\b(?:like\s+new|brand\s+new|unused)\b/i, delta: 11, label: "Seller claims excellent condition" }
  ];
  const STOP_WORDS = new Set(["the", "and", "with", "for", "sale", "selling", "used", "good", "condition", "like", "new", "unit", "only", "rush", "price", "negotiable", "php"]);

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  let batchCache = null;
  function cachedListingValue(listing, key, compute) {
    if (!batchCache || !listing || typeof listing !== "object") return compute();
    let cached = batchCache.get(listing);
    if (!cached) { cached = new Map(); batchCache.set(listing, cached); }
    if (!cached.has(key)) cached.set(key, compute());
    return cached.get(key);
  }

  // All audit paths must use the same richest source. A saved card preview may
  // remain in `text` even after an opened listing supplies its full description.
  function listingText(listing) {
    return cachedListingValue(listing, "text", () => `${listing.title || ""}\n${String(listing.description || "").trim() || listing.text || ""}`);
  }

  function specsFor(listing) {
    return cachedListingValue(listing, "specs", () => ({ ...(listing.specs || {}), ...extractSpecs(listing.title), ...extractSpecs(String(listing.description || "").trim() || listing.text) }));
  }

  function categoryFor(listing) {
    return cachedListingValue(listing, "category", () => classifyCategory(listingText(listing)));
  }

  // Negation is local to a clause; "no cracks, but screen is broken" still
  // reports the positive defect. Never treat these seller claims as proof.
  function assertedMatch(text, pattern) {
    const matches = String(text).matchAll(new RegExp(pattern.source, `${pattern.flags.replace(/g|y/g, "")}g`));
    for (const match of matches) {
      const before = String(text).slice(Math.max(0, match.index - 75), match.index);
      const after = String(text).slice(match.index + match[0].length, match.index + match[0].length + 45);
      const negatedBefore = /\b(?:no|not|without|never|walang|wala\s+namang|hindi|di)\s+(?:(?:any|longer|visible|signs?\s+of|issues?\s+(?:with|sa))\s+)*$/i.test(before);
      const negatedAfter = /^\s*(?:[:=-]\s*)?(?:none|wala|free|removed|resolved|fixed|off|disabled)\b/i.test(after);
      const noPowerIssues = /^no\s+power$/i.test(match[0]) && /^\s+(?:issues?|problems?)\b/i.test(after);
      if (!negatedBefore && !negatedAfter && !noPowerIssues) return match;
    }
    return null;
  }

  function normalizeMinimumScore(value, fallback = 5.5) {
    let score = Number(value);
    if (!Number.isFinite(score)) score = fallback;
    if (score > 10) score /= 10;
    return Math.round(clamp(score, 1, 10) * 10) / 10;
  }

  function median(values) {
    const nums = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!nums.length) return null;
    const middle = Math.floor(nums.length / 2);
    return nums.length % 2 ? nums[middle] : (nums[middle - 1] + nums[middle]) / 2;
  }

  function percentile(values, p) {
    const nums = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!nums.length) return null;
    const index = (nums.length - 1) * p;
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    if (lower === upper) return nums[lower];
    return nums[lower] + (nums[upper] - nums[lower]) * (index - lower);
  }

  function weightedMedian(items) {
    const rows = (items || []).filter(item => Number.isFinite(item.value) && Number(item.weight) > 0).sort((a, b) => a.value - b.value);
    if (!rows.length) return null;
    const total = rows.reduce((sum, item) => sum + Number(item.weight), 0);
    let cumulative = 0;
    for (const item of rows) {
      cumulative += Number(item.weight);
      if (cumulative >= total / 2) return item.value;
    }
    return rows[rows.length - 1].value;
  }

  function removePriceOutliers(items) {
    if ((items || []).length < 3) return [...(items || [])];
    const center = median(items.map(item => item.price));
    const deviations = items.map(item => Math.abs(item.price - center));
    const mad = median(deviations);
    return items.filter(item => {
      const ratioOk = item.price >= center * 0.5 && item.price <= center * 2;
      const deviationOk = !mad || Math.abs(item.price - center) <= mad * 3;
      return ratioOk && deviationOk;
    });
  }

  function parsePrice(value) {
    if (Number.isFinite(value)) return value;
    const text = String(value || "").replace(/,/g, "");
    const match = text.match(/(?:₱|PHP\s*)?\s*(\d+(?:\.\d+)?)(?:\s*([kKmM]))?/);
    if (!match) return null;
    let amount = Number(match[1]);
    if (match[2]?.toLowerCase() === "k") amount *= 1000;
    if (match[2]?.toLowerCase() === "m") amount *= 1000000;
    return Number.isFinite(amount) ? Math.round(amount) : null;
  }

  function extractSpecs(textValue) {
    const text = String(textValue || "");
    const specs = {};
    const ram = text.match(/\b(4|6|8|12|16|24|32|48|64|128)\s*GB\s*(?:RAM|memory)\b/i)
      || text.match(/\b(?:RAM|memory)\s*[:\-]?\s*(4|6|8|12|16|24|32|48|64|128)\s*GB\b/i);
    const storage = [...text.matchAll(/\b(\d+(?:\.\d+)?)\s*(GB|TB)\b(?:\s*(SSD|HDD|storage|ROM))?/gi)]
      .filter(match => !/^\s*(?:RAM|memory|VRAM)\b/i.test(text.slice(match.index + match[0].length)))
      .filter(match => match[3] || !/\b(?:RAM|memory|VRAM)\s*[:=-]?\s*$/i.test(text.slice(0, match.index)))
      .filter(match => match[2].toUpperCase() === "TB" || Number(match[1]) >= 64 || match[3])
      .sort((a, b) => Number(Boolean(b[3])) - Number(Boolean(a[3])))[0];
    const intel = text.match(/\b(?:intel\s+)?(i[3579][\s-]?\d{3,5}[a-z]{0,2}\d?)\b/i);
    const ryzen = text.match(/\b(?:AMD\s+)?(Ryzen\s*[3579]\s*\d{4}[a-z]{0,2})\b/i);
    const gpu = text.match(/\b((?:RTX|GTX|RX)\s*\d{3,4}(?:\s*Ti|\s*Super)?|Arc\s+A\d{3})\b/i);
    const iphone = text.match(/\b(iPhone\s+(?:SE|X[RS]?|1[1-9])(?:\s+(?:Pro(?:\s+Max)?|Plus|Mini))?)\b/i);
    const galaxy = text.match(/\b(Galaxy\s+(?:S|A|Z|Note)\s?\d{1,2}(?:\s+(?:Ultra|Plus|FE))?)\b/i);
    const laptop = text.match(/\b(ThinkPad\s+[A-Z]{1,2}\s?\d{3,4}(?:s|p)?|Latitude\s+\d{4}|EliteBook\s+\d{3,4}(?:\s+G\d{1,2})?|ProBook\s+\d{3,4}(?:\s+G\d{1,2})?|Legion\s+[3579](?:i)?(?:\s+Pro)?|Nitro\s+[57]|Aspire\s+[357]|VivoBook\s+[A-Z]\d{3,4}|XPS\s+\d{2}(?:\s+\d{4})?)\b/i);
    const camera = text.match(/\b((?:EX[-\s]?Z|DSC[-\s]?W|IXUS\s*|Coolpix\s+[A-Z]|PowerShot\s+[A-Z])\d{2,4}[A-Z]?)\b/i);
    if (ram) specs.ramGb = Number(ram[1]);
    if (storage) specs.storageGb = Number(storage[1]) * (storage[2].toUpperCase() === "TB" ? 1024 : 1);
    if (intel) specs.cpu = intel[1].replace(/\s+/g, "-").toUpperCase();
    if (ryzen) specs.cpu = ryzen[1].replace(/\s+/g, " ");
    if (gpu) specs.gpu = gpu[1].replace(/\s+/g, " ").toUpperCase();
    if (iphone) specs.model = iphone[1].replace(/\s+/g, " ");
    if (galaxy) specs.model = galaxy[1].replace(/\s+/g, " ");
    if (!specs.model && laptop) specs.model = laptop[1].replace(/\s+/g, " ");
    if (!specs.model && camera) specs.model = camera[1].replace(/\s+/g, " ");
    return specs;
  }

  function classifyCategory(textValue) {
    const text = String(textValue || "").toLowerCase();
    if (/\b(?:laptop|notebook|macbook|thinkpad|chromebook|legion|nitro|latitude|elitebook|probook|vivobook)\b/.test(text)) return "Laptop";
    if (/\b(?:iphone|android|smartphone|cellphone|galaxy|pixel|xiaomi|redmi|oppo|vivo)\b/.test(text)) return "Phone";
    if (/\b(?:playstation|ps[345]|xbox|nintendo|switch|console)\b/.test(text)) return "Console";
    if (/\b(?:camera|digicam|dslr|mirrorless|canon|nikon|fujifilm|powershot|coolpix|exilim|cyber-?shot|sony\s+a\d)\b/.test(text)) return "Camera";
    if (/\b(?:rtx|gtx|graphics\s+card|gpu|processor|motherboard|ram\b|ssd\b)\b/.test(text)) return "PC Part";
    if (/\b(?:tablet|ipad)\b/.test(text)) return "Tablet";
    return "Electronics";
  }

  function titleTokens(textValue) {
    return String(textValue || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter(token => token.length > 1 && !STOP_WORDS.has(token));
  }

  function similarity(a, b) {
    const aTokens = cachedListingValue(a, "titleTokens", () => new Set(titleTokens(a.title || a.text)));
    const bTokens = cachedListingValue(b, "titleTokens", () => new Set(titleTokens(b.title || b.text)));
    if (!aTokens.size || !bTokens.size) return 0;
    let intersection = 0;
    aTokens.forEach(token => { if (bTokens.has(token)) intersection += 1; });
    const union = new Set([...aTokens, ...bTokens]).size;
    let score = intersection / union;
    const aSpecs = specsFor(a);
    const bSpecs = specsFor(b);
    ["model", "cpu", "gpu", "ramGb", "storageGb"].forEach(key => {
      if (aSpecs[key] && bSpecs[key] && String(aSpecs[key]).toLowerCase() === String(bSpecs[key]).toLowerCase()) score += 0.12;
    });
    if (categoryFor(a) !== categoryFor(b)) score -= 0.25;
    return clamp(score, 0, 1);
  }

  function specsCompatible(listing, candidate) {
    const a = specsFor(listing);
    const b = specsFor(candidate);
    const normalize = value => String(value).toLowerCase().replace(/[\s-]+/g, "");
    const identityKeys = ["model", "cpu", "gpu"];
    // Shared capacity or a generic brand is not an identity. Without a matching
    // model/core part, a cheap old HP and an expensive new HP are not comps.
    const identityMatches = identityKeys.filter(key => a[key] && b[key] && normalize(a[key]) === normalize(b[key]));
    if (!identityMatches.length) return false;
    for (const key of [...identityKeys, "ramGb", "storageGb"]) {
      if (a[key] && b[key] && normalize(a[key]) !== normalize(b[key])) return false;
      // Do not silently compare a known configuration with an unknown one.
      if (a[key] && !b[key]) return false;
    }
    return true;
  }

  function findComparables(listing, listings, threshold = 0.4) {
    const fingerprints = new Set();
    return (listings || [])
      .filter(candidate => String(candidate.id) !== String(listing.id) && Number.isFinite(candidate.price) && candidate.price > 0)
      .filter(candidate => !comparableExclusionFor(candidate))
      .filter(candidate => categoryFor(candidate) === categoryFor(listing))
      .filter(candidate => specsCompatible(listing, candidate))
      .filter(candidate => {
        const fingerprint = comparableFingerprint(candidate);
        if (fingerprints.has(fingerprint)) return false;
        fingerprints.add(fingerprint);
        return true;
      })
      .map(candidate => {
        const similarityScore = similarity(listing, candidate);
        const a = specsFor(listing);
        const b = specsFor(candidate);
        const exactModel = Boolean(a.model && b.model && String(a.model).toLowerCase() === String(b.model).toLowerCase());
        const exactCore = Boolean((a.cpu && b.cpu && a.cpu === b.cpu) || (a.gpu && b.gpu && a.gpu === b.gpu));
        return { ...candidate, price: priceBaitFor(candidate).effectivePrice, similarity: similarityScore, exactMatch: exactModel || exactCore };
      })
      .filter(candidate => candidate.similarity >= threshold)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 20);
  }

  function preferenceSignals(listing) {
    const text = listingText(listing);
    const specs = specsFor(listing);
    const signals = titleTokens(listing.title || text).slice(0, 8).map(token => `token:${token}`);
    signals.push(`category:${classifyCategory(text).toLowerCase()}`);
    ["model", "cpu", "gpu"].forEach(key => {
      if (specs[key]) signals.push(`${key}:${String(specs[key]).toLowerCase()}`);
    });
    if (specs.ramGb) signals.push(`ram:${specs.ramGb}`);
    if (specs.storageGb) signals.push(`storage:${specs.storageGb}`);
    if (Number(listing.price) > 0) signals.push(`priceBand:${Math.floor(Number(listing.price) / 10000) * 10000}`);
    return [...new Set(signals)];
  }

  function personalizationFor(listing, preferenceModel = {}) {
    const weights = preferenceModel.weights || {};
    const signals = preferenceSignals(listing);
    const weighted = signals.reduce((sum, signal) => sum + (Number(weights[signal]) || 0), 0);
    const confidence = Math.min(1, (Number(preferenceModel.feedbackCount) || 0) / 8);
    const adjustment = Math.round(clamp((weighted / Math.max(1, Math.sqrt(signals.length))) * (0.55 + confidence * 0.45) * 3, -18, 18));
    return { adjustment, signals, confidence };
  }

  function trendFor(listing, listings) {
    const considered = (listings || []).filter(candidate => String(candidate.id) !== String(listing.id) && Number.isFinite(candidate.price));
    const exclusionCounts = {};
    considered.forEach(candidate => {
      const reason = comparableExclusionFor(candidate) || (!specsCompatible(listing, candidate) ? "unmatched model or specifications" : "");
      if (reason) exclusionCounts[reason] = (exclusionCounts[reason] || 0) + 1;
    });
    const candidates = findComparables(listing, listings);
    const comparables = removePriceOutliers(candidates);
    const prices = comparables.map(item => item.price);
    const sufficient = comparables.length >= MIN_COMPARABLES;
    const robustMedian = sufficient ? weightedMedian(comparables.map(item => ({ value: item.price, weight: Math.max(0.1, item.similarity) }))) : null;
    const dataAges = comparables.map(item => {
      const captured = Date.parse(item.lastSeenAt || item.capturedAt || "");
      return Number.isFinite(captured) ? Math.max(0, (Date.now() - captured) / 86400000) : null;
    }).filter(Number.isFinite);
    return {
      count: prices.length,
      rawCount: candidates.length,
      rejectedCount: candidates.length - comparables.length,
      sufficient,
      median: robustMedian,
      low: sufficient ? percentile(prices, 0.25) : null,
      high: sufficient ? percentile(prices, 0.75) : null,
      quality: comparables.length >= 8 ? "high" : comparables.length >= 5 ? "medium" : sufficient ? "limited" : "insufficient",
      exactCount: comparables.filter(item => item.exactMatch).length,
      averageSimilarity: comparables.length ? comparables.reduce((sum, item) => sum + item.similarity, 0) / comparables.length : 0,
      oldestDataAgeDays: dataAges.length ? Math.round(Math.max(...dataAges) * 10) / 10 : null,
      exclusionCounts,
      comparableIds: comparables.map(item => item.id)
    };
  }

  function isPlaceholderPrice(listing, trend) {
    const text = listingText(listing);
    const pricing = priceBaitFor(listing);
    const explicitCash = pricing.mentions.some(item => item.type === "actual" && item.value === pricing.effectivePrice);
    const exact = PLACEHOLDER_PRICES.has(Number(listing.price)) || !Number.isFinite(listing.price) || listing.price <= 0;
    const language = PRICE_TERMS.some(re => assertedMatch(text, re));
    const extreme = Boolean(trend?.median && pricing.effectivePrice > 0 && pricing.effectivePrice < trend.median * 0.12);
    return { value: ((exact || language) && !explicitCash) || extreme, exact, language, extreme, resolvedByDescription: explicitCash && (exact || language) };
  }

  function analyzeRisk(listing, placeholder) {
    const text = listingText(listing);
    const reasons = [];
    let score = 0;
    RISK_RULES.forEach(rule => {
      if (assertedMatch(text, rule.re)) {
        score += rule.points;
        reasons.push(rule.label);
      }
    });
    if (placeholder.value) {
      score += placeholder.extreme ? 18 : 10;
      reasons.push("Displayed price may not be the actual cash price");
    }
    if (text.trim().length < 40) {
      score += 8;
      reasons.push("Listing provides very little detail");
    }
    return { score: clamp(score, 0, 100), reasons };
  }

  function analyzeCondition(listing) {
    const text = listingText(listing);
    let score = 55;
    const reasons = [];
    const negativeMatches = CONDITION_NEGATIVE.filter(rule => assertedMatch(text, rule.re));
    const positiveMatches = CONDITION_POSITIVE.filter(rule => assertedMatch(text, rule.re));
    negativeMatches.forEach(rule => {
      const componentFailure = rule.delta === -30 && !wholeUnitFailureFor(listing);
      score += componentFailure ? -16 : rule.delta;
      reasons.push(componentFailure ? "Seller reports a component that may not work" : rule.label);
    });
    if (negativeMatches.length && positiveMatches.length) {
      reasons.push("Condition wording is contradictory; verify the item in person");
    } else positiveMatches.forEach(rule => {
      if (rule.re.test(text)) {
        score += rule.delta;
        reasons.push(rule.label);
      }
    });
    const finalScore = clamp(score, 0, 100);
    const label = negativeMatches.length ? "Reported issue" : positiveMatches.length ? "Seller claims working condition" : "Condition unknown";
    return {
      score: finalScore,
      label,
      verified: false,
      status: negativeMatches.length ? "reported-defect" : positiveMatches.length ? "seller-claim" : "unknown",
      reasons: reasons.length ? [...new Set(reasons)] : ["Condition is not described clearly; verify it in person"],
      contradictory: negativeMatches.length > 0 && positiveMatches.length > 0
    };
  }

  function extractDescriptionPrices(listing) {
    return extractPriceMentions(listing).map(item => item.value);
  }

  function extractPriceMentions(listing) {
    const text = String(listing.description || listing.text || "");
    const mentions = [];
    const pattern = /(?:(₱|PHP\b|\bP(?=\s*\d))\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s*([km])\b)?/gi;
    const matches = [...text.matchAll(pattern)];
    for (const [index, match] of matches.entries()) {
      const value = Number(match[2].replace(/,/g, "")) * (match[3]?.toLowerCase() === "k" ? 1000 : match[3]?.toLowerCase() === "m" ? 1000000 : 1);
      if (!Number.isFinite(value) || value < 500 || value > 5000000) continue;
      const end = match.index + match[0].length;
      if (/^\s*(?:GB|TB|MB|MHz|GHz|mAh|GBPS|p\b|%)/i.test(text.slice(end))) continue;
      if (!match[1] && !match[3] && (/[a-z]/i.test(text.charAt(match.index - 1)) || /^[a-z]/i.test(text.slice(end)))) continue;
      const previousEnd = index ? matches[index - 1].index + matches[index - 1][0].length : 0;
      const nextStart = matches[index + 1]?.index ?? text.length;
      const separators = /[;\n!?]|\.(?!\d)|\s+(?:or|but)\s+/i;
      const before = text.slice(Math.max(previousEnd, match.index - 55), match.index).split(separators).pop();
      const after = text.slice(end, Math.min(nextStart, end + 55)).split(separators)[0];
      const context = `${before}${match[0]}${after}`;
      if (!match[1] && !match[3] && !/\b(?:actual|cash|price|fixed|asking|selling|srp|bought|retail|cost|monthly|installment|downpayment|deposit|swap)\b/i.test(context)) continue;
      let type = "unspecified";
      const classify = value => {
        if (/\b(?:original\s+price|bought|retail|srp|repair\s+cost|shipping\s+fee|delivery\s+fee|savings?|discount)\b/i.test(value)) return "reference";
        if (/\b(?:down\s*payment|deposit|reservation|dp)\b/i.test(value)) return "downpayment";
        if (/\b(?:monthly|per\s*month|installment|amortization)\b/i.test(value)) return "installment";
        if (/\b(?:swap|trade|add\s*cash)\b/i.test(value)) return "swap";
        if (/\b(?:bundle|take\s*all|set\s*price|package)\b/i.test(value)) return "bundle";
        if (/\b(?:actual|cash|selling|final|fixed|asking|real|now)\b|\bprice\s*(?:is|at|:|=)/i.test(value)) return "actual";
        return "unspecified";
      };
      // Prefer labels before this amount; qualifiers after it are a fallback.
      // This keeps "cash 18k or installment 2k" as two different prices.
      type = classify(before);
      if (type === "unspecified") type = classify(after);
      mentions.push({ value: Math.round(value), type, evidence: context.replace(/\s+/g, " ").trim() });
    }
    return mentions.filter((item, index) => mentions.findIndex(other => other.value === item.value && other.type === item.type) === index);
  }

  function priceBaitFor(listing) {
    return cachedListingValue(listing, "pricing", () => computePriceBait(listing));
  }

  function computePriceBait(listing) {
    const displayedPrice = Number(listing.price) || 0;
    const mentions = extractPriceMentions(listing);
    const explicitActual = mentions.filter(item => item.type === "actual").sort((a, b) => b.value - a.value)[0] || null;
    const actuals = mentions.filter(item => item.type === "actual" || item.type === "unspecified");
    const higherMention = actuals.filter(item => item.value > displayedPrice * 1.05).sort((a, b) => b.value - a.value)[0] || null;
    const effectiveMention = explicitActual || higherMention;
    const alternateOnly = !higherMention && mentions.length > 0 && mentions.every(item => ["installment", "downpayment", "swap", "bundle"].includes(item.type));
    return {
      detected: Boolean(displayedPrice && higherMention),
      displayedPrice,
      descriptionPrice: effectiveMention?.value || null,
      effectivePrice: effectiveMention?.value || displayedPrice,
      mentions,
      alternateOnly,
      evidence: effectiveMention ? `Description states ${effectiveMention.type === "actual" ? "an actual" : "another"} price of ₱${effectiveMention.value.toLocaleString("en-PH")}` : ""
    };
  }

  function comparableExclusionFor(listing) {
    return cachedListingValue(listing, "exclusion", () => computeComparableExclusion(listing));
  }

  function computeComparableExclusion(listing) {
    const text = listingText(listing);
    if (/\b(?:looking\s+for|wanted|want\s+to\s+buy|wtb|lf:)\b/i.test(text)) return "wanted post";
    if (assertedMatch(text, /\b(?:monthly|per\s+month|installment|down\s*payment|downpayment|dp\s*only)\b/i)) return "financing price";
    if (/\b(?:case|charger|screen\s+protector|keyboard\s+cover)\s+only\b/i.test(text)) return "accessory only";
    if (/\b(?:bundle|take\s+all|set\s+of\s+\d+|package\s+deal)\b/i.test(text)) return "bundle";
    if (fatalFlagsFor(listing).length || CONDITION_NEGATIVE.some(rule => assertedMatch(text, rule.re)) || repairSignalsFor(listing).length) return "broken or locked";
    if (PLACEHOLDER_PRICES.has(Number(listing.price) || 0)) return "placeholder price";
    if (priceBaitFor(listing).detected) return "conflicting asking price";
    return "";
  }

  function comparableFingerprint(listing) {
    return cachedListingValue(listing, "fingerprint", () => {
      const normalizedTitle = titleTokens(listing.title).sort().join("-");
      return `${normalizedTitle}|${priceBaitFor(listing).effectivePrice}|${String(listing.location || "").toLowerCase()}`;
    });
  }

  function repairSignalsFor(listing) {
    return cachedListingValue(listing, "repairs", () => computeRepairSignals(listing));
  }

  function computeRepairSignals(listing) {
    const text = listingText(listing);
    const productCategory = classifyCategory(text);
    const definitions = [
      ["battery", /\b(needs?\s+(?:a\s+)?battery|dead\s+battery|battery\s+(?:dead|issue|not\s+working|does(?:n'?t|\s+not)\s+work)|only\s+works?\s+(?:when|while)\s+plugged\s+in)\b/i],
      ["keyboard", /\b(?:ghost\s*typing|phantom\s+keys?|dead\s+keys?|some\s+keys?\s+(?:not\s+working|ayaw)|keyboard\s+issue)\b/i],
      ["display", /\b(?:may\s+lines?\s*(?:sa\s*)?(?:screen|lcd)?|screen\s+lines?|cracked\s+(?:screen|lcd)|flickering\s+(?:display|screen)|white\s+spots?)\b/i],
      ["hinge", /\b(?:broken\s+hinge|hinge\s+(?:issue|broken)|bako\s+ang\s+casing)\b/i],
      ["iphoneCamera", /\b(?:camera\s+(?:issue|broken)|ois\s+rattle|0\.5x\s+(?:dead|not\s+working))\b/i],
      ["iphoneScreen", /\b(?:iphone\s+)?(?:third[- ]party|replacement|broken)\s+(?:screen|lcd|display)\b/i],
      ["laptopCharger", /\b(?:no|missing|without)\s+(?:original\s+)?charger\b/i],
      ["digicamPower", /\b(?:camera|digicam).{0,30}(?:no|missing|without)\s+(?:battery|charger)\b/i]
    ];
    const results = new Map();
    definitions.forEach(([category, re]) => {
      const match = assertedMatch(text, re);
      if (!match) return;
      if (category.startsWith("iphone") && !/\biphone\b/i.test(text)) return;
      if (["battery", "keyboard", "hinge", "laptopCharger"].includes(category) && productCategory !== "Laptop") return;
      if (category === "display" && productCategory !== "Laptop") {
        if (/\biphone\b/i.test(text)) category = "iphoneScreen";
        else return;
      }
      const range = REPAIR_COST_RANGES[category];
      results.set(category, { category, ...range, evidence: match[0] });
    });
    return [...results.values()];
  }

  function evidenceSnippetsFor(listing) {
    const text = String(listing.description || listing.text || "");
    const trigger = /(?:actual\s+price|cash\s+price|fixed|may\s+issue|with\s+issue|not\s+working|no\s+power|sira|basag|may\s+lines?|needs?\s+battery|activation\s+lock|icloud|payment\s+first|downpayment|shipping\s+only|papaayos|for\s+tech)/i;
    return text.split(/(?<=[.!?])\s+|\n+/).map(value => value.replace(/\s+/g, " ").trim()).filter(value => value.length >= 5 && trigger.test(value)).slice(0, 8);
  }

  function fatalFlagsFor(listing) {
    return cachedListingValue(listing, "fatalFlags", () => FATAL_DEFECT_RULES.filter(rule => assertedMatch(listingText(listing), rule.re)).map(rule => rule.label));
  }

  function wholeUnitFailureFor(listing) {
    const text = listingText(listing);
    if (assertedMatch(text, /\b(?:for\s+parts|parts\s+only|dead\s+unit)\b/i)) return true;
    const pattern = /\b(?:not\s+(?:fully\s+)?working|does(?:n'?t|\s+not)\s+work|defective)\b/gi;
    for (const match of text.matchAll(pattern)) {
      const clause = text.slice(Math.max(0, match.index - 45), match.index + match[0].length + 30).split(/[.;\n]/).find(part => part.includes(match[0])) || match[0];
      // A failed key or charger is not the same as a dead computer.
      if (/\b(?:keys?|keyboard|touchpad|trackpad|battery|charger|camera|speaker|mic(?:rophone)?|port|wifi|wi-fi|bluetooth|screen|display|lcd)\b/i.test(clause)) continue;
      if (assertedMatch(clause, new RegExp(pattern.source, "i"))) return true;
    }
    return false;
  }

  function categoryAuditFor(listing, specs) {
    const text = listingText(listing);
    const notes = [];
    let penalty = 0;
    if (/\b(?:ubuntu|linux|chrome\s*os|cloudready|mrchromebox)\b/i.test(text)) notes.push("Non-standard OS disclosed; verify Windows/macOS licensing and buyer demand");
    const cpu = String(specs.cpu || "").toUpperCase();
    const intel = cpu.match(/I[3579]-?(\d{4,5})/);
    if (intel) {
      const digits = intel[1];
      const generation = digits.length === 5 ? Number(digits.slice(0, 2)) : Number(digits[0]);
      if (generation > 0 && generation < 8) { notes.push(`Legacy Intel ${generation}th-generation platform; verify resale demand`); penalty -= 10; }
      else if (generation >= 8) notes.push(`Intel ${generation}th-generation platform meets the basic productivity floor`);
    }
    const ryzen = cpu.match(/RYZEN\s*[3579]\s*(\d{4})/);
    if (ryzen && Number(ryzen[1]) < 3000) { notes.push("Pre-Ryzen-3000 platform; verify performance and demand"); penalty -= 8; }
    const iphone = text.match(/\biPhone\s+(11|12|13|14|15|16|17)\b/i);
    const bh = text.match(/\b(?:battery\s*health|BH)\s*[:\-]?\s*(\d{2,3})\s*%/i)
      || text.match(/\b(\d{2,3})\s*%\s*(?:battery\s*health|BH)\b/i);
    const modelYears = { 11: 2019, 12: 2020, 13: 2021, 14: 2022, 15: 2023, 16: 2024, 17: 2025 };
    if (iphone && bh && new Date().getUTCFullYear() - modelYears[iphone[1]] > 4 && Number(bh[1]) >= 95) notes.push("Unusually high battery health for this model age; verify replacement history and battery authenticity");
    if (/\b(?:digicam|digital\s+camera|powershot|cyber-?shot|coolpix|exilim)\b/i.test(text)) {
      const packageItems = [/[\b\s](?:original\s+)?charger\b/i.test(` ${text}`) && "charger", /\bworking\s+battery\b/i.test(text) && "battery", /\bSD\s*card\b/i.test(text) && "SD card"].filter(Boolean);
      if (packageItems.length) notes.push(`Digicam package mentions ${packageItems.join(", ")}; verify each item at meetup`);
      if (/\b(?:pink|baby\s+blue|lilac|white)\b/i.test(text)) notes.push("Potential colorway premium is advisory only until supported by comparable prices");
    }
    return { notes, penalty };
  }

  function freshnessFor(listing) {
    const text = listingText(listing);
    let hours = null;
    let match = text.match(/\b(?:listed\s+)?(\d+)\s*(minute|hour|day|week|month)s?\s+ago\b/i);
    if (match) {
      const multipliers = { minute: 1 / 60, hour: 1, day: 24, week: 168, month: 720 };
      hours = Number(match[1]) * multipliers[match[2].toLowerCase()];
    } else if (/\blisted\s+(?:just\s+now|today)\b/i.test(text)) hours = 12;
    let score = 5;
    let label = "Age unknown";
    if (hours !== null) {
      if (hours <= 24) { score = 10; label = "Fresh lead"; }
      else if (hours <= 72) { score = 8; label = "Active listing"; }
      else if (hours < 24 * 14) { score = 5; label = "Established listing"; }
      else if (hours < 24 * 30) { score = 3; label = "Stale listing"; }
      else { score = 1; label = "Very old listing"; }
    }
    return { score, label, hours };
  }

  function liquidityFor(listing, specs, categoryAudit, fatalFlags) {
    const text = listingText(listing);
    let score = 55;
    const reasons = [];
    if (/\b(?:iphone|ipad|macbook|thinkpad|legion|nitro|tuf|predator|playstation|nintendo\s+switch|powershot|cyber-?shot|coolpix|exilim)\b/i.test(text)) {
      score += 15;
      reasons.push("Recognizable model family is a rule-based demand signal; your completed-sale history has not validated it yet");
    }
    if (specs.model || specs.cpu || specs.gpu) { score += 8; reasons.push("Identifiable specifications make comparison and resale easier"); }
    if (categoryAudit.penalty < 0) { score += categoryAudit.penalty; reasons.push("Legacy platform receives a penalty in this rule-based heuristic; your recorded sale times have not validated it"); }
    if (/\b(?:JIS|Japanese\s+keyboard|surplus|chromebook|cloudready)\b/i.test(text)) { score -= 15; reasons.push("Regional or converted surplus configuration may narrow demand"); }
    if (fatalFlags.length) { score -= 35; reasons.push("Major disclosed faults severely reduce normal resale demand"); }
    if (/\b(?:64\s*GB)\b/i.test(text) && /\b(?:iphone|ipad)\b/i.test(text)) { score -= 5; reasons.push("Base storage may sell for less than larger variants"); }
    const final = clamp(score, 0, 100);
    return { score: final, label: final >= 75 ? "Fast-moving potential" : final >= 55 ? "Normal demand" : final >= 35 ? "Narrow buyer pool" : "Parts / specialist demand", reasons };
  }

  function aiAdjustmentFor(audit, listing) {
    if (!audit || typeof audit !== "object") return { adjustment: 0, reasons: [], applied: false };
    const confidence = clamp(Number(audit.confidence) || 0, 0, 1);
    if (confidence < 0.55) return { adjustment: 0, reasons: ["AI audit confidence was too low to change the Deal Score"], applied: true };
    const source = listing ? listingText(listing).replace(/\s+/g, " ").toLowerCase() : "";
    const defects = Array.isArray(audit.defects) ? audit.defects : [];
    const supported = defects.filter(defect => {
      const evidence = String(defect?.evidence || "").replace(/\s+/g, " ").trim().toLowerCase();
      return evidence.length >= 5 && source.includes(evidence) && Number(defect.confidence) >= 0.65;
    });
    // Self-reported model confidence or a guessed resale tier cannot create value.
    // Only quoted defects present in the current listing can reduce the score.
    const distinctEvidence = new Set(supported.map(defect => String(defect.evidence).replace(/\s+/g, " ").trim().toLowerCase()));
    const adjustment = distinctEvidence.size ? -Math.min(12, distinctEvidence.size * 4) : 0;
    const reasons = [];
    if (adjustment < 0) reasons.push(`On-device AI audit reduced the score by ${(Math.abs(adjustment) / 10).toFixed(1)} for supported defect or contradiction signals`);
    if (!supported.length) reasons.push("AI notes are advisory; no supported additional defect changed this score");
    return { adjustment, reasons, applied: true };
  }

  function completenessFor(listing, specs) {
    const title = String(listing.title || "").trim();
    const text = String(listing.description || listing.text || "").trim();
    let score = 15;
    if (title.length >= 8) score += 15;
    if (text.length >= 60) score += 15;
    if (text.length >= 140) score += 10;
    if (Number(listing.price) > 0) score += 15;
    score += Math.min(25, Object.keys(specs || {}).length * 5);
    if (listing.location) score += 5;
    return clamp(score, 0, 100);
  }

  function productIdentityFor(listing, specs) {
    if (specs?.model || specs?.cpu || specs?.gpu) return true;
    const title = String(listing.title || "").trim();
    if (title.length < 5 || /^(?:marketplace listing|laptop|phone|camera|computer|gadget|item|for sale)$/i.test(title)) return false;
    // A specific seller title is useful identity evidence even when the item is
    // outside the deliberately small hardware-spec parser.
    return /[a-z]{2,}/i.test(title) && (/[0-9]/.test(title) || title.split(/\s+/).length >= 2);
  }

  function scoreListing(listing, allListings = [], settings = {}, preferenceModel = {}) {
    const trend = trendFor(listing, allListings);
    const placeholder = isPlaceholderPrice(listing, trend);
    const risk = analyzeRisk(listing, placeholder);
    const condition = analyzeCondition(listing);
    const specs = specsFor(listing);
    const detailText = String(listing.description || listing.text || "").trim();
    const hasIdentity = productIdentityFor(listing, specs);
    const cardPreviewOnly = !listing.descriptionComplete && !String(listing.description || "").trim() && listing.descriptionSource === "card-preview";
    const descriptionUnavailable = !cardPreviewOnly && detailText.length < 20;
    const needsDetails = !cardPreviewOnly && (descriptionUnavailable || !hasIdentity);
    const completeness = completenessFor(listing, specs);
    const priceBait = priceBaitFor(listing);
    const price = priceBait.effectivePrice;
    const fatalFlags = fatalFlagsFor(listing);
    const nonWorkingDisclosure = wholeUnitFailureFor(listing);
    const evasionDetected = EVASION_RULES.some(rule => assertedMatch(listingText(listing), rule));
    const repairSignals = repairSignalsFor(listing);
    const confirmedVisual = (Array.isArray(listing.visualAudit?.possibleDefects) ? listing.visualAudit.possibleDefects : []).filter(defect => defect?.confirmed === true);
    const reserveByCategory = new Map(repairSignals.map(item => [item.category, item.suggested]));
    confirmedVisual.forEach((item, index) => {
      const category = item.repairCategory || `visual:${item.id || index}`;
      reserveByCategory.set(category, Math.max(reserveByCategory.get(category) || 0, Math.max(0, Number(item.suggestedCost) || 0)));
    });
    const suggestedRepairReserve = [...reserveByCategory.values()].reduce((sum, value) => sum + value, 0);
    const hasCost = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
    const hasManualRepair = hasCost(listing.repairCost);
    const manualRepairCost = hasManualRepair ? Number(listing.repairCost) : null;
    const repairReserve = hasManualRepair ? manualRepairCost : suggestedRepairReserve;
    const prepCosts = (hasCost(listing.transportCost) ? Number(listing.transportCost) : Math.max(0, Number(settings.defaultCosts) || 0))
      + (hasCost(listing.otherCost) ? Number(listing.otherCost) : 0);
    const costs = repairReserve + prepCosts;
    const manualReference = Math.max(0, Number(listing.manualReferencePrice) || 0) || null;
    const referenceValue = manualReference || (trend.sufficient ? trend.median : null);
    const referenceSource = manualReference ? "manual" : trend.sufficient ? "comparables" : "none";
    const expectedProfit = referenceValue && price && !placeholder.value ? Math.round(referenceValue - price - costs) : null;
    const totalInvestment = price + costs;
    const margin = expectedProfit !== null && totalInvestment > 0 ? expectedProfit / totalInvestment : null;
    const recommendedMaxBuyPrice = referenceValue && !placeholder.value
      ? Math.max(0, Math.floor((referenceValue * 0.72 - costs) / 100) * 100)
      : null;
    const suggestedOffer = price > 0 && !placeholder.value
      ? Math.max(0, Math.floor(Math.min(price * 0.9, recommendedMaxBuyPrice ?? price * 0.9) / 100) * 100)
      : null;
    const reasons = [];
    const personalization = personalizationFor(listing, preferenceModel);
    const categoryAudit = categoryAuditFor(listing, specs);
    const liquidity = liquidityFor(listing, specs, categoryAudit, fatalFlags);
    if (priceBait.detected) { risk.score += 28; risk.reasons.unshift("Possible price bait: the description states a higher price"); }
    if (evasionDetected) { risk.score += 30; risk.reasons.unshift("Seller downplays or shifts responsibility for a repair"); }
    if (nonWorkingDisclosure) risk.score += 12;
    if (fatalFlags.length) { risk.score += 45; risk.reasons.unshift(...fatalFlags); }
    risk.score = clamp(risk.score, 0, 100);
    const components = {
      value: null,
      condition: Math.round(condition.score),
      safety: Math.round(100 - risk.score),
      liquidity: Math.round(liquidity.score),
      completeness: Math.round(completeness)
    };
    let scoreStatus = "provisional";
    let confidence = Math.round(clamp(15 + completeness * 0.25 + trend.count * 6, 15, 55));

    if (referenceValue && price > 0 && !placeholder.value) {
      const discount = (referenceValue - price - costs) / referenceValue;
      // Net return on invested cash drives financial quality. Merely having no
      // disclosed scam/condition flags cannot make a break-even purchase good.
      components.value = Math.round(clamp(35 + margin * 115, 0, 100));
      scoreStatus = "valued";
      confidence = manualReference
        ? 65
        : Math.round(clamp(45 + trend.count * 5 + (trend.quality === "high" ? 8 : trend.quality === "medium" ? 4 : 0), 45, 93));
      const referenceLabel = manualReference ? "your manual reference" : "the robust comparable median";
      if (discount > 0) reasons.push(`Estimated all-in cost is ${Math.round(discount * 100)}% below ${referenceLabel}`);
      else if (discount < 0) reasons.push(`Estimated all-in cost is ${Math.round(Math.abs(discount) * 100)}% above ${referenceLabel}`);
      else reasons.push(`Estimated all-in cost equals ${referenceLabel}; no projected profit`);
    } else {
      reasons.push("Price value is not established; this rating reflects available listing evidence only");
    }
    const buyerPriority = ["balanced", "lowest-price", "profit", "condition", "low-risk", "specs"].includes(settings.buyerPriority) ? settings.buyerPriority : "balanced";
    const priorityLabels = {
      balanced: "Balanced deal", "lowest-price": "Lowest price", profit: "Profit potential",
      condition: "Condition evidence", "low-risk": "Lower risk", specs: "Complete specifications"
    };
    let priorityFit = 50;
    if (buyerPriority === "lowest-price") {
      const priceCeiling = Number(settings.maxPrice) > 0 ? Number(settings.maxPrice) : referenceValue || 0;
      priorityFit = price > 0 && priceCeiling > 0 ? clamp(100 - (price / priceCeiling) * 65, 15, 100) : 45;
    } else if (buyerPriority === "profit") {
      priorityFit = Number.isFinite(expectedProfit) ? clamp(50 + (expectedProfit / Math.max(1, totalInvestment || 1)) * 200, 15, 100) : 45;
    } else if (buyerPriority === "condition") {
      priorityFit = condition.status === "unknown" ? 45 : condition.score;
    } else if (buyerPriority === "low-risk") {
      priorityFit = 100 - risk.score;
    } else if (buyerPriority === "specs") {
      const populatedSpecs = [specs.model, specs.cpu, specs.ramGb, specs.storageGb].filter(value => value !== undefined && value !== null && value !== "").length;
      priorityFit = 35 + populatedSpecs * 16.25;
    }
    let matchScore = 50 + personalization.adjustment * 1.8 + (priorityFit - 50) * 0.24;
    const keywords = String(settings.keywords || "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
    const keywordHaystack = `${listingText(listing)} ${classifyCategory(listingText(listing))}`.toLowerCase();
    if (keywords.length) {
      if (keywords.some(keyword => keywordHaystack.includes(keyword))) {
        matchScore += 14;
      }
    }
    if (Number(settings.maxPrice) > 0 && price > Number(settings.maxPrice)) {
      matchScore -= 24;
    } else if (Number(settings.maxPrice) > 0 && price > 0 && price <= Number(settings.maxPrice)) {
      matchScore += 6;
    }
    matchScore = Math.round(clamp(matchScore, 0, 100));

    let dealScore = components.value === null
      ? 12 + completeness * 0.21 + condition.score * 0.12 + (listing.descriptionComplete ? 4 : 0) + ((specs.model || specs.cpu || specs.gpu) ? 4 : 0) + Math.min(3, trend.count * 1.5)
      : components.value * 0.85 + condition.score * 0.10 + completeness * 0.05;
    dealScore -= risk.score * 0.35;
    const ai = aiAdjustmentFor(listing.localAiAudit, listing);
    dealScore += ai.adjustment;
    ai.reasons.forEach(reason => reasons.push(reason));
    let scoreMethod = "market-valued";
    if (cardPreviewOnly) {
      // Search cards are a lead-ranking pass, not a claim about verified deal
      // quality. Exact identity, visible price, specs and likely liquidity make
      // promising cards rise without requiring the hidden description.
      const specSignals = Object.keys(specs).length;
      dealScore = 28 + completeness * 0.18 + liquidity.score * 0.18 + (hasIdentity ? 8 : 0) + Math.min(8, specSignals * 2);
      if (components.value !== null) dealScore += (components.value - 50) * 0.22;
      dealScore -= risk.score * 0.35;
      dealScore = Math.min(dealScore, 74);
      scoreMethod = "title-estimate";
      scoreStatus = "title-estimate";
      confidence = Math.min(confidence, 30);
      reasons.unshift("Preliminary title estimate; opening the listing automatically reruns the full description-based formula");
    } else if (components.value === null) {
      dealScore = Math.min(dealScore, 54);
      scoreMethod = "evidence-limited";
      reasons.push("Open the full description and scan matching models, or enter your own resale reference");
    }
    if (placeholder.value) {
      dealScore = Math.min(dealScore, 49);
      scoreStatus = "unverified";
      confidence = Math.min(confidence, 30);
      reasons.unshift("Price is unverified and may be a placeholder");
    }
    if (priceBait.detected) {
      dealScore = Math.min(dealScore - 18, 45);
      reasons.unshift(priceBait.evidence);
    } else if (priceBait.descriptionPrice && priceBait.descriptionPrice !== priceBait.displayedPrice) {
      reasons.unshift(`${priceBait.evidence}; calculations use that explicit description price`);
    }
    if (evasionDetected) {
      dealScore = Math.min(dealScore - 15, 35);
      reasons.unshift("Repair-downplaying language detected; severity is unknown until the affected component is tested");
    }
    if (nonWorkingDisclosure) {
      dealScore = Math.min(dealScore - 18, 25);
      reasons.unshift("Seller describes a non-working or parts-only unit");
    }
    const repairRisk = repairSignals.length > 0 || confirmedVisual.length > 0 || condition.status === "reported-defect" || condition.contradictory || ai.adjustment < 0;
    if (repairRisk) dealScore = Math.min(dealScore - 6, 64);
    const paymentRisk = Boolean(assertedMatch(listingText(listing), /\b(?:payment\s+first|deposit\s+first|down\s*payment\s+to\s+reserve|reservation\s+fee)\b/i));
    if (paymentRisk || risk.score >= 50) dealScore = Math.min(dealScore, 35);
    if (expectedProfit !== null) {
      if (expectedProfit < 0) dealScore = Math.min(dealScore, 35);
      else if (expectedProfit === 0) dealScore = Math.min(dealScore, 45);
      else if (margin < 0.15) dealScore = Math.min(dealScore, 54);
    }
    if (fatalFlags.length) {
      dealScore = Math.min(dealScore, 15);
      scoreStatus = "hard-pass";
    }
    const needsCondition = condition.status === "unknown";
    if ((needsDetails || needsCondition) && components.value !== null) {
      dealScore *= 0.55 + completeness * 0.002;
      reasons.push("Incomplete model or condition evidence reduces the rating even when a resale reference exists");
    }
    if (repairReserve || hasManualRepair) reasons.push(`${hasManualRepair ? "Your repair budget" : "Illustrative repair reserve (verify a quote)"}: ₱${repairReserve.toLocaleString("en-PH")}`);
    if (expectedProfit !== null && expectedProfit > 0) reasons.push(`Projected net margin is ₱${expectedProfit.toLocaleString("en-PH")}`);
    risk.reasons.slice(0, 2).forEach(reason => reasons.push(reason));
    const freshness = freshnessFor(listing);
    const score = Math.round(clamp(dealScore, 10, 100)) / 10;
    const makeVerdict = (code, label, tone, reason, nextStep) => ({ code, label, tone, reason, nextStep });
    let verdict;
    if (fatalFlags.length || nonWorkingDisclosure || paymentRisk || risk.score >= 50) verdict = makeVerdict("hard-pass", "High risk", "low", fatalFlags[0] || (nonWorkingDisclosure ? "Whole-unit failure or a parts-only sale is disclosed" : "Payment or listing warning signals need resolution"), "Do not pay in advance. Verify ownership and test the item before considering it.");
    else if (placeholder.value || priceBait.detected) verdict = makeVerdict("needs-price", "Price?", "mid", placeholder.value ? "The full cash price has not been established" : "The card and description show different asking prices", "Ask for the actual cash price and confirm what is included.");
    else if (repairRisk || evasionDetected) verdict = makeVerdict("repair-risk", "Repair risk", "low", "The listing reports a possible fault; cost and severity still need checking", "Inspect the affected part and get a model-specific repair quote before making an offer.");
    else if (cardPreviewOnly && score >= 6.5) verdict = makeVerdict("title-promising", "Worth opening", "high", "The visible title, price, specifications, and demand signals make this a promising lead", "Open the listing; Deal Breaker will automatically read the description and rerate it.");
    else if (cardPreviewOnly && score >= 4.5) verdict = makeVerdict("title-estimate", "Title estimate", "mid", "The card has enough visible information for a preliminary ranking", "Open the listing to automatically check its real price, condition, and disclosed issues.");
    else if (cardPreviewOnly) verdict = makeVerdict("title-weak", "Weak lead", "low", "The visible card provides weak product, price, or resale signals", "Open it only if the title or price still interests you; the description may change this rating.");
    else if (expectedProfit !== null && expectedProfit < 0) verdict = makeVerdict("overpriced", "Overpriced", "low", "The estimated buy-in and costs exceed the resale reference", "Negotiate below the maximum buy price or skip this listing.");
    else if (expectedProfit !== null && (expectedProfit === 0 || margin < 0.15)) verdict = makeVerdict("low-margin", "Low margin", "low", "The estimated return leaves little or no room for unexpected costs", "Negotiate a lower total cost and verify the resale estimate.");
    else if (needsDetails) verdict = makeVerdict("needs-details", descriptionUnavailable ? "Description unavailable" : "Need model", "mid", descriptionUnavailable ? "Facebook did not expose enough seller-description text" : "The product identity is too broad for reliable comparison", descriptionUnavailable ? "Wait for the listing to finish loading, expand Description, then scan again." : "Confirm the exact model or key specification before comparing prices.");
    else if (!referenceValue) verdict = makeVerdict("needs-comps", "Needs comparisons", "mid", `Only ${trend.count} matching asking-price ${trend.count === 1 ? "comparison is" : "comparisons are"} available; ${MIN_COMPARABLES} are required`, "Scan matching model/configuration listings or enter your own resale reference.");
    else if (needsCondition) verdict = makeVerdict("needs-condition", "Needs condition", "mid", "The model and price can be evaluated, but working condition is not stated clearly", "Ask what is not working, what was repaired, and whether every major function can be tested.");
    else if (score >= 7.5) verdict = makeVerdict("good-deal", "Good deal", "high", "The estimated margin is promising against the available reference", "Verify the cash price, ownership, and condition in person before buying.");
    else if (score >= 5.5) verdict = makeVerdict("fair-deal", "Fair deal", "mid", "There may be a workable margin, subject to the assumptions shown", "Verify condition and try negotiating a better purchase price.");
    else verdict = makeVerdict("weak-deal", "Weak deal", "low", "The available margin or warning signals do not support a strong deal", "Review the reasons below and compare other listings before buying.");

    const withinBudget = Number(settings.maxPrice) > 0 ? (!placeholder.value && price > 0 ? price <= Number(settings.maxPrice) : null) : null;
    const keywordMatch = keywords.length ? keywords.some(keyword => keywordHaystack.includes(keyword)) : null;
    const meetsMinimumScore = score >= normalizeMinimumScore(settings.minimumScore ?? settings.minScore ?? 5.5);
    const criteriaReasons = [];
    if (withinBudget === false) criteriaReasons.push("Above your budget");
    if (keywordMatch === false) criteriaReasons.push("Does not match your keywords");
    if (!meetsMinimumScore) criteriaReasons.push("Below your minimum score");
    const criteria = {
      withinBudget, keywordMatch, meetsMinimumScore, reasons: criteriaReasons,
      qualifies: ["good-deal", "fair-deal"].includes(verdict.code) && expectedProfit > 0 && meetsMinimumScore && withinBudget !== false && keywordMatch !== false
    };
    const evidence = {
      label: confidence >= 80 ? "More evidence" : confidence >= 60 ? "Some evidence" : "Limited evidence",
      coverageScore: confidence,
      basis: "Evidence coverage, not an accuracy or safety probability",
      reasons: [
        listing.descriptionComplete ? "Full visible description captured" : "Full description not confirmed",
        manualReference ? "Resale baseline supplied by you, not independently verified" : trend.sufficient ? `${trend.count} matching asking-price comparisons; these are not completed sales` : "No sufficient matching resale baseline",
        "Seller condition statements are claims, not inspection results"
      ]
    };
    const recommendation = verdict.nextStep;
    const specsSummary = Object.entries(specs).map(([key, value]) => `${key}: ${value}`).join(" · ") || "Not identified";
    const ratingFactors = {
      price: placeholder.value ? "Unverified or placeholder price" : priceBait.detected ? `Description price conflict; uses ${priceBait.effectivePrice ? `₱${priceBait.effectivePrice.toLocaleString("en-PH")}` : "unconfirmed"}` : price > 0 ? `₱${price.toLocaleString("en-PH")} (${listing.description ? "description/card" : "card"} evidence)` : "Price missing",
      modelSpecs: specsSummary,
      condition: condition.reasons.length ? `${condition.label}: ${condition.reasons.join("; ")}` : "No condition claim found; unknown is not treated as working",
      repairCosts: repairReserve > 0 ? `₱${repairReserve.toLocaleString("en-PH")} ${hasManualRepair ? "(user-entered estimate)" : "(illustrative reserve; confirm quote)"}` : "No repair amount applied; inspect before relying on this",
      risk: risk.reasons.length ? `Risk score ${risk.score}/100: ${risk.reasons.join("; ")}` : "No explicit text risk signal found",
      comparables: trend.count ? `${trend.count} matching asking-price listing(s), ${trend.exactCount} exact-spec; completed-sale data is not included` : "No matching local asking-price records"
    };

    return {
      score,
      verdict,
      evidence,
      criteria,
      scoreStatus,
      scoreMethod,
      confidence,
      components,
      ratingFactors,
      risk,
      condition,
      placeholder,
      trend,
      referenceValue,
      referenceSource,
      costs,
      repairReserve,
      repairReserveSource: hasManualRepair ? "manual" : suggestedRepairReserve ? "suggested-text-or-confirmed-visual" : "none",
      repairSignals,
      evidenceSnippets: evidenceSnippetsFor(listing),
      prepCosts,
      totalInvestment,
      expectedProfit,
      margin,
      roi: margin === null ? null : margin * 100,
      fairPrice: referenceValue,
      recommendedMaxBuyPrice,
      suggestedOffer,
      scoreEngine: ai.applied ? "hybrid-ai" : "local",
      aiAdjustment: Math.round(ai.adjustment) / 10,
      reasons: [...new Set(reasons)].slice(0, 5),
      category: classifyCategory(listingText(listing)),
      specs,
      personalization,
      buyerPriority,
      buyerPriorityLabel: priorityLabels[buyerPriority],
      priorityFit: Math.round(clamp(priorityFit, 0, 100)),
      matchScore: Math.round(matchScore) / 10,
      liquidity,
      freshness,
      priceBait,
      fatalFlags,
      evasionDetected,
      nonWorkingDisclosure,
      categoryAudit,
      recommendation,
      confidenceLabel: confidence >= 80 ? "high" : confidence >= 60 ? "medium" : confidence >= 40 ? "limited" : "low"
    };
  }

  function buildSearchQuery(listing) {
    const specs = specsFor(listing);
    const tokens = titleTokens(listing.title).slice(0, 5);
    [specs.model, specs.cpu, specs.gpu].filter(Boolean).forEach(value => tokens.push(String(value)));
    return [...new Set(tokens)].slice(0, 7).join(" ");
  }

  // Snapshot consumers can score a complete history in one synchronous batch.
  // The cache exists only for this call: later edits never reuse stale analyses.
  function scoreListings(listings = [], settings = {}, preferenceModel = {}) {
    const previousCache = batchCache;
    batchCache = new WeakMap();
    try {
      return listings.map(listing => scoreListing(listing, listings, settings, preferenceModel));
    } finally {
      batchCache = previousCache;
    }
  }

  const api = { MIN_COMPARABLES, REPAIR_COST_RANGES, parsePrice, normalizeMinimumScore, extractSpecs, classifyCategory, similarity, specsCompatible, comparableExclusionFor, comparableFingerprint, findComparables, trendFor, removePriceOutliers, weightedMedian, isPlaceholderPrice, analyzeRisk, analyzeCondition, extractPriceMentions, extractDescriptionPrices, priceBaitFor, repairSignalsFor, evidenceSnippetsFor, fatalFlagsFor, categoryAuditFor, freshnessFor, liquidityFor, aiAdjustmentFor, completenessFor, scoreListing, scoreListings, buildSearchQuery, preferenceSignals, personalizationFor, median, percentile };
  root.DealLens = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
