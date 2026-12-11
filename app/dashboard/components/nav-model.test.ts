import { describe, expect, it } from "vitest";
import { NAV_SECTIONS, NAV_FOOTER, activeHref, isActivePath } from "./nav-model";

const ALL = [...NAV_SECTIONS.flatMap(s => s.items), ...NAV_FOOTER];

describe("desktop nav model", () => {
  it("keeps every page the sidebar linked to before the redesign", () => {
    const hrefs = ALL.map(l => l.href);
    for (const href of [
      "/dashboard",
      "/dashboard/ask-corely",
      "/dashboard/projects",
      "/dashboard/memory",
      "/dashboard/insights",
      "/dashboard/sources",
      "/dashboard/teams",
      "/dashboard/workflows",
      "/dashboard/approvals",
      "/dashboard/settings",
      "/dashboard/pipeline",
    ]) {
      expect(hrefs).toContain(href);
    }
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("puts the approvals badge on Approvals only", () => {
    expect(ALL.filter(l => l.badge === "approvals").map(l => l.href)).toEqual(["/dashboard/approvals"]);
  });

  it("matches Home exactly and other pages with their sub-pages", () => {
    expect(isActivePath("/dashboard/sources", "/dashboard")).toBe(false);
    expect(activeHref("/dashboard")).toBe("/dashboard");
    expect(activeHref("/dashboard/projects/abc")).toBe("/dashboard/projects");
    expect(activeHref("/dashboard/settings/members")).toBe("/dashboard/settings");
    expect(activeHref("/dashboard/ask-corelyx")).toBeNull();
    expect(activeHref("/dashboard/profile")).toBeNull();
  });
});
