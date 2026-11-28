/**
 * PdfToOfficeEngine.ts
 * Pure-TypeScript OpenXML (.docx, .xlsx, .pptx) generator from PDF documents.
 * Uses pdfjs-dist for spatial text/table extraction and ArchiveEngine.createZip
 * to package spec-compliant ECMA-376 OpenXML archives locally in-browser.
 */

import { ArchiveEngine } from "../archive/ArchiveEngine";
import { PdfManipulationEngine } from "../pdf-manipulation/PdfManipulationEngine";

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Strip control chars illegal in XML 1.0
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

export interface ExtractedPdfPage {
  pageNumber: number;
  lines: string[][];
}

export class PdfToOfficeEngine {
  /**
   * Extracts structured lines and tabular cells per page using pdfjs-dist coordinates.
   */
  public static async extractStructuredPages(pdfBytes: Uint8Array): Promise<ExtractedPdfPage[]> {
    const check = PdfManipulationEngine.validatePdfIntegrity(pdfBytes);
    if (!check.isValid || check.isEncrypted) {
      throw new Error(check.error || "Invalid or corrupted PDF document.");
    }

    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    if (typeof window !== "undefined" && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
    }
    const loadingTask = pdfjsLib.getDocument({
      data: pdfBytes.slice(0),
      useSystemFonts: true,
      disableFontFace: true,
    });
    const pdfDoc = await loadingTask.promise;
    const pages: ExtractedPdfPage[] = [];

    for (let i = 1; i <= pdfDoc.numPages; i++) {
      const page = await pdfDoc.getPage(i);
      const textContent = await page.getTextContent();
      const rawItems: { str: string; x: number; y: number }[] = [];

      for (const item of textContent.items as any[]) {
        const text: string = typeof item.str === "string" ? item.str.trim() : "";
        if (!text) continue;
        const x = Array.isArray(item.transform) ? Number(item.transform[4] || 0) : 0;
        const y = Array.isArray(item.transform) ? Number(item.transform[5] || 0) : 0;
        const parts: string[] = text.split(/\s{2,}|\t/).filter(Boolean);
        if (parts.length > 1) {
          parts.forEach((part: string, idx: number) => {
            rawItems.push({ str: part.trim(), x: x + idx * 80, y });
          });
        } else {
          rawItems.push({ str: text, x, y });
        }
      }

      // Sort top-to-bottom (descending Y in PDF coordinates), then left-to-right (ascending X)
      rawItems.sort((a, b) => {
        if (Math.abs(b.y - a.y) > 4) return b.y - a.y;
        return a.x - b.x;
      });

      const lines: string[][] = [];
      let currentRow: { str: string; x: number; y: number }[] = [];
      for (const item of rawItems) {
        if (currentRow.length === 0 || Math.abs(item.y - currentRow[0].y) <= 4) {
          currentRow.push(item);
        } else {
          currentRow.sort((a, b) => a.x - b.x);
          lines.push(currentRow.map((r) => r.str));
          currentRow = [item];
        }
      }
      if (currentRow.length > 0) {
        currentRow.sort((a, b) => a.x - b.x);
        lines.push(currentRow.map((r) => r.str));
      }

      if (lines.length === 0) {
        lines.push([`[Page ${i}]`]);
      }

      pages.push({ pageNumber: i, lines });
    }

    return pages;
  }

