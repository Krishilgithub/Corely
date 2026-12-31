/**
 * Shared file-to-text extraction for connectors and uploads (CON-16).
 *
 *   const kind = fileKind({ mimeType, fileName });            // null → unsupported
 *   const text = await extractText({ data, mimeType, fileName });
 *
 * Supports PDF (pdf-parse), Word .docx (mammoth), Excel .xlsx (exceljs), PowerPoint .pptx (slide XML
 * via jszip) and plain text, Markdown, CSV/TSV and JSON. Anything else throws UnsupportedFileError.
 * Callers check the size first with `checkFileSize` so a huge file is skipped with a readable reason
 * instead of being downloaded; `extractText` checks it again on the bytes it is given.
 */
import { extractDocx, extractPptx, extractXlsx } from "./office";
import { extractPdf } from "./pdf";

export type FileKind = "pdf" | "docx" | "xlsx" | "pptx" | "text" | "csv";

/** Default largest file we download and parse (25 MB). Override with INGEST_MAX_FILE_BYTES. */
export const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Longest text kept from one file. Longer text is cut with a note (keeps chunking/embedding bounded). */
export const MAX_EXTRACTED_CHARS = 2_000_000;

export function maxFileBytes(): number {
  const fromEnv = Number(process.env.INGEST_MAX_FILE_BYTES);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : DEFAULT_MAX_FILE_BYTES;
}

export const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

const KIND_BY_MIME: Record<string, FileKind> = {
  [MIME.pdf]: "pdf",
  [MIME.docx]: "docx",
  [MIME.xlsx]: "xlsx",
  [MIME.pptx]: "pptx",
  "text/plain": "text",
  "text/markdown": "text",
  "text/x-markdown": "text",
  "application/json": "text",
  "text/csv": "csv",
  "text/tab-separated-values": "csv",
};

const KIND_BY_EXTENSION: Record<string, FileKind> = {
  pdf: "pdf",
  docx: "docx",
  xlsx: "xlsx",
  pptx: "pptx",
  txt: "text",
  text: "text",
  md: "text",
  markdown: "text",
  json: "text",
  csv: "csv",
  tsv: "csv",
};

/** Human label for skip reasons and UI. */
export const KIND_LABEL: Record<FileKind, string> = {
  pdf: "PDF",
  docx: "Word document",
  xlsx: "Excel workbook",
  pptx: "PowerPoint presentation",
  text: "text file",
  csv: "CSV file",
};

export class UnsupportedFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedFileError";
  }
}

export class FileTooLargeError extends Error {
  readonly bytes: number;
  readonly limit: number;
  constructor(bytes: number, limit: number) {
    super(`larger than ${formatBytes(limit)} (${formatBytes(bytes)})`);
    this.name = "FileTooLargeError";
    this.bytes = bytes;
    this.limit = limit;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function extensionOf(fileName: string | null | undefined): string {
  const name = (fileName ?? "").toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1) : "";
}

/**
 * Which parser handles a file, from its MIME type, else its extension. Generic types
 * (application/octet-stream, which mail clients often send) fall back to the extension.
 */
export function fileKind(input: { mimeType?: string | null; fileName?: string | null }): FileKind | null {
  const mime = (input.mimeType ?? "").toLowerCase().split(";")[0].trim();
  if (mime && KIND_BY_MIME[mime]) return KIND_BY_MIME[mime];
  return KIND_BY_EXTENSION[extensionOf(input.fileName)] ?? null;
}

/** Throws FileTooLargeError when `bytes` is over the limit. Unknown sizes pass. */
export function checkFileSize(bytes: number | string | null | undefined, limit = maxFileBytes()): void {
  const n = typeof bytes === "string" ? Number(bytes) : bytes;
  if (typeof n === "number" && Number.isFinite(n) && n > limit) throw new FileTooLargeError(n, limit);
}

/** Text cleanup every parser shares: no NUL bytes (Postgres rejects them), normalised newlines, capped length. */
export function cleanText(text: string): string {
  let out = text.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
  if (out.length > MAX_EXTRACTED_CHARS) {
    out = `${out.slice(0, MAX_EXTRACTED_CHARS)}\n\n[Text truncated: the file is longer than Noviant indexes.]`;
  }
  return out;
}

export interface ExtractInput {
  data: Buffer | ArrayBuffer | Uint8Array;
  mimeType?: string | null;
  fileName?: string | null;
  /** Override the byte limit (e.g. a smaller one for email attachments). */
  maxBytes?: number;
}

function toBuffer(data: ExtractInput["data"]): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/** Extract the plain text of a supported file. Throws UnsupportedFileError / FileTooLargeError. */
export async function extractText(input: ExtractInput): Promise<string> {
  const kind = fileKind(input);
  if (!kind) {
    throw new UnsupportedFileError(`unsupported file type${input.mimeType ? ` (${input.mimeType})` : ""}`);
  }
  const buffer = toBuffer(input.data);
  checkFileSize(buffer.byteLength, input.maxBytes ?? maxFileBytes());

  let text: string;
  switch (kind) {
    case "pdf":
      text = await extractPdf(buffer);
      break;
    case "docx":
      text = await extractDocx(buffer);
      break;
    case "xlsx":
      text = await extractXlsx(buffer);
      break;
    case "pptx":
      text = await extractPptx(buffer);
      break;
    case "text":
    case "csv":
      text = buffer.toString("utf8").replace(/^﻿/, "");
      break;
  }
  return cleanText(text);
}
