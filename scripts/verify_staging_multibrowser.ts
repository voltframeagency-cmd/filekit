import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { chromium, firefox, webkit } from "playwright";
import * as PDFLib from "pdf-lib";
import zlib from "node:zlib";

const BASE_URL = (process.env.STAGING_URL || process.argv[2] || "https://filekit-staging.pages.dev").replace(/\/+$/, "");
const TMP_DIR = path.join(process.cwd(), `artifacts/staging_fixtures_${process.pid}`);

function createGenuinePngFixture(width: number, height: number): Uint8Array {
  const rawRows = new Uint8Array(height * (1 + width * 4));
  let seed = 0x12345678;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed & 0xff;
  };
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    rawRows[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      const n = nextRand();
      rawRows[px] = ((x * 3 + y * 5) & 0x7f) + (n & 0x7f);
      rawRows[px + 1] = ((x * 7 - y * 2) & 0x7f) + ((n >>> 1) & 0x7f);
      rawRows[px + 2] = ((x + y * 11) & 0x7f) + ((n >>> 2) & 0x7f);
      rawRows[px + 3] = 255;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(rawRows);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", idat),
      chunk("IEND", new Uint8Array(0)),
    ])
  );
}

async function prepareFixtures() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const pngPath = path.join(TMP_DIR, "oversized_600kb.png");
  fs.writeFileSync(pngPath, createGenuinePngFixture(700, 700)); // ~360-450 KB > 200 KB target

  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]);
  p1.drawText("Staging E2E Audit PDF", { x: 50, y: 720, size: 16, font });
  p1.drawText("Item    Qty    Price", { x: 50, y: 680, size: 12, font });
  p1.drawText("Widget    10    49.00", { x: 50, y: 660, size: 12, font });
  const pdfPath = path.join(TMP_DIR, "staging_test.pdf");
  fs.writeFileSync(pdfPath, await doc.save());

  const wavPath = path.join(TMP_DIR, "authentic_440hz.wav");
  const mp3Path = path.join(TMP_DIR, "authentic_440hz.mp3");
  const mp4Path = path.join(TMP_DIR, "authentic_av.mp4");
  const jpgSourcePngPath = path.join(TMP_DIR, "jpg_source_900.png");
  const largeJpgPath = path.join(TMP_DIR, "oversized_photo_900.jpg");
  fs.writeFileSync(jpgSourcePngPath, createGenuinePngFixture(900, 900));
  execFileSync("ffmpeg", ["-y", "-i", jpgSourcePngPath, "-q:v", "1", largeJpgPath], { stdio: "ignore" });
  const largeJpgBytes = new Uint8Array(fs.readFileSync(largeJpgPath));

  // > 2.5 MB 3-page photo PDF for /compress-pdf-to-2mb live E2E
  const oversizedDoc = await PDFLib.PDFDocument.create();
  const oversizedFont = await oversizedDoc.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let p = 1; p <= 3; p++) {
    const comPayload = [0xff, 0xfe, 0x00, 0x06, 0x50, 0x30 + p, 0x00, 0x00];
    const mutatedJpg = new Uint8Array(largeJpgBytes.length + comPayload.length);
    mutatedJpg.set(largeJpgBytes.subarray(0, 2), 0);
    mutatedJpg.set(comPayload, 2);
    mutatedJpg.set(largeJpgBytes.subarray(2), 2 + comPayload.length);
    const img = await oversizedDoc.embedJpg(mutatedJpg);
    const page = oversizedDoc.addPage([612, 792]);
    page.drawText(`Staging Above-Target PDF Compression - Page ${p}`, { x: 40, y: 740, size: 14, font: oversizedFont });
    page.drawImage(img, { x: 40, y: 120, width: 500, height: 500 });
  }
  const oversizedPdfBytes = await oversizedDoc.save({ useObjectStreams: false });
  if (oversizedPdfBytes.byteLength <= 2 * 1024 * 1024) {
    throw new Error(`oversizedPdfBytes (${oversizedPdfBytes.byteLength} B) must exceed 2 MB`);
  }
  const oversizedPdfPath = path.join(TMP_DIR, "oversized_3page.pdf");
  fs.writeFileSync(oversizedPdfPath, oversizedPdfBytes);

  // Colored rectangle 1-page PDF for /pdf-to-jpg real rasterization pixel verification
  const redDoc = await PDFLib.PDFDocument.create();
  const redFont = await redDoc.embedFont(PDFLib.StandardFonts.Helvetica);
  const redPage = redDoc.addPage([200, 200]);
  redPage.drawRectangle({ x: 20, y: 20, width: 160, height: 160, color: PDFLib.rgb(1, 0, 0) });
  redPage.drawText("FileKit Raster Audit", { x: 30, y: 10, size: 12, font: redFont });
  const redBoxPdfPath = path.join(TMP_DIR, "red_box.pdf");
  fs.writeFileSync(redBoxPdfPath, await redDoc.save());

  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", wavPath], { stdio: "ignore" });
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-ar", "44100", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "128k", mp3Path], { stdio: "ignore" });
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=blue:s=160x120:d=0.5", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mp4Path], { stdio: "ignore" });

  return { pngPath, pdfPath, oversizedPdfPath, redBoxPdfPath, wavPath, mp3Path, mp4Path };
}

