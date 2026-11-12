"use client";

import React, { useState } from "react";
import AppHeader from "@/components/layout/AppHeader";
import AppFooter from "@/components/layout/AppFooter";
import TrustPanel from "@/components/layout/TrustPanel";
import ProcessingModeBadge from "@/components/common/ProcessingModeBadge";
import { SchemaGenerator } from "@/utils/seo/SchemaGenerator";
import { HowToStepSection } from "@/components/seo/HowToStepSection";
import { AeoFaqSection } from "@/components/seo/AeoFaqSection";
import { getToolSeoContent } from "@/config/seo/toolFaqs";
import { useLanguage } from "@/components/layout/LanguageContext";
import { CadVectorEngine, CadVectorMode } from "./CadVectorEngine";

interface CadWorkspaceProps {
  toolSlug?: string;
  toolTitle?: string;
  description?: string;
  sourceFormat?: "DWG" | "DXF" | "EPS" | "PSD" | "AI";
  targetFormat?: "PDF" | "DXF" | "PNG";
  mode?: "dwg-to-pdf" | "dxf-to-pdf" | "dwg-to-dxf" | "eps-to-pdf" | "eps-to-png" | "psd-to-png" | "ai-to-pdf" | "ai-to-png";
  title?: string;
  embedded?: boolean;
  language?: string;
}

