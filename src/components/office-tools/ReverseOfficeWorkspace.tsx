"use client";

import React, { useState } from "react";
import ProcessingModeBadge from "@/components/common/ProcessingModeBadge";
import { PdfToOfficeEngine } from "@/utils/pdf-to-office/PdfToOfficeEngine";
import { PdfManipulationEngine } from "@/utils/pdf-manipulation/PdfManipulationEngine";

export interface ReverseOfficeWorkspaceProps {
  toolTitle: string;
  toolSlug: string;
  apiEndpoint: string;
  targetFormatExtension: string; // e.g. ".docx", ".xlsx", ".pptx"
  targetFormatName: string; // e.g. "Word Document (DOCX)", "Excel Spreadsheet (XLSX)", "PowerPoint Presentation (PPTX)"
  targetFormatBadge: string; // e.g. "DOCX", "XLSX", "PPTX"
}

export const ReverseOfficeWorkspace: React.FC<ReverseOfficeWorkspaceProps> = ({
  toolTitle,
  toolSlug,
  targetFormatExtension,
  targetFormatName,
  targetFormatBadge,
}) => {
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [progressStage, setProgressStage] = useState<string>("Ready");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<{
    downloadUrl: string;
    outputSizeBytes: number;
    durationMs: number;
    fileName: string;
  } | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setErrorMessage("Please select a valid PDF file (.pdf).");
      setSourceFile(null);
      setResult(null);
      return;
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const integrity = PdfManipulationEngine.validatePdfIntegrity(bytes);
    if (!integrity.isValid || integrity.isEncrypted) {
      setErrorMessage(integrity.error || "Invalid or corrupted PDF file.");
      setSourceFile(null);
      setResult(null);
      return;
    }

    setErrorMessage(null);
    setResult(null);
    setSourceFile(file);
  };

  const executeConversion = async () => {
    if (!sourceFile) return;

    setIsProcessing(true);
    setErrorMessage(null);
    setProgressStage("Extracting PDF document layout and typography...");

    const startTime = performance.now();
    try {
      const pdfBytes = new Uint8Array(await sourceFile.arrayBuffer());
      setProgressStage(`Packaging OpenXML ${targetFormatBadge} container...`);

      const ext = targetFormatExtension.toLowerCase();
      let outputBytes: Uint8Array;
      let mimeType: string;

      if (ext === ".xlsx" || ext === ".xls") {
        outputBytes = await PdfToOfficeEngine.pdfToXlsx(pdfBytes);
        mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      } else if (ext === ".pptx" || ext === ".ppt") {
        outputBytes = await PdfToOfficeEngine.pdfToPptx(pdfBytes);
        mimeType = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
      } else {
        outputBytes = await PdfToOfficeEngine.pdfToDocx(pdfBytes, sourceFile.name);
        mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      }

      const blob = new Blob([outputBytes.buffer as ArrayBuffer], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      const outputExt = ext === ".xls" ? ".xlsx" : ext === ".ppt" ? ".pptx" : ext;

      setResult({
        downloadUrl: blobUrl,
        outputSizeBytes: outputBytes.byteLength,
        durationMs: Math.max(1, Math.round(performance.now() - startTime)),
        fileName: sourceFile.name.replace(/\.pdf$/i, outputExt),
      });
    } catch (err: any) {
      setErrorMessage(err?.message || "An unexpected error occurred during conversion.");
    } finally {
      setIsProcessing(false);
      setProgressStage("Ready");
    }
  };

  const handleDownload = () => {
    if (!result) return;
    const a = document.createElement("a");
    a.href = result.downloadUrl;
    a.download = result.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="w-full max-w-4xl mx-auto flex flex-col gap-6">
      {/* Upload Zone */}
      {!sourceFile && (
        <div className="border-2 border-dashed border-slate-700 bg-slate-900/50 rounded-2xl p-8 sm:p-12 text-center flex flex-col items-center justify-center gap-4 hover:border-fk-primary transition-colors">
          <div className="w-16 h-16 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-400 text-2xl">
            📄
          </div>
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-bold text-white">Select PDF Document</h2>
            <p className="text-sm text-slate-400">
              Convert PDF to editable {targetFormatName} locally in your browser.
            </p>
            <p className="text-xs text-slate-500 max-w-lg mt-1">
              Note: Extracts selectable text paragraphs, tabular rows/columns, and page breaks into {targetFormatBadge}. Scanned image-only pages, complex multi-column magazine layouts, and embedded vector graphics are not reconstructed.
            </p>
          </div>
          {errorMessage && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 text-red-300 text-xs max-w-md">
              {errorMessage}
            </div>
          )}
          <label className="cursor-pointer bg-fk-primary hover:bg-fk-primary/90 text-white font-semibold px-6 py-3 rounded-xl transition-all shadow-lg hover:shadow-fk-primary/20">
            Choose PDF File
            <input type="file" accept=".pdf,application/pdf" className="hidden" onChange={handleFileChange} />
          </label>
        </div>
      )}

      {/* Editor Workspace */}
      {sourceFile && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 flex flex-col gap-6 shadow-xl">
          {/* File Header */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-red-500/10 flex items-center justify-center text-red-400 font-bold text-sm">
                PDF
              </div>
              <div>
                <h3 className="font-semibold text-white truncate max-w-xs">{sourceFile.name}</h3>
                <p className="text-xs text-slate-400">{(sourceFile.size / 1024 / 1024).toFixed(2)} MB</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <ProcessingModeBadge mode="local" />
              <button
                onClick={() => {
                  setSourceFile(null);
                  setResult(null);
                  setErrorMessage(null);
                }}
                className="text-xs text-slate-400 hover:text-white px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 transition"
              >
                Change File
              </button>
            </div>
          </div>

          {errorMessage && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 text-red-300 text-xs">
              {errorMessage}
            </div>
          )}

          {/* Action Button */}
          {!result && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={executeConversion}
              className="w-full bg-fk-primary hover:bg-fk-primary/90 text-white font-bold py-3.5 rounded-xl transition shadow-lg shadow-fk-primary/25 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isProcessing ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>{progressStage}</span>
                </>
              ) : (
                `Convert to ${targetFormatBadge}`
              )}
            </button>
          )}

          {/* Result Card */}
          {result && (
            <div className="bg-emerald-950/40 border border-emerald-500/30 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-400 text-xl font-bold">
                  ✓
                </div>
                <div>
                  <h4 className="font-bold text-white text-sm">Converted to {targetFormatBadge} Successfully</h4>
                  <p className="text-xs text-slate-400">
                    Reconstructed in {result.durationMs}ms • {(result.outputSizeBytes / 1024).toFixed(1)} KB • 100% Local Processing
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDownload}
                className="w-full sm:w-auto bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold px-6 py-2.5 rounded-xl transition shadow-lg"
              >
                Download {targetFormatBadge}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
