import { describe, expect, it } from "vitest";
import { adfToText, decodeEntities, storageToText, textToAdf, textToStorage } from "./atlassian-text";

describe("adfToText", () => {
  it("keeps headings, lists, code, tables, mentions and links", () => {
    const doc = {
      type: "doc",
      version: 1,
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Ping " },
            { type: "mention", attrs: { id: "abc", text: "@Ann" } },
            { type: "text", text: " see " },
            { type: "text", text: "docs", marks: [{ type: "link", attrs: { href: "https://x.test/d" } }] },
            { type: "hardBreak" },
            { type: "text", text: "due " },
            { type: "date", attrs: { timestamp: "1767225600000" } },
            { type: "text", text: " " },
            { type: "status", attrs: { text: "BLOCKED" } },
          ],
        },
        {
          type: "orderedList",
          content: [
            { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] },
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "two" }] },
                { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "nested" }] }] }] },
              ],
            },
          ],
        },
        { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "const a = 1;\n  indented();" }] },
        {
          type: "table",
          content: [
            { type: "tableRow", content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Name" }] }] }, { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Owner" }] }] }] },
            { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "API" }] }] }, { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Bob" }] }] }] },
          ],
        },
        { type: "mediaSingle", content: [{ type: "media", attrs: { id: "m1" } }] },
        { type: "panel", content: [{ type: "paragraph", content: [{ type: "text", text: "Heads up" }] }] },
        { type: "taskList", content: [{ type: "taskItem", attrs: { state: "DONE" }, content: [{ type: "text", text: "ship" }] }] },
      ],
    };
    const text = adfToText(doc);
    expect(text).toContain("## Steps");
    expect(text).toContain("Ping @Ann see docs (https://x.test/d)\ndue 2026-01-01 [BLOCKED]");
    expect(text).toContain("1. one\n2. two\n  - nested");
    expect(text).toContain("```ts\nconst a = 1;\n  indented();\n```");
    expect(text).toContain("Name | Owner\nAPI | Bob");
    expect(text).toContain("Heads up");
    expect(text).toContain("[x] ship");
  });

  it("handles empty, plain-string and malformed input", () => {
    expect(adfToText(null)).toBe("");
    expect(adfToText("plain v2 text ")).toBe("plain v2 text");
    expect(adfToText({ type: "doc", content: [{ type: "unknownThing", text: "kept" }] })).toBe("kept");
    expect(adfToText(42)).toBe("");
  });

  it("round-trips plain text through textToAdf", () => {
    const doc = textToAdf("First line\nsecond line\n\nNew paragraph");
    expect(doc.version).toBe(1);
    expect(doc.content).toHaveLength(2);
    expect(adfToText(doc)).toBe("First line\nsecond line\n\nNew paragraph");
  });
});

describe("storageToText", () => {
  it("turns storage XHTML into text with headings, lists, tables and code", () => {
    const xhtml = [
      "<h1>Runbook</h1><p>Call <strong>on-call</strong> &amp; check &lt;status&gt;.</p>",
      "<h3>Lists</h3><ul><li>alpha</li><li>beta<ul><li>gamma</li></ul></li></ul>",
      "<table><tbody><tr><th>Svc</th><th>Owner</th></tr><tr><td>API</td><td>Bob</td></tr></tbody></table>",
      '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">sql</ac:parameter><ac:plain-text-body><![CDATA[SELECT 1;\n  -- keep indent]]></ac:plain-text-body></ac:structured-macro>',
      '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">Note</ac:parameter><ac:rich-text-body><p>Be careful</p></ac:rich-text-body></ac:structured-macro>',
      '<p>See <ac:link><ri:page ri:content-title="Other page" /></ac:link> and <ac:link><ri:user ri:account-id="x" /></ac:link></p>',
      '<p><ac:image><ri:attachment ri:filename="a.png" /></ac:image>Done <time datetime="2026-02-03" /></p>',
      "<p>caf&eacute;&#39;s &#x263A; &nbsp;space</p>",
    ].join("");
    const text = storageToText(xhtml);
    expect(text).toMatch(/^# Runbook\n\nCall on-call & check <status>\./);
    expect(text).toContain("### Lists");
    expect(text).toContain("- alpha\n- beta\n- gamma");
    expect(text).toContain("Svc | Owner\nAPI | Bob");
    expect(text).toContain("```sql\nSELECT 1;\n  -- keep indent\n```");
    expect(text).toMatch(/Note\n+Be careful/);
    expect(text).toContain("café's ☺ space");
    expect(text).toContain("See Other page and @user");
    expect(text).toContain("Done 2026-02-03");
    expect(text).not.toContain("a.png");
    expect(text).not.toMatch(/ac:|ri:|<\/?(p|h\d|li|ul|td|th|tr|table|strong)\b/);
  });

  it("is empty for empty bodies", () => {
    expect(storageToText("")).toBe("");
    expect(storageToText(null)).toBe("");
  });

  it("decodes entities and escapes text for storage", () => {
    expect(decodeEntities("&amp;&lt;&gt;&quot;&#65;&#x42;&bogus;")).toBe('&<>"AB&bogus;');
    expect(textToStorage("a < b & c\nline2\n\npara")).toBe("<p>a &lt; b &amp; c<br />line2</p><p>para</p>");
    expect(storageToText(textToStorage("x <script>y</script>"))).toBe("x <script>y</script>");
  });
});
