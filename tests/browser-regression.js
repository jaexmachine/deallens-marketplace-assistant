/*
 * Deterministic, network-free browser checks for the actual content and panel scripts.
 * Run: node tests/browser-regression.js
 * Requires Playwright plus its Chromium browser (or PLAYWRIGHT_CHROMIUM_EXECUTABLE).
 * These fixtures do not log into Facebook and are not live-site compatibility tests.
 */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const DealLens = require("../src/scoring.js");
const ScoreView = require("../src/score-view.js");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const pageUrl = "https://www.facebook.com/marketplace/search?query=laptop";
const pageKey = "/marketplace/search?query=laptop";
let passed = 0;

function sampleSnapshot() {
  const settings = { maxPrice: 30000, minimumScore: 1, defaultCosts: 500, keywords: "laptop, phone", liveAnalysis: false, theme: "dark" };
  const listings = [
    { id: "101", title: "HP Gaming Laptop", text: "HP Pavilion 15 i5-10300H GTX 1650 16GB RAM 512GB SSD", description: "HP Pavilion 15 i5-10300H GTX 1650 16GB RAM 512GB SSD. Fully working. No issues. Can test at meetup.", descriptionComplete: true, manualReferencePrice: 21000, price: 12500, priceLabel: "₱12,500", location: "Quezon City, NCR", category: "Laptop", url: "https://www.facebook.com/marketplace/item/101/", firstSeenAt: new Date().toISOString(), dealStatus: "new" },
    { id: "102", title: "Lenovo ThinkPad L480", text: "Lenovo ThinkPad L480 i5-8250U 16GB RAM 512GB SSD", price: 11500, priceLabel: "₱11,500", location: "Manila, NCR", category: "Laptop", url: "https://www.facebook.com/marketplace/item/102/", firstSeenAt: new Date().toISOString(), dealStatus: "watching" }
  ];
  listings.forEach(item => {
    item.analysis = DealLens.scoreListing(item, listings, settings);
  });
  return {
    version: manifest.version,
    revision: 100,
    listings,
    settings,
    scores: Object.fromEntries(listings.map(item => [item.id, item.analysis])),
    watchlist: [],
    dismissed: [],
    preferenceModel: { weights: {}, feedbackCount: 0 },
    currentScans: { "4": { tabId: 4, pageKey, url: pageUrl, ids: ["101", "102"], scannedAt: new Date().toISOString() } },
    scanStatuses: { "4": { tabId: 4, pageKey, found: 2, newCount: 2, scannedAt: new Date().toISOString() } },
    selectedId: null
  };
}

function installChromeMock(snapshot) {
  const listeners = new Set();
  const local = { dealLensSettings: snapshot.settings };
  const session = {};
  const fixture = window.__fixture = { snapshot, messages: [], failures: 0, listeners, gets: 0 };
  const read = (data, keys) => keys == null ? { ...data } : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]]));
  const event = () => ({ addListener() {}, removeListener() {} });
  fixture.emit = message => [...listeners].forEach(listener => listener(message, {}, () => {}));
  window.chrome = {
    runtime: {
      id: "deallens-browser-fixture",
      getManifest: () => ({ version: fixture.snapshot.version }),
      onMessage: { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener) },
      sendMessage: async message => {
        fixture.messages.push(structuredClone(message));
        if (message.type === "DEALLENS_GET_STATE") {
          fixture.gets += 1;
          return structuredClone(fixture.snapshot);
        }
        if (message.type === "DEALLENS_RESULTS") {
          if (fixture.failures > 0) {
            fixture.failures -= 1;
            throw new Error("Synthetic save failure");
          }
          return { saved: message.listings.length, newCount: message.listings.length, revision: fixture.snapshot.revision, scores: structuredClone(fixture.snapshot.scores) };
        }
        return { revision: fixture.snapshot.revision, scores: structuredClone(fixture.snapshot.scores) };
      }
    },
    storage: {
      local: {
        get: async keys => {
          if (Array.isArray(keys) && keys.includes("dealLensListings")) throw new Error("UI must consume GET_STATE, not raw saved listing data");
          return read(local, keys);
        },
        set: async values => Object.assign(local, values),
        remove: async keys => (Array.isArray(keys) ? keys : [keys]).forEach(key => delete local[key])
      },
      session: { get: async keys => read(session, keys), set: async values => Object.assign(session, values), remove: async key => { delete session[key]; } },
      onChanged: event()
    },
    tabs: {
      query: async () => [{ id: 4, active: true, url: "https://www.facebook.com/marketplace/search?query=laptop" }],
      sendMessage: async () => ({ ready: true, version: fixture.snapshot.version }),
      create: async () => ({}),
      onActivated: event(),
      onUpdated: event()
    },
    scripting: { insertCSS: async () => {}, executeScript: async () => {} },
    permissions: { contains: async () => false, request: async () => false }
  };
  window.confirm = () => true;
}

