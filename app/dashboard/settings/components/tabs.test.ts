import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS_TAB, LEGACY_SETTINGS_TABS, SETTINGS_SECTIONS, SETTINGS_TABS, settingsTabForPath } from "./tabs";

describe("settings tabs", () => {
  it("puts every tab in a known nav section, and every section has a tab", () => {
    for (const tab of SETTINGS_TABS) expect(SETTINGS_SECTIONS).toContain(tab.section);
    for (const section of SETTINGS_SECTIONS) expect(SETTINGS_TABS.some((t) => t.section === section)).toBe(true);
  });

  it("has unique slugs and a default that exists", () => {
    const slugs = SETTINGS_TABS.map((t) => t.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs).toContain(DEFAULT_SETTINGS_TAB);
    for (const legacy of Object.keys(LEGACY_SETTINGS_TABS)) expect(slugs).not.toContain(legacy);
  });

  it("finds the tab for a settings URL", () => {
    expect(settingsTabForPath("/dashboard/settings/sso")?.label).toBe("Single sign-on");
    expect(settingsTabForPath("/dashboard/settings/audit-logs/")?.section).toBe("Data & compliance");
    expect(settingsTabForPath("/dashboard/settings")).toBeUndefined();
  });
});