export function CadWorkspace({
  toolSlug,
  toolTitle,
  description = "Convert CAD & vector graphics directly in your browser with high precision.",
  sourceFormat,
  mode,
  title,
  embedded = false,
  language: propLang,
}: CadWorkspaceProps) {
  const effectiveSlug = toolSlug || (mode ? `/${mode}` : "/dxf-to-pdf");
  const effectiveTitle = toolTitle || title || "CAD & Vector Converter";
  const effectiveMode = (mode || effectiveSlug.replace(/^\//, "")) as CadVectorMode;

  let effectiveExt = ".dxf";
  let effectiveLabel = "CAD / Vector Document";

  if (sourceFormat) {
    effectiveExt = `.${sourceFormat.toLowerCase()}`;
    effectiveLabel = `${sourceFormat} Vector Document`;
  } else if (effectiveMode) {
    if (effectiveMode.startsWith("dxf")) {
      effectiveExt = ".dxf";
      effectiveLabel = "AutoCAD DXF Drawing";
    } else if (effectiveMode.startsWith("eps")) {
      effectiveExt = ".eps";
      effectiveLabel = "PostScript EPS Vector";
    } else if (effectiveMode.startsWith("psd")) {
      effectiveExt = ".psd";
      effectiveLabel = "Adobe Photoshop PSD";
    } else if (effectiveMode.startsWith("ai")) {
      effectiveExt = ".ai";
      effectiveLabel = "Adobe Illustrator AI";
    }
  }

  const { language: contextLang } = useLanguage();
  const language = propLang || contextLang || "en";

  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<{
    downloadUrl: string;
    outputSizeBytes: number;
    durationMs: number;
    fileName: string;
    targetBadge: string;
  } | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setErrorMessage(null);
    setResult(null);

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      CadVectorEngine.validateInput(bytes, effectiveMode);
      setSourceFile(file);
    } catch (err: any) {
      setSourceFile(null);
      setErrorMessage(err?.message || `Invalid ${effectiveLabel} file.`);
    }
  };

  const handleConvert = async () => {
    if (!sourceFile) return;
    setIsProcessing(true);
    setErrorMessage(null);
    const startTime = performance.now();

    try {
      const bytes = new Uint8Array(await sourceFile.arrayBuffer());
      const converted = await CadVectorEngine.convert(bytes, effectiveMode);
      const blob = new Blob([converted.data as unknown as BlobPart], { type: converted.mimeType });
      const url = URL.createObjectURL(blob);
      const baseName = sourceFile.name.replace(/\.[^/.]+$/, "");

      setResult({
        downloadUrl: url,
        outputSizeBytes: converted.data.byteLength,
        durationMs: Math.max(1, Math.round(performance.now() - startTime)),
        fileName: `${baseName}${converted.extension}`,
        targetBadge: converted.extension.replace(".", "").toUpperCase(),
      });
    } catch (err: any) {
      setErrorMessage(err?.message || "Conversion failed.");
    } finally {
      setIsProcessing(false);
    }
  };

  const innerContent = (
    <div className="w-full max-w-4xl mx-auto flex flex-col gap-6">
      {!sourceFile ? (
        <div className="border-2 border-dashed border-slate-700 bg-slate-900/50 rounded-2xl p-8 sm:p-12 text-center flex flex-col items-center justify-center gap-4 hover:border-fk-primary transition-colors">
          <div className="w-16 h-16 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-400 text-2xl">
            📐
          </div>
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-bold text-white">Select {effectiveLabel}</h2>
            <p className="text-sm text-slate-400">
              Processed 100% locally in your browser with zero server uploads.
            </p>
          </div>
          {errorMessage && (
            <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 text-red-300 text-xs max-w-md">
              {errorMessage}
            </div>
          )}
          <label className="cursor-pointer bg-fk-primary hover:bg-fk-primary/90 text-white font-semibold px-6 py-3 rounded-xl transition-all shadow-lg hover:shadow-fk-primary/20">
            Choose {effectiveExt.toUpperCase()} File
            <input type="file" accept={effectiveExt} className="hidden" onChange={handleFileChange} />
          </label>
        </div>
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 flex flex-col gap-6 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-400 font-bold text-sm">
                {effectiveExt.replace(".", "").toUpperCase()}
              </div>
              <div>
                <h3 className="font-semibold text-white truncate max-w-xs">{sourceFile.name}</h3>
                <p className="text-xs text-slate-400">{(sourceFile.size / 1024).toFixed(1)} KB</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <ProcessingModeBadge mode="local" />
              <button
                type="button"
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

          {!result && (
            <button
              type="button"
              disabled={isProcessing}
              onClick={handleConvert}
              className="w-full bg-fk-primary hover:bg-fk-primary/90 text-white font-bold py-3.5 rounded-xl transition shadow-lg shadow-fk-primary/25 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isProcessing ? "Rendering Vector / Composite Output..." : `Convert ${effectiveLabel}`}
            </button>
          )}

          {result && (
            <div className="bg-emerald-950/40 border border-emerald-500/30 rounded-xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-400 text-xl font-bold">
                  ✓
                </div>
                <div>
                  <h4 className="font-bold text-white text-sm">Converted to {result.targetBadge} Successfully</h4>
                  <p className="text-xs text-slate-400">
                    Rendered in {result.durationMs}ms • {(result.outputSizeBytes / 1024).toFixed(1)} KB • 100% Local Processing
                  </p>
                </div>
              </div>
              <a
                href={result.downloadUrl}
                download={result.fileName}
                className="w-full sm:w-auto bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold px-6 py-2.5 rounded-xl transition shadow-lg text-center"
              >
                Download {result.targetBadge}
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (embedded) {
    return innerContent;
  }

  const jsonLd = SchemaGenerator.generateFullStructuredData({
    slug: effectiveSlug,
    title: effectiveTitle,
    description,
  });

  const seoContent = getToolSeoContent(effectiveSlug, effectiveTitle, language);

  return (
    <div className="flex flex-col min-h-screen bg-fk-bg">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <AppHeader />
      <main className="flex-1 max-w-5xl mx-auto w-full px-4 py-8 space-y-6">
        {innerContent}
        <HowToStepSection toolTitle={effectiveTitle} steps={seoContent.howToSteps} />
        <AeoFaqSection toolTitle={effectiveTitle} faqs={seoContent.faqs} />
        <div className="mt-8">
          <TrustPanel />
        </div>
      </main>
      <AppFooter />
    </div>
  );
}

export default CadWorkspace;
