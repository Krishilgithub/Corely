/**
 * Download and text extraction for files attached in Slack messages and Notion file/PDF blocks
 * (CON-16). Size-capped, host-allowlisted (no fetching of arbitrary user-supplied URLs), and
 * limited to formats we can turn into text. Parsing goes through the shared extractor
 * (modules/sources/parsers: PDF, Word, Excel, PowerPoint, text/CSV/JSON), the same one Drive,
 * Gmail attachments and uploads use. Slack snippets and code files are read as plain text.
 * Images, audio, video and archives are skipped (no OCR).
 */
import { withRetry, HttpError, isTransientError } from "@/lib/retry";
import {
  cleanText,
  extractText,
  fileKind as sharedFileKind,
  maxFileBytes as sharedMaxFileBytes,
  MIME,
  type FileKind as SharedFileKind,
} from "@/modules/sources/parsers";

/** Text kept from one file, so one huge log does not drown a channel or page. */
export const MAX_FILE_TEXT_CHARS = 200_000;

/** Per-file cap: CONNECTOR_MAX_FILE_BYTES when set, else the shared parser limit (INGEST_MAX_FILE_BYTES, 25 MB). */
export function maxFileBytes(): number {
  return Number(process.env.CONNECTOR_MAX_FILE_BYTES) || sharedMaxFileBytes();
}

/** The shared parser kinds (pdf, docx, xlsx, pptx, text, csv). */
export type FileKind = SharedFileKind;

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

/** Slack's filetype names for the office/PDF formats the shared parser reads. */
const SLACK_DOCUMENT_FILETYPES: Record<string, FileKind> = { pdf: "pdf", docx: "docx", xlsx: "xlsx", pptx: "pptx", csv: "csv", tsv: "csv" };

/** Which extractor applies, from MIME type, Slack filetype or file name. null = unsupported. */
export function fileKindOf(input: { mimeType?: string | null; name?: string | null; filetype?: string | null }): FileKind | null {
  const shared = sharedFileKind({ mimeType: input.mimeType, fileName: input.name });
  if (shared) return shared;
  const mime = (input.mimeType ?? "").toLowerCase().split(";")[0].trim();
  const ext = extensionOf(input.name);
  const filetype = (input.filetype ?? "").toLowerCase();
  if (SLACK_DOCUMENT_FILETYPES[filetype]) return SLACK_DOCUMENT_FILETYPES[filetype];
  // Code, snippets, logs and other text-like files the shared parser has no MIME/extension entry for.
  if (mime.startsWith("text/")) return "text";
  if (["application/json", "application/xml", "application/x-yaml", "application/yaml", "application/javascript", "application/x-sh", "application/sql"].includes(mime)) return "text";
  if (SLACK_TEXT_FILETYPES.has(filetype)) return "text";
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  return null;
}

/** File type label stored on the Document (freshness/decay in lib/freshness.ts and UI icons key on it). */
export function documentFileType(kind: FileKind): string {
  return kind === "text" ? "text" : kind;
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

/** A body that is really a login/HTML error page (e.g. a Slack file fetched without files:read). */
function looksLikeHtml(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html");
}

/** Magic bytes each binary kind must start with (an HTML error page is never parsed as a PDF). */
function hasExpectedSignature(buffer: Buffer, kind: FileKind): boolean {
  if (kind === "pdf") return buffer.subarray(0, 5).toString("latin1") === "%PDF-";
  if (kind === "docx" || kind === "xlsx" || kind === "pptx") return buffer[0] === 0x50 && buffer[1] === 0x4b; // zip
  return true;
}

/**
 * Text of a downloaded file through the shared parser, trimmed to MAX_FILE_TEXT_CHARS. Empty string
 * when nothing usable (wrong magic bytes, an HTML error page, binary data); a file the parser
 * can't read throws (callers log and skip it).
 */
export async function extractFileText(buffer: Buffer, kind: FileKind, options: { allowHtml?: boolean } = {}): Promise<string> {
  if (buffer.length === 0 || !hasExpectedSignature(buffer, kind)) return "";
  let text: string;
  if (kind === "text" || kind === "csv") {
    if (!options.allowHtml && looksLikeHtml(buffer)) return "";
    if (buffer.subarray(0, 8192).includes(0)) return ""; // binary
    // Code and snippets have no MIME/extension entry in the shared parser: clean the text the same way.
    text = cleanText(buffer.toString("utf8").replace(/^\uFEFF/, ""));
  } else {
    // The download was already size-checked; parser errors go to the caller, which logs and skips the file.
    text = await extractText({ data: buffer, mimeType: MIME[kind], maxBytes: Math.max(buffer.length, maxFileBytes()) });
  }
  return text.length > MAX_FILE_TEXT_CHARS ? `${text.slice(0, MAX_FILE_TEXT_CHARS)}\n…` : text;
}
