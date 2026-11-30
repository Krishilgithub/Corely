/**
 * PDF text via pdf-parse v2 (pdf.js). pdf.js expects a few browser globals that serverless Node
 * runtimes may lack; minimal stand-ins are installed once (text extraction never draws).
 */
let prepared = false;

function preparePdfJs(PDFParse: { setWorker?: (src?: string) => string }) {
  if (prepared) return;
  prepared = true;
  const g = globalThis as Record<string, unknown>;
  if (typeof g.DOMMatrix === "undefined") {
    g.DOMMatrix = class DOMMatrix {
      a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
    };
  }
  if (typeof g.ImageData === "undefined") g.ImageData = class ImageData {};
  if (typeof g.Path2D === "undefined") g.Path2D = class Path2D {};
  try {
    // Point pdf.js at its worker file explicitly, so bundling doesn't break the "fake worker" lookup.
    PDFParse.setWorker?.(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"));
  } catch {
    // pdf-parse falls back to its bundled worker.
  }
}

export async function extractPdf(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  preparePdfJs(PDFParse);
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    // Drop pdf-parse's "-- 1 of 3 --" page separators.
    return result.text.replace(/^\s*-- \d+ of \d+ --\s*$/gm, "");
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}
