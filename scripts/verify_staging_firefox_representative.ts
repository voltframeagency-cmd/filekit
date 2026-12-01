import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as PDFLib from "pdf-lib";
import pako from "pako";
import { firefox, Page } from "playwright";
import { PdfToOfficeEngine } from "../src/utils/pdf-to-office/PdfToOfficeEngine";
import { PdfManipulationEngine } from "../src/utils/pdf-manipulation/PdfManipulationEngine";
import { ArchiveEngine } from "../src/utils/archive/ArchiveEngine";

const STAGING_URL = (process.env.STAGING_URL || process.argv[2] || "https://a0ab18fc.filekit-staging.pages.dev").replace(/\/+$/, "");
const DEPLOYMENT_ID = new URL(STAGING_URL).hostname.split(".")[0];
const RUN_URL = process.env.GITHUB_RUN_URL || "";

const TMP_DIR = path.join(process.cwd(), `artifacts/firefox_fixtures_${process.pid}`);
const DL_DIR = path.join(TMP_DIR, "downloads");
const OUT_JSON = path.join(process.cwd(), "artifacts/staging_firefox_representative_results.json");

export interface RouteCheckResult {
  route: string;
  kind: "Canonical Tool" | "Redirect Alias" | "Gated Route" | "Core Route";
  status: "PASS" | "FAIL" | "SKIP";
  httpStatus: number;
  durationMs: number;
  outputBytes: number;
  detail: string;
  pageErrors: string[];
  error?: string;
}

function createGenuinePng(width: number, height: number, noisy = false): Uint8Array {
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
      if (noisy) {
        const n = nextRand();
        rawRows[px] = ((x * 3 + y * 5) & 0x7f) + (n & 0x7f);
        rawRows[px + 1] = ((x * 7 - y * 2) & 0x7f) + ((n >>> 1) & 0x7f);
        rawRows[px + 2] = ((x + y * 11) & 0x7f) + ((n >>> 2) & 0x7f);
        rawRows[px + 3] = 255;
      } else {
        rawRows[px] = (x * 8) & 0xff;
        rawRows[px + 1] = (y * 8) & 0xff;
        rawRows[px + 2] = 200;
        rawRows[px + 3] = 255;
      }
    }
  }
  const compressed = pako.deflate(rawRows, { level: noisy ? 1 : 6 });
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c;
  }
  const crc32 = (buf: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = makeChunk("IHDR", ihdr);
  const c2 = makeChunk("IDAT", compressed);
  const c3 = makeChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  out.set(sig, 0);
  out.set(c1, sig.length);
  out.set(c2, sig.length + c1.length);
  out.set(c3, sig.length + c1.length + c2.length);
  return out;
}

