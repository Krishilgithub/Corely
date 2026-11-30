import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { answerUrlTransform } from "./markdown-safety";

describe("answerUrlTransform", () => {
  it("keeps citation anchors and http(s) links only", () => {
    expect(answerUrlTransform("#source-3", "href")).toBe("#source-3");
    expect(answerUrlTransform("https://acme.com/a?b=1", "href")).toBe("https://acme.com/a?b=1");
    expect(answerUrlTransform("javascript:alert(1)", "href")).toBeNull();
    expect(answerUrlTransform("data:text/html,hi", "href")).toBeNull();
    expect(answerUrlTransform("/dashboard", "href")).toBeNull();
    expect(answerUrlTransform("#elsewhere", "href")).toBeNull();
  });

  it("never keeps an image source", () => {
    expect(answerUrlTransform("https://evil.example/pixel.png?d=secret", "src")).toBeNull();
  });

  it("with react-markdown (as MarkdownAnswer uses it): no image URL, unsafe link or raw HTML survives", () => {
    const md = '![x](https://evil.example/?d=leak) [click](javascript:alert(1)) [ok](https://acme.com) <b>raw</b> <img src="https://evil.example/r.png">';
    const html = renderToStaticMarkup(createElement(ReactMarkdown, { urlTransform: answerUrlTransform, skipHtml: true }, md));
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<b>");
    expect(html).toContain('href="https://acme.com/"');
  });
});
