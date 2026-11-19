const assert = require("node:assert/strict");
const test = require("node:test");
const Description = require("../src/description-extractor.js");

test("extracts full description and stops before seller information", () => {
  const text = `Marketplace listing\nDescription\nActual price is ₱9,000 fixed\nMay lines sa screen\nSee more\nSeller information\nJuan Dela Cruz`;
  assert.equal(Description.descriptionFromLines(text), "Actual price is ₱9,000 fixed May lines sa screen");
});

test("supports Facebook Details and About this item section labels", () => {
  assert.equal(Description.descriptionFromLines("Details\nCondition\nUsed - Good\nCore i5 16GB RAM\nSeller information"), "Condition Used - Good Core i5 16GB RAM");
  assert.equal(Description.descriptionFromLines("About this item\nFully working, can test\nLocation is approximate"), "Fully working, can test");
});

test("supports Filipino and accessibility description headings", () => {
  assert.equal(Description.descriptionFromLines("Paglalarawan\nAktwal na presyo ₱9,000\nImpormasyon ng seller"), "Aktwal na presyo ₱9,000");
  const doc = docFixture({ roots: [element("main", {}, element("div", { "aria-label": "Description" }), element("div", {}, "Actual cash ₱9,000, fully working"), element("div", {}, "Seller information"))] });
  assert.equal(Description.extract(doc), "Actual cash ₱9,000, fully working");
});

test("does not mistake unrelated page text for a description", () => {
  assert.equal(Description.descriptionFromLines("Laptop\n₱5,000\nSeller information"), "");
});

// Small deterministic DOM fixture keeps the suite dependency-free. Browser
// rendering is not needed to exercise section choice and metadata attribution.
function element(tag, attributes = {}, ...children) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attributes,
    childNodes: children.flat().map(child => typeof child === "string" ? { nodeType: 3, textContent: child } : child),
    get children() { return this.childNodes.filter(child => child.nodeType === 1); },
    get textContent() { return this.childNodes.map(child => child.textContent).join(""); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    matches(selector) {
      return selector.split(",").some(part => {
        const token = part.trim();
        if (token.startsWith("#")) return this.attributes.id === token.slice(1);
        if (token.startsWith(".")) return (this.attributes.class || "").split(" ").includes(token.slice(1));
        const attr = token.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attr) return attr[2] === undefined ? attr[1] in this.attributes : this.attributes[attr[1]] === attr[2];
        return this.tagName.toLowerCase() === token.toLowerCase();
      });
    },
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; },
    querySelectorAll(selector) {
      return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
    },
    click() { this.clicked = true; }
  };
  node.childNodes.forEach(child => { child.parentElement = node; });
  return node;
}

function docFixture({ roots = [], meta = {}, structured = [], id = "123" } = {}) {
  const body = element("body", {}, roots);
  return {
    location: { href: `https://www.facebook.com/marketplace/item/${id}/` },
    defaultView: { getComputedStyle: node => ({ display: node.attributes.style === "display:none" ? "none" : "block", visibility: "visible" }) },
    querySelectorAll(selector) {
      if (selector === 'script[type="application/ld+json"]') return structured.map(value => ({ textContent: JSON.stringify(value) }));
      return body.querySelectorAll(selector);
    },
    querySelector(selector) {
      const property = selector.match(/meta\[property="([^"]+)"\]/)?.[1];
      return property && meta[property] ? { content: meta[property] } : null;
    }
  };
}

function section(text, ...extra) {
  return element("section", {}, element("h2", {}, "Description"), element("div", {}, text), extra);
}

test("chooses the nearest description section, not long sidebar or metadata text", () => {
  const main = element("main", {}, section("Actual cash ₱9,000. May lines sa screen."),
    element("aside", {}, "Samsung Galaxy not working battery 5,000 ".repeat(30)),
    element("div", {}, "Seller information"), element("div", {}, "Private seller name"));
  const doc = docFixture({ roots: [main], meta: { "og:url": "/marketplace/item/123/", "og:description": "Wrong old content ".repeat(100) } });
  assert.deepEqual(Description.extractResult(doc), { text: "Actual cash ₱9,000. May lines sa screen.", source: "full-detail", complete: true });
});

