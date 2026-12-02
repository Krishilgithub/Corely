import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownAnswer, linkCitations } from "./MarkdownAnswer";

const NB = "\u00a0";

describe("linkCitations", () => {
  it("joins a chip to the word before it and moves the full stop in front", () => {
    expect(linkCitations("for about 3 hours [1]. Next")).toBe(`for about 3 hours.${NB}[1](#source-1) Next`);
  });

  it("splits grouped and adjacent markers into separate chips joined by no-break spaces", () => {
    expect(linkCitations("were not recorded [1, 2].")).toBe(`were not recorded.${NB}[1](#source-1)${NB}[2](#source-2)`);
    expect(linkCitations("lost [1][3], so")).toBe(`lost,${NB}[1](#source-1)${NB}[3](#source-3) so`);
  });

  it("keeps the space after a marker in the middle of a sentence", () => {
    expect(linkCitations("rotated [2] and the worker")).toBe(`rotated${NB}[2](#source-2) and the worker`);
  });

  it("leaves list markers and line starts parseable", () => {
    expect(linkCitations("- [1] first")).toBe("- [1](#source-1) first");
    expect(linkCitations("1. [2] second")).toBe("1. [2](#source-2) second");
  });

  it("leaves markdown links and reference definitions alone", () => {
    expect(linkCitations("see [1](https://acme.com)")).toBe("see [1](https://acme.com)");
    expect(linkCitations("[1]: https://acme.com")).toBe("[1]: https://acme.com");
  });
});

describe("MarkdownAnswer citation runs", () => {
  it("wraps the last word, its full stop and the chips in one unbreakable span", () => {
    const sources = [{ title: "Incident review", url: null, type: "notion_page" }, { title: "Roadmap", url: null, type: "notion_page" }];
    const html = renderToStaticMarkup(createElement(MarkdownAnswer, { text: "Upgrades were not recorded [1, 2]. Then", sources }));
    expect(html).toContain('Upgrades were not <span class="ac-cite-run">recorded.\u00a0');
    expect(html.match(/ac-cite-run/g)).toHaveLength(1);
    expect(html).toContain(" Then");
  });
});