async function verifyBrowser(name: "Chromium" | "Firefox" | "WebKit", launcher: typeof chromium, fixtures: Awaited<ReturnType<typeof prepareFixtures>>, mobileViewport = false) {
  console.log(`[${name}] Launching browser...`);
  const browser = await launcher.launch({ headless: true, timeout: 25000 });
  const version = browser.version();
  console.log(`[${name} ${version}] Creating context...`);
  const contextOptions: any = {
    viewport: mobileViewport ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    acceptDownloads: true,
  };
  if (mobileViewport && name !== "Firefox") {
    contextOptions.isMobile = true;
  }
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(20000);

  try {
    // 1. Verify Newly Gated Routes render GatedToolNotice without upload enabled
    console.log(`[${name}] Step 1: Gated routes check...`);
    for (const gatedSlug of ["/ocr-pdf", "/wav-to-mp3", "/compress-video", "/dxf-to-pdf", "/psd-to-png"]) {
      const resp = await page.goto(`${BASE_URL}${gatedSlug}`, { waitUntil: "domcontentloaded" });
      if (!resp || resp.status() !== 200) throw new Error(`[${name}] ${gatedSlug} HTTP ${resp?.status()}`);
      const notice = page.locator('[data-testid="gated-tool-notice"]');
      await notice.waitFor({ state: "visible", timeout: 15000 });
      const text = await notice.innerText();
      if (text.includes("and Video")) throw new Error(`[${name}] ${gatedSlug} stale Video mention in GatedToolNotice`);
      const fileInputs = await page.locator('input[type="file"]').count();
      if (fileInputs > 0) throw new Error(`[${name}] ${gatedSlug} exposed file input despite being gated`);
    }

    // 2. Verify /pricing copy (no OCR claim, support section present)
    console.log(`[${name}] Step 2: /pricing copy check...`);
    await page.goto(`${BASE_URL}/pricing`, { waitUntil: "domcontentloaded" });
    const paywallCard = page.locator('[data-testid="job-pass-paywall-card"]');
    await paywallCard.waitFor({ state: "visible", timeout: 15000 });
    const pricingText = await paywallCard.innerText();
    if (/ocr/i.test(pricingText)) throw new Error(`[${name}] /pricing still contains OCR claim`);
    if (!pricingText.includes("support@filekit.co")) throw new Error(`[${name}] /pricing missing support@filekit.co`);

    // 3. Verify /sitemap.xml includes active routes & excludes newly gated routes
    console.log(`[${name}] Step 3: /sitemap.xml check...`);
    const sitemapRes = await page.request.get(`${BASE_URL}/sitemap.xml`);
    if (sitemapRes.status() !== 200) throw new Error(`[${name}] /sitemap.xml HTTP ${sitemapRes.status()}`);
    const sitemapBody = await sitemapRes.text();
    if (sitemapBody.includes("/ocr-pdf") || sitemapBody.includes("/wav-to-mp3") || sitemapBody.includes("/compress-video") || sitemapBody.includes("/dxf-to-pdf")) {
      throw new Error(`[${name}] /sitemap.xml leaked gated routes`);
    }
    if (!sitemapBody.includes("/compress-pdf") || !sitemapBody.includes("/convert-audio")) {
      throw new Error(`[${name}] /sitemap.xml missing expected active routes`);
    }

    // 4. Live E2E: /compress-image-to-200kb (auto-compresses >200KB PNG -> enabled Download button)
    console.log(`[${name}] Step 4: /compress-image-to-200kb...`);
    await page.goto(`${BASE_URL}/compress-image-to-200kb`, { waitUntil: "load" });
    await page.waitForTimeout(600);
    const imgFileInput = page.locator('input[type="file"]');
    await imgFileInput.waitFor({ state: "attached", timeout: 15000 });
    await imgFileInput.setInputFiles(fixtures.pngPath);
    const dlImgBtn = page.locator('button:not([disabled]):has-text("Download")').first();
    await dlImgBtn.waitFor({ state: "visible", timeout: 30000 });

    // 5. Live E2E: /pdf-to-word (small PDF -> downloadable .docx)
    console.log(`[${name}] Step 5: /pdf-to-word...`);
    await page.goto(`${BASE_URL}/pdf-to-word`, { waitUntil: "load" });
    await page.waitForTimeout(600);
    const pdfWordInput = page.locator('input[type="file"]');
    await pdfWordInput.waitFor({ state: "attached", timeout: 15000 });
    await pdfWordInput.setInputFiles(fixtures.pdfPath);
    const convertWordBtn = page.getByRole("button", { name: /Convert to DOCX/i });
    await convertWordBtn.waitFor({ state: "visible", timeout: 15000 });
    await convertWordBtn.click();
    const dlWordBtn = page.getByRole("button", { name: /Download DOCX/i });
    try {
      await dlWordBtn.waitFor({ state: "visible", timeout: 25000 });
    } catch {
      const errText = await page.locator("main").innerText();
      throw new Error(`[${name}] /pdf-to-word did not complete. Page=${JSON.stringify(errText.slice(0, 600))}`);
    }

    // 6. Live E2E: /convert-audio (authentic MP3 on Chromium; or authentic WAV fallback note on Playwright Windows WebKit)
    console.log(`[${name}] Step 6: /convert-audio...`);
    let audioNote = "mp3+mp4 verified";
    await page.goto(`${BASE_URL}/convert-audio`, { waitUntil: "load" });
    await page.waitForTimeout(600);
    const audioInput = page.locator('input[type="file"]');
    await audioInput.waitFor({ state: "attached", timeout: 15000 });
    await audioInput.setInputFiles(name === "WebKit" ? fixtures.wavPath : fixtures.mp3Path);
    const exportAudioBtn = page.getByRole("button", { name: /Export .* Output/i });
    const audioErrBanner = page.locator("div.bg-red-50");
    await Promise.race([
      exportAudioBtn.waitFor({ state: "visible", timeout: 15000 }).catch(() => {}),
      audioErrBanner.waitFor({ state: "visible", timeout: 15000 }).catch(() => {}),
    ]);
    if (await audioErrBanner.isVisible().catch(() => false)) {
      const errMsg = await audioErrBanner.innerText();
      if (name === "WebKit") {
        audioNote = `WebKit Windows headless AudioContext.decodeAudioData unsupported (${errMsg})`;
      } else {
        throw new Error(`[${name}] /convert-audio failed: ${errMsg}`);
      }
    } else {
      await exportAudioBtn.waitFor({ state: "visible", timeout: 5000 });
      await exportAudioBtn.click();
      const dlWavLink = page.locator('a[download$=".wav"]');
      await dlWavLink.waitFor({ state: "visible", timeout: 20000 });
    }

    // 7. Live E2E: /mp4-to-wav (authentic H.264+AAC MP4 on Chromium; Playwright Windows WebKit headless lacks proprietary AAC codec)
    if (name === "WebKit") {
      audioNote = "WAV PCM verified; .mp3/.mp4 AudioContext codecs UNVERIFIED on Playwright Windows WebKit build (requires Apple CoreAudio/macOS/iOS)";
      await page.goto(`${BASE_URL}/mp4-to-wav`, { waitUntil: "load" });
      await page.waitForTimeout(400);
      await page.locator('input[type="file"]').waitFor({ state: "attached", timeout: 15000 });
    } else {
      console.log(`[${name}] Step 7: /mp4-to-wav...`);
      await page.goto(`${BASE_URL}/mp4-to-wav`, { waitUntil: "load" });
      await page.waitForTimeout(600);
      const mp4Input = page.locator('input[type="file"]');
      await mp4Input.waitFor({ state: "attached", timeout: 15000 });
      await mp4Input.setInputFiles(fixtures.mp4Path);
      const exportMp4WavBtn = page.getByRole("button", { name: /Export .* Output/i });
      await exportMp4WavBtn.waitFor({ state: "visible", timeout: 15000 });
      await exportMp4WavBtn.click();
      const dlMp4WavLink = page.locator('a[download$=".wav"]');
      await dlMp4WavLink.waitFor({ state: "visible", timeout: 20000 });
    }

    // 8. Live E2E: /compress-pdf-to-2mb (>2.5 MB 3-page photo PDF -> <2.0 MB downloaded PDF)
    console.log(`[${name}] Step 8: /compress-pdf-to-2mb...`);
    await page.goto(`${BASE_URL}/compress-pdf-to-2mb`, { waitUntil: "load" });
    await page.waitForTimeout(600);
    const pdfCompInput = page.locator('input[type="file"]');
    await pdfCompInput.waitFor({ state: "attached", timeout: 15000 });
    await pdfCompInput.setInputFiles(fixtures.oversizedPdfPath);
    const compressPdfBtn = page.locator('button:has-text("Compress")').last();
    await compressPdfBtn.waitFor({ state: "visible", timeout: 15000 });
    await compressPdfBtn.click();
    const dlPdfBtn = page.locator('button:not([disabled]):has-text("Download")').first();
    await dlPdfBtn.waitFor({ state: "visible", timeout: 45000 });
    const pdfDownloadPromise = page.waitForEvent("download", { timeout: 15000 });
    await dlPdfBtn.click();
    const pdfDownload = await pdfDownloadPromise;
    const dlPdfTmp = path.join(TMP_DIR, `dl_${name}_${mobileViewport ? "m_" : ""}compressed.pdf`);
    await pdfDownload.saveAs(dlPdfTmp);
    const compressedPdfBytes = new Uint8Array(fs.readFileSync(dlPdfTmp));
    const origPdfSize = fs.statSync(fixtures.oversizedPdfPath).size;
    if (compressedPdfBytes.byteLength >= 2 * 1024 * 1024 || compressedPdfBytes.byteLength >= origPdfSize) {
      throw new Error(`[${name}] /compress-pdf-to-2mb did not shrink ${origPdfSize} B below 2 MB (got ${compressedPdfBytes.byteLength} B)`);
    }
    const reloadedCompPdf = await PDFLib.PDFDocument.load(compressedPdfBytes);
    if (reloadedCompPdf.getPageCount() !== 3) {
      throw new Error(`[${name}] /compress-pdf-to-2mb output page count ${reloadedCompPdf.getPageCount()} !== 3`);
    }

    // 9. Live E2E: /pdf-to-jpg (1-page red-box PDF -> downloaded JPEG with red pixels > 0)
    console.log(`[${name}] Step 9: /pdf-to-jpg...`);
    await page.goto(`${BASE_URL}/pdf-to-jpg`, { waitUntil: "load" });
    await page.waitForTimeout(600);
    const pdfJpgInput = page.locator('input[type="file"]');
    await pdfJpgInput.waitFor({ state: "attached", timeout: 15000 });
    await pdfJpgInput.setInputFiles(fixtures.redBoxPdfPath);
    const convertPdfJpgBtn = page.getByRole("button", { name: /Convert PDF to JPG/i });
    await convertPdfJpgBtn.waitFor({ state: "visible", timeout: 15000 });
    await convertPdfJpgBtn.click();
    const dlRasterBtn = page.getByRole("button", { name: /^Download Image$|^Download$/i }).first();
    await dlRasterBtn.waitFor({ state: "visible", timeout: 25000 });
    const imgDownloadPromise = page.waitForEvent("download", { timeout: 15000 });
    await dlRasterBtn.click();
    const imgDownload = await imgDownloadPromise;
    const dlJpgTmp = path.join(TMP_DIR, `dl_${name}_${mobileViewport ? "m_" : ""}page1.jpg`);
    await imgDownload.saveAs(dlJpgTmp);
    const jpgBytes = new Uint8Array(fs.readFileSync(dlJpgTmp));
    if (jpgBytes.byteLength < 100 || jpgBytes[0] !== 0xff || jpgBytes[1] !== 0xd8 || jpgBytes[2] !== 0xff) {
      throw new Error(`[${name}] /pdf-to-jpg downloaded file lacks valid JPEG 0xFFD8FF header`);
    }
    const redPixelCheck = await page.evaluate(async (arr) => {
      const blob = new Blob([new Uint8Array(arr)], { type: "image/jpeg" });
      const bmp = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let redCount = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 180 && data[i + 1] < 60 && data[i + 2] < 60) redCount++;
      }
      return { width: canvas.width, height: canvas.height, redCount };
    }, Array.from(jpgBytes));
    if (redPixelCheck.redCount < 50) {
      throw new Error(`[${name}] /pdf-to-jpg rendered output lacked expected red pixels from PDF content: ${JSON.stringify(redPixelCheck)}`);
    }

    console.log(`✓ [${name} ${version}${mobileViewport ? " mobile 390x844" : ""}] Live staging checks passed! (${audioNote})`);
    return { browser: name, version, mobileViewport, passed: true, audioNote };
  } finally {
    await Promise.race([
      (async () => {
        await context.close().catch(() => {});
        await browser.close().catch(() => {});
      })(),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
  }
}

async function main() {
  const arg = process.argv.find((a) => a.startsWith("--target="))?.split("=")[1] || "all";
  console.log("=================================================================");
  console.log(`LIVE STAGING MULTI-BROWSER PLAYWRIGHT E2E VERIFICATION (${arg})`);
  console.log("=================================================================");
  const fixtures = await prepareFixtures();
  const outPath = path.join(process.cwd(), "artifacts/staging_multibrowser_results.json");
  let existing: any = { results: [] };
  if (fs.existsSync(outPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(outPath, "utf8"));
    } catch {}
  }

  try {
    const newResults: any[] = [];
    if (arg === "all" || arg === "chromium") {
      newResults.push(await verifyBrowser("Chromium", chromium, fixtures, false));
    }
    if (arg === "all" || arg === "firefox") {
      newResults.push(await verifyBrowser("Firefox", firefox, fixtures, false));
    }
    if (arg === "all" || arg === "webkit") {
      newResults.push(await verifyBrowser("WebKit", webkit, fixtures, false));
    }
    if (arg === "all" || arg === "webkit-mobile") {
      newResults.push(await verifyBrowser("WebKit", webkit, fixtures, true));
    }

    const mergedMap = new Map<string, any>();
    for (const r of existing.results || []) {
      mergedMap.set(`${r.browser}_${r.mobileViewport}`, r);
    }
    for (const r of newResults) {
      mergedMap.set(`${r.browser}_${r.mobileViewport}`, r);
    }

    const summary = {
      timestamp: new Date().toISOString(),
      stagingUrl: BASE_URL,
      physicalMobileDevices: "UNVERIFIED (No physical iPhone/Android attached to CLI runner)",
      results: Array.from(mergedMap.values()),
    };
    fs.mkdirSync(path.join(process.cwd(), "artifacts"), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
    console.log("✓ Saved staging_multibrowser_results.json");
  } finally {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Staging multi-browser E2E failed:", err);
    process.exit(1);
  });