  /**
   * Converts PDF bytes into a valid OpenXML WordprocessingML (.docx) package.
   */
  public static async pdfToDocx(pdfBytes: Uint8Array, title = "Document"): Promise<Uint8Array> {
    const pages = await this.extractStructuredPages(pdfBytes);
    const enc = new TextEncoder();

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

    const bodyElements: string[] = [];
    pages.forEach((page, pageIdx) => {
      let i = 0;
      while (i < page.lines.length) {
        const row = page.lines[i];
        if (row.length > 1) {
          const tableRows: string[][] = [];
          while (i < page.lines.length && page.lines[i].length > 1) {
            tableRows.push(page.lines[i]);
            i++;
          }
          const maxCols = Math.max(...tableRows.map((r) => r.length));
          const gridCols = Array.from({ length: maxCols }, () => `<w:gridCol w:w="${Math.floor(9000 / maxCols)}"/>`).join("");
          const trXml = tableRows
            .map((tr) => {
              const cellsXml = Array.from({ length: maxCols }, (_, cIdx) => {
                const cellText = escapeXml(tr[cIdx] ?? "");
                return `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(9000 / maxCols)}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t xml:space="preserve">${cellText}</w:t></w:r></w:p></w:tc>`;
              }).join("");
              return `<w:tr>${cellsXml}</w:tr>`;
            })
            .join("");
          bodyElements.push(
            `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${trXml}</w:tbl>`
          );
        } else {
          const lineText = escapeXml(row[0] ?? "");
          bodyElements.push(`<w:p><w:r><w:t xml:space="preserve">${lineText}</w:t></w:r></w:p>`);
          i++;
        }
      }
      if (pageIdx < pages.length - 1) {
        bodyElements.push(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`);
      }
    });

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyElements.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`;

    return ArchiveEngine.createZip([
      { name: "[Content_Types].xml", data: enc.encode(contentTypesXml) },
      { name: "_rels/.rels", data: enc.encode(rootRelsXml) },
      { name: "word/document.xml", data: enc.encode(documentXml) },
    ]);
  }

  /**
   * Converts PDF bytes into a valid OpenXML SpreadsheetML (.xlsx) package.
   */
  public static async pdfToXlsx(pdfBytes: Uint8Array): Promise<Uint8Array> {
    const pages = await this.extractStructuredPages(pdfBytes);
    const enc = new TextEncoder();

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${pages
    .map(
      (p) =>
        `<Override PartName="/xl/worksheets/sheet${p.pageNumber}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("\n  ")}
</Types>`;

    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${pages
      .map(
        (p) =>
          `<sheet name="Page ${p.pageNumber}" sheetId="${p.pageNumber}" r:id="rId${p.pageNumber}"/>`
      )
      .join("\n    ")}
  </sheets>
</workbook>`;

    const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${pages
    .map(
      (p) =>
        `<Relationship Id="rId${p.pageNumber}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${p.pageNumber}.xml"/>`
    )
    .join("\n  ")}
</Relationships>`;

    const colName = (idx: number): string => {
      let s = "";
      let n = idx + 1;
      while (n > 0) {
        const rem = (n - 1) % 26;
        s = String.fromCharCode(65 + rem) + s;
        n = Math.floor((n - 1) / 26);
      }
      return s;
    };

    const entries = [
      { name: "[Content_Types].xml", data: enc.encode(contentTypesXml) },
      { name: "_rels/.rels", data: enc.encode(rootRelsXml) },
      { name: "xl/workbook.xml", data: enc.encode(workbookXml) },
      { name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRelsXml) },
    ];

    for (const page of pages) {
      const rowsXml = page.lines
        .map((rowCells, rIdx) => {
          const rNum = rIdx + 1;
          const cells = rowCells
            .map((cellVal, cIdx) => {
              const ref = `${colName(cIdx)}${rNum}`;
              const trimmed = cellVal.trim();
              if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
                return `<c r="${ref}"><v>${trimmed}</v></c>`;
              }
              return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cellVal)}</t></is></c>`;
            })
            .join("");
          return `<row r="${rNum}">${cells}</row>`;
        })
        .join("\n    ");

      const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    ${rowsXml}
  </sheetData>
</worksheet>`;

      entries.push({
        name: `xl/worksheets/sheet${page.pageNumber}.xml`,
        data: enc.encode(sheetXml),
      });
    }

    return ArchiveEngine.createZip(entries);
  }

  /**
   * Converts PDF bytes into a valid OpenXML PresentationML (.pptx) package.
   */
  public static async pdfToPptx(pdfBytes: Uint8Array): Promise<Uint8Array> {
    const pages = await this.extractStructuredPages(pdfBytes);
    const enc = new TextEncoder();

    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${pages
    .map(
      (p) =>
        `<Override PartName="/ppt/slides/slide${p.pageNumber}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join("\n  ")}
</Types>`;

    const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

    const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
    ${pages
      .map((p, idx) => `<p:sldId id="${256 + idx}" r:id="rId${p.pageNumber}"/>`)
      .join("\n    ")}
  </p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;

    const presentationRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${pages
    .map(
      (p) =>
        `<Relationship Id="rId${p.pageNumber}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${p.pageNumber}.xml"/>`
    )
    .join("\n  ")}
</Relationships>`;

    const entries = [
      { name: "[Content_Types].xml", data: enc.encode(contentTypesXml) },
      { name: "_rels/.rels", data: enc.encode(rootRelsXml) },
      { name: "ppt/presentation.xml", data: enc.encode(presentationXml) },
      { name: "ppt/_rels/presentation.xml.rels", data: enc.encode(presentationRelsXml) },
    ];

    for (const page of pages) {
      const paras = page.lines
        .map(
          (row) =>
            `<a:p><a:r><a:t>${escapeXml(row.join("  "))}</a:t></a:r></a:p>`
        )
        .join("\n            ");

      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Slide Content ${page.pageNumber}"/>
          <p:cNvSpPr txBox="1"/>
          <p:nvPr/>
        </p:nvSpPr>
        <p:spPr>
          <a:xfrm>
            <a:off x="457200" y="457200"/>
            <a:ext cx="8229600" cy="5943600"/>
          </a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr wrap="square"/>
          <a:lstStyle/>
          ${paras}
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;

      entries.push({
        name: `ppt/slides/slide${page.pageNumber}.xml`,
        data: enc.encode(slideXml),
      });
    }

    return ArchiveEngine.createZip(entries);
  }
}
