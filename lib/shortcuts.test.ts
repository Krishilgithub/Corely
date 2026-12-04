import { describe, expect, it } from "vitest";
import { GO_SHORTCUTS, KEY_HELP, KEY_NEW, KEY_SEARCH, goKeys, withShortcut } from "./shortcuts";
import { NAV_FOOTER, NAV_SECTIONS } from "../app/dashboard/components/nav-model";

describe("dashboard shortcuts", () => {
  it("gives every G shortcut its own key", () => {
    const keys = Object.values(GO_SHORTCUTS).map((k) => k.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("only points G shortcuts at pages in the sidebar", () => {
    const hrefs = new Set([...NAV_SECTIONS.flatMap((s) => s.items), ...NAV_FOOTER].map((l) => l.href));
    for (const href of Object.keys(GO_SHORTCUTS)) expect(hrefs.has(href)).toBe(true);
  });

  it("keeps G sequences apart from the single-key shortcuts", () => {
    const single = [KEY_NEW, KEY_SEARCH, KEY_HELP, "G"].map((k) => k.toLowerCase());
    for (const k of Object.values(GO_SHORTCUTS)) expect(single).not.toContain(k.toLowerCase());
  });

  it("writes hints for tooltips", () => {
    expect(goKeys("/dashboard")).toEqual(["G", "H"]);
    expect(goKeys("/nowhere")).toBeUndefined();
    expect(withShortcut("Home", ["G", "H"])).toBe("Home (G then H)");
    expect(withShortcut("New", undefined)).toBe("New");
  });
});
