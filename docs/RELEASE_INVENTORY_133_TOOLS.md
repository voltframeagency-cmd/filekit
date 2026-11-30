# FileKit Pre-Launch Tool-by-Tool Functional Audit & Release Inventory

See [`RELEASE_CAPABILITY_INVENTORY.md`](file:///c:/Users/mahdi/.gemini/antigravity-ide/scratch/FileKit/docs/RELEASE_CAPABILITY_INVENTORY.md), `scripts/verify_all_133_catalog_tools.ts`, and `artifacts/audit_133_tools_results.json` for the corrected 133-entry functional audit, authentic fixture validations, independent output readers, live staging API/UI checks, and separated browser/device attribution.

- **Total Catalog Entries**: **133**
- **Active Routes**: **78 canonical functional tools + 11 redirect aliases = 89 active routes**:
  - **10 `Pass (Engine + Live Staging UI)`** (`/compress-pdf-to-2mb`, `/compress-image-to-200kb`, `/pdf-to-word`, `/pdf-to-jpg`, `/pdf-to-png`, `/convert-audio`, `/mp4-to-wav`, `/word-to-pdf`, `/excel-to-pdf`, `/powerpoint-to-pdf`)
  - **79 `Engine Verified (Staging UI Unverified)`**
- **Gated / Planned Routes**: **44** (24 originally gated + 20 newly gated in pre-launch hardening: 6 MP3-output routes, 8 container-header video routes, 6 minimal CAD/vector routes; excluded from sitemap, navigation, search, and pricing claims; render `<GatedToolNotice />`)
- **Failing / Unverified Active Tools**: **0**
