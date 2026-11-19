// Run current DOM fixtures and save a synthetic panel preview when Playwright
// and Chromium are installed. No Facebook account is accessed.
const path = require("node:path");
process.env.DEALBREAKER_SCREENSHOT ||= path.resolve(__dirname, "../../deallens-panel-preview.png");
require("../tests/browser-regression.js");