const listingFixture = `<!doctype html><html><body><main role="main"><section id="results">
  <article id="card101"><a href="/marketplace/item/101/?tracking=ignored"><img alt="HP Gaming Laptop"></a>
    <a href="/marketplace/item/101/"><div>₱12,500</div><div>HP Gaming Laptop</div><div>Quezon City, NCR</div></a>
  </article>
  <article id="card102"><a href="/marketplace/item/102/"><div>₱11,500</div><div>Lenovo ThinkPad L480</div><div>Manila, NCR</div></a></article>
</section></main></body></html>`;

async function run(name, action) {
  await action();
  passed += 1;
  console.log(`PASS ${name}`);
}

async function contentChecks(browser) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: listingFixture }));
  await page.addInitScript(installChromeMock, sampleSnapshot());
  await page.goto(pageUrl);
  for (const file of ["scoring.js", "score-view.js", "description-extractor.js", "scan-coordinator.js", "content.js"]) {
    await page.addScriptTag({ content: fs.readFileSync(path.join(root, "src", file), "utf8") });
  }
  await page.waitForFunction(() => window.__dealBreakerScanner?.scanPage);
  await page.evaluate(() => window.__dealBreakerScanner.scanPage(true));

  await run("content: shared numeric scores and explicit evidence labels isolate adjacent cards", async () => {
    for (const id of ["101", "102"]) {
      const view = ScoreView.presentation(sampleSnapshot().scores[id]);
      assert.equal(await page.locator(`#card${id} .deallens-badge-value`).textContent(), view.label);
      assert.equal(await page.locator(`#card${id} .deallens-badge-status`).textContent(), view.statusLabel);
      assert.doesNotMatch(await page.locator(`#card${id} .deallens-badge`).textContent(), /~/);
    }
    assert.equal(await page.locator(".deallens-badge").count(), 2);
    const rows = await page.evaluate(() => __fixture.messages.filter(message => message.type === "DEALLENS_RESULTS").at(-1).listings);
    assert.equal(rows.length, 2);
    assert.match(rows.find(item => item.id === "101").title, /HP Gaming Laptop/);
    assert.doesNotMatch(rows.find(item => item.id === "101").text, /Lenovo|Manila,/);
  });

  await run("content: own badges never contaminate extracted title, location or text", async () => {
    await page.evaluate(() => window.__dealBreakerScanner.scanPage(true));
    const rows = await page.evaluate(() => __fixture.messages.filter(message => message.type === "DEALLENS_RESULTS").at(-1).listings);
    const labels = Object.values(sampleSnapshot().scores).map(analysis => ScoreView.presentation(analysis).statusLabel).filter(Boolean);
    for (const item of rows) {
      const text = `${item.title}\n${item.location}\n${item.text}`;
      assert.doesNotMatch(text, /(?:Deal Breaker|Scan with)/);
      for (const label of labels) assert.ok(!text.includes(label), `Own badge label leaked: ${label}`);
    }
  });

  await run("content: stale score messages cannot overwrite a newer revision", async () => {
    await page.evaluate(() => {
      const updated = structuredClone(__fixture.snapshot.scores);
      updated["101"].score = 9.1;
      __fixture.snapshot.scores = updated;
      __fixture.snapshot.revision = 102;
      __fixture.emit({ type: "DEALLENS_SCORES", revision: 102, scores: updated });
      const stale = structuredClone(updated);
      stale["101"].score = 2.1;
      __fixture.emit({ type: "DEALLENS_SCORES", revision: 101, scores: stale });
    });
    assert.equal(await page.locator('.deallens-badge[data-id="101"] .deallens-badge-value').textContent(), "9.1");
  });

  await run("content: virtualized replacement card regains its canonical badge", async () => {
    await page.evaluate(() => {
      const existing = document.querySelector("#card101");
      const replacement = existing.cloneNode(true);
      replacement.querySelectorAll(".deallens-badge").forEach(node => node.remove());
      existing.replaceWith(replacement);
    });
    await page.evaluate(() => window.__dealBreakerScanner.scanPage(false));
    assert.equal(await page.locator('#card101 .deallens-badge[data-id="101"] .deallens-badge-value').textContent(), "9.1");
  });

  await run("content: failed saves do not mark new listing as permanently scanned", async () => {
    await page.evaluate(() => {
      const card = document.createElement("article");
      card.innerHTML = '<a href="/marketplace/item/103/"><div>₱8,000</div><div>Dell Latitude 5400</div><div>Pasig, NCR</div></a>';
      document.querySelector("#results").append(card);
      __fixture.failures = 1;
    });
    const failure = await page.evaluate(async () => {
      try { await window.__dealBreakerScanner.scanPage(false); return ""; }
      catch (error) { return error.message; }
    });
    assert.match(failure, /Synthetic save failure/);
    await page.evaluate(() => window.__dealBreakerScanner.scanPage(false));
    const retried = await page.evaluate(() => __fixture.messages.filter(message => message.type === "DEALLENS_RESULTS").at(-1).listings.map(item => item.id));
    assert.ok(retried.includes("103"));
  });

  await run("content: reinjection replaces the old listener and keeps one scan control", async () => {
    const before = await page.evaluate(() => __fixture.listeners.size);
    await page.addScriptTag({ content: fs.readFileSync(path.join(root, "src/content.js"), "utf8") });
    const after = await page.evaluate(() => __fixture.listeners.size);
    assert.equal(after, before);
    assert.equal(await page.locator("#deallens-scan-control").count(), 1);
    await page.locator('.deallens-badge[data-id="101"]').click();
    assert.equal(await page.evaluate(() => __fixture.messages.filter(message => message.type === "DEALLENS_OPEN_DETAILS").length), 1);
  });
  assert.deepEqual(errors, [], `Unexpected content script errors: ${errors.join("; ")}`);
  await page.close();
}