async function generateFixtures() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.mkdirSync(DL_DIR, { recursive: true });

  const jpgSourcePng = path.join(TMP_DIR, "jpg_source_1300.png");
  const oversizedJpg = path.join(TMP_DIR, "oversized_photo.jpg");
  fs.writeFileSync(jpgSourcePng, createGenuinePng(1300, 1300, true));
  execFileSync("ffmpeg", ["-y", "-i", jpgSourcePng, "-q:v", "1", oversizedJpg], { stdio: "ignore" });
  const largeJpgBytes = new Uint8Array(fs.readFileSync(oversizedJpg));
  if (largeJpgBytes.byteLength <= 1024 * 1024) {
    throw new Error(`oversized_photo.jpg must exceed 1 MB, got ${largeJpgBytes.byteLength} B`);
  }

  // 2-page PDF with distinct Page 1 / Page 2 markers + table row
  const smallDoc = await PDFLib.PDFDocument.create();
  const font = await smallDoc.embedFont(PDFLib.StandardFonts.Helvetica);
  const p1 = smallDoc.addPage([612, 792]);
  p1.drawText("Staging E2E Audit PDF - Page 1", { x: 50, y: 720, size: 16, font });
  p1.drawText("Item    Qty    Price", { x: 50, y: 680, size: 12, font });
  p1.drawText("Widget    10    49.00", { x: 50, y: 660, size: 12, font });
  const p2 = smallDoc.addPage([612, 792]);
  p2.drawText("Staging E2E Audit PDF - Page 2", { x: 50, y: 720, size: 16, font });
  p2.drawText("Second page marker ONLY.", { x: 50, y: 680, size: 12, font });
  const smallPdfBytes = await smallDoc.save();
  const smallPdf = path.join(TMP_DIR, "small_2page.pdf");
  fs.writeFileSync(smallPdf, smallPdfBytes);

  // > 2.5 MB 3-page photo PDF
  const overDoc = await PDFLib.PDFDocument.create();
  const overFont = await overDoc.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let p = 1; p <= 3; p++) {
    const com = [0xff, 0xfe, 0x00, 0x06, 0x50, 0x30 + p, 0x00, 0x00];
    const mutated = new Uint8Array(largeJpgBytes.length + com.length);
    mutated.set(largeJpgBytes.subarray(0, 2), 0);
    mutated.set(com, 2);
    mutated.set(largeJpgBytes.subarray(2), 2 + com.length);
    const img = await overDoc.embedJpg(mutated);
    const page = overDoc.addPage([612, 792]);
    page.drawText(`Above-Target PDF Compression Page ${p}`, { x: 40, y: 740, size: 14, font: overFont });
    page.drawImage(img, { x: 40, y: 120, width: 500, height: 500 });
  }
  const overBytes = await overDoc.save({ useObjectStreams: false });
  if (overBytes.byteLength <= 2.2 * 1024 * 1024) {
    throw new Error(`oversized_3page.pdf must exceed 2.2 MB, got ${overBytes.byteLength} B`);
  }
  const oversizedPdf = path.join(TMP_DIR, "oversized_3page.pdf");
  fs.writeFileSync(oversizedPdf, overBytes);

  // Red box 1-page PDF for raster pixel verification
  const redDoc = await PDFLib.PDFDocument.create();
  const redFont = await redDoc.embedFont(PDFLib.StandardFonts.Helvetica);
  const rp = redDoc.addPage([200, 200]);
  rp.drawRectangle({ x: 20, y: 20, width: 160, height: 160, color: PDFLib.rgb(1, 0, 0) });
  rp.drawText("FileKit Raster Audit", { x: 30, y: 10, size: 12, font: redFont });
  const redBoxPdf = path.join(TMP_DIR, "red_box.pdf");
  fs.writeFileSync(redBoxPdf, await redDoc.save());

  // Authentic DOCX via PdfToOfficeEngine
  const docxBytes = await PdfToOfficeEngine.pdfToDocx(smallPdfBytes.slice(), "fixture.pdf");
  const sampleDocx = path.join(TMP_DIR, "sample.docx");
  fs.writeFileSync(sampleDocx, docxBytes);

  // Authentic 0.8s stereo MP3 & H.264+AAC MP4
  const sampleMp3 = path.join(TMP_DIR, "sample.mp3");
  const sampleMp4 = path.join(TMP_DIR, "sample.mp4");
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.8", "-ar", "44100", "-ac", "2", "-c:a", "libmp3lame", "-b:a", "128k", sampleMp3], { stdio: "ignore" });
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=blue:s=160x120:d=0.8", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", sampleMp4], { stdio: "ignore" });

  return { oversizedJpg, smallPdf, oversizedPdf, redBoxPdf, sampleDocx, sampleMp3, sampleMp4 };
}

async function saveDownload(page: Page, trigger: () => Promise<void>, tag: string): Promise<{ fileName: string; filePath: string; bytes: Uint8Array }> {
  const dlPromise = page.waitForEvent("download", { timeout: 60000 });
  await trigger();
  const dl = await dlPromise;
  const suggested = dl.suggestedFilename() || `${tag}.bin`;
  const savePath = path.join(DL_DIR, `${Date.now()}_${suggested}`);
  await dl.saveAs(savePath);
  const bytes = new Uint8Array(fs.readFileSync(savePath));
  return { fileName: suggested, filePath: savePath, bytes };
}

