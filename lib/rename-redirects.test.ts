import { describe, expect, it } from "vitest";
import { renameRedirects } from "./rename-redirects";

describe("renameRedirects", () => {
  it("moves pages, but not the API, from the old domain", () => {
    const [move] = renameRedirects("https://noviant.krishilagrawal.dev");
    expect(move).toMatchObject({ has: [{ type: "host", value: "corely.krishilagrawal.dev" }], destination: "https://noviant.krishilagrawal.dev/:path" });
    const page = new RegExp(`^/${/\((.*)\)$/.exec(move.source)![1]}$`);
    for (const p of ["/", "/login", "/dashboard/sources"]) expect(p).toMatch(page);
    for (const p of ["/api/webhooks/slack", "/api/sources/slack/callback", "/_next/static/x.js"]) expect(p).not.toMatch(page);
  });

  it("never redirects the old domain to itself", () => {
    expect(renameRedirects("https://corely.krishilagrawal.dev").map((r) => r.source)).toEqual(["/dashboard/ask-corely"]);
  });
});