async function panelChecks(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 860 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(installChromeMock, sampleSnapshot());
  await page.route("**/*", async route => {
    const requested = new URL(route.request().url());
    if (requested.hostname !== "fixture.invalid") return route.abort();
    const filename = path.resolve(root, `.${requested.pathname}`);
    if (!filename.startsWith(`${root}${path.sep}`)) return route.abort();
    let body = fs.readFileSync(filename, "utf8");
    if (filename.endsWith(`${path.sep}sidepanel.js`)) {
      body = 'DealLens.scoreListing = () => { throw new Error("Panel attempted independent scoring"); };\n' + body;
    }
    const contentType = filename.endsWith(".js") ? "application/javascript" : filename.endsWith(".css") ? "text/css" : "text/html";
    return route.fulfill({ contentType, body });
  });
  await page.goto("https://fixture.invalid/sidepanel.html");
  await page.waitForSelector('#listingList .listing-card[data-id="101"]');

  await run("panel: renders canonical snapshot without independently scoring", async () => {
    for (const id of ["101", "102"]) {
      const view = ScoreView.presentation(sampleSnapshot().scores[id]);
      assert.equal(await page.locator(`#listingList [data-id="${id}"] .score-bubble`).textContent(), view.label);
      assert.equal(await page.locator(`#listingList [data-id="${id}"] .listing-verdict strong`).textContent(), view.statusLabel);
    }
    assert.equal(await page.locator("#totalCount").textContent(), "2");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    assert.ok(await page.evaluate(() => __fixture.gets > 0));
  });
  await run("panel: labels explain missing value evidence without a tilde or fake good deal", async () => {
    const text = await page.locator('#listingList [data-id="102"]').textContent();
    assert.doesNotMatch(text, /~/);
    assert.match(text, /Needs comparisons|Needs details|Need specs|Check specs|Check details|Not enough comps/i);
    assert.doesNotMatch(text, /Good deal|High profit/i);
  });

  await run("panel: settings draft survives incoming score updates", async () => {
    await page.locator('[data-tab="settings"]').click();
    await page.locator('[name="minimumScore"]').fill("7.7");
    await page.locator('[name="keywords"]').fill("camera only draft");
    await page.evaluate(() => {
      __fixture.snapshot.revision = 103;
      __fixture.snapshot.listings[0].analysis.score = 9.2;
      __fixture.snapshot.scores["101"].score = 9.2;
      __fixture.emit({ type: "DEALLENS_UPDATED", revision: 103 });
    });
    await page.waitForFunction(() => document.querySelector('#listingList [data-id="101"] .score-bubble')?.textContent === "9.2");
    assert.equal(await page.locator('[name="minimumScore"]').inputValue(), "7.7");
    assert.equal(await page.locator('[name="keywords"]').inputValue(), "camera only draft");
  });

  await run("panel: open details update rating without destroying valuation drafts", async () => {
    await page.locator('[data-tab="deals"]').click();
    await page.locator('#listingList [data-id="101"]').click();
    await page.locator("#referencePrice").fill("34567");
    await page.evaluate(() => {
      __fixture.snapshot.revision = 104;
      __fixture.snapshot.listings[0].analysis.score = 7.8;
      __fixture.snapshot.scores["101"].score = 7.8;
      __fixture.emit({ type: "DEALLENS_UPDATED", revision: 104 });
    });
    await page.waitForFunction(() => document.querySelector("#detailContent .score-bubble")?.textContent === "7.8");
    assert.equal(await page.locator("#referencePrice").inputValue(), "34567");
    assert.equal(await page.locator("#detailDialog").evaluate(node => node.open), true);
  });

  await run("panel: older snapshots cannot regress current ratings", async () => {
    await page.evaluate(() => {
      __fixture.snapshot.revision = 99;
      __fixture.snapshot.listings[0].analysis.score = 1.1;
      __fixture.snapshot.scores["101"].score = 1.1;
      __fixture.emit({ type: "DEALLENS_UPDATED", revision: 99 });
    });
    // Wait only for the application's documented 120 ms refresh debounce.
    await page.waitForTimeout(180);
    assert.equal(await page.locator("#detailContent .score-bubble").textContent(), "7.8");
    assert.equal(await page.locator('#listingList [data-id="101"] .score-bubble').textContent(), "7.8");
  });
  assert.deepEqual(errors, [], `Unexpected panel errors: ${errors.join("; ")}`);
  if (process.env.DEALBREAKER_SCREENSHOT) {
    await page.locator("#detailDialog").evaluate(node => node.close());
    await page.screenshot({ path: path.resolve(process.env.DEALBREAKER_SCREENSHOT), fullPage: true });
  }
  await page.close();
}

(async () => {
  const options = { headless: true };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) options.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const browser = await chromium.launch(options);
  try {
    await contentChecks(browser);
    await panelChecks(browser);
    console.log(`${passed} deterministic browser regression checks passed. No live Facebook session was used.`);
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