const PLANNED_CHECKS: Array<{ route: string; kind: RouteCheckResult["kind"] }> = [
  { route: "/ocr-pdf", kind: "Gated Route" },
  { route: "/wav-to-mp3", kind: "Gated Route" },
  { route: "/compress-video", kind: "Gated Route" },
  { route: "/dxf-to-pdf", kind: "Gated Route" },
  { route: "/psd-to-png", kind: "Gated Route" },
  { route: "/pricing", kind: "Core Route" },
  { route: "/sitemap.xml", kind: "Core Route" },
  { route: "/docx-to-pdf", kind: "Redirect Alias" },
  { route: "/compress-image-to-200kb", kind: "Canonical Tool" },
  { route: "/pdf-to-word", kind: "Canonical Tool" },
  { route: "/extract-pdf-pages", kind: "Canonical Tool" },
  { route: "/compress-pdf-to-2mb", kind: "Canonical Tool" },
  { route: "/pdf-to-jpg", kind: "Canonical Tool" },
  { route: "/convert-audio", kind: "Canonical Tool" },
  { route: "/mp4-to-wav", kind: "Canonical Tool" },
  { route: "/word-to-pdf", kind: "Canonical Tool" },
];

async function runSingleRoute(
  page: Page,
  item: { route: string; kind: RouteCheckResult["kind"] },
  fx: Awaited<ReturnType<typeof generateFixtures>>
): Promise<RouteCheckResult> {
  const t0 = Date.now();
  const pageErrors: string[] = [];
  const onPageErr = (e: Error) => pageErrors.push(e.message);
  page.on("pageerror", onPageErr);

  let httpStatus = 0;
  let outputBytes = 0;
  let detail = "";

  try {
    if (item.route === "/sitemap.xml") {
      const res = await page.request.get(`${STAGING_URL}/sitemap.xml`, { timeout: 20000 });
      httpStatus = res.status();
      if (httpStatus !== 200) throw new Error(`/sitemap.xml HTTP ${httpStatus}`);
      const xml = await res.text();
      if (!xml.includes("/compress-pdf") || !xml.includes("/convert-audio")) {
        throw new Error("/sitemap.xml missing expected active routes");
      }
      for (const gated of ["/ocr-pdf", "/wav-to-mp3", "/compress-video", "/dxf-to-pdf"]) {
        if (xml.includes(gated)) throw new Error(`/sitemap.xml leaked gated route ${gated}`);
      }
      outputBytes = Buffer.byteLength(xml);
      detail = `Verified HTTP 200 sitemap (${outputBytes} B), active routes present, gated routes excluded`;
    } else if (item.kind === "Redirect Alias") {
      const manualRes = await fetch(`${STAGING_URL}${item.route}`, { redirect: "manual" });
      httpStatus = manualRes.status;
      const loc = manualRes.headers.get("location") || "";
      const locPath = loc ? new URL(loc, STAGING_URL).pathname : "";
      if ((httpStatus !== 308 && httpStatus !== 301) || locPath !== "/word-to-pdf") {
        throw new Error(`Expected HTTP 308 -> /word-to-pdf, got HTTP ${httpStatus} Location="${loc}"`);
      }
      await page.goto(`${STAGING_URL}${item.route}`, { waitUntil: "load", timeout: 30000 });
      await page.waitForTimeout(350);
      const landed = new URL(page.url()).pathname.replace(/\/$/, "");
      if (landed !== "/word-to-pdf") {
        throw new Error(`Browser landed on ${landed}, expected /word-to-pdf`);
      }
      detail = `HTTP ${httpStatus} Location="${loc}" -> browser landed on ${landed}`;
    } else {
      const resp = await page.goto(`${STAGING_URL}${item.route}`, { waitUntil: "load", timeout: 30000 });
      httpStatus = resp?.status() || 0;
      if (httpStatus !== 200) throw new Error(`Expected HTTP 200, got HTTP ${httpStatus}`);
      await page.waitForTimeout(350);

      if (item.kind === "Gated Route") {
        const notice = page.locator('[data-testid="gated-tool-notice"]');
        await notice.waitFor({ state: "visible", timeout: 15000 });
        const text = await notice.innerText();
        if (text.includes("and Video")) throw new Error(`Stale Video mention in GatedToolNotice`);
        const inputs = await page.locator('input[type="file"]').count();
        if (inputs > 0) throw new Error(`Gated route exposed ${inputs} file input(s)`);
        detail = "Visible GatedToolNotice, zero file inputs, no stale Video copy";
      } else if (item.route === "/pricing") {
        const card = page.locator('[data-testid="job-pass-paywall-card"]');
        await card.waitFor({ state: "visible", timeout: 15000 });
        const txt = await card.innerText();
        if (/ocr/i.test(txt)) throw new Error("/pricing contains stale OCR claim");
        if (!txt.includes("support@filekit.co")) throw new Error("/pricing missing support@filekit.co");
        detail = "Paywall card visible, no OCR claim, support@filekit.co present";
      } else if (item.route === "/compress-image-to-200kb") {
        const fileInput = page.locator('input[type="file"]').first();
        await fileInput.waitFor({ state: "attached", timeout: 15000 });
        await fileInput.setInputFiles(fx.oversizedJpg);
        const dlBtn = page.getByRole("button", { name: /Download (Compressed Image|Best Result|Original Image)/i });
        await dlBtn.waitFor({ state: "visible", timeout: 35000 });
        await page.waitForFunction(
          () => !Array.from(document.querySelectorAll("button")).some((b) => /Download/i.test(b.textContent || "") && (b as HTMLButtonElement).disabled),
          undefined,
          { timeout: 35000 }
        );
        const dl = await saveDownload(page, () => dlBtn.click(), "ff_compress_img");
        outputBytes = dl.bytes.byteLength;
        const origBytes = fs.statSync(fx.oversizedJpg).size;
        if (outputBytes >= origBytes || outputBytes < 1000) {
          throw new Error(`Invalid output size ${outputBytes} B vs input ${origBytes} B`);
        }
        const dims = await page.evaluate(async (arr) => {
          const bmp = await createImageBitmap(new Blob([new Uint8Array(arr)], { type: "image/jpeg" }));
          const res = { w: bmp.width, h: bmp.height };
          bmp.close();
          return res;
        }, Array.from(dl.bytes));
        if (dims.w < 1 || dims.h < 1) throw new Error(`Decoded 0x0 image`);
        detail = `Compressed ${(origBytes / 1024).toFixed(0)}KB -> ${(outputBytes / 1024).toFixed(1)}KB (${dims.w}x${dims.h} valid image)`;
      } else if (item.route === "/pdf-to-word") {
        const fileInput = page.locator('input[type="file"]').first();
        await fileInput.waitFor({ state: "attached", timeout: 15000 });
        await fileInput.setInputFiles(fx.smallPdf);
        const convBtn = page.getByRole("button", { name: /Convert to DOCX/i });
        await convBtn.waitFor({ state: "visible", timeout: 15000 });
        await convBtn.click();
        const dlBtn = page.getByRole("button", { name: /Download DOCX/i });
        await dlBtn.waitFor({ state: "visible", timeout: 30000 });
        const dl = await saveDownload(page, () => dlBtn.click(), "ff_pdf_to_word");
        outputBytes = dl.bytes.byteLength;
        const entries = await ArchiveEngine.extractZip(dl.bytes);
        const docXml = entries.find((e) => e.name === "word/document.xml");
        if (!docXml) throw new Error("Downloaded DOCX missing word/document.xml");
        const xmlTxt = new TextDecoder().decode(docXml.data);
        if (!xmlTxt.includes("Staging E2E Audit PDF")) {
          throw new Error("word/document.xml missing expected PDF text");
        }
        detail = `Valid DOCX ZIP (${entries.length} entries, ${outputBytes} B), word/document.xml text verified`;
      } else if (item.route === "/extract-pdf-pages") {
        const fileInput = page.locator('input[type="file"]').first();
        await fileInput.waitFor({ state: "attached", timeout: 15000 });
        await fileInput.setInputFiles(fx.smallPdf);
        const footerBtn = page.getByRole("button", { name: /Process PDF/i });
        await footerBtn.waitFor({ state: "visible", timeout: 15000 });
        await page.locator('input[placeholder*="1-3"]').fill("1");
        await page.getByRole("button", { name: /Select Range/i }).click();
        await footerBtn.click();
        const dlBtn = page.getByRole("button", { name: /Download PDF/i }).first();
        await dlBtn.waitFor({ state: "visible", timeout: 25000 });
        const dl = await saveDownload(page, () => dlBtn.click(), "ff_extract_p1");
        outputBytes = dl.bytes.byteLength;
        const doc = await PDFLib.PDFDocument.load(dl.bytes);
        if (doc.getPageCount() !== 1) throw new Error(`Expected 1 extracted page, got ${doc.getPageCount()}`);
        const txt = await PdfManipulationEngine.extractPdfText(dl.bytes.slice());
        if (!txt.text.includes("Page 1") || txt.text.includes("Page 2")) {
          throw new Error(`Extracted text mismatch: ${txt.text}`);
        }
        detail = `PDFLib+pdfjs verified 1 page containing 'Page 1' only (${outputBytes} B)`;
      } else if (item.route === "/compress-pdf-to-2mb") {
        const fileInput = page.locator('input[type="file"]').first();
        await fileInput.waitFor({ state: "attached", timeout: 15000 });
        await fileInput.setInputFiles(fx.oversizedPdf);
        const compBtn = page.getByRole("button", { name: /Compress PDF/i }).first();
        await compBtn.waitFor({ state: "visible", timeout: 15000 });
        await compBtn.click();
        const dlBtn = page.getByRole("button", { name: /Download/i }).first();
        await dlBtn.waitFor({ state: "visible", timeout: 60000 });
        const dl = await saveDownload(page, () => dlBtn.click(), "ff_comp_pdf");
        outputBytes = dl.bytes.byteLength;
        const origBytes = fs.statSync(fx.oversizedPdf).size;
        if (outputBytes >= 2 * 1024 * 1024 || outputBytes >= origBytes) {
          throw new Error(`Did not shrink ${origBytes} B below 2 MB: got ${outputBytes} B`);
        }
        const doc = await PDFLib.PDFDocument.load(dl.bytes);
        if (doc.getPageCount() !== 3) throw new Error(`Expected 3 pages, got ${doc.getPageCount()}`);
        detail = `${(origBytes / 1024 / 1024).toFixed(2)}MB -> ${(outputBytes / 1024 / 1024).toFixed(2)}MB (< 2 MB, 3 pages verified)`;
      } else if (item.route === "/pdf-to-jpg") {
        const fileInput = page.locator("#pdf-upload-input");
        await fileInput.waitFor({ state: "attached", timeout: 15000 });
        await fileInput.setInputFiles(fx.redBoxPdf);
        const convBtn = page.getByRole("button", { name: /Convert PDF to JPG/i });
        await convBtn.waitFor({ state: "visible", timeout: 15000 });
        await convBtn.click();
        const dlBtn = page.getByRole("button", { name: /^Download Image$|^Download$/i }).first();
        await dlBtn.waitFor({ state: "visible", timeout: 25000 });
        const dl = await saveDownload(page, () => dlBtn.click(), "ff_pdf_to_jpg");
        outputBytes = dl.bytes.byteLength;
        if (dl.bytes[0] !== 0xff || dl.bytes[1] !== 0xd8 || dl.bytes[2] !== 0xff) {
          throw new Error(`Invalid JPEG magic bytes`);
        }
        const px = await page.evaluate(async (arr) => {
          const bmp = await createImageBitmap(new Blob([new Uint8Array(arr)], { type: "image/jpeg" }));
          const c = document.createElement("canvas");
          c.width = bmp.width;
          c.height = bmp.height;
          const ctx = c.getContext("2d")!;
          ctx.drawImage(bmp, 0, 0);
          bmp.close();
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          let redCount = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] > 180 && data[i + 1] < 60 && data[i + 2] < 60) redCount++;
          }
          return { w: c.width, h: c.height, redCount };
        }, Array.from(dl.bytes));
        if (px.redCount < 50) throw new Error(`Rendered JPEG missing red pixels: ${JSON.stringify(px)}`);
        detail = `JPEG 0xFFD8FF ${px.w}x${px.h}, ${px.redCount} red pixels verified (${outputBytes} B)`;
      } else if (item.route === "/convert-audio" || item.route === "/mp4-to-wav") {
        const fileInput = page.locator('input[type="file"]').first();
        await fileInput.waitFor({ state: "attached", timeout: 15000 });
        await fileInput.setInputFiles(item.route === "/convert-audio" ? fx.sampleMp3 : fx.sampleMp4);
        const expBtn = page.getByRole("button", { name: /^Export .* Output$/i }).first();
        const errBanner = page.locator("div.bg-red-50").first();
        await Promise.race([
          expBtn.waitFor({ state: "visible", timeout: 20000 }).catch(() => {}),
          errBanner.waitFor({ state: "visible", timeout: 20000 }).catch(() => {}),
        ]);
        if (await errBanner.isVisible().catch(() => false)) {
          throw new Error(`Audio decode banner error: ${(await errBanner.innerText()).trim()}`);
        }
        await expBtn.waitFor({ state: "visible", timeout: 5000 });
        await expBtn.click();
        const dlLink = page.locator('a[download$=".wav"]').first();
        await dlLink.waitFor({ state: "visible", timeout: 25000 });
        const dl = await saveDownload(page, () => dlLink.click(), `ff_${item.route.slice(1)}`);
        outputBytes = dl.bytes.byteLength;
        const probe = execFileSync(
          "ffprobe",
          ["-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels,duration", "-of", "json", dl.filePath],
          { encoding: "utf8" }
        );
        const stream = JSON.parse(probe).streams[0];
        if (!stream || stream.codec_name !== "pcm_s16le") {
          throw new Error(`Expected pcm_s16le WAV, got ${JSON.stringify(stream)}`);
        }
        const dur = parseFloat(stream.duration);
        if (isNaN(dur) || dur < 0.4) throw new Error(`Invalid WAV duration: ${stream.duration}`);
        detail = `ffprobe: ${stream.codec_name} ${stream.sample_rate}Hz ${stream.channels}ch ${dur.toFixed(2)}s (${outputBytes} B)`;
      } else if (item.route === "/word-to-pdf") {
        const fileInput = page.locator('input[type="file"]').first();
        await fileInput.waitFor({ state: "attached", timeout: 15000 });
        await fileInput.setInputFiles(fx.sampleDocx);
        const convBtn = page.getByRole("button", { name: /Convert to PDF/i });
        await convBtn.waitFor({ state: "visible", timeout: 15000 });
        await convBtn.click();
        const authBtn = page.getByRole("button", { name: /Authorize|Upload.*Convert|Continue/i }).last();
        await authBtn.waitFor({ state: "visible", timeout: 10000 });
        await authBtn.click();
        const dlBtn = page.getByRole("button", { name: /Download PDF/i });
        await dlBtn.waitFor({ state: "visible", timeout: 55000 });
        const dl = await saveDownload(page, () => dlBtn.click(), "ff_word_to_pdf");
        outputBytes = dl.bytes.byteLength;
        const doc = await PDFLib.PDFDocument.load(dl.bytes);
        const txt = await PdfManipulationEngine.extractPdfText(dl.bytes.slice());
        if (doc.getPageCount() < 1 || !txt.text.includes("Staging E2E Audit PDF")) {
          throw new Error(`Converted PDF missing expected text (pages=${doc.getPageCount()}, text=${txt.text.slice(0, 80)})`);
        }
        detail = `UI consent -> LibreOffice container returned ${doc.getPageCount()}p PDF with extracted DOCX text (${outputBytes} B)`;
      } else {
        throw new Error(`No handler for ${item.route}`);
      }
    }

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught pageerror(s): ${pageErrors.join(" | ")}`);
    }

    return {
      route: item.route,
      kind: item.kind,
      status: "PASS",
      httpStatus,
      durationMs: Date.now() - t0,
      outputBytes,
      detail,
      pageErrors,
    };
  } catch (err: any) {
    return {
      route: item.route,
      kind: item.kind,
      status: "FAIL",
      httpStatus,
      durationMs: Date.now() - t0,
      outputBytes,
      detail,
      pageErrors,
      error: err?.message || String(err),
    };
  } finally {
    page.off("pageerror", onPageErr);
  }
}

async function main() {
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  let browserVersion = "";
  let newPageStatus = "NOT_ATTEMPTED";
  let launchError: string | undefined;
  let results: RouteCheckResult[] = [];

  try {
    const fx = await generateFixtures();
    console.log(`▶ Launching Playwright Firefox against ${STAGING_URL} ...`);
    const browser = await firefox.launch({ headless: true, timeout: 30000 });
    browserVersion = browser.version();
    if (!browserVersion) {
      throw new Error("Firefox launched with empty version string");
    }
    console.log(`✓ Launched Firefox ${browserVersion}`);

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });

    let page: Page;
    try {
      page = await Promise.race([
        context.newPage(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("Firefox context.newPage() timed out after 20000ms")), 20000)),
      ]);
      newPageStatus = "OK";
      page.setDefaultTimeout(20000);
      page.setDefaultNavigationTimeout(25000);
    } catch (err: any) {
      newPageStatus = "TIMEOUT_OR_ERROR";
      launchError = err?.message || String(err);
      results = PLANNED_CHECKS.map((c) => ({
        route: c.route,
        kind: c.kind,
        status: "FAIL",
        httpStatus: 0,
        durationMs: 0,
        outputBytes: 0,
        detail: "",
        pageErrors: [],
        error: launchError,
      }));
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
      throw err;
    }

    try {
      for (let i = 0; i < PLANNED_CHECKS.length; i++) {
        const item = PLANNED_CHECKS[i];
        const r = await runSingleRoute(page, item, fx);
        results.push(r);
        console.log(`  [${i + 1}/${PLANNED_CHECKS.length}] [${r.status}] ${r.route} (${r.durationMs}ms) | ${r.status === "PASS" ? r.detail : r.error}`);
      }
    } finally {
      await Promise.race([
        (async () => {
          await context.close().catch(() => {});
          await browser.close().catch(() => {});
        })(),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    }
  } catch (err: any) {
    if (!launchError) launchError = err?.message || String(err);
    if (results.length === 0) {
      results = PLANNED_CHECKS.map((c) => ({
        route: c.route,
        kind: c.kind,
        status: "FAIL",
        httpStatus: 0,
        durationMs: 0,
        outputBytes: 0,
        detail: "",
        pageErrors: [],
        error: launchError,
      }));
    }
  } finally {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
    const pass = results.filter((r) => r.status === "PASS").length;
    const fail = results.filter((r) => r.status === "FAIL").length;
    const skip = results.filter((r) => r.status === "SKIP").length;

    const payload = {
      generatedAt: new Date().toISOString(),
      runner: `${process.platform}-${process.arch}`,
      runUrl: RUN_URL,
      stagingUrl: STAGING_URL,
      deploymentId: DEPLOYMENT_ID,
      browser: "firefox",
      browserVersion,
      newPageStatus,
      launchError: launchError || null,
      summary: {
        total: results.length,
        pass,
        fail,
        skip,
      },
      routes: results,
    };

    fs.writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2), "utf-8");
    console.log(`\n=====================================================================`);
    console.log(`FIREFOX REPRESENTATIVE RUN: ${STAGING_URL} (Firefox ${browserVersion || "UNKNOWN"}, newPage=${newPageStatus})`);
    console.log(`TOTAL=${results.length} PASS=${pass} FAIL=${fail} SKIP=${skip}`);
    console.log(`JSON written to ${OUT_JSON}`);
    console.log(`=====================================================================`);

    if (newPageStatus !== "OK" || !browserVersion || pass !== PLANNED_CHECKS.length || fail > 0 || skip > 0) {
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error("Fatal error in Firefox representative verification:", err);
  process.exit(1);
});
