/**
 * Download and text extraction for files attached in Slack messages and Notion file/PDF blocks
 * (CON-16). Size-capped, host-allowlisted (no fetching of arbitrary user-supplied URLs), and
 * limited to formats we can turn into text: PDF, DOCX and text-like files (snippets, code, CSV,
 * Markdown, JSON…). Images, audio, video and archives are skipped (no OCR).
 *
 * When a shared extractor (lib/extract-text.ts) lands, extractFileText should delegate to it.
 */
import { withRetry, HttpError, isTransientError } from "@/lib/retry";

/** Default per-file cap; override with CONNECTOR_MAX_FILE_BYTES. */
export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Text kept from one file, so one huge log does not drown a channel or page. */
export const MAX_FILE_TEXT_CHARS = 200_000;

export function maxFileBytes(): number {
  return Number(process.env.CONNECTOR_MAX_FILE_BYTES) || DEFAULT_MAX_FILE_BYTES;
}

export type FileKind = "pdf" | "docx" | "text";

const TEXT_EXTENSIONS = new Set([
  "txt", "text", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "xml", "html", "htm", "log", "ini", "toml",
  "js", "jsx", "ts", "tsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp", "cs", "php",
  "sh", "bash", "zsh", "sql", "css", "scss", "graphql", "proto", "env", "conf", "diff", "patch",
]);

/** Slack snippet filetypes that are plain text (Slack's own names). */
const SLACK_TEXT_FILETYPES = new Set([
  "text", "markdown", "csv", "tsv", "json", "yaml", "xml", "html", "javascript", "typescript", "python",
  "ruby", "go", "rust", "java", "kotlin", "swift", "c", "cpp", "csharp", "php", "shell", "sql", "css", "diff",
  "groovy", "perl", "scala", "haskell", "lua", "r", "dockerfile", "makefile", "powershell", "vb", "matlab",
]);

function extensionOf(name: string | null | undefined): string {
  const m = /\.([a-z0-9]+)$/i.exec(name ?? "");
  return m ? m[1].toLowerCase() : "";
}

/** Which extractor applies, from MIME type, Slack filetype or file name. null = unsupported. */
export function fileKindOf(input: { mimeType?: string | null; name?: string | null; filetype?: string | null }): FileKind | null {
  const mime = (input.mimeType ?? "").toLowerCase().split(";")[0].trim();
  const ext = extensionOf(input.name);
  const filetype = (input.filetype ?? "").toLowerCase();
  if (mime === "application/pdf" || ext === "pdf" || filetype === "pdf") return "pdf";
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || ext === "docx" || filetype === "docx") return "docx";
  if (mime.startsWith("text/")) return "text";
  if (["application/json", "application/xml", "application/x-yaml", "application/yaml", "application/javascript", "application/x-sh", "application/sql"].includes(mime)) return "text";
  if (SLACK_TEXT_FILETYPES.has(filetype)) return "text";
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  return null;
}

/** File type label stored on the Document (freshness/decay and UI icons key on it). */
export function documentFileType(kind: FileKind): string {
  return kind === "pdf" ? "pdf" : kind === "docx" ? "docx" : "text";
}

export class FileTooLargeError extends Error {
  constructor(readonly bytes: number, readonly limit: number) {
    super(`File is larger than the ${Math.round(limit / 1024 / 1024)} MB indexing limit`);
    this.name = "FileTooLargeError";
  }
}

/** Is `url` an https URL on one of `allowedHosts` (exact host or a subdomain of it)? */
export function isAllowedHost(url: string, allowedHosts: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return allowedHosts.some(h => host === h || host.endsWith(`.${h}`));
}

/**
 * GET a file with retries, refusing it (FileTooLargeError) if Content-Length or the streamed body
 * goes over `maxBytes`. Returns the body and the response content type.
 */
export async function downloadWithLimit(
  url: string,
  options: { headers?: Record<string, string>; maxBytes?: number; allowedHosts: string[] }
): Promise<{ buffer: Buffer; contentType: string }> {
  if (!isAllowedHost(url, options.allowedHosts)) throw new Error("Refusing to download a file from an unexpected host");
  const limit = options.maxBytes ?? maxFileBytes();

  return withRetry(
    async () => {
      const res = await fetch(url, { headers: options.headers, redirect: "follow" });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new HttpError(`File download failed: HTTP ${res.status}`, res.status);
      }
      const declared = Number(res.headers.get("content-length"));
      if (declared && declared > limit) {
        await res.body?.cancel().catch(() => undefined);
        throw new FileTooLargeError(declared, limit);
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.body) return { buffer: Buffer.alloc(0), contentType };
      const reader = res.body.getReader();
      const parts: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel().catch(() => undefined);
          throw new FileTooLargeError(total, limit);
        }
        parts.push(value);
      }
      return { buffer: Buffer.concat(parts), contentType };
    },
    { retries: 3, isRetryable: err => !(err instanceof FileTooLargeError) && isTransientError(err) }
  );
}

let pdfPolyfilled = false;
function polyfillPdfGlobals() {
  if (pdfPolyfilled) return;
  pdfPolyfilled = true;
  // pdf.js expects a few DOM classes even for text extraction (same as the Drive connector/upload route).
  const g = globalThis as Record<string, unknown>;
  if (typeof g.DOMMatrix === "undefined") {
    g.DOMMatrix = class DOMMatrix {
      a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
    };
  }
  if (typeof g.ImageData === "undefined") g.ImageData = class ImageData {};
  if (typeof g.Path2D === "undefined") g.Path2D = class Path2D {};
}

async function pdfText(buffer: Buffer): Promise<string> {
  polyfillPdfGlobals();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pdfImport = require("pdf-parse");
  const PDFParse = pdfImport.PDFParse || (typeof pdfImport === "function" ? pdfImport : pdfImport.default);
  try {
    PDFParse.setWorker(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs"));
  } catch {
    // Older builds resolve the worker themselves.
  }
  const parser = new PDFParse({ data: buffer });
  try {
    const parsed = await parser.getText();
    return String(parsed?.text ?? "");
  } finally {
    await parser.destroy?.();
  }
}

async function docxText(buffer: Buffer): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mammoth = require("mammoth");
  const result = await mammoth.extractRawText({ buffer });
  return String(result?.value ?? "");
}

/** A body that is really a login/HTML error page (e.g. a Slack file fetched without files:read). */
function looksLikeHtml(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html");
}

/** Text of a downloaded file, trimmed to MAX_FILE_TEXT_CHARS. Empty string when nothing usable. */
export async function extractFileText(buffer: Buffer, kind: FileKind, options: { allowHtml?: boolean } = {}): Promise<string> {
  if (buffer.length === 0) return "";
  let text: string;
  if (kind === "pdf") {
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") return "";
    text = await pdfText(buffer);
  } else if (kind === "docx") {
    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) return ""; // not a zip
    text = await docxText(buffer);
  } else {
    if (!options.allowHtml && looksLikeHtml(buffer)) return "";
    if (buffer.subarray(0, 8192).includes(0)) return ""; // binary
    text = buffer.toString("utf8");
  }
  text = text.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
  return text.length > MAX_FILE_TEXT_CHARS ? `${text.slice(0, MAX_FILE_TEXT_CHARS)}\n…` : text;
}
