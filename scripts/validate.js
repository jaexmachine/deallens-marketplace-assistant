const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const required = [
  "manifest.json", "sidepanel.html", "src/background.js", "src/content.js", "src/description-extractor.js", "src/scan-coordinator.js", "src/storage.js", "src/scoring.js", "src/business-metrics.js", "src/ai-auditor.js", "src/vision-auditor.js", "src/sidepanel.js", "styles/content.css", "styles/panel.css", "icons/icon-128.png", "README.md", "PRIVACY.md", "PREMIUM_PLAN.md"
];
const missing = required.filter(file => !fs.existsSync(path.join(root, file)));
if (!fs.existsSync(path.join(root, "src/score-view.js"))) throw new Error("Shared score presenter is missing");
if (missing.length) throw new Error(`Missing required files: ${missing.join(", ")}`);
if (manifest.manifest_version !== 3) throw new Error("Manifest must use version 3");
if (manifest.version !== packageJson.version) throw new Error("Manifest and package versions must match");
if (Number(manifest.minimum_chrome_version) < 116) throw new Error("Badge-triggered side panel opening requires Chrome 116 or later");
const allowedHosts = new Set(["https://facebook.com/marketplace/*", "https://*.facebook.com/marketplace/*"]);
if (!manifest.host_permissions.length || !manifest.host_permissions.every(value => allowedHosts.has(value))) throw new Error("Host permission is broader than Marketplace");
if (!manifest.permissions.includes("scripting")) throw new Error("Scripting permission is required for scanner recovery");
if (!manifest.optional_host_permissions?.includes("https://generativelanguage.googleapis.com/*")) throw new Error("Optional Gemini permission is missing");
if (!manifest.content_scripts?.every(entry => entry.js?.includes("src/scan-coordinator.js") && entry.js?.includes("src/description-extractor.js"))) throw new Error("Content scripts must include description extraction and scan coordination");
const panelHtml = fs.readFileSync(path.join(root, "sidepanel.html"), "utf8");
const coordinatorIndex = panelHtml.indexOf('<script src="src/scan-coordinator.js"></script>');
const panelIndex = panelHtml.indexOf('<script src="src/sidepanel.js"></script>');
if (coordinatorIndex < 0 || panelIndex < 0 || coordinatorIndex > panelIndex) throw new Error("Side panel must load the scan coordinator before sidepanel.js");
if (!manifest.content_scripts.every(entry => entry.js.indexOf("src/score-view.js") >= 0 && entry.js.indexOf("src/score-view.js") < entry.js.indexOf("src/content.js"))) throw new Error("Content must load shared score formatting before the scanner");
if (panelHtml.indexOf('<script src="src/score-view.js"></script>') < 0) throw new Error("Panel must load shared score formatting");
if (panelHtml.indexOf('<script src="src/business-metrics.js"></script>') < 0) throw new Error("Panel must load business outcome calculations");
if (!panelHtml.includes('id="buyerPriority"')) throw new Error("The buyer-priority control is missing from the panel");
const backgroundSource = fs.readFileSync(path.join(root, "src/background.js"), "utf8");
["DEALLENS_UPDATE_LISTINGS", "DEALLENS_SET_WATCH", "DEALLENS_SET_PREFERENCE", "DEALLENS_DISMISS", "DEALLENS_SAVE_SETTINGS"].forEach(messageType => {
  if (!backgroundSource.includes(messageType)) throw new Error(`Background mutation handler is missing ${messageType}`);
});
if (manifest.permissions.includes("cookies")) throw new Error("Cookie permission is not allowed");
console.log(`Validated ${required.length} required files, scanner recovery, narrow Marketplace permissions, and optional BYOK host access.`);
