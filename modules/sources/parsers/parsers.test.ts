import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import {
  checkFileSize,
  cleanText,
  extractText,
  fileKind,
  FileTooLargeError,
  MIME,
  UnsupportedFileError,
} from "./index";
import { decodeXmlEntities, drawingMlText } from "./office";

// ── Fixtures, built in memory ────────────────────────────────────────────────

async function buildDocx(paragraphs: string[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );
  const body = paragraphs.map(p => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join("");
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function buildXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const budget = wb.addWorksheet("Budget");
  budget.addRow(["Team", "Q1", "Q2"]);
  budget.addRow(["Platform", 120000, 135000]);
  budget.addRow([]);
  budget.addRow(["Total", { formula: "B2+C2", result: 255000 }]);
  const notes = wb.addWorksheet("Notes");
  notes.addRow(["Approved by finance on", new Date("2026-03-01T00:00:00Z")]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function buildPptx(): Promise<Buffer> {
  const zip = new JSZip();
  const slide = (texts: string[]) =>
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${texts
      .map(t => `<p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`)
      .join("")}</p:spTree></p:cSld></p:sld>`;
  // Slide 10 must sort after slide 2.
  zip.file("ppt/slides/slide10.xml", slide(["Closing &amp; next steps"]));
  zip.file("ppt/slides/slide2.xml", slide(["Roadmap 2027", "Launch in &lt;Q2&gt;"]));
  zip.file("ppt/slides/slide1.xml", slide(["Kickoff"]));
  zip.file("ppt/notesSlides/notesSlide2.xml", slide(["Mention the hiring plan", "2"]));
  return zip.generateAsync({ type: "nodebuffer" });
}

function buildPdf(text: string): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
  ];
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("fileKind", () => {
  it("maps MIME types and falls back to the extension for generic types", () => {
    expect(fileKind({ mimeType: MIME.docx })).toBe("docx");
    expect(fileKind({ mimeType: "text/csv; charset=utf-8" })).toBe("csv");
    expect(fileKind({ mimeType: "application/octet-stream", fileName: "Plan.PPTX" })).toBe("pptx");
    expect(fileKind({ mimeType: null, fileName: "notes.md" })).toBe("text");
    expect(fileKind({ mimeType: "image/png", fileName: "logo.png" })).toBeNull();
    expect(fileKind({ mimeType: "application/msword", fileName: "old.doc" })).toBeNull();
  });
});

describe("extractText", () => {
  it("reads .docx paragraphs", async () => {
    const text = await extractText({ data: await buildDocx(["Pricing decision", "We chose annual billing."]), mimeType: MIME.docx });
    expect(text).toContain("Pricing decision");
    expect(text).toContain("We chose annual billing.");
  });

  it("reads every .xlsx worksheet with cached formula results and dates", async () => {
    const text = await extractText({ data: await buildXlsx(), fileName: "budget.xlsx" });
    expect(text).toContain("## Sheet: Budget");
    expect(text).toContain("Team | Q1 | Q2");
    expect(text).toContain("Platform | 120000 | 135000");
    expect(text).toContain("Total | 255000");
    expect(text).toContain("## Sheet: Notes");
    expect(text).toContain("Approved by finance on | 2026-03-01");
  });

  it("reads .pptx slides in numeric order with speaker notes and decoded entities", async () => {
    const text = await extractText({ data: await buildPptx(), mimeType: MIME.pptx });
    const kickoff = text.indexOf("## Slide 1");
    const roadmap = text.indexOf("## Slide 2");
    const closing = text.indexOf("## Slide 10");
    expect(kickoff).toBeGreaterThanOrEqual(0);
    expect(roadmap).toBeGreaterThan(kickoff);
    expect(closing).toBeGreaterThan(roadmap);
    expect(text).toContain("Launch in <Q2>");
    expect(text).toContain("Closing & next steps");
    expect(text).toContain("Notes: Mention the hiring plan");
  });

  it("reads PDF text without the page separators", async () => {
    const text = await extractText({ data: buildPdf("Quarterly board update"), mimeType: MIME.pdf });
    expect(text).toContain("Quarterly board update");
    expect(text).not.toMatch(/-- 1 of 1 --/);
  });

  it("reads plain text and strips NUL bytes and a BOM", async () => {
    const text = await extractText({ data: Buffer.from("﻿hello\u0000 world\r\nline two"), fileName: "a.txt" });
    expect(text).toBe("hello world\nline two");
  });

  it("refuses unsupported types and files over the byte limit", async () => {
    await expect(extractText({ data: Buffer.from("x"), mimeType: "image/png" })).rejects.toBeInstanceOf(UnsupportedFileError);
    await expect(extractText({ data: Buffer.alloc(2048, 97), fileName: "big.txt", maxBytes: 1024 })).rejects.toBeInstanceOf(FileTooLargeError);
  });
});

describe("helpers", () => {
  it("checkFileSize explains the limit and lets unknown sizes through", () => {
    expect(() => checkFileSize("3145728", 1024 * 1024)).toThrow(/larger than 1 MB \(3 MB\)/);
    expect(() => checkFileSize(undefined, 10)).not.toThrow();
  });

  it("cleanText caps very long text with a note", () => {
    const long = cleanText("a".repeat(2_000_100));
    expect(long.length).toBeLessThan(2_000_100);
    expect(long).toMatch(/Text truncated/);
  });

  it("drawingMlText joins runs per paragraph and decodes entities", () => {
    expect(drawingMlText("<a:p><a:r><a:t>Hel</a:t></a:r><a:r><a:t xml:space=\"preserve\">lo</a:t></a:r></a:p><a:p><a:r><a:t>&#169; 2026</a:t></a:r></a:p>")).toBe("Hello\n© 2026");
    expect(decodeXmlEntities("&#x41;&amp;&quot;")).toBe('A&"');
  });
});
