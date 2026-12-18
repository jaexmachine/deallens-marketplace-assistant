# Deal Breaker – Marketplace Deal Finder

Deal Breaker is a Chrome extension for comparing Marketplace listings and tracking electronics flips. Choose a buyer focus, scan visible listings, and review the deal score, estimated margin, and evidence before deciding what to inspect. It uses your existing Facebook session and never sends messages or buys items automatically.

Version 1.0.2 keeps the 1.0–10.0 deal score and adds buyer-focused ranking, an outcome log, and a themed scan-first panel. Click a Marketplace rating badge to open that listing's details in the side panel. Chrome 116 or later is required. Badges and panel cards share one calculation. Missing evidence is shown separately from a disclosed defect or a poor financial deal.

| Indicator | Meaning | Next action |
| --- | --- | --- |
| Price? | Cash price is missing, a placeholder, or conflicting | Confirm the full cash price |
| Needs details | Model or condition information is incomplete | Open the description and ask specific questions |
| Needs comparisons | There is no sufficient matching resale baseline | Scan matching model/configuration listings |
| Repair risk | A fault or unconfirmed repair cost needs checking | Inspect and get a repair quote |
| High risk | Serious failure, ownership or payment warnings | Resolve the warning before proceeding |
| Overpriced / Low margin | Estimated costs leave a loss or little profit | Negotiate or skip |
| Fair deal / Good deal | Estimated margin is supported by the available reference | Verify the item in person |

The score remains numeric with one decimal; an unknown price can display `Price?` instead. Color is accompanied by text. Evidence labels describe what was captured, not a measured probability of safety or accuracy.

The scanner excludes extension badges from seller text, queues follow-up scans during saves, avoids repeated writes caused by image URL signatures, and reads the opened listing without adding its unrelated recommendations. The panel defaults to all scanned results, shows description-price overrides, preserves edits during refresh, and updates cards only when their contents change. Saved manual edits receive priority during history cleanup.

## Feature coverage

- **Deal score:** a transparent 1.0–10.0 rating for every scanned listing.
- **Two-stage rating:** search cards receive a preliminary title estimate; a user-triggered scan of an opened listing reads its visible description and recalculates the same saved listing.
- **Market guidance:** robust comparable asking-price range, reference value, maximum flip-buy price, projected net margin, and ROI.
- **Risk and condition:** placeholder/price-bait alerts, scam language, ownership locks, disclosed failures, Taglish repair wording, and condition notes.
- **Negotiation:** one click copies a contextual offer and opens the listing for manual use in Messenger. Deal Breaker never sends it automatically.
- **Laptop deal log:** records model, CPU, RAM, storage, condition notes, status, estimated costs, actual purchase/repair/transport/sale amounts, and days to sell.
- **Realized results:** the Results tab summarizes only sold records with complete actual amounts. It shows model/spec and purchase-price group sample counts; one sale is labeled as an early signal.
- **Batch analysis:** visible search/category results are analyzed together and accumulated while scrolling.
- **Personalization:** Watch and Remove feedback changes Match Score only, never financial Deal Score.
- **Buyer focus:** choose Balanced, Lowest price, Profit potential, Condition evidence, Lower risk, or Complete specifications. The selected focus changes personal-fit ranking, not deal calculations.
- **Existing session and dark mode:** no separate Facebook login; automatic, light, and dark themes.

## Install

1. Extract `Deal-Breaker-1.0.2.zip` to a permanent folder.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the extracted folder containing `manifest.json`.
6. Pin Deal Breaker to the toolbar.

### Update an existing installation

Replace the files inside the same folder already loaded in Chrome. Do not uninstall the extension or clear its data. Open `chrome://extensions`, reload Deal Breaker, then refresh **every open Marketplace tab** to stop scanners left over from the previous version. Reopen the side panel and scan loaded results. Your saved history and manual edits remain in Chrome storage.

## Use

Open Facebook Marketplace and Deal Breaker. Set **Prioritize** to the buyer focus that matters, then select **Scan this page**. Scroll to load more results and scan again. Click a rating badge on a Marketplace card to open that listing's details. Listings are ranked by buyer fit by default; the separate 1–10 Deal Score remains the financial and evidence rating. Open a listing for its estimated spread, risks, inspection checklist, and optional AI review. **Find comparable listings** opens a search you can scan to improve the local asking-price range.

