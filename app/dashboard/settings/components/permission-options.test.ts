import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS } from "@/lib/rbac";
import { PERMISSION_GROUPS, PERMISSION_OPTIONS, ROLE_PRESETS, permissionLabel, sortPermissions } from "./permission-options";

describe("role presets", () => {
  it("only use real permissions and never grant admin-only ones", () => {
    const known = new Set(ALL_PERMISSIONS as readonly string[]);
    for (const preset of ROLE_PRESETS) {
      expect(preset.permissions.every((p) => known.has(p))).toBe(true);
      for (const p of ["members:manage", "settings:manage", "billing:manage", "sources:read_all", "apikeys:manage"]) expect(preset.permissions).not.toContain(p);
    }
  });

  it("a Builder can build and run automations but not approve them", () => {
    const builder = ROLE_PRESETS.find((p) => p.name === "Builder")!;
    expect(builder.permissions).toEqual(expect.arrayContaining(["workflows:manage", "workflows:run", "sources:write"]));
    expect(builder.permissions).not.toContain("workflows:approve");
  });
});

describe("roles editor permission labels", () => {
  it("lists every permission in lib/rbac.ts exactly once, and nothing else", () => {
    const values = PERMISSION_OPTIONS.map((p) => p.value);
    expect(new Set(values).size).toBe(values.length);
    expect([...values].sort()).toEqual([...ALL_PERMISSIONS].sort());
  });

  it("gives every permission a plain label (never the raw permission name) inside a titled group", () => {
    for (const group of PERMISSION_GROUPS) {
      expect(group.title.trim()).not.toBe("");
      expect(group.permissions.length).toBeGreaterThan(0);
    }
    for (const p of PERMISSION_OPTIONS) {
      expect(p.label).not.toContain(":");
      expect(permissionLabel(p.value)).toBe(p.label);
    }
    expect(permissionLabel("memory:manage")).toBe("Manage everything Corely remembers");
    expect(PERMISSION_OPTIONS.find((p) => p.value === "sources:read_all")?.hint).toMatch(/Not part of any default role/);
  });

  it("sorts a role's permissions in editor order, unknown values last", () => {
    expect(sortPermissions(["billing:manage", "zzz:unknown", "memory:read", "workflows:run"])).toEqual([
      "memory:read",
      "workflows:run",
      "billing:manage",
      "zzz:unknown",
    ]);
  });
});
