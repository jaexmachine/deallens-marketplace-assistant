const assert = require("node:assert/strict");
const test = require("node:test");
const { createSingleFlight, createScanQueue, withTimeout, marketplacePageKey, isContextInvalidated, isDealLensNode, hasMarketplaceMutation, stableImageKey, listingFingerprint } = require("../src/scan-coordinator.js");

test("overlapping scans share one result instead of returning a false zero", async () => {
  let calls = 0;
  let release;
  const task = createSingleFlight(async () => {
    calls += 1;
    await new Promise(resolve => { release = resolve; });
    return { found: 7 };
  });
  const first = task();
  const second = task();
  await Promise.resolve();
  release();
  assert.deepEqual(await first, { found: 7 });
  assert.deepEqual(await second, { found: 7 });
  assert.equal(calls, 1);
});

test("a failed scan releases the lock for the next attempt", async () => {
  let calls = 0;
  const task = createSingleFlight(async () => {
    calls += 1;
    if (calls === 1) throw new Error("temporary failure");
    return { found: 3 };
  });
  await assert.rejects(task(), /temporary failure/);
  assert.deepEqual(await task(), { found: 3 });
  assert.equal(calls, 2);
});

test("an unanswered scan times out instead of keeping the lock forever", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 5, "scan timeout"), /scan timeout/);
});

test("observer helpers ignore DealLens UI mutations", () => {
  const badge = { nodeType: 1, matches: selector => selector.includes(".deallens-badge"), closest: () => null };
  const marketplaceCard = { nodeType: 1, matches: () => false, closest: () => null };
  assert.equal(isDealLensNode(badge), true);
  assert.equal(hasMarketplaceMutation([{ addedNodes: [badge], removedNodes: [] }]), false);
  assert.equal(hasMarketplaceMutation([{ addedNodes: [marketplaceCard], removedNodes: [] }]), true);
});

test("page keys ignore Facebook hosts and tracking parameters", () => {
  const first = marketplacePageKey("https://web.facebook.com/marketplace/item/951158811357567/?ref=browse_tab&tracking=large");
  const second = marketplacePageKey("https://www.facebook.com/marketplace/item/951158811357567/?ref=share");
  assert.equal(first, "/marketplace/item/951158811357567");
  assert.equal(first, second);
});

test("detects invalidated extension contexts", () => {
  assert.equal(isContextInvalidated(new Error("Extension context invalidated.")), true);
  assert.equal(isContextInvalidated(new Error("Network error")), false);
});

test("scan queue coalesces busy mutations and preserves a manual follow-up", async () => {
  const calls = [];
  const releases = [];
  const scan = createScanQueue(async force => {
    calls.push(force);
    await new Promise(resolve => releases.push(resolve));
    return { force, found: calls.length };
  });
  const first = scan(false);
  const mutation = scan(false);
  const manual = scan(true);
  const otherMutation = scan(false);
  assert.deepEqual(calls, [false]);
  releases.shift()();
  await first;
  assert.deepEqual(calls, [false, true]);
  releases.shift()();
  const results = await Promise.all([mutation, manual, otherMutation]);
  assert.ok(results.every(result => result.force === true && result.found === 2));
});

test("failed queued scan still permits the next navigation to run", async () => {
  let calls = 0, release;
  const scan = createScanQueue(async () => {
    calls += 1;
    if (calls === 1) {
      await new Promise(resolve => { release = resolve; });
      throw new Error("stale first page");
    }
    return "latest page";
  });
  const first = scan(false);
  const next = scan(false);
  release();
  await assert.rejects(first, /stale first page/);
  assert.equal(await next, "latest page");
  assert.equal(calls, 2);
});

test("signed image URLs and capture timestamps do not churn listing saves", () => {
  const listing = { title: "iPhone 13", price: 18000, text: "128GB", image: "https://cdn.example/image.jpg?signature=old", capturedAt: "yesterday" };
  assert.equal(listingFingerprint(listing), listingFingerprint({ ...listing, image: "https://cdn.example/image.jpg?signature=new", capturedAt: "today" }));
  assert.notEqual(listingFingerprint(listing), listingFingerprint({ ...listing, price: 19000 }));
  assert.notEqual(listingFingerprint(listing), listingFingerprint({ ...listing, image: "https://cdn.example/other.jpg" }));
  assert.equal(stableImageKey("https://cdn.example/image.jpg?a=b#c"), "https://cdn.example/image.jpg");
});

test("text and href changes trigger scans while status-chip changes do not", () => {
  const ordinary = { nodeType: 1, matches: () => false, closest: () => null };
  const status = { nodeType: 1, matches: () => false, closest: selector => selector.includes("data-deallens-ui") ? {} : null };
  assert.equal(hasMarketplaceMutation([{ type: "characterData", target: { nodeType: 3, parentElement: ordinary } }]), true);
  assert.equal(hasMarketplaceMutation([{ type: "attributes", target: ordinary, attributeName: "href" }]), true);
  assert.equal(hasMarketplaceMutation([{ type: "characterData", target: { nodeType: 3, parentElement: status } }]), false);
});

test("price, condition and delivery filters retain separate scan keys", () => {
  const base = "https://www.facebook.com/marketplace/search?query=laptop&deliveryMethod=";
  assert.notEqual(marketplacePageKey(`${base}local`), marketplacePageKey(`${base}shipping`));
  assert.notEqual(marketplacePageKey(`${base}local&itemCondition=new`), marketplacePageKey(`${base}local&itemCondition=used`));
});