Use the feedback buttons to explain whether an item is too expensive, the wrong product, in bad condition, or simply uninteresting. This trains Match Score only. Deal progress can be recorded as New, Watching, Contacted, Meetup scheduled, Purchased, Sold, or Rejected; the active pipeline is available from the Deals filter.

At least three strong, outlier-filtered comparable asking-price listings—or your manual reference—are required to estimate market value and projected profit. These are listing asks, not completed sale prices. Each comparison view shows sample count and capture age where available; confidence describes evidence coverage, not sale accuracy. Without enough evidence, the rating is conservative and accompanied by a missing-evidence status. Seller statements about condition remain unverified. Match Score, Risk, and Freshness remain separate from financial Deal Score.

The extension reads a Marketplace description when you open the listing and choose **Scan with Deal Breaker**. The automatic while-scrolling option is off by default on new installs. Contact-like phone numbers and email addresses are redacted before listing text is saved; only Marketplace item links are retained.

**Meets my criteria** requires a fair/good financial verdict, positive estimated margin, and your budget, keywords and minimum score. These preferences affect filtering and Match Score, not the financial calculation. Unknown-condition and risky listings cannot qualify just because they are cheap. Use All on this page to keep lower-rated items visible.

## AI modes

The optional **local text audit** uses Chrome's built-in Prompt API when supported. Listing text stays on the device, and the rules-only scorer remains fully functional without it.

The optional **BYOK photo audit** uploads only images the user explicitly chooses to Google Gemini. The API key is stored only in `chrome.storage.session` and is forgotten when Chrome ends. Images and keys are not added to listing history. All image findings are labelled possible and do not affect costs or scores until the user checks and saves a confirmation.

## Scoring and safety

Deal Breaker uses the higher description price when possible price bait is detected. Net margin is `reference value − (effective asking price + repair reserve + transport/prep)`. ROI divides that net margin by the total investment. The financial score prioritizes this net return; a loss, break-even result, or thin margin cannot qualify as a good flip. Missing model/condition evidence reduces the rating. Ownership and major hardware warnings take priority over attractive prices. The **Results** tab calculates realized profit only when purchase, repair, transport, and sale amounts are all entered; enter 0 for a cost you have confirmed was zero. Groups with one completed sale are not treated as market-wide evidence.

Repair amounts are editable illustrative Philippine reserves, not current supplier quotes. An explicit zero repair/transport cost is honored. Editing repair or other costs no longer removes the default transport allowance. AI cannot increase value based on a guessed liquidity tier; only distinct quoted defects found in the current text can reduce the rating. Old listings lower Freshness only; age alone is not evidence of fraud. Linux/Ubuntu is a verification note rather than an automatic rejection.

Scores are decision support, not guarantees. Inspect in person, verify ownership and serial information, test important functions, and avoid advance payment when you cannot verify the seller or item.

Deal Breaker is not affiliated with, endorsed by, or sponsored by Facebook or Meta.

## Development

Requires Node.js 20+ and `zip`.

```bash
npm test
npm run check
npm run package
```

The package includes the source and regression tests. Automated tests cover scoring, local data sanitization, status changes, migration, actual profit/ROI, incomplete outcomes, and group sample sizes. Manifest and JavaScript syntax validation also run at packaging time. A synthetic 350-listing scoring run is not a live Facebook performance guarantee.

Browser fixtures are included in `tests/browser-regression.js`. They require Playwright and a Chromium browser and run with `npm run test:browser`. They could not execute in the build environment because Chromium is not installed. Live Facebook layout compatibility, rendered UI layout and real-device Chrome AI remain unverified. No automatic purchases, messages or paid API calls were used in testing. There is no independently labelled marketplace dataset here, so no measured listing-accuracy claim is made.

After updating, check one item in both views, change its manual reference/costs, and confirm both ratings update. Test opening a listing and returning to results, two Marketplace tabs, removal, dark mode, and a storage-error retry before relying on the extension for purchases.

Facebook can change its page structure. If scanning stops finding cards, update the extraction heuristics in `src/content.js`.

## Premium concept (not active)

The proposed premium direction is documented in [PREMIUM_PLAN.md](PREMIUM_PLAN.md). Version 1 has no subscription, payment flow, locked features, or premium account requirement.
