import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { documentFileType, extractFileText, fileKindOf, MAX_FILE_TEXT_CHARS, maxFileBytes } from "./slack-notion-files";

describe("slack/notion files use the shared parsers", () => {
  it("knows every kind the shared parser reads, plus Slack snippets and code", () => {
    expect(fileKindOf({ name: "Q3 plan.pdf" })).toBe("pdf");
    expect(fileKindOf({ name: "spec.docx" })).toBe("docx");
    expect(fileKindOf({ name: "budget.xlsx" })).toBe("xlsx");
    expect(fileKindOf({ name: "deck.pptx" })).toBe("pptx");
    expect(fileKindOf({ name: "export.csv" })).toBe("csv");
    expect(fileKindOf({ mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "x" })).toBe("xlsx");
    expect(fileKindOf({ filetype: "pptx", name: "no-extension" })).toBe("pptx");
    expect(fileKindOf({ filetype: "python", name: "snippet" })).toBe("text");
    expect(fileKindOf({ name: "server.log" })).toBe("text");
    expect(fileKindOf({ mimeType: "application/octet-stream", name: "notes.md" })).toBe("text");
    expect(fileKindOf({ name: "photo.png", mimeType: "image/png" })).toBeNull();
    expect(fileKindOf({ name: "archive.zip" })).toBeNull();
  });

  it("stores the parser kind as the document file type (freshness keys on it)", () => {
    expect(documentFileType("pdf")).toBe("pdf");
    expect(documentFileType("xlsx")).toBe("xlsx");
    expect(documentFileType("pptx")).toBe("pptx");
    expect(documentFileType("text")).toBe("text");
  });

  it("reads Excel through the shared extractor", async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Budget");
    sheet.addRow(["Item", "Cost"]);
    sheet.addRow(["Servers", 1200]);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const text = await extractFileText(buffer, "xlsx");
    expect(text).toContain("Servers");
    expect(text).toContain("1200");
  });

  it("refuses HTML error pages, binary data and files whose bytes don't match their kind", async () => {
    expect(await extractFileText(Buffer.from("<!DOCTYPE html><html>Sign in to Slack</html>"), "text")).toBe("");
    expect(await extractFileText(Buffer.from("<!DOCTYPE html><html>ok</html>"), "text", { allowHtml: true })).toContain("ok");
    expect(await extractFileText(Buffer.from([0x41, 0x00, 0x42]), "text")).toBe("");
    expect(await extractFileText(Buffer.from("<html>not a pdf</html>"), "pdf")).toBe("");
    expect(await extractFileText(Buffer.from("not a zip"), "docx")).toBe("");
    expect(await extractFileText(Buffer.alloc(0), "text")).toBe("");
  });

  it("cleans and caps text", async () => {
    expect(await extractFileText(Buffer.from("﻿line one  \r\nline two"), "text")).toBe("line one\nline two");
    const long = await extractFileText(Buffer.from("a".repeat(MAX_FILE_TEXT_CHARS + 10)), "text");
    expect(long.length).toBe(MAX_FILE_TEXT_CHARS + 2);
  });

  it("uses CONNECTOR_MAX_FILE_BYTES, else the shared limit", () => {
    const before = process.env.CONNECTOR_MAX_FILE_BYTES;
    process.env.CONNECTOR_MAX_FILE_BYTES = "1234";
    expect(maxFileBytes()).toBe(1234);
    delete process.env.CONNECTOR_MAX_FILE_BYTES;
    expect(maxFileBytes()).toBeGreaterThan(1024 * 1024);
    if (before !== undefined) process.env.CONNECTOR_MAX_FILE_BYTES = before;
  });
});
