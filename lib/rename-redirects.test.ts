import { describe, expect, it } from "vitest";
import { renameRedirects } from "./rename-redirects";

describe("renameRedirects", () => {
  it("moves pages, but not the API, from both old addresses", () => {
    const rules = renameRedirects("https://noviant.krishilagrawal.dev").slice(0, 2);
    expect(rules.map((r) => ("has" in r ? r.has[0].value : null))).toEqual(["corely.krishilagrawal.dev", "corely-khaki.vercel.app"]);
    const page = new RegExp(`^/${/\((.*)\)$/.exec(rules[0].source)![1]}$`);
    for (const p of ["/", "/login", "/dashboard/sources"]) expect(p).toMatch(page);
    for (const p of ["/api/webhooks/slack", "/api/sources/slack/callback", "/_next/static/x.js"]) expect(p).not.toMatch(page);
  });

  it("moves nothing until the app URL is the new domain", () => {
    for (const url of ["https://corely.krishilagrawal.dev", "https://corely-khaki.vercel.app", "http://localhost:3200"]) {
      expect(renameRedirects(url).map((r) => r.source)).toEqual(["/dashboard/ask-corely"]);
    }
  });
});
