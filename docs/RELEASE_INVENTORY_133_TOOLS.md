# FileKit Pre-Launch Tool-by-Tool Functional Audit & Release Inventory

See [`RELEASE_CAPABILITY_INVENTORY.md`](file:///c:/Users/mahdi/.gemini/antigravity-ide/scratch/FileKit/docs/RELEASE_CAPABILITY_INVENTORY.md), [`staging_89_routes_ui_results.json`](file:///c:/Users/mahdi/.gemini/antigravity-ide/scratch/FileKit/artifacts/staging_89_routes_ui_results.json), [`staging_multibrowser_results.json`](file:///c:/Users/mahdi/.gemini/antigravity-ide/scratch/FileKit/artifacts/staging_multibrowser_results.json), and [`staging_firefox_representative_results.json`](file:///c:/Users/mahdi/.gemini/antigravity-ide/scratch/FileKit/artifacts/staging_firefox_representative_results.json) for full machine-verified details against **`https://a0ab18fc.filekit-staging.pages.dev`** (`DEPLOYMENT_ID: a0ab18fc`).

- **Pinned Staging Deployment**: `a0ab18fc` (`https://a0ab18fc.filekit-staging.pages.dev`)
- **Total Catalog Entries**: **133**
- **Canonical Tools — Browser UI Verified**: **78/78** (Playwright Chromium `149.0.7827.55` upload -> settings -> UI download -> independent reader + invalid-input recovery)
- **Active Redirect Aliases — HTTP `308` Verified**: **11/11** (`Location` header -> canonical slug + Chromium landing; mapped separately to canonical workflows)
- **Engine-Only Remaining**: **0**
- **Gated / Planned Routes**: **44** (excluded from sitemap, nav, search, and pricing claims; render `<GatedToolNotice />`)
- **Failed / Untested Active Routes**: **0**
- **Cross-Browser & Physical Devices**: Chromium `149.0.7827.55` (CLOSED: all 89 active routes); Linux Firefox `151.0` (CLOSED: representative `16/16 PASS` on GitHub Actions run `46721122829` at commit `381feaf`; Windows Firefox `newPage` hangs); WebKit `26.5` desktop + `390x844` mobile representative flows (`.mp3`/`.mp4` Windows WebKit codec UNVERIFIED); physical iPhone Safari / Android Chrome UNVERIFIED.
