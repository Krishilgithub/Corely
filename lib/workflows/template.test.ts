import { describe, expect, it } from "vitest";
import { compareValues, evaluateCondition, lookupPath, parsePath, renderTemplate, renderValue } from "./template";

const ctx = {
  trigger: { sourceId: "s1", added: 3, tags: ["a", "b"], nested: { "two words": "ok" } },
  steps: { ask: { answer: "Hello **team**", sources: [{ title: "Doc" }] }, check: { result: true } },
  workflow: { title: "Digest" },
};

describe("template paths", () => {
  it("parses dotted and bracket paths", () => {
    expect(parsePath("a.b[0].c")).toEqual(["a", "b", "0", "c"]);
    expect(parsePath('a["two words"]')).toEqual(["a", "two words"]);
    expect(parsePath("a..b")).toBeNull();
    expect(parsePath("")).toBeNull();
  });
  it("walks own properties only", () => {
    expect(lookupPath(ctx, "steps.ask.sources[0].title")).toBe("Doc");
    expect(lookupPath(ctx, "trigger.tags.length")).toBe(2);
    expect(lookupPath(ctx, "trigger.__proto__")).toBeUndefined();
    expect(lookupPath(ctx, "trigger.constructor")).toBeUndefined();
    expect(lookupPath(ctx, "trigger.toString")).toBeUndefined();
    expect(lookupPath(ctx, "missing.deep.path")).toBeUndefined();
  });
});

describe("renderTemplate", () => {
  it("substitutes inside text and leaves unknowns empty", () => {
    expect(renderTemplate("Added {{ trigger.added }} docs to {{workflow.title}}{{ nope }}", ctx)).toBe("Added 3 docs to Digest");
  });
  it("keeps the type of a whole-string expression", () => {
    expect(renderTemplate("{{ trigger.added }}", ctx)).toBe(3);
    expect(renderTemplate("  {{ trigger.tags }} ", ctx)).toEqual(["a", "b"]);
    expect(renderTemplate("{{ steps.check.result }}", ctx)).toBe(true);
  });
  it("applies filters", () => {
    expect(renderTemplate('{{ trigger.missing | default: "none" }}', ctx)).toBe("none");
    expect(renderTemplate("{{ steps.ask.answer | upper }}", ctx)).toBe("HELLO **TEAM**");
    expect(renderTemplate("{{ steps.ask.answer | truncate: 6 }}", ctx)).toBe("Hello…");
    expect(renderTemplate('{{ trigger.tags | join: " / " }}', ctx)).toBe("a / b");
    expect(renderTemplate("x {{ trigger.tags | json }}", ctx)).toBe('x ["a","b"]');
    expect(renderTemplate('{{ trigger.nested["two words"] }}', ctx)).toBe("ok");
  });
  it("serialises objects inside text and never evaluates code", () => {
    expect(renderTemplate("S: {{ steps.ask.sources }}", ctx)).toBe('S: [{"title":"Doc"}]');
    expect(renderTemplate("{{ process.env.SECRET }}", ctx)).toBeUndefined();
    expect(renderTemplate("{{ constructor.constructor('return 1')() }}", ctx)).toBeUndefined();
  });
  it("renders nested config values but not keys", () => {
    expect(renderValue({ text: "{{ steps.ask.answer }}", list: ["{{ trigger.sourceId }}", 2], n: 1, "{{x}}": "y" }, ctx)).toEqual({
      text: "Hello **team**",
      list: ["s1", 2],
      n: 1,
      "{{x}}": "y",
    });
  });
});

describe("conditions", () => {
  it("compares rendered values", () => {
    expect(evaluateCondition({ left: "{{ trigger.added }}", operator: "greater_than", right: "0" }, ctx)).toBe(true);
    expect(evaluateCondition({ left: "{{ trigger.added }}", operator: "less_than", right: "2" }, ctx)).toBe(false);
    expect(evaluateCondition({ left: "{{ steps.ask.answer }}", operator: "contains", right: "TEAM" }, ctx)).toBe(true);
    expect(evaluateCondition({ left: "{{ trigger.tags }}", operator: "contains", right: "b" }, ctx)).toBe(true);
    expect(evaluateCondition({ left: "{{ trigger.nothing }}", operator: "is_empty" }, ctx)).toBe(true);
    expect(evaluateCondition({ left: "{{ trigger.sourceId }}", operator: "equals", right: " S1 " }, ctx)).toBe(true);
  });
  it("treats non-numbers as not comparable and strings like 'false' as false", () => {
    expect(compareValues("abc", "greater_than", "1")).toBe(false);
    expect(compareValues("false", "is_true")).toBe(false);
    expect(compareValues("no", "is_false")).toBe(true);
    expect(compareValues([], "is_not_empty")).toBe(false);
  });
});
