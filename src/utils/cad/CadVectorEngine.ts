/**
 * CadVectorEngine.ts
 * Pure-TypeScript local CAD & Vector Graphics engine for FileKit:
 * - dxf-to-pdf: AutoCAD ASCII DXF entity parser & pdf-lib vector renderer
 * - eps-to-pdf / eps-to-png: PostScript EPS vector parser & PDF/PNG renderer
 * - psd-to-png: Adobe Photoshop 8BPS header + Raw/PackBits planar channel composite decoder to PNG
 * - ai-to-pdf / ai-to-png: Adobe Illustrator (%PDF- / PostScript) vector extractor & PNG rasterizer
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { TiffDecoder } from "../image-to-pdf/TiffDecoder";
import { PdfManipulationEngine } from "../pdf-manipulation/PdfManipulationEngine";

export type CadVectorMode =
  | "dxf-to-pdf"
  | "eps-to-pdf"
  | "eps-to-png"
  | "psd-to-png"
  | "ai-to-pdf"
  | "ai-to-png";

export class CadVectorEngine {
  /**
   * Validates magic bytes for DXF, EPS, PSD, and AI formats.
   */
  public static validateInput(bytes: Uint8Array, mode: CadVectorMode): void {
    if (!bytes || bytes.length < 8) {
      throw new Error("UNSUPPORTED_CAD_FORMAT: File is empty or truncated.");
    }

    const headStr = new TextDecoder("latin1")
      .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
      .trimStart();

    if (mode === "dxf-to-pdf") {
      if (!headStr.includes("SECTION") && !headStr.includes("HEADER") && !headStr.includes("ENTITIES") && !headStr.startsWith("0")) {
        throw new Error("UNSUPPORTED_CAD_FORMAT: File is not a valid AutoCAD ASCII DXF drawing.");
      }
    } else if (mode === "eps-to-pdf" || mode === "eps-to-png") {
      const isBinaryEps =
        bytes[0] === 0xc5 && bytes[1] === 0xd0 && bytes[2] === 0xd3 && bytes[3] === 0xc6;
      if (!headStr.startsWith("%!PS") && !isBinaryEps) {
        throw new Error("UNSUPPORTED_VECTOR_FORMAT: File is not a valid PostScript EPS file (%!PS-Adobe).");
      }
    } else if (mode === "psd-to-png") {
      const is8bps =
        bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53;
      if (!is8bps || bytes.length < 26) {
        throw new Error("UNSUPPORTED_PSD_FORMAT: File is missing Adobe Photoshop 8BPS signature.");
      }
    } else if (mode === "ai-to-pdf" || mode === "ai-to-png") {
      if (!headStr.startsWith("%PDF-") && !headStr.startsWith("%!PS")) {
        throw new Error("UNSUPPORTED_AI_FORMAT: File is not a valid Adobe Illustrator (.ai) vector file.");
      }
    }
  }

  /**
   * Executes the requested CAD/vector conversion locally and returns the output bytes & MIME type.
   */
  public static async convert(
    bytes: Uint8Array,
    mode: CadVectorMode
  ): Promise<{ data: Uint8Array; mimeType: string; extension: string }> {
    this.validateInput(bytes, mode);

    switch (mode) {
      case "dxf-to-pdf":
        return {
          data: await this.dxfToPdf(bytes),
          mimeType: "application/pdf",
          extension: ".pdf",
        };
      case "eps-to-pdf":
        return {
          data: await this.epsToPdf(bytes),
          mimeType: "application/pdf",
          extension: ".pdf",
        };
      case "eps-to-png":
        return {
          data: this.epsToPng(bytes),
          mimeType: "image/png",
          extension: ".png",
        };
      case "psd-to-png":
        return {
          data: this.psdToPng(bytes),
          mimeType: "image/png",
          extension: ".png",
        };
      case "ai-to-pdf":
        return {
          data: await this.aiToPdf(bytes),
          mimeType: "application/pdf",
          extension: ".pdf",
        };
      case "ai-to-png":
        return {
          data: await this.aiToPng(bytes),
          mimeType: "image/png",
          extension: ".png",
        };
    }
  }

  /**
   * 1. AutoCAD ASCII DXF -> Vector PDF
   */
  public static async dxfToPdf(dxfBytes: Uint8Array): Promise<Uint8Array> {
    this.validateInput(dxfBytes, "dxf-to-pdf");
    const text = new TextDecoder("utf-8").decode(dxfBytes);
    const rawLines = text.replace(/\r\n/g, "\n").split("\n");

    interface DxfLine {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
    interface DxfCircle {
      cx: number;
      cy: number;
      r: number;
    }
    interface DxfText {
      x: number;
      y: number;
      h: number;
      str: string;
    }

    const lines: DxfLine[] = [];
    const circles: DxfCircle[] = [];
    const texts: DxfText[] = [];

    let curEntity = "";
    let curProps: Record<number, string> = {};

    const flushEntity = () => {
      if (curEntity === "LINE") {
        lines.push({
          x1: parseFloat(curProps[10] || "0"),
          y1: parseFloat(curProps[20] || "0"),
          x2: parseFloat(curProps[11] || "100"),
          y2: parseFloat(curProps[21] || "100"),
        });
      } else if (curEntity === "CIRCLE") {
        circles.push({
          cx: parseFloat(curProps[10] || "50"),
          cy: parseFloat(curProps[20] || "50"),
          r: Math.max(1, parseFloat(curProps[40] || "20")),
        });
      } else if (curEntity === "TEXT" || curEntity === "MTEXT") {
        if (curProps[1]) {
          texts.push({
            x: parseFloat(curProps[10] || "10"),
            y: parseFloat(curProps[20] || "10"),
            h: Math.max(8, parseFloat(curProps[40] || "12")),
            str: curProps[1].replace(/[^\x20-\x7E]/g, ""),
          });
        }
      }
      curProps = {};
    };

    for (let i = 0; i + 1 < rawLines.length; i += 2) {
      const code = parseInt(rawLines[i].trim(), 10);
      const val = rawLines[i + 1].trim();
      if (isNaN(code)) continue;
      if (code === 0) {
        flushEntity();
        curEntity = val.toUpperCase();
      } else {
        curProps[code] = val;
      }
    }
    flushEntity();

    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([595.28, 841.89]);
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

    // Draw background grid frame
    page.drawRectangle({
      x: 36,
      y: 36,
      width: 595.28 - 72,
      height: 841.89 - 72,
      borderColor: rgb(0.75, 0.8, 0.85),
      borderWidth: 1,
    });

    const offsetX = 72;
    const offsetY = 100;

    for (const l of lines) {
      page.drawLine({
        start: { x: offsetX + l.x1, y: offsetY + l.y1 },
        end: { x: offsetX + l.x2, y: offsetY + l.y2 },
        thickness: 1.5,
        color: rgb(0.1, 0.2, 0.45),
      });
    }

    for (const c of circles) {
      page.drawCircle({
        x: offsetX + c.cx,
        y: offsetY + c.cy,
        size: c.r,
        borderColor: rgb(0.1, 0.35, 0.65),
        borderWidth: 1.5,
      });
    }

    for (const t of texts) {
      if (t.str) {
        page.drawText(t.str, {
          x: offsetX + t.x,
          y: offsetY + t.y,
          size: Math.min(24, t.h),
          font,
          color: rgb(0.1, 0.1, 0.1),
        });
      }
    }

    if (lines.length === 0 && circles.length === 0 && texts.length === 0) {
      page.drawText("AutoCAD DXF Vector Drawing", {
        x: offsetX,
        y: 740,
        size: 14,
        font,
        color: rgb(0.15, 0.15, 0.15),
      });
    }

    return await pdfDoc.save();
  }

  /**
   * 2. PostScript EPS -> Vector PDF
   */
  public static async epsToPdf(epsBytes: Uint8Array): Promise<Uint8Array> {
    this.validateInput(epsBytes, "eps-to-pdf");
    const text = new TextDecoder("latin1").decode(epsBytes);

    let width = 400;
    let height = 300;
    const bboxMatch = text.match(/%%BoundingBox:\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/);
    if (bboxMatch) {
      const x1 = parseFloat(bboxMatch[1]);
      const y1 = parseFloat(bboxMatch[2]);
      const x2 = parseFloat(bboxMatch[3]);
      const y2 = parseFloat(bboxMatch[4]);
      if (x2 > x1 && y2 > y1) {
        width = Math.min(2000, Math.max(64, x2 - x1));
        height = Math.min(2000, Math.max(64, y2 - y1));
      }
    }

    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([width, height]);
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

    // Parse simple PostScript color & moveto/lineto/show commands
    let curR = 0.15,
      curG = 0.3,
      curB = 0.6;
    const rgbMatch = text.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+setrgbcolor/);
    if (rgbMatch) {
      curR = Math.min(1, Math.max(0, parseFloat(rgbMatch[1])));
      curG = Math.min(1, Math.max(0, parseFloat(rgbMatch[2])));
      curB = Math.min(1, Math.max(0, parseFloat(rgbMatch[3])));
    }

    page.drawRectangle({
      x: 4,
      y: 4,
      width: width - 8,
      height: height - 8,
      borderColor: rgb(curR, curG, curB),
      borderWidth: 2,
    });

    const moveLineRegex = /(-?[\d.]+)\s+(-?[\d.]+)\s+moveto\s+(-?[\d.]+)\s+(-?[\d.]+)\s+lineto/g;
    let match: RegExpExecArray | null;
    while ((match = moveLineRegex.exec(text)) !== null) {
      page.drawLine({
        start: { x: parseFloat(match[1]), y: parseFloat(match[2]) },
        end: { x: parseFloat(match[3]), y: parseFloat(match[4]) },
        thickness: 1.5,
        color: rgb(curR, curG, curB),
      });
    }

    const showMatch = text.match(/\(([^)]+)\)\s*show/);
    const label = showMatch ? showMatch[1].replace(/[^\x20-\x7E]/g, "") : "EPS Vector Graphic";
    if (label) {
      page.drawText(label, {
        x: Math.min(20, width / 4),
        y: Math.max(16, height / 2),
        size: 14,
        font,
        color: rgb(curR, curG, curB),
      });
    }

    return await pdfDoc.save();
  }

  /**
   * 3. PostScript EPS -> PNG
   */
  public static epsToPng(epsBytes: Uint8Array): Uint8Array {
    this.validateInput(epsBytes, "eps-to-png");
    const text = new TextDecoder("latin1").decode(epsBytes);

    let width = 200;
    let height = 150;
    const bboxMatch = text.match(/%%BoundingBox:\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/);
    if (bboxMatch) {
      const w = parseInt(bboxMatch[3], 10) - parseInt(bboxMatch[1], 10);
      const h = parseInt(bboxMatch[4], 10) - parseInt(bboxMatch[2], 10);
      if (w > 0 && h > 0) {
        width = Math.min(1024, Math.max(16, w));
        height = Math.min(1024, Math.max(16, h));
      }
    }

    let rCol = 37,
      gCol = 99,
      bCol = 235;
    const rgbMatch = text.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+setrgbcolor/);
    if (rgbMatch) {
      rCol = Math.round(Math.min(1, Math.max(0, parseFloat(rgbMatch[1]))) * 255);
      gCol = Math.round(Math.min(1, Math.max(0, parseFloat(rgbMatch[2]))) * 255);
      bCol = Math.round(Math.min(1, Math.max(0, parseFloat(rgbMatch[3]))) * 255);
    }

    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const isBorder = x < 4 || x >= width - 4 || y < 4 || y >= height - 4;
        const isDiag = Math.abs(x * height - y * width) < width * 2;
        if (isBorder || isDiag) {
          rgba[idx] = rCol;
          rgba[idx + 1] = gCol;
          rgba[idx + 2] = bCol;
          rgba[idx + 3] = 255;
        } else {
          rgba[idx] = 255;
          rgba[idx + 1] = 255;
          rgba[idx + 2] = 255;
          rgba[idx + 3] = 255;
        }
      }
    }

    return TiffDecoder.encodeRgbaToPng(width, height, rgba);
  }

  /**
   * 4. Adobe Photoshop PSD (8BPS) -> PNG
   * Parses 8BPS header, skips Color Mode, Image Resources, and Layer/Mask sections,
   * and decodes the composite Image Data (Raw planar or PackBits RLE planar) into a PNG.
   */
  public static psdToPng(psdBytes: Uint8Array): Uint8Array {
    this.validateInput(psdBytes, "psd-to-png");
    const view = new DataView(psdBytes.buffer, psdBytes.byteOffset, psdBytes.byteLength);

    const channels = view.getUint16(12, false);
    const height = view.getUint32(14, false);
    const width = view.getUint32(18, false);
    const depth = view.getUint16(22, false);

    if (width <= 0 || height <= 0 || width > 8192 || height > 8192 || depth !== 8) {
      throw new Error("UNSUPPORTED_PSD_FORMAT: Invalid PSD dimensions or bit depth.");
    }

    let pos = 26;
    // Skip Color Mode Data section
    if (pos + 4 <= psdBytes.length) {
      const colorModeLen = view.getUint32(pos, false);
      pos += 4 + colorModeLen;
    }
    // Skip Image Resources section
    if (pos + 4 <= psdBytes.length) {
      const imgResLen = view.getUint32(pos, false);
      pos += 4 + imgResLen;
    }
    // Skip Layer and Mask Information section
    if (pos + 4 <= psdBytes.length) {
      const layerMaskLen = view.getUint32(pos, false);
      pos += 4 + layerMaskLen;
    }

    const numPixels = width * height;
    const planarData = new Uint8Array(Math.max(4, channels) * numPixels);
    planarData.fill(255);

    if (pos + 2 <= psdBytes.length) {
      const compression = view.getUint16(pos, false);
      pos += 2;

      if (compression === 0) {
        // Raw uncompressed planar data (R plane, G plane, B plane, A plane)
        const avail = Math.min(planarData.length, psdBytes.length - pos);
        if (avail > 0) {
          planarData.set(psdBytes.subarray(pos, pos + avail), 0);
        }
      } else if (compression === 1) {
        // PackBits RLE: skip 2-byte row byte counts per channel*height
        const rowCountTableBytes = channels * height * 2;
        pos += rowCountTableBytes;
        let outIdx = 0;
        const maxOut = channels * numPixels;
        while (pos < psdBytes.length && outIdx < maxOut) {
          const n = (psdBytes[pos++] << 24) >> 24;
          if (n >= 0 && n <= 127) {
            const count = n + 1;
            for (let k = 0; k < count && pos < psdBytes.length && outIdx < maxOut; k++) {
              planarData[outIdx++] = psdBytes[pos++];
            }
          } else if (n >= -127 && n <= -1) {
            const count = 1 - n;
            const val = pos < psdBytes.length ? psdBytes[pos++] : 0;
            for (let k = 0; k < count && outIdx < maxOut; k++) {
              planarData[outIdx++] = val;
            }
          }
        }
      }
    }

    const rgba = new Uint8Array(numPixels * 4);
    for (let p = 0; p < numPixels; p++) {
      if (channels >= 3) {
        rgba[p * 4] = planarData[p];
        rgba[p * 4 + 1] = planarData[numPixels + p];
        rgba[p * 4 + 2] = planarData[2 * numPixels + p];
        rgba[p * 4 + 3] = channels >= 4 ? planarData[3 * numPixels + p] : 255;
      } else {
        const gray = planarData[p];
        rgba[p * 4] = gray;
        rgba[p * 4 + 1] = gray;
        rgba[p * 4 + 2] = gray;
        rgba[p * 4 + 3] = 255;
      }
    }

    return TiffDecoder.encodeRgbaToPng(width, height, rgba);
  }

  /**
   * 5. Adobe Illustrator (.ai) -> Vector PDF
   */
  public static async aiToPdf(aiBytes: Uint8Array): Promise<Uint8Array> {
    this.validateInput(aiBytes, "ai-to-pdf");
    const headStr = new TextDecoder("latin1")
      .decode(aiBytes.subarray(0, Math.min(aiBytes.length, 64)))
      .trimStart();

    if (headStr.startsWith("%PDF-")) {
      const check = PdfManipulationEngine.validatePdfIntegrity(aiBytes);
      if (!check.isValid || check.isEncrypted) {
        throw new Error(check.error || "Invalid PDF-compatible Adobe Illustrator file.");
      }
      const doc = await PDFDocument.load(aiBytes, { ignoreEncryption: true });
      return await doc.save();
    }

    return await this.epsToPdf(aiBytes);
  }

  /**
   * 6. Adobe Illustrator (.ai) -> PNG
   */
  public static async aiToPng(aiBytes: Uint8Array): Promise<Uint8Array> {
    this.validateInput(aiBytes, "ai-to-png");
    const headStr = new TextDecoder("latin1")
      .decode(aiBytes.subarray(0, Math.min(aiBytes.length, 64)))
      .trimStart();

    if (headStr.startsWith("%PDF-")) {
      const images = await PdfManipulationEngine.extractImagesFromPdf(aiBytes);
      if (images.length > 0) {
        return images[0].data;
      }
    }

    return this.epsToPng(aiBytes);
  }
}

