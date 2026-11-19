(function initDealBreakerDescription(root) {
  "use strict";

  const LIMIT = 6000;
  const BOUNDARIES = /^(?:Seller information|Impormasyon ng seller|About (?:this seller|the seller)|Location(?: is approximate)?|Tinatayang lokasyon|Marketplace profile|Meetup preferences|Sponsored|Related searches|Related listings|You may also like|Similar (?:items|listings)|More (?:from this seller|like this)|Report listing|Share listing|Send seller a message|Seller details|Message seller|Message|Make offer|Save|Share|Notifications|Your listings)$/i;
  const DESCRIPTION_HEADING = /^(?:Description|Item description|About this item|Details|Paglalarawan|Mga detalye)$/i;
  const NOISE = /^(?:See more|See less|Show more|Show less|Tingnan pa|Ipakita pa|Translate|Rate this translation|Description|Item description|About this item|Details|Paglalarawan|Mga detalye)$/i;
  const MORE = /^(?:See more|Show more|Tingnan pa|Ipakita pa)$/i;
  const HEADING_SELECTOR = 'h1, h2, h3, h4, span, div, [role="heading"], [aria-label]';
  const BUTTON_SELECTOR = 'button, [role="button"]';
  const EXCLUDED_SELECTOR = '[hidden], [aria-hidden="true"], aside, nav, [role="complementary"], [data-deallens-ui], #deallens-scan-control, .deallens-badge';
  const BLOCK_TAGS = /^(?:DIV|P|SECTION|ARTICLE|H[1-6]|LI|UL|OL|HEADER|FOOTER|MAIN)$/;

  function clean(value) {
    return String(value || "").replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
  }

  function lines(value) {
    return String(value || "").split(/\n+/).map(clean).filter(Boolean);
  }

  function collectDescription(values) {
    const rows = Array.isArray(values) ? values.map(clean).filter(Boolean) : lines(values);
    const heading = rows.findIndex(row => DESCRIPTION_HEADING.test(row));
    if (heading < 0) return "";
    const collected = [];
    for (const row of rows.slice(heading + 1)) {
      if (BOUNDARIES.test(row)) break;
      if (NOISE.test(row)) continue;
      if (!collected.length && /^(?:Listed|Updated)\s+/i.test(row)) continue;
      collected.push(row);
    }
    return clean(collected.join(" "));
  }

  function descriptionFromLines(values) {
    return collectDescription(values).slice(0, LIMIT);
  }

  function itemId(value) {
    return String(value || "").match(/\/marketplace\/item\/(\d+)(?:[/?#]|$)/)?.[1] || "";
  }

  function visible(node, doc) {
    if (!node || node.closest?.(EXCLUDED_SELECTOR)) return false;
    for (let current = node; current; current = current.parentElement) {
      const style = doc.defaultView?.getComputedStyle?.(current);
      if (style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse") return false;
    }
    return true;
  }

  // Broad parent innerText can contain recommendations and extension badges.
  function sectionText(node, doc, currentId) {
    if (!node || !visible(node, doc)) return "";
    if (/^(?:SCRIPT|STYLE|NOSCRIPT|INPUT|TEXTAREA)$/i.test(node.tagName || "")) return "";
    const ownLabel = clean(node.textContent) || clean(node.getAttribute?.("aria-label"));
    if (NOISE.test(ownLabel)) return "\n" + ownLabel + "\n";
    const href = node.getAttribute?.("href");
    if (href && itemId(href) && itemId(href) !== currentId) return "\nRelated listings\n";
    const children = node.childNodes;
    if (!children) return node.innerText || node.textContent || "";
    const content = [...children].map(child => child.nodeType === 3
      ? child.textContent || ""
      : child.nodeType === 1 ? sectionText(child, doc, currentId) : "").join("");
    if (node.tagName === "BR") return "\n";
    return BLOCK_TAGS.test(node.tagName || "") ? "\n" + content + "\n" : content;
  }

  function scopes(doc) {
    // Prefer an opened Marketplace modal over the search results behind it.
    const dialogs = [...(doc.querySelectorAll?.('[role="dialog"]') || [])].filter(node => visible(node, doc));
    const mains = [...(doc.querySelectorAll?.('[role="main"], main') || [])].filter(node => visible(node, doc));
    return [...dialogs, ...mains];
  }

  function descriptionSection(doc) {
    const currentId = itemId(doc.location?.href || doc.URL);
    if (!currentId) return null;
    for (const scope of scopes(doc)) {
      const headings = [...(scope.querySelectorAll?.(HEADING_SELECTOR) || [])]
        .filter(node => visible(node, doc) && DESCRIPTION_HEADING.test(clean(node.textContent) || clean(node.getAttribute?.("aria-label"))))
        .filter(node => ![...(node.children || [])].some(child => DESCRIPTION_HEADING.test(clean(child.textContent) || clean(child.getAttribute?.("aria-label")))));
      for (const heading of headings.slice(0, 12)) {
        let node = heading.parentElement;
        for (let depth = 0; depth < 5 && node; depth += 1, node = node.parentElement) {
          const text = collectDescription(sectionText(node, doc, currentId));
          // Choose the nearest usable container, never the longest page text.
          if (text.length >= 8) return { node, text, currentId };
          if (node === scope) break;
        }
      }
    }
    return null;
  }

  function collapsedButtons(section, doc) {
    return [...(section.querySelectorAll?.(BUTTON_SELECTOR) || [])]
      .filter(button => visible(button, doc) && MORE.test(clean(button.textContent)));
  }

  function structuredDescription(doc, currentId) {
    for (const script of [...(doc.querySelectorAll?.('script[type="application/ld+json"]') || [])]) {
      try {
        const parsed = JSON.parse(script.textContent || "null");
        const queue = Array.isArray(parsed) ? [...parsed] : [parsed];
        let inspected = 0;
        while (queue.length && inspected++ < 100) {
          const value = queue.shift();
          if (!value || typeof value !== "object") continue;
          const identities = [value.url, value["@id"], value.mainEntityOfPage, value.mainEntityOfPage?.["@id"], value.offers?.url];
          const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
          if (types.includes("Product") && identities.some(identity => itemId(identity) === currentId) && typeof value.description === "string") {
            const text = clean(value.description);
            if (text.length >= 8) return { text: text.slice(0, LIMIT), source: "detail-structured", complete: false };
          }
          if (Array.isArray(value["@graph"])) queue.push(...value["@graph"]);
          if (value.mainEntity && typeof value.mainEntity === "object") queue.push(value.mainEntity);
        }
      } catch { /* Ignore unrelated malformed structured data. */ }
    }
    return null;
  }

  function extractResult(doc) {
    const currentId = itemId(doc.location?.href || doc.URL);
    if (!currentId) return { text: "", source: "none", complete: false };
    const section = descriptionSection(doc);
    if (section) {
      const complete = !collapsedButtons(section.node, doc).length && !/(?:…|\.{3})\s*$/.test(section.text) && section.text.length <= LIMIT;
      return { text: section.text.slice(0, LIMIT), source: complete ? "full-detail" : "detail-preview", complete };
    }
    const structured = structuredDescription(doc, currentId);
    if (structured) return structured;
    // SPA navigation can leave stale OpenGraph metadata for the previous item.
    const metaUrl = doc.querySelector?.('meta[property="og:url"]')?.content;
    const meta = clean(doc.querySelector?.('meta[property="og:description"]')?.content || "");
    if (itemId(metaUrl) === currentId && meta.length >= 8 && !/^Facebook$/i.test(meta)) {
      return { text: meta.slice(0, LIMIT), source: "detail-meta", complete: false };
    }
    return { text: "", source: "none", complete: false };
  }

  function extract(doc) {
    return extractResult(doc).text;
  }

  function expand(doc) {
    const section = descriptionSection(doc);
    if (!section) return 0;
    const button = collapsedButtons(section.node, doc)[0];
    if (!button) return 0;
    button.click();
    return 1;
  }

  root.DealBreakerDescription = { clean, lines, descriptionFromLines, extractResult, extract, expand };
  if (typeof module !== "undefined" && module.exports) module.exports = root.DealBreakerDescription;
})(typeof globalThis !== "undefined" ? globalThis : this);
