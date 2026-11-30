/**
 * Office Open XML parsers: .docx (mammoth), .xlsx (exceljs) and .pptx (slide XML read with jszip).
 * Each returns plain text; callers run it through cleanText.
 */
import JSZip from "jszip";

export async function extractDocx(buffer: Buffer): Promise<string> {
  const mammoth = await import("mammoth");
  const extract = mammoth.extractRawText ?? (mammoth as unknown as { default: typeof mammoth }).default.extractRawText;
  const result = await extract({ buffer });
  return result.value;
}

/** Most rows read from one worksheet; the rest are summarised in a note. */
const MAX_ROWS_PER_SHEET = 20_000;

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (Array.isArray(v.richText)) return v.richText.map(r => String((r as { text?: unknown }).text ?? "")).join("");
    if ("text" in v && v.text !== undefined) return cellText(v.text); // hyperlinks
    if ("result" in v) return cellText(v.result); // formulas: the cached value
    if ("error" in v) return String(v.error);
    return "";
  }
  return String(value);
}

/** One section per worksheet; rows as " | "-separated cells, empty rows dropped. */
export async function extractXlsx(buffer: Buffer): Promise<string> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  // exceljs's typings want its own Buffer type; a Node Buffer is what it reads at runtime.
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const sections: string[] = [];
  workbook.eachSheet(sheet => {
    if (sheet.state === "veryHidden") return;
    const lines: string[] = [];
    let skipped = 0;
    sheet.eachRow({ includeEmpty: false }, row => {
      if (lines.length >= MAX_ROWS_PER_SHEET) {
        skipped++;
        return;
      }
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const cells = values.map(cellText).map(s => s.replace(/\s+/g, " ").trim());
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.some(Boolean)) lines.push(cells.join(" | "));
    });
    if (lines.length === 0) return;
    if (skipped) lines.push(`[${skipped} more rows not indexed]`);
    sections.push(`## Sheet: ${sheet.name}\n${lines.join("\n")}`);
  });
  return sections.join("\n\n");
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    }
    return XML_ENTITIES[e.toLowerCase()] ?? "";
  });
}

/** Text runs (<a:t>) of a DrawingML part, one line per paragraph (<a:p>). */
export function drawingMlText(xml: string): string {
  const paragraphs = xml.split(/<\/a:p>/);
  const lines: string[] = [];
  for (const p of paragraphs) {
    const runs = [...p.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map(m => decodeXmlEntities(m[1]));
    const line = runs.join("").trim();
    if (line) lines.push(line);
  }
  return lines.join("\n");
}

function partNumber(path: string): number {
  const m = path.match(/(\d+)\.xml$/);
  return m ? Number(m[1]) : 0;
}

/** Slides in order (ppt/slides/slideN.xml) with their speaker notes. */
export async function extractPptx(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const slidePaths = Object.keys(zip.files)
    .filter(p => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => partNumber(a) - partNumber(b));

  const sections: string[] = [];
  for (const path of slidePaths) {
    const n = partNumber(path);
    const body = drawingMlText(await zip.file(path)!.async("string"));
    const notesFile = zip.file(`ppt/notesSlides/notesSlide${n}.xml`);
    const notes = notesFile ? drawingMlText(await notesFile.async("string")) : "";
    // Notes slides repeat the slide number as text; drop a lone number.
    const cleanNotes = notes.split("\n").filter(l => !/^\d+$/.test(l.trim())).join("\n").trim();
    if (!body && !cleanNotes) continue;
    sections.push([`## Slide ${n}`, body, cleanNotes ? `Notes: ${cleanNotes}` : ""].filter(Boolean).join("\n"));
  }
  return sections.join("\n\n");
}