test("prefers visible listing dialog over the search results behind it", () => {
  const doc = docFixture({ roots: [element("main", {}, section("An unrelated search description")),
    element("div", { role: "dialog" }, section("The opened laptop actual cash ₱9,000"))] });
  assert.equal(Description.extract(doc), "The opened laptop actual cash ₱9,000");
});

test("ignores hidden descriptions and injected extension badges", () => {
  const hidden = element("div", { "aria-hidden": "true" }, section("Old hidden device locked to owner"));
  const active = section("Working unit, original charger included", element("button", { class: "deallens-badge" }, "Scam warning repair 9,000"));
  const doc = docFixture({ roots: [element("main", {}, hidden, active)] });
  assert.equal(Description.extract(doc), "Working unit, original charger included");
});

test("collapsed descriptions are previews and only their expansion button is clicked", () => {
  const unrelated = element("button", {}, "See more");
  const target = element("button", {}, "See more");
  const doc = docFixture({ roots: [element("main", {}, section("Actual price ₱9k. Full condition details", target), unrelated)] });
  assert.equal(Description.extractResult(doc).complete, false);
  assert.equal(Description.extractResult(doc).source, "detail-preview");
  assert.equal(Description.expand(doc), 1);
  assert.equal(target.clicked, true);
  assert.equal(unrelated.clicked, undefined);
});

test("ellipsis and length truncation never claim full description coverage", () => {
  const shortened = docFixture({ roots: [element("main", {}, section("Working laptop, but…"))] });
  assert.equal(Description.extractResult(shortened).complete, false);
  const long = docFixture({ roots: [element("main", {}, section("A".repeat(7000)))] });
  assert.equal(Description.extractResult(long).text.length, 6000);
  assert.equal(Description.extractResult(long).complete, false);
});

test("recommendation links terminate description text before another item's details", () => {
  const doc = docFixture({ roots: [element("main", {}, element("h2", {}, "Description"),
    element("div", {}, "Actual cash ₱8,000, working laptop"),
    element("a", { href: "/marketplace/item/999/" }, "₱3,000 locked phone"),
    element("div", {}, "Broken battery and cracked screen"))] });
  assert.equal(Description.extract(doc), "Actual cash ₱8,000, working laptop");
});

test("structured data must belong to this exact item and remains unverified preview", () => {
  const doc = docFixture({ structured: [
    { "@type": "Product", url: "/marketplace/item/999/", description: "Wrong laptop, locked to owner" },
    { "@graph": [{ "@type": "Product", url: "/marketplace/item/123/", description: "Matched description cash ₱9,000" }] }
  ] });
  assert.deepEqual(Description.extractResult(doc), { text: "Matched description cash ₱9,000", source: "detail-structured", complete: false });
});

test("rejects unlinked structured data and stale OpenGraph descriptions after navigation", () => {
  const doc = docFixture({ structured: [{ "@type": "Product", description: "Could belong to any device" }],
    meta: { "og:url": "/marketplace/item/999/", "og:description": "Stale previous item description" } });
  assert.deepEqual(Description.extractResult(doc), { text: "", source: "none", complete: false });
});

test("matched metadata is usable but never labeled full detail", () => {
  const doc = docFixture({ meta: { "og:url": "https://web.facebook.com/marketplace/item/123/", "og:description": "Preview cash ₱9,000" } });
  assert.deepEqual(Description.extractResult(doc), { text: "Preview cash ₱9,000", source: "detail-meta", complete: false });
});

test("non-detail pages do not extract arbitrary descriptions or click more buttons", () => {
  const button = element("button", {}, "See more");
  const doc = docFixture({ roots: [element("main", {}, section("Search results with product previews", button))] });
  doc.location.href = "https://www.facebook.com/marketplace/search/?query=laptop";
  assert.equal(Description.extract(doc), "");
  assert.equal(Description.expand(doc), 0);
});
